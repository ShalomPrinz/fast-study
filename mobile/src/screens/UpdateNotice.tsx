import { useEffect, useState } from 'react'
import { Trans } from '@lingui/react/macro'
import { useConnectionState, type Connection } from '@/services/connection'
import { createUpdater, nativeAppVersion, useUpdateState } from '@/services/update'

// Updates the app to the desktop's version on each connect, and says so while it downloads or when
// it fails. Back from the "install unknown apps" setting, it tries again.
export default function UpdateNotice({ connection }: { connection: Connection }) {
  const [updater] = useState(() => createUpdater(nativeAppVersion))
  const state = useConnectionState(connection)
  const update = useUpdateState(updater)
  const online = state.kind === 'online'
  const hello = connection.hello()

  useEffect(() => {
    const gateway = connection.gateway()
    if (online && gateway && hello) void updater.check(gateway, hello.version)
  }, [connection, updater, online, hello])

  useEffect(() => {
    if (update.kind !== 'permission') return
    const onVisible = () => {
      const gateway = connection.gateway()
      const current = connection.hello()
      if (document.visibilityState === 'visible' && gateway && current) {
        void updater.check(gateway, current.version)
      }
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => document.removeEventListener('visibilitychange', onVisible)
  }, [connection, updater, update.kind])

  if (update.kind === 'downloading') {
    return (
      <p className="banner" role="status">
        <Trans>Downloading the app update from your computer…</Trans>
      </p>
    )
  }
  if (update.kind === 'failed') {
    return (
      <p className="banner" role="status">
        <Trans>Couldn't update the app. Open it again to retry.</Trans>
      </p>
    )
  }
  if (update.kind === 'permission') {
    return (
      <p className="banner" role="status">
        <Trans>Allow FastStudy to install apps, then come back to update it.</Trans>
      </p>
    )
  }
  return null
}
