import { useEffect, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { Trans, useLingui } from '@lingui/react/macro'
import { useCourseTreeContext } from '@/shared/contexts/CourseTreeContext'
import { courseNotFound, routeMiss } from '@/shared/utils/notFound'
import { customizeSummaryRoute } from '@/shared/utils/url'
import NotFoundPanel from '@/shared/components/NotFoundPanel'
import PageHeader from '@/shared/components/PageHeader'
import Select from '@/shared/components/Select'
import SaveStatus from '@/features/settings/autosave/SaveStatus'
import PreviewCard from '@/features/customize-summary/preview/PreviewCard'
import { builtinName, builtinText } from '@/features/customize-summary/sections/builtinSections'
import SectionList from '@/features/customize-summary/sections/SectionList'
import InstructionsField from './InstructionsField'
import LengthField from './LengthField'
import { sectionRows, shownLength } from './promptEdits'
import { shownSettings, type Scope } from './promptStore'
import { promptStore, usePromptScope, useSavedTick } from './usePrompt'
import '@/styles/panel.css'
import '@/styles/button.css'
import '@/styles/settings-form.css'
import '@/styles/spinner.css'
import './CustomizeSummaryView.css'

// What a summary is made of, for all courses or the one in `?course=`. See docs/CUSTOMIZE-SUMMARY.md.
export default function CustomizeSummaryView() {
  const [params] = useSearchParams()
  const { courses, loaded, loadFailed } = useCourseTreeContext()
  const scope = params.get('course') || null

  if (!loaded) {
    return (
      <main className="main-view">
        <div className="spinner" />
      </main>
    )
  }
  const miss = scope === null ? null : routeMiss(courseNotFound(courses, scope), loadFailed)
  if (miss) return <NotFoundPanel {...miss} />
  return <Customize key={scope ?? ''} scope={scope} />
}

function Customize({ scope }: { scope: Scope }) {
  const { t } = useLingui()
  const navigate = useNavigate()
  const { courses } = useCourseTreeContext()
  const state = usePromptScope(scope)
  const settings = shownSettings(state)
  // The row whose text is open. A new section left before its title was stored is still here on return, open.
  const [open, setOpen] = useState<string | null>(state.draft?.key ?? null)
  const rows =
    settings &&
    sectionRows(settings, state.typed, state.draft, state.rowKeys, {
      name: builtinName,
      text: builtinText,
    })

  // Another scope and another page alike: what is typed here is stored on the way out.
  useEffect(() => () => promptStore.blur(scope), [scope])

  return (
    <main className="main-view main-view--page customize-view" data-scope={scope ?? ''}>
      <PageHeader
        compact
        title={t`Customize the summary`}
        lead={
          <div className="customize-scope">
            <label htmlFor="customize-scope">
              <Trans>Settings for</Trans>
            </label>
            <Select
              id="customize-scope"
              value={scope ?? ''}
              onChange={(v) => navigate(customizeSummaryRoute(v || null))}
              options={[
                { value: '', label: t`All courses` },
                ...courses.map((c, i) => ({
                  value: c.name,
                  label: c.name,
                  dividerBefore: i === 0,
                })),
              ]}
            />
          </div>
        }
        secondaryActions={
          <p className="customize-saves">
            <span>
              <Trans>Changes save on their own and apply to new summaries.</Trans>
              {scope !== null && (
                <>
                  {' '}
                  <Trans>
                    This course follows the general settings, except for what you change here.
                  </Trans>
                </>
              )}
            </span>
            <Saved />
          </p>
        }
      />
      <div className="page-body customize-body">
        {settings && rows ? (
          <div className="page-column customize-page">
            <div className="customize-settings">
              <SectionList
                scope={scope}
                settings={settings}
                rows={rows}
                open={open}
                onOpen={setOpen}
              />
              <LengthField scope={scope} state={state} settings={settings} />
              <InstructionsField scope={scope} state={state} settings={settings} />
            </div>
            <PreviewCard rows={rows} open={open} length={shownLength(settings, state.typed)} />
          </div>
        ) : (
          state.loadFailed && (
            <div className="settings-note settings-note--warn customize-load-failed">
              <span>
                <Trans>Couldn't load your settings. Part of FastStudy isn't responding.</Trans>
              </span>
              <button className="btn btn--ghost" onClick={() => promptStore.load(scope)}>
                <Trans>Retry</Trans>
              </button>
            </div>
          )
        )}
      </div>
    </main>
  )
}

function Saved() {
  return <SaveStatus savedTick={useSavedTick()} />
}
