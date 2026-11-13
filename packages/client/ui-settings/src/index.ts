/** Host registration of shared Web and desktop developer-tool preferences. */
import type {} from '@deepseek-ai/dsh-settings'

import type { Volatile, Context } from '@deepseek-ai/cordis'

import z from '@deepseek-ai/schemastery'
import { DeveloperToolsSettingsFields } from './developer-tools-settings.ts'

/** Runtime preferences projected to the browser. */
export interface Config {
  /** Whether developer mode is enabled. */
  enabled: Volatile<boolean>
  /** Whether restricted model protocols are exposed when developer mode is enabled. */
  restrictedProtocols: Volatile<boolean>
  /** Whether the agent preset picker is shown when developer mode is enabled. */
  presetPicker: Volatile<boolean>
  /** Whether the trajectory view is shown when developer mode is enabled. */
  trajectoryView: Volatile<boolean>
  /** Whether deliverable code diffs are shown when developer mode is enabled. */
  codeDiff: Volatile<boolean>
  /** Whether interactive HTML previews are enabled when developer mode is enabled. */
  interactiveHtmlPreview: Volatile<boolean>
}

/** Live preferences projected to the browser. */
export const Config = z.object({
  enabled: DeveloperToolsSettingsFields['enabled'].volatile(),
  restrictedProtocols: DeveloperToolsSettingsFields['restrictedProtocols'].volatile(),
  presetPicker: DeveloperToolsSettingsFields['presetPicker'].volatile(),
  trajectoryView: DeveloperToolsSettingsFields['trajectoryView'].volatile(),
  codeDiff: DeveloperToolsSettingsFields['codeDiff'].volatile(),
  interactiveHtmlPreview: DeveloperToolsSettingsFields['interactiveHtmlPreview'].volatile(),
})

/** Host preferences are consumed through the configuration form projection.
 * @param ctx Plugin context used for optional settings presentation.
 */
export function apply(ctx: Context): void {
  ctx.inject(['settings'], (child) => { child.effect(() => child.settings.configure({ auto: false }, ctx.fiber)) })
}
