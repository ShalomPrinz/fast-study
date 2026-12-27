import { useEffect, useState } from 'react'
import { Trans, useLingui } from '@lingui/react/macro'
import { chooseLocale, LOCALES } from '@/services/i18n'
import { nativeAppVersion, type UpdateState } from '@/services/update'
import ConnectionSetting from './ConnectionSetting'
import UpdateSetting from './UpdateSetting'

// Each language in its own words, the same in either.
const LANGUAGES = { he: 'עברית', en: 'English' }

interface Props {
  reconnecting: boolean
  onUnpair(): void
  update: UpdateState
  onUpdate(): void
}

export default function SettingsScreen({ reconnecting, onUnpair, update, onUpdate }: Props) {
  const { t, i18n } = useLingui()
  const [version, setVersion] = useState<string | null>(null)
  useEffect(() => void nativeAppVersion().then(setVersion), [])

  return (
    <section className="screen">
      <h2 className="screen__title">
        <Trans>Settings</Trans>
      </h2>
      <div className="settings">
        <div className="settings__row">
          <span>
            <Trans>Language</Trans>
          </span>
          <div className="tabs settings__languages" role="group" aria-label={t`Language`}>
            {LOCALES.map((locale) => (
              <button
                key={locale}
                type="button"
                className="tabs__tab"
                lang={locale}
                aria-pressed={i18n.locale === locale}
                onClick={() => void chooseLocale(locale)}
              >
                {LANGUAGES[locale]}
              </button>
            ))}
          </div>
        </div>
        <ConnectionSetting reconnecting={reconnecting} onUnpair={onUnpair} />
        {version && <UpdateSetting state={update} onOpen={onUpdate} />}
        {version && (
          <div className="settings__row">
            <span>
              <Trans>Version</Trans>
            </span>
            <bdi className="settings__version">{version}</bdi>
          </div>
        )}
      </div>
    </section>
  )
}
