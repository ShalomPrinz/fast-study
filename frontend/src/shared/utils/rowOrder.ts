/** One place up (-1) or down (1). */
export type Step = -1 | 1

/** `order` with the row at `from` moved one step; unchanged at either end. */
export function movedOrder(order: string[], from: number, step: Step): string[] {
  const to = from + step
  if (to < 0 || to >= order.length) return order
  const next = [...order]
  ;[next[from], next[to]] = [next[to], next[from]]
  return next
}

/** Which arrows a row shows: none to move past either end, so the top row has no ▲ and the bottom no ▼. */
export function arrowsShown(index: number, count: number): { up: boolean; down: boolean } {
  return { up: index > 0, down: index < count - 1 }
}
