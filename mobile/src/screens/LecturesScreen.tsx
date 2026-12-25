import { Trans } from '@lingui/react/macro'
import type { Connection } from '@/services/connection'
import type { LibraryLecture } from '@/services/library'
import { withSavedCopies } from '@/services/offline'
import CourseList from './CourseList'
import { usePhoneCopies } from './usePhoneCopies'
import { TreeWait, useTree } from './useTree'

interface Props {
  connection: Connection
  onOpen(lecture: LibraryLecture): void
}

export default function LecturesScreen({ connection, onOpen }: Props) {
  const { tree, reload } = useTree(connection)
  // Never waited for: the tree shows as it is until the phone's copies are read.
  const copies = usePhoneCopies()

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
