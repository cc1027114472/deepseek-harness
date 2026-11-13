/** Shared Web and desktop developer-tool preference stored by the Host. */
import z from '@deepseek-ai/schemastery'

/** Namespace for developer UI and HTML preview capabilities. */
export const DEVELOPER_TOOLS_NAMESPACE = 'ui-settings'

/** Individual capabilities gated under Developer Mode. */
export type DeveloperModeFeatureKey =
  | 'restrictedProtocols'
  | 'presetPicker'
  | 'trajectoryView'
  | 'codeDiff'
  | 'interactiveHtmlPreview'

/** Persisted developer-mode choice. */
export interface DeveloperToolsSettings {
  /** Enable developer mode and allow gated capabilities to be shown. */
  enabled: boolean
  /** Expose restricted model provider protocols (such as Google Generative AI). */
  restrictedProtocols?: boolean
  /** Show the Agent Preset picker and preset management section. */
  presetPicker?: boolean
  /** Show the session trajectory diagnostic view. */
  trajectoryView?: boolean
  /** Show code diff summaries on turn deliverables. */
  codeDiff?: boolean
  /** Enable interactive HTML previews in the document preview sidebar. */
  interactiveHtmlPreview?: boolean
}

/** New installations default to Developer Mode disabled (hidden). */
export const DeveloperToolsSettingsFields = {
  enabled: z.boolean().default(false),
  restrictedProtocols: z.boolean().default(true),
  presetPicker: z.boolean().default(true),
  trajectoryView: z.boolean().default(true),
  codeDiff: z.boolean().default(true),
  interactiveHtmlPreview: z.boolean().default(true),
}

/** Schema for shared configuration values. */
export const DeveloperToolsSettingsSchema = z.object(DeveloperToolsSettingsFields)
