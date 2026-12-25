import { Trans } from '@lingui/react/macro'
import type { Connection } from '@/services/connection'
import type { LibraryLecture } from '@/services/library'
import { useOffline, withSavedCopies, type Offline } from '@/services/offline'
import CourseList from './CourseList'
import { usePhoneCopies } from './usePhoneCopies'
import { TreeWait, useTree } from './useTree'

interface Props {
  connection: Connection
  // Lives in App; its saves and removals change what the phone holds.
  offline: Offline
  onOpen(lecture: LibraryLecture): void
}

export default function LecturesScreen({ connection, offline, onOpen }: Props) {
  const { tree, reload } = useTree(connection)
  const { changes } = useOffline(offline)
  // Never waited for: the tree shows as it is until the phone's copies are read.
  const copies = usePhoneCopies(tree, changes)

  if (tree === null || tree === 'failed') {
    return <TreeWait failed={tree === 'failed'} onRetry={() => void reload()} />
  }
  return (
    <section className="screen">
      {tree.length === 0 ? (
        <p className="screen__lead">
          <Trans>No courses on the computer yet</Trans>
        </p>
      ) : (
        <CourseList
          courses={copies ? withSavedCopies(tree, copies) : tree}
          connection={connection}
          onOpen={onOpen}
        />
      )}
    </section>
  )
}
