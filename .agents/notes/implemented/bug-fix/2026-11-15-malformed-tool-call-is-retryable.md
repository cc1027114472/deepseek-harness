# Agent Note: Malformed tool-call stops classify as MALFORMED_TOOL_CALL and retry by default

Status: implemented

English | [中文](2026-11-15-malformed-tool-call-is-retryable.zh.md)

## Problem

Gemini providers behind `@earendil-works/pi-ai` intermittently abort decoding a tool call with `FinishReason.MALFORMED_FUNCTION_CALL` (or `UNEXPECTED_TOOL_CALL`), often after streaming partial unparsed call syntax text. Upstream pi-ai surfaces those stops as in-band error messages formatted `"Provider stopped with: MALFORMED_FUNCTION_CALL"` or `"Provider stopped with: UNEXPECTED_TOOL_CALL"`, which previously fell through `classifyPiAiError()` to the non-retryable `'PI_AI_ERROR'` fallback and aborted multi-tool agent and subagent runs even when retrying the identical durable request succeeds.

## Decision

`@deepseek-ai/dsh-llm` exports the canonical `MALFORMED_TOOL_CALL_CODE` (`'MALFORMED_TOOL_CALL'`) constant and includes it in `DEFAULT_RETRYABLE_CODES`. `dsh-llm-pi-ai` classifies `Provider stopped with: MALFORMED_FUNCTION_CALL` and `Provider stopped with: UNEXPECTED_TOOL_CALL` as `MALFORMED_TOOL_CALL_CODE`, leaving policy refusals (`PROHIBITED_CONTENT`, `SAFETY`, `BLOCKLIST`, `SPII`) and `"An unknown error occurred"` on non-retryable `'PI_AI_ERROR'`. Because an error attempt settles in `assistant/attempt` with `outcome: 'error'` and commits neither an assistant message nor tool calls to derived history, `dsh-llm-retry` repeats the request under the standard bounded normal budget (`DEFAULT_MAX_RETRIES = 7`).

This follows the recovery criteria in [bounded LLM request recovery](../architecture/2026-06-21-bounded-llm-request-recovery.md) and parallels [default normal policy retries QUOTA](../feature/2026-08-21-default-normal-retries-quota.md).

## Alternatives considered

**Keep `MALFORMED_FUNCTION_CALL` on `PI_AI_ERROR` or add `PI_AI_ERROR` to `DEFAULT_RETRYABLE_CODES`** — rejected: folding malformed tool syntax into `PI_AI_ERROR` either abandons recoverable Gemini runs or makes content-filter stops such as `PROHIBITED_CONTENT` and `SAFETY` retryable.

**Synthesize or salvage partial `call:...` text into tool calls in the adapter** — rejected: reconstructing malformed tool calls violates the [bounded recovery architecture](../architecture/2026-06-21-bounded-llm-request-recovery.md) rule against repairing malformed arguments or leaking model-unintended retry state into durable messages.

**Add a custom retry prompt explaining the malformed tool call** — rejected: inserting synthetic correction messages alters model-visible history on a transport-equivalent retry; replaying the untouched durable request already recovers reliably.

## Consequences

Default normal retry policy spends up to seven retries with bounded backoff on `MALFORMED_TOOL_CALL` without committing leaked partial call text to derived history, while policy refusals and unknown stops still fail immediately unless always mode is enabled. Tests that pin `DEFAULT_RETRYABLE_CODES` include `MALFORMED_TOOL_CALL`, and `dsh-llm-pi-ai` pins both SSE fixtures (`MALFORMED_FUNCTION_CALL` vs `PROHIBITED_CONTENT`).
