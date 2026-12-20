import Tooltip from '@/shared/components/Tooltip'
import { useState } from 'react'
import { useLingui } from '@lingui/react/macro'
import type { MaterialInfo, Kind } from '@/types'
import Icon from '@/shared/components/Icon'
import { toastFailure } from '@/shared/utils/failure'
import { moveMaterialToSource, setMaterialAttach } from '@/services/database'
import ConfirmModal from '@/shared/components/ConfirmModal'
import { isSourceMaterial } from '@/shared/utils/sources'
import { needsReplaceConfirm, useAsSourceLocked } from './useAsSource'
import { useRunnerStatus } from '@/shared/contexts/RunnerStatusContext'
import { toast } from '@/services/toaster'
import { canOpenWith, openLectureFile, openLectureFileWith } from '@/services/open'
import { useSupportedMaterials } from '@/shared/contexts/SupportedMaterialsContext'
import {
  displayName,
  materialAttached,
  materialSupported,
  materialTooLarge,
} from '@/shared/utils/materials'
import OpenWithMenu from './OpenWithMenu'
import '@/styles/chip.css'
import './MaterialChip.css'

// The file's name as a button that opens it in the OS default app; an assignment file row reuses it.
export function MaterialNameButton({
  label,
  hint,
  onOpen,
}: {
  label: string
  hint: string
  onOpen: () => void
}) {
  return (
    <Tooltip content={hint}>
      <button className="material-chip-name" onClick={onOpen} dir="auto">
        {label}
      </button>
    </Tooltip>
  )
}

interface Props {
  course: string
  lecture: string
  kind: Kind
  material: MaterialInfo
  // A run is on this lecture: the attach switch and delete wait.
  inflight: boolean
  onDelete: (name: string) => void
}

// One lecture material: its original name (opens it), the "send to Gemini" switch, "Open with…" on
// Windows packaged, "Use as source" for audio and video, and delete. A material Summarize will not send reads muted.
export default function MaterialChip({
  course,
  lecture,
  kind,
  material,
  inflight,
  onDelete,
}: Props) {
  const { t } = useLingui()
  const supported = useSupportedMaterials()
  const name = displayName(material)
  const canSupport = supported !== null && materialSupported(material, supported)
  const attached = materialAttached(material, supported)
  const tooLarge = materialTooLarge(material, supported)

  const { status } = useRunnerStatus()
  const sourceLocked = inflight || useAsSourceLocked(status, course, lecture, kind)
  const [confirmReplace, setConfirmReplace] = useState(false)
  // Temporary migration UI (docs/MIGRATIONS.md "Source-type materials"): an old audio or video saved as a material.
  async function useAsSource(replace: boolean) {
    try {
      await moveMaterialToSource(course, lecture, material.name, kind, replace)
    } catch (e) {
      if (!replace && needsReplaceConfirm(e)) setConfirmReplace(true)
      else toastFailure(e)
    }
  }

  async function toggle(next: boolean) {
    try {
      await setMaterialAttach(course, lecture, material.name, next, kind)
    } catch (e) {
      toastFailure(e)
    }
  }

  const runningHint = t`A run is in progress on this lecture`
  const switchHint =
    supported === null
      ? t`Waiting for the supported file types`
      : !canSupport
        ? t`Gemini can't read this file type`
        : inflight
          ? runningHint
          : attached
            ? t`Sent to Gemini with the summary`
            : t`Not sent to Gemini`

  return (
    <span
      className={`chip material-chip${attached ? '' : ' material-chip--muted'}${tooLarge ? ' material-chip--warn' : ''}`}
    >
      <Icon icon="file" />
      <MaterialNameButton
        label={name}
        hint={t`Open ${name}`}
        onOpen={() => openLectureFile(course, lecture, material.name, kind)}
      />
      {tooLarge && (
        <Tooltip content={t`Over 10 MB — Summarize will fail while this is attached`}>
          <span
            className="material-chip-large"
            role="img"
            aria-label={t`Over 10 MB — Summarize will fail while this is attached`}
          >
            <Icon icon="warning" />
          </span>
        </Tooltip>
      )}
      <Tooltip content={switchHint}>
        <label className="material-switch">
          <input
            type="checkbox"
            role="switch"
            checked={attached}
            disabled={!canSupport || inflight}
            aria-label={t`Send ${name} to Gemini with the summary`}
            onChange={(e) => toggle(e.target.checked)}
          />
          <span className="material-switch-track" />
        </label>
      </Tooltip>
      {(canOpenWith() || isSourceMaterial(material)) && (
        <OpenWithMenu
          onOpenWith={
            canOpenWith()
              ? () => openLectureFileWith(course, lecture, material.name, kind)
              : undefined
          }
          onUseAsSource={isSourceMaterial(material) ? () => void useAsSource(false) : undefined}
          sourceDisabled={sourceLocked}
          sourceHint={
            sourceLocked
              ? t`Unavailable while this lecture is being processed or waiting in line`
              : t`Makes this file the lecture's source, in place of its video or audio`
          }
        />
      )}
      <Tooltip content={inflight ? runningHint : t`Delete ${name}`}>
        <button
          className="material-chip-delete"
          aria-label={t`Delete ${name}`}
          onClick={() => onDelete(material.name)}
          disabled={inflight}
        >
          <Icon icon="trash" />
        </button>
      </Tooltip>
      {confirmReplace && (
        <ConfirmModal
          message={t`Replace the existing video or audio in "${lecture}"?`}
          warning={t`Note: This deletes the lecture's current video or audio, transcript, summary and PDF. Materials are kept.`}
          onConfirm={() => {
            setConfirmReplace(false)
            // A run may have started while the modal was open; replacing would wipe it mid-step.
            if (useAsSourceLocked(status, course, lecture, kind)) {
              toast(
                'error',
                t`Can't replace the video or audio while it's being processed or waiting in line`,
              )
              return
            }
            void useAsSource(true)
          }}
          onCancel={() => setConfirmReplace(false)}
        />
      )}
    </span>
  )
}
