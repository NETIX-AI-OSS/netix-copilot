// The strip under a finished answer: copy, regenerate and the grounding caption.

import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { useCopilotState } from '../adapters/context'
import { AnswerActions, groundingCounts } from '../components/answer-actions'
import { initialRunState } from '../runtime/run-store'
import type { RunState } from '../types'
import { makeTurn, renderWithCopilot, TestTransport } from './helpers'

function makeFinishingTransport(hold = false): TestTransport {
  const transport = new TestTransport()
  transport.hold = hold
  transport.autoFinishEvents = [
    { event: { type: 'run_started', turnId: 't1' } },
    { event: { type: 'message_delta', text: 'Answer text.' } },
    { event: { type: 'done', tools: ['sql_query'], executionMs: 1500 } },
  ]
  return transport
}

const turn = (run: Partial<RunState> = {}) => makeTurn({ text: 'Answer text.', ...run })

function Strips({ showCaption }: { showCaption?: boolean }) {
  const state = useCopilotState()
  return (
    <>
      {state.turns.map((entry) => (
        <div key={entry.id} data-testid={entry.id}>
          <AnswerActions turn={entry} {...(showCaption === undefined ? {} : { showCaption })} />
        </div>
      ))}
    </>
  )
}

const originalClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard')
const setClipboard = (value: unknown) =>
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value })

afterEach(() => {
  if (originalClipboard) Object.defineProperty(navigator, 'clipboard', originalClipboard)
  else delete (navigator as { clipboard?: unknown }).clipboard
})

describe('AnswerActions copy', () => {
  it('writes to the clipboard API and notifies the host', async () => {
    const writeText = vi.fn(async () => undefined)
    setClipboard({ writeText })
    const notify = vi.fn()
    renderWithCopilot(<AnswerActions turn={turn()} />, { adapters: { notify } })

    fireEvent.click(screen.getByRole('button', { name: 'Copy' }))
    await waitFor(() => expect(notify).toHaveBeenCalledWith({ message: 'Answer copied' }))
    expect(writeText).toHaveBeenCalledWith('Answer text.')
  })

  it('falls back to execCommand when clipboard is absent and reports error when both fail', async () => {
    setClipboard(undefined)
    const notify = vi.fn()
    document.execCommand = vi.fn(() => true)
    const { rerenderInProvider } = renderWithCopilot(<AnswerActions turn={turn()} />, {
      adapters: { notify },
    })

    fireEvent.click(screen.getByRole('button', { name: 'Copy' }))
    await waitFor(() => expect(notify).toHaveBeenCalledWith({ message: 'Answer copied' }))
    expect(document.querySelector('textarea')).toBeNull()

    document.execCommand = vi.fn(() => false)
    rerenderInProvider(<AnswerActions turn={turn()} />)
    fireEvent.click(screen.getByRole('button', { name: 'Copy' }))
    await waitFor(() =>
      expect(notify).toHaveBeenCalledWith({
        message: 'Copy unavailable in this view',
        tone: 'error',
      }),
    )
  })

  it('omits Copy when there is no answer text on a failed turn', () => {
    renderWithCopilot(<AnswerActions turn={turn({ status: 'error', text: '' })} />)
    expect(screen.queryByRole('button', { name: 'Copy' })).toBeNull()
  })
})

describe('AnswerActions regenerate', () => {
  it('re-sends the original prompt and wire text on the same thread for the newest turn only', async () => {
    const transport = makeFinishingTransport()
    const { getEngine } = renderWithCopilot(<Strips />, { transport })
    await act(async () => {
      await getEngine().send('why?', undefined, { wireText: 'why? ASSET_ID: 17' })
    })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Regenerate' }))
    })
    expect(transport.inputs.map((i) => i.prompt)).toEqual([
      'why? ASSET_ID: 17',
      'why? ASSET_ID: 17',
    ])
    expect(transport.inputs[1]?.threadId).toBe('th1')

    const turns = getEngine().getSnapshot().turns
    expect(turns).toHaveLength(2)
    expect(turns[1]?.prompt).toBe('why?')
    expect(screen.getByTestId(turns[0]!.id).querySelector('[aria-label="Regenerate"]')).toBeNull()
    expect(screen.getByTestId(turns[1]!.id).querySelector('[aria-label="Regenerate"]')).toBeTruthy()
  })

  it('disables regenerate while a run is live', async () => {
    const transport = makeFinishingTransport(true)
    const { getEngine } = renderWithCopilot(<Strips />, { transport })
    await act(async () => {
      await getEngine().send('why?')
    })
    expect(screen.getByRole('button', { name: 'Regenerate' }).hasAttribute('disabled')).toBe(true)
  })
})

describe('AnswerActions caption & groundingCounts', () => {
  it('formats tools, optional specialists and duration, and respects showCaption and missing timing', () => {
    const { rerenderInProvider } = renderWithCopilot(
      <AnswerActions
        turn={turn({
          executionMs: 12_400,
          tools: ['call_facilities_agent', 'realtime_data_retrieve', 'execute_code'],
          steps: [
            { id: 'a', title: 'f', tool: 'call_facilities_agent', status: 'ok' },
            { id: 'b', title: 'r', tool: 'realtime_data_retrieve', status: 'ok' },
          ],
        })}
      />,
    )
    expect(screen.getByText('Used 3 tools · 1 specialists · 12.4 s').className).toBe(
      'nxcp-actions-caption',
    )

    rerenderInProvider(<AnswerActions turn={turn({ executionMs: 800, tools: ['sql_query'] })} />)
    expect(screen.getByText('Used 1 tools · 0.8 s')).toBeTruthy()

    rerenderInProvider(
      <AnswerActions turn={turn({ executionMs: 800, tools: ['sql_query'] })} showCaption={false} />,
    )
    expect(screen.queryByText(/Used /)).toBeNull()

    rerenderInProvider(<AnswerActions turn={turn({ tools: ['sql_query'] })} />)
    expect(screen.queryByText(/Used /)).toBeNull()
  })

  it('prefers backend tools over steps and counts non-agent steps when tools are absent', () => {
    expect(
      groundingCounts({
        ...initialRunState(),
        tools: ['a', 'b', 'c'],
        steps: [{ id: 's', title: 's', tool: 'a', status: 'ok' }],
      }),
    ).toEqual({ tools: 3, agents: 0 })

    expect(
      groundingCounts({
        ...initialRunState(),
        steps: [
          { id: '1', title: 'x', tool: 'call_asset_agent', status: 'ok' },
          { id: '2', title: 'y', tool: 'asset_get', status: 'ok' },
          { id: '3', title: 'z', kind: 'agent', status: 'ok' },
        ],
      }),
    ).toEqual({ tools: 1, agents: 2 })
  })
})
