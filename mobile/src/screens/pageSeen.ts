// An observer hands over every crossing since its last call, oldest first: only the newest says where the page is.
export function isNearNow(entries: readonly { isIntersecting: boolean }[]): boolean {
  return entries[entries.length - 1].isIntersecting
}
