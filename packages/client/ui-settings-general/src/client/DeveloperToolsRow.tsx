/** General Settings control for shared developer-mode visibility and granular feature toggles. */
import { useState } from 'react'
import { Switch } from '@deepseek-ai/dsh-client-ui-primitives'
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type { DeveloperModeFeatureKey } from '@deepseek-ai/dsh-client-ui-settings/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import css from './DeveloperToolsRow.module.css'

/** Accepted setting and ordered mutation supplied by the settings owner. */
export interface DeveloperToolsRowInjected {
  hooks: {
    developerTools: ObservableSnapshot<boolean>
    restrictedProtocols: ObservableSnapshot<boolean>
    presetPicker: ObservableSnapshot<boolean>
    trajectoryView: ObservableSnapshot<boolean>
    codeDiff: ObservableSnapshot<boolean>
    interactiveHtmlPreview: ObservableSnapshot<boolean>
  }
  setEnabled(enabled: boolean): Promise<void>
  setFeatureEnabled(key: DeveloperModeFeatureKey, enabled: boolean): Promise<void>
}

const FEATURE_ROWS: readonly {
  key: DeveloperModeFeatureKey
  hookKey: 'useRestrictedProtocols' | 'usePresetPicker' | 'useTrajectoryView' | 'useCodeDiff' | 'useInteractiveHtmlPreview'
  labelKey:
    | 'developerTools.feature.restrictedProtocols'
    | 'developerTools.feature.presetPicker'
    | 'developerTools.feature.trajectoryView'
    | 'developerTools.feature.codeDiff'
    | 'developerTools.feature.interactiveHtmlPreview'
}[] = [
  { key: 'restrictedProtocols', hookKey: 'useRestrictedProtocols', labelKey: 'developerTools.feature.restrictedProtocols' },
  { key: 'presetPicker', hookKey: 'usePresetPicker', labelKey: 'developerTools.feature.presetPicker' },
  { key: 'trajectoryView', hookKey: 'useTrajectoryView', labelKey: 'developerTools.feature.trajectoryView' },
  { key: 'codeDiff', hookKey: 'useCodeDiff', labelKey: 'developerTools.feature.codeDiff' },
  { key: 'interactiveHtmlPreview', hookKey: 'useInteractiveHtmlPreview', labelKey: 'developerTools.feature.interactiveHtmlPreview' },
]

/**
 * Render the developer-mode toggle and its granular sub-toggles when enabled.
 * @param props - accepted preference, writer and localized copy.
 * @returns the General Settings row.
 */
export function DeveloperToolsRow(props:
  PropsRuntime<'settings.general.item'> & PropsLocale<'settings'> & InjectFace<DeveloperToolsRowInjected>) {
  const { useDeveloperTools, setEnabled, setFeatureEnabled, t } = props
  const enabled = useDeveloperTools(value => value)
  const featureStates: Record<DeveloperModeFeatureKey, boolean> = {
    restrictedProtocols: props.useRestrictedProtocols(value => value),
    presetPicker: props.usePresetPicker(value => value),
    trajectoryView: props.useTrajectoryView(value => value),
    codeDiff: props.useCodeDiff(value => value),
    interactiveHtmlPreview: props.useInteractiveHtmlPreview(value => value),
  }
  const [busy, setBusy] = useState(false)
  const [busyFeature, setBusyFeature] = useState<DeveloperModeFeatureKey | undefined>(undefined)
  const [failed, setFailed] = useState(false)
  return (
    <>
      <div className={css.row}>
        <div>
          <div className={css.title}>{t('developerTools.title')}</div>
          <div className={css.description}>{t('developerTools.description')}</div>
          {failed && <div role="alert">{t('developerTools.error')}</div>}
        </div>
        <Switch checked={enabled} disabled={busy} label={t('developerTools.title')}
          onChange={(next) => {
            setFailed(false)
            setBusy(true)
            void setEnabled(next).catch(() => { setFailed(true) }).finally(() => { setBusy(false) })
          }} />
      </div>
      {enabled && (
        <div className={css.subList}>
          {FEATURE_ROWS.map(row => (
            <div key={row.key} className={css.subRow}>
              <span className={css.subTitle}>{t(row.labelKey)}</span>
              <Switch
                checked={featureStates[row.key]}
                disabled={busy || busyFeature === row.key}
                label={t(row.labelKey)}
                onChange={(next) => {
                  setFailed(false)
                  setBusyFeature(row.key)
                  void setFeatureEnabled(row.key, next)
                    .catch(() => { setFailed(true) })
                    .finally(() => { setBusyFeature(undefined) })
                }}
              />
            </div>
          ))}
        </div>
      )}
    </>
  )
}
