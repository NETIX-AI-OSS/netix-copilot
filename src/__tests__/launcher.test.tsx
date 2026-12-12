import { fireEvent, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

import type { CopilotAdapters } from '../adapters/types'
import { Launcher } from '../components/launcher'
import { renderWithCopilot } from './helpers'

function mount(onOpen = vi.fn(), adapters: Partial<CopilotAdapters> = {}) {
  renderWithCopilot(<Launcher onOpen={onOpen} />, { adapters })
  return screen.getByRole('button')
}

describe('Launcher', () => {
  it('renders collapsed with accessible name, theme variables and no looping halo', () => {
    const pill = mount(vi.fn(), { theme: { accent: 'rgb(1, 2, 3)', accentText: '#fff' } })
    expect(pill.className).toBe('nxcp-root nxcp-launcher')
    expect(pill.getAttribute('data-expanded')).toBe('false')
    expect(screen.getByRole('button', { name: 'Ask Copilot' })).toBe(pill)
    expect(pill.querySelector('.nxcp-launcher-chevron')).toBeNull()
    expect(pill.querySelector('.nxcp-launcher-halo')).toBeNull()
    expect(pill.style.getPropertyValue('--nxcp-accent')).toBe('rgb(1, 2, 3)')
    expect(pill.style.getPropertyValue('--nxcp-accent-text')).toBe('#fff')
  })

  it('reveals the chevron on hover and focus, and settles when clicked to open', () => {
    const onOpen = vi.fn()
    const pill = mount(onOpen)

    fireEvent.mouseEnter(pill)
    expect(pill.getAttribute('data-expanded')).toBe('true')
    expect(pill.querySelector('.nxcp-launcher-chevron')).toBeTruthy()
    fireEvent.mouseLeave(pill)
    expect(pill.getAttribute('data-expanded')).toBe('false')

    fireEvent.focus(pill)
    expect(pill.getAttribute('data-expanded')).toBe('true')
    fireEvent.blur(pill)
    expect(pill.getAttribute('data-expanded')).toBe('false')

    fireEvent.mouseEnter(pill)
    fireEvent.click(pill)
    expect(onOpen).toHaveBeenCalledTimes(1)
    expect(pill.getAttribute('data-expanded')).toBe('false')
  })

  it('routes its label through the host translate function', () => {
    mount(vi.fn(), { t: (key) => `T:${key}` })
    expect(screen.getByRole('button', { name: 'T:copilot.dock.open' })).toBeTruthy()
  })
})
