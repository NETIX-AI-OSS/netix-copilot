// Surface primitives: result tables, RunBadges, UsageFooter, panel empty state and history replay.

import { act, fireEvent, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

import { useCopilotState } from '../adapters/context'
import { CopilotDock } from '../components/dock'
import { MessageView } from '../components/message-view'
import { CopilotPanel } from '../components/panel'
import { RunBadges } from '../components/run-badges'
import { ThreadList } from '../components/thread-list'
import { UsageFooter } from '../components/usage-footer'
import { initialRunState } from '../runtime/run-store'
import type { RunState } from '../types'
import { makeTurn, renderWithCopilot, TestTransport } from './helpers'

const turn = (run: Partial<RunState>) => makeTurn(run, { prompt: 'top 5 technicians last week' })

describe('MessageView result tables and host opt-outs', () => {
  it('renders rows, caps at 10 with a disclosure, and handles scalars, null raw and missing cells', () => {
    const { rerenderInProvider } = renderWithCopilot(
      <MessageView
        turn={turn({
          text: 'Ali closed the most.',
          resultData: {
            columns: ['technician', 'closed'],
            rows: [{ technician: 'Ali', closed: 12 }, { technician: 'Sam' }],
            raw: null,
          },
        })}
      />,
    )
    expect(screen.getByRole('columnheader', { name: 'technician' })).toBeTruthy()
    expect(screen.getByRole('cell', { name: 'Ali' })).toBeTruthy()
    expect(screen.getAllByRole('row')).toHaveLength(3)
    expect(screen.queryByText('undefined')).toBeNull()

    const rows = Array.from({ length: 25 }, (_, index) => ({ n: index }))
    rerenderInProvider(
      <MessageView turn={turn({ resultData: { columns: ['n'], rows, raw: null } })} />,
    )
    expect(screen.getAllByRole('row')).toHaveLength(11)
    expect(screen.getByText('Showing the first 10 of 25 rows.')).toBeTruthy()

    rerenderInProvider(
      <MessageView turn={turn({ resultData: { columns: [], rows: [], raw: 42 } })} />,
    )
    expect(screen.getByText('42')).toBeTruthy()
    expect(screen.queryByRole('table')).toBeNull()

    rerenderInProvider(
      <MessageView turn={turn({ resultData: { columns: [], rows: [], raw: null } })} />,
    )
    expect(document.querySelector('.nxcp-artifact')).toBeNull()
  })

  it('respects showResultData={false} and showBadges={false}', () => {
    renderWithCopilot(
      <MessageView
        showResultData={false}
        showBadges={false}
        turn={turn({
          tools: ['sql_query'],
          executionMs: 1000,
          resultData: { columns: ['a'], rows: [{ a: 1 }], raw: null },
        })}
      />,
    )
    expect(screen.queryByRole('table')).toBeNull()
    expect(screen.queryByText(/Used /)).toBeNull()
  })
})

describe('RunBadges and UsageFooter', () => {
  it('hides RunBadges while idle/creating and shows status, formatted duration and tools', () => {
    const { container, rerenderInProvider } = renderWithCopilot(
      <RunBadges run={{ ...initialRunState(), status: 'idle' }} />,
    )
    expect(container.querySelector('.nxcp-badges')).toBeNull()

    rerenderInProvider(
      <RunBadges
        run={{ ...initialRunState(), status: 'streaming', executionMs: 500, tools: ['sql'] }}
      />,
    )
    expect(screen.getByText('Running')).toBeTruthy()
    expect(screen.queryByText('500ms')).toBeNull()
    expect(screen.getByText('sql')).toBeTruthy()

    rerenderInProvider(
      <RunBadges run={{ ...initialRunState(), status: 'done', executionMs: 420 }} />,
    )
    expect(screen.getByText('420ms')).toBeTruthy()

    rerenderInProvider(
      <RunBadges run={{ ...initialRunState(), status: 'done', executionMs: 4250 }} />,
    )
    expect(screen.getByText('4.3s')).toBeTruthy()

    rerenderInProvider(
      <RunBadges run={{ ...initialRunState(), status: 'error', executionMs: 12_400 }} />,
    )
    expect(screen.getByText('12s')).toBeTruthy()
  })

  it('hides UsageFooter when empty and renders conditional usage metrics and transport dot', () => {
    const { container, rerenderInProvider } = renderWithCopilot(<UsageFooter modelTier='high' />)
    expect(container.querySelector('.nxcp-footer')).toBeNull()

    rerenderInProvider(
      <UsageFooter
        modelTier='high'
        transport='sse'
        usage={{ tokensIn: 100, tokensOut: 25, calls: 2, costUsd: 0.005, creditsRemaining: 40 }}
      />,
    )
    const text = container.querySelector('.nxcp-footer')?.textContent ?? ''
    expect(text).toContain('High 5x')
    expect(text).toContain('100 in / 25 out')
    expect(text).toContain('2 calls')
    expect(text).toContain('$0.0050')
    expect(text).toContain('40 credits left')
    expect(screen.getByRole('img', { name: 'streaming' }).getAttribute('data-transport')).toBe(
      'sse',
    )
  })
})

describe('CopilotPanel header and empty state', () => {
  it('shows the full-mode caption only in full layout and wires default empty state and quick prompts', async () => {
    const transport = new TestTransport()
    const createSpy = vi.spyOn(transport, 'createTurn')
    const { rerenderInProvider } = renderWithCopilot(
      <CopilotPanel layout='full' quickPrompts={['Top alarms']} />,
      { transport },
    )
    expect(screen.getByText('operations · maintenance · energy').className).toBe('nxcp-caption')
    expect(document.querySelector('.nxcp-empty-heading')?.textContent).toBe('Copilot')
    expect(screen.getByText('Ask about anything on this page.').className).toBe('nxcp-empty-body')

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Top alarms' }))
    })
    expect(createSpy).toHaveBeenCalledWith(expect.objectContaining({ prompt: 'Top alarms' }))

    rerenderInProvider(<CopilotPanel layout='dock' />)
    expect(screen.queryByText('operations · maintenance · energy')).toBeNull()
  })

  it('lets a host emptyState replace the default placeholder block', () => {
    renderWithCopilot(
      <CopilotPanel
        emptyState={<div data-testid='host-empty'>Build this dashboard with AI.</div>}
        quickPrompts={['Top alarms']}
      />,
    )
    const host = screen.getByTestId('host-empty')
    expect(host.closest('.nxcp-empty-state')).toBeTruthy()
    expect(host.closest('h3')).toBeNull()
    expect(document.querySelector('.nxcp-empty-heading')).toBeNull()
    expect(document.querySelector('.nxcp-empty-tile')).toBeNull()
    expect(screen.getByRole('button', { name: 'Top alarms' }).className).toBe('nxcp-quick-prompt')
  })
})

describe('history replay', () => {
  it('restores a stored turn with its plan, chart and table intact', async () => {
    const transport = new TestTransport('agentic')
    transport.threads = [{ id: 'th1', title: 'Earlier question', updatedAt: 1 }]
    transport.thread = [
      {
        id: 'th1-0',
        prompt: 'earlier question',
        createdAt: 1,
        run: {
          ...initialRunState(),
          status: 'done',
          hasPlan: true,
          text: 'earlier answer',
          steps: [{ id: 'c1', title: 'sql_query', tool: 'sql_query', status: 'ok' }],
          charts: [{ id: 'c', option: { series: [] } }],
          tools: ['sql_query'],
          executionMs: 2000,
          resultData: { columns: ['a'], rows: [{ a: 1 }], raw: null },
        },
      },
    ]
    renderWithCopilot(<Replay />, { transport })

    fireEvent.click(await screen.findByText('Earlier question'))
    expect(await screen.findByText('earlier answer')).toBeTruthy()
    expect(screen.getByText('earlier question')).toBeTruthy()
    expect(screen.getByRole('table')).toBeTruthy()
    expect(screen.getByText('Used 1 tools · 2.0 s')).toBeTruthy()
  })

  it('shows a loading message in the dock while a transcript is still fetching', async () => {
    const transport = new TestTransport('agentic')
    transport.threads = [{ id: 'th1', title: 'Earlier question', updatedAt: 1 }]
    transport.holdThread = true
    renderWithCopilot(<CopilotDock open />, { transport })
    fireEvent.click(screen.getByRole('button', { name: 'Conversations' }))
    fireEvent.click(await screen.findByText('Earlier question'))
    expect(screen.getByText('Restoring this conversation…')).toBeTruthy()
  })
})

function Replay() {
  const state = useCopilotState()
  return (
    <div>
      <ThreadList />
      {state.threadLoading ? <p>Restoring this conversation…</p> : null}
      {state.turns.map((entry) => (
        <MessageView key={entry.id} turn={entry} />
      ))}
    </div>
  )
}
