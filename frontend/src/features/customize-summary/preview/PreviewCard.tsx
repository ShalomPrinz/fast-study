import { useLayoutEffect, useRef } from 'react'
import { Trans, useLingui } from '@lingui/react/macro'
import type { SummaryPrompt } from '@/types'
import CardHead from '@/features/customize-summary/CardHead'
import type { SectionRow } from '@/features/customize-summary/promptEdits'
import { builtinText } from '@/features/customize-summary/sections/builtinSections'
import { changedBlocks, previewBlocks, type PreviewBlock } from './previewBlocks'
import '@/styles/settings-form.css'
import './PreviewCard.css'

// The room left beside a block brought into view.
const EDGE_PX = 18

// A demo lecture's summary made of the sections as they are now, unsaved text included. It never calls Gemini.
export default function PreviewCard({
  rows,
  open,
  length,
}: {
  rows: SectionRow[]
  // The key of the row whose text is open, marked here too.
  open: string | null
  length: SummaryPrompt['length']
}) {
  const blocks = previewBlocks(rows, length, builtinText)
  const sheet = useRef<HTMLDivElement>(null)
  const shown = useRef({ blocks, open })

  // Brings the section just opened or changed into the sheet's view. By hand: scrollIntoView would scroll the page too.
  useLayoutEffect(() => {
    const opened = open !== null && open !== shown.current.open
    const keys = opened ? [open] : changedBlocks(shown.current.blocks, blocks)
    shown.current = { blocks, open }
    const box = sheet.current
    const places = keys.flatMap((key) => {
      const block = box?.querySelector(`[data-preview="${key}"]`)
      return block ? [block.getBoundingClientRect()] : []
    })
    if (!box || !places.length) return
    const view = box.getBoundingClientRect()
    const top = Math.min(...places.map((p) => p.top))
    const bottom = Math.max(...places.map((p) => p.bottom))
    if (bottom - top > view.height) {
      // Too tall to show whole: with a part in view, where the user scrolled it to stays.
      if (bottom < view.top || top > view.bottom) box.scrollTop += top - view.top - EDGE_PX
    } else if (top < view.top) box.scrollTop += top - view.top - EDGE_PX
    else if (bottom > view.bottom) box.scrollTop += bottom - view.bottom + EDGE_PX
  })

  return (
    <section
      className="settings-section customize-card preview-card"
      id="customize-preview"
      aria-labelledby="customize-preview-title"
    >
      <div>
        <CardHead id="customize-preview-title" title={<Trans>Preview</Trans>} />
        <p className="settings-hint">
          <Trans>An example lecture showing the structure, not a real summary.</Trans>
        </p>
      </div>
      <div className="preview-sheet" ref={sheet}>
        <h3 className="preview-lecture">
          <Trans>Example lecture</Trans>
        </h3>
        {blocks.map((block) => (
          <Block key={block.key} block={block} open={block.key === open} />
        ))}
      </div>
    </section>
  )
}

function Block({
  block: { key, topics, title, text, lines },
  open,
}: {
  block: PreviewBlock
  open: boolean
}) {
  const { t } = useLingui()
  const box = `preview-block${open ? ' preview-block--open' : ''}`
  const about = text && (
    <p className="preview-text">
      <bdi>{text}</bdi>
    </p>
  )
  if (!topics) {
    return (
      <div className={box} data-preview={key}>
        <h4 className="preview-title" dir="auto">
          {title || t`New section`}
        </h4>
        {about}
        <Skeleton lines={lines} />
      </div>
    )
  }
  return (
    <div className={box} data-preview={key}>
      {about}
      {[t`First topic in the lecture`, t`Second topic in the lecture`].map((topic) => (
        <div className="preview-block" key={topic}>
          <h4 className="preview-title">{topic}</h4>
          <Skeleton lines={lines} />
        </div>
      ))}
    </div>
  )
}

// Stands for text that Gemini will write.
function Skeleton({ lines }: { lines: number }) {
  return (
    <div className="preview-lines" aria-hidden="true">
      {Array.from({ length: lines }, (_, i) => (
        <span key={i} />
      ))}
    </div>
  )
}
