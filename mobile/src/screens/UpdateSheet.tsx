import { useEffect, useRef, type ReactNode } from 'react'
import { Trans } from '@lingui/react/macro'
import type { UpdateState } from '@/services/update'

interface Props {
  state: UpdateState
  onInstall(): void
  onClose(): void
}

// The app's update in a sheet from the bottom of the screen: offered, on its way, or nothing new.
// Closing it while it downloads leaves the download running.
export default function UpdateSheet({ state, onInstall, onClose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const shown = dialog.current
    shown?.showModal()
    // Else its first button takes the focus, ring and all, on a sheet nobody touched yet.
    shown?.focus()
    return () => shown?.close()
  }, [])

  return (
    <dialog
      ref={dialog}
      className="sheet"
      tabIndex={-1}
      aria-labelledby="sheet-title"
      onCancel={onClose}
      // The body fills the sheet, so a tap on the dialog itself is one on the dimmed page.
      onClick={(event) => event.target === event.currentTarget && onClose()}
    >
      <div className="sheet__body">
        <span className="sheet__handle" aria-hidden="true" />
        <Content state={state} onInstall={onInstall} onClose={onClose} />
      </div>
    </dialog>
  )
}

function Content({ state, onInstall, onClose }: Props) {
  const install = (label: ReactNode) => (
    <button type="button" className="button button--primary" onClick={onInstall}>
      {label}
    </button>
  )
  const notNow = (
    <button type="button" className="button sheet__later" onClick={onClose}>
      <Trans>Not now</Trans>
    </button>
  )
  const close = (
    <button type="button" className="button" onClick={onClose}>
      <Trans>Close</Trans>
    </button>
  )

  switch (state.kind) {
    case 'available':
      return (
        <>
          <Words
            title={<Trans>A new version is ready</Trans>}
            text={<Trans>Your saved summaries and settings stay.</Trans>}
          />
          {install(<Trans>Install</Trans>)}
          {notNow}
        </>
      )
    case 'permission':
      return (
        <>
          <Words
            title={<Trans>One more step</Trans>}
            text={<Trans>Allow FastStudy to install apps, then come back and tap Install.</Trans>}
          />
          {install(<Trans>Install</Trans>)}
          {notNow}
        </>
      )
    case 'downloading':
      return (
        <>
          <Words
            title={<Trans>Downloading the update</Trans>}
            text={<Trans>Android will then ask you to confirm.</Trans>}
          />
          <div className="progress__track" aria-hidden="true">
            <div className="progress__fill sheet__progress" />
          </div>
        </>
      )
    case 'failed':
      return (
        <>
          <Words
            title={<Trans>The update didn't work</Trans>}
            text={<Trans>Check that the computer is connected and try again.</Trans>}
          />
          {install(<Trans>Try again</Trans>)}
          {close}
        </>
      )
    case 'current':
      return (
        <>
          <Words
            title={<Trans>Up to date</Trans>}
            text={<Trans>When there is a new version, we'll offer it here.</Trans>}
          />
          {close}
        </>
      )
  }
}

function Words({ title, text }: { title: ReactNode; text: ReactNode }) {
  return (
    <div role="status">
      <h2 className="sheet__title" id="sheet-title">
        {title}
      </h2>
      <p className="sheet__text">{text}</p>
    </div>
  )
}
