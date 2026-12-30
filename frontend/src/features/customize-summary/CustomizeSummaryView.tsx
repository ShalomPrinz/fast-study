import { useEffect, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { Trans, useLingui } from '@lingui/react/macro'
import { useCourseTreeContext } from '@/shared/contexts/CourseTreeContext'
import { courseNotFound, routeMiss } from '@/shared/utils/notFound'
import NotFoundPanel from '@/shared/components/NotFoundPanel'
import PageHeader from '@/shared/components/PageHeader'
import SaveStatus from '@/features/settings/autosave/SaveStatus'
import PreviewCard from '@/features/customize-summary/preview/PreviewCard'
import { builtinName, builtinText } from '@/features/customize-summary/sections/builtinSections'
import SectionList from '@/features/customize-summary/sections/SectionList'
import InstructionsField from './InstructionsField'
import LengthField from './LengthField'
import ScopeCard from './ScopeCard'
import { hasOwnSettings, sectionRows } from './promptEdits'
import { shownSettings, type Scope } from './promptStore'
import { promptStore, usePromptScope, useSavedTick } from './usePrompt'
import '@/styles/panel.css'
import '@/styles/button.css'
import '@/styles/settings-form.css'
import '@/styles/spinner.css'
import './CustomizeSummaryView.css'

// React 18 has no `inert` prop.
const INERT = { inert: '' }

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
  return <Customize scope={scope} />
}

function Customize({ scope }: { scope: Scope }) {
  const { t } = useLingui()
  const asked = usePromptScope(scope)
  const known = shownSettings(asked)
  // Until another scope's first answer the last one's settings stay, untouchable, so the page keeps its height
  // and its scroll.
  const held = useRef(scope)
  if (known || asked.loadFailed) held.current = scope
  const shown = held.current
  const state = promptStore.get(shown)
  const settings = shownSettings(state)
  // The row whose text is open. A new section left before its title was stored is still here on return, open.
  const [open, setOpen] = useState<string | null>(state.draft?.key ?? null)
  useEffect(() => {
    const draft = promptStore.get(shown).draft
    if (draft) setOpen(draft.key)
  }, [shown])
  const rows =
    settings &&
    sectionRows(settings, state.typed, state.draft, state.rowKeys, {
      name: builtinName,
      text: builtinText,
    })

  // Another scope and another page alike: what is typed here is stored on the way out.
  useEffect(() => () => promptStore.leave(scope), [scope])
  // The asked scope, not the held one: boxes about to be swapped out are no place for a message.
  useEffect(() => promptStore.show(scope, open), [scope, open])

  return (
    <main className="main-view main-view--page customize-view" data-scope={scope ?? ''}>
      <PageHeader
        compact
        title={t`AI content`}
        secondaryActions={
          <p className="customize-subtitle">
            <Trans>Set how the summary looks in each course, to your own taste.</Trans>
            <Saved />
          </p>
        }
      />
      <div className="page-body customize-body">
        <div className="page-column customize-page">
          <div className="customize-settings">
            <ScopeCard scope={scope} hasOwn={known !== null && hasOwnSettings(known)} />
            {settings && rows ? (
              <div
                className="customize-settings"
                key={shown ?? ''}
                {...(shown === scope ? {} : INERT)}
              >
                <SectionList
                  scope={shown}
                  settings={settings}
                  rows={rows}
                  open={open}
                  onOpen={setOpen}
                />
                <LengthField scope={shown} length={settings.length} />
                <InstructionsField scope={shown} state={state} settings={settings} />
              </div>
            ) : (
              state.loadFailed && (
                <div className="settings-note settings-note--warn customize-load-failed">
                  <span>
                    <Trans>Couldn't load your settings. Part of FastStudy isn't responding.</Trans>
                  </span>
                  <button className="btn btn--ghost" onClick={() => promptStore.load(shown)}>
                    <Trans>Retry</Trans>
                  </button>
                </div>
              )
            )}
          </div>
          {settings && rows && <PreviewCard rows={rows} open={open} length={settings.length} />}
        </div>
      </div>
    </main>
  )
}

function Saved() {
  return <SaveStatus savedTick={useSavedTick()} />
}
