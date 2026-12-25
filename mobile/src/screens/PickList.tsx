import { useEffect, useRef, useState } from 'react'
import { Trans, useLingui } from '@lingui/react/macro'
import type { LectureId } from '@/services/library'
import { CheckIcon, ChevronIcon } from './icons'
import { canPick, groupTick, rowsOf, type PickCourse, type PickRow } from './pickRows'

interface Ticking {
  ticked: ReadonlySet<string>
  // Why no checkbox works right now.
  locked: string | undefined
  onTick(lectures: LectureId[], on: boolean): void
}

interface Props extends Ticking {
  courses: PickCourse[]
}

// Courses that open to their lectures, with a checkbox on each and on a course as a whole.
export default function PickList({ courses, ...ticking }: Props) {
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set())
  const all = courses.flatMap(rowsOf)
  const toggle = (name: string) =>
    setOpen((prev) => {
      const next = new Set(prev)
      if (!next.delete(name)) next.add(name)
      return next
    })
  return (
    <>
      {all.some(canPick) && (
        <label className="pick-all">
          <GroupCheckbox rows={all} {...ticking} />
          <Trans>All courses</Trans>
        </label>
      )}
      {courses.map((course) => (
        <CourseCard
          key={course.name}
          course={course}
          open={open.has(course.name)}
          onToggle={() => toggle(course.name)}
          {...ticking}
        />
      ))}
    </>
  )
}

function SavedMark() {
  const { t } = useLingui()
  return (
    <span className="pick-saved" role="img" aria-label={t`Saved`}>
      <CheckIcon />
    </span>
  )
}

function GroupCheckbox({
  rows,
  label,
  ticked,
  locked,
  onTick,
}: Ticking & { rows: PickRow[]; label?: string }) {
  const box = useRef<HTMLInputElement>(null)
  const tick = groupTick(rows, ticked)
  useEffect(() => {
    if (box.current) box.current.indeterminate = tick === 'some'
  }, [tick])
  if (tick === 'saved') return <SavedMark />
  const lectures = rows.filter(canPick).map((row) => row.lecture)
  return (
    <input
      ref={box}
      type="checkbox"
      className="pick-check"
      aria-label={label}
      checked={tick === 'all'}
      disabled={locked !== undefined}
      title={locked}
      onChange={() => onTick(lectures, tick !== 'all')}
    />
  )
}

function CourseCard({
  course,
  open,
  onToggle,
  ...ticking
}: Ticking & { course: PickCourse; open: boolean; onToggle(): void }) {
  const { t } = useLingui()
  const rows = rowsOf(course)
  const total = rows.length
  const saved = rows.filter((row) => row.state !== 'open').length
  const { name } = course
  const list = (items: PickRow[]) => (
    <ul className="lectures">
      {items.map((row) => (
        <Row key={row.key} row={row} {...ticking} />
      ))}
    </ul>
  )
  return (
    <div className="pick-course">
      <div className="pick-course__head">
        <label className="pick-course__tick">
          <GroupCheckbox rows={rows} label={t`Select ${name}`} {...ticking} />
        </label>
        <button
          type="button"
          className="pick-course__toggle"
          aria-expanded={open}
          onClick={onToggle}
        >
          <span className="pick-course__name">
            <bdi>{name}</bdi>
          </span>
          {saved > 0 && saved < total && (
            <span
              className="pick-course__count"
              role="img"
              aria-label={t`${saved} of ${total} saved`}
            >
              <bdi dir="ltr">
                {saved}/{total}
              </bdi>
            </span>
          )}
          <ChevronIcon />
        </button>
      </div>
      {open && (
        <>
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

function Row({ row, ticked, locked, onTick }: Ticking & { row: PickRow }) {
  const { lecture, state } = row
  return (
    <li>
      <label className="pick-row" title={locked}>
        {state === 'saved' ? (
          <SavedMark />
        ) : (
          <input
            type="checkbox"
            className="pick-check"
            checked={ticked.has(row.key)}
            disabled={locked !== undefined}
            title={locked}
            onChange={(event) => onTick([lecture], event.target.checked)}
          />
        )}
        {/* The span keeps the name at the start in either language; the bdi only orders its letters. */}
        <span className="pick-row__name">
          <bdi>{lecture.name}</bdi>
        </span>
        {state === 'newer' && (
          <span className="chip">
            <Trans>Update</Trans>
          </span>
        )}
      </label>
    </li>
  )
}
