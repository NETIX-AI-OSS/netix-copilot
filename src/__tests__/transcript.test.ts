// Replaying stored AgenticMLRequest and ConversationTurn rows into CopilotTranscriptTurn[].

import { describe, expect, it } from 'vitest'

import { buildTraceTree } from '../runtime/trace-model'
import type { CopilotRunRow } from '../transport/transcript'
import {
  mapUsage,
  mergeSteps,
  readRunSummary,
  rebuildRun,
  transcriptFromRequest,
  turnFromRow,
} from '../transport/transcript'

const REQUEST_ROW: CopilotRunRow = {
  id: 101,
  status: 1,
  prompt_text: 'top 5 technicians last week',
  response_text: 'Ali closed the most.',
  created_on: '2026-08-20T10:00:00Z',
  messages: [
    { role: 'user', content: 'top 5 technicians last week' },
    { role: 'assistant', content: 'Ali closed the most.' },
  ],
  plan: [{ tool: 'sql_query', call_id: 'c1', status: 'completed', arguments: { limit: 5 } }],
  execution_log: [
    {
      tool: 'sql_query',
      call_id: 'c1',
      iteration: 0,
      arguments: { limit: 5 },
      output: { columns: ['technician', 'closed'], data: [{ technician: 'Ali', closed: 12 }] },
    },
  ],
  tools: ['sql_query'],
  execution_time: 4.25,
  chart_available: true,
  chart_config: { series: [{ type: 'bar' }] },
  usage: { calls: 2, prompt_tokens: 900, completion_tokens: 40, credits_remaining: 88 },
}

describe('transcriptFromRequest', () => {
  it('rebuilds prose, plan, deduplicated steps, chart, result table, timing and usage from one row', () => {
    const turns = transcriptFromRequest(REQUEST_ROW, '101')
    expect(turns).toHaveLength(1)
    expect(turns[0]?.prompt).toBe('top 5 technicians last week')
    expect(turns[0]?.run).toMatchObject({
      status: 'done',
      text: 'Ali closed the most.',
      hasPlan: true,
      tools: ['sql_query'],
      executionMs: 4250,
      usage: { calls: 2, tokensIn: 900, tokensOut: 40, creditsRemaining: 88 },
      charts: [{ option: { series: [{ type: 'bar' }] } }],
      resultData: { columns: ['technician', 'closed'], rows: [{ technician: 'Ali', closed: 12 }] },
    })
    expect(turns[0]?.run.steps.map((s) => s.id)).toEqual(['c1'])
  })

  it('pairs multi-turn messages, skips system/tool roles, and handles assistant-first or JSON/malformed messages', () => {
    expect(
      transcriptFromRequest(
        {
          ...REQUEST_ROW,
          messages: [
            { role: 'system', content: 'sys' },
            { role: 'user', content: 'first' },
            { role: 'tool', tool_call_id: 'c1', content: '{}' },
            { role: 'assistant', content: 'one' },
            { role: 'user', content: 'second' },
            { role: 'assistant', content: 'two' },
          ],
        },
        '101',
      ).map((t) => [t.prompt, t.run.text]),
    ).toEqual([
      ['first', 'one'],
      ['second', 'two'],
    ])

    expect(
      transcriptFromRequest(
        { ...REQUEST_ROW, messages: [{ role: 'assistant', content: 'briefing' }] },
        '101',
      )[0],
    ).toMatchObject({ prompt: '', run: { text: 'briefing' } })

    expect(
      transcriptFromRequest(
        { ...REQUEST_ROW, messages: JSON.stringify([{ role: 'user', content: 'stored' }]) },
        '101',
      )[0]?.prompt,
    ).toBe('stored')

    // Empty, malformed JSON or non-array messages fall back to prompt_text / response_text.
    for (const messages of [[], '{oops', 7]) {
      const turns = transcriptFromRequest({ ...REQUEST_ROW, messages }, '101')
      expect(turns).toHaveLength(1)
      expect(turns[0]?.prompt).toBe('top 5 technicians last week')
    }
  })

  it('maps stored statuses, errors, chart suppression, explicit result_data and missing timestamps', () => {
    expect(
      [0, 1, 2, 3, 4].map(
        (status) => transcriptFromRequest({ ...REQUEST_ROW, status }, '1')[0]?.run.status,
      ),
    ).toEqual(['queued', 'done', 'error', 'streaming', 'cancelled'])

    const errored = transcriptFromRequest(
      {
        ...REQUEST_ROW,
        status: 2,
        error: 'Budget exceeded.',
        chart_available: false,
        result_data: { columns: ['x'], data: [{ x: 9 }] },
        created_on: undefined,
        updated_on: undefined,
      },
      '101',
    )[0]
    expect(errored?.createdAt).toBeGreaterThan(0)
    expect(errored?.run).toMatchObject({
      status: 'error',
      error: { message: 'Budget exceeded.' },
      charts: [],
      resultData: { rows: [{ x: 9 }] },
    })
  })
})

describe('turnFromRow, mergeSteps and mapUsage', () => {
  it('rebuilds a ConversationTurn row with fallback id, merges step gaps and validates usage types', () => {
    const row: CopilotRunRow = {
      id: 9,
      status: 1,
      prompt_text: 'what is the status?',
      response_text: 'Open.',
      created_on: '2026-08-21T09:00:00Z',
      tools: ['work_order_retrieve'],
      execution_time: 1.5,
      model: 'gpt-4.1-mini',
      execution_log: [{ tool: 'work_order_retrieve', call_id: 'c9', arguments: { id: 55 } }],
    }
    expect(turnFromRow(row, '3', 0)).toMatchObject({
      id: '9',
      prompt: 'what is the status?',
      run: {
        text: 'Open.',
        tools: ['work_order_retrieve'],
        executionMs: 1500,
        model: 'gpt-4.1-mini',
      },
    })
    expect(turnFromRow({ ...row, id: undefined }, '3', 2).id).toBe('3-2')

    expect(
      mergeSteps([
        { id: 'c1', title: 'sql_query', status: 'pending', tool: 'sql_query' },
        { id: 'c1', title: 'sql_query', status: 'ok' },
      ]),
    ).toEqual([{ id: 'c1', title: 'sql_query', status: 'ok', tool: 'sql_query' }])

    expect(mapUsage(null)).toEqual({})
    expect(mapUsage(undefined)).toEqual({})
    expect(mapUsage({ calls: '2', credits_remaining: 'lots' })).toEqual({})
  })
})

const ORCHESTRATED_ROW: CopilotRunRow = {
  id: 44,
  status: 1,
  prompt_text: 'Summarise AHU-01',
  response_text: 'AHU-01 is healthy.',
  created_on: '2026-09-01T08:00:00Z',
  plan: [
    { tool: 'make_plan', call_id: 'p0', iteration: 0, status: 'completed', duration_ms: 12 },
    {
      tool: 'call_facilities_agent',
      call_id: 'a1',
      iteration: 0,
      status: 'completed',
      arguments: { task: 'Read live values for AHU-01' },
      duration_ms: 3200,
      started_at: 1000,
      finished_at: 4200,
    },
    {
      tool: 'call_work_orders_agent',
      call_id: 'a2',
      iteration: 0,
      status: 'completed',
      arguments: { task: 'List open work orders', feedback: 'Include PPM' },
    },
  ],
  execution_log: [
    {
      tool: 'make_plan',
      call_id: 'p0',
      output: { steps: ['Read live values', 'List open work orders'], reasoning: 'Two domains.' },
    },
    {
      tool: 'call_facilities_agent',
      call_id: 'a1',
      arguments: { task: 'Read live values for AHU-01' },
      output: {
        specialist: 'FacilitiesAgent',
        sub_execution_log: [
          {
            tool: 'realtime_data_retrieve',
            call_id: 's1',
            status: 'ok',
            arguments: { tag_ids: [1, 2] },
            output: { values: [18.2] },
            duration_ms: 210,
            started_at: 1100,
            finished_at: 1310,
          },
          { tool: 'alarm_log_list', call_id: 's2', status: 'error', output: { error: '502' } },
        ],
      },
    },
    {
      tool: 'call_work_orders_agent',
      call_id: 'a2',
      arguments: { task: 'List open work orders', feedback: 'Include PPM' },
      output: {
        specialist: 'WorkOrdersAgent',
        sub_execution_log: [{ tool: 'reactive_work_order_list', iteration: 0, status: 'ok' }],
      },
    },
  ],
  tools: ['call_facilities_agent', 'call_work_orders_agent'],
  execution_time: 6.5,
}

describe('rebuildRun', () => {
  it('rebuilds orchestrated plans, specialist lineage, synthetic child ids and matches summary/row replay', () => {
    const rebuilt = rebuildRun(ORCHESTRATED_ROW)
    expect(rebuilt.plan).toEqual({
      reasoning: 'Two domains.',
      lines: ['Read live values', 'List open work orders'],
    })
    expect(rebuilt.steps.some((s) => s.tool === 'make_plan')).toBe(false)

    const tree = buildTraceTree(rebuilt.steps)
    expect(tree.map((n) => n.step.id)).toEqual(['a1', 'a2'])
    expect(tree[0]?.step).toMatchObject({
      kind: 'agent',
      agent: 'FacilitiesAgent',
      task: 'Read live values for AHU-01',
      durationMs: 3200,
    })
    expect(tree[0]?.children.map((n) => [n.step.id, n.step.status])).toEqual([
      ['s1', 'ok'],
      ['s2', 'error'],
    ])
    expect(tree[0]?.children[0]?.step).toMatchObject({
      parentId: 'a1',
      depth: 1,
      argsSummary: 'tag_ids=[2]',
      output: { values: [18.2] },
    })
    expect(tree[1]?.step).toMatchObject({ feedback: 'Include PPM', agent: 'WorkOrdersAgent' })
    expect(tree[1]?.children[0]?.step).toMatchObject({ id: 'a2-0', parentId: 'a2' })

    expect(turnFromRow(ORCHESTRATED_ROW, '7', 0).run.steps).toEqual(rebuilt.steps)
    expect(transcriptFromRequest(ORCHESTRATED_ROW, '44')[0]?.run.steps).toEqual(rebuilt.steps)
    expect(readRunSummary(ORCHESTRATED_ROW)).toMatchObject({
      steps: rebuilt.steps,
      plan: rebuilt.plan,
    })
    expect(readRunSummary({ id: 1 }).steps).toBeUndefined()
  })

  it('handles failed specialists, free-string plans and direct-routed runs', () => {
    const failed = rebuildRun({
      plan: [
        {
          tool: 'call_work_orders_agent',
          call_id: 'a2',
          status: 'errored',
          detail: 'CAFM timed out',
          arguments: { task: 'List open work orders' },
        },
      ],
      execution_log: [
        { tool: 'call_work_orders_agent', call_id: 'a2', output: { error: 'CAFM timed out' } },
      ],
    })
    expect(failed.steps[0]).toMatchObject({
      kind: 'agent',
      status: 'error',
      detail: 'CAFM timed out',
      output: { error: 'CAFM timed out' },
    })
    expect(failed.steps[0]?.agent).toBeUndefined()

    expect(rebuildRun({ plan: ['Look it up', 'Answer'] })).toEqual({
      steps: [],
      plan: { lines: ['Look it up', 'Answer'] },
    })

    const directRow: CopilotRunRow = {
      plan: [
        {
          tool: 'call_facilities_agent',
          call_id: 'direct-facilities-9',
          status: 'completed',
          detail: 'deterministic single-domain route',
        },
      ],
      execution_log: [{ tool: 'realtime_data_retrieve', call_id: 'c1', output: {} }],
    }
    const direct = rebuildRun(directRow)
    expect(direct).toMatchObject({ route: 'direct', agent: 'facilities' })
    expect(direct.plan).toBeUndefined()
    expect(direct.steps.map((s) => [s.id, s.kind])).toEqual([['c1', 'tool']])
    expect(turnFromRow(directRow, '7', 0).run).toMatchObject({
      route: 'direct',
      agent: 'facilities',
    })
  })
})
