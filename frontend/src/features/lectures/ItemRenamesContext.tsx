import { createContext, useContext, useState, type ReactNode } from 'react'
import type { RunKind } from '@/types'

type Listener = (course: string, kind: RunKind, from: string, to: string) => void

// Carries "this item was renamed" from the rename code (tree row or page title) to the open course's group.
interface ItemRenames {
  announce: Listener
  subscribe: (listener: Listener) => () => void
}

const NONE: ItemRenames = { announce: () => {}, subscribe: () => () => {} }

const ItemRenamesContext = createContext<ItemRenames>(NONE)

export function ItemRenamesProvider({ children }: { children: ReactNode }) {
  const [bus] = useState<ItemRenames>(() => {
    const listeners = new Set<Listener>()
    return {
      announce: (...args) => listeners.forEach((l) => l(...args)),
      subscribe: (l) => {
        listeners.add(l)
        return () => void listeners.delete(l)
      },
    }
  })
  return <ItemRenamesContext.Provider value={bus}>{children}</ItemRenamesContext.Provider>
}

export const useItemRenames = () => useContext(ItemRenamesContext)
