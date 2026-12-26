import { Navigate } from 'react-router-dom'
import { Trans, useLingui } from '@lingui/react/macro'
import { phonesAvailable } from '@/services/phones'
import Icon from '@/shared/components/Icon'
import PageHeader from '@/shared/components/PageHeader'
import PairPhone, { PairButton } from './PairPhone'
import PhoneList from './PhoneList'
import { usePairing } from './usePairing'
import { usePhones } from './usePhones'
import '@/styles/panel.css'
import '@/styles/settings-form.css'
import './RemoteView.css'

// The Remote access page for the Android companion app: what it does, one QR slot (install or pair), the phones
// with access and the Pair button. Without the launcher's gateway (browser dev, older launcher) the route goes home.
export default function RemoteView() {
  if (!phonesAvailable()) return <Navigate to="/" replace />
  return <Remote />
}

function Remote() {
  const { t } = useLingui()
  const devices = usePhones()
  const pairing = usePairing(devices)

  return (
    <main className="main-view main-view--page">
      <PageHeader title={t`Remote access`} />
      <div className="page-body">
        <div className="page-column">
          <div className="remote-intro">
            <p>
              <Trans>
                In the FastStudy phone app you can read and search your summaries, mark lectures as
                done, follow what is running, and send files or a video link to the computer.
              </Trans>
            </p>
            <p>
              <Trans>
                FastStudy must be open on this computer, with the phone on the same network.
                Summaries saved on the phone open even when the computer is off.
              </Trans>
            </p>
          </div>
          <p className="remote-android-only" role="note">
            <Icon icon="info" />
            <Trans>Remote access works only with Android phones. iPhones aren't supported.</Trans>
          </p>
          <section className="settings-section" id="phones">
            <div className="phones-layout">
              <div className="phones-main">
                {devices && <PhoneList devices={devices} />}
                <PairButton pairing={pairing} />
              </div>
              <PairPhone pairing={pairing} />
            </div>
          </section>
        </div>
      </div>
    </main>
  )
}
