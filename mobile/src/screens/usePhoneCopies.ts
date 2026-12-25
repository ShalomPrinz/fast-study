import { useEffect, useState } from 'react'
import { phoneCopies, type PhoneCopies } from '@/services/offline'
import type { Tree } from './useTree'

// What the phone holds, read again when the tree or the saved copies change; null until first read.
export function usePhoneCopies(tree: Tree, changes: number): PhoneCopies | null {
  const [copies, setCopies] = useState<PhoneCopies | null>(null)

  useEffect(() => {
    let newest = true
    void phoneCopies().then((next) => {
      if (newest) setCopies(next)
    })
    return () => {
      newest = false
    }
  }, [tree, changes])

  return copies
}
