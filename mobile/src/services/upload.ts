import { useSyncExternalStore } from 'react'
import type { Kind } from '@/types'
// The one supported-materials table every service reads (lib/materials), taken at build time.
import MATERIAL_MIME from '../../../lib/materials/js/materials.json'
import SOURCES from '../../../lib/materials/js/sources.json'
import { GatewayError, jobFailure, type Gateway, type UploadStep } from './gateway'
import { Companion, type JobNotice, type PhoneFile, type UploadJob } from './native'

// Files from the phone into a lecture, through the gateway's database routes (database/docs/API.md):
// one video or audio file as the lecture's source and any supported materials, reviewed before sending.
// The phone's upload service sends them, so an upload goes on once the app is closed.

export const NOTIFY_PATH = '/database/notify'

export type SkipReason = 'second_source' | 'unsupported'

// The lecture's source: an `.mp4` video, or an audio file of a type lib/materials lists.
export interface UploadSource {
  file: PhoneFile
  audio: boolean
  ext: string
}

export interface UploadPlan {
  source: UploadSource | null
  materials: PhoneFile[]
  skipped: { file: PhoneFile; reason: SkipReason }[]
}

const extOf = (name: string | null) => name?.match(/\.([^.]+)$/)?.[1]?.toLowerCase() ?? null
const MIMES = MATERIAL_MIME as Record<string, string>
const VIDEO_MIMES = SOURCES.video as Record<string, string>
const AUDIO_MIMES = SOURCES.audio as Record<string, string>

// One source per upload: a second video or audio file is skipped, not sent (the desktop blocks it).
export function planUpload(files: PhoneFile[]): UploadPlan {
  const plan: UploadPlan = { source: null, materials: [], skipped: [] }
  for (const file of files) {
    const ext = extOf(file.name)
    const audio = ext !== null && Object.hasOwn(AUDIO_MIMES, ext)
    if (ext !== null && (audio || Object.hasOwn(VIDEO_MIMES, ext))) {
      if (plan.source) plan.skipped.push({ file, reason: 'second_source' })
      else plan.source = { file, audio, ext }
    } else if (ext !== null && Object.hasOwn(MIMES, ext)) {
      plan.materials.push(file)
    } else {
      plan.skipped.push({ file, reason: 'unsupported' })
    }
  }
  return plan
}

export interface UploadTarget {
  course: string
  lecture: string
  kind: Kind
}

// `/<service>/courses/{c}/lectures/{l}/<suffix>`, with `kind=recitation` for a recitation.
function pathOf(
  service: 'database' | 'backend',
  { course, lecture, kind }: UploadTarget,
  suffix: string,
  query: Record<string, string> = {},
): string {
  const params = new URLSearchParams(query)
  if (kind === 'recitation') params.set('kind', 'recitation')
  const search = params.toString().replace(/\+/g, '%20')
  const base = `/${service}/courses/${encodeURIComponent(course)}/lectures/${encodeURIComponent(lecture)}/${suffix}`
  return search ? `${base}?${search}` : base
}

// The upload's requests in order: materials first, so a source whose arrival auto-runs the pipeline
// finds them in place, then the source and its arrival.
export function stepsOf(target: UploadTarget, { source, materials }: UploadPlan): UploadStep[] {
  const steps: UploadStep[] = materials.map((file) => ({
    method: 'POST',
    path: pathOf('database', target, 'materials', { filename: file.name ?? '' }),
    file,
    type: mimeOf(file),
  }))
  if (source) {
    steps.push({
      method: 'PUT',
      path: pathOf('database', target, routeOf(source), queryOf(source)),
      file: source.file,
      type: (source.audio ? AUDIO_MIMES : VIDEO_MIMES)[source.ext],
    })
    // A dead backend must not fail a stored source; the desktop's own upload treats it the same.
    steps.push({ method: 'POST', path: pathOf('backend', target, 'video-arrived'), optional: true })
  }
  // A material upload broadcasts nothing, so the desktop's views hear of it from here, even after a failure.
  if (materials.length) {
    steps.push({
      method: 'POST',
      path: NOTIFY_PATH,
      json: { topics: ['tree'] },
      optional: true,
      always: true,
    })
  }
  return steps
}

const routeOf = (source: UploadSource) => (source.audio ? 'audio' : 'video')
const queryOf = (source: UploadSource): Record<string, string> =>
  source.audio ? { ext: source.ext } : {}

// The source's target is checked here, before any byte, since its PUT checks locks only after the whole
// body; then the phone's upload service takes the steps.
export async function sendUpload(
  gateway: Gateway,
  id: string,
  target: UploadTarget,
  plan: UploadPlan,
  notice: JobNotice,
  signal?: AbortSignal,
): Promise<void> {
  const { source } = plan
  if (source) {
    await gateway.get(pathOf('database', target, `${routeOf(source)}/check`, queryOf(source)))
  }
  signal?.throwIfAborted()
  await gateway.startUpload({
    id,
    steps: stepsOf(target, plan),
    total: totalOf(plan),
    meta: JSON.stringify(target),
    notice,
  })
}

function mimeOf(file: PhoneFile): string {
  const ext = extOf(file.name)
  return (ext && MIMES[ext]) || file.type || 'application/octet-stream'
}

export const totalOf = (plan: UploadPlan): number | null =>
  [plan.source?.file ?? null, ...plan.materials].reduce<number | null>(
    (sum, file) => (sum === null || !file || file.size === null ? null : sum + file.size),
    0,
  )

// The phone's uploads for the Status screen: those its upload service holds (from earlier runs of the
// app too, while the process lives) and those still checking their target.
export interface UploadEntry {
  id: string
  target: UploadTarget
  status: 'uploading' | 'done' | 'failed' | 'cancelled'
  sent: number
  // Null when a file's size is unknown.
  total: number | null
  // The failure's code, for its sentence.
  code: string | null
  // False once every file byte is sent, when a cancel would do nothing.
  cancellable: boolean
}

// The upload service as the store sees it; the app's is the native one.
export interface JobHost {
  list(): Promise<UploadJob[]>
  cancel(id: string): Promise<void>
  // Every change to a job; returns the unsubscribe.
  listen(onJob: (job: UploadJob) => void): () => void
}

export const nativeJobs: JobHost = {
  list: () => Companion.uploadJobs().then(({ jobs }) => jobs),
  cancel: (id) => Companion.cancelUploadJob({ id }),
  listen(onJob) {
    // A browser has no plugin: no jobs, and nothing to hear.
    const handle = Companion.addListener('uploadJob', onJob).catch(() => null)
    return () => void handle.then((h) => h?.remove())
  },
}

export interface Uploads {
  list(): UploadEntry[]
  subscribe(listener: () => void): () => void
  start(gateway: Gateway, target: UploadTarget, plan: UploadPlan, notice: JobNotice): void
  cancel(id: string): void
}

function targetOf(meta: string): UploadTarget | null {
  try {
    const target = JSON.parse(meta) as UploadTarget
    return typeof target?.course === 'string' && typeof target.lecture === 'string' ? target : null
  } catch {
    return null
  }
}

export function createUploads(host: JobHost = nativeJobs): Uploads {
  let entries: UploadEntry[] = []
  // Started here and not yet handed to the service; a cancel then stops the hand-over.
  const checking = new Map<string, AbortController>()
  const listeners = new Set<() => void>()

  function put(entry: UploadEntry) {
    const known = entries.some(({ id }) => id === entry.id)
    entries = known ? entries.map((e) => (e.id === entry.id ? entry : e)) : [entry, ...entries]
    for (const listener of listeners) listener()
  }

  function update(id: string, patch: Partial<UploadEntry>) {
    const entry = entries.find((e) => e.id === id)
    if (entry) put({ ...entry, ...patch })
  }

  // A failure's code takes a parse of its answer, so the failed row gets it a moment later.
  function fromJob(job: UploadJob) {
    const target = targetOf(job.meta) ?? entries.find((e) => e.id === job.id)?.target
    if (!target) return
    const { id, status, sent, total } = job
    const code = entries.find((e) => e.id === id)?.code ?? null
    put({ id, target, status, sent, total, code, cancellable: !job.committed })
    if (status === 'failed') void jobFailure(job).then((err) => update(id, { code: err.code }))
  }

  host.listen(fromJob)
  // The newest last, so each lands on top. A job an event or a start already put here is newer than
  // the list's copy of it, which is skipped.
  void host.list().then(
    (jobs) => jobs.filter(({ id }) => !entries.some((e) => e.id === id)).forEach(fromJob),
    () => {},
  )

  return {
    list: () => entries,
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    start(gateway, target, plan, notice) {
      const id = crypto.randomUUID()
      const controller = new AbortController()
      checking.set(id, controller)
      put({
        id,
        target,
        status: 'uploading',
        sent: 0,
        total: totalOf(plan),
        code: null,
        cancellable: true,
      })
      sendUpload(gateway, id, target, plan, notice, controller.signal)
        // A cancel that landed while the service was taking the job.
        .then(() => (controller.signal.aborted ? host.cancel(id) : undefined))
        .catch((err: unknown) =>
          update(
            id,
            controller.signal.aborted
              ? { status: 'cancelled' }
              : { status: 'failed', code: err instanceof GatewayError ? err.code : null },
          ),
        )
        .finally(() => checking.delete(id))
    },
    cancel(id) {
      const controller = checking.get(id)
      if (controller) controller.abort()
      else void host.cancel(id).catch(() => {})
    },
  }
}

export function useUploads(uploads: Uploads): UploadEntry[] {
  return useSyncExternalStore(uploads.subscribe, uploads.list)
}
