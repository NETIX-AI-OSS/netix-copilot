import { act, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { CopilotAdapters } from '../adapters/types'
import { notificationStore, useNotify } from '../components/notify'
import { ToastHost } from '../components/toast-pill'
import { copilotWrapper } from './helpers'

function mount(adapters: Partial<CopilotAdapters> = {}, hosts = 1) {
  const Wrapper = copilotWrapper({ adapters })
  return render(
    <Wrapper>
      {Array.from({ length: hosts }, (_, index) => (
        <ToastHost key={index} />
      ))}
    </Wrapper>,
  )
}

const pill = (): HTMLElement | null => document.querySelector('.nxcp-toast')

describe('ToastHost', () => {
  beforeEach(() => vi.useFakeTimers())

  afterEach(() => {
    act(() => notificationStore.dismiss())
    vi.useRealTimers()
  })

  // Hosts poll queryByRole('status') to wait for loaders, so an empty region must not be one.
  it('keeps an empty polite live region mounted without posing as a status widget', () => {
    mount()
    expect(screen.queryByRole('status')).toBeNull()
    const region = document.querySelector('.nxcp-toast-region')
    expect(region?.getAttribute('aria-live')).toBe('polite')
    expect(region?.getAttribute('aria-atomic')).toBe('true')
    act(() => notificationStore.show({ message: 'Answer copied' }))
    expect(screen.getByRole('status')).toBe(pill())
  })

  it('auto-dismisses a plain toast after 3s and restarts the timer on replacement', () => {
    mount()
    act(() => notificationStore.show({ message: 'first' }))
    expect(pill()?.getAttribute('data-tone')).toBe('info')
    act(() => vi.advanceTimersByTime(2500))
    act(() => notificationStore.show({ message: 'second', tone: 'error' }))
    expect(pill()?.getAttribute('data-tone')).toBe('error')
    act(() => vi.advanceTimersByTime(2999))
    expect(pill()?.textContent).toContain('second')
    act(() => vi.advanceTimersByTime(1))
    expect(pill()).toBeNull()
  })

  it('keeps an action toast for 5.2s, runs its action, and expires if untouched', () => {
    mount()
    const onSelect = vi.fn()
    act(() => notificationStore.show({ message: 'Deleted', action: { label: 'Undo', onSelect } }))
    act(() => vi.advanceTimersByTime(5199))
    expect(pill()).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    expect(onSelect).toHaveBeenCalledTimes(1)
    expect(pill()).toBeNull()

    act(() =>
      notificationStore.show({ message: 'Deleted', action: { label: 'Undo', onSelect: vi.fn() } }),
    )
    act(() => vi.advanceTimersByTime(5200))
    expect(pill()).toBeNull()
  })

  it('dismisses via its close button', () => {
    mount()
    act(() => notificationStore.show({ message: 'Answer copied' }))
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }))
    expect(pill()).toBeNull()
  })

  it('paints once across multiple hosts and hands over when the first unmounts', () => {
    const Wrapper = copilotWrapper()
    const { rerender } = render(
      <Wrapper>
        <ToastHost key='a' />
        <ToastHost key='b' />
      </Wrapper>,
    )
    act(() => notificationStore.show({ message: 'Answer copied' }))
    expect(screen.getAllByRole('status')).toHaveLength(1)

    rerender(
      <Wrapper>
        <ToastHost key='b' />
      </Wrapper>,
    )
    act(() => notificationStore.show({ message: 'still shown' }))
    expect(pill()?.textContent).toContain('still shown')
  })
})

describe('useNotify', () => {
  afterEach(() => {
    act(() => notificationStore.dismiss())
  })

  it('falls back to the pill when the host provides no notifier', () => {
    const { result } = renderHook(() => useNotify(), { wrapper: copilotWrapper() })
    act(() => result.current({ message: 'via the pill' }))
    expect(notificationStore.getSnapshot().current?.message).toBe('via the pill')
  })

  it('defers to the host notifier when one is supplied', () => {
    const notify = vi.fn()
    const { result } = renderHook(() => useNotify(), {
      wrapper: copilotWrapper({ adapters: { notify } }),
    })
    act(() => result.current({ message: 'via the host' }))
    expect(notify).toHaveBeenCalledWith({ message: 'via the host' })
    expect(notificationStore.getSnapshot().current).toBeUndefined()
  })
})
