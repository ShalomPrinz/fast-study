import { useState } from 'react'
import { Trans } from '@lingui/react/macro'
import ExtensionJobList from '@/features/downloads/jobs/ExtensionJobList'
import ExtensionGuide from './ExtensionGuide'
import { readBrowser, saveBrowser, type Browser } from './browsers'
import { useExtensionSeen } from '@/shared/hooks/useExtensionSeen'
import { setupState } from './setupState'
import '@/styles/pipeline-card.css'
import './ExtensionTab.css'

// The Downloads page's Extension tab: the setup guide first (it folds once the extension has connected), then the extension's downloads. Owns the browser choice; see docs/EXTENSION.md.
export default function ExtensionTab() {
  const [browser, setBrowser] = useState<Browser>(readBrowser)
  const setup = setupState(useExtensionSeen())
  return (
    <>
      <ExtensionGuide
        browser={browser}
        onBrowser={(b) => {
          setBrowser(b)
          saveBrowser(b)
        }}
        setup={setup}
      />
      <section className="extension-videos">
        <h2 className="section-title">
          <Trans>Videos from the extension</Trans>
        </h2>
      </section>
      <ExtensionJobList connected={setup === 'connected'} />
    </>
  )
}
