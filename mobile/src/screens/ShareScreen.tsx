import { useCallback, useEffect, useRef, useState } from 'react'
import { Trans, useLingui } from '@lingui/react/macro'
import type { MessageDescriptor } from '@lingui/core'
import type { Course, Kind } from '@/types'
import { touches, type Connection } from '@/services/connection'
import { TREE_PATH } from '@/services/library'
import {
  lastCourse,
  linkIn,
  nextName,
  preselect,
  rememberCourse,
  startDownload,
  canonicalName,
  type Share,
} from '@/services/share'
import { planUpload, type UploadPlan, type UploadTarget } from '@/services/upload'
import { blockedBy, downloadFailure, existingTarget, kindFor } from './shareForm'
import { formatBytes } from './stepLabels'

interface Props {
  connection: Connection
  share: Share
  // A link's download started, with its job id.
  onDownload(jobId: string): void
  // The reviewed files, for the upload to send.
  onUpload(target: UploadTarget, plan: UploadPlan): void
  onClose(): void
}

// Null while loading, 'failed' when the tree could not be read.
type Tree = Course[] | null | 'failed'

function FileList({ plan }: { plan: UploadPlan }) {
  return (
    <ul className="files">
      {plan.source && (
        <li className="file">
          <span className="file__name">{plan.source.file.name}</span>
          <span className="file__meta">
            <span className="chip">
              {plan.source.audio ? <Trans>Audio</Trans> : <Trans>Video</Trans>}
            </span>
            {plan.source.file.size !== null && formatBytes(plan.source.file.size)}
          </span>
        </li>
      )}
      {plan.materials.map((file) => (
        <li key={file.id} className="file">
          <span className="file__name">{file.name}</span>
          <span className="file__meta">
            <span className="chip">
              <Trans>Material</Trans>
            </span>
            {file.size !== null && formatBytes(file.size)}
          </span>
        </li>
      ))}
      {plan.skipped.map(({ file, reason }) => (
        <li key={file.id} className="file file--skipped">
          <span className="file__name">{file.name ?? '?'}</span>
          <span className="file__meta">
            <span className="chip chip--danger">
              {reason === 'second_source' ? (
                <Trans>Not sent: one video or audio file per lecture</Trans>
              ) : (
                <Trans>Not sent: FastStudy doesn't take this type</Trans>
              )}
            </span>
          </span>
        </li>
      ))}
    </ul>
  )
}

export default function ShareScreen({ connection, share, onDownload, onUpload, onClose }: Props) {
  const { t } = useLingui()
  const url = share.kind === 'text' ? linkIn(share.text) : null
  const plan = share.kind === 'files' ? planUpload(share.files) : null
  const sendable = url !== null || (plan !== null && (plan.source || plan.materials.length > 0))
  const [tree, setTree] = useState<Tree>(null)
  const [course, setCourse] = useState<string | null>(null)
  const [kind, setKind] = useState<Kind>('lecture')
  const [name, setName] = useState('')
  const edited = useRef(false)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<MessageDescriptor | null>(null)
  const latest = useRef(0)

  const load = useCallback(async () => {
    const gateway = connection.gateway()
    if (!gateway) return
    const id = ++latest.current
    try {
      const next = await gateway.get<Course[]>(TREE_PATH)
      if (id === latest.current) setTree(next)
    } catch {
      if (id === latest.current) setTree((prev) => (Array.isArray(prev) ? prev : 'failed'))
    }
  }, [connection])

  useEffect(() => {
    void load()
    return connection.onNotify((data) => {
      if (touches(data, 'tree')) void load()
    })
  }, [connection, load])

  const courses = Array.isArray(tree) ? tree : []
  const names = courses.map((c) => c.name).sort((a, b) => a.localeCompare(b))
  const chosen = courses.find((c) => c.name === course)
  // The suggestion ignores the typed name, which would otherwise feed back into its own kind.
  const suggestKind = kindFor(chosen, kind, '')
  const effectiveKind = kindFor(chosen, kind, name)
  const fallback =
    suggestKind === 'recitation'
      ? t({ message: 'Recitation', context: 'directory name' })
      : t({ message: 'Lecture', context: 'directory name' })

  // The first tree preselects the last used course; a course that vanished falls back the same way.
  useEffect(() => {
    if (!Array.isArray(tree)) return
    if (course === null || !tree.some((c) => c.name === course)) {
      setCourse(
        preselect(
          tree.map((c) => c.name).sort((a, b) => a.localeCompare(b)),
          lastCourse(),
        ),
      )
    }
  }, [tree, course])

  // The suggestion follows the course and kind until the user types their own name.
  useEffect(() => {
    if (!edited.current && course !== null) setName(nextName(chosen, suggestKind, fallback))
  }, [course, chosen, suggestKind, fallback])

  async function submit() {
    const gateway = connection.gateway()
    const lecture = name.trim()
    if (!gateway || !course || !lecture) return
    const target = {
      course,
      lecture: canonicalName(chosen, effectiveKind, lecture),
      kind: effectiveKind,
    }
    if (plan) {
      rememberCourse(course)
      onUpload(target, plan)
      return
    }
    if (!url) return
    setBusy(true)
    setFailure(null)
    try {
      const started = await startDownload(gateway, { url, ...target })
      rememberCourse(course)
      onDownload(started.jobId)
    } catch (err) {
      setFailure(downloadFailure(err))
      setBusy(false)
    }
  }

  const title = plan ? <Trans>Send files to the computer</Trans> : <Trans>Download a lecture</Trans>

  if (!sendable) {
    return (
      <section className="screen">
        <h2 className="screen__title">{title}</h2>
        <p className="screen__lead">
          {plan ? (
            <Trans>
              None of these files can be sent. Send an .mp4 video, an audio file or lecture
              materials.
            </Trans>
          ) : (
            <Trans>What you shared holds no link. Share a YouTube or Moodle video link.</Trans>
          )}
        </p>
        {plan && <FileList plan={plan} />}
        <button type="button" className="button" onClick={onClose}>
          <Trans>Close</Trans>
        </button>
      </section>
    )
  }

  const blocker = blockedBy(busy, course, name)
  const blocked =
    blocker === 'busy'
      ? t`Starting the download…`
      : blocker === 'course'
        ? t`Pick a course`
        : blocker === 'name'
          ? t`Name the lecture`
          : null
  const existing = existingTarget(url, plan, chosen, effectiveKind, name)

  return (
    <section className="screen">
      <h2 className="screen__title">{title}</h2>
      {url && (
        <p className="share__link" dir="ltr">
          {url}
        </p>
      )}
      {plan && <FileList plan={plan} />}

      {tree === null && (
        <p className="screen__lead">
          <Trans>Loading courses…</Trans>
        </p>
      )}
      {tree === 'failed' && (
        <>
          <p className="screen__lead">
            <Trans>Courses unavailable right now</Trans>
          </p>
          <button type="button" className="button" onClick={() => void load()}>
            <Trans>Try again</Trans>
          </button>
        </>
      )}
      {Array.isArray(tree) && names.length === 0 && (
        <p className="screen__lead">
          <Trans>Add a course in FastStudy on your computer first.</Trans>
        </p>
      )}
      {Array.isArray(tree) && names.length > 0 && (
        <>
          <label className="field">
            <span className="field__label">
              <Trans>Course</Trans>
            </span>
            <select
              className="field__input"
              value={course ?? ''}
              onChange={(e) => setCourse(e.target.value)}
            >
              {names.map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
          </label>
          {!chosen?.lectures_only && (
            <div className="tabs" role="group" aria-label={t`Kind`}>
              <button
                type="button"
                className="tabs__tab"
                aria-pressed={kind === 'lecture'}
                onClick={() => setKind('lecture')}
              >
                <Trans>Lecture</Trans>
              </button>
              <button
                type="button"
                className="tabs__tab"
                aria-pressed={kind === 'recitation'}
                onClick={() => setKind('recitation')}
              >
                <Trans>Recitation</Trans>
              </button>
            </div>
          )}
          <label className="field">
            <span className="field__label">
              <Trans>Name</Trans>
            </span>
            <input
              className="field__input"
              value={name}
              onChange={(e) => {
                edited.current = true
                setName(e.target.value)
              }}
            />
          </label>
          {existing === 'replace' && (
            <p className="screen__hint">
              <Trans>This one already exists. Its video or audio will be replaced.</Trans>
            </p>
          )}
          {existing === 'add' && (
            <p className="screen__hint">
              <Trans>This one already exists. The files are added to it.</Trans>
            </p>
          )}
          {(url || plan?.source) && (
            <p className="screen__hint">
              {url ? (
                <Trans>
                  The computer downloads it, then runs it if automatic runs are on in its settings.
                </Trans>
              ) : plan?.source?.audio ? (
                <Trans>
                  The computer stores the audio, then runs it if automatic runs are on in its
                  settings.
                </Trans>
              ) : (
                <Trans>
                  The computer stores the video, then runs it if automatic runs are on in its
                  settings.
                </Trans>
              )}
            </p>
          )}
          {failure && (
            <p className="notice notice--danger" role="alert">
              {t(failure)}
            </p>
          )}
          <button
            type="button"
            className="button button--primary"
            disabled={blocked !== null}
            title={blocked ?? undefined}
            onClick={() => void submit()}
          >
            {plan ? <Trans>Upload</Trans> : <Trans>Download</Trans>}
          </button>
          {blocked && <p className="screen__hint">{blocked}</p>}
        </>
      )}
      <button
        type="button"
        className="button"
        onClick={onClose}
        disabled={busy}
        title={busy ? t`Starting the download…` : undefined}
      >
        <Trans>Cancel</Trans>
      </button>
    </section>
  )
}
