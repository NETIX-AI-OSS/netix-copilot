import { beforeEach, describe, expect, it } from 'vitest'

import { decodeFrame, decodePolledEvent, resetSyntheticStepCounter } from '../transport/decode'
import { logSteps } from '../transport/transcript'

const frame = (event: string, data: unknown, id?: string) => ({
  event,
  data: JSON.stringify(data),
  ...(id === undefined ? {} : { id }),
})

describe('decodeFrame', () => {
  beforeEach(() => resetSyntheticStepCounter())

  it.each<[string, unknown, unknown]>([
    [
      'run_started',
      {
        turn_id: 't1',
        model: 'gpt',
        credits_remaining: 9,
        route: 'direct',
        agent: 'FacilitiesAgent',
        started_at: 1725000000000,
      },
      {
        type: 'run_started',
        turnId: 't1',
        model: 'gpt',
        creditsRemaining: 9,
        route: 'direct',
        agent: 'FacilitiesAgent',
        startedAt: 1725000000000,
      },
    ],
    [
      'run_started',
      { turnId: 't1', creditsRemaining: 3, route: 'magic' },
      { type: 'run_started', turnId: 't1', creditsRemaining: 3 },
    ],
    ['queued', { position: 4 }, { type: 'queued', position: 4 }],
    ['plan', {}, { type: 'plan', steps: [] }],
    [
      'plan',
      { steps: [{ id: 's1', title: 'Look up asset', tool: 'asset_get' }, 'and then summarise'] },
      {
        type: 'plan',
        steps: [{ id: 's1', title: 'Look up asset', status: 'pending', tool: 'asset_get' }],
        lines: ['and then summarise'],
      },
    ],
    [
      'plan',
      { steps: ['Read live values', 'List open work orders'], reasoning: 'Two domains.' },
      {
        type: 'plan',
        steps: [],
        lines: ['Read live values', 'List open work orders'],
        reasoning: 'Two domains.',
      },
    ],
    [
      'agent_started',
      {
        agent: 'FacilitiesAgent',
        call_id: 'c1',
        parent_call_id: 'c0',
        task: 'Read live values',
        feedback: 'Include alarms',
        started_at: 1000,
      },
      {
        type: 'agent_started',
        agent: 'FacilitiesAgent',
        callId: 'c1',
        parentId: 'c0',
        task: 'Read live values',
        feedback: 'Include alarms',
        startedAt: 1000,
      },
    ],
    [
      'agent_started',
      { agent: 'AssetAgent', callId: 'c2', task: 'List', startedAt: 5 },
      { type: 'agent_started', agent: 'AssetAgent', callId: 'c2', task: 'List', startedAt: 5 },
    ],
    [
      'agent_finished',
      {
        agent: 'FacilitiesAgent',
        call_id: 'c1',
        status: 'completed',
        duration_ms: 3200,
        tools_used: ['realtime_data_retrieve'],
        response_chars: 412,
        chart_available: true,
        finished_at: 4200,
      },
      {
        type: 'agent_finished',
        agent: 'FacilitiesAgent',
        callId: 'c1',
        status: 'ok',
        durationMs: 3200,
        finishedAt: 4200,
      },
    ],
    [
      'agent_finished',
      { agent: 'FacilitiesAgent', callId: 'c1', status: 'errored' },
      { type: 'agent_finished', agent: 'FacilitiesAgent', callId: 'c1', status: 'error' },
    ],
    [
      'chart',
      { option: { series: [] }, title: 'Load' },
      { type: 'chart', option: { series: [] }, title: 'Load' },
    ],
    [
      'chart',
      { chart_config: { series: [{ type: 'bar' }] } },
      { type: 'chart', option: { series: [{ type: 'bar' }] } },
    ],
    [
      'usage',
      {
        calls: 2,
        prompt_tokens: 900,
        completion_tokens: 40,
        cost_usd: 0.012,
        credits_remaining: 88,
        context_window: 200000,
      },
      {
        type: 'usage',
        usage: {
          calls: 2,
          tokensIn: 900,
          tokensOut: 40,
          costUsd: 0.012,
          creditsRemaining: 88,
          contextWindow: 200000,
        },
      },
    ],
    ['usage', { prompt_tokens: 10, context_window: 0 }, { type: 'usage', usage: { tokensIn: 10 } }],
    [
      'usage',
      { usage: { tokens_in: 1, tokens_out: 2 } },
      { type: 'usage', usage: { tokensIn: 1, tokensOut: 2 } },
    ],
    ['cancelled', { reason: 'user' }, { type: 'cancelled', reason: 'user' }],
    ['done', { turn_id: 't1', tools: [] }, { type: 'done', turnId: 't1' }],
    [
      'done',
      { tools: 'sql', execution_ms: 40, execution_time: 9 },
      { type: 'done', executionMs: 40 },
    ],
    [
      'error',
      {
        code: 'budget',
        detail: 'Out of credit.',
        cause: 'budget',
        execution_time: 2,
        tools: ['sql'],
      },
      {
        type: 'error',
        error: { message: 'Out of credit.', code: 'budget', cause: 'budget' },
        executionMs: 2000,
        tools: ['sql'],
      },
    ],
    ['error', { detail: 'x', cause: 'cosmic rays' }, { type: 'error', error: { message: 'x' } }],
    ['error', {}, { type: 'error', error: { message: 'The copilot run failed.' } }],
  ])('decodes %s (%j)', (event, data, expected) => {
    expect(decodeFrame(frame(event, data))?.event).toEqual(expected)
  })

  it.each<[string, unknown]>([
    ['run_started', { model: 'gpt' }],
    ['agent_started', { call_id: 'c1' }],
    ['agent_finished', { agent: 'AssetAgent' }],
    ['chart', { title: 'nothing' }],
    ['heartbeat', {}],
  ])('drops invalid or unknown %s frame (%j)', (event, data) => {
    expect(decodeFrame(frame(event, data))).toBeNull()
  })

  it('decodes step_started and step_result ids, kinds, status aliases, arguments, timing and lineage', () => {
    // Prefer call_id over generic id so started and result collapse into one step.
    expect(
      decodeFrame(frame('step_started', { tool: 'sql', call_id: 'call-1', id: 'evt-77' }))?.event,
    ).toMatchObject({
      type: 'step_started',
      step: { id: 'call-1', status: 'running', kind: 'tool' },
    })
    expect(
      decodeFrame(
        frame('step_result', {
          tool: 'realtime_data_retrieve',
          call_id: 's1',
          status: 'completed',
          agent: 'FacilitiesAgent',
          parent_call_id: 'c1',
          depth: 1,
          started_at: 1100,
          finished_at: 1310,
          duration_ms: 210,
          duration: 9,
          arguments: { asset_id: 17, tags: [1, 2], nested: {} },
        }),
      )?.event,
    ).toMatchObject({
      type: 'step_result',
      step: {
        id: 's1',
        status: 'ok',
        kind: 'tool',
        agent: 'FacilitiesAgent',
        parentId: 'c1',
        depth: 1,
        startedAt: 1100,
        finishedAt: 1310,
        durationMs: 210,
        argsSummary: 'asset_id=17, tags=[2], nested={…}',
        arguments: { asset_id: 17, tags: [1, 2], nested: {} },
      },
    })

    // A live step and the same step restored from history cut a long argument at the same place.
    const args = { query: 'x'.repeat(300) }
    const live = decodeFrame(frame('step_result', { call_id: 'q1', tool: 'sql', arguments: args }))
    const restored = logSteps({ call_id: 'q1', tool: 'sql', arguments: args }, 0)[0]
    expect(restored?.argsSummary).toHaveLength(158)
    expect(live?.event).toMatchObject({ step: { argsSummary: restored?.argsSummary } })

    // Nested step wrapper, call_*_agent kind tagging, duration seconds conversion, approval expiry.
    expect(
      decodeFrame(frame('step_result', { call_id: 'call-9', step: { tool: 'sql' } }))?.event,
    ).toMatchObject({ step: { id: 'call-9', status: 'ok' } })
    expect(
      decodeFrame(frame('step_result', { call_id: 'c-dur', tool: 'sql', duration: 1.25 }))?.event,
    ).toMatchObject({ step: { durationMs: 1250 } })
    expect(
      decodeFrame(
        frame('step_started', {
          tool: 'call_facilities_agent',
          call_id: 'c1',
          status: 'awaiting_approval',
          arguments: '{"asset_id": 5}',
          expires_at: 1725000300000,
        }),
      )?.event,
    ).toMatchObject({
      step: {
        id: 'c1',
        kind: 'agent',
        status: 'awaiting_approval',
        argsSummary: '{"asset_id": 5}',
        expiresAt: 1725000300000,
      },
    })
    expect(
      decodeFrame(frame('step_result', { call_id: 'c1', tool: 'sql', status: 'errored' }))?.event,
    ).toMatchObject({ step: { status: 'error' } })
    expect(
      decodeFrame(
        frame('step_result', {
          call_id: 'c1',
          tool: 'sql',
          status: 'rejected',
          detail: 'declined',
        }),
      )?.event,
    ).toMatchObject({ step: { status: 'rejected', detail: 'declined' } })

    // Synthetic ids increment only when the backend supplies none.
    expect(decodeFrame(frame('step_result', { tool: 'sql' }))?.event).toMatchObject({
      step: { id: 'step-1' },
    })
    const planned = decodeFrame(frame('plan', { steps: [{ title: 'A' }, { title: 'B' }] }))
    expect(planned?.event.type === 'plan' ? planned.event.steps.map((s) => s.id) : []).toEqual([
      'step-2',
      'step-3',
    ])
  })

  it('decodes message_delta aliases, done summaries, generic/wrapped envelopes, empty/bad JSON and frame ids', () => {
    for (const key of ['text', 'delta', 'content', 'chunk', 'token']) {
      expect(decodeFrame(frame('message_delta', { [key]: 'x' }))?.event).toEqual({
        type: 'message_delta',
        text: 'x',
      })
    }
    expect(decodeFrame(frame('message_delta', { text: '' }))?.event).toEqual({
      type: 'message_delta',
      text: '',
    })

    const done = decodeFrame(
      frame(
        'done',
        {
          turn_id: 't1',
          execution_time: 4.25,
          tools: ['sql_query'],
          result_data: { columns: ['a'], data: [{ a: 1 }] },
        },
        'e-12',
      ),
    )
    expect(done?.id).toBe('e-12')
    expect(done?.event).toMatchObject({
      type: 'done',
      turnId: 't1',
      executionMs: 4250,
      tools: ['sql_query'],
      resultData: { rows: [{ a: 1 }] },
    })

    expect(
      decodeFrame({ event: 'message', data: JSON.stringify({ type: 'done' }) })?.event,
    ).toEqual({ type: 'done' })
    expect(
      decodeFrame({
        event: 'message_delta',
        data: JSON.stringify({ type: 'message_delta', data: { text: 'inner' } }),
      })?.event,
    ).toEqual({ type: 'message_delta', text: 'inner' })
    expect(decodeFrame({ event: 'cancelled', data: '' })?.event).toEqual({ type: 'cancelled' })
    expect(decodeFrame({ event: 'done', data: '{not json' })).toBeNull()
  })
})

describe('decodePolledEvent', () => {
  it('decodes { event } and { type, cursor } rows and rejects non-objects', () => {
    expect(decodePolledEvent({ event: 'message_delta', text: 'hi', id: '3' })).toEqual({
      event: { type: 'message_delta', text: 'hi' },
      id: '3',
    })
    expect(decodePolledEvent({ type: 'done', cursor: 'c9' })?.id).toBe('c9')
    expect(decodePolledEvent('nope')).toBeNull()
  })
})
