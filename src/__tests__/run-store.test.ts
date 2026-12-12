import { describe, expect, it } from 'vitest'

import {
  applyEnveloped,
  applyEvent,
  initialRunState,
  isRunActive,
  isRunFinished,
} from '../runtime/run-store'
import { buildTraceTree } from '../runtime/trace-model'
import { readRunSummary } from '../transport/transcript'
import type { CopilotEvent, PlanStep, RunState } from '../types'

const reduce = (events: CopilotEvent[], from: RunState = initialRunState()): RunState =>
  events.reduce(applyEvent, from)

const AGENT_STARTED: CopilotEvent = {
  type: 'agent_started',
  agent: 'FacilitiesAgent',
  callId: 'c1',
  task: 'Read live values for AHU-01',
  startedAt: 1000,
}

const FLAT_STREAM: CopilotEvent[] = [
  { type: 'run_started', turnId: 't1' },
  {
    type: 'step_started',
    step: {
      id: 'c1',
      title: 'call_facilities_agent',
      tool: 'call_facilities_agent',
      status: 'running',
      kind: 'agent',
    },
  },
  {
    type: 'step_started',
    step: {
      id: 's1',
      title: 'realtime_data_retrieve',
      tool: 'realtime_data_retrieve',
      status: 'running',
      kind: 'tool',
    },
  },
  {
    type: 'step_result',
    step: {
      id: 's1',
      title: 'realtime_data_retrieve',
      status: 'ok',
      kind: 'tool',
      durationMs: 210,
    },
  },
  {
    type: 'step_result',
    step: {
      id: 'c1',
      title: 'call_facilities_agent',
      status: 'ok',
      kind: 'agent',
      durationMs: 3200,
    },
  },
  { type: 'message_delta', text: 'AHU-01 is healthy.' },
]

const REBUILT_STEPS: PlanStep[] = [
  {
    id: 'c1',
    title: 'Read live values for AHU-01',
    tool: 'call_facilities_agent',
    status: 'ok',
    kind: 'agent',
    agent: 'FacilitiesAgent',
    task: 'Read live values for AHU-01',
    durationMs: 3200,
  },
  {
    id: 's1',
    title: 'realtime_data_retrieve',
    tool: 'realtime_data_retrieve',
    status: 'ok',
    kind: 'tool',
    agent: 'FacilitiesAgent',
    parentId: 'c1',
    depth: 1,
    output: { values: [18.2] },
  },
]

describe('run-store core transitions', () => {
  it('starts idle and handles run_started, queued, deltas, usage, charts, error and cancelled', () => {
    expect(initialRunState()).toEqual({
      status: 'idle',
      hasPlan: false,
      steps: [],
      text: '',
      charts: [],
      offline: false,
    })

    const state = reduce([
      {
        type: 'run_started',
        turnId: 't1',
        model: 'gpt-x',
        creditsRemaining: 12,
        route: 'direct',
        agent: 'AssetAgent',
        startedAt: 99,
      },
      { type: 'queued', position: 3 },
      { type: 'message_delta', text: 'Hel' },
      { type: 'message_delta', text: 'lo' },
      { type: 'usage', usage: { tokensIn: 10 } },
      { type: 'usage', usage: { tokensOut: 4, costUsd: 0.01 } },
      { type: 'chart', option: { series: [] }, chartId: 'c1', title: 'Load' },
      { type: 'chart', option: { series: [] }, chartId: 'c1' },
      { type: 'chart', option: { b: 2 } },
      { type: 'done' },
    ])
    expect(state).toMatchObject({
      status: 'done',
      turnId: 't1',
      model: 'gpt-x',
      route: 'direct',
      agent: 'AssetAgent',
      startedAt: 99,
      hasPlan: false,
      text: 'Hello',
      usage: { creditsRemaining: 12, tokensIn: 10, tokensOut: 4, costUsd: 0.01 },
    })
    expect(state.charts.map((c) => c.id)).toEqual(['c1', 'chart-2'])

    const errored = applyEvent(
      { ...initialRunState(), offline: true, status: 'paused' },
      { type: 'error', error: { message: 'boom' } },
    )
    expect(errored).toMatchObject({ status: 'error', offline: false, error: { message: 'boom' } })
    expect(reduce([{ type: 'cancelled' }]).status).toBe('cancelled')
  })

  it('upserts planned steps preserving planned fields, appends unplanned steps, and tracks resume cursor', () => {
    const state = reduce([
      {
        type: 'plan',
        steps: [{ id: 's1', title: 'Fetch tags', status: 'pending', tool: 'sql' }],
      },
      { type: 'step_started', step: { id: 's1', title: 'Fetch tags', status: 'running' } },
      {
        type: 'step_result',
        step: { id: 's1', title: 'Fetch tags', status: 'ok', durationMs: 120 },
      },
      { type: 'step_result', step: { id: 's2', title: 'Two', status: 'ok' } },
    ])
    expect(state.hasPlan).toBe(true)
    expect(state.plan).toBeUndefined()
    expect(state.steps).toEqual([
      { id: 's1', title: 'Fetch tags', status: 'ok', tool: 'sql', durationMs: 120 },
      { id: 's2', title: 'Two', status: 'ok' },
    ])

    // Cursor advances even when a duplicate chart event changes nothing.
    const base = { ...initialRunState(), charts: [{ id: 'c1', option: {} }] }
    const next = applyEnveloped(base, {
      event: { type: 'chart', option: {}, chartId: 'c1' },
      id: 'e9',
    })
    expect(next.lastEventId).toBe('e9')
    expect(next.charts).toHaveLength(1)
  })

  it.each<[RunState['status'], boolean, boolean]>([
    ['creating', true, false],
    ['queued', true, false],
    ['streaming', true, false],
    ['paused', false, false],
    ['idle', false, false],
    ['done', false, true],
    ['error', false, true],
    ['cancelled', false, true],
  ])('classifies status %s as active=%s finished=%s', (status, active, finished) => {
    const state = { ...initialRunState(), status }
    expect(isRunActive(state)).toBe(active)
    expect(isRunFinished(state)).toBe(finished)
  })
})

describe('run-store reasoning trace and read-back merging', () => {
  it('stores free-text plans, opens/closes specialist cards in any order, and nests tagged children', () => {
    const overMeta = reduce([FLAT_STREAM[1]!, AGENT_STARTED])
    expect(overMeta.steps[0]).toEqual({
      id: 'c1',
      title: 'Read live values for AHU-01',
      tool: 'call_facilities_agent',
      status: 'running',
      kind: 'agent',
      agent: 'FacilitiesAgent',
      task: 'Read live values for AHU-01',
      startedAt: 1000,
    })

    const outran = reduce([
      { type: 'queued', position: 1 },
      { type: 'plan', steps: [], lines: ['Read values', 'Summarise'], reasoning: 'Two domains.' },
      AGENT_STARTED,
      {
        type: 'step_started',
        step: {
          id: 's1',
          title: 'realtime_data_retrieve',
          status: 'running',
          kind: 'tool',
          parentId: 'c1',
          agent: 'FacilitiesAgent',
        },
      },
      {
        type: 'agent_finished',
        agent: 'FacilitiesAgent',
        callId: 'c1',
        status: 'error',
        durationMs: 400,
        finishedAt: 1400,
      },
    ])
    expect(outran.status).toBe('streaming')
    expect(outran.plan).toEqual({ lines: ['Read values', 'Summarise'], reasoning: 'Two domains.' })
    const tree = buildTraceTree(outran.steps)
    expect(tree.map((n) => n.step.id)).toEqual(['c1'])
    expect(tree[0]?.children.map((n) => n.step.id)).toEqual(['s1'])
    expect(outran.steps[0]).toMatchObject({
      title: 'Read live values for AHU-01',
      status: 'error',
      durationMs: 400,
      finishedAt: 1400,
    })

    expect(
      reduce([{ type: 'agent_started', agent: 'AssetAgent', callId: 'c9' }]).steps[0]?.title,
    ).toBe('AssetAgent')
  })

  it('nests untagged flat streams on done without marking rebuilt, and flags rebuilt only for unseen steps', () => {
    const live = reduce(FLAT_STREAM)
    expect(buildTraceTree(live.steps).map((n) => n.step.id)).toEqual(['c1', 's1'])

    const confirmed = applyEvent(live, { type: 'done', steps: REBUILT_STEPS, executionMs: 6500 })
    const tree = buildTraceTree(confirmed.steps)
    expect(tree.map((n) => n.step.id)).toEqual(['c1'])
    expect(tree[0]?.children.map((n) => n.step.id)).toEqual(['s1'])
    expect(confirmed.rebuilt).toBeUndefined()

    const withUnseen = applyEvent(live, {
      type: 'done',
      steps: [
        ...REBUILT_STEPS,
        { id: 's2', title: 'alarm_log_list', status: 'ok', kind: 'tool', parentId: 'c1' },
      ],
    })
    expect(withUnseen.steps.map((s) => s.id)).toEqual(['c1', 's1', 's2'])
    expect(withUnseen.rebuilt).toBe(true)
  })

  it('prefers streamed plan over stored plan, handles direct-routed markers, and drops make_plan once plan arrives', () => {
    const stored = { lines: ['from the row'], reasoning: 'stored' }
    expect(reduce([{ type: 'done', plan: stored }])).toMatchObject({ hasPlan: true, plan: stored })
    expect(
      reduce([
        { type: 'plan', steps: [], lines: ['from the wire'] },
        { type: 'done', plan: stored },
      ]).plan,
    ).toEqual({ lines: ['from the wire'] })

    // Direct-routed synthetic plan_trace marker must not appear as an agent or rebuilt step.
    const directLive = reduce([
      { type: 'run_started', turnId: 't1', route: 'direct', agent: 'FacilitiesAgent' },
      {
        type: 'step_result',
        step: { id: 'call_a1', title: 'realtime_data_retrieve', status: 'ok', kind: 'tool' },
      },
    ])
    const directSummary = readRunSummary({
      plan: [
        {
          tool: 'call_facilities_agent',
          call_id: 'direct-facilities-77',
          status: 'completed',
          detail: 'deterministic single-domain route',
        },
      ],
      execution_log: [
        {
          tool: 'realtime_data_retrieve',
          call_id: 'call_a1',
          arguments: { tag_ids: [1] },
          output: {},
        },
      ],
    })
    const directDone = applyEvent(directLive, { type: 'done', ...directSummary })
    expect(directDone.steps.map((s) => s.id)).toEqual(['call_a1'])
    expect(directDone.rebuilt).toBeUndefined()

    // Live make_plan row is dropped once terminal event supplies a stored plan, kept otherwise.
    const withMakePlan = reduce([
      { type: 'run_started', turnId: 't1' },
      {
        type: 'step_result',
        step: { id: 'p0', title: 'make_plan', tool: 'make_plan', status: 'ok' },
      },
      ...FLAT_STREAM.slice(1),
    ])
    expect(
      applyEvent(withMakePlan, {
        type: 'done',
        steps: REBUILT_STEPS,
        plan: { lines: ['Read live values'] },
      }).steps.map((s) => s.id),
    ).toEqual(['c1', 's1'])
    expect(
      applyEvent(withMakePlan, { type: 'done', steps: REBUILT_STEPS }).steps.map((s) => s.id),
    ).toEqual(['p0', 'c1', 's1'])
  })
})
