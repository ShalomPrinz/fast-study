import { useSyncExternalStore } from 'react'
import type { Kind } from '@/types'
// The one supported-materials table every service reads (lib/materials), taken at build time.
import MATERIAL_MIME from '../../../lib/materials/js/materials.json'
import { GatewayError, type Gateway } from './gateway'
import type { PhoneFile } from './native'

// Files from the phone into a lecture, through the gateway's database routes (database/docs/API.md):
// one `.mp4` as the video and any supported materials, reviewed by the user before anything is sent.

export const NOTIFY_PATH = '/database/notify'

export type SkipReason = 'second_video' | 'unsupported'

export interface UploadPlan {
  video: PhoneFile | null
  materials: PhoneFile[]
  skipped: { file: PhoneFile; reason: SkipReason }[]
}

const extOf = (name: string | null) => name?.match(/\.([^.]+)$/)?.[1]?.toLowerCase() ?? null
const MIMES = MATERIAL_MIME as Record<string, string>

// The desktop takes only an `.mp4` as a lecture's video, and only the materials lib/materials lists.
export function planUpload(files: PhoneFile[]): UploadPlan {
  const plan: UploadPlan = { video: null, materials: [], skipped: [] }
  for (const file of files) {
    const ext = extOf(file.name)
    if (ext === 'mp4') {
      if (plan.video) plan.skipped.push({ file, reason: 'second_video' })
      else plan.video = file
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

// Materials first, so a video whose arrival auto-runs the pipeline finds them in place; the video's
// target is checked before any byte is sent, since its PUT checks locks only after the whole body.
export async function sendUpload(
  gateway: Gateway,
  target: UploadTarget,
  plan: UploadPlan,
  { onProgress, signal }: { onProgress(sent: number): void; signal: AbortSignal },
): Promise<void> {
  if (plan.video) await gateway.get(pathOf('database', target, 'video/check'))
  let done = 0
  const step = (file: PhoneFile) => ({
    signal,
    onProgress: (sent: number) => onProgress(done + sent),
    after: () => (done += file.size ?? 0),
  })
  try {
    for (const file of plan.materials) {
      const { after, ...options } = step(file)
      const path = pathOf('database', target, 'materials', { filename: file.name ?? '' })
      await gateway.upload('POST', path, file, mimeOf(file), options)
      after()
      onProgress(done)
    }
    if (plan.video) {
      const { after, ...options } = step(plan.video)
      await gateway.upload(
        'PUT',
        pathOf('database', target, 'video'),
        plan.video,
        'video/mp4',
        options,
      )
      after()
      onProgress(done)
      // A dead backend must not fail a stored video; the desktop's own upload treats it the same.
      await gateway.post(pathOf('backend', target, 'video-arrived')).catch(() => {})
    }
  } finally {
    // A material upload broadcasts nothing, so the desktop's views hear of it from here.
    if (plan.materials.length) await gateway.post(NOTIFY_PATH, { topics: ['tree'] }).catch(() => {})
  }
}

function mimeOf(file: PhoneFile): string {
  const ext = extOf(file.name)
  return (ext && MIMES[ext]) || file.type || 'application/octet-stream'
}

export const totalOf = (plan: UploadPlan): number | null =>
  [plan.video, ...plan.materials].reduce<number | null>(
    (sum, file) => (sum === null || !file || file.size === null ? null : sum + file.size),
    0,
  )

// The uploads this run of the app started, for the Status screen; they live on the phone only.
export interface UploadEntry {
  id: string
  target: UploadTarget
  status: 'uploading' | 'done' | 'failed' | 'cancelled'
  sent: number
  // Null when a file's size is unknown.
  total: number | null
  // The failure's code, for its sentence.
  code: string | null
}

export interface Uploads {
  list(): UploadEntry[]
  subscribe(listener: () => void): () => void
  start(gateway: Gateway, target: UploadTarget, plan: UploadPlan): void
  cancel(id: string): void
}

export function createUploads(): Uploads {
  let entries: UploadEntry[] = []
  const controllers = new Map<string, AbortController>()
  const listeners = new Set<() => void>()

  function update(id: string, patch: Partial<UploadEntry>) {
    entries = entries.map((entry) => (entry.id === id ? { ...entry, ...patch } : entry))
    for (const listener of listeners) listener()
  }

  return {
    list: () => entries,
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    start(gateway, target, plan) {
      const id = crypto.randomUUID()
      const controller = new AbortController()
      controllers.set(id, controller)
      const entry: UploadEntry = {
        id,
        target,
        status: 'uploading',
        sent: 0,
        total: totalOf(plan),
        code: null,
      }
      entries = [entry, ...entries]
      for (const listener of listeners) listener()
      sendUpload(gateway, target, plan, {
        signal: controller.signal,
        onProgress: (sent) => update(id, { sent }),
      })
        .finally(() => controllers.delete(id))
        .then(
          () => update(id, { status: 'done' }),
          (err: unknown) =>
            update(
              id,
              controller.signal.aborted
                ? { status: 'cancelled' }
                : { status: 'failed', code: err instanceof GatewayError ? err.code : null },
            ),
        )
    },
    cancel(id) {
      controllers.get(id)?.abort()
    },
  }
}

export function useUploads(uploads: Uploads): UploadEntry[] {
  return useSyncExternalStore(uploads.subscribe, uploads.list)
}
