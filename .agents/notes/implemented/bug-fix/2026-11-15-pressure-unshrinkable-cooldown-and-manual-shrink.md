# Agent Note: Automatic pressure cooldown on non-shrinking spans and manual shrink bypass

Status: implemented

English | [中文](2026-11-15-pressure-unshrinkable-cooldown-and-manual-shrink.zh.md)

## Problem

In multi-step turns where recent retained tail tokens consume nearly the entire context budget, `selectCompactableRange` can return a small leading prefix whose route-priced token count is smaller than the framed summary produced by the compaction prompt (for example, `147` shadowed tokens vs `440` framed summary tokens). When `summarizeCompaction` throws `summary is not smaller than the shadowed content`, `agent/pre-step` logs a warning and continues the turn; on the very next tool step, `selectCompactableRange` picks the same unshrinkable span again, repeating failed LLM summarization calls and `compaction/start`/`compaction/end` error markers on every step (`145` consecutive failures observed in one turn).

In addition, `compactSurfaceRegion` enforced the shrink check even on manual `/compact` (`options.owner === null`), conflicting with the existing manual compaction contract tested in [`manual-compaction.spec.ts`](../../../../packages/compaction/compaction-basic/tests/manual-compaction.spec.ts).

## Decision

- **Require shrink only for automatic owners**: [`compactSurfaceRegion`](../../../../packages/compaction/compaction-basic/src/region.ts) passes `requireShrink = options.owner !== null` to `summarizeCompaction`, and non-shrinking automatic compactions throw [`SummaryNotSmallerError`](../../../../packages/compaction/compaction-basic/src/region.ts) carrying both `framedSummaryTokens` and `shadowedTokens`. Manual `/compact` (`owner: null`) commits regardless of summary size.
- **Per-agent cooldown on `SummaryNotSmallerError`**: [`BasicCompactionEngine`](../../../../packages/compaction/compaction-basic/src/index.ts) records `{ replaceGeneration, framedSummaryTokens }` in a per-`Agent` `WeakMap` when `'pressure'` compaction throws `SummaryNotSmallerError`. Subsequent `'pressure'` calls return early without calling `compactRegion` while `session.surface.replaceGeneration` matches and `spanRouteTokens(measurement, range.start, range.end) <= framedSummaryTokens`. Once `replaceGeneration` advances (via pruning, overflow recovery, or `/compact`) or the compactable span grows strictly past `framedSummaryTokens`, the cooldown clears and pressure compaction runs again.

## Testing

All `199` tests across `packages/compaction/compaction-basic/tests` and `packages/compaction/compaction-image-offload/tests` pass, including `allows manual compaction to succeed even when summary is larger than shadowed content` (`37/37` in `manual-compaction.spec.ts`), `8/8` in `compaction-loop-repro.spec.ts`, and three new tests in `compaction-basic.spec.ts` covering cooldown suppression after `SummaryNotSmallerError`, resumption after span growth or `replaceGeneration` advancement, and non-suppression of unrelated summarizer errors.

## Alternatives considered

- **Silently return `null` on the first `SummaryNotSmallerError` without throwing** — rejected because direct `compactIfNeeded` callers and existing tests expect the first non-shrinking failure to surface once.
- **Add a fixed token floor (such as `+1024` tokens) before retrying** — rejected because small synthetic windows (such as `400`-token loop tests) cannot accumulate `+1024` tokens before completing, whereas `spanRouteTokens > framedSummaryTokens` is both necessary and exact for the observed summary size.

## Consequences

Unshrinkable automatic pressure spans fail and log once per surface generation instead of looping on every tool step, while `'context-overflow'` (`retainTokens = 0`) and manual `/compact` remain unaffected. If the summarizer output grows proportionally faster than the prefix across later steps, one extra attempt can still occur whenever `spanRouteTokens` crosses the previous `framedSummaryTokens`, updating the cooldown threshold to the new framed count.
