import { Trans, useLingui } from '@lingui/react/macro'
import type { AutoRemoveAfter } from '@/services/settings'
import Tooltip from '@/shared/components/Tooltip'
import {
  AUTO_REMOVE_CHECKED,
  autoRemoveBlock,
  autoRemoveBlockText,
  type AutoRemoveApply,
  type AutoRemoveForm,
  type RemoveWhat,
} from './autoRemove'
import '@/styles/settings-form.css'
import '@/styles/button.css'
import './AutoRemoveField.css'

interface Props {
  value: AutoRemoveForm
  onChange: (value: AutoRemoveForm) => void
  // The form's Drive toggle, not the stored one: "after Drive" follows what the page is about to save.
  driveEnabled: boolean
  // What Apply would do (`autoRemoveApply`); `null` (busy or incomplete) and `unchanged` disable it.
  apply: AutoRemoveApply
  onApply: () => void
}

// The opt-in that deletes a finished lecture's video (and audio, original included) from disk. It saves through its own
// Apply, never with another change. See docs/SETTINGS.md.
export default function AutoRemoveField({ value, onChange, driveEnabled, apply, onApply }: Props) {
  const { t } = useLingui()
  const whatOptions: { id: RemoveWhat; label: string }[] = [
    { id: 'video', label: t`Video` },
    { id: 'audio', label: t`Video and all audio, including the original audio file` },
  ]
  const afterOptions: { id: AutoRemoveAfter; label: string; disabled: boolean }[] = [
    { id: 'pdf', label: t`After the PDF is created`, disabled: false },
    { id: 'drive', label: t`After the PDF is uploaded to Drive`, disabled: !driveEnabled },
  ]
  const block = autoRemoveBlock(value, driveEnabled)
  // A busy page with a complete form (null, no block) asks to wait.
  const applyBlocker =
    apply === 'drive-unsaved'
      ? t`Save the Drive upload first`
      : apply === null && block
        ? autoRemoveBlockText(block)
        : apply === 'unchanged'
          ? t`No changes to apply`
          : apply === null
            ? t`Wait for the page to finish saving`
            : undefined

  return (
    <div className="settings-field auto-remove" id="auto-remove">
      <label className="settings-check">
        <input
          type="checkbox"
          checked={value.on}
          // Unchecked to checked always starts from the defaults, never from a previous choice.
          onChange={(e) =>
            onChange(e.target.checked ? AUTO_REMOVE_CHECKED : { ...value, on: false })
          }
        />
        <span className="settings-check-text">
          <span>
            <Trans>Auto-remove files from computer</Trans>
          </span>
          <span className="settings-hint">
            <Trans>
              Frees up disk space once a lecture is finished. The transcript, the summary and the
              PDF are always kept.
            </Trans>
          </span>
        </span>
      </label>

      {value.on && (
        <div className="auto-remove-choices">
          <fieldset className="auto-remove-group">
            <legend className="settings-label">
              <Trans>What to remove</Trans>
            </legend>
            {whatOptions.map(({ id, label }) => (
              <label key={id} className="settings-check">
                <input
                  type="radio"
                  name="auto-remove-what"
                  checked={value.what === id}
                  onChange={() => onChange({ ...value, what: id })}
                />
                <span>{label}</span>
              </label>
            ))}
          </fieldset>
          <fieldset className="auto-remove-group">
            <legend className="settings-label">
              <Trans>When to remove</Trans>
            </legend>
            {afterOptions.map(({ id, label, disabled }) => (
              <Tooltip
                key={id}
                content={
                  disabled ? t`Turn on the Google Drive upload above to choose this.` : undefined
                }
              >
                <label
                  className={`settings-check${disabled ? ' auto-remove-option--disabled' : ''}`}
                >
                  <input
                    type="radio"
                    name="auto-remove-after"
                    checked={value.after === id}
                    disabled={disabled}
                    onChange={() => onChange({ ...value, after: id })}
                  />
                  <span className="settings-check-text">
                    <span>{label}</span>
                    {disabled && (
                      <span className="settings-hint">
                        <Trans>Turn on the Google Drive upload above to choose this.</Trans>
                      </span>
                    )}
                  </span>
                </label>
              </Tooltip>
            ))}
            {value.after === null && (
              <span className="settings-hint" data-auto-remove="choose-when">
                <Trans>Choose when the files are removed.</Trans>
              </span>
            )}
          </fieldset>
        </div>
      )}

      <div className="auto-remove-apply">
        {apply === 'drive-unsaved' && (
          <span className="settings-hint" data-auto-remove="drive-unsaved">
            <Trans>Drive upload isn't saved yet. Approve the Drive folder first.</Trans>
          </span>
        )}
        <Tooltip content={applyBlocker}>
          <button
            className="btn btn--ghost"
            disabled={apply !== 'save' && apply !== 'sweep'}
            onClick={onApply}
          >
            <Trans>Apply</Trans>
          </button>
        </Tooltip>
      </div>
    </div>
  )
}
