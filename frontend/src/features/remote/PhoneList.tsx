import { useState } from 'react'
import { Trans, useLingui } from '@lingui/react/macro'
import { revokePhone, type PairedPhone } from '@/services/phones'
import { toastFailure } from '@/shared/utils/failure'
import { formatDateTime } from '@/shared/utils/format'
import ConfirmModal from '@/shared/components/ConfirmModal'
import EmptyCard from '@/shared/components/EmptyCard'
import { sortPhones } from './pairing'
import '@/styles/button.css'
import '@/styles/settings-form.css'
import './RemoteView.css'

// The paired phones, newest first, each with Revoke behind a confirm; the list follows the gateway's
// push, so a revoke shows by the row leaving, not by anything set here.
export default function PhoneList({ devices }: { devices: PairedPhone[] }) {
  const { t } = useLingui()
  const [toRevoke, setToRevoke] = useState<PairedPhone | null>(null)
  // A name inside translated copy is isolated, the plain-string `<bdi>` (docs/I18N.md).
  const revokeName = toRevoke ? `\u2068${toRevoke.name}\u2069` : ''

  async function confirmRevoke(phone: PairedPhone) {
    setToRevoke(null)
    try {
      await revokePhone(phone.id)
    } catch (e) {
      toastFailure(e)
    }
  }

  return (
    <div className="settings-field">
      <div className="settings-label">
        <span>
          <Trans>Paired phones</Trans>
        </span>
      </div>
      {devices.length === 0 ? (
        <EmptyCard icon="phone" compact>
          <Trans>No phone is paired yet.</Trans>
        </EmptyCard>
      ) : (
        <ul className="phones-list">
          {sortPhones(devices).map((phone) => {
            const seen = formatDateTime(phone.lastSeen)
            return (
              <li key={phone.id} className="phones-row" data-phone-id={phone.id}>
                <div className="phones-row-text">
                  <span className="phones-row-name" dir="auto">
                    {phone.name}
                  </span>
                  <span className="settings-hint">{t`Last seen ${seen}`}</span>
                </div>
                <button
                  className="btn btn--danger phones-revoke"
                  onClick={() => setToRevoke(phone)}
                >
                  <Trans>Revoke</Trans>
                </button>
              </li>
            )
          })}
        </ul>
      )}
      {toRevoke && (
        <ConfirmModal
          message={t`Revoke ${revokeName}?`}
          warning={t`The phone stops reaching FastStudy at once. To use it again, pair it again.`}
          confirmLabel={t`Revoke`}
          danger
          onConfirm={() => void confirmRevoke(toRevoke)}
          onCancel={() => setToRevoke(null)}
        />
      )}
    </div>
  )
}
