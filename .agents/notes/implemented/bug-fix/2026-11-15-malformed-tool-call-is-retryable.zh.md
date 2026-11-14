# Agent Note: 畸形工具调用中止归类为 MALFORMED_TOOL_CALL 并默认重试

Status: implemented

[English](2026-11-15-malformed-tool-call-is-retryable.md) | 中文

## 问题

`@earendil-works/pi-ai` 背后的 Gemini 提供方在解码工具调用时，偶尔会以 `FinishReason.MALFORMED_FUNCTION_CALL`（或 `UNEXPECTED_TOOL_CALL`）中止生成，且通常先流式输出部分未解析的调用语法文本。上游 pi-ai 将这类中止格式化为带内错误消息 `"Provider stopped with: MALFORMED_FUNCTION_CALL"` 或 `"Provider stopped with: UNEXPECTED_TOOL_CALL"`；分类逻辑会落入不可重试的 `'PI_AI_ERROR'` 回退分支，从而在原样重发同一持久请求本可成功时直接中断多工具 agent 与 subagent 运行。

## 决策

`@deepseek-ai/dsh-llm` 导出规范常量 `MALFORMED_TOOL_CALL_CODE`（`'MALFORMED_TOOL_CALL'`）并将其加入 `DEFAULT_RETRYABLE_CODES`。`dsh-llm-pi-ai` 将 `Provider stopped with: MALFORMED_FUNCTION_CALL` 与 `Provider stopped with: UNEXPECTED_TOOL_CALL` 归类为 `MALFORMED_TOOL_CALL_CODE`，同时将策略拒绝（`PROHIBITED_CONTENT`、`SAFETY`、`BLOCKLIST`、`SPII`）以及 `"An unknown error occurred"` 保留在不可重试的 `'PI_AI_ERROR'` 上。由于失败尝试在 `assistant/attempt` 中以 `outcome: 'error'` 结算，既不向派生历史提交 assistant 消息也不提交工具调用，`dsh-llm-retry` 按标准有界 normal 预算（`DEFAULT_MAX_RETRIES = 7`）重放该请求。

该决策遵循[有界 LLM 请求恢复](../architecture/2026-06-21-bounded-llm-request-recovery.zh.md)的恢复准则，并与[默认 normal 策略重试 QUOTA](../feature/2026-08-21-default-normal-retries-quota.zh.md) 保持一致。

## 曾考虑的替代方案

**把 `MALFORMED_FUNCTION_CALL` 留在 `PI_AI_ERROR` 或将 `PI_AI_ERROR` 加入 `DEFAULT_RETRYABLE_CODES`**：不予采纳。若混淆畸形工具语法与通用 `PI_AI_ERROR`，要么放弃可恢复的 Gemini 运行，要么让 `PROHIBITED_CONTENT`、`SAFETY` 等内容过滤中止变成可重试。

**在适配器中拼接或修复部分 `call:...` 文本为工具调用**：不予采纳。重建畸形工具调用违背[有界恢复架构](../architecture/2026-06-21-bounded-llm-request-recovery.zh.md)禁止修复畸形参数或向持久消息泄露非模型意图状态的原则。

**追加自定义纠正提示词向模型解释畸形工具调用**：不予采纳。插入合成纠正消息会改变模型可见历史，而原样重放未改动的持久请求已经能够稳定恢复。

## 后果

默认 normal 重试策略会对 `MALFORMED_TOOL_CALL` 执行最多七次有界退避重试，且不会把泄露的部分调用文本提交进派生历史；策略拒绝与未知中止在未启用 always mode 时仍立即失败。固定 `DEFAULT_RETRYABLE_CODES` 的测试需包含 `MALFORMED_TOOL_CALL`，`dsh-llm-pi-ai` 同时用 SSE 夹具锁定 `MALFORMED_FUNCTION_CALL` 与 `PROHIBITED_CONTENT` 的区分。
