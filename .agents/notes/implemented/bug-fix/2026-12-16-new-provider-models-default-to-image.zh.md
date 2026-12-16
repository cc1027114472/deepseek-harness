# Agent Note: 新增提供商的模型默认接受文本和图片

Status: implemented

[English](2026-12-16-new-provider-models-default-to-image.md) | 中文

## Problem

通过 Models 页面新增的提供商所服务的模型能够读取附加图片，但每个未显式声明模态的模型都会解析为纯文本。`llm-pi-ai` 的路由回退值原本是 `DEFAULT_INPUT = ['text']`（[config.ts](../../../../packages/llm/llm-pi-ai/src/config.ts)），`llm-deepseek` 的模型目录 schema 也以同样方式默认 `inputModalities`。由于 `read_image`、MCP 图片结果与 ACP 图片消息只在当前模型声明了 `image` 时才放行图片，新添加的网关会拒绝截图，直到用户逐行打开模型并勾选「图片」。

## Decision

- **路由回退值接受图片。** `llm-pi-ai` 的 `DEFAULT_INPUT` 为 `['text', 'image']`，该常量同时是路由 `defaultInput` 的 schema 默认值，也是条目与已安装目录都没有声明模态时模型解析采用的值（[catalog.ts](../../../../packages/llm/llm-pi-ai/src/catalog.ts)）。
- **DeepSeek 目录条目采用同样的默认值。** `llm-deepseek` 的 `catalogModel.inputModalities` schema 默认值与解析回退值都是 `['text', 'image']`（[config.ts](../../../../packages/llm/llm-deepseek/src/config.ts)）。随附的 `deepseek-v4-pro` 条目显式声明 `['text']`，使官方目录继续如实描述该模型。
- **不在 DeepSeek 目录中的模型 id 仍为纯文本。** `modelInfo` 对 `models` 列表未描述的 id 仍合成 `['text']`，因为 Messages 图片路径从 `connection.models` 读取按模型的图片预算，否则就会声明一个其自身序列化会拒绝的能力（[model-info.ts](../../../../packages/llm/llm-deepseek/src/model-info.ts)）。
- **Models 页面显示同一回退值。** 当模型行与已安装目录都没有给出选择时，`ModelInputTypes` 回退为 `['text', 'image']`（[ModelInputTypes.tsx](../../../../packages/client/ui-settings-models/src/client/ModelInputTypes.tsx)）。

## Testing

`pnpm vitest run packages/llm packages/client/ui-settings-models` 通过，包括 `llm-pi-ai`、`llm-deepseek` 与 Models 页面组件套件中原先钉住纯文本默认值的模态断言。`apps/web/tests/models-settings.e2e.ts` 与 `apps/web/tests/onboarding-deepseek-config.e2e.ts` 断言创建卡片新增行的新默认值。

## Alternatives considered

- **保留纯文本底线，由每个提供商自行选择加入。** 未采用：每个新增提供商都要完成同样的逐行编辑才能接收附件，而 Models 页面本就把两个复选框当作模型声明的输入类型。
- **只改显示的默认值，适配器回退值仍为纯文本。** 未采用：模型行会显示「图片」已勾选，而 `resolveModelInfo` 仍报告纯文本，图片在用户看到启用之后才被拒绝。
- **让所有 DeepSeek 模型 id 都支持图片，包括未编目的 id。** 未采用：`prepareImages` 需要 `connection.models` 条目来解析按模型的图片预算，对找不到的模型直接拒绝图片内容，该声明无法兑现。

## Consequences

- **过度声明成为默认结果。** 端点并不提供图片的模型会在提示词准入之后由提供商拒绝，而不是在附加前由 `read_image` 拒绝；持久图片仍留在历史中，因此把该会话切换到更窄的声明才是修复方式。
- **纯文本模型需要显式声明。** 为无视觉能力模型随附的目录条目——例如 `deepseek-v4-pro`——必须写明 `['text']`，用户新增的纯文本条目同样如此。
- **不报告模态的网关会静默获得图片能力。** 发现流程原样采纳列表，因此采纳的模型会从路由回退值继承图片能力，而不再需要逐模型编辑。
