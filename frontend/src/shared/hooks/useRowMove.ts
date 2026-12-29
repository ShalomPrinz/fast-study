import { useLayoutEffect, useRef } from 'react'
import { arrowsShown, movedOrder, type Step } from '@/shared/utils/rowOrder'

const SLIDE_MS = 200

interface Moved {
  // The moved row and the one it passes, with the tops they had before.
  rows: { el: HTMLElement; top: number }[]
  step: Step
}

/** Moves a row one place: it and its neighbour slide into each other's place, whatever their heights, and the
 *  focus stays on the moved row's `MoveButtons`. The first children of `list` are the rows of `order`. */
export function useRowMove<T extends HTMLElement>(
  order: string[],
  onChange: (order: string[]) => void,
) {
  const list = useRef<T>(null)
  const moved = useRef<Moved | null>(null)
  const animating = useRef(false)

  useLayoutEffect(() => {
    if (!moved.current) return
    const { rows, step } = moved.current
    moved.current = null
    const row = rows[0].el
    const shown = arrowsShown([...row.parentElement!.children].indexOf(row), order.length)
    const up = step < 0 ? shown.up : !shown.down
    const arrow = row.querySelector<HTMLElement>(`[data-move="${up ? 'up' : 'down'}"]`)

    if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      const offsets = rows.map(({ el, top }) => top - el.getBoundingClientRect().top)
      rows.forEach(({ el }, n) => {
        el.style.zIndex = n === 0 ? '2' : '1'
        el.style.transition = 'none'
        el.style.transform = `translateY(${offsets[n]}px)`
      })
      void row.offsetHeight
      for (const { el } of rows) {
        el.style.transition = `transform ${SLIDE_MS}ms ease`
        el.style.transform = ''
      }
      animating.current = true
      window.setTimeout(() => {
        for (const { el } of rows) {
          el.style.transition = ''
          el.style.zIndex = ''
        }
        animating.current = false
        // The focus was given at the old place; the new one may be past the window's edge.
        if (document.activeElement === arrow) arrow?.scrollIntoView({ block: 'nearest' })
      }, SLIDE_MS)
    }
    arrow?.focus()
  }, [order])

  function move(from: number, step: Step) {
    const past = from + step
    if (animating.current || !list.current || past < 0 || past >= order.length) return
    const rows = [from, past].map((i) => list.current!.children[i] as HTMLElement)
    moved.current = { rows: rows.map((el) => ({ el, top: el.getBoundingClientRect().top })), step }
    onChange(movedOrder(order, from, step))
  }

  return { list, move }
}
