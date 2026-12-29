import { Trans, useLingui } from '@lingui/react/macro'
import MoveButtons from '@/shared/components/MoveButtons'
import Tooltip from '@/shared/components/Tooltip'
import { useRowMove } from '@/shared/hooks/useRowMove'
import type { GeminiModel } from '@/services/settings'
import { removeModel } from './geminiOrder'
import '@/styles/button.css'
import '@/styles/row-btn.css'
import '@/styles/settings-form.css'
import './SummaryModelsField.css'

interface Props {
  // Every curated model; the ones not in `order` are offered under "Not used".
  models: GeminiModel[]
  // The models in use, top first: row 1 starts the summary, the rest take over when it is busy.
  order: string[]
  onChange: (order: string[]) => void
}

// A small badge matching the row's number, so a place name points at the row it waits on.
const Ref = ({ n }: { n: number }) => (
  <span className="summary-model-badge summary-model-badge--ref">{n}</span>
)

function Place({ index }: { index: number }) {
  if (index === 0) return <Trans>Starts with this</Trans>
  if (index === 1)
    return (
      <Trans>
        If <Ref n={1} /> is busy
      </Trans>
    )
  return (
    <Trans>
      If <Ref n={index} /> is busy too
    </Trans>
  )
}

// The ordered summary-models list: arrows reorder, ✕ takes one out (disabled on the last), "Not used" adds.
export default function SummaryModelsField({ models, order, onChange }: Props) {
  const { t } = useLingui()
  const { list, move } = useRowMove<HTMLOListElement>(order, onChange)

  const name = (id: string) => models.find((m) => m.id === id)?.name ?? id
  const unused = models.filter((m) => !order.includes(m.id))

  function remove(id: string) {
    const next = removeModel(order, id)
    if (next) onChange(next)
  }

  return (
    <div className="settings-field summary-models" id="summary-models">
      <div className="settings-label">
        <span id="summary-models-label">
          <Trans>Summary models</Trans>
        </span>
      </div>
      <span className="settings-hint">
        <Trans>
          It starts with the top model. If that one is busy, it moves on to the next. The arrows
          change the order.
        </Trans>
      </span>
      <ol className="summary-models-list" aria-labelledby="summary-models-label" ref={list}>
        {order.map((id, i) => (
          <li key={id} className="summary-model-row" data-model-id={id}>
            <span className="summary-model-badge">{i + 1}</span>
            <span className="summary-model-text">
              <span className="summary-model-name">{name(id)}</span>
              <span className="summary-model-place">
                <Place index={i} />
              </span>
            </span>
            <MoveButtons
              name="summary-model"
              index={i}
              count={order.length}
              onMove={(step) => move(i, step)}
            />
            <Tooltip content={order.length <= 1 ? t`Keep at least one model.` : null}>
              <button
                type="button"
                className="btn row-btn summary-model-remove"
                aria-label={t`Take out of the list`}
                disabled={order.length <= 1}
                onClick={() => remove(id)}
              >
                ✕
              </button>
            </Tooltip>
          </li>
        ))}
      </ol>
      {unused.length > 0 && (
        <>
          <span className="summary-models-caption">
            <Trans>Not used — tap to add</Trans>
          </span>
          {unused.map((m) => (
            <button
              key={m.id}
              type="button"
              className="summary-model-add"
              data-model-id={m.id}
              onClick={() => onChange([...order, m.id])}
            >
              <span className="summary-model-badge summary-model-badge--add">+</span>
              <span className="summary-model-name">{m.name}</span>
            </button>
          ))}
        </>
      )}
    </div>
  )
}
