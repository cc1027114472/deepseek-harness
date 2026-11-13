/** One accepted preference drives every developer-tool consumer. */
import { createSnapshotStore, type ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type { DeveloperModeFeatureKey, DeveloperToolsSettings } from '../developer-tools-settings.ts'
import type { ConfigForm } from './config-form-types.ts'

const FEATURE_KEYS: readonly DeveloperModeFeatureKey[] = [
  'restrictedProtocols',
  'presetPicker',
  'trajectoryView',
  'codeDiff',
  'interactiveHtmlPreview',
]

function defaultLocalSettings(): Required<DeveloperToolsSettings> {
  return {
    enabled: false,
    restrictedProtocols: true,
    presetPicker: true,
    trajectoryView: true,
    codeDiff: true,
    interactiveHtmlPreview: true,
  }
}

/** Shared preference; Host-backed features stay disabled until an accepted value arrives. */
export class DeveloperToolsPreference {
  /** Accepted enablement, observable through renderer-bound hooks. */
  readonly enabled: ObservableSnapshot<boolean>
  /** Effective per-feature enablement (requires Developer Mode enabled plus the feature toggle). */
  readonly features: Readonly<Record<DeveloperModeFeatureKey, ObservableSnapshot<boolean>>>
  private readonly local = createSnapshotStore<Required<DeveloperToolsSettings>>(defaultLocalSettings())

  /**
   * @param scope - settings-owned namespace controller.
   */
  constructor(private readonly scope: ConfigForm<DeveloperToolsSettings>) {
    this.enabled = this.deriveSnapshot(
      () => this.local.getSnapshot().enabled,
      () => scope.getSnapshot().value?.enabled ?? false,
    )
    this.features = Object.fromEntries(FEATURE_KEYS.map(key => [
      key,
      this.deriveSnapshot(
        () => this.local.getSnapshot().enabled && this.local.getSnapshot()[key],
        () => (scope.getSnapshot().value?.enabled ?? false) && (scope.getSnapshot().value?.[key] ?? true),
      ),
    ])) as Readonly<Record<DeveloperModeFeatureKey, ObservableSnapshot<boolean>>>
  }

  private deriveSnapshot(readLocal: () => boolean, readScope: () => boolean): ObservableSnapshot<boolean> {
    if (this.scope.getSnapshot().mode === 'memory') {
      return {
        getSnapshot: readLocal,
        subscribe: (listener) => {
          let previous = readLocal()
          return this.local.subscribe(() => {
            const next = readLocal()
            if (next === previous) return
            previous = next
            listener()
          })
        },
      }
    }
    return {
      getSnapshot: readScope,
      subscribe: (listener) => {
        let previous = readScope()
        return this.scope.subscribe(() => {
          const next = readScope()
          if (next === previous) return
          previous = next
          listener()
        })
      },
    }
  }

  /**
   * Persist a Host choice with ordered writes, or update the shared browser-local choice.
   * @param enabled - requested developer-mode state.
   * @returns settlement after local publication or Host acceptance; rejects after a refused write recovers.
   */
  async setEnabled(enabled: boolean): Promise<void> {
    if (this.scope.getSnapshot().mode === 'memory') {
      this.local.set({ ...this.local.getSnapshot(), enabled })
      return
    }
    if (!await this.scope.set('enabled', enabled)) throw new Error('Developer tools preference was not saved')
  }

  /**
   * Persist an individual Developer Mode sub-feature toggle.
   * @param key - sub-feature identifier.
   * @param enabled - requested feature state when Developer Mode is active.
   * @returns settlement after local publication or Host acceptance.
   */
  async setFeatureEnabled(key: DeveloperModeFeatureKey, enabled: boolean): Promise<void> {
    if (this.scope.getSnapshot().mode === 'memory') {
      this.local.set({ ...this.local.getSnapshot(), [key]: enabled })
      return
    }
    if (!await this.scope.set(key, enabled)) throw new Error('Developer tools preference was not saved')
  }
}
