import { textPath, type LibraryCourse, type LibraryLecture } from './library'

// Finding words in the summaries and lecture names, on the text as it is displayed: the rules of the
// desktop's search page (frontend/docs/SEARCH.md), with the first match of a lecture only.

const CELL_SEPARATOR = ' · '
// A longer sentence is cut around its match.
const SNIPPET_LENGTH = 160
// What ends a sentence within a line; a line's end does too.
const SENTENCE_END = /[.?!;:…]/

// Heading, quote, bullet and ordered item, each with the space after it.
const LINE_MARKERS = /^\s*(?:(?:#{1,6}|>|[*+-]|\d+[.)])(?=\s)\s*)*/
// An escape, a code span and math stay as written; the last three are markup to rewrite.
const TOKENS = /(\\.|`[^`]*`|\$\$.*?\$\$|\$[^$]*\$|\*\*|__|\|)/
const WORD_END = /[\p{L}\p{N}_]$/u
const WORD_START = /^[\p{L}\p{N}_]/u

function displayLine(line: string): string {
  const isRow = /^\s*\|/.test(line)
  if (isRow && /^[\s|:-]+$/.test(line) && line.includes('-')) return ''
  const body = isRow ? line.trim().replace(/^\||(?<!\\)\|$/g, '') : line.replace(LINE_MARKERS, '')
  // Tokens are at the odd places, the text between them at the even ones.
  const pieces = body.split(TOKENS)
  const open = new Map<string, number>()
  for (let i = 1; i < pieces.length; i += 2) {
    const token = pieces[i]
    if (token === '|' && isRow) pieces[i] = CELL_SEPARATOR
    if (token !== '**' && token !== '__') continue
    const opener = open.get(token)
    // `__` inside a word (snake__case) is not emphasis; `**` is anywhere.
    if (opener === undefined) {
      if (token === '**' || !WORD_END.test(pieces[i - 1])) open.set(token, i)
    } else if (token === '**' || !WORD_START.test(pieces[i + 1])) {
      pieces[opener] = pieces[i] = ''
      open.delete(token)
    }
  }
  return pieces.join('').replace(/\s+/g, ' ').trim()
}

// A summary's text as a snippet shows it: no markup, a table row's cells apart by `·`, a line per line.
export function displayText(markdown: string): string {
  return markdown.split(/\r?\n/).map(displayLine).join('\n')
}

// A text cut at its matches: the pieces at odd places are the matches, the others what is between them.
export type Marked = string[]

export interface FoundLecture {
  lecture: LibraryLecture
  name: Marked
  // Around the first match in the summary; null when only the name matches.
  snippet: Marked | null
}

export interface FoundCourse {
  name: string
  lectures: FoundLecture[]
}

// The query as one captured group, so that `split` keeps the matches; null with nothing to look for.
function matcherOf(query: string): RegExp | null {
  const words = query.trim().split(/\s+/)
  if (words[0] === '') return null
  const escaped = words.map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  return new RegExp(`(${escaped.join('\\s+')})`, 'i')
}

// The match's sentence, or its whole row in a table.
function sentenceAt(text: string, start: number, end: number): [from: number, to: number] {
  const lineStart = text.lastIndexOf('\n', start) + 1
  const nextLine = text.indexOf('\n', end)
  const lineEnd = nextLine === -1 ? text.length : nextLine
  if (text.slice(lineStart, lineEnd).includes(CELL_SEPARATOR)) return [lineStart, lineEnd]
  let from = start
  while (from > lineStart && !SENTENCE_END.test(text[from - 1])) from--
  while (from < start && text[from] === ' ') from++
  let to = end
  while (to < lineEnd && !SENTENCE_END.test(text[to])) to++
  return [from, Math.min(to + 1, lineEnd)]
}

function snippetOf(text: string, matcher: RegExp): Marked | null {
  const match = matcher.exec(text)
  if (!match) return null
  const start = match.index
  const end = start + match[0].length
  const [first, last] = sentenceAt(text, start, end)
  let from = first
  let to = last
  if (last - first > SNIPPET_LENGTH) {
    const before = Math.max(0, Math.floor((SNIPPET_LENGTH - (end - start)) / 2))
    to = Math.min(last, Math.max(end, Math.max(first, start - before) + SNIPPET_LENGTH))
    from = Math.max(first, Math.min(start - before, to - SNIPPET_LENGTH))
    // Whole words only, unless the match is inside one longer than the snippet.
    if (from > first) {
      const space = text.indexOf(' ', from - 1)
      if (space !== -1 && space < start) from = space + 1
    }
    if (to < last) {
      const space = text.lastIndexOf(' ', to)
      if (space >= end) to = space
    }
  }
  const pieces = text.slice(from, to).split(matcher)
  if (from > first) pieces[0] = `…${pieces[0]}`
  if (to < last) pieces[pieces.length - 1] += '…'
  return pieces
}

// The lectures whose name or summary holds the query, by course in the tree's order; `textOf` gives the
// displayed text held under a lecture's `textPath`.
export function searchLibrary(
  courses: LibraryCourse[],
  textOf: (path: string) => string | undefined,
  query: string,
): FoundCourse[] {
  const matcher = matcherOf(query)
  if (!matcher) return []
  const find = (lecture: LibraryLecture): FoundLecture[] => {
    const name = lecture.name.split(matcher)
    const snippet = snippetOf(textOf(textPath(lecture)) ?? '', matcher)
    return snippet || name.length > 1 ? [{ lecture, name, snippet }] : []
  }
  return courses
    .map(({ name, lectures, recitations }) => ({
      name,
      lectures: [...lectures, ...recitations].flatMap(find),
    }))
    .filter(({ lectures }) => lectures.length > 0)
}
