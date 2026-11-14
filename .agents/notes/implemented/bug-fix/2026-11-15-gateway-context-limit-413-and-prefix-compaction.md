# Agent Note: Gateway 413 context-limit recovery and prefix-halving compaction

Status: implemented

English | [中文](2026-11-15-gateway-context-limit-413-and-prefix-compaction.zh.md)

## Problem

Pooled Antigravity and Mowan gateways reject oversized model requests with HTTP `413` payloads that explicitly name token context limits (such as `Request context (~274k tokens) exceeds gateway limit (180k tokens)` or `exceeds gateway limit (150k tokens)`) and direct callers to reduce prompt or context size. Without matching context-subject limit wording, [`isContextWindowExceededError`](../../../../packages/llm/llm/src/error.ts) classifies those rejections as `INVALID_REQUEST` rather than `CONTEXT_WINDOW_EXCEEDED`, bypassing overflow compaction recovery.

At the same time, [`@deepseek-ai/dsh-llm-mowan`](../../../../packages/llm/llm-mowan/src/index.ts) can hit gateway token caps before proactive compaction runs if unadvertised models inherit a `1,000,000`-token default window (`650,000` trigger under the `0.65` bundle ratio). When overflow recovery or manual `/compact` runs [`summarizeCompaction`](../../../../packages/compaction/compaction-basic/src/region.ts), sending the full span in one summarization call can itself hit `CONTEXT_WINDOW_EXCEEDED`, while manual `/compact` skips optional tool-output pruning before selecting a span.

## Decision

- **Gateway 413 context classification**: [`isContextWindowExceededError`](../../../../packages/llm/llm/src/error.ts) matches context subjects exceeding gateway or model caps (`CONTEXT_EXCEEDS_LIMIT`) and explicit `"reduce prompt or context size"` instructions so `llm-pi-ai` and `llm-deepseek` normalize gateway token-limit HTTP `413` errors to `CONTEXT_WINDOW_EXCEEDED`, while HTTP byte-size `413` errors (`Payload Too Large`, request-body length limits) stay `INVALID_REQUEST`.
- **`llm-mowan` `DEFAULT_CONTEXT_WINDOW = 180000`**: [`DEFAULT_CONTEXT_WINDOW`](../../../../packages/llm/llm-mowan/src/index.ts) is `180,000`. Under shipped bundle defaults (`thresholdRatio: 0.65`), pressure compaction triggers around `117,000` estimated tokens, below `150k`-`180k` gateway limits, while retaining positive margin (`pressureBudget = 48,928 > 18,314`) under bare `compaction-basic` defaults.
- **`compactNow` pre-pruning and rolling prefix halving**: [`BasicCompactionEngine.compactNow`](../../../../packages/compaction/compaction-basic/src/index.ts) invokes `toolResultPruner?.pruneSession` before `selectCompactableRange` and flushes prune-only reductions when no span remains compactable. Both `compactNow` and `'context-overflow'` recovery delegate to [`compactSpanProgressively`](../../../../packages/compaction/compaction-basic/src/region.ts), which intercepts `CONTEXT_WINDOW_EXCEEDED` after `compaction/summary-error` returns `false`, halves the remaining span at a balanced tool-pair boundary via `selectHalvedPrefixEnd`, and rolls forward from each durable checkpoint (`afterLeadingNode: true` after pass 1) until `end` is covered or a later pass overflows after prior durable progress.

## Testing

Unit tests in `packages/llm/llm`, `packages/llm/llm-pi-ai`, `packages/llm/llm-deepseek`, and `packages/llm/llm-mowan` verify `CONTEXT_WINDOW_EXCEEDED` normalization for gateway `413` (`180k` and `150k`) errors, `INVALID_REQUEST` preservation for plain HTTP `413` byte limits, and `180,000` default `contextWindow` resolution. Unit tests in `packages/compaction/compaction-basic` verify single-split and multi-round prefix halving, rolling continuation past carry-over checkpoints, early return preserving durable checkpoints when a trailing span overflows, `CONTEXT_WINDOW_EXCEEDED` propagation when pass 1 overflows or `compaction/summary-error` rejects, and `compactNow` pre-pruning (post-prune compaction, prune-only flush with `null` return, and absent pruner).

## Alternatives considered

- **Classify all HTTP `413` errors as context overflow** — rejected because upload or body-buffer HTTP `413` errors are byte limits rather than context token limits and cannot be resolved by transcript compaction.
- **Set `DEFAULT_CONTEXT_WINDOW` to `150,000`** — rejected because bare default `compaction-basic` config computes `pressureBudget = 18,928 <= retainTokens = 24,000` (`O = 65,536`, `B = 65,536`) and fails config validation outside bundle overrides.
- **Split spans by raw token count without tool-pair checks** — rejected because every intermediate checkpoint must keep balanced tool calls and results on the session surface in case a later rolling pass stops.

## Consequences

Gateway HTTP `413` token-limit errors enter [compaction overflow recovery](../architecture/2026-07-10-after-call-compaction-pressure-and-overflow-recovery.md) and compact iteratively when full-span summarization also exceeds capacity. If pass 1 fails even on the smallest balanced prefix or an oversized payload triggers byte-size `413`, recovery still surfaces the provider error instead of looping.
