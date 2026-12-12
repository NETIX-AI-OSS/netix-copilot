import { act, cleanup, fireEvent, screen } from '@testing-library/react'
import { useMemo, useSyncExternalStore } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { CopilotAdapters } from '../adapters/types'
import type { CopilotUrlState } from '../adapters/url'
import type { CopilotDockProps } from '../components/dock'
import { CopilotDock } from '../components/dock'
import { renderWithCopilot, TestTransport } from './helpers'

function mountDock(
  props: Partial<CopilotDockProps> = {},
  options: {
    transport?: TestTransport
    adapters?: Partial<CopilotAdapters>
    strict?: boolean
  } = {},
) {
  const transport = options.transport ?? new TestTransport()
  transport.threads = [{ id: 'th1', title: 'Earlier question', updatedAt: 1 }]
  return renderWithCopilot(<CopilotDock showThreads={false} {...props} />, {
    transport,
    ...(options.adapters ? { adapters: options.adapters } : {}),
    ...(options.strict ? { strict: options.strict } : {}),
  })
}

describe('CopilotDock core behaviour', () => {
  beforeEach(() => {
    window.localStorage.clear()
  })

  it('holds no connection, emits one open event, injects styles once and starts one run under StrictMode', async () => {
    const onLifecycleEvent = vi.fn()
    const fetchSpy = vi.spyOn(globalThis, 'fetch' as never)
    const { container, transport, getEngine } = mountDock(
      { defaultOpen: true },
      { adapters: { onLifecycleEvent }, strict: true },
    )

    expect(screen.getByRole('complementary', { name: 'Copilot assistant' })).toBeTruthy()
    expect(container.querySelector('.nxcp-dock')).toBeNull()
    expect(document.body.querySelector('.nxcp-dock')).toBeTruthy()
    expect(document.querySelectorAll('#netix-copilot-styles')).toHaveLength(1)
    expect(transport.inputs).toHaveLength(0)
    expect(fetchSpy).not.toHaveBeenCalled()
    expect(onLifecycleEvent).toHaveBeenCalledTimes(1)
    expect(onLifecycleEvent).toHaveBeenCalledWith({ type: 'dock_opened', mode: 'dock' })
    fetchSpy.mockRestore()

    await act(async () => {
      await getEngine().send('why is AHU-1 offline?')
    })
    expect(transport.inputs).toHaveLength(1)
    expect(transport.consumeCalls).toHaveLength(1)
  })

  it('gates on permission, translates visible chrome and applies host theme tokens', () => {
    const denied = mountDock({ defaultOpen: true }, { adapters: { hasPermission: () => false } })
    expect(screen.queryByRole('complementary')).toBeNull()
    denied.unmount()

    mountDock(
      { defaultOpen: true },
      {
        adapters: {
          t: (key) => `T:${key}`,
          theme: { accent: 'rgb(1, 2, 3)', colorScheme: 'dark' },
        },
      },
    )
    expect(screen.getAllByText('T:copilot.dock.title')).toHaveLength(2)
    expect(screen.getByText('T:copilot.dock.empty')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'T:copilot.dock.new' })).toBeTruthy()
    const dock = document.querySelector('.nxcp-dock') as HTMLElement
    expect(dock.style.getPropertyValue('--nxcp-accent')).toBe('rgb(1, 2, 3)')
  })

  it('streams a full turn with steps, markdown answer, usage meter and transport indicator', async () => {
    const { transport, getEngine } = mountDock({ defaultOpen: true })
    await act(async () => {
      await getEngine().send('why is AHU-1 offline?')
    })
    transport.emit({ event: { type: 'run_started', turnId: 't1' } })
    transport.emit({
      event: {
        type: 'step_result',
        step: { id: 'c1', title: 'asset_get', status: 'ok', tool: 'asset_get' },
      },
    })
    transport.emit({ event: { type: 'message_delta', text: 'It lost **power**.' } })
    transport.emit({
      event: { type: 'usage', usage: { tokensIn: 900, tokensOut: 40, creditsRemaining: 88 } },
    })
    act(() => {
      transport.consumeCalls[0]?.onTransportChange?.('agentic')
    })
    transport.emit({ event: { type: 'done' } })

    expect(screen.getByText('why is AHU-1 offline?')).toBeTruthy()
    expect(screen.getByText('Asset get')).toBeTruthy()
    expect(screen.getByText('power')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: /^Usage/ }))
    const panel = screen.getByRole('dialog', { name: 'Usage' })
    expect(panel.textContent).toContain('Input tokens900')
    expect(panel.textContent).toContain('Output tokens40')
    expect(panel.textContent).toContain('Credits left88')
    expect(panel.textContent).not.toContain('Context window')
    expect(document.querySelector('.nxcp-usage-fill')).toBeNull()
    expect(screen.getByRole('img', { name: 'polling' }).getAttribute('data-transport')).toBe(
      'agentic',
    )
  })

  it.each([
    ['en-US', '150K of 200K tokens'],
    ['en-GB', '150k of 200k tokens'],
  ])('formats context window usage meter for %s', async (locale, contextLabel) => {
    const { transport, getEngine } = mountDock({ defaultOpen: true }, { adapters: { locale } })
    await act(async () => {
      await getEngine().send('hello')
    })
    transport.emit({
      event: { type: 'usage', usage: { tokensIn: 150_000, contextWindow: 200_000 } },
    })
    const meter = screen.getByRole('button', { name: 'Usage: Context window 75%' })
    expect(meter.dataset.level).toBe('mid')
    expect(document.querySelector('.nxcp-usage-fill')).toBeTruthy()
    fireEvent.click(meter)
    expect(screen.getByRole('dialog', { name: 'Usage' }).textContent).toContain(contextLabel)
  })

  it('restores and clamps stored dock width', () => {
    window.localStorage.setItem('netix-copilot.width', '9999')
    mountDock({ defaultOpen: true })
    expect((document.querySelector('.nxcp-dock') as HTMLElement).style.width).toBe('720px')

    cleanup()
    window.localStorage.setItem('netix-copilot.width', '512')
    mountDock({ defaultOpen: true })
    expect((document.querySelector('.nxcp-dock') as HTMLElement).style.width).toBe('512px')
  })
})

describe('CopilotDock open state, modes and threads popover', () => {
  beforeEach(() => {
    window.localStorage.clear()
  })

  it('applies open precedence: controlled prop > localStorage > defaultOpen', () => {
    mountDock({ defaultOpen: true })
    expect(screen.getByRole('complementary')).toBeTruthy()
    cleanup()

    window.localStorage.setItem('netix-copilot.open', 'false')
    mountDock({ defaultOpen: true })
    expect(screen.queryByRole('complementary')).toBeNull()
    cleanup()

    mountDock({ open: true, defaultOpen: false })
    expect(screen.getByRole('complementary')).toBeTruthy()
    cleanup()

    window.localStorage.setItem('netix-copilot.open', 'true')
    mountDock({ open: false, defaultOpen: true, showLauncher: false })
    expect(screen.queryByRole('complementary')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Ask Copilot' })).toBeNull()
  })

  it('handles controlled vs uncontrolled open callbacks and full/dock/min mode transitions', () => {
    const onOpenChange = vi.fn()
    const onModeChange = vi.fn()
    const controlled = mountDock({ open: false, onOpenChange, onModeChange })
    fireEvent.click(screen.getByRole('button', { name: 'Ask Copilot' }))
    expect(onModeChange).toHaveBeenCalledWith('dock')
    expect(onOpenChange).toHaveBeenCalledWith(true)
    expect(screen.queryByRole('complementary')).toBeNull()
    expect(window.localStorage.getItem('netix-copilot.open')).toBeNull()

    controlled.rerenderInProvider(
      <CopilotDock showThreads={false} open onOpenChange={onOpenChange} />,
    )
    expect(screen.getByRole('complementary')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Close copilot' }))
    expect(onOpenChange).toHaveBeenLastCalledWith(false)
    expect(screen.getByRole('complementary')).toBeTruthy()
    controlled.unmount()

    const modes = mountDock({ mode: 'full' })
    expect(screen.queryByRole('complementary')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Ask Copilot' })).toBeNull()
    modes.rerenderInProvider(<CopilotDock showThreads={false} mode='dock' />)
    expect(screen.getByRole('complementary')).toBeTruthy()
    modes.rerenderInProvider(<CopilotDock showThreads={false} mode='min' />)
    expect(screen.getByRole('button', { name: 'Ask Copilot' })).toBeTruthy()
  })

  it('expands in place, exits on button/Escape/backdrop, and keeps controlled open orthogonal', async () => {
    const onModeChange = vi.fn()
    const onOpenChange = vi.fn()
    const { unmount } = mountDock({ defaultOpen: true, onModeChange, onOpenChange })

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Expand' }))
    })
    const sheet = screen.getByRole('dialog', { name: 'Copilot assistant' })
    expect(sheet.getAttribute('aria-modal')).toBe('true')
    expect(screen.getByRole('complementary', { name: 'Conversations' })).toBeTruthy()
    expect(onModeChange).toHaveBeenLastCalledWith('expanded')
    expect(window.localStorage.getItem('netix-copilot.open')).toBe('true')

    fireEvent.keyDown(sheet, { key: 'Escape' })
    expect(onModeChange).toHaveBeenLastCalledWith('dock')

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Expand' }))
    })
    fireEvent.click(document.querySelector('.nxcp-backdrop') as HTMLElement)
    expect(screen.getByRole('complementary', { name: 'Copilot assistant' })).toBeTruthy()

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Expand' }))
    })
    fireEvent.click(screen.getByRole('button', { name: 'Back to dock' }))
    expect(screen.queryByRole('dialog')).toBeNull()

    expect(screen.queryByRole('button', { name: 'Minimise' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Close copilot' }))
    expect(onModeChange).toHaveBeenLastCalledWith('min')
    expect(onOpenChange).toHaveBeenLastCalledWith(false)
    unmount()

    const controlledChange = vi.fn()
    mountDock({ open: true, onOpenChange: controlledChange })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Expand' }))
    })
    expect(screen.getByRole('dialog', { name: 'Copilot assistant' })).toBeTruthy()
    expect(controlledChange).not.toHaveBeenCalled()
  })

  it('toggles the header threads popover and closes it on Escape, outside click or re-click', async () => {
    mountDock({ defaultOpen: true, showThreads: true })
    const trigger = screen.getByRole('button', { name: 'Conversations' })
    expect(trigger.getAttribute('aria-expanded')).toBe('false')

    await act(async () => {
      fireEvent.click(trigger)
    })
    expect(screen.getByRole('dialog', { name: 'Conversations' })).toBeTruthy()
    expect(await screen.findByText('Earlier question')).toBeTruthy()

    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()

    await act(async () => {
      fireEvent.click(trigger)
    })
    fireEvent.mouseDown(screen.getByRole('dialog'))
    expect(screen.getByRole('dialog')).toBeTruthy()
    fireEvent.mouseDown(document.body)
    expect(screen.queryByRole('dialog')).toBeNull()

    await act(async () => {
      fireEvent.click(trigger)
    })
    fireEvent.click(trigger)
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})

describe('CopilotDock URL state', () => {
  const location = {
    search: '',
    listeners: new Set<() => void>(),
    subscribe(listener: () => void) {
      location.listeners.add(listener)
      return () => location.listeners.delete(listener)
    },
    replace(next: string) {
      location.search = next
      for (const listener of location.listeners) listener()
    },
  }

  function UrlDock() {
    const search = useSyncExternalStore(location.subscribe, () => location.search)
    const urlState = useMemo<CopilotUrlState>(() => {
      const params = new URLSearchParams(search)
      return {
        get: (param) => params.get(param),
        set: (changes) => {
          const next = new URLSearchParams(search)
          for (const [key, value] of Object.entries(changes)) {
            if (value === null) next.delete(key)
            else next.set(key, value)
          }
          location.replace(next.toString())
        },
      }
    }, [search])
    return <CopilotDock urlState={urlState} showThreads={false} />
  }

  function renderUrlDock(initial: string) {
    location.search = initial
    return renderWithCopilot(<UrlDock />)
  }

  beforeEach(() => {
    window.localStorage.clear()
  })

  it('syncs ?ai_open=1 and &thread=, ignores stored open, stays open when flag drops and expands cleanly', async () => {
    window.localStorage.setItem('netix-copilot.open', 'true')
    renderUrlDock('tab=ppm')
    expect(screen.queryByRole('complementary')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Ask Copilot' }))
    expect(location.search).toBe('tab=ppm&ai_open=1')

    // Navigating away from the flag keeps an already-opened dock open.
    act(() => location.replace('page=2'))
    expect(screen.getByRole('complementary', { name: 'Copilot assistant' })).toBeTruthy()

    act(() => location.replace('tab=ppm&ai_open=1&thread=55'))
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Expand' }))
    })
    expect(screen.getByRole('dialog', { name: 'Copilot assistant' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Back to dock' }))
    fireEvent.click(screen.getByRole('button', { name: 'Close copilot' }))
    expect(location.search).toBe('tab=ppm')
    expect(screen.queryByRole('complementary')).toBeNull()
  })

  it('opens on a non-blank thread link and restores that thread once', async () => {
    const { getEngine } = renderUrlDock('thread=')
    expect(screen.queryByRole('complementary')).toBeNull()
    act(() => location.replace(''))

    const select = vi.spyOn(getEngine(), 'selectThread')
    await act(async () => {
      location.replace('thread=55')
    })
    expect(screen.getByRole('complementary', { name: 'Copilot assistant' })).toBeTruthy()
    expect(select).toHaveBeenCalledTimes(1)
    expect(select).toHaveBeenCalledWith('55')

    act(() => location.replace('thread=55&x=1'))
    expect(select).toHaveBeenCalledTimes(1)
  })
})
