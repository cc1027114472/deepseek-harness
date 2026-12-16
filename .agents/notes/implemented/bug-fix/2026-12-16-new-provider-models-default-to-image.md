# Agent Note: New provider models default to text and image

Status: implemented

English | [中文](2026-12-16-new-provider-models-default-to-image.zh.md)

## Problem

A provider added through the Models page serves models that read attached images, yet every model without an explicit modality declaration resolved to text only. The route fallback in `llm-pi-ai` was `DEFAULT_INPUT = ['text']` ([config.ts](../../../../packages/llm/llm-pi-ai/src/config.ts)), and the `llm-deepseek` catalog schema defaulted `inputModalities` the same way. Because `read_image`, MCP image results, and ACP image messages refuse an image unless the active model declares `image`, a freshly added gateway rejected a screenshot until the user opened each model row and checked Image.

## Decision

- **The route fallback accepts images.** `DEFAULT_INPUT` in `llm-pi-ai` is `['text', 'image']`, and that constant is both the schema default of a route's `defaultInput` and the value model resolution applies when neither the entry nor the installed catalog declares modalities ([catalog.ts](../../../../packages/llm/llm-pi-ai/src/catalog.ts)).
- **DeepSeek catalog entries default the same way.** The `catalogModel.inputModalities` schema default and the resolve fallback in `llm-deepseek` are `['text', 'image']` ([config.ts](../../../../packages/llm/llm-deepseek/src/config.ts)). The shipped `deepseek-v4-pro` entry declares `['text']` explicitly so the official catalog keeps describing that model accurately.
- **Model ids absent from a DeepSeek catalog stay text-only.** `modelInfo` still synthesizes `['text']` for an id the `models` list does not describe, because the Messages image path reads `connection.models` for the per-model budgets and would otherwise advertise an image capability its own serializer refuses ([model-info.ts](../../../../packages/llm/llm-deepseek/src/model-info.ts)).
- **The Models page displays the same fallback.** `ModelInputTypes` falls back to `['text', 'image']` when neither the row nor the installed catalog supplies a selection ([ModelInputTypes.tsx](../../../../packages/client/ui-settings-models/src/client/ModelInputTypes.tsx)).

## Testing

`pnpm vitest run packages/llm packages/client/ui-settings-models` passes, including the modality expectations that previously pinned the text-only default in `llm-pi-ai`, `llm-deepseek`, and the Models page component suites. `apps/web/tests/models-settings.e2e.ts` and `apps/web/tests/onboarding-deepseek-config.e2e.ts` assert the new default for a row added through the create card.

## Alternatives considered

- **Keep the text-only floor and let each provider opt in.** Rejected: every newly added provider needed the same per-row edit before it could accept an attachment, and the Models page already presents both checkboxes as the model's declared input types.
- **Change only the displayed default and leave the adapter fallback text-only.** Rejected: the row would show Image checked while `resolveModelInfo` still reported text only, so the image would be refused after the user saw it enabled.
- **Make every DeepSeek model id image-capable, including uncatalogued ones.** Rejected: `prepareImages` requires a `connection.models` entry to resolve per-model image budgets and refuses image content for a model it cannot find, so the claim would be unfulfillable.

## Consequences

- **Over-claiming becomes the default outcome.** A model whose endpoint does not serve images is refused by the provider after prompt admission rather than by `read_image` before attachment; the durable image stays in history, so switching that session to a narrower declaration is the repair.
- **A text-only model needs an explicit declaration.** Catalog entries shipped for models without vision — such as `deepseek-v4-pro` — must state `['text']`, and user-added text-only entries must do the same.
- **A gateway that lists models without modalities gains them silently.** Discovery adopts the listing as-is, so adopted models inherit the image capability from the route fallback instead of requiring a per-model edit.
