import { Trans, useLingui } from '@lingui/react/macro'
import Tooltip from '@/shared/components/Tooltip'
import type { ServiceFailure } from '@/shared/i18n/serviceErrors'
import ServiceError from '@/shared/components/ServiceError'
import '@/styles/button.css'
import './CourseCheckFailure.css'

interface Props {
  failure: ServiceFailure
  disabled?: boolean
  onSaveAnyway: () => void
  onEdit: () => void
}

// Why a pasted course URL was refused, under its input, with the way past it: save it unchecked, or edit it.
export default function CourseCheckFailure({ failure, disabled, onSaveAnyway, onEdit }: Props) {
  const { t } = useLingui()
  return (
    <div className="course-check-failure" role="alert">
      <ServiceError failure={failure} />
      <div className="course-check-failure-actions">
        <Tooltip content={disabled ? t`Saving the course source…` : undefined}>
          <button
            className="btn btn--ghost course-check-save-anyway"
            disabled={disabled}
            onClick={onSaveAnyway}
          >
            <Trans>Save anyway</Trans>
          </button>
        </Tooltip>
        <button className="btn btn--ghost course-check-edit" onClick={onEdit}>
          <Trans>Edit</Trans>
        </button>
      </div>
    </div>
  )
}
