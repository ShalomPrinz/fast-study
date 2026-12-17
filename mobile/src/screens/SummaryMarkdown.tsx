import { useEffect, useState } from 'react'
import Markdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import remarkMath from 'remark-math'
import rehypeKatex from 'rehype-katex'
import { Trans } from '@lingui/react/macro'
import 'katex/dist/katex.min.css'
import type { Gateway } from '@/services/gateway'
import { figureOf, lecturePath, type LibraryLecture } from '@/services/library'

interface Props {
  gateway: Gateway
  lecture: LibraryLecture
  content: string
}

// An image figure fetched through the gateway; one that fails to load is left out, as in the PDF.
function Figure({ gateway, path, alt }: { gateway: Gateway; path: string; alt: string }) {
  const [url, setUrl] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    let made: string | null = null
    gateway.blob(path).then(
      (blob) => {
        if (!live) return
        made = URL.createObjectURL(blob)
        setUrl(made)
      },
      () => {},
    )
    return () => {
      live = false
      if (made) URL.revokeObjectURL(made)
    }
  }, [gateway, path])
  return url ? <img className="summary__figure" src={url} alt={alt} /> : null
}

// Summaries are Hebrew or English per lecture, so each block takes its own direction; math and code
// stay left to right. No raw HTML: react-markdown renders Markdown to elements only.
export default function SummaryMarkdown({ gateway, lecture, content }: Props) {
  const components: Components = {
    p: ({ node: _, ...props }) => <p dir="auto" {...props} />,
    li: ({ node: _, ...props }) => <li dir="auto" {...props} />,
    ul: ({ node: _, ...props }) => <ul dir="auto" {...props} />,
    ol: ({ node: _, ...props }) => <ol dir="auto" {...props} />,
    h1: ({ node: _, ...props }) => <h1 dir="auto" {...props} />,
    h2: ({ node: _, ...props }) => <h2 dir="auto" {...props} />,
    h3: ({ node: _, ...props }) => <h3 dir="auto" {...props} />,
    h4: ({ node: _, ...props }) => <h4 dir="auto" {...props} />,
    blockquote: ({ node: _, ...props }) => <blockquote dir="auto" {...props} />,
    td: ({ node: _, ...props }) => <td dir="auto" {...props} />,
    th: ({ node: _, ...props }) => <th dir="auto" {...props} />,
    pre: ({ node: _, ...props }) => <pre dir="ltr" {...props} />,
    img: ({ src, alt }) => {
      const figure = typeof src === 'string' ? figureOf(src) : null
      if (!figure) return null
      if (figure.pdf) {
        return (
          <span className="summary__figure-note">
            <Trans>Figure in the PDF</Trans>
            {alt ? `: ${alt}` : ''}
          </span>
        )
      }
      return (
        <Figure
          gateway={gateway}
          path={lecturePath(lecture, `figures/${figure.name}`)}
          alt={alt ?? ''}
        />
      )
    },
  }
  return (
    <article className="summary">
      <Markdown
        remarkPlugins={[remarkGfm, remarkMath]}
        rehypePlugins={[rehypeKatex]}
        components={components}
      >
        {content}
      </Markdown>
    </article>
  )
}
