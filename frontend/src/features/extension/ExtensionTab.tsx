import { useState } from 'react'
import { Trans } from '@lingui/react/macro'
import FolderJobList from '@/features/downloads/jobs/FolderJobList'
import ExtensionGuide from './ExtensionGuide'
import { readBrowser, saveBrowser, type Browser } from './browsers'
import { readSetupDone, saveSetupDone } from './setupDone'
import '@/styles/pipeline-card.css'
import './ExtensionTab.css'

// The Downloads page's Extension tab: the folder downloads first, then the setup guide, which folds
// once marked done. Owns the browser choice and the done mark; see docs/EXTENSION.md.
export default function ExtensionTab() {
  const [browser, setBrowser] = useState<Browser>(readBrowser)
  const [done, setDone] = useState(readSetupDone)
  return (
    <>
      <section className="extension-videos">
        <h2 className="section-title">
          <Trans>Videos from the extension</Trans>
        </h2>
        <p className="extension-videos-note">
          <Trans>Saved to a folder you pick in the extension's popup</Trans>
        </p>
      </section>
      <FolderJobList />
      <ExtensionGuide
        browser={browser}
        onBrowser={(b) => {
          setBrowser(b)
          saveBrowser(b)
        }}
        done={done}
        onDone={(d) => {
          setDone(d)
          saveSetupDone(d)
        }}
      />
    </>
  )
}
