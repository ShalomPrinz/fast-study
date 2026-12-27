// The fake gateway over real HTTPS, for the emulator smoke: the unit tests' route table and helpers
// (src/services/fakeGateway.ts) behind a node server, with fixed data for every screen.
import { execFileSync } from 'node:child_process'
import { X509Certificate } from 'node:crypto'
import { mkdtempSync, readFileSync, statSync } from 'node:fs'
import { createServer, type Server } from 'node:https'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import type { Course } from '@/types'
import type { WireStatus } from '@/services/connection'
import type { WireJob } from '@/services/downloads'
import {
  createFakeGateway,
  failure,
  HEARTBEAT_FRAME,
  json,
  type FakeRoute,
} from '@/services/fakeGateway'
import { AUTH_HEADER } from '@/services/gateway'

export const TOKEN = 'smoke-token'
// The app's dev version, so the updater finds nothing newer.
const DESKTOP_VERSION = '0.0.0'
export const probe: { version: string; hold: Promise<void> | null; fail: boolean } = { version: '0.3.7', hold: null, fail: false }
const BEAT_MS = 5000

export interface SmokeGateway {
  port: number
  fingerprint: string
  // The pairing QR's text for `addresses`, as the desktop's Settings shows it.
  qr(...addresses: string[]): string
  // False stops heartbeats on every open stream, so the phone sees a silent desktop.
  beating: boolean
  // True cuts every connection and drops each new one, as a sleeping desktop does.
  down: boolean
  // True takes each new request and never answers it, so the phone stays connecting.
  holding: boolean
  // Every request served, `METHOD /path`.
  served: string[]
  reset(): void
  close(): Promise<void>
}

const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000).toISOString()

const STATUS = (): WireStatus => ({
  runner: { running: true, total: 3, done: 1 },
  in_flight: [
    {
      course: 'אלגוריתמים',
      lecture: 'הרצאה 4',
      kind: 'lecture',
      step: 'summarize',
      started_at: minutesAgo(2),
    },
  ],
  queue: [{}],
})

const JOBS = (): WireJob[] => [
  {
    id: 'job-1',
    status: 'running',
    dest: 'app',
    course: 'מבני נתונים',
    lecture: 'הרצאה 7',
    startedAt: Date.now() - 45_000,
    stalled: false,
  },
]

const PDF_MTIME = 1_766_000_000

function lecture(name: string, summary: boolean, pdf: boolean, done = false) {
  return {
    name,
    done,
    files: {
      'summary.md': { exists: summary, size: summary ? 2048 : null, mtime: null },
      'summary.pdf': {
        exists: pdf,
        size: pdf ? SUMMARY_PDF.byteLength : null,
        mtime: pdf ? PDF_MTIME : null,
      },
      // Never opened: it only gives the summary page its Drive button.
      'drive_url.txt': { exists: pdf, url: pdf ? 'https://drive.google.com/file/d/smoke' : null },
    },
    materials: [],
  }
}

// Four courses as a semester looks: summaries done, one waiting for its PDF, one not run yet, and one
// course the user finished.
const TREE = (): Course[] =>
  [
    {
      name: 'אלגוריתמים',
      lectures_only: false,
      lectures: [
        lecture('הרצאה 1', true, true, true),
        lecture('הרצאה 2', true, true, true),
        lecture('הרצאה 3', true, true),
        lecture('הרצאה 4', true, false),
        lecture('הרצאה 5', false, false),
      ],
      recitations: [lecture('תרגול 1', true, true, true), lecture('תרגול 2', true, true)],
    },
    {
      name: 'מבני נתונים',
      lectures_only: true,
      lectures: [lecture('הרצאה 6', true, true, true), lecture('הרצאה 7', false, false)],
      recitations: [lecture('תרגול 3', true, true, true)],
    },
    {
      name: 'אלגברה לינארית 1',
      lectures_only: false,
      lectures: [lecture('הרצאה 1', true, true), lecture('הרצאה 2', true, true)],
      recitations: [],
    },
    {
      name: 'תכנות מתקדם',
      lectures_only: false,
      lectures: [lecture('הרצאה 1', true, true, true)],
      recitations: [lecture('תרגול 1', true, true, true)],
    },
  ] as unknown as Course[]

// Summaries as the desktop writes them, by `course/lecture`, for the search: one word in three courses,
// in a sentence, in bold and in a table. A lecture missing here answers with one general sentence.
const SUMMARIES: Record<string, string> = {
  'אלגברה לינארית 1/הרצאה 1': `# ערכים עצמיים

אחרי **מיון** הערכים העצמיים לפי גודלם, הווקטור העצמי הראשון מצביע לכיוון שבו המטריצה מותחת הכי הרבה. דוגמה: $A = PDP^{-1}$.`,
  'אלגוריתמים/הרצאה 1': `# מיון וסיבוכיות

- **מיון מיזוג** מחלק את הקלט לשני חצאים, ממיין כל אחד מהם וממזג. זמן הריצה הוא $O(n \\log n)$.
- מיון מהיר עובד במקום.`,
  'אלגוריתמים/הרצאה 2': `# השוואה

| אלגוריתם | זמן ממוצע | יציב |
|---|---|---|
| מיון מהיר | $O(n \\log n)$ | לא |
| מיון מיזוג | $O(n \\log n)$ | כן |`,
  'אלגוריתמים/הרצאה 4': `# גרפים

מיון טופולוגי מסדר את הקודקודים כך שכל קשת הולכת קדימה.`,
  'מבני נתונים/הרצאה 6': `# ערימות

ערימה מאפשרת לשלוף את האיבר הקטן ביותר, ולכן **מיון ערימה** רץ בזמן $O(n \\log n)$ בלי זיכרון נוסף.`,
}

const summariesOf = (course: Course) =>
  (['lecture', 'recitation'] as const).flatMap((kind) =>
    course[`${kind}s`]
      .filter((l) => l.files['summary.md'].exists)
      .map(({ name }) => ({
        name,
        kind,
        content: SUMMARIES[`${course.name}/${name}`] ?? '# סיכום\n\nחזרה על ההגדרות מהשיעור.',
      })),
  )

// A one-page PDF drawn with shapes and a standard font, so pdf.js needs no font data to show it.
function buildPdf(): Uint8Array<ArrayBuffer> {
  const content =
    '0.24 0.42 0.85 rg 50 700 495 60 re f 0 0 0 rg BT /F1 28 Tf 70 720 Td (Lecture summary) Tj ET ' +
    '0.85 0.9 1 rg 50 450 495 220 re f 0 0 0 rg BT /F1 14 Tf 70 640 Td (FastStudy smoke test) Tj ET'
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ]
  let out = '%PDF-1.4\n'
  const offsets = objects.map((body, i) => {
    const at = out.length
    out += `${i + 1} 0 obj\n${body}\nendobj\n`
    return at
  })
  const xref = out.length
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`
  for (const at of offsets) out += `${String(at).padStart(10, '0')} 00000 n \n`
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return new TextEncoder().encode(out)
}
const SUMMARY_PDF = buildPdf()

// A self-signed cert with no SAN, as the gateway makes on first pairing.
function makeCert(): { key: Buffer; cert: Buffer } {
  const dir = mkdtempSync(join(tmpdir(), 'smoke-cert-'))
  const key = join(dir, 'key.pem')
  const cert = join(dir, 'cert.pem')
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-days',
      '2',
      '-subj',
      '/CN=FastStudy',
      '-keyout',
      key,
      '-out',
      cert,
    ],
    { stdio: 'ignore' },
  )
  return { key: readFileSync(key), cert: readFileSync(cert) }
}

export async function startSmokeGateway(): Promise<SmokeGateway> {
  const { key, cert } = makeCert()
  const encoder = new TextEncoder()

  // A stream that beats while `beating`, as every gateway stream to a phone does.
  const stream: FakeRoute = () => {
    let timer: ReturnType<typeof setInterval>
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        const beat = () => {
          if (gateway.beating) controller.enqueue(encoder.encode(HEARTBEAT_FRAME))
        }
        beat()
        timer = setInterval(beat, BEAT_MS)
      },
      cancel() {
        clearInterval(timer)
      },
    })
    return new Response(body, { headers: { 'Content-Type': 'text/event-stream' } })
  }

  const authed =
    (route: FakeRoute): FakeRoute =>
    (request) =>
      request.headers.get(AUTH_HEADER) === `Bearer ${TOKEN}`
        ? route(request)
        : failure(401, 'unauthorized')

  const fake = createFakeGateway({
    routes: {
      'POST /pair': () => json({ deviceId: 'smoke-phone', token: TOKEN }),
      'GET /gateway/hello': authed(() => json({ version: probe.version, language: null })),
      'GET /gateway/app.apk': authed(async () => {
        if (probe.hold) await probe.hold
        if (probe.fail) return failure(500, 'broken')
        return new Response(new Uint8Array(readFileSync('/tmp/new.apk')), {
          headers: { 'Content-Type': 'application/vnd.android.package-archive', 'Content-Length': String(statSync('/tmp/new.apk').size) },
        })
      }),
      'GET /backend/status': authed(() => json(STATUS())),
      'GET /database/events': authed(stream),
      'GET /database/tree': authed(() => json(TREE())),
      'GET /downloader/jobs': authed(() => json({ jobs: JOBS() })),
      'GET /downloader/events': authed(stream),
      ...Object.fromEntries(
        TREE().map((course) => [
          `GET /database/courses/${encodeURIComponent(course.name)}/summaries`,
          authed(() => json({ summaries: summariesOf(course) })),
        ]),
      ),
      // Every lecture's summary answers with the same small PDF and text.
      ...Object.fromEntries(
        TREE().flatMap((course) =>
          [...course.lectures, ...course.recitations].flatMap((l) => {
            const base = `GET /database/courses/${encodeURIComponent(course.name)}/lectures/${encodeURIComponent(l.name)}`
            const pdf = () =>
              new Response(SUMMARY_PDF, { headers: { 'Content-Type': 'application/pdf' } })
            const mark = authed(() => new Response(null, { status: 204 }))
            return [
              [`${base}/done`.replace('GET', 'PUT'), mark],
              [`${base}/done`.replace('GET', 'DELETE'), mark],
              [`${base}/files/summary.pdf`, authed(pdf)],
              [`${base}/summary`, authed(() => json({ content: '# Summary', hasOriginal: false }))],
            ]
          }),
        ),
      ),
    },
  })

  async function serve(req: IncomingMessage, res: ServerResponse) {
    if (gateway.down) return req.socket.destroy()
    if (gateway.holding) return
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(chunk as Buffer)
    const headers = new Headers()
    for (const [name, value] of Object.entries(req.headers)) {
      if (typeof value === 'string') headers.set(name, value)
    }
    const aborted = new AbortController()
    res.on('close', () => aborted.abort())
    const request = new Request(`https://${req.headers.host}${req.url}`, {
      method: req.method,
      headers,
      body: chunks.length ? Buffer.concat(chunks) : undefined,
      signal: aborted.signal,
    })
    gateway.served.push(`${request.method} ${new URL(request.url).pathname}`)
    const response = await fake.fetch(request)
    res.writeHead(response.status, Object.fromEntries(response.headers))
    if (!response.body) return res.end()
    const body = Readable.fromWeb(response.body as import('node:stream/web').ReadableStream)
    res.on('close', () => body.destroy())
    body.pipe(res)
  }

  const server: Server = createServer({ key, cert }, (req, res) => {
    serve(req, res).catch(() => res.destroy())
  })
  const sockets = new Set<import('node:net').Socket>()
  server.on('secureConnection', (socket) => {
    if (gateway.down) return socket.destroy()
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
  })
  await new Promise<void>((resolve) => server.listen(0, '0.0.0.0', resolve))
  const port = (server.address() as import('node:net').AddressInfo).port
  const fingerprint = new X509Certificate(cert).fingerprint256

  let down = false
  const gateway: SmokeGateway = {
    port,
    fingerprint,
    qr: (...addresses) =>
      JSON.stringify({ v: 1, code: 'smoke-code', port, fingerprint, addresses }),
    beating: true,
    holding: false,
    get down() {
      return down
    },
    set down(value) {
      down = value
      if (value) for (const socket of sockets) socket.destroy()
    },
    served: [],
    reset() {
      gateway.beating = true
      gateway.down = false
      gateway.holding = false
      gateway.served.length = 0
    },
    close: () =>
      new Promise((resolve) => {
        for (const socket of sockets) socket.destroy()
        server.close(() => resolve())
      }),
  }
  return gateway
}
