// Header state table, trace tree rendering, collapse rules and live-vs-replayed parity.

import { act, fireEvent, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { ReasoningTrace } from '../components/reasoning-trace'
import { applyEvent, initialRunState } from '../runtime/run-store'
import type { CopilotRunRow } from '../transport/transcript'
import { readRunSummary, turnFromRow } from '../transport/transcript'
import type { CopilotEvent, PlanStep, RunState } from '../types'
import { makeStep, renderWithCopilot } from './helpers'

const run = (extra: Partial<RunState>): RunState => ({ ...initialRunState(), ...extra })
const orchestrated: PlanStep[] = [
  makeStep('plan-1', { tool: 'make_plan', durationMs: 900 }),
  makeStep('call-1', { tool: 'call_facilities_agent', task: 'Read AHU-01', status: 'running' }),
  makeStep('t-1', { tool: 'realtime_data_retrieve', parentId: 'call-1', argsSummary: 'AHU-01' }),
  makeStep('t-2', { tool: 'data_query_retrieve', parentId: 'call-1', status: 'running' }),
]

const label = () => document.querySelector('.nxcp-trace-label')?.textContent
const glyph = () =>
  document.querySelector('.nxcp-trace-toggle .nxcp-glyph')?.getAttribute('data-glyph')
const body = () => document.querySelector<HTMLElement>('.nxcp-trace-body')

let clock = 100_000
const now = () => clock
const tick = (ms: number) => {
  act(() => {
    clock += ms
    vi.advanceTimersByTime(ms)
  })
}

beforeEach(() => {
  clock = 100_000
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('ReasoningTrace header', () => {
  it('renders nothing when idle or done with no steps', () => {
    const { container, rerenderInProvider } = renderWithCopilot(
      <ReasoningTrace run={run({ status: 'idle' })} />,
    )
    expect(container.querySelector('.nxcp-trace')).toBeNull()
    rerenderInProvider(<ReasoningTrace run={run({ status: 'done', executionMs: 1200 })} />)
    expect(container.querySelector('.nxcp-trace')).toBeNull()
  })

  it.each<[Partial<RunState>, string, string]>([
    [{ status: 'creating' }, 'Thinking…', 'dots'],
    [{ status: 'queued', queuePosition: 3 }, 'Queued at position 3.', 'dots'],
    [{ status: 'streaming' }, 'Thinking…', 'dots'],
    [
      { status: 'streaming', hasPlan: true, plan: { reasoning: 'Two.', lines: ['A', 'B'] } },
      'Planning',
      'ring',
    ],
    [
      {
        status: 'streaming',
        hasPlan: true,
        steps: [...orchestrated, makeStep('t-3', { tool: 'generate_chart', status: 'pending' })],
      },
      'Reasoning, step 3 of 5',
      'ring',
    ],
    [
      {
        status: 'streaming',
        hasPlan: true,
        steps: [makeStep('a-1', { tool: 'service_request_create', status: 'awaiting_approval' })],
      },
      'Waiting for your approval',
      'shield',
    ],
    [
      { status: 'done', executionMs: 12_400, steps: orchestrated, hasPlan: true },
      'Reasoned for 12.4 s · 4 steps · 1 specialists',
      'tick',
    ],
    [
      { status: 'done', executionMs: 3_060, steps: [makeStep('t-1', { tool: 'execute_code' })] },
      'Reasoned for 3.1 s · 1 steps',
      'tick',
    ],
    [
      {
        status: 'done',
        startedAt: 5_000,
        steps: [makeStep('t-1', { startedAt: 5_100, finishedAt: 9_300 })],
      },
      'Reasoned for 4.3 s · 1 steps',
      'tick',
    ],
    [{ status: 'done', steps: [makeStep('t-1')] }, 'Reasoned · 1 steps', 'tick'],
    [
      { status: 'error', steps: [makeStep('t-1'), makeStep('t-2', { status: 'error' })] },
      'Stopped after 2 steps',
      'cross',
    ],
    [
      { status: 'cancelled', steps: [makeStep('t-1'), makeStep('t-2')] },
      'Stopped after 2 steps',
      'stop',
    ],
    [
      {
        status: 'streaming',
        route: 'direct',
        steps: [makeStep('t-1', { tool: 'realtime_data_retrieve', status: 'running' })],
      },
      'Working',
      'ring',
    ],
    [
      {
        status: 'streaming',
        route: 'direct',
        agent: 'FacilitiesAgent',
        steps: [makeStep('t-1', { tool: 'realtime_data_retrieve', status: 'running' })],
      },
      'Facilities specialist',
      'ring',
    ],
  ])('renders header label and glyph for %j', (state, expectedLabel, expectedGlyph) => {
    renderWithCopilot(<ReasoningTrace run={run(state)} />)
    expect(label()).toBe(expectedLabel)
    expect(glyph()).toBe(expectedGlyph)
  })

  it('marks rebuilt traces, tracks live elapsed time, and updates the polite live region', () => {
    const { rerenderInProvider } = renderWithCopilot(
      <ReasoningTrace run={run({ status: 'streaming', startedAt: 99_000 })} now={now} />,
    )
    const toggle = screen.getByRole('button', { expanded: false })
    expect(toggle.getAttribute('aria-controls')).toBe(body()?.id)
    expect(body()?.getAttribute('role')).toBe('group')
    expect(document.querySelector('[aria-live="polite"]')?.textContent).toBe('Thinking…')
    expect(document.querySelector('.nxcp-trace-elapsed')).toBeNull()

    tick(1000)
    expect(document.querySelector('.nxcp-trace-elapsed')?.textContent).toBe('2.0 s')
    rerenderInProvider(
      <ReasoningTrace
        run={run({ status: 'streaming', hasPlan: true, startedAt: 99_000 })}
        now={now}
      />,
    )
    expect(document.querySelector('[aria-live="polite"]')?.textContent).toBe('Thinking…')
    tick(1000)
    expect(document.querySelector('[aria-live="polite"]')?.textContent).toBe('Planning')

    rerenderInProvider(
      <ReasoningTrace
        run={run({ status: 'done', startedAt: 99_000, steps: [makeStep('t-1')], rebuilt: true })}
        now={now}
      />,
    )
    expect(document.querySelector('.nxcp-trace-elapsed')).toBeNull()
    expect(document.querySelector('.nxcp-trace-chip')?.textContent).toBe('Rebuilt from history')
    expect(label()).toBe('Reasoned for 3.0 s · 1 steps')
  })
})

describe('ReasoningTrace live, finished and replayed parity', () => {
  it('draws identical rows and header before and after a reload', () => {
    const row: CopilotRunRow = {
      id: 9,
      status: 1,
      execution_time: 4,
      plan: [
        { tool: 'make_plan', call_id: 'p0', status: 'completed' },
        {
          tool: 'call_facilities_agent',
          call_id: 'c1',
          status: 'completed',
          arguments: { task: 'Read AHU-01' },
        },
      ],
      execution_log: [
        { tool: 'make_plan', call_id: 'p0', output: { steps: ['Read AHU-01'] } },
        {
          tool: 'call_facilities_agent',
          call_id: 'c1',
          arguments: { task: 'Read AHU-01' },
          output: {
            specialist: 'FacilitiesAgent',
            sub_execution_log: [{ tool: 'realtime_data_retrieve', call_id: 's1', status: 'ok' }],
          },
        },
      ],
    }
    const stream: CopilotEvent[] = [
      { type: 'run_started', turnId: 't1', route: 'orchestrator' },
      {
        type: 'step_started',
        step: { id: 'p0', title: 'make_plan', tool: 'make_plan', status: 'running' },
      },
      { type: 'step_result', step: { id: 'p0', title: 'make_plan', status: 'ok' } },
      { type: 'plan', steps: [], lines: ['Read AHU-01'] },
      {
        type: 'step_started',
        step: {
          id: 'c1',
          title: 'call_facilities_agent',
          tool: 'call_facilities_agent',
          status: 'running',
        },
      },
      {
        type: 'step_started',
        step: {
          id: 's1',
          title: 'realtime_data_retrieve',
          tool: 'realtime_data_retrieve',
          status: 'running',
        },
      },
      { type: 'step_result', step: { id: 's1', title: 'realtime_data_retrieve', status: 'ok' } },
      { type: 'step_result', step: { id: 'c1', title: 'call_facilities_agent', status: 'ok' } },
    ]
    const rows = () =>
      [...document.querySelectorAll('.nxcp-row-label')].map((node) => node.textContent)

    const live = stream.reduce(applyEvent, initialRunState())
    const { rerenderInProvider } = renderWithCopilot(<ReasoningTrace run={live} defaultOpen />)
    expect(rows()).toEqual(['Planned the approach', 'Read live values'])

    const finished = applyEvent(live, { type: 'done', ...readRunSummary(row) })
    rerenderInProvider(<ReasoningTrace run={finished} defaultOpen />)
    expect(rows()).toEqual(['Read live values'])
    expect(label()).toBe('Reasoned for 4.0 s · 2 steps · 1 specialists')
    expect(document.querySelector('.nxcp-trace-chip')).toBeNull()

    const replayed = turnFromRow(row, '9', 0).run
    expect(replayed.steps.map((s) => s.id)).toEqual(finished.steps.map((s) => s.id))
    rerenderInProvider(<ReasoningTrace run={replayed} defaultOpen />)
    expect(rows()).toEqual(['Read live values'])
    expect(label()).toBe('Reasoned for 4.0 s · 2 steps · 1 specialists')
    expect(body()?.querySelectorAll('.nxcp-trace-plan-lines li')).toHaveLength(1)
  })
})

describe('ReasoningTrace body and rows', () => {
  it('nests tool rows under specialist cards, renders flat rows otherwise, and drops JSON-dump args', () => {
    const { rerenderInProvider } = renderWithCopilot(
      <ReasoningTrace
        run={run({
          status: 'streaming',
          hasPlan: true,
          plan: { reasoning: 'Two sources.', lines: ['Read live values', 'Compare'] },
          steps: orchestrated,
        })}
        defaultOpen
      />,
    )
    expect(body()?.querySelectorAll('.nxcp-trace-plan-lines li')).toHaveLength(2)
    const nodes = body()!.querySelectorAll(':scope > .nxcp-trace-nodes > .nxcp-trace-node')
    expect([...nodes].map((node) => node.getAttribute('data-kind'))).toEqual(['tool', 'agent'])
    const card = screen.getByRole('region', { name: 'Facilities specialist' })
    expect(card.querySelectorAll('.nxcp-row')).toHaveLength(2)
    expect(card.querySelector('.nxcp-row-args')?.textContent).toBe('AHU-01')

    rerenderInProvider(
      <ReasoningTrace
        defaultOpen
        run={run({
          status: 'streaming',
          steps: [
            makeStep('a', { tool: 'realtime_data_retrieve', argsSummary: 'AHU-01' }),
            makeStep('b', { tool: 'make_plan', argsSummary: '{"reasoning": "json dump"}' }),
            makeStep('c', { tool: 'call_asset_agent' }),
          ],
        })}
      />,
    )
    expect([...document.querySelectorAll('.nxcp-row-args')].map((n) => n.textContent)).toEqual([
      'AHU-01',
    ])
    expect(
      screen.getByRole('region', { name: 'Asset specialist' }).querySelector('.nxcp-row'),
    ).toBeNull()
  })

  it('highlights approval countdown and expands row detail and capped raw output', () => {
    renderWithCopilot(
      <ReasoningTrace
        defaultOpen
        now={now}
        run={run({
          status: 'streaming',
          steps: [
            makeStep('a-1', {
              tool: 'reactive_work_order_create',
              status: 'awaiting_approval',
              expiresAt: 130_000,
            }),
            makeStep('t-1', {
              tool: 'execute_code',
              detail: 'Mean 21.4 °C',
              output: { text: 'x'.repeat(5000) },
            }),
            makeStep('t-2', { tool: 'alarm_log_list' }),
          ],
        })}
      />,
    )
    const approvalRow = document.querySelector('.nxcp-row')
    expect(approvalRow?.getAttribute('data-status')).toBe('awaiting_approval')
    expect(approvalRow?.querySelector('.nxcp-row-expires')).toBeNull()
    tick(1000)
    expect(approvalRow?.querySelector('.nxcp-row-expires')?.textContent).toBe('Expires in 29 s')
    tick(30_000)
    expect(approvalRow?.querySelector('.nxcp-row-expires')?.textContent).toBe('Expires in 0 s')

    const heads = document.querySelectorAll('.nxcp-row-head')
    expect(heads[1]?.tagName).toBe('BUTTON')
    expect(heads[2]?.tagName).toBe('DIV')
    const detail = document.querySelector<HTMLElement>('.nxcp-row-detail')
    expect(detail?.hidden).toBe(true)
    fireEvent.click(heads[1]!)
    expect(detail?.hidden).toBe(false)
    expect(detail?.textContent).toContain('Mean 21.4 °C')
    fireEvent.click(screen.getByRole('button', { name: 'Show raw output' }))
    const raw = document.querySelector('.nxcp-row-raw')?.textContent ?? ''
    expect(raw.length).toBe(4001)
    expect(raw.endsWith('…')).toBe(true)
    expect(screen.getByRole('button', { name: 'Hide raw output' })).toBeTruthy()
  })
})

describe('ReasoningTrace collapse rules', () => {
  const live = run({ status: 'streaming', hasPlan: true, steps: orchestrated })
  const finished = run({ status: 'done', executionMs: 5000, hasPlan: true, steps: orchestrated })

  it('auto-collapses 600ms after finishing and clears its timers on unmount', () => {
    const { rerenderInProvider } = renderWithCopilot(
      <ReasoningTrace run={live} defaultOpen now={now} />,
    )
    expect(body()?.hidden).toBe(false)
    rerenderInProvider(<ReasoningTrace run={finished} defaultOpen now={now} />)
    tick(599)
    expect(body()?.hidden).toBe(false)
    tick(1)
    expect(body()?.hidden).toBe(true)

    // Unmounting ReasoningTrace clears pending collapse timers cleanly.
    rerenderInProvider(<ReasoningTrace run={live} defaultOpen now={now} />)
    rerenderInProvider(<ReasoningTrace run={finished} defaultOpen now={now} />)
    expect(vi.getTimerCount()).toBeGreaterThan(0)
    rerenderInProvider(null)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('honours manual toggle, error/cancel states, initial closed state and approval auto-open', () => {
    const manual = renderWithCopilot(<ReasoningTrace run={live} defaultOpen />)
    fireEvent.click(screen.getByRole('button', { expanded: true }))
    expect(body()?.hidden).toBe(true)
    fireEvent.click(screen.getByRole('button', { expanded: false }))
    manual.rerenderInProvider(<ReasoningTrace run={finished} defaultOpen />)
    tick(1000)
    expect(body()?.hidden).toBe(false)
    manual.unmount()

    const stopped = renderWithCopilot(<ReasoningTrace run={live} defaultOpen />)
    stopped.rerenderInProvider(<ReasoningTrace run={{ ...live, status: 'error' }} defaultOpen />)
    tick(1000)
    expect(body()?.hidden).toBe(false)
    stopped.rerenderInProvider(
      <ReasoningTrace run={{ ...live, status: 'cancelled' }} defaultOpen />,
    )
    tick(1000)
    expect(body()?.hidden).toBe(false)
    stopped.unmount()

    const closed = renderWithCopilot(<ReasoningTrace run={live} defaultOpen={false} />)
    expect(body()?.hidden).toBe(true)
    closed.rerenderInProvider(<ReasoningTrace run={live} defaultOpen />)
    expect(body()?.hidden).toBe(true)
    closed.rerenderInProvider(
      <ReasoningTrace
        run={run({
          status: 'streaming',
          steps: [makeStep('a-1', { tool: 'memory', status: 'awaiting_approval' })],
        })}
        defaultOpen={false}
      />,
    )
    expect(body()?.hidden).toBe(false)
  })
})
