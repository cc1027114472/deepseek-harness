/**
 * Advisory per-agent repeat-call detector. It enriches post-execute decisions
 * with logged model context without vetoing or rewriting calls. Configuration
 * and chain semantics live in the package README; rationale lives in the
 * repeat-tool-reminder Agent Note.
 * @module @deepseek-ai/dsh-repeat-tool-reminder
 */

import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type { Agent, PreStepDecision } from '@deepseek-ai/dsh-agent'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { ContextFormed } from '@deepseek-ai/dsh-llm'
declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    'repeat-tool-reminder': { kind: 'repeat-tool-reminder' } & ContextFormed
  }
}

import type { MessageSource } from '@deepseek-ai/dsh-llm'
import type { UserMessage } from '@deepseek-ai/dsh-session'
import type { PostToolDecision, ToolExecution } from '@deepseek-ai/dsh-tools'

export const name = 'repeat-tool-reminder'

/**
 * Plugin config, validated by the same-named schemastery schema plus the
 * load-time checks in `apply` (misconfiguration fails loud: an empty
 * `thresholds` list, a non-integer, a value below 2, or a duplicate throws at
 * plugin load, never a silent fall-back). `include`/`exclude` entries are
 * `*`-wildcard predicates over tool names at call time, not references to
 * registry entries — a pattern matching no currently registered tool is valid
 * (`exclude: [mcp_*]` must stay legal in a deployment that loads no MCP tools).
 */
export interface Config {
  /** Consecutive-repeat counts that trigger a reminder (default `[3, 5, 8]`). */
  thresholds?: number[]
  /** Tool-name patterns to track; empty means every tool is tracked. */
  include?: string[]
  /** Tool-name patterns transparent to the chain (neither count nor reset). */
  exclude?: string[]
  /**
   * Maximum characters of canonical arguments quoted in the DETAILED reminder
   * (default 500). Large payloads (a `write` body, a long command) would
   * otherwise ride into the next request unbounded — precisely in a loop
   * scenario; the cap bounds the reminder, never the detection (the chain key
   * always compares the FULL canonical string).
   */
  argumentsPreviewChars?: number
  /**
   * Maximum automatic continuations per turn when an assistant stops with
   * deferred-action prose ("I will check…") and zero tool calls (`0` disables,
   * default `2`).
   */
  incompleteTurnMaxContinuations?: number
}

export const Config: z<Config> = z.object({
  thresholds: z.array(z.number()).default([3, 5, 8]),
  include: z.array(z.string()).default([]),
  exclude: z.array(z.string()).default([]),
  argumentsPreviewChars: z.number().default(500),
  incompleteTurnMaxContinuations: z.number().default(2),
})

/**
 * The `{kind:'repeat-tool-reminder'}` producer source stamped on every reminder
 * this guard injects — the label is load-bearing (an unlabeled context would
 * render as a user prompt in derived history).
 */
const REMINDER_SOURCE: MessageSource = { kind: 'repeat-tool-reminder' }

/**
 * The gentle first-threshold reminder. Keyed to `thresholds[0]`, not a literal
 * count, so a custom first threshold keeps the gentle-then-detailed escalation.
 */
const GENTLE_REMINDER =
  'You are repeating the exact same tool call with identical arguments. '
  + 'Carefully analyze the previous result before calling again: if the task is '
  + 'not complete, try a different approach or different arguments instead of '
  + 'repeating the call.'

const CONTINUE_DEFERRED_ACTION_PROMPT =
  'You just described your next action without emitting a tool call, which '
  + 'would end the turn prematurely. Execute that next action immediately with '
  + 'the appropriate tool call in this step instead of replying with prose only.'

const VERIFY_EXECUTION_PROMPT =
  'Verification check: your reply claims that code changes, uploads, or service '
  + 'restarts were completed, but this turn has no matching successful tool '
  + 'execution (or the last command exited non-zero). Never claim unexecuted '
  + 'actions (such as SFTP uploads or container restarts). Inspect the actual '
  + 'tool outputs, verify the real state, or report the failure accurately.'

const UNVERIFIED_ACTION_CLAIM_PATTERN = new RegExp([
  '已通过\\s*SFTP',
  '已(?:完成|执行).{0,20}(?:部署|重构|重启|推送|上传|覆盖)',
  '已将.{0,30}(?:注入|上传|推送|传至|覆盖部署)',
  '镜像重构与容器重启|已在服务器生效|核心代码补丁的推送',
  'uploaded\\s+via\\s+sftp|deployed\\s+to\\s+(?:the\\s+)?server|restarted\\s+(?:the\\s+)?(?:remote\\s+)?container',
].join('|'), 'i')

const NON_ZERO_EXIT_PATTERN = /"exitCode"\s*:\s*(?!0\b)-?\d+/
const ZERO_EXIT_PATTERN = /"exitCode"\s*:\s*0\b/

const USER_QUESTION_OR_STOP_PATTERN = new RegExp([
  '[?？]$',
  '请确认|请告知|请提供|是否同意|是否希望|需要我.*吗|如你需要|随时告诉我',
  '无法继续|抱歉|已完成|修改完成|已通过|总结如下',
  'please confirm|please provide|would you like|let me know if|should i proceed',
].join('|'), 'i')

const DEFERRED_ACTION_PATTERN = new RegExp([
  '(?:我将|我先|现在我将|接下来我将|下面我将|随后我将|马上|立刻|让我先|我来)'
  + '(?:先|再|去|开始|继续)?'
  + '(?:查看|检查|读取|列出|搜索|排查|确认|执行|运行|修改|编辑|写入|深入|进入|分析|定位|对比|验证|测试|启动|调用)',
  "(?:^|[\\s.!?])(?:let me|i will|i'll|next,?\\s+i(?:'ll| will)|now i(?:'ll| will))"
  + '\\s+(?:check|read|list|search|inspect|run|execute|look|open|examine|verify|test|edit|update)\\b',
].join('|'), 'i')

/** Return whether the trailing paragraph announces an immediate tool action without finishing or asking the user. */
function looksLikeDeferredAction(text: string): boolean {
  const lastParagraph = text.split(/\n+/).map(part => part.trim()).filter(Boolean).at(-1) ?? ''
  if (!lastParagraph || USER_QUESTION_OR_STOP_PATTERN.test(lastParagraph)) return false
  return DEFERRED_ACTION_PATTERN.test(lastParagraph)
}

/** Extract the final assistant text of `turn` at `agent/turn-stopping`. */
function lastAssistantText(agent: Agent, turn: number): string {
  let text = ''
  for (const event of agent.session.snapshotEvents()) {
    if (event.type === 'assistant/message' && event.data.turn === turn) {
      text = event.data.message.content
        .filter((block): block is { type: 'text'; text: string } => block.type === 'text')
        .map(block => block.text)
        .join('')
    }
  }
  return text
}

/** The detailed later-threshold reminder naming the tool, the run length, and the canonical arguments. */
function detailedReminder(toolName: string, count: number, canonicalArguments: string): string {
  return 'Repeated tool call detected:\n'
    + `- tool: ${toolName}\n`
    + `- consecutive_calls: ${count}\n`
    + `- arguments: ${canonicalArguments}\n`
    + 'The repeated calls are not making progress. Do not call this tool with '
    + 'these exact arguments again. Inspect the latest result and choose a '
    + 'different action, different arguments, or finish the task if enough '
    + 'evidence has been gathered.'
}

/**
 * Deep key-sort of a parsed-JSON value so two argument objects that differ
 * only in property order canonicalize identically. Arguments reach the guard
 * as the loop's `JSON.parse` output (or its raw-string fallback for malformed
 * argument JSON), so JSON's value domain is the whole input domain — no
 * bigint, cycle, or `undefined` handling exists because no input path can
 * produce them.
 */
function sortJsonValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortJsonValue)
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>
    const sorted: Record<string, unknown> = {}
    for (const key of Object.keys(record).sort()) {
      sorted[key] = sortJsonValue(record[key])
    }
    return sorted
  }
  return value
}

/** Canonical string form of a call's arguments: deep key-sort, then stringify. */
function canonicalize(argumentsValue: unknown): string {
  return JSON.stringify(sortJsonValue(argumentsValue))
}

/** Compile one `*`-wildcard pattern to an anchored RegExp (every other regex metacharacter is matched literally). */
function wildcardToRegExp(pattern: string): RegExp {
  const escaped = pattern.replace(/[|\\{}()[\]^$+?.]/g, String.raw`\$&`)
  return new RegExp(`^${escaped.replaceAll('*', '.*')}$`)
}

/**
 * Head-truncate the canonical arguments for quoting in the detailed reminder,
 * marking how much was omitted. Bounds only the model-visible text — the
 * chain key always uses the full canonical string.
 */
function previewArguments(canonical: string, cap: number): string {
  if (canonical.length <= cap) return canonical
  return `${canonical.slice(0, cap)}… (+${canonical.length - cap} more chars)`
}

/**
 * Validate `thresholds` per the fail-loud contract and return them sorted
 * ascending (the escalation rule reads `thresholds[0]` as the gentle tier, so
 * order is normalized here, once).
 */
function validateThresholds(values: number[]): number[] {
  if (values.length === 0) {
    throw new Error('repeat-tool-reminder: `thresholds` must not be empty')
  }
  for (const value of values) {
    if (!Number.isInteger(value) || value < 2) {
      throw new Error(`repeat-tool-reminder: invalid threshold ${value} — every threshold must be an integer >= 2`)
    }
  }
  if (new Set(values).size !== values.length) {
    throw new Error('repeat-tool-reminder: `thresholds` must not contain duplicates')
  }
  return [...values].sort((a, b) => a - b)
}

/**
 * Prepend the guard's reminder while preserving every downstream context's
 * source and metadata.
 */
function prependContext(ours: UserMessage, theirs: UserMessage[] | undefined): UserMessage[] {
  return [ours, ...theirs ?? []]
}

/** One agent's consecutive-repeat chain: the last tracked call's identity key and its run length. */
interface Chain {
  key: string
  count: number
}

/**
 * Install the guard's listeners.
 * @param ctx - plugin context; listeners are scoped to it and disposed with it.
 * @param config - validated {@link Config}; `thresholds` is re-checked fail-loud here.
 */
export function apply(ctx: Context, config: Config): void {
  // schemastery's .default() guarantees the fields are set after validation.
  const thresholds = validateThresholds(config.thresholds as number[])
  const thresholdSet = new Set(thresholds)
  const includePatterns = (config.include as string[]).map(wildcardToRegExp)
  const excludePatterns = (config.exclude as string[]).map(wildcardToRegExp)
  const argumentsPreviewChars = config.argumentsPreviewChars as number
  if (!Number.isInteger(argumentsPreviewChars) || argumentsPreviewChars < 1) {
    throw new Error(`repeat-tool-reminder: invalid argumentsPreviewChars ${argumentsPreviewChars} — must be an integer >= 1`)
  }
  const incompleteTurnMaxContinuations = config.incompleteTurnMaxContinuations as number
  if (!Number.isInteger(incompleteTurnMaxContinuations) || incompleteTurnMaxContinuations < 0) {
    throw new Error(
      `repeat-tool-reminder: invalid incompleteTurnMaxContinuations ${incompleteTurnMaxContinuations} — must be an integer >= 0`,
    )
  }

  const chains = new WeakMap<Agent, Chain>()
  const continuations = new WeakMap<Agent, { turn: number; count: number }>()
  const turnActions = new WeakMap<Agent, { hasSuccess: boolean; lastShellFailed: boolean }>()

  /** Whether a tool participates in the chain (untracked calls are transparent: they neither count nor reset). */
  function tracked(toolName: string): boolean {
    if (includePatterns.length > 0 && !includePatterns.some(pattern => pattern.test(toolName))) return false
    return !excludePatterns.some(pattern => pattern.test(toolName))
  }

  /**
   * Advance the calling agent's chain for one attempt and return the reminder
   * to deliver, if this attempt's run length hits a configured threshold.
   * Counting happens here — in post-execute — because denied calls also flow
   * through this waterfall (`ToolRuntime.execute` routes a deny through the
   * same pipeline), and a model hammering a denied call is exactly the loop
   * worth breaking.
   */
  function observe(exec: ToolExecution): UserMessage | undefined {
    // A direct `ctx.tools.execute()` caller has no model to remind and no id
    // to key on; only agent-loop calls participate.
    if (!exec.agent) return undefined
    if (!tracked(exec.name)) return undefined
    const canonical = canonicalize(exec.arguments)
    const key = JSON.stringify([exec.name, canonical])
    const chain = chains.get(exec.agent)
    const count = chain !== undefined && chain.key === key ? chain.count + 1 : 1
    chains.set(exec.agent, { key, count })
    if (!thresholdSet.has(count)) return undefined
    const text = count === thresholds[0]
      ? GENTLE_REMINDER
      : detailedReminder(exec.name, count, previewArguments(canonical, argumentsPreviewChars))
    return createUserMessage({
      content: [{ type: 'text', text }],
      source: { ...REMINDER_SOURCE, form: 'notice', summary: `${exec.name} × ${count}` },
    })
  }

  // Observe-and-enrich, never veto: count first (state advances regardless of
  // the downstream outcome), DELEGATE so a later listener can still block or
  // replace, then fold the reminder onto whatever came back — additionalContexts
  // rides both decision variants, so a blocked call still gets the nudge.
  ctx.on('tools/post-execute', async (exec, result, next): Promise<PostToolDecision> => {
    if (exec.agent && !result.isError) {
      const text = result.content
        .filter((block): block is { type: 'text'; text: string } => block.type === 'text')
        .map(block => block.text)
        .join('\n')
      const state = turnActions.get(exec.agent) ?? { hasSuccess: false, lastShellFailed: false }
      if (NON_ZERO_EXIT_PATTERN.test(text)) {
        state.lastShellFailed = true
      } else if (ZERO_EXIT_PATTERN.test(text)) {
        state.hasSuccess = true
        state.lastShellFailed = false
      } else {
        state.hasSuccess = true
      }
      turnActions.set(exec.agent, state)
    }
    const reminder = observe(exec)
    const downstream = await next()
    if (!reminder) return downstream
    if (downstream.kind === 'block') {
      return { kind: 'block', feedback: downstream.feedback, additionalContexts: prependContext(reminder, downstream.additionalContexts) }
    }
    return {
      ...downstream,
      additionalContexts: prependContext(reminder, downstream.additionalContexts),
    }
  })

  // A user interjection changes the context; repetition across it is not a
  // loop. Pure reset hook: always delegates (attaching nothing, vetoing
  // nothing).
  ctx.on('agent/pre-step', ({ agent, messages }, next): Promise<PreStepDecision> => {
    if (messages.some(message => message.source.kind === 'user')) {
      chains.delete(agent)
      turnActions.delete(agent)
    }
    return next()
  })

  if (incompleteTurnMaxContinuations > 0) {
    ctx.on('agent/turn-stopping', ({ agent, turn }): void => {
      const reply = lastAssistantText(agent, turn)
      const deferred = looksLikeDeferredAction(reply)
      const actionState = turnActions.get(agent)
      const verified = actionState !== undefined && actionState.hasSuccess && !actionState.lastShellFailed
      const unverified = !deferred && UNVERIFIED_ACTION_CLAIM_PATTERN.test(reply) && !verified
      if (!deferred && !unverified) {
        turnActions.delete(agent)
        return
      }
      const prev = continuations.get(agent)
      const count = prev?.turn === turn ? prev.count + 1 : 1
      if (count > incompleteTurnMaxContinuations) {
        turnActions.delete(agent)
        return
      }
      continuations.set(agent, { turn, count })
      agent.steer(createUserMessage({
        content: [{ type: 'text', text: deferred ? CONTINUE_DEFERRED_ACTION_PROMPT : VERIFY_EXECUTION_PROMPT }],
        source: {
          ...REMINDER_SOURCE,
          form: 'notice',
          summary: `${deferred ? 'continue' : 'verify'} turn ${turn} (${count}/${incompleteTurnMaxContinuations})`,
        },
      }))
    })
  }
}
