import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { CopilotDock } from '../components/dock'
import { AgenticTransport } from '../transport/agentic-transport'
import { AutoTransport } from '../transport/auto-transport'
import { SseTransport } from '../transport/sse-transport'
import { sleep } from '../transport/types'
import { errorResponse, renderWithCopilot, TestTransport } from './helpers'

// jsdom has no PointerEvent constructor; MouseEvent named pointermove preserves clientX.
const pointerMoveAt = (clientX: number): Event =>
  new MouseEvent('pointermove', { bubbles: true, clientX })

function stubPointerCapture(element: HTMLElement): HTMLElement {
  Object.assign(element, {
    setPointerCapture: vi.fn(),
    releasePointerCapture: vi.fn(),
    hasPointerCapture: () => true,
  })
  return element
}

function mountDock(transport = new TestTransport()) {
  return renderWithCopilot(<CopilotDock defaultOpen showThreads={false} />, { transport })
}

async function startRunWithApproval(transport: TestTransport, send: (p: string) => Promise<void>) {
  await act(async () => {
    await send('close work order 55')
  })
  transport.emit({ event: { type: 'run_started', turnId: 't1' } })
  transport.emit({
    event: {
      type: 'step_started',
      step: {
        id: 's1',
        title: 'Close work order 55',
        status: 'awaiting_approval',
        argsSummary: 'id=55',
      },
    },
  })
}

beforeEach(() => {
  window.localStorage.clear()
})

describe('Tier locking in CopilotDock', () => {
  it('selects a tier and locks the picker after the first created turn', async () => {
    mountDock()
    fireEvent.click(screen.getByRole('button', { name: 'Response quality: Base 1x' }))
    fireEvent.click(screen.getByRole('radio', { name: 'High 5x' }))
    expect(screen.getByRole('button', { name: 'Response quality: High 5x' })).toBeTruthy()

    fireEvent.change(screen.getByRole('textbox', { name: 'Message' }), {
      target: { value: 'hello' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /^Response quality/ }).dataset.locked).toBe('true')
    })
    fireEvent.click(screen.getByRole('button', { name: /^Response quality/ }))
    expect(screen.getByRole('radio', { name: 'High 5x' }).hasAttribute('disabled')).toBe(true)
    expect(screen.getByText('Locked for this conversation')).toBeTruthy()
  })
})

describe('always-on dock against a cluster without copilot routes', () => {
  function mountMissingRoutes(logger: { warn: () => void; error: () => void }) {
    const transport = new AutoTransport(
      new SseTransport({
        baseUrl: 'https://ml.example.com',
        fetchImpl: (async () => errorResponse(404)) as never,
      }),
      new AgenticTransport({ baseUrl: 'https://ml.example.com' }),
    )
    return renderWithCopilot(<CopilotDock defaultOpen />, {
      transport,
      config: { logger },
    })
  }

  it('shows an empty thread list and restores deep-linked threads cleanly without warning', async () => {
    const logger = { warn: vi.fn(), error: vi.fn() }
    const { getEngine } = mountMissingRoutes(logger)

    expect(getEngine().getSnapshot().threadsLoaded).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: 'Conversations' }))
    expect(await screen.findByText('No earlier conversations.')).toBeTruthy()
    expect(getEngine().getSnapshot().threads).toEqual([])

    await act(async () => {
      await getEngine().loadThread('12')
    })
    expect(getEngine().getSnapshot()).toMatchObject({ turns: [], threadLoading: false })
    expect(logger.warn).not.toHaveBeenCalled()
    expect(logger.error).not.toHaveBeenCalled()
  })
})

describe('ApprovalCard decisions', () => {
  it.each([
    ['Approve', true],
    ['Reject', false],
  ])(
    'sends %s decision through the transport and shows argsSummary',
    async (buttonName, approved) => {
      const transport = new TestTransport()
      const { getEngine } = mountDock(transport)
      await startRunWithApproval(transport, (p) => getEngine().send(p))
      expect(screen.getAllByText('id=55').length).toBeGreaterThan(0)

      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: buttonName }))
      })
      expect(transport.decisions).toEqual([['t1', 's1', approved]])
    },
  )

  it('shows the failure when the approval decision cannot be recorded', async () => {
    const transport = new TestTransport()
    transport.approvalError = new Error('approvals need the streaming contract')
    const { getEngine } = mountDock(transport)
    await startRunWithApproval(transport, (p) => getEngine().send(p))

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Approve' }))
    })
    expect(screen.getByText('approvals need the streaming contract')).toBeTruthy()
  })
})

describe('Dock controls and resize', () => {
  it('clears the conversation from the header New button', async () => {
    const transport = new TestTransport()
    const { getEngine } = mountDock(transport)
    await act(async () => {
      await getEngine().send('first question')
    })
    expect(screen.getByText('first question')).toBeTruthy()
    transport.emit({ event: { type: 'done' } })

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'New' }))
    })
    expect(screen.queryByText('first question')).toBeNull()
    expect(screen.getByText('Ask about anything on this page.')).toBeTruthy()
  })

  it('resizes via keyboard arrows and clamps at minimum width', () => {
    mountDock()
    const handle = screen.getByRole('button', { name: 'Resize copilot dock' })
    fireEvent.keyDown(handle, { key: 'ArrowLeft' })
    const dock = document.querySelector('.nxcp-dock') as HTMLElement
    expect(dock.style.width).toBe('454px')
    expect(window.localStorage.getItem('netix-copilot.width')).toBe('454')

    for (let i = 0; i < 10; i += 1) fireEvent.keyDown(handle, { key: 'ArrowRight' })
    expect(dock.style.width).toBe('320px')
  })

  it('resizes by pointer drag, clamps max width, and ignores uncaptured or missing-x moves', () => {
    mountDock()
    const dock = document.querySelector('.nxcp-dock') as HTMLElement
    const handle = stubPointerCapture(screen.getByRole('button', { name: 'Resize copilot dock' }))

    // Uncaptured move before pointerDown is ignored.
    fireEvent(handle, pointerMoveAt(10))
    expect(dock.style.width).toBe('430px')

    fireEvent.pointerDown(handle, { pointerId: 1 })
    // Missing clientX leaves width untouched.
    fireEvent.pointerMove(handle, { pointerId: 1 })
    expect(dock.style.width).toBe('430px')

    fireEvent(handle, pointerMoveAt(window.innerWidth - 500 - 22))
    expect(dock.style.width).toBe('500px')

    fireEvent(handle, pointerMoveAt(0))
    expect(dock.style.width).toBe('720px')
    fireEvent.pointerUp(handle, { pointerId: 1 })
  })

  it('survives localStorage throwing on read and write', () => {
    const getItem = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked')
    })
    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked')
    })
    expect(() => mountDock()).not.toThrow()
    getItem.mockRestore()
    setItem.mockRestore()
  })
})

describe('sleep', () => {
  it('resolves after the timer elapses and short-circuits on pre-aborted or mid-wait abort', async () => {
    vi.useFakeTimers()
    try {
      let resolved = false
      const waiter = sleep(50).then(() => {
        resolved = true
      })
      vi.advanceTimersByTime(49)
      await Promise.resolve()
      expect(resolved).toBe(false)
      vi.advanceTimersByTime(1)
      await waiter
      expect(resolved).toBe(true)

      const already = new AbortController()
      already.abort()
      await expect(sleep(10_000, already.signal)).resolves.toBeUndefined()

      const mid = new AbortController()
      const pending = sleep(10_000, mid.signal)
      mid.abort()
      await expect(pending).resolves.toBeUndefined()
    } finally {
      vi.useRealTimers()
    }
  })
})
