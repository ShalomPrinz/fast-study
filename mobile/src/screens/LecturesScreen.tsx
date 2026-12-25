import { Trans } from '@lingui/react/macro'
import type { Connection } from '@/services/connection'
import type { LibraryLecture } from '@/services/library'
import CourseList from './CourseList'
import { TreeWait, useTree } from './useTree'

interface Props {
  connection: Connection
  onOpen(lecture: LibraryLecture): void
}

export default function LecturesScreen({ connection, onOpen }: Props) {
  const { tree, reload } = useTree(connection)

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
        <CourseList courses={tree} connection={connection} onOpen={onOpen} />
      )}
    </section>
  )
}
