import { useMemo, useRef, useState } from 'react'
import { Trans, useLingui } from '@lingui/react/macro'
import { probeMoodleSite } from '@/services/settings'
import Select from '@/shared/components/Select'
import ServiceError from '@/shared/components/ServiceError'
import { useWithMoodleLock } from '@/features/downloads/moodle-lock/MoodleLockContext'
import { choiceForSite, choosesNoSite, MOODLE_SITE_PRESETS, OTHER_SITE } from '../utils/moodleSites'
import { savableSite, siteProber, type SiteStatus } from '../utils/siteStatus'
import '@/styles/settings-form.css'

interface Props {
  // The site the form would save: the stored one until an edit, then whatever the probe allows.
  value: string | null
  // A savable site, `''` for no university (which clears a stored one), or `null` while the choice is
  // not yet savable, which holds the save back.
  onChange: (site: string | null) => void
  // Told of each site the probe confirms, before any save — the wall stores it right away.
  onSupported?: (site: string) => void
  // Told when the "Choose your university…" entry is picked — "no university" as a deliberate choice,
  // unlike an "Other…" whose address is still blank.
  onNoSite?: () => void
  // Told when a probe starts and stops: an answer still in flight holds the save, a blank site never does.
  onChecking: (checking: boolean) => void
}

const TONE: Record<string, string> = {
  supported: 'settings-status--ok',
  unsupported: 'settings-status--danger',
  unverified: 'settings-status--warn',
  invalid: 'settings-status--danger',
}

// The university's Moodle site: a preset or any pasted address, probed before it can be saved.
// See docs/SETTINGS.md.
export default function MoodleSiteField({
  value,
  onChange,
  onSupported,
  onNoSite,
  onChecking,
}: Props) {
  const { t } = useLingui()
  const [choice, setChoice] = useState(() => choiceForSite(value || null))
  const [typed, setTyped] = useState(() => (choice === OTHER_SITE ? (value ?? '') : ''))
  const [status, setStatus] = useState<SiteStatus>(null)
  // The probe lands after renders the parent's callback may have been replaced in.
  const report = useRef({ onChange, onSupported, onChecking })
  report.current = { onChange, onSupported, onChecking }
  const latest = useRef(typed)
  latest.current = typed
  const withMoodleLock = useWithMoodleLock()
  // Nobody pressed a button for this, so it waits for a busy Moodle lock instead of failing; a probe a
  // newer one superseded drops out before it is sent.
  const prober = useMemo(
    () =>
      siteProber(
        (url, stale) => withMoodleLock(() => probeMoodleSite(url), { wait: true, stale }),
        (next) => {
          setStatus(next)
          report.current.onChecking(next?.kind === 'checking')
          report.current.onChange(savableSite(next))
          if (next?.kind === 'supported') report.current.onSupported?.(next.site)
        },
      ),
    [withMoodleLock],
  )

  // Any edit forgets the last answer; a choice that means no university says so at once, any other
  // holds the save until a new answer lands.
  function forget(nextChoice: string, nextTyped: string) {
    prober.reset()
    setStatus(null)
    onChecking(false)
    onChange(choosesNoSite(nextChoice, nextTyped) ? '' : null)
  }

  function pick(next: string) {
    setChoice(next)
    setTyped('')
    forget(next, '')
    const preset = MOODLE_SITE_PRESETS.find((p) => p.id === next)
    if (preset) void prober.probe(preset.url)
    else if (next === '') onNoSite?.()
  }

  const message = () => {
    switch (status?.kind) {
      case 'checking':
        return t`Checking…`
      case 'supported':
        return (
          <Trans>
            Found your university's Moodle: <bdi dir="ltr">{status.site}</bdi>
          </Trans>
        )
      case 'unsupported':
        return <ServiceError failure={status.failure} />
      case 'unverified':
        return status.captcha
          ? t`The university site wants you to solve a captcha. Solve it in the window that opened. You can still save the site.`
          : t`We couldn't check this site right now. You can still save it.`
      case 'invalid':
        return t`This isn't a web address. Copy the address from your browser's address bar.`
      default:
        return ''
    }
  }

  return (
    <div
      className={`settings-field ${status ? `moodle-site--${status.kind}` : ''}`}
      id="moodle-site"
    >
      <div className="settings-label">
        <label htmlFor="moodle-site-select">
          <Trans>University</Trans>
        </label>
      </div>
      <Select
        id="moodle-site-select"
        value={choice}
        onChange={pick}
        options={[
          // Selectable: it is how a user without a Moodle site, or one who picked by mistake, says none.
          { value: '', label: t`Choose your university…`, placeholder: true },
          ...MOODLE_SITE_PRESETS.map((preset, i) => ({
            value: preset.id,
            label: t(preset.name),
            dividerBefore: i === 0,
          })),
          { value: OTHER_SITE, label: t`Other…`, dividerBefore: true },
        ]}
      />
      {choice === OTHER_SITE && (
        <>
          <span className="settings-hint">
            <Trans>
              Open your university's Moodle (the site with your courses and lecture recordings) in
              the browser, copy the address from the bar at the top, and paste it here.
            </Trans>
          </span>
          <input
            id="moodle-site-url"
            className="settings-input settings-input--code"
            type="url"
            dir="ltr"
            spellCheck={false}
            aria-label={t`Your university's Moodle address`}
            placeholder="https://moodle.example.ac.il"
            value={typed}
            onChange={(e) => {
              setTyped(e.target.value)
              forget(OTHER_SITE, e.target.value)
            }}
            onBlur={() => void prober.probe(latest.current)}
            // The change event carrying the pasted text fires after `paste`, so probe on the next tick.
            onPaste={() => setTimeout(() => void prober.probe(latest.current), 0)}
          />
        </>
      )}
      <span className="settings-hint">
        <Trans>
          FastStudy finds your recordings on your university's Moodle site. If it isn't listed,
          choose "Other…" and paste the address of its Moodle.
        </Trans>
      </span>
      <p className={`settings-status ${status ? (TONE[status.kind] ?? '') : ''}`}>{message()}</p>
    </div>
  )
}
