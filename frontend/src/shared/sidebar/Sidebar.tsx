import { useLingui } from '@lingui/react/macro'
import { useLocation, useNavigate } from 'react-router-dom'
import Icon from '@/shared/components/Icon'
import type { IconName } from '@/shared/components/Icon'
import { useCourseTreeContext } from '@/shared/contexts/CourseTreeContext'
import { useRunnerStatus } from '@/shared/contexts/RunnerStatusContext'
import { useJobsByRef } from '@/shared/contexts/DownloadJobsContext'
import { lastLectureRoute, readLastLecture } from '@/shared/utils/lastLecture'
import { versionTag } from '@/services/runtime'
import { phonesAvailable } from '@/services/phones'
import { ROUTES } from '@/shared/utils/routes'
import LanguageSwitcher from './LanguageSwitcher'
import SidebarLink, { rowClass } from './SidebarLink'
import UpdateRow from './UpdateRow'
import brandIcon from './brand-icon.svg'
import './Sidebar.css'

// How many downloads are running right now, for the Downloads badge.
function useRunningDownloads(): number {
  const byRef = useJobsByRef()
  let running = 0
  for (const jobs of byRef.values()) running += jobs.filter((j) => j.status === 'running').length
  return running
}

// `current/total` while the runner is on, for the Running pipelines badge; undefined when idle.
function useRunnerProgress(): string | undefined {
  const { status } = useRunnerStatus()
  if (!status?.runner.running) return undefined
  // `done` counts finished lectures; display the 1-indexed current one, capped at total.
  const current = Math.min(status.runner.done + 1, status.runner.total)
  return `${current}/${status.runner.total}`
}

function NavBody({
  icon,
  label,
  badge,
}: {
  icon: IconName
  label: string
  badge?: string | number
}) {
  return (
    <>
      <span className="sidebar-nav-icon">
        <Icon icon={icon} />
      </span>
      <span className="sidebar-nav-label">{label}</span>
      {badge ? <span className="sidebar-nav-badge">{badge}</span> : null}
    </>
  )
}

export default function Sidebar() {
  const { t } = useLingui()
  const { pathname } = useLocation()
  const navigate = useNavigate()
  const { courses } = useCourseTreeContext()
  const runningDownloads = useRunningDownloads()
  const runnerProgress = useRunnerProgress()

  const onRunning = pathname.startsWith('/running')
  const onDownloads = pathname.startsWith('/downloads')
  const onSearch = pathname.startsWith('/search')
  const onRemote = pathname.startsWith(ROUTES.remote)
  const onCustomize = pathname.startsWith(ROUTES.customizeSummary)
  const onSettings = pathname.startsWith('/settings')
  // Every path the other rows don't claim is `/`, `/course/:c/overview` or `/:c/:l[/edit]` — a lectures page.
  const onLectures = !(
    onRunning ||
    onDownloads ||
    onSearch ||
    onRemote ||
    onCustomize ||
    onSettings
  )

  return (
    <aside className="sidebar">
      <div className="sidebar-brand">
        <img className="sidebar-brand-icon" src={brandIcon} alt="" />
        <span className="sidebar-brand-name" dir="ltr">
          FastStudy
        </span>
      </div>
      <nav className="sidebar-nav-block">
        <button
          className={rowClass(onLectures)}
          onClick={() => navigate(lastLectureRoute(courses, readLastLecture()))}
        >
          <NavBody icon="nav-lectures" label={t`Lectures`} />
        </button>
        <SidebarLink active={onRunning} to="/running">
          <NavBody icon="nav-running" label={t`Running pipelines`} badge={runnerProgress} />
        </SidebarLink>
        <SidebarLink active={onDownloads} to="/downloads">
          <NavBody icon="nav-downloads" label={t`Downloads`} badge={runningDownloads} />
        </SidebarLink>
        <SidebarLink active={onSearch} to="/search">
          <NavBody icon="nav-search" label={t`Search`} />
        </SidebarLink>
        {phonesAvailable() && (
          <SidebarLink active={onRemote} to={ROUTES.remote}>
            <NavBody icon="nav-remote" label={t`Remote access`} />
          </SidebarLink>
        )}
        <SidebarLink active={onCustomize} to={ROUTES.customizeSummary}>
          <NavBody icon="nav-customize" label={t`Customize summary`} />
        </SidebarLink>
        <SidebarLink active={onSettings} to="/settings">
          <NavBody icon="nav-settings" label={t`Settings`} />
        </SidebarLink>
      </nav>

      <div className="sidebar-footer">
        <UpdateRow busy={runnerProgress !== undefined || runningDownloads > 0} />
        <div className="sidebar-footer-row">
          <LanguageSwitcher />
          <span className="sidebar-version" dir="ltr">
            {versionTag()}
          </span>
        </div>
      </div>
    </aside>
  )
}
