// Live ml-engine AgenticMLRequest contract: create/reply, snapshot polling diff, cursors and threads.

import { describe, expect, it, vi } from 'vitest'

import {
  AGENTIC_STATUS,
  AgenticTransport,
  decodeCursor,
  encodeCursor,
} from '../transport/agentic-transport'
import type { EnvelopedEvent } from '../types'
import { errorResponse, instantSleep, jsonResponse } from './helpers'

function transportWith(responses: Response[], overrides = {}) {
  const fetchImpl = vi.fn(async () => responses.shift() ?? jsonResponse({ status: 1 }))
  const transport = new AgenticTransport({
    baseUrl: 'https://ml.example.com',
    fetchImpl: fetchImpl as unknown as (input: string, init?: RequestInit) => Promise<Response>,
    getIdentity: () => ({ organizationId: 7, userId: 42 }),
    sleepImpl: instantSleep,
    ...overrides,
  })
  return { transport, fetchImpl }
}

async function collect(transport: AgenticTransport, turnId = '101'): Promise<EnvelopedEvent[]> {
  const events: EnvelopedEvent[] = []
  await transport.consumeRun({
    turnId,
    signal: new AbortController().signal,
    onEvent: (enveloped) => events.push(enveloped),
  })
  return events
}

describe('AgenticTransport.createTurn', () => {
  it('posts org/user, Idempotency-Key and Bearer auth on create, and routes follow-ups to /reply/', async () => {
    const { transport, fetchImpl } = transportWith(
      [jsonResponse({ id: 101, status: 0 }, 201), jsonResponse({}, 202)],
      { getAuthToken: () => 'tok-123' },
    )
    expect(await transport.createTurn({ prompt: 'why is AHU-1 offline?' })).toEqual({
      turnId: '101',
      threadId: '101',
    })
    const [createUrl, createInit] = fetchImpl.mock.calls[0] as [string, RequestInit]
    expect(createUrl).toBe('https://ml.example.com/api/agentic-ml-request/')
    expect(createInit.method).toBe('POST')
    expect((createInit.headers as Record<string, string>).Authorization).toBe('Bearer tok-123')
    expect((createInit.headers as Record<string, string>)['Idempotency-Key']).toMatch(/^nxcp-/)
    expect(JSON.parse(String(createInit.body))).toEqual({
      organization_id: 7,
      user_id: 42,
      prompt_text: 'why is AHU-1 offline?',
      model_tier: 'base',
      conversation_surface: 'web',
    })

    expect(
      await transport.createTurn({
        prompt: 'and the week before?',
        threadId: '55',
        idempotencyKey: 'nxcp-fixed',
      }),
    ).toEqual({ turnId: '55', threadId: '55' })
    const [replyUrl, replyInit] = fetchImpl.mock.calls[1] as [string, RequestInit]
    expect(replyUrl).toBe('https://ml.example.com/api/agentic-ml-request/55/reply/')
    expect((replyInit.headers as Record<string, string>)['Idempotency-Key']).toBe('nxcp-fixed')
    expect(JSON.parse(String(replyInit.body))).toEqual({
      message: 'and the week before?',
      model_tier: 'base',
    })
  })

  it('requires identity from provider or scope and rejects when both are absent', async () => {
    const { transport, fetchImpl } = transportWith([jsonResponse({ id: 9, status: 0 }, 201)], {
      getIdentity: () => undefined,
    })
    await expect(transport.createTurn({ prompt: 'x' })).rejects.toThrow(/organizationId and userId/)

    await transport.createTurn({ prompt: 'x', scope: { organization_id: 3, user_id: 4 } })
    expect(
      JSON.parse(String((fetchImpl.mock.calls[0] as [string, RequestInit])[1].body)),
    ).toMatchObject({ organization_id: 3, user_id: 4 })
  })
})

describe('AgenticTransport.consumeRun and cursors', () => {
  it('synthesizes events across polls, appending only new text/steps and carrying summary + usage', async () => {
    const log1 = [
      {
        tool: 'asset_get',
        call_id: 'c1',
        iteration: 0,
        arguments: { asset_id: 17, limit: 5 },
        output: { columns: ['technician', 'closed'], data: [{ technician: 'Ali', closed: 12 }] },
      },
    ]
    const log2 = [...log1, { tool: 'sql', call_id: 'c2', arguments: {} }]
    const { transport, fetchImpl } = transportWith([
      jsonResponse({ id: 101, status: AGENTIC_STATUS.PENDING }),
      jsonResponse({
        id: 101,
        status: AGENTIC_STATUS.PROCESSING,
        plan: [
          { tool: 'asset_get', call_id: 'p1', status: 'errored', detail: 'boom' },
          { tool: 'sql', call_id: 'p2', status: 'in_progress' },
        ],
        execution_log: log1,
        response_text: 'Hello',
      }),
      jsonResponse({
        id: 101,
        status: AGENTIC_STATUS.COMPLETED,
        plan: [{ tool: 'asset_get', call_id: 'p1', status: 'completed' }],
        execution_log: log2,
        response_text: 'Hello world',
        tools: ['sql_query'],
        execution_time: 4.25,
        chart_available: true,
        chart_config: { series: [{ type: 'line' }] },
        usage: {
          calls: 2,
          prompt_tokens: 900,
          completion_tokens: 40,
          cost_usd: 0.012,
          credits_remaining: 99,
        },
      }),
    ])

    const names: string[] = []
    const events: EnvelopedEvent[] = []
    await transport.consumeRun({
      turnId: '101',
      signal: new AbortController().signal,
      onEvent: (e) => events.push(e),
      onTransportChange: (n) => names.push(n),
    })

    expect(names).toEqual(['agentic'])
    expect(fetchImpl).toHaveBeenCalledTimes(3)
    expect(events.map((e) => e.event.type)).toEqual([
      'run_started',
      'queued',
      'plan',
      'step_result',
      'message_delta',
      'step_result',
      'message_delta',
      'chart',
      'usage',
      'done',
    ])
    expect(
      events
        .filter((e) => e.event.type === 'message_delta')
        .map((e) => (e.event.type === 'message_delta' ? e.event.text : '')),
    ).toEqual(['Hello', ' world'])
    const steps = events.filter((e) => e.event.type === 'step_result')
    expect(steps).toHaveLength(2)
    expect(steps[0]?.event.type === 'step_result' ? steps[0].event.step.argsSummary : '').toBe(
      'asset_id=17, limit=5',
    )
    const plan = events.find((e) => e.event.type === 'plan')
    expect(plan?.event.type === 'plan' ? plan.event.steps.map((s) => s.status) : []).toEqual([
      'error',
      'running',
    ])
    expect(events.find((e) => e.event.type === 'usage')?.event).toEqual({
      type: 'usage',
      usage: { calls: 2, tokensIn: 900, tokensOut: 40, costUsd: 0.012, creditsRemaining: 99 },
    })
    expect(events[events.length - 1]?.event).toMatchObject({
      type: 'done',
      tools: ['sql_query'],
      executionMs: 4250,
      resultData: { rows: [{ technician: 'Ali', closed: 12 }] },
    })
  })

  it('handles ERRORED (with summary), CANCELLED, empty chart_config and caller abort', async () => {
    const { transport: errored } = transportWith([
      jsonResponse({
        status: AGENTIC_STATUS.ERRORED,
        error: 'Monthly chat credit limit reached.',
        tools: ['sql_query'],
        execution_time: 2,
        chart_available: true,
        chart_config: {},
      }),
    ])
    const errEvents = await collect(errored)
    expect(errEvents.some((e) => e.event.type === 'chart')).toBe(false)
    expect(errEvents.find((e) => e.event.type === 'error')?.event).toMatchObject({
      error: { message: 'Monthly chat credit limit reached.' },
      tools: ['sql_query'],
      executionMs: 2000,
    })

    const { transport: cancelled } = transportWith([
      jsonResponse({ status: AGENTIC_STATUS.CANCELLED }),
    ])
    expect((await collect(cancelled)).some((e) => e.event.type === 'cancelled')).toBe(true)

    const controller = new AbortController()
    const abortFetch = vi.fn(async () => {
      controller.abort()
      return jsonResponse({ status: AGENTIC_STATUS.PROCESSING })
    })
    const abortable = new AgenticTransport({
      baseUrl: 'https://ml.example.com',
      fetchImpl: abortFetch as never,
      sleepImpl: instantSleep,
    })
    await abortable.consumeRun({ turnId: '1', signal: controller.signal, onEvent: () => undefined })
    expect(abortFetch).toHaveBeenCalledTimes(1)
  })

  it('round-trips cursors, falls back on invalid cursors and resumes without replaying prior text', async () => {
    const cursor = {
      textLength: 5,
      logCount: 0,
      planEmitted: false,
      chartEmitted: false,
      usageSignature: '{"calls":1}',
      runStarted: true,
      queuedEmitted: true,
    }
    expect(decodeCursor(encodeCursor(cursor))).toEqual(cursor)
    expect(decodeCursor('not-a-cursor')).toMatchObject({ textLength: 0, runStarted: false })
    expect(decodeCursor(undefined).logCount).toBe(0)

    const { transport } = transportWith([
      jsonResponse({ status: AGENTIC_STATUS.COMPLETED, response_text: 'Hello world' }),
    ])
    const events: EnvelopedEvent[] = []
    await transport.consumeRun({
      turnId: '1',
      signal: new AbortController().signal,
      onEvent: (entry) => events.push(entry),
      lastEventId: encodeCursor(cursor),
    })
    expect(
      events
        .filter((e) => e.event.type === 'message_delta')
        .map((e) => (e.event.type === 'message_delta' ? e.event.text : '')),
    ).toEqual([' world'])
    const delta = events.find((e) => e.event.type === 'message_delta')
    expect(decodeCursor(delta?.id).textLength).toBe('Hello world'.length)
    expect(events.some((e) => e.event.type === 'run_started')).toBe(false)
  })

  it('nests sub_execution_log under specialists and turns make_plan and string plans into plan lines', async () => {
    const { transport } = transportWith([
      jsonResponse({
        status: AGENTIC_STATUS.COMPLETED,
        plan: [
          { tool: 'make_plan', call_id: 'p0', status: 'completed' },
          {
            tool: 'call_facilities_agent',
            call_id: 'a1',
            status: 'completed',
            arguments: { task: 'Read AHU-01' },
          },
        ],
        execution_log: [
          {
            tool: 'make_plan',
            call_id: 'p0',
            output: { steps: ['Read AHU-01'], reasoning: 'One domain.' },
          },
          {
            tool: 'call_facilities_agent',
            call_id: 'a1',
            arguments: { task: 'Read AHU-01' },
            output: {
              specialist: 'FacilitiesAgent',
              sub_execution_log: [{ tool: 'realtime_data_retrieve', call_id: 's1', status: 'ok' }],
            },
          },
        ],
      }),
    ])
    const events = await collect(transport)
    const steps = events
      .filter((e) => e.event.type === 'step_result')
      .map((e) => (e.event.type === 'step_result' ? e.event.step : undefined))
    expect(steps.map((s) => [s?.id, s?.parentId])).toEqual([
      ['a1', undefined],
      ['s1', 'a1'],
    ])
    expect(steps.some((s) => s?.tool === 'make_plan')).toBe(false)
    expect(events.filter((e) => e.event.type === 'plan').map((e) => e.event)).toEqual([
      { type: 'plan', steps: [expect.objectContaining({ id: 'a1', kind: 'agent' })] },
      { type: 'plan', steps: [], lines: ['Read AHU-01'], reasoning: 'One domain.' },
    ])

    const { transport: freePlan } = transportWith([
      jsonResponse({ status: AGENTIC_STATUS.COMPLETED, plan: ['Look it up', 'Answer'] }),
    ])
    expect((await collect(freePlan)).find((e) => e.event.type === 'plan')?.event).toEqual({
      type: 'plan',
      steps: [],
      lines: ['Look it up', 'Answer'],
    })
  })
})

describe('AgenticTransport threads and unsupported operations', () => {
  it('lists and fetches threads, returns empty on 404, and propagates 500s', async () => {
    const { transport, fetchImpl } = transportWith([
      jsonResponse({
        results: [
          { id: 5, prompt_text: 'why is AHU-1 offline?', updated_on: '2026-08-20T10:00:00Z' },
        ],
      }),
      jsonResponse({
        id: 101,
        status: AGENTIC_STATUS.COMPLETED,
        prompt_text: 'top 5',
        response_text: 'Ali.',
        created_on: '2026-08-20T10:00:00Z',
        messages: [
          { role: 'user', content: 'top 5' },
          { role: 'assistant', content: 'Ali.' },
        ],
        chart_available: true,
        chart_config: { series: [{ type: 'bar' }] },
        tools: ['sql_query'],
      }),
      errorResponse(404),
      errorResponse(404),
      errorResponse(500, 'boom'),
    ])
    expect(await transport.listThreads()).toEqual([
      { id: '5', title: 'why is AHU-1 offline?', updatedAt: Date.parse('2026-08-20T10:00:00Z') },
    ])
    const turns = await transport.fetchThread('101')
    expect((fetchImpl.mock.calls[1] as [string])[0]).toBe(
      'https://ml.example.com/api/agentic-ml-request/101/',
    )
    expect(turns[0]).toMatchObject({ prompt: 'top 5', run: { text: 'Ali.', tools: ['sql_query'] } })
    expect(await transport.listThreads()).toEqual([])
    expect(await transport.fetchThread('4')).toEqual([])
    await expect(transport.listThreads()).rejects.toThrow(/status 500/)
  })

  it('lists only the configured surface, keeping rows that do not say which one they are', async () => {
    const rows = [
      { id: 1, prompt_text: 'web', conversation_surface: 'web' },
      { id: 2, prompt_text: 'embed', conversation_surface: 'embed' },
      { id: 3, prompt_text: 'unknown' },
    ]
    const ids = async (overrides = {}) =>
      (await transportWith([jsonResponse(rows)], overrides).transport.listThreads()).map(
        (thread) => thread.id,
      )
    expect(await ids({ conversationSurface: 'embed' })).toEqual(['2', '3'])
    expect(await ids()).toEqual(['1', '2', '3'])
  })

  it('rejects unsupported cancel/approval and exposes no thread mutations', async () => {
    const { transport, fetchImpl } = transportWith([])
    await expect(transport.cancelTurn('1')).rejects.toThrow(/cannot stop the server-side run/)
    await expect(transport.respondToApproval('9', 'call-1', true)).rejects.toThrow(
      /approvals need the streaming copilot contract/,
    )
    expect(fetchImpl).not.toHaveBeenCalled()
    expect(transport.updateThread).toBeUndefined()
    expect(transport.deleteThread).toBeUndefined()
  })
})
