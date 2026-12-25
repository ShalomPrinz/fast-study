import { Trans, useLingui } from '@lingui/react/macro'
import type { Connection } from '@/services/connection'
import type { DoneMarks } from '@/services/done'
import { useOffline, type Offline } from '@/services/offline'
import CleanButton from './CleanButton'
import DownloadActions from './DownloadActions'
import PickList from './PickList'
import { downloadCourses, picked, rowsOf } from './pickRows'
import { usePhoneCopies } from './usePhoneCopies'
import { TreeWait, useTree } from './useTree'

interface Props {
  connection: Connection
  // Not shown here, but its tree read keeps them fresh for when the computer is off.
  marks: DoneMarks
  // Lives in App, so ticks and a run outlast this screen.
  offline: Offline
  onClean(): void
}

// The Offline page: picks summaries to download into the phone's library.
export default function DownloadScreen({ connection, marks, offline, onClean }: Props) {
  const { t } = useLingui()
  const { tree, reload } = useTree(connection, marks)
  const { ticked, run, outcome, removing } = useOffline(offline)
  const copies = usePhoneCopies()

  if (tree === null || tree === 'failed' || !copies) {
    return <TreeWait failed={tree === 'failed'} onRetry={() => void reload()} />
  }

  const courses = downloadCourses(tree, copies)
  const chosen = picked(courses.flatMap(rowsOf), ticked)
  const locked = run
    ? t`Wait until downloading ends`
    : removing
      ? t`Wait until removing ends`
      : undefined

  return (
    <section className="screen pick">
      <div className="pick-head">
        <h2 className="screen__title">
          <Trans>Download to this phone</Trans>
        </h2>
        {copies.pdfKeys.size + copies.textKeys.size > 0 && (
          <CleanButton locked={run ? locked : undefined} onClick={onClean} />
        )}
      </div>
      {courses.length === 0 ? (
        <p className="screen__lead">
          <Trans>No summaries on the computer yet</Trans>
        </p>
      ) : (
        <PickList courses={courses} ticked={ticked} locked={locked} onTick={offline.tick} />
      )}
      <DownloadActions
        count={chosen.length}
        run={run}
        outcome={outcome}
        locked={locked}
        onDownload={() => void offline.download(chosen)}
        onStop={offline.stop}
      />
    </section>
  )
}
