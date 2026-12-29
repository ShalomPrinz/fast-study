import type { ReactNode } from 'react'
import Tooltip from '@/shared/components/Tooltip'
import './ChoiceTiles.css'

interface Tile<V extends string> {
  value: V
  name: ReactNode
  note?: ReactNode
  // Why it can't be chosen now; disables it.
  disabled?: string | false
}

// A few choices side by side, one of them chosen: native radios under tiles.
export default function ChoiceTiles<V extends string>({
  name,
  labelledBy,
  value,
  tiles,
  onChange,
}: {
  name: string
  labelledBy: string
  value: V
  tiles: readonly Tile<V>[]
  onChange: (value: V) => void
}) {
  return (
    <div className="choice-tiles" role="radiogroup" aria-labelledby={labelledBy}>
      {tiles.map((tile) => (
        <Tooltip key={tile.value} content={tile.disabled}>
          <label className="choice-tile">
            <input
              type="radio"
              name={name}
              value={tile.value}
              checked={tile.value === value}
              disabled={!!tile.disabled}
              onChange={() => onChange(tile.value)}
            />
            <span className="choice-tile-name">{tile.name}</span>
            {tile.note && <span className="choice-tile-note">{tile.note}</span>}
          </label>
        </Tooltip>
      ))}
    </div>
  )
}
