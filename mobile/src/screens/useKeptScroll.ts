import { useLayoutEffect, useRef } from 'react'

// Every screen scrolls the same window, so a covered one gets its position back once it shows again.
export function useKeptScroll(covered: boolean) {
  const top = useRef(0)
  useLayoutEffect(() => {
    if (covered) return
    window.scrollTo(0, top.current)
    const note = () => {
      top.current = window.scrollY
    }
    window.addEventListener('scroll', note)
    return () => window.removeEventListener('scroll', note)
  }, [covered])
}
