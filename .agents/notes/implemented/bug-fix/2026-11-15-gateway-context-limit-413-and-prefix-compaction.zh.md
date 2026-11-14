# Agent Note: 网关 413 上下文超限恢复与前缀二分压缩

Status: implemented

[English](2026-11-15-gateway-context-limit-413-and-prefix-compaction.md) | 中文

## Problem

Antigravity 与 Mowan 共享网关在请求过大时会返回 HTTP `413` 错误，在报错中明确指出 token 上下文超限（例如 `Request context (~274k tokens) exceeds gateway limit (180k tokens)` 或 `exceeds gateway limit (150k tokens)`）并要求缩减 prompt 或 context 大小。若未覆盖“上下文主体超出网关上限”这类表述，[`isContextWindowExceededError`](../../../../packages/llm/llm/src/error.ts) 会将这类拒绝归类为 `INVALID_REQUEST` 而非 `CONTEXT_WINDOW_EXCEEDED`，导致自动溢出压缩恢复被跳过。

同时，若未声明窗口大小的模型继承 [`@deepseek-ai/dsh-llm-mowan`](../../../../packages/llm/llm-mowan/src/index.ts) 的 `1,000,000` 默认上限，在随包附带的 `0.65` 阈值比例下要到约 `650,000` 估算 token 才触发主动压缩，远高于 `150k`-`180k` 网关限制；当溢出恢复或手动 `/compact` 随后通过 [`summarizeCompaction`](../../../../packages/compaction/compaction-basic/src/region.ts) 一次性摘要整段历史时，摘要请求自身也可能触发 `CONTEXT_WINDOW_EXCEEDED`，且手动 `/compact` 在选择压缩区间前跳过了可选工具输出裁剪。

## Decision

- **网关 413 上下文分类**：[`isContextWindowExceededError`](../../../../packages/llm/llm/src/error.ts) 识别上下文主体超出网关或模型上限（`CONTEXT_EXCEEDS_LIMIT`）及 `"reduce prompt or context size"` 提示，使 `llm-pi-ai` 与 `llm-deepseek` 将网关 token 限制 HTTP `413` 归类为 `CONTEXT_WINDOW_EXCEEDED`；字节级 HTTP `413`（`Payload Too Large`、请求体长度超限）仍保持 `INVALID_REQUEST`。
- **将 `llm-mowan` `DEFAULT_CONTEXT_WINDOW` 设为 `180000`**：[`DEFAULT_CONTEXT_WINDOW`](../../../../packages/llm/llm-mowan/src/index.ts) 设为 `180,000`。配合默认包配置（`thresholdRatio: 0.65`），主动压缩约在 `117,000` 估算 token 触发，低于 `150k`-`180k` 网关上限，同时在裸 `compaction-basic` 默认预算下保留正裕度（`pressureBudget = 48,928 > 18,314`）。
- **`compactNow` 预裁剪与滚动前缀二分**：[`BasicCompactionEngine.compactNow`](../../../../packages/compaction/compaction-basic/src/index.ts) 在区间选择前调用 `toolResultPruner?.pruneSession`，若裁剪后已无剩余可压缩区间则持久化 flush 仅裁剪产生的表面缩减。`compactNow` 与 `'context-overflow'` 恢复均通过 [`compactSpanProgressively`](../../../../packages/compaction/compaction-basic/src/region.ts) 执行：在 `compaction/summary-error` 返回 `false` 后捕获 `CONTEXT_WINDOW_EXCEEDED`，通过 `selectHalvedPrefixEnd` 在工具配对平衡边界折半前缀并滚动推进（首轮之后设 `afterLeadingNode: true` 跳过结转检查点），直至覆盖目标尾界或后续滚动轮在已有持久进度后再次溢出并返回已提交结果。

## Testing

`packages/llm/llm`、`packages/llm/llm-pi-ai`、`packages/llm/llm-deepseek` 与 `packages/llm/llm-mowan` 的单元测试验证了网关 `413`（`180k` 与 `150k`）向 `CONTEXT_WINDOW_EXCEEDED` 的映射、普通 HTTP `413` 字节错误保持 `INVALID_REQUEST`，以及默认 `180,000` `contextWindow` 解析。`packages/compaction/compaction-basic` 的单元测试覆盖单次分割与多轮二分、跨结转检查点滚动续压、尾部不可分片段溢出时保留已提交进度的提前返回、首轮最小平衡前缀仍溢出或 `compaction/summary-error` 回退失败时透传 `CONTEXT_WINDOW_EXCEEDED`，以及 `compactNow` 预裁剪（裁剪后压缩、仅裁剪 flush 返回 `null`、缺少 pruner 时正常跳过）。

## Alternatives considered

- **将所有 HTTP `413` 均视作上下文溢出** — 未采用，因为上传体积或请求体缓冲限制导致的 HTTP `413` 属于字节超限而非 token 上下文超限，对话摘要无法修复。
- **将 `DEFAULT_CONTEXT_WINDOW` 设为 `150,000`** — 未采用，因为裸 `compaction-basic` 默认配置在 `W = 150,000`（`O = 65,536`、`B = 65,536`）下算出 `pressureBudget = 18,928 <= retainTokens = 24,000`，会在未覆盖 `maxTokens` 的环境中触发配置校验失败。
- **仅按原始 token 数分割而不校验工具配对** — 未采用，因为每个中间检查点必须在会话表面维持工具调用与结果的成对平衡，确保后续轮次中止时状态依然合法。

## Consequences

网关 HTTP `413` token 上限错误会进入[压缩溢出恢复](../architecture/2026-07-10-after-call-compaction-pressure-and-overflow-recovery.zh.md)，并在整段摘要自身超限时触发迭代式前缀二分压缩。若首轮最小平衡单元依然超过网关上限或请求体因超大图片等触发字节级 `413`，恢复链路仍会向上抛出原始错误而不会死循环。
