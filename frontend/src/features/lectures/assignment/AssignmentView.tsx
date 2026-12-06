import { Trans, useLingui } from '@lingui/react/macro'
import { plural } from '@lingui/core/macro'
import { useParams } from 'react-router-dom'
import Tooltip from '@/shared/components/Tooltip'
import Icon from '@/shared/components/Icon'
import NotFoundPanel from '@/shared/components/NotFoundPanel'
import PageHeader from '@/shared/components/PageHeader'
import { useCourseTreeContext } from '@/shared/contexts/CourseTreeContext'
import { assignmentNotFound, routeMiss } from '@/shared/utils/notFound'
import { FileSize } from '@/shared/components/FileSize'
import { assignmentFileKey } from '@/shared/utils/inFlightKey'
import { routeParam } from '@/shared/utils/routes'
import {
  fetchAssignmentDoc,
  fetchAssignmentFileText,
  fetchSummaryContent,
  setAssignmentFileAttach,
} from '@/services/database'
import { transcribeAssignmentFile } from '@/services/backend'
import { toastFailure } from '@/shared/utils/failure'
import { useRunnerStatus } from '@/shared/contexts/RunnerStatusContext'
import { useSupportedMaterials } from '@/shared/contexts/SupportedMaterialsContext'
import { materialAttached, materialSupported, materialTooLarge } from '@/shared/utils/materials'
import { assignmentClipboardText, hasAssignmentGuides } from '@/shared/utils/aiChat'
import { chosenSummaries, docInputs, inputsLocked } from './assignmentDocs'
import {
  attachedFileTexts,
  fileRun,
  fileTextState,
  isPdf,
  needsConversion,
} from './assignmentFileText'
import {
  canOpenWith,
  canReveal,
  openAssignmentFile,
  openAssignmentFileWith,
  revealAssignmentFile,
} from '@/services/open'
import StudyDoneButton from '@/features/lectures/study/StudyDoneButton'
import { MaterialNameButton } from '@/features/lectures/materials/MaterialChip'
import OpenWithMenu from '@/features/lectures/materials/OpenWithMenu'
import StudyWithAiCard, { type StudyWithAiCopy } from '@/features/lectures/study/StudyWithAiCard'
import { RenamableAssignmentTitle } from '@/features/lectures/rename/RenamableTitle'
import FileTextStatus from './FileTextStatus'
import AssignmentDocCard from './AssignmentDocCard'
import CourseMaterialBox from './CourseMaterialBox'
import '@/styles/button.css'
import '@/styles/panel.css'
import '@/features/lectures/materials/MaterialChip.css'
import '@/styles/ai-split.css'
import './AssignmentView.css'

// A course assignment: its files (each opens in the OS default app, with a "send to Gemini" switch), the
// course material chosen with it, and the study cards built from both. See docs/LECTURES.md.
export default function AssignmentView() {
  const { t } = useLingui()
  const params = useParams<{ course: string; assignment: string }>()
  const course = routeParam(params.course)
  const assignment = routeParam(params.assignment)
  const { courses, loadFailed } = useCourseTreeContext()
  const supported = useSupportedMaterials()
  const { status, getAssignmentRun, getAssignmentError } = useRunnerStatus()

  const miss = routeMiss(assignmentNotFound(courses, course, assignment), loadFailed)
  if (miss) return <NotFoundPanel {...miss} />
  const courseNode = courses.find((c) => c.name === course)
  const node = courseNode?.assignments.find((a) => a.name === assignment)
  if (!courseNode || !node) return null
  const { files: fileRows, done, lectures: chosen, docs } = node

  const reveal = canReveal()
  const run = getAssignmentRun(course, assignment)
  const error = getAssignmentError(course, assignment)
  const locked = inputsLocked(run)
  const inputs = docInputs(node, courseNode, supported)
  const files = fileRows.length
  const lectures = chosen.length
  const fileTexts = attachedFileTexts(status, course, assignment, fileRows, supported)
  const aiReady =
    inputs.summaries > 0 ||
    docs.intuition !== null ||
    docs.solution !== null ||
    fileTexts.withText.length > 0 ||
    needsConversion(status, course, assignment, fileRows, supported).length > 0

  // A forced run: Gemini reads the PDF again whatever its text or error state.
  async function extract(name: string) {
    try {
      await transcribeAssignmentFile(course, assignment, name, true)
    } catch (e) {
      toastFailure(e)
    }
  }

  async function toggleAttach(name: string, attach: boolean) {
    try {
      await setAssignmentFileAttach(course, assignment, name, attach)
    } catch (e) {
      toastFailure(e)
    }
  }

  const aiCopy: StudyWithAiCopy = {
    subtitle: (provider) =>
      t`Copies the assignment files, the chosen summaries and the generated guides, then opens ${provider}.`,
    emptySubtitle: t`Available once an assignment file is read, or you choose course material or generate a guide.`,
    hint: t`Available once an assignment file is read, or you choose course material or generate a guide.`,
    info: t`Paste the assignment material with Ctrl+V, we already copied it for you.`,
    copied: t`Assignment material copied — paste it in the chat with Ctrl+V.`,
    copyFailed: t`Couldn't copy the assignment material. Try again.`,
  }

  async function collectAiText(): Promise<string> {
    const summaries = chosenSummaries(courseNode!, chosen)
    // Code-converted files from before the feature (or a lost trigger) have no text yet; convert them now (`done` is synchronous).
    const converted = await Promise.all(
      needsConversion(status, course, assignment, fileRows, supported).map(async (n) => {
        try {
          await transcribeAssignmentFile(course, assignment, n)
          return { name: n, text: (await fetchAssignmentFileText(course, assignment, n)).content }
        } catch {
          return null // unreadable: it stays in the "please attach" line
        }
      }),
    )
    const gotConverted = converted.filter((c) => c !== null)
    const missingNames = fileTexts.withoutText.filter(
      (n) => !gotConverted.some((c) => c.name === n),
    )
    const [texts, fetched, intuition, solution] = await Promise.all([
      Promise.all(summaries.map((s) => fetchSummaryContent(course, s.entry.name, s.entry.kind))),
      Promise.all(fileTexts.withText.map((n) => fetchAssignmentFileText(course, assignment, n))),
      docs.intuition ? fetchAssignmentDoc(course, assignment, 'intuition') : null,
      docs.solution ? fetchAssignmentDoc(course, assignment, 'solution') : null,
    ])
    const fileList = [
      ...fileTexts.withText.map((name, i) => ({ name, text: fetched[i].content })),
      ...gotConverted,
    ]
    const hasFiles = fileList.length > 0
    const missing = missingNames.join(', ')
    const base = hasFiles
      ? t`I'm working on this assignment and want to understand it in depth, not just get answers. Below are the assignment's files, transcribed to text with the questions included, the course material I chose and any guides I already have.

To start, reply with a single sentence — "Which question do you want to work on first?" — followed by a numbered list of the assignment's questions, each with a one-line description.`
      : hasAssignmentGuides(docs)
        ? t`I'm working on this assignment and want to understand it in depth, not just get answers. Below are the course material I chose and any guides I already have.

To start, reply with a single sentence — "Which question do you want to work on first?" — followed by a numbered list of the assignment's questions, each with a one-line description.`
        : t`I'm working on this assignment and want to understand it in depth, not just get answers. Below is the course material I chose. The assignment itself is not included.

To start, reply with a single sentence asking me to paste the question I want to work on, or to attach the assignment file or text. After that, help me work through it in depth.`
    const prompt = missing
      ? `${base}\n\n${t`These assignment files are not included below, so ask me to attach them: ${missing}`}`
      : base
    return assignmentClipboardText({
      prompt,
      course,
      assignment,
      files: fileList,
      lectures: summaries.map((s, i) => ({
        kind: s.entry.kind,
        title: s.entry.name,
        summary: texts[i].content,
      })),
      intuition: intuition?.content ?? null,
      solution: solution?.content ?? null,
    })
  }

  return (
    <main
      className="main-view main-view--page"
      data-testid="assignment-view"
      data-course={course}
      data-assignment={assignment}
    >
      <PageHeader
        eyebrow={course}
        title={
          <RenamableAssignmentTitle
            key={`${course}/${assignment}`}
            course={course}
            assignment={assignment}
          />
        }
        meta={
          <span>
            {t`${plural(files, { one: '# file', other: '# files' })} · ${plural(lectures, { 0: 'no course material', one: '# lecture attached', other: '# lectures attached' })}`}
          </span>
        }
        actions={
          <StudyDoneButton
            key={`${course}/${assignment}`}
            course={course}
            lecture={assignment}
            kind="assignment"
            done={done}
          />
        }
      />
      <div className="page-body ai-split-body">
        <div className="page-column ai-split-page">
          <div className="ai-split">
            <div className="assignment-main">
              <section className="assignment-section">
                <div className="assignment-section-head">
                  <h2 className="assignment-section-title">
                    <Trans>Materials</Trans>
                  </h2>
                  <span className="assignment-section-hint">
                    <Trans>Files that are switched on are sent to Gemini.</Trans>
                  </span>
                </div>
                <ul className="assignment-files">
                  {fileRows.map((f) => {
                    const name = f.name
                    const canSupport = supported !== null && materialSupported(f, supported)
                    const attached = materialAttached(f, supported)
                    const switchHint =
                      supported === null
                        ? t`Waiting for the supported file types`
                        : !canSupport
                          ? t`Gemini can't read this file type`
                          : locked
                            ? t`Can't change the inputs while a document is being generated`
                            : attached
                              ? t`Sent to Gemini`
                              : t`Not sent to Gemini`
                    return (
                      <li key={f.name} className="assignment-file" data-testid="assignment-file">
                        <div className="assignment-file-head">
                          <Icon icon="file" />
                          <MaterialNameButton
                            label={f.name}
                            hint={t`Open ${{ name: f.name }}`}
                            onOpen={() => openAssignmentFile(course, assignment, f.name)}
                          />
                          <span className="assignment-file-size">
                            <FileSize bytes={f.size} />
                          </span>
                          {materialTooLarge(f, supported) && (
                            <Tooltip
                              content={t`Over 10 MB — generating might fail while this is attached`}
                            >
                              <span
                                className="material-chip-large"
                                role="img"
                                aria-label={t`Over 10 MB — generating might fail while this is attached`}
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
                                disabled={!canSupport || locked}
                                aria-label={t`Send ${name} to Gemini`}
                                onChange={(e) => void toggleAttach(f.name, e.target.checked)}
                              />
                              <span className="material-switch-track" />
                            </label>
                          </Tooltip>
                          {canOpenWith() && (
                            <OpenWithMenu
                              onOpenWith={() => openAssignmentFileWith(course, assignment, f.name)}
                            />
                          )}
                        </div>
                        <div className="assignment-file-actions">
                          <FileTextStatus
                            state={fileTextState(status, course, assignment, f, supported)}
                            pdf={attached && isPdf(f.name)}
                            hasText={f.text_mtime !== null}
                            size={f.size}
                            run={fileRun(status, course, assignment, f.name)}
                            error={status?.errors[assignmentFileKey(course, assignment, f.name)]}
                            onExtract={() => void extract(f.name)}
                          />
                          <Tooltip content={reveal ? undefined : t`Needs the desktop app`}>
                            <button
                              className="btn btn--ghost assignment-file-reveal"
                              disabled={!reveal}
                              onClick={() => revealAssignmentFile(course, assignment, f.name)}
                            >
                              <Icon icon="folder" />
                              <Trans>Show in folder</Trans>
                            </button>
                          </Tooltip>
                        </div>
                      </li>
                    )
                  })}
                </ul>
                <CourseMaterialBox
                  course={courseNode}
                  assignment={assignment}
                  chosen={chosen}
                  locked={locked}
                />
              </section>
            </div>
            <div className="ai-split-card">
              <StudyWithAiCard
                ready={aiReady}
                copy={aiCopy}
                collect={collectAiText}
                waiting={fileTexts.pending ? t`Reading the assignment files…` : undefined}
              />
            </div>
          </div>
          <section className="assignment-section">
            <div className="assignment-section-head assignment-section-head--inline">
              <h2 className="assignment-section-title">
                <Trans>Assignment Solution</Trans>
              </h2>
              <span className="assignment-sent-count">
                {t`${plural(inputs.files, { one: '# file', other: '# files' })} · ${plural(inputs.summaries, { one: '# summary', other: '# summaries' })}`}
              </span>
            </div>
            <div className="assignment-cards">
              {(['intuition', 'solution'] as const).map((doc) => (
                <AssignmentDocCard
                  key={doc}
                  course={course}
                  assignment={assignment}
                  doc={doc}
                  info={docs[doc]}
                  run={run}
                  error={error}
                  inputs={inputs}
                />
              ))}
            </div>
          </section>
        </div>
      </div>
    </main>
  )
}
