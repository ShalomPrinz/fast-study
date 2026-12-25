import { useEffect, useState } from 'react'
import { onCopiesChanged, phoneCopies, type PhoneCopies } from '@/services/offline'

// What the phone holds, read again whenever its copies change; null until first read.
export function usePhoneCopies(): PhoneCopies | null {
  const [copies, setCopies] = useState<PhoneCopies | null>(null)

  useEffect(() => {
    // Only the newest read lands.
    let latest = 0
    const read = () => {
      const id = ++latest
      void phoneCopies().then((next) => {
        if (id === latest) setCopies(next)
      })
    }
    read()
    const stop = onCopiesChanged(read)
    return () => {
      latest = -1
      stop()
    }
  }, [])

  return copies
}
