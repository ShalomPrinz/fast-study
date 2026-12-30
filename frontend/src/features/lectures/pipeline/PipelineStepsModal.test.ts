// @vitest-environment jsdom
import { createElement, Fragment } from 'react'
import { describe, it, expect, vi, afterEach } from 'vitest'
import { cleanup, render, fireEvent } from '@testing-library/react'
import { i18n } from '@lingui/core'
import { I18nProvider } from '@lingui/react'
import type { ReactNode } from 'react'
import ConfirmModal from '@/shared/components/ConfirmModal'
import PipelineStepsModal from './PipelineStepsModal'

afterEach(cleanup)

const mount = (node: ReactNode) => render(createElement(I18nProvider, { i18n }, node))

describe('PipelineStepsModal Escape', () => {
  it('closes on Escape with nothing above', () => {
    const onClose = vi.fn()
    mount(createElement(PipelineStepsModal, { onClose, children: null }))
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('leaves Escape to a dialog opened above it', () => {
    const onClose = vi.fn()
    const onCancel = vi.fn()
    mount(
      createElement(
        Fragment,
        null,
        createElement(PipelineStepsModal, { onClose, children: null }),
        createElement(ConfirmModal, { message: 'above', onConfirm: vi.fn(), onCancel }),
      ),
    )
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(onCancel).toHaveBeenCalledTimes(1)
    expect(onClose).not.toHaveBeenCalled()
  })
})
