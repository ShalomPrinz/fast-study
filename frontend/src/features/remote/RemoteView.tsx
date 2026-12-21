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

// The Remote control page for the Android companion app: what it does, one QR slot (install or pair), the phones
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
      <PageHeader title={t`Remote control`} />
      <div className="page-body">
        <div className="page-column">
          <p className="remote-intro">
            <Trans>
              Use FastStudy from your Android phone over your home network: browse your lectures and
              read their summaries, follow what is running, start a pipeline or send a video link to
              download, without going back to this computer. The computer must be on and on the same
              network.
            </Trans>
          </p>
          <p className="remote-android-only" role="note">
            <Icon icon="info" />
            <Trans>Remote control works only with Android phones. iPhones aren't supported.</Trans>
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
