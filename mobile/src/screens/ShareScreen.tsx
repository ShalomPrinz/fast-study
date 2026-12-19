import { useCallback, useEffect, useRef, useState } from 'react'
import { Trans, useLingui } from '@lingui/react/macro'
import type { MessageDescriptor } from '@lingui/core'
import { msg } from '@lingui/core/macro'
import type { Course } from '@/types'
import { touches, type Connection } from '@/services/connection'
import { GatewayError } from '@/services/gateway'
import { TREE_PATH } from '@/services/library'
import {
  lastCourse,
  lectureExists,
  linkIn,
  nextLectureName,
  preselect,
  rememberCourse,
  startDownload,
} from '@/services/share'

interface Props {
  connection: Connection
  // The shared text as it came; its first link is what downloads.
  text: string
  onStarted(jobId: string): void
  onClose(): void
}

// The download's refusals worth their own sentence (docs/ERROR-CODES.md); anything else reads generic.
const FAILURES: Record<string, MessageDescriptor> = {
  moodle_busy: msg`The computer is busy with Moodle right now. Try again in a moment.`,
  link_not_a_video: msg`This link isn't a video FastStudy can download.`,
  link_dead: msg`This link doesn't open. Check it and share it again.`,
  autodl_unreachable: msg`FastStudy's downloader isn't answering on the computer.`,
  gateway_service_unavailable: msg`FastStudy's downloader isn't running on the computer.`,
}
const GENERIC_FAILURE = msg`The download didn't start. Try again.`
// `invalid_request` names its `field`; only the lecture name is the user's to fix here.
const BAD_NAME = msg`This lecture name can't be used. Try another.`

// Null while loading, 'failed' when the tree could not be read.
type Tree = Course[] | null | 'failed'

export default function ShareScreen({ connection, text, onStarted, onClose }: Props) {
  const { t } = useLingui()
  const url = linkIn(text)
  const [tree, setTree] = useState<Tree>(null)
  const [course, setCourse] = useState<string | null>(null)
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
  const fallback = t({ message: 'Lecture', context: 'directory name' })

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

  // The suggestion follows the course until the user types their own name.
  useEffect(() => {
    if (!edited.current && course !== null) {
      setName(nextLectureName(chosen, fallback))
    }
  }, [course, chosen, fallback])

  async function submit() {
    const gateway = connection.gateway()
    const lecture = name.trim()
    if (!gateway || !url || !course || !lecture) return
    setBusy(true)
    setFailure(null)
    try {
      const started = await startDownload(gateway, { url, course, lecture })
      rememberCourse(course)
      onStarted(started.jobId)
    } catch (err) {
      const code = err instanceof GatewayError ? err.code : ''
      const field = err instanceof GatewayError ? err.params.field : undefined
      setFailure(
        code === 'invalid_request' && field === 'lecture'
          ? BAD_NAME
          : Object.hasOwn(FAILURES, code)
            ? FAILURES[code]
            : GENERIC_FAILURE,
      )
      setBusy(false)
    }
  }

  if (!url) {
    return (
      <section className="screen">
        <h2 className="screen__title">
          <Trans>Download a lecture</Trans>
        </h2>
        <p className="screen__lead">
          <Trans>What you shared holds no link. Share a YouTube or Moodle video link.</Trans>
        </p>
        <button type="button" className="button" onClick={onClose}>
          <Trans>Close</Trans>
        </button>
      </section>
    )
  }

  const blocked = busy
    ? t`Starting the download…`
    : !course
      ? t`Pick a course`
      : !name.trim()
        ? t`Name the lecture`
        : null

  return (
    <section className="screen">
      <h2 className="screen__title">
        <Trans>Download a lecture</Trans>
      </h2>
      <p className="share__link" dir="ltr">
        {url}
      </p>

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
          <label className="field">
            <span className="field__label">
              <Trans>Lecture name</Trans>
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
          {lectureExists(chosen, name) && (
            <p className="screen__hint">
              <Trans>This lecture already exists. Its video will be replaced.</Trans>
            </p>
          )}
          <p className="screen__hint">
            <Trans>
              The computer downloads it, then runs it if automatic runs are on in its settings.
            </Trans>
          </p>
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
            <Trans>Download</Trans>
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
