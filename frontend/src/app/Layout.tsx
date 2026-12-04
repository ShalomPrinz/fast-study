import { useEffect, useState } from 'react'
import { Outlet } from 'react-router-dom'
import { SnapshotProvider } from '@/shared/contexts/SnapshotProvider'
import { DownloadJobsProvider } from '@/shared/contexts/DownloadJobsContext'
import { AuthStatusProvider } from '@/features/downloads/account/AuthStatusContext'
import { DownloadsSessionProvider } from '@/features/downloads/session/DownloadsSessionContext'
import { toastFailedJob } from '@/features/downloads/jobs/jobFailure'
import { SectionRunsProvider } from '@/features/downloads/bulk/SectionRunsContext'
import { toast } from '@/services/toaster'
import ServiceBanner from './ServiceBanner'
import CaptchaBanner from '@/features/downloads/captcha/CaptchaBanner'
import { toastCaptchaSolved } from '@/features/downloads/captcha/zoomCaptcha'
import { toastSiteCaptchaSolved } from '@/features/downloads/captcha/siteCaptcha'
import Sidebar from '@/shared/sidebar'
import DriveConsentPrompt from './DriveConsentPrompt'
import HydrogenPrompt from './HydrogenPrompt'
import { warnBrokenTools } from './toolWarnings'
import { loadSupportedMaterials } from './supportedMaterials'
import { SupportedMaterialsProvider } from '@/shared/contexts/SupportedMaterialsContext'
import type { SupportedExtensions } from '@/shared/utils/materials'
import { useGeneralFolderPicker } from '@/features/downloads/folder-pick/useGeneralFolderPicker'
import { TourProvider } from '@/shared/contexts/TourContext'
import Tour from '@/features/tour/Tour'
import '@/styles/scrollbar.css'
import './Layout.css'

export default function Layout() {
  // Here, not above the gate: the warning is about features the app shell offers, not the first-run wall.
  useEffect(() => {
    void warnBrokenTools()
  }, [])
  const [supported, setSupported] = useState<SupportedExtensions>(null)
  useEffect(() => {
    void loadSupportedMaterials().then(setSupported)
  }, [])
  useGeneralFolderPicker()
  return (
    <TourProvider>
      <SupportedMaterialsProvider supported={supported}>
        <SnapshotProvider sendUpdate={toast}>
          <DownloadJobsProvider onJobFailed={toastFailedJob}>
            <AuthStatusProvider onSiteCaptchaSolved={toastSiteCaptchaSolved}>
              <DownloadsSessionProvider sendUpdate={toast}>
                <SectionRunsProvider onCaptchaSolved={() => toastCaptchaSolved(true)}>
                  <div className="layout">
                    <Sidebar />
                    {/* The banner spans the content column only, never the sidebar; the route keeps the row
                      flex its pages were built for. */}
                    <div className="layout-content">
                      <ServiceBanner />
                      <CaptchaBanner />
                      <div className="layout-route">
                        <Outlet />
                      </div>
                    </div>
                    {/* Route-independent by design: the run that needs consent is not the screen the
                      user is on. */}
                    <DriveConsentPrompt />
                    {/* Under the gate, so never over the init wall or its privacy modal. */}
                    <HydrogenPrompt />
                    <Tour />
                  </div>
                </SectionRunsProvider>
              </DownloadsSessionProvider>
            </AuthStatusProvider>
          </DownloadJobsProvider>
        </SnapshotProvider>
      </SupportedMaterialsProvider>
    </TourProvider>
  )
}
