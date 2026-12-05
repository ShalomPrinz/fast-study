import { useEffect, useState } from 'react'
import { useLingui } from '@lingui/react/macro'
import { plural } from '@lingui/core/macro'
import Tooltip from '@/shared/components/Tooltip'
import Icon from '@/shared/components/Icon'
import Combobox from '@/shared/components/Combobox'
import '@/styles/source-row.css'
import '@/styles/button.css'
import '@/styles/pipeline-card.css'
import './CourseSourceBar.css'

interface Props {
  // The picked course's name, or '' for none.
  chosen: string
  names: readonly string[]
  onPick: (name: string) => void
  onEdit: () => void
  onAdd: () => void
  editing: boolean
  adding: boolean
  // Shows "All courses", which returns to the no-course state.
  onAll: () => void
  // The loaded course's item count, or null while none is loaded.
  count: number | null
}

// The University toolbar: all courses, pick, edit source URL, add, and the item count. The box
// falls back to the picked name on blur, so it never creates.
export default function CourseSourceBar({
  chosen,
  names,
  onPick,
  onEdit,
  onAdd,
  editing,
  adding,
  onAll,
  count,
}: Props) {
  const { t } = useLingui()
  const [text, setText] = useState(chosen)
  useEffect(() => setText(chosen), [chosen])

  return (
    <div className="course-source-bar">
      {chosen && (
        <button className="btn btn--ghost" onClick={onAll}>
          {t`All courses`}
        </button>
      )}
      <label className="course-source-label" htmlFor="course-source">
        {t`Course`}
      </label>
      <Combobox
        id="course-source"
        inputClassName="source-row-input"
        className="course-source-select"
        value={text}
        options={names}
        placeholder={t`Choose a course…`}
        onChange={setText}
        onPick={onPick}
        onBlur={() => setText(chosen)}
      />
      <Tooltip
        content={
          !chosen
            ? t`Choose a course first`
            : editing
              ? t`Already editing this course's source`
              : t`Edit source URL`
        }
      >
        <button
          className="pipeline-icon-btn"
          onClick={onEdit}
          disabled={!chosen || editing}
          aria-label={t`Edit source URL`}
        >
          <Icon icon="edit" />
        </button>
      </Tooltip>
      <Tooltip content={adding ? t`Already adding a course` : undefined}>
        <button className="btn btn--ghost" onClick={onAdd} disabled={adding}>
          {t`+ Add course`}
        </button>
      </Tooltip>
      {count !== null && (
        <span className="course-source-count">
          {t`${plural(count, { one: '# item', other: '# items' })}`}
        </span>
      )}
    </div>
  )
}
