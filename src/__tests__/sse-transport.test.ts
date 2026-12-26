import { describe, expect, it, vi } from 'vitest'

import { CopilotEngine } from '../runtime/engine'
import type { CopilotTransportConfig } from '../transport'
import { createTransport } from '../transport'
import { AgenticTransport } from '../transport/agentic-transport'
import { AutoTransport } from '../transport/auto-transport'
import { CopilotHttpError } from '../transport/http'
import { DEFAULT_SSE_ENDPOINTS, SseTransport } from '../transport/sse-transport'
import { StreamInterruptedError } from '../transport/types'
import type { EnvelopedEvent } from '../types'
import {
  errorResponse,
  frames,
  instantSleep,
  jsonResponse,
  sseResponse,
  stubTransport,
} from './helpers'

function sseTransport(responses: Response[], overrides = {}) {
  const fetchImpl = vi.fn(async () => responses.shift() ?? errorResponse(500))
  const transport = new SseTransport({
    baseUrl: 'https://ml.example.com',
    fetchImpl: fetchImpl as unknown as (input: string, init?: RequestInit) => Promise<Response>,
    sleepImpl: instantSleep,
    ...overrides,
  })
  return { transport, fetchImpl }
}

async function collect(transport: SseTransport, options = {}): Promise<EnvelopedEvent[]> {
  const events: EnvelopedEvent[] = []
  await transport.consumeRun({
    turnId: 't1',
    signal: new AbortController().signal,
    onEvent: (entry) => events.push(entry),
    ...options,
  })
  return events
}

function makeAuto(
  sseFetch: (url: string, init?: RequestInit) => Promise<Response>,
  agenticFetch: (url: string, init?: RequestInit) => Promise<Response> = async () =>
    jsonResponse({ id: 12, status: 0 }, 201),
) {
  const sseSpy = vi.fn(sseFetch)
  const agenticSpy = vi.fn(agenticFetch)
  const auto = new AutoTransport(
    new SseTransport({
      baseUrl: 'https://ml.example.com',
      fetchImpl: sseSpy as never,
      sleepImpl: instantSleep,
    }),
    new AgenticTransport({
      baseUrl: 'https://ml.example.com',
      fetchImpl: agenticSpy as never,
      getIdentity: () => ({ organizationId: 1, userId: 2 }),
      sleepImpl: instantSleep,
    }),
  )
  return { auto, sseSpy, agenticSpy }
}

const ORCHESTRATED_ROW = {
  id: 't1',
  status: 1,
  tools: ['call_facilities_agent', 'realtime_data_retrieve'],
  execution_time: 4,
  plan: [
    { tool: 'make_plan', call_id: 'p0', status: 'completed' },
    {
      tool: 'call_facilities_agent',
      call_id: 'c1',
      status: 'completed',
      arguments: { task: 'Read live values for AHU-01' },
      duration_ms: 3200,
    },
  ],
  execution_log: [
    {
      tool: 'make_plan',
      call_id: 'p0',
      output: { steps: ['Read live values for AHU-01'], reasoning: 'One domain.' },
    },
    {
      tool: 'call_facilities_agent',
      call_id: 'c1',
      arguments: { task: 'Read live values for AHU-01' },
      output: {
        specialist: 'FacilitiesAgent',
        response: 'Supply air is 18.2 C.',
        tools_used: ['realtime_data_retrieve'],
        sub_execution_log: [
          {
            tool: 'realtime_data_retrieve',
            call_id: 's1',
            status: 'ok',
            output: { values: [18.2] },
          },
        ],
      },
    },
  ],
}

// Contract guard: DRF routes carry trailing slashes; ASGI SSE path does not.
describe('DEFAULT_SSE_ENDPOINTS', () => {
  it('matches the routes ml-engine registers', () => {
    expect(DEFAULT_SSE_ENDPOINTS).toEqual({
      createTurn: '/api/copilot-turn/',
      streamTurn: '/api/copilot/turn/{turnId}/events',
      pollTurn: '/api/copilot-turn/{turnId}/',
      cancelTurn: '/api/copilot-turn/{turnId}/cancel/',
      approval: '/api/copilot-turn/{turnId}/steps/{stepId}/approval/',
      threads: '/api/copilot-conversation/',
      threadDetail: '/api/copilot-conversation/{threadId}/',
      threadTurns: '/api/copilot-turn/?conversation={threadId}',
    })
  })
})

describe('createTransport thread list filter', () => {
  async function listedUrl(config: Partial<CopilotTransportConfig>): Promise<string> {
    const fetchImpl = vi.fn(async () => jsonResponse([]))
    await createTransport({
      baseUrl: 'https://ml.example.com',
      fetchImpl: fetchImpl as never,
      ...config,
    }).listThreads()
    return (fetchImpl.mock.calls[0] as unknown as [string])[0]
  }

  it.each(['auto', 'sse'] as const)(
    'asks for the configured surface only, over %s',
    async (transport) => {
      expect(await listedUrl({ transport, conversationSurface: 'embed' })).toBe(
        'https://ml.example.com/api/copilot-conversation/?surface=embed',
      )
    },
  )

  it.each(['agentic', 'auto'] as const)(
    'filters the poll contract rows itself, over %s',
    async (transport) => {
      const created = jsonResponse({ id: 9 }, 201)
      const rows = [
        { id: 1, conversation_surface: 'web' },
        { id: 2, conversation_surface: 'embed' },
      ]
      // Only the poll contract is deployed, so 'auto' degrades on its first send.
      const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
        if (!url.includes('/api/agentic-ml-request/')) return errorResponse(404)
        return init?.method === 'POST' ? created : jsonResponse(rows)
      })
      const chosen = createTransport({
        baseUrl: 'https://ml.example.com',
        fetchImpl: fetchImpl as never,
        getIdentity: () => ({ organizationId: 7, userId: 42 }),
        transport,
        conversationSurface: 'embed',
      })
      await chosen.createTurn({ prompt: 'hi' })
      expect(chosen.name).toBe('agentic')
      expect((await chosen.listThreads()).map((thread) => thread.id)).toEqual(['2'])
    },
  )

  it('asks for every surface when none is configured', async () => {
    expect(await listedUrl({})).toBe('https://ml.example.com/api/copilot-conversation/')
  })
})

describe('SseTransport streaming and fallback', () => {
  it('reads an SSE stream with Accept, Bearer auth, optional Last-Event-ID and custom streamUrl', async () => {
    const { transport, fetchImpl } = sseTransport(
      [
        sseResponse(
          frames(
            { event: 'run_started', data: { turn_id: 't1', model: 'gpt' } },
            { event: 'message_delta', data: { text: 'hi' } },
            { event: 'done', data: { tools: ['sql'], execution_time: 1, result_data: { a: 1 } } },
          ),
        ),
        sseResponse(
          frames({
            event: 'done',
            data: { tools: ['sql'], execution_time: 1, result_data: { a: 1 } },
          }),
        ),
      ],
      { getAuthToken: () => 'tok' },
    )
    const events = await collect(transport)
    expect(events.map((e) => e.event.type)).toEqual(['run_started', 'message_delta', 'done'])
    const [url1, init1] = fetchImpl.mock.calls[0] as [string, RequestInit]
    expect(url1).toBe('https://ml.example.com/api/copilot/turn/t1/events')
    const h1 = init1.headers as Record<string, string>
    expect(h1.Accept).toBe('text/event-stream')
    expect(h1.Authorization).toBe('Bearer tok')
    expect(h1['Last-Event-ID']).toBeUndefined()

    await collect(transport, { lastEventId: 'e-42', streamUrl: '/custom/stream/' })
    const [url2, init2] = fetchImpl.mock.calls[1] as [string, RequestInit]
    expect(url2).toBe('https://ml.example.com/custom/stream/')
    expect((init2.headers as Record<string, string>)['Last-Event-ID']).toBe('e-42')
  })

  it('throws StreamInterruptedError carrying the last event id on premature close', async () => {
    const { transport } = sseTransport([
      sseResponse(frames({ event: 'message_delta', data: { text: 'partial' }, id: 'e-9' })),
    ])
    const caught = await collect(transport).catch((err: unknown) => err)
    expect(caught).toBeInstanceOf(StreamInterruptedError)
    expect((caught as StreamInterruptedError).lastEventId).toBe('e-9')
  })

  it('falls back to cursor or turn-detail polling on JSON/404, never forwarding Redis cursors, and propagates 500s', async () => {
    const jsonFallback = sseTransport([
      jsonResponse({ detail: 'not a stream' }),
      jsonResponse({ events: [{ event: 'done', id: '1' }], done: true }),
    ])
    expect((await collect(jsonFallback.transport)).map((e) => e.event.type)).toEqual(['done'])

    // An event page from a host's own route is read until its terminal event, over several rounds.
    const eventPages = sseTransport(
      [
        errorResponse(404),
        jsonResponse({ events: [{ event: 'message_delta', text: 'a', id: 'c1' }] }),
        jsonResponse({ events: [{ event: 'done', id: 'c2' }] }),
      ],
      { endpoints: { pollTurn: '/custom/events/{turnId}' } },
    )
    expect((await collect(eventPages.transport)).map((e) => e.event.type)).toEqual([
      'message_delta',
      'done',
    ])
    for (const call of eventPages.fetchImpl.mock.calls.slice(1)) {
      expect((call as unknown as [string])[0]).toBe('https://ml.example.com/custom/events/t1')
    }

    const detailFallback = sseTransport([
      errorResponse(404),
      jsonResponse({ id: 91, status: 3, response_text: 'partial' }),
      jsonResponse({ id: 91, status: 1, response_text: 'partial answer' }),
    ])
    const events = await collect(detailFallback.transport, { lastEventId: 'redis-event-3' })
    expect((detailFallback.fetchImpl.mock.calls[1] as [string])[0]).toBe(
      'https://ml.example.com/api/copilot-turn/t1/',
    )
    for (const call of detailFallback.fetchImpl.mock.calls.slice(1)) {
      expect((call as [string])[0]).not.toContain('after=')
    }
    expect(events.map((e) => e.event.type)).toEqual([
      'run_started',
      'message_delta',
      'message_delta',
      'done',
    ])

    // Restoring an active turn polls detail directly seeded from displayed text.
    const restored = sseTransport([
      jsonResponse({ id: 't1', status: 1, response_text: 'partial answer' }),
    ])
    const restoredEvents = await collect(restored.transport, {
      restoredState: {
        status: 'streaming',
        turnId: 't1',
        hasPlan: false,
        steps: [],
        text: 'partial',
        charts: [],
        offline: false,
      },
    })
    expect(restoredEvents.map((e) => e.event)).toEqual([
      expect.objectContaining({ type: 'message_delta', text: ' answer' }),
      expect.objectContaining({ type: 'done' }),
    ])

    const err = sseTransport([errorResponse(500, 'boom')])
    await expect(collect(err.transport)).rejects.toThrow(/status 500/)
  })

  it('enriches incomplete terminal done/error frames from stored turn without overwriting or failing on read-back error', async () => {
    const { transport, fetchImpl } = sseTransport([
      sseResponse(
        frames(
          { event: 'run_started', data: { turn_id: 't1' } },
          { event: 'message_delta', data: { text: 'Two open work orders.' } },
          { event: 'done', data: { status: 'completed', turn_id: 't1', execution_time: 2.5 } },
        ),
      ),
      jsonResponse({
        ...ORCHESTRATED_ROW,
        execution_log: [
          ...ORCHESTRATED_ROW.execution_log,
          {
            tool: 'work_order_retrieve',
            call_id: 'w1',
            output: { columns: ['id'], data: [{ id: 55 }] },
          },
        ],
      }),
    ])
    const events = await collect(transport)
    expect(events.filter((e) => e.event.type === 'done')).toHaveLength(1)
    expect((fetchImpl.mock.calls[1] as [string])[0]).toBe(
      'https://ml.example.com/api/copilot-turn/t1/',
    )
    const done = events[events.length - 1]?.event
    expect(done).toMatchObject({
      type: 'done',
      executionMs: 2500,
      tools: ['call_facilities_agent', 'realtime_data_retrieve'],
      plan: { lines: ['Read live values for AHU-01'], reasoning: 'One domain.' },
      resultData: { rows: [{ id: 55 }] },
    })

    // Error frame is enriched the same way.
    const errEnrich = sseTransport([
      sseResponse(frames({ event: 'error', data: { code: 'failed', detail: 'The run failed.' } })),
      jsonResponse({ id: 't1', status: 2, tools: ['call_facilities_agent'], execution_time: 1 }),
    ])
    expect((await collect(errEnrich.transport)).at(-1)?.event).toMatchObject({
      type: 'error',
      tools: ['call_facilities_agent'],
      executionMs: 1000,
    })

    // Already-complete frame skips the read-back entirely.
    const complete = sseTransport([
      sseResponse(
        frames({
          event: 'done',
          data: {
            turn_id: 't1',
            tools: ['from_wire'],
            execution_time: 9,
            result_data: { columns: ['a'], data: [{ a: 1 }] },
          },
        }),
      ),
    ])
    expect((await collect(complete.transport))[0]?.event).toMatchObject({
      tools: ['from_wire'],
      executionMs: 9000,
    })
    expect(complete.fetchImpl).toHaveBeenCalledTimes(1)

    // Read-back failure still lets the completed run finish.
    const failedRead = sseTransport([
      sseResponse(frames({ event: 'done', data: { turn_id: 't1', execution_time: 2 } })),
      errorResponse(500, 'boom'),
    ])
    expect((await collect(failedRead.transport))[0]?.event).toMatchObject({
      type: 'done',
      executionMs: 2000,
    })
  })
})

describe('SseTransport mutations and threads', () => {
  it('creates turns on /api/copilot-turn/, omits scope, sends Idempotency-Key and honours caller key', async () => {
    const { transport, fetchImpl } = sseTransport([
      jsonResponse(
        {
          turn_id: 91,
          conversation_id: 12,
          thread_id: 12,
          stream_url: '/api/copilot/turn/91/events',
        },
        201,
      ),
      jsonResponse({ turn_id: 'abc' }, 201),
    ])
    expect(
      await transport.createTurn({
        prompt: 'hi',
        threadId: '12',
        scope: { app: 'viz-ui', organization_id: 7 },
      }),
    ).toEqual({ turnId: '91', threadId: '12', streamUrl: '/api/copilot/turn/91/events' })

    const [url, init] = fetchImpl.mock.calls[0] as [string, RequestInit]
    expect(url).toBe('https://ml.example.com/api/copilot-turn/')
    expect(JSON.parse(String(init.body))).toEqual({ prompt: 'hi', thread_id: '12' })
    const key = (init.headers as Record<string, string>)['Idempotency-Key']
    expect(key).toMatch(/^nxcp-/)
    expect((key ?? '').length).toBeLessThanOrEqual(128)

    await transport.createTurn({ prompt: 'hi', idempotencyKey: 'nxcp-pinned' })
    expect(
      ((fetchImpl.mock.calls[1] as [string, RequestInit])[1].headers as Record<string, string>)[
        'Idempotency-Key'
      ],
    ).toBe('nxcp-pinned')
  })

  it.each([
    [true, 'approve'],
    [false, 'reject'],
  ])(
    'posts approval decision approved=%s to the step approval action',
    async (approved, decision) => {
      const { transport, fetchImpl } = sseTransport([jsonResponse({}, 200)])
      await transport.respondToApproval('t1', 's2', approved)
      const [url, init] = fetchImpl.mock.calls[0] as [string, RequestInit]
      expect(url).toBe('https://ml.example.com/api/copilot-turn/t1/steps/s2/approval/')
      expect(JSON.parse(String(init.body))).toEqual({ approved, decision })
    },
  )

  it('cancels on /cancel/ and surfaces cancel errors', async () => {
    const { transport, fetchImpl } = sseTransport([jsonResponse({}, 200), errorResponse(500)])
    await transport.cancelTurn('t1')
    expect((fetchImpl.mock.calls[0] as [string])[0]).toBe(
      'https://ml.example.com/api/copilot-turn/t1/cancel/',
    )
    await expect(transport.cancelTurn('t1')).rejects.toThrow(/status 500/)
  })

  it('lists, inspects access, fetches, patches and deletes conversations and maps 404 vs 500', async () => {
    const { transport, fetchImpl } = sseTransport([
      jsonResponse({
        results: [
          {
            id: 12,
            title: 'Why is AHU-1 offline?',
            is_pinned: true,
            surface: 'web',
            model_tier: 'high',
            read_only: true,
            created_on: '2026-08-19T09:00:00Z',
            last_activity_at: '2026-08-20T10:00:00Z',
          },
        ],
      }),
      jsonResponse({ id: 12, read_only: true }),
      jsonResponse({
        results: [
          {
            id: 9,
            status: 1,
            prompt_text: 'q',
            response_text: 'a',
            tools: ['work_order_retrieve'],
            execution_time: 1.5,
            chart_config: { series: [{ type: 'pie' }] },
          },
        ],
      }),
      jsonResponse([{ id: 1, prompt_text: 'x' }]),
      jsonResponse({ detail: 'nope' }),
      jsonResponse({ id: 12, title: 'Renamed', is_pinned: true }),
      jsonResponse({ id: 12, title: 'Kept' }),
      jsonResponse([]),
      { ok: true, status: 204, headers: new Headers(), body: null, text: async () => '' } as never,
      errorResponse(500, 'boom'),
      errorResponse(404),
      errorResponse(404),
      errorResponse(500, 'boom'),
      errorResponse(500, 'boom'),
    ])

    expect(await transport.listThreads()).toEqual([
      {
        id: '12',
        title: 'Why is AHU-1 offline?',
        updatedAt: Date.parse('2026-08-20T10:00:00Z'),
        modelTier: 'high',
        isPinned: true,
        surface: 'web',
        readOnly: true,
        createdAt: Date.parse('2026-08-19T09:00:00Z'),
      },
    ])
    await expect(transport.fetchThreadAccess('12')).resolves.toEqual({ readOnly: true })
    expect((await transport.fetchThread('3'))[0]).toMatchObject({
      prompt: 'q',
      run: { text: 'a', tools: ['work_order_retrieve'], executionMs: 1500 },
    })
    expect(await transport.fetchThread('3')).toHaveLength(1)
    expect(await transport.fetchThread('3')).toEqual([])

    expect(await transport.updateThread('12', { title: 'Renamed', isPinned: true })).toMatchObject({
      id: '12',
      title: 'Renamed',
      isPinned: true,
    })
    await transport.updateThread('12', { isPinned: false })
    expect(JSON.parse(String((fetchImpl.mock.calls[6] as [string, RequestInit])[1].body))).toEqual({
      is_pinned: false,
    })
    await expect(transport.updateThread('12', { title: 'x' })).rejects.toThrow(/unexpected payload/)

    await expect(transport.deleteThread('12')).resolves.toBeUndefined()
    await expect(transport.deleteThread('12')).rejects.toThrow(/status 500/)

    // 404 on thread routes means empty history; 500 still rejects.
    expect(await transport.listThreads()).toEqual([])
    expect(await transport.fetchThread('12')).toEqual([])
    await expect(transport.listThreads()).rejects.toThrow(/status 500/)
    await expect(transport.fetchThread('12')).rejects.toThrow(/status 500/)
  })
})

describe('AutoTransport', () => {
  it('defaults to streaming, sticks on sse once resolved, and delegates approvals', async () => {
    const { auto, sseSpy } = makeAuto(async () => jsonResponse({ turn_id: 't1' }, 201))
    expect(auto.name).toBe('sse')
    expect(auto.selected).toBeUndefined()

    await auto.createTurn({ prompt: 'x' })
    expect(auto.selected).toBe('sse')
    await auto.respondToApproval('t1', 's1', true)
    expect((sseSpy.mock.calls[1] as [string])[0]).toContain('/steps/s1/approval/')
  })

  it('degrades to agentic on corroborated missing route and remembers the choice', async () => {
    const { auto, sseSpy, agenticSpy } = makeAuto(async () => errorResponse(404))
    const first = await auto.createTurn({ prompt: 'one' })
    const second = await auto.createTurn({ prompt: 'two' })
    expect(first.turnId).toBe('12')
    expect(second.turnId).toBe('12')
    expect(auto.selected).toBe('agentic')
    // One create + one corroboration probe; second turn skips streaming completely.
    expect(sseSpy).toHaveBeenCalledTimes(2)
    expect(agenticSpy).toHaveBeenCalledTimes(2)
  })

  it('keeps streaming on DRF resource 404, deployed/403 probe, or 500, and handles consumeRun resolution/degradation', async () => {
    // DRF resource 404 settles without probing or degrading.
    const resource404 = makeAuto(async () =>
      errorResponse(404, JSON.stringify({ detail: 'No such thread.' })),
    )
    await expect(resource404.auto.createTurn({ prompt: 'x', threadId: '99' })).rejects.toThrow(
      /No such thread\./,
    )
    expect(resource404.auto.selected).toBeUndefined()
    expect(resource404.sseSpy).toHaveBeenCalledTimes(1)
    expect(resource404.agenticSpy).not.toHaveBeenCalled()

    // Bare 404 corroborated against /copilot-conversation/ returning 200 or 403 keeps streaming.
    for (const probeResp of [jsonResponse({ results: [] }), errorResponse(403, 'denied')]) {
      const corroborated = makeAuto(async (url) =>
        url.includes('copilot-conversation') ? probeResp : errorResponse(404),
      )
      await expect(corroborated.auto.createTurn({ prompt: 'x' })).rejects.toThrow(/status 404/)
      expect(corroborated.auto.selected).toBeUndefined()
      expect(corroborated.agenticSpy).not.toHaveBeenCalled()
    }

    // Real 500 propagates without degrading.
    const server500 = makeAuto(async () => errorResponse(500))
    await expect(server500.auto.createTurn({ prompt: 'x' })).rejects.toThrow(/status 500/)

    // consumeRun succeeds on streaming and pins sse.
    const okStream = makeAuto(async () => sseResponse(frames({ event: 'done', data: {} })))
    await okStream.auto.consumeRun({
      turnId: '1',
      signal: new AbortController().signal,
      onEvent: () => undefined,
    })
    expect(okStream.auto.selected).toBe('sse')

    // consumeRun degrades when route is missing (including when isDeployed throws), but not on DRF 404.
    const throwingProbe = stubTransport({
      consumeRun: async () => {
        throw new CopilotHttpError(404, '')
      },
      isDeployed: async () => {
        throw new Error('network down')
      },
    })
    const polling = new AgenticTransport({
      baseUrl: 'https://ml.example.com',
      fetchImpl: (async () => jsonResponse({ status: 1, response_text: 'answered' })) as never,
      sleepImpl: instantSleep,
    })
    const degraded = new AutoTransport(throwingProbe, polling)
    const seen: string[] = []
    await degraded.consumeRun({
      turnId: '1',
      signal: new AbortController().signal,
      onEvent: (e) => seen.push(e.event.type),
    })
    expect(degraded.selected).toBe('agentic')
    expect(seen).toContain('done')

    const resourceConsume = new AutoTransport(
      stubTransport({
        consumeRun: async () => {
          throw new CopilotHttpError(404, JSON.stringify({ detail: 'Not found.' }))
        },
        isDeployed: async () => true,
      }),
      polling,
    )
    await expect(
      resourceConsume.consumeRun({
        turnId: '1',
        signal: new AbortController().signal,
        onEvent: () => undefined,
      }),
    ).rejects.toThrow(/Not found\./)
    expect(resourceConsume.selected).toBeUndefined()
  })

  it('handles thread reads, thread access, housekeeping and bare transport fallbacks', async () => {
    const { auto, sseSpy, agenticSpy } = makeAuto(async (_url, init) => {
      if (init?.method === 'DELETE') {
        return {
          ok: true,
          status: 204,
          headers: new Headers(),
          body: null,
          text: async () => '',
        } as never
      }
      if (init?.method === 'PATCH') return jsonResponse({ id: 12, title: 'Renamed' })
      return jsonResponse({ results: [{ id: 4, prompt_text: 'earlier', status: 1 }] })
    })
    await auto.listThreads()
    await auto.fetchThread('4')
    expect(agenticSpy).not.toHaveBeenCalled()
    expect(await auto.updateThread('12', { title: 'Renamed' })).toMatchObject({ title: 'Renamed' })
    await expect(auto.deleteThread('12')).resolves.toBeUndefined()
    // Cancel before streaming is selected rejects via polling fallback.
    await expect(auto.cancelTurn('1')).rejects.toThrow(/cannot stop the server-side run/)
    expect(sseSpy).toHaveBeenCalledTimes(4)

    // Missing thread routes answer empty / writable without degrading.
    const missing = makeAuto(async () => errorResponse(404))
    expect(await missing.auto.listThreads()).toEqual([])
    expect(await missing.auto.fetchThread('12')).toEqual([])
    expect(await missing.auto.fetchThreadAccess('12')).toEqual({ readOnly: false })
    expect(missing.auto.selected).toBeUndefined()

    // Non-404 errors on thread reads / access propagate.
    const err = makeAuto(async () => errorResponse(500))
    await expect(err.auto.listThreads()).rejects.toThrow(/status 500/)
    await expect(err.auto.fetchThread('12')).rejects.toThrow(/status 500/)
    await expect(err.auto.fetchThreadAccess('12')).rejects.toThrow(/status 500/)

    // Bare transport without optional thread methods falls back cleanly and rejects mutations with 501.
    const bare = stubTransport({
      listThreads: async () => {
        throw new CopilotHttpError(404, '')
      },
    })
    const bareAuto = new AutoTransport(bare, bare)
    expect(await bareAuto.listThreads()).toEqual([])
    expect(await bareAuto.fetchThread('4')).toEqual([])
    expect(await bareAuto.fetchThreadAccess('4')).toEqual({ readOnly: false })
    await expect(bareAuto.updateThread('12', { title: 'x' })).rejects.toSatisfy(
      (error: unknown) => error instanceof CopilotHttpError && error.isRouteMissing,
    )
    await expect(bareAuto.deleteThread('12')).rejects.toBeInstanceOf(CopilotHttpError)
  })
})

describe('live streaming integration through CopilotEngine', () => {
  async function runStream(streamFrames: string[], readBack: unknown) {
    const responses = [
      jsonResponse(
        { turn_id: 't1', thread_id: '12', stream_url: '/api/copilot/turn/t1/events' },
        201,
      ),
      sseResponse(streamFrames),
      jsonResponse(readBack),
    ]
    const engine = new CopilotEngine({
      transport: new SseTransport({
        baseUrl: 'https://ml.example.com',
        fetchImpl: (async () => responses.shift() ?? errorResponse(500)) as never,
        sleepImpl: instantSleep,
      }),
      now: () => 777,
    })
    const snapshots: Array<ReturnType<typeof engine.getSnapshot>> = []
    engine.subscribe(() => snapshots.push(engine.getSnapshot()))
    await engine.send('Summarise AHU-01')
    await vi.waitFor(() => expect(engine.activeRun?.status).toBe('done'))
    const run = engine.activeRun!
    engine.dispose()
    return { run, snapshots }
  }

  it('nests a tagged stream live without emptying the panel or marking rebuilt', async () => {
    const { run, snapshots } = await runStream(
      frames(
        { event: 'run_started', data: { turn_id: 't1', route: 'orchestrator', started_at: 1000 } },
        {
          event: 'plan',
          data: { steps: ['Read live values for AHU-01'], reasoning: 'One domain.' },
        },
        { event: 'step_started', data: { tool: 'call_facilities_agent', call_id: 'c1' } },
        {
          event: 'agent_started',
          data: {
            agent: 'FacilitiesAgent',
            call_id: 'c1',
            task: 'Read live values for AHU-01',
            started_at: 1000,
          },
        },
        {
          event: 'step_started',
          data: {
            tool: 'realtime_data_retrieve',
            call_id: 's1',
            agent: 'FacilitiesAgent',
            parent_call_id: 'c1',
            depth: 1,
          },
        },
        {
          event: 'step_result',
          data: {
            tool: 'realtime_data_retrieve',
            call_id: 's1',
            status: 'completed',
            agent: 'FacilitiesAgent',
            parent_call_id: 'c1',
            depth: 1,
            duration_ms: 210,
          },
        },
        {
          event: 'agent_finished',
          data: { agent: 'FacilitiesAgent', call_id: 'c1', status: 'completed', duration_ms: 3200 },
        },
        {
          event: 'step_result',
          data: { tool: 'call_facilities_agent', call_id: 'c1', status: 'completed' },
        },
        { event: 'message_delta', data: { text: 'AHU-01 is healthy.' } },
        { event: 'done', data: { status: 'completed', turn_id: 't1', execution_time: 4 } },
      ),
      {
        ...ORCHESTRATED_ROW,
        execution_log: [
          ...ORCHESTRATED_ROW.execution_log,
          {
            tool: 'work_order_retrieve',
            call_id: 'w1',
            output: { columns: ['id'], data: [{ id: 55 }] },
          },
        ],
      },
    )
    expect(snapshots.every((s) => s.turns.length === 1)).toBe(true)
    const midway = snapshots
      .map((s) => s.turns[0]?.run)
      .find((r) => r?.steps.some((step) => step.id === 's1'))
    expect(midway?.steps.find((s) => s.id === 's1')?.parentId).toBe('c1')
    expect(run).toMatchObject({
      route: 'orchestrator',
      startedAt: 1000,
      hasPlan: true,
      executionMs: 4000,
      tools: ['call_facilities_agent', 'realtime_data_retrieve'],
      resultData: { rows: [{ id: 55 }] },
    })
  })

  it('renders an untagged stream flat while live, then nests from the terminal read-back', async () => {
    const { run, snapshots } = await runStream(
      frames(
        { event: 'run_started', data: { turn_id: 't1' } },
        { event: 'step_started', data: { tool: 'call_facilities_agent', call_id: 'c1' } },
        { event: 'step_started', data: { tool: 'realtime_data_retrieve', call_id: 's1' } },
        {
          event: 'step_result',
          data: { tool: 'realtime_data_retrieve', call_id: 's1', status: 'completed' },
        },
        {
          event: 'step_result',
          data: { tool: 'call_facilities_agent', call_id: 'c1', status: 'completed' },
        },
        { event: 'message_delta', data: { text: 'AHU-01 is healthy.' } },
        { event: 'done', data: { status: 'completed', turn_id: 't1', execution_time: 4 } },
      ),
      ORCHESTRATED_ROW,
    )
    const flat = snapshots
      .map((s) => s.turns[0]?.run)
      .find((r) => r !== undefined && r.text !== '' && r.status === 'streaming')
    expect(flat?.steps.every((s) => s.parentId === undefined)).toBe(true)
    expect(run.startedAt).toBe(777)
    expect(run.rebuilt).toBeUndefined()
    expect(run.steps.map((s) => [s.id, s.parentId])).toEqual([
      ['c1', undefined],
      ['s1', 'c1'],
    ])
    expect(run.plan?.lines).toEqual(['Read live values for AHU-01'])
  })
})

describe('createTransport', () => {
  it('returns AutoTransport by default, respects explicit pins, and forwards transport options', () => {
    expect(createTransport({ baseUrl: 'https://x' })).toBeInstanceOf(AutoTransport)
    expect(
      createTransport({
        baseUrl: 'https://x',
        transport: 'sse',
        getAuthToken: () => 'tok',
        headers: { 'X-Tenant': '1' },
        sseEndpoints: { createTurn: '/custom/' },
        pollIntervalMs: 100,
        sleepImpl: instantSleep,
      }),
    ).toBeInstanceOf(SseTransport)
    expect(
      createTransport({
        baseUrl: 'https://x',
        transport: 'agentic',
        fetchImpl: vi.fn() as never,
        agenticEndpoints: { create: '/custom/' },
        getIdentity: () => ({ organizationId: 1, userId: 2 }),
        maxTokens: 1000,
        pollIntervalMs: 100,
        maxPollIntervalMs: 500,
        sleepImpl: instantSleep,
      }),
    ).toBeInstanceOf(AgenticTransport)
  })
})
