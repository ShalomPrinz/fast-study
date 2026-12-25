import { useEffect, useRef, useState } from 'react'
import { Plural, Trans, useLingui } from '@lingui/react/macro'
import type { Connection } from '@/services/connection'
import { phoneCopies, useOffline, type Offline, type PhoneCopies } from '@/services/offline'
import { ChevronIcon } from './icons'
import PrepareActions from './PrepareActions'
import {
  groupTick,
  prepareCourses,
  rowsOf,
  savedCount,
  selected,
  selection,
  tickable,
  type PrepareCourse,
  type PrepareRow,
} from './prepareChoice'
import { TreeWait, useTree } from './useTree'

interface Props {
  connection: Connection
  // Lives in App, so ticks and a run outlast this screen.
  offline: Offline
}

interface Ticking {
  ticked: ReadonlySet<string>
  // Why no checkbox works right now.
  locked: string | undefined
  onTick(rows: PrepareRow[], on: boolean): void
}

export default function PrepareScreen({ connection, offline }: Props) {
  const { t } = useLingui()
  const { tree, reload } = useTree(connection)
  const { ticked, run, outcome, removing, notRemoved, changes } = useOffline(offline)
  const [copies, setCopies] = useState<PhoneCopies | null>(null)
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set())

  useEffect(() => {
    let newest = true
    void phoneCopies().then((next) => {
      if (newest) setCopies(next)
    })
    return () => {
      newest = false
    }
  }, [tree, changes])

  if (tree === null || tree === 'failed') {
    return <TreeWait failed={tree === 'failed'} onRetry={() => void reload()} />
  }
  if (!copies) return <TreeWait failed={false} onRetry={() => void reload()} />

  const courses = prepareCourses(tree, copies)
  const all = courses.flatMap(rowsOf)
  const chosen = selection(all, ticked)
  const ticking: Ticking = {
    ticked,
    locked: run ? t`Wait until saving ends` : removing ? t`Wait until removing ends` : undefined,
    onTick: (rows, on) =>
      offline.tick(
        rows.map((row) => row.lecture),
        on,
      ),
  }

  const save = () => {
    offline.tick(chosen.settled, false)
    void offline.save(chosen.save)
  }

  return (
    <section className="screen prepare">
      <h2 className="screen__title">
        <Trans>Offline preparation</Trans>
      </h2>
      <p className="screen__lead">
        <Trans>Save summaries on this phone, to read them away from the computer.</Trans>
      </p>
      {courses.length === 0 ? (
        <p className="screen__lead">
          <Trans>No courses on the computer yet</Trans>
        </p>
      ) : (
        <>
          <label className="prepare-all">
            <GroupCheckbox rows={all} {...ticking} />
            <Trans>All courses</Trans>
          </label>
          {courses.map((course) => (
            <CourseCard
              key={course.name}
              course={course}
              open={open.has(course.name)}
              onToggle={() =>
                setOpen((prev) => {
                  const next = new Set(prev)
                  if (!next.delete(course.name)) next.add(course.name)
                  return next
                })
              }
              {...ticking}
            />
          ))}
        </>
      )}
      <PrepareActions
        save={chosen.save.length}
        remove={chosen.remove.length}
        run={run}
        outcome={outcome}
        removing={removing}
        notRemoved={notRemoved}
        onSave={save}
        onRemove={() => void offline.remove(chosen.remove)}
        onStop={() => offline.stop()}
      />
    </section>
  )
}

// A course's checkbox, or the "All courses" one, over the rows it stands for.
function GroupCheckbox({
  rows,
  label,
  ticked,
  locked,
  onTick,
}: Ticking & { rows: PrepareRow[]; label?: string }) {
  const { t } = useLingui()
  const box = useRef<HTMLInputElement>(null)
  const tick = groupTick(rows, ticked)
  useEffect(() => {
    if (box.current) box.current.indeterminate = tick === 'some'
  }, [tick])
  return (
    <input
      ref={box}
      type="checkbox"
      className="prepare-check"
      aria-label={label}
      checked={tick === 'all'}
      disabled={tick === 'disabled' || locked !== undefined}
      title={locked ?? (tick === 'disabled' ? t`Nothing here to save yet` : undefined)}
      onChange={() => onTick(tick === 'all' ? rows : rows.filter(tickable), tick !== 'all')}
    />
  )
}

function CourseCard({
  course,
  open,
  onToggle,
  ...ticking
}: Ticking & { course: PrepareCourse; open: boolean; onToggle(): void }) {
  const { t } = useLingui()
  const rows = rowsOf(course)
  const saved = savedCount(rows)
  const total = rows.length
  const { name } = course
  const list = (items: PrepareRow[]) => (
    <ul className="lectures">
      {items.map((row) => (
        <Row key={row.key} row={row} {...ticking} />
      ))}
    </ul>
  )
  return (
    <div className="prepare-course">
      <div className="prepare-course__head">
        <label className="prepare-course__tick">
          <GroupCheckbox rows={rows} label={t`Select ${name}`} {...ticking} />
        </label>
        <button
          type="button"
          className="prepare-course__toggle"
          aria-expanded={open}
          onClick={onToggle}
        >
          <span className="prepare-course__text">
            <span className="prepare-course__name">
              <bdi>{name}</bdi>
            </span>
            <span className="prepare-course__count">
              <Plural value={saved} one={`# of ${total} saved`} other={`# of ${total} saved`} />
            </span>
          </span>
          <ChevronIcon />
        </button>
      </div>
      {open && (
        <>
          {total === 0 && (
            <p className="screen__hint prepare-course__empty">
              <Trans>No lectures yet</Trans>
            </p>
          )}
          {course.lectures.length > 0 && list(course.lectures)}
          {course.recitations.length > 0 && (
            <>
              <h3 className="course__group">
                <Trans>Recitations</Trans>
              </h3>
              {list(course.recitations)}
            </>
          )}
        </>
      )}
    </div>
  )
}

function Row({ row, ticked, locked, onTick }: Ticking & { row: PrepareRow }) {
  const { t } = useLingui()
  const { lecture, state, gone } = row
  const can = tickable(row)
  const why =
    locked ??
    (can
      ? undefined
      : lecture.hasSummary
        ? t`The summary is not ready on the computer yet`
        : t`No summary on the computer yet`)
  return (
    <li>
      <label className="prepare-row" title={why}>
        <input
          type="checkbox"
          className="prepare-check"
          checked={selected(row, ticked)}
          disabled={!can || locked !== undefined}
          title={why}
          onChange={(event) => onTick([row], event.target.checked)}
        />
        {/* The span keeps the name at the start in either language; the bdi only orders its letters. */}
        <span className="prepare-row__name">
          <bdi>{lecture.name}</bdi>
        </span>
        {gone ? (
          <span className="prepare-row__mark">
            <Trans>No longer on the computer</Trans>
          </span>
        ) : state === 'saved' ? (
          <span className="prepare-row__mark prepare-row__mark--saved">
            <Trans>Saved</Trans>
          </span>
        ) : state === 'newer' ? (
          <span className="prepare-row__mark prepare-row__mark--newer">
            <Trans>Newer summary</Trans>
          </span>
        ) : can ? null : (
          <span className="prepare-row__mark">
            {lecture.hasSummary ? (
              <Trans>Summary not ready yet</Trans>
            ) : (
              <Trans>No summary yet</Trans>
            )}
          </span>
        )}
      </label>
    </li>
  )
}
