import { Trans, useLingui } from '@lingui/react/macro'
import { installUrl, phonesAvailable } from '@/services/phones'
import { openExternalUrl } from '@/services/open'
import Icon from '@/shared/components/Icon'
import QrCode from './QrCode'
import PairPhone from './PairPhone'
import PhoneList from './PhoneList'
import { usePhones } from './usePhones'
import '@/styles/settings-form.css'
import './PhonesSection.css'

// Settings' Phones section for the Android companion app: where to get it, pairing, and the paired
// phones. Without the launcher's gateway (browser dev, an older launcher) there is nothing to show.
export default function PhonesSection() {
  if (!phonesAvailable()) return null
  return <Phones />
}

function Phones() {
  const { t } = useLingui()
  const devices = usePhones()
  const url = installUrl()

  return (
    <section className="settings-section" id="phones">
      <h2 className="settings-section-title">
        <Trans>Phones</Trans>
      </h2>
      <div className="settings-field phones-install">
        <QrCode value={url} label={t`QR code to download the FastStudy app`} />
        <div className="phones-install-text">
          <p className="settings-hint">
            <Trans>Scan with your Android phone to download the FastStudy app</Trans>
          </p>
          <a
            className="settings-link phones-install-link"
            href={url}
            onClick={(e) => {
              e.preventDefault()
              void openExternalUrl(url)
            }}
          >
            <Trans>Download link</Trans>
            <Icon icon="external-link" />
          </a>
        </div>
      </div>
      <PairPhone devices={devices} />
      {devices && <PhoneList devices={devices} />}
    </section>
  )
}
