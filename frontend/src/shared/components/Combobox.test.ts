// @vitest-environment jsdom
import { createElement, useState } from 'react'
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, fireEvent, cleanup, screen } from '@testing-library/react'
import Combobox from './Combobox'

const COURSES = ['Algebra', 'Calculus', 'Physics']

// A controlled host, as ManualDownload is: the typed text feeds straight back as the value.
function open(initial = 'Calculus', options: readonly string[] = COURSES) {
  const onChange = vi.fn()
  function Host() {
    const [value, setValue] = useState(initial)
    return createElement(Combobox, {
      id: 'c',
      value,
      options,
      onChange: (v: string) => {
        onChange(v)
        setValue(v)
      },
    })
  }
  render(createElement(Host))
  const input = screen.getByRole('combobox') as HTMLInputElement
  fireEvent.focus(input)
  return { input, onChange }
}

const shown = () => screen.queryAllByRole('option').map((o) => o.textContent)

afterEach(cleanup)

describe('Combobox', () => {
  it('lists every course for an unedited prefilled value, highlighting it', () => {
    open('Calculus')
    expect(shown()).toEqual(COURSES)
    expect(screen.getByRole('option', { selected: true }).textContent).toBe('Calculus')
  })

  it('filters once the text is edited, and lists all again on the next focus', () => {
    const { input } = open('')
    fireEvent.change(input, { target: { value: 'ca' } })
    expect(shown()).toEqual(['Calculus'])
    fireEvent.blur(input)
    expect(shown()).toEqual([])
    fireEvent.focus(input)
    expect(shown()).toEqual(COURSES)
  })

  it('moves with the arrows, wrapping, and picks with Enter', () => {
    const { input, onChange } = open('Calculus')
    fireEvent.keyDown(input, { key: 'ArrowDown' })
    fireEvent.keyDown(input, { key: 'ArrowDown' })
    expect(screen.getByRole('option', { selected: true }).textContent).toBe('Algebra')
    fireEvent.keyDown(input, { key: 'ArrowUp' })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onChange).toHaveBeenLastCalledWith('Physics')
    expect(shown()).toEqual([])
  })

  it('closes on Escape and reopens on ArrowDown without picking', () => {
    const { input, onChange } = open('Calculus')
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(shown()).toEqual([])
    fireEvent.keyDown(input, { key: 'ArrowDown' })
    expect(shown()).toEqual(COURSES)
    expect(onChange).not.toHaveBeenCalled()
  })

  it('sets the course on an option click', () => {
    const { input, onChange } = open('')
    fireEvent.click(screen.getByRole('option', { name: 'Physics' }))
    expect(onChange).toHaveBeenLastCalledWith('Physics')
    expect(input.value).toBe('Physics')
    expect(shown()).toEqual([])
  })

  it('reports a pick through onPick, never typed text, and tells of a blur', () => {
    const onPick = vi.fn()
    const onBlur = vi.fn()
    render(
      createElement(Combobox, {
        id: 'p',
        value: '',
        options: COURSES,
        onChange: vi.fn(),
        onPick,
        onBlur,
      }),
    )
    const input = screen.getByRole('combobox')
    fireEvent.focus(input)
    fireEvent.change(input, { target: { value: 'ph' } })
    expect(onPick).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('option', { name: 'Physics' }))
    expect(onPick).toHaveBeenCalledWith('Physics')
    fireEvent.blur(input)
    expect(onBlur).toHaveBeenCalled()
  })

  it('takes focus on mount only with autoFocus, the caret after the text and the list open', () => {
    const props = { value: 'Calculus', options: COURSES, onChange: vi.fn() }
    render(createElement(Combobox, { ...props, id: 'plain' }))
    expect(document.activeElement).toBe(document.body)
    render(createElement(Combobox, { ...props, id: 'auto', autoFocus: true }))
    const input = document.activeElement as HTMLInputElement
    expect(input.id).toBe('auto')
    expect([input.selectionStart, input.selectionEnd]).toEqual([8, 8])
    expect(shown()).toEqual(COURSES)
  })

  it('ignores the arrows with no options, leaving the key default alone', () => {
    render(createElement(Combobox, { id: 'e', value: '', options: [], onChange: vi.fn() }))
    const input = screen.getByRole('combobox')
    fireEvent.focus(input)
    expect(fireEvent.keyDown(input, { key: 'ArrowDown' })).toBe(true)
    expect(fireEvent.keyDown(input, { key: 'ArrowUp' })).toBe(true)
    expect(input.getAttribute('aria-activedescendant')).toBeNull()
  })

  it('picks the one option equal to the typed text on Enter with none highlighted', () => {
    const { input, onChange } = open('')
    fireEvent.change(input, { target: { value: '  physics ' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onChange).toHaveBeenLastCalledWith('Physics')
    expect(shown()).toEqual([])
  })

  it('leaves Enter alone for a partial match', () => {
    const { input } = open('')
    fireEvent.change(input, { target: { value: 'phys' } })
    expect(fireEvent.keyDown(input, { key: 'Enter' })).toBe(true)
    expect(shown()).toEqual(['Physics'])
  })

  it('leaves Enter alone when two options equal the text', () => {
    const { input } = open('', ['A', 'a'])
    fireEvent.change(input, { target: { value: 'a' } })
    expect(fireEvent.keyDown(input, { key: 'Enter' })).toBe(true)
    expect(shown()).toEqual(['A', 'a'])
  })
})
