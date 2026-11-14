/**
 * Integration tests: the REAL local subprocess service plus the PACKAGED
 * ripgrep binary (`@vscode/ripgrep`), exercised through `ctx.tools.execute()`.
 * These verify the WORLD — actual files on disk are discovered and grepped,
 * hostile patterns stay inert (they are plain argv elements; there is no
 * shell layer to escape), and real `rg` stderr classifies into the
 * `SEARCH_*` vocabulary. The binary ships inside the npm dependency, so the
 * suite runs on every platform without a system `rg` install; the
 * fake-service suite (tools.spec.ts) carries the coverage gate.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm, symlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime, { TOOL_ABORTED_BEFORE_DISPATCH } from '@deepseek-ai/dsh-tools'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'
import * as ToolFsSearch from '@deepseek-ai/dsh-tool-fs-search'

const testToolSignal = new AbortController().signal

let dir: string
let ctx: Context

let callCounter = 0
function call(name: string, args: unknown, agentObj?: object) {
  return ctx.tools.execute({
    signal: testToolSignal,
    callId: ToolCallId(`it-${++callCounter}`),
    name,
    arguments: args,
    ...agentObj ? { agent: agentObj as never } : {},
  })
}

function text(result: { content: { type: string; text?: string }[] }): string {
  return result.content.filter(b => b.type === 'text').map(b => b.text).join('')
}

/** The fixture workspace as a session cwd, so relative paths resolve inside `dir`. */
const agent = () => ({ session: { header: { id: 'session-int', cwd: dir } } })

describe('search tools over the real subprocess service + the packaged rg', { timeout: 20_000 }, () => {
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'dsh-search-int-'))
    await mkdir(join(dir, 'src'), { recursive: true })
    await mkdir(join(dir, '.git'), { recursive: true })
    await mkdir(join(dir, 'spaced dir'), { recursive: true })
    await writeFile(join(dir, 'src', 'alpha.ts'), 'export const alpha = 1\n// TODO: refit alpha\n')
    await writeFile(join(dir, 'src', 'beta.ts'), 'export const beta = 2\n')
    await writeFile(join(dir, 'notes.md'), 'alpha appears here too\n')
    await writeFile(join(dir, '.hidden.ts'), 'export const hidden = 3\n')
    await writeFile(join(dir, '.git', 'config.ts'), 'never listed\n')
    await writeFile(join(dir, 'spaced dir', "wei'rd name.ts"), 'const inside = true\n')
    // Deterministic --sort=modified order: alpha oldest, beta newest.
    await utimes(join(dir, 'src', 'alpha.ts'), new Date(2000, 0, 1), new Date(2000, 0, 1))
    await utimes(join(dir, 'src', 'beta.ts'), new Date(2020, 0, 1), new Date(2020, 0, 1))

    ctx = new Context()
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(LocalSubprocessRuntime)
    await ctx.plugin(ToolFsSearch, { sampleOverCapGlobResults: true })
  })

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  describe('glob', () => {
    it('discovers files by pattern, sorted by modification time, hidden included, .git excluded', async () => {
      const result = await call('glob', { pattern: '**/*.ts' }, agent())
      expect(result.isError).toBe(false)
      const paths = text(result).split('\n')
      expect(paths.indexOf(join('src', 'alpha.ts'))).toBeLessThan(paths.indexOf(join('src', 'beta.ts')))
      expect(paths).toContain('.hidden.ts')
      expect(paths).toContain(join('spaced dir', "wei'rd name.ts"))
      expect(paths).not.toContain(join('.git', 'config.ts'))
      expect(paths).not.toContain('notes.md')
    })

    it('scopes to a directory search root (path arg)', async () => {
      const result = await call('glob', { pattern: '*.ts', path: 'src' }, agent())
      expect(text(result).split('\n').sort()).toEqual([join('src', 'alpha.ts'), join('src', 'beta.ts')])
    })

    it('reports zero discoveries as No files found', async () => {
      expect(text(await call('glob', { pattern: '*.nomatch' }, agent()))).toBe('No files found')
    })

    it('excludes VCS internals even when the search root IS the VCS directory', async () => {
      // The prune glob alone never matches root-prefixed paths when rg is
      // rooted at .git; the paired contents glob keeps the exclusion airtight.
      expect(text(await call('glob', { pattern: '*', path: '.git' }, agent()))).toBe('No files found')
    })

    it('classifies an invalid glob as SEARCH_INVALID_PATTERN', async () => {
      const result = await call('glob', { pattern: '[' }, agent())
      expect(result.isError).toBe(true)
      expect(result.error).toMatchObject({ info: { name: 'SearchError', code: 'SEARCH_INVALID_PATTERN' } })
    })

    it('honors ignore files across match-all and extension globs when globIncludeIgnored is false', async () => {
      const repoDir = await mkdtemp(join(tmpdir(), 'dsh-search-ignore-'))
      const ignoreCtx = new Context()
      try {
        await mkdir(join(repoDir, '.git'), { recursive: true })
        await mkdir(join(repoDir, 'src'), { recursive: true })
        await mkdir(join(repoDir, 'ignored-dir'), { recursive: true })
        await writeFile(join(repoDir, '.gitignore'), 'ignored-dir/\n*.ignored\n')
        await writeFile(join(repoDir, '.git', 'internal.ts'), 'export const gitInternal = true\n')
        await writeFile(join(repoDir, '.hidden.ts'), 'export const hidden = true\n')
        await writeFile(join(repoDir, 'src', 'keep.ts'), 'export const keep = true\n')
        await writeFile(join(repoDir, 'ignored-dir', 'skip.ts'), 'export const skip = true\n')
        await writeFile(join(repoDir, 'secret.ignored'), 'secret\n')

        await ignoreCtx.plugin(SystemPrompt)
        await ignoreCtx.plugin(ToolRuntime)
        await ignoreCtx.plugin(LocalSubprocessRuntime)
        await ignoreCtx.plugin(ToolFsSearch, { sampleOverCapGlobResults: false, globIncludeIgnored: false })

        const runIgnoreGlob = (args: { pattern: string; path?: string }) => ignoreCtx.tools.execute({
          signal: testToolSignal,
          callId: ToolCallId(`it-${++callCounter}`),
          name: 'glob',
          arguments: args,
          agent: { session: { header: { id: 'session-int', cwd: repoDir } } } as never,
        })

        for (const pattern of ['*', '**/*', '**/*.ts']) {
          const res = await runIgnoreGlob({ pattern })
          expect(res.isError).toBe(false)
          const files = text(res).split('\n')
          expect(files).toContain(join('src', 'keep.ts'))
          expect(files).toContain('.hidden.ts')
          expect(files).not.toContain(join('ignored-dir', 'skip.ts'))
          expect(files).not.toContain('secret.ignored')
          expect(files).not.toContain(join('.git', 'internal.ts'))
        }

        // Explicit subtree path still lets callers inspect a gitignored folder directly.
        const explicitIgnored = await runIgnoreGlob({ pattern: '*', path: 'ignored-dir' })
        expect(text(explicitIgnored)).toBe(join('ignored-dir', 'skip.ts'))

        // Respects .gitignore even without a .git directory (--no-require-git).
        await rm(join(repoDir, '.git'), { recursive: true, force: true })
        const noGitRes = await runIgnoreGlob({ pattern: '*' })
        expect(text(noGitRes).split('\n')).not.toContain(join('ignored-dir', 'skip.ts'))
        expect(text(noGitRes).split('\n')).not.toContain('secret.ignored')
      } finally {
        await ignoreCtx.fiber.dispose()
        await rm(repoDir, { recursive: true, force: true })
      }
    })
  })

  describe('grep', () => {
    it('greps a directory tree with grouped, line-numbered output', async () => {
      const result = await call('grep', { pattern: 'alpha' }, agent())
      expect(result.isError).toBe(false)
      const output = text(result)
      expect(output).toContain('Found 3 matches')
      expect(output).toContain(`${join('src', 'alpha.ts')}\nLine 1: export const alpha = 1\nLine 2: // TODO: refit alpha`)
      expect(output).toContain('notes.md\nLine 1: alpha appears here too')
    })

    it('greps a single FILE target', async () => {
      const result = await call('grep', { pattern: 'alpha', path: 'notes.md' }, agent())
      expect(text(result)).toBe('Found 1 match\n\nnotes.md\nLine 1: alpha appears here too')
    })

    it('greps a directory target with an include filter', async () => {
      const result = await call('grep', { pattern: 'alpha', path: '.', include: '*.ts' }, agent())
      const output = text(result)
      expect(output).toContain('alpha.ts')
      expect(output).not.toContain('notes.md')
    })

    it('a hostile pattern stays inert (a plain argv element, the world untouched)', async () => {
      // There is no shell layer between the argv vector and rg, so the pattern
      // is a literal regex — but the world-untouched guarantee is the shipped
      // contract, and a future shell-wrapping change must not reintroduce it.
      // The canary name carries no path so the regex stays valid on every
      // platform (a Windows path's backslashes would be regex escapes).
      const canary = join(dir, 'pwned')
      const result = await call('grep', { pattern: '$(touch pwned)' }, agent())
      expect(result.isError).toBe(false) // exit 1: found nothing, executed nothing
      expect(text(result)).toBe('No matches found')
      expect(existsSync(canary)).toBe(false)
    })

    it('a leading-dash pattern is a pattern, not a flag', async () => {
      await writeFile(join(dir, 'dashes.txt'), 'value --flag value\n')
      const result = await call('grep', { pattern: '--flag', path: 'dashes.txt' }, agent())
      expect(text(result)).toBe('Found 1 match\n\ndashes.txt\nLine 1: value --flag value')
    })

    it('classifies a real rg regex error as SEARCH_INVALID_PATTERN', async () => {
      const result = await call('grep', { pattern: '(unclosed' })
      expect(result.isError).toBe(true)
      expect(result.error).toMatchObject({ info: { code: 'SEARCH_INVALID_PATTERN' } })
    })

    it('classifies a missing target as SEARCH_FAILED', async () => {
      const result = await call('grep', { pattern: 'x', path: 'no-such-dir' })
      expect(result.isError).toBe(true)
      expect(result.error).toMatchObject({ info: { code: 'SEARCH_FAILED' } })
    })

    it('greps across newlines when the pattern matches a newline', async () => {
      await writeFile(join(dir, 'multiline.txt'), 'first line\nsecond line\n')
      const viaEscape = await call('grep', { pattern: String.raw`first line\nsecond line`, path: 'multiline.txt' }, agent())
      expect(viaEscape.isError).toBe(false)
      expect(text(viaEscape)).toContain('multiline.txt\nLine 1: first line\nsecond line')

      const viaRawLf = await call('grep', { pattern: 'first line\nsecond line', path: 'multiline.txt' }, agent())
      expect(viaRawLf.isError).toBe(false)
      expect(text(viaRawLf)).toContain('multiline.txt\nLine 1: first line\nsecond line')
    })

    it('honors .gitignore without .git and survives dangling junctions on secondary traversal errors', async () => {
      const tree = join(dir, 'partial-tree')
      await mkdir(join(tree, 'ignored-dir'), { recursive: true })
      await writeFile(join(tree, '.gitignore'), 'ignored-dir/\n')
      await writeFile(join(tree, 'kept.txt'), 'findme inside kept file\n')
      await writeFile(join(tree, 'ignored-dir', 'skip.txt'), 'findme inside ignored file\n')
      await symlink(
        join(tree, 'missing-target'),
        join(tree, 'dangling-junction'),
        process.platform === 'win32' ? 'junction' : 'dir',
      )

      const matched = await call('grep', { pattern: 'findme', path: 'partial-tree' }, agent())
      expect(matched.isError).toBe(false)
      expect(text(matched)).toContain(`${join('partial-tree', 'kept.txt')}\nLine 1: findme inside kept file`)
      expect(text(matched)).not.toContain('skip.txt')

      const empty = await call('grep', { pattern: 'definitely_absent_needle', path: 'partial-tree' }, agent())
      expect(empty.isError).toBe(false)
      expect(text(empty)).toBe('No matches found')

      const missingDirect = await call('grep', { pattern: 'findme', path: 'partial-tree/dangling-junction' }, agent())
      expect(missingDirect.isError).toBe(true)
      expect(missingDirect.error).toMatchObject({ info: { code: 'SEARCH_FAILED' } })
    })
  })

  describe('per-session cwd', () => {
    it('resolves the search in the SESSION workspace, not the process cwd', async () => {
      const sessionDir = await mkdtemp(join(tmpdir(), 'dsh-search-session-'))
      try {
        await writeFile(join(sessionDir, 'only-here.ts'), 'const sessionFile = true\n')
        const agentObj = { session: { header: { id: 'session-int', cwd: sessionDir } } }
        const globbed = await call('glob', { pattern: '*.ts' }, agentObj)
        expect(text(globbed)).toBe('only-here.ts')
        const grepped = await call('grep', { pattern: 'sessionFile' }, agentObj)
        expect(text(grepped)).toContain('only-here.ts\nLine 1: const sessionFile = true')
      } finally {
        await rm(sessionDir, { recursive: true, force: true })
      }
    })
  })

  describe('pre-dispatch cancellation and spawn failures', () => {
    it('a pre-aborted registry call is ABORTED_BEFORE_DISPATCH', async () => {
      const controller = new AbortController()
      controller.abort()
      const result = await ctx.tools.execute({
        callId: ToolCallId(`it-${++callCounter}`),
        name: 'grep',
        arguments: { pattern: 'x' },
        signal: controller.signal,
      })
      expect(result.isError).toBe(true)
      expect(result.error).toMatchObject({ info: { name: 'AbortError', code: TOOL_ABORTED_BEFORE_DISPATCH } })
    })

    it('an unusable session cwd provider rejection is SEARCH_FAILED', async () => {
      const gone = join(dir, 'deleted-session-dir')
      const result = await call('glob', { pattern: '*' }, { session: { header: { id: 'session-int', cwd: gone } } })
      expect(result.isError).toBe(true)
      expect(result.error).toMatchObject({ info: { name: 'SearchError', code: 'SEARCH_FAILED' } })
      expect(text(result)).toContain('subprocess failed before reporting an outcome')
      expect(text(result)).not.toContain('could not start')
    })
  })
})
