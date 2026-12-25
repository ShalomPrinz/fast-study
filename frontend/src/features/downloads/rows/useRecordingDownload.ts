import { useRef, useState } from 'react'
import type { Kind } from '@/types'
import type { Item, PasscodeError } from '@/services/autoDownloader'
import {
  isPasscodeError,
  isReconnectError,
  isUnsupportedError,
  saveZoomPasscode,
} from '@/services/autoDownloader'
import { downloadItem } from '@/services/downloadServer'
import type { JobProgress } from '@/shared/contexts/DownloadJobsContext'
import { markRowStarting } from '@/shared/contexts/DownloadJobsContext'
import type { PasscodePromptProps } from '@/features/downloads/bulk/PasscodePrompt'
import { toastDownloadError, toastLectureBusy } from '@/features/downloads/downloadErrors'
import { applyRenames } from '@/features/downloads/renames'
import { toastCaptchaSolved } from '@/features/downloads/captcha/zoomCaptcha'
import { useResolveMedia } from '@/features/downloads/session/ResolvedMediaContext'
import { useRowEditsDispatch } from '@/features/downloads/session/RowEditsContext'
import { useWithMoodleLock } from '@/features/downloads/moodle-lock/MoodleLockContext'
import { isMoodleBusyError } from '@/services/http'
import { useRunnerStatus } from '@/shared/contexts/RunnerStatusContext'
import { unskipForDownload } from '@/features/downloads/unskip'
import { useCourseTreeContext } from '@/shared/contexts/CourseTreeContext'
import { isLectureRenameLocked } from '@/features/lectures/rename/renameLock'

type Result = 'fail' | null

// The download effect only — whole-row download, per-clip retry and their own state; display and
// the overwrite confirm live in the row. `name` is the row's resolved name; `siblings` the split
// siblings a whole-row download could land on, which the pipeline lock covers too.
export function useRecordingDownload({
  item,
  course,
  name: effectiveName,
  kind,
  siblings,
  onReconnect,
}: {
  item: Item
  course: string
  name: string
  kind: Kind
  siblings: readonly string[]
  onReconnect: () => void
}) {
  // What this download proves the file to be — one of the two moments an 'unknown' row learns its
  // type (the bulk queue is the other), reported upward so the answer outlives this row.
  const resolveMedia = useResolveMedia()
  // The server's canonical spelling replaces the row's name, so the row compares against disk.
  const { setName, lock } = useRowEditsDispatch()
  const withMoodleLock = useWithMoodleLock()
  const { courses } = useCourseTreeContext()
  // Latest runner status by ref: a confirm or passcode replay runs a closure from an earlier render.
  const { status } = useRunnerStatus()
  const statusRef = useRef(status)
  statusRef.current = status
  const [pending, setPending] = useState(false)
  const [retryingId, setRetryingId] = useState<string | null>(null)
  const [result, setResult] = useState<Result>(null)

  // Opened on a 409 passcode gate. Never co-renders with the overwrite confirm, which is
  // already dismissed by the time download() can hit the 409.
  const [passcodePrompt, setPasscodePrompt] = useState(false)
  const [savingPasscode, setSavingPasscode] = useState(false)
  const [passcodeReason, setPasscodeReason] = useState<PasscodeError['reason']>('missing')
  // The intent that hit the passcode gate, resumed once the passcode is saved: the whole-row download
  // or a single job's retry. `name` is what the passcode is saved for and what a failure toasts.
  const passcodeResume = useRef<{ name: string; run: () => Promise<void> } | null>(null)

  // Shared trigger behind the reconnect/passcode gates. Success is the jobs' to report; only a
  // failure to queue surfaces here. `resume` re-runs the intent after a passcode. `lands` is every
  // lecture the download may write.
  async function runIntent(
    args: { ref: string; course: string; name: string; kind: Kind; only?: boolean },
    name: string,
    lands: readonly string[],
    resume: () => Promise<void>,
  ) {
    // The arriving file would wipe the lecture under a run that keeps writing the old video's outputs.
    const busy = lands.find((n) =>
      isLectureRenameLocked(statusRef.current, args.course, n, args.kind),
    )
    if (busy !== undefined) {
      toastLectureBusy(busy)
      return
    }
    // Until the POST settles the row has no job yet, which a section's "Download all" must still see.
    const settle = markRowStarting(args.course, args.ref, {
      name: args.name,
      kind: args.kind,
      media: item.resolvedMedia ?? item.media,
    })
    let jobIds: readonly string[] = []
    try {
      // The row's `moodle` flag decides, as it does the row's disabled state (`rowLocked`).
      const send = () => downloadItem(args)
      const answer = await (item.moodle ? withMoodleLock(send) : send())
      const { media, renames, captchaSolved } = answer
      jobIds = answer.jobIds
      // An accepted whole-row download un-skips the row; a clip retry is not a new start.
      if (!args.only) void unskipForDownload(courses, args.course, [args.ref])
      resolveMedia(args.ref, media)
      toastCaptchaSolved(captchaSolved)
      // An accepted whole-row download pins its name, so the tree refresh it causes cannot move the
      // row off it. A clip retry carries its job's title, never the row's.
      if (!args.only) lock(args.ref, { course: args.course, name: args.name, kind: args.kind })
      applyRenames(renames, [args], setName)
    } catch (err) {
      // Reconnect and passcode steer the UI elsewhere, so only the fallthrough toasts.
      if (isReconnectError(err)) onReconnect()
      // Raced the push that disables the button: nothing was sent, so the row stays as it was.
      else if (isMoodleBusyError(err)) return
      else if (isPasscodeError(err)) {
        passcodeResume.current = { name, run: resume }
        setPasscodeReason(err.reason)
        setPasscodePrompt(true)
      } else {
        // A 422 is the probe's verdict on this file, so it resolves the row as surely as a success.
        if (isUnsupportedError(err))
          resolveMedia(
            args.ref,
            'unsupported',
            err.code ? { code: err.code, params: err.params ?? {} } : undefined,
          )
        setResult('fail')
        toastDownloadError(name, err)
      }
    } finally {
      settle(jobIds)
    }
  }

  async function download() {
    setPending(true)
    setResult(null)
    await runIntent(
      { ref: item.ref, course, name: effectiveName, kind },
      effectiveName,
      // An assignment file lands in no lecture, so no pipeline lock applies.
      item.media === 'assignment' ? [] : [effectiveName, ...siblings],
      download,
    )
    setPending(false)
  }

  // Replay one job's download (a single clip) via `only`, leaving its siblings untouched.
  async function retryClip(job: JobProgress) {
    setRetryingId(job.id)
    setResult(null)
    await runIntent(
      { ref: job.ref, course: job.course, name: job.title, kind: job.kind, only: true },
      job.title,
      [job.title],
      () => retryClip(job),
    )
    setRetryingId(null)
  }

  // Save the passcode, then resume whatever intent hit the gate (row download or a per-job retry).
  // Closing the modal and starting the resume batch into one render, so no spinner flashes off.
  async function submitPasscode(passcode: string, scope: 'course' | 'lecture') {
    if (!passcode) return
    const resume = passcodeResume.current
    const name = resume?.name ?? effectiveName
    setSavingPasscode(true)
    try {
      await saveZoomPasscode({ course, name, passcode, scope })
    } catch (err) {
      setResult('fail')
      toastDownloadError(name, err)
      setSavingPasscode(false)
      setPasscodePrompt(false)
      passcodeResume.current = null
      return
    }
    setSavingPasscode(false)
    setPasscodePrompt(false)
    passcodeResume.current = null
    await (resume?.run ?? download)()
  }

  function cancelPasscode() {
    setPasscodePrompt(false)
    passcodeResume.current = null
    setResult('fail')
  }

  // Shaped for <PasscodePrompt>; null when the gate is closed.
  const passcode: PasscodePromptProps | null = passcodePrompt
    ? {
        reason: passcodeReason,
        busy: savingPasscode,
        onSubmit: submitPasscode,
        onCancel: cancelPasscode,
      }
    : null

  return {
    download,
    retryClip,
    pending,
    retryingId,
    failed: result === 'fail',
    passcode,
  }
}
