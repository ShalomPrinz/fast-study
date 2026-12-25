import { useState } from 'react'
import { Plural, Trans, useLingui } from '@lingui/react/macro'
import { textPath, type LectureId } from '@/services/library'
import { useOffline, type Offline } from '@/services/offline'
import PickList from './PickList'
import { cleanCourses, picked, rowsOf } from './pickRows'
import { usePhoneCopies } from './usePhoneCopies'

interface Props {
  offline: Offline
  onBack(): void
}

// Removes saved summaries from the phone; it needs no computer.
export default function CleanScreen({ offline, onBack }: Props) {
  const { t } = useLingui()
  const { run, removing } = useOffline(offline)
  const copies = usePhoneCopies()
  const [ticked, setTicked] = useState<ReadonlySet<string>>(() => new Set())
  const [failed, setFailed] = useState(0)

  const courses = copies ? cleanCourses(copies) : []
  const chosen = picked(courses.flatMap(rowsOf), ticked)
  const locked = run
    ? t`Wait until downloading ends`
    : removing
      ? t`Wait until removing ends`
      : undefined

  const tick = (lectures: LectureId[], on: boolean) => {
    setFailed(0)
    const next = new Set(ticked)
    for (const key of lectures.map(textPath)) {
      if (on) next.add(key)
      else next.delete(key)
    }
    setTicked(next)
  }

  const remove = async () => {
    setFailed(0)
    setFailed(await offline.remove(chosen))
  }

  return (
    <section className="screen pick pick--clean">
      <div className="summary-head">
        <button type="button" className="button button--back" onClick={onBack}>
          <Trans>Back</Trans>
        </button>
        <h2 className="screen__title">
          <Trans>Remove from this phone</Trans>
        </h2>
      </div>
      {copies && courses.length === 0 && (
        <p className="screen__lead">
          <Trans>Nothing is saved on this phone</Trans>
        </p>
      )}
      <PickList courses={courses} ticked={ticked} locked={locked} onTick={tick} />
      {chosen.length > 0 && (
        <div className="pick-actions">
          {failed > 0 && (
            <p className="notice notice--danger" role="alert">
              <Plural
                value={failed}
                one="# summary could not be removed. Try again."
                other="# summaries could not be removed. Try again."
              />
            </p>
          )}
          <button
            type="button"
            className="button button--danger clean-remove"
            disabled={locked !== undefined}
            title={locked}
            onClick={() => void remove()}
          >
            <Plural value={chosen.length} one="Remove # summary" other="Remove # summaries" />
          </button>
        </div>
      )}
    </section>
  )
}
