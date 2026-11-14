# Agent Note: 非缩减压力区间的自动冷却与手动压缩免缩减校验

Status: implemented

[English](2026-11-15-pressure-unshrinkable-cooldown-and-manual-shrink.md) | 中文

## Problem

在多步工具调用的轮次中，当最近保留的尾部几乎占满预算时，`selectCompactableRange` 可能只选出一段很短的前缀区间，其按路由计价的 token 数小于压缩提示词生成的带框摘要长度（例如 `147` 个被遮蔽 token 对比 `440` 个带框摘要 token）。当 `summarizeCompaction` 抛出 `summary is not smaller than the shadowed content` 后，`agent/pre-step` 记录警告并继续执行本轮；紧接着下一步工具调用回来时，`selectCompactableRange` 会再次选中同一段无法缩小的区间，导致每一步都重复发起注定失败的 LLM 摘要请求并写入 `compaction/start`/`compaction/end` 错误标记（实测单轮内连续失败 `145` 次）。

此外，`compactSurfaceRegion` 对手动 `/compact`（`options.owner === null`）同样强制执行缩减检查，与 [`manual-compaction.spec.ts`](../../../../packages/compaction/compaction-basic/tests/manual-compaction.spec.ts) 中既有的手动压缩行为约定冲突。

## Decision

- **仅对自动压缩强制要求缩减**：[`compactSurfaceRegion`](../../../../packages/compaction/compaction-basic/src/region.ts) 将 `requireShrink = options.owner !== null` 传入 `summarizeCompaction`，自动压缩未能缩小时抛出携带 `framedSummaryTokens` 与 `shadowedTokens` 的 [`SummaryNotSmallerError`](../../../../packages/compaction/compaction-basic/src/region.ts)；手动 `/compact`（`owner: null`）无论摘要长度如何均正常提交。
- **按 `Agent` 维度记录 `SummaryNotSmallerError` 冷却**：[`BasicCompactionEngine`](../../../../packages/compaction/compaction-basic/src/index.ts) 在 `'pressure'` 触发抛出 `SummaryNotSmallerError` 时，在按 `Agent` 索引的 `WeakMap` 中记录 `{ replaceGeneration, framedSummaryTokens }`。后续 `'pressure'` 调用只要 `session.surface.replaceGeneration` 未变且 `spanRouteTokens(measurement, range.start, range.end) <= framedSummaryTokens`，便直接提前返回而不调用 `compactRegion`。当 `replaceGeneration` 推进（经裁剪、溢出恢复或 `/compact`）或可压缩前缀严格超过 `framedSummaryTokens` 时，冷却自动清除并重新尝试压力压缩。

## Testing

`packages/compaction/compaction-basic/tests` 与 `packages/compaction/compaction-image-offload/tests` 下全部 `199` 个测试均通过，包括 `manual-compaction.spec.ts` 中的 `allows manual compaction to succeed even when summary is larger than shadowed content`（`37/37`）、`compaction-loop-repro.spec.ts`（`8/8`），以及 `compaction-basic.spec.ts` 新增的 3 项测试（覆盖 `SummaryNotSmallerError` 后的冷却跳过、区间增长或 `replaceGeneration` 推进后恢复重试，以及普通摘要失败不被抑制）。

## Alternatives considered

- **首次遇到 `SummaryNotSmallerError` 时直接静默返回 `null`** — 未采用，因为直接调用 `compactIfNeeded` 的调用方与既有测试预期首次非缩减失败应当显式暴露并记录一次。
- **在重试前附加固定 token 增量门槛（如 `+1024`）** — 未采用，因为小窗口测试场景（如 `400`-token 循环测试）在结束前无法累计 `+1024` token，而 `spanRouteTokens > framedSummaryTokens` 恰好对应突破上次摘要长度的精确必要条件。

## Consequences

无法缩小的自动压力区间在每个表面代际仅失败并记录一次，不再在每个工具步重复循环，同时 `'context-overflow'`（`retainTokens = 0`）与手动 `/compact` 行为不受影响。若后续步骤增长后摘要体积仍同步超过前缀，则当 `spanRouteTokens` 越过前一次 `framedSummaryTokens` 时会再尝试一次并刷新冷却阈值。
