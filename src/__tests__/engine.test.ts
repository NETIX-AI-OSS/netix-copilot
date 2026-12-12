import { act, renderHook } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

import { useCopilotEngine, useCopilotThreadActions } from '../adapters/context'
import type { CopilotEngineState, OnlineSource } from '../runtime/engine'
import { browserOnlineSource, CopilotEngine } from '../runtime/engine'
import { initialRunState } from '../runtime/run-store'
import type {
  ConsumeRunOptions,
  CopilotTranscriptTurn,
  CopilotTransport,
  CreatedTurn,
  ThreadPatch,
} from '../transport/types'
import { StreamInterruptedError } from '../transport/types'
import type { CopilotThread, EnvelopedEvent, SendTurnInput } from '../types'
import { copilotWrapper } from './helpers'

class FakeTransport implements CopilotTransport {
  readonly name = 'sse' as const
  createCalls: SendTurnInput[] = []
  consumeCalls: ConsumeRunOptions[] = []
  cancelled: string[] = []
  cancelError: unknown
  cancelGate: Promise<void> | undefined
  createResult: CreatedTurn = { turnId: 't1', threadId: 'th1' }
  createError: unknown
  createGate: Promise<void> | undefined
  thread: CopilotTranscriptTurn[] = []
  fetchCalls: string[] = []
  threadError: Error | undefined
  readOnly = false
  threads: CopilotThread[] = []
  updated: Array<[string, ThreadPatch]> = []
  updateError: Error | undefined
  deleted: string[] = []
  deleteError: Error | undefined
  private pending: Array<{ resolve: () => void; reject: (error: unknown) => void }> = []

  async createTurn(input: SendTurnInput): Promise<CreatedTurn> {
    this.createCalls.push(input)
    await this.createGate
    if (this.createError !== undefined) throw this.createError
    return this.createResult
  }

  consumeRun(options: ConsumeRunOptions): Promise<void> {
    this.consumeCalls.push(options)
    return new Promise<void>((resolve, reject) => {
      this.pending.push({ resolve, reject })
      options.signal.addEventListener('abort', () => resolve(), { once: true })
    })
  }

  async cancelTurn(turnId: string): Promise<void> {
    this.cancelled.push(turnId)
    await this.cancelGate
    if (this.cancelError !== undefined) throw this.cancelError
  }

  async respondToApproval(): Promise<void> {
    return Promise.resolve()
  }

  async listThreads() {
    return this.threads
  }

  fetchThread = async (threadId: string): Promise<CopilotTranscriptTurn[]> => {
    this.fetchCalls.push(threadId)
    if (this.threadError) throw this.threadError
    return this.thread
  }

  fetchThreadAccess = async (): Promise<{ readOnly: boolean }> => ({
    readOnly: this.readOnly,
  })

  updateThread = async (threadId: string, patch: ThreadPatch): Promise<CopilotThread> => {
    this.updated.push([threadId, patch])
    if (this.updateError) throw this.updateError
    const current = this.threads.find((thread) => thread.id === threadId)
    return { id: threadId, title: 'unknown', updatedAt: 0, ...current, ...patch, updatedAt: 99 }
  }

  deleteThread = async (threadId: string): Promise<void> => {
    this.deleted.push(threadId)
    if (this.deleteError) throw this.deleteError
  }

  emit(enveloped: EnvelopedEvent, index = this.consumeCalls.length - 1): void {
    this.consumeCalls[index]?.onEvent(enveloped)
  }

  finish(index = this.pending.length - 1): void {
    this.pending[index]?.resolve()
  }

  fail(error: unknown, index = this.pending.length - 1): void {
    this.pending[index]?.reject(error)
  }
}

class FakeOnline implements OnlineSource {
  private online = true
  private listeners = new Set<(online: boolean) => void>()

  isOnline(): boolean {
    return this.online
  }

  subscribe(listener: (online: boolean) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  set(online: boolean): void {
    this.online = online
    for (const listener of this.listeners) listener(online)
  }
}

function makeEngine(overrides = {}) {
  const transport = new FakeTransport()
  const online = new FakeOnline()
  const engine = new CopilotEngine({
    transport,
    onlineSource: online,
    teardownGraceMs: 10,
    resumeDelayMs: 0,
    ...overrides,
  })
  return { engine, transport, online }
}

const flush = async () => {
  for (let i = 0; i < 4; i += 1) await Promise.resolve()
}

describe('CopilotEngine core lifecycle, state and idempotency', () => {
  it('opens no connection when idle or retained/released, ignores blank sends, and serializes runs', async () => {
    const { engine, transport } = makeEngine()
    engine.retain()
    engine.retain()
    engine.release()
    engine.release()
    await engine.send('   ')
    expect(transport.createCalls).toHaveLength(0)
    expect(transport.consumeCalls).toHaveLength(0)

    const seen: CopilotEngineState[] = []
    const unsub = engine.subscribe(() => seen.push(engine.getSnapshot()))
    const pending = engine.send('one')
    // Prompt is recorded immediately before create resolves.
    expect(engine.getSnapshot().turns[0]?.prompt).toBe('one')
    await pending

    transport.emit({ event: { type: 'run_started', turnId: 't1' } })
    transport.consumeCalls[0]?.onTransportChange?.('agentic')
    transport.emit({ event: { type: 'message_delta', text: 'hi' } })
    // Refuses concurrent send while streaming.
    await engine.send('ignored')
    expect(transport.createCalls).toHaveLength(1)
    expect(engine.getSnapshot()).toMatchObject({ threadId: 'th1', transport: 'agentic' })
    expect(engine.getSnapshot().turns[0]?.run.text).toBe('hi')
    expect(seen.length).toBeGreaterThan(1)

    // Unsubscribe stops notifications.
    unsub()
    const countBefore = seen.length
    transport.emit({ event: { type: 'done' } })
    transport.finish()
    await flush()
    expect(seen.length).toBe(countBefore)

    // Follow-up continues thread with a distinct idempotency key.
    await engine.send('two')
    expect(transport.createCalls).toHaveLength(2)
    expect(transport.createCalls[1]?.threadId).toBe('th1')
    const [k1, k2] = transport.createCalls.map((c) => c.idempotencyKey)
    expect(k1).toMatch(/^nxcp-/)
    expect((k1 ?? '').length).toBeLessThanOrEqual(128)
    expect(k1).not.toBe(k2)
  })

  it('handles create errors (Error and non-Error), wire vs display text, thread switching and disposal', async () => {
    const { engine, transport } = makeEngine()
    transport.createError = 'non-error failure'
    await engine.send('hello')
    expect(engine.getSnapshot().turns[0]?.run).toMatchObject({
      status: 'error',
      error: { message: 'The copilot request failed.' },
    })
    expect(transport.consumeCalls).toHaveLength(0)

    transport.createError = undefined
    engine.startNewThread()
    expect(engine.getSnapshot().turns).toEqual([])
    expect(engine.getSnapshot().threadId).toBeUndefined()

    await engine.send('what is the status?', undefined, {
      wireText: 'what is the status? WORK_ORDER_ID: 4242',
    })
    expect(transport.createCalls[1]?.prompt).toBe('what is the status? WORK_ORDER_ID: 4242')
    expect(engine.getSnapshot().turns[0]).toMatchObject({
      prompt: 'what is the status?',
      wirePrompt: 'what is the status? WORK_ORDER_ID: 4242',
    })

    transport.emit({ event: { type: 'done' } })
    transport.finish()
    await flush()

    await engine.send('same', undefined, { wireText: '  same  ' })
    expect(engine.getSnapshot().turns[1]?.wirePrompt).toBeUndefined()
    transport.emit({ event: { type: 'done' } })
    transport.finish()
    await flush()

    await engine.send('typed', undefined, { wireText: '   ' })
    expect(transport.createCalls[3]?.prompt).toBe('typed')

    engine.selectThread('other')
    expect(engine.getSnapshot()).toMatchObject({ threadId: 'other', turns: [] })

    const listener = vi.fn()
    engine.subscribe(listener)
    engine.dispose()
    listener.mockClear()
    engine.dispose()
    expect(listener).not.toHaveBeenCalled()
  })

  it('manages model tiers, run clock fallback and context chip toggle', async () => {
    const { engine, transport } = makeEngine({ conversationSurface: 'embed', now: () => 12345 })
    engine.setModelTier('max')
    transport.createError = new Error('offline')
    await engine.send('fail first')
    expect(engine.getSnapshot().modelTierLocked).toBe(false)

    transport.createError = undefined
    engine.setModelTier('high')
    await engine.send('build it')
    expect(transport.createCalls[1]).toMatchObject({ modelTier: 'high', surface: 'embed' })
    expect(engine.getSnapshot()).toMatchObject({ modelTier: 'high', modelTierLocked: true })
    engine.setModelTier('max')
    expect(engine.getSnapshot().modelTier).toBe('high')

    transport.emit({ event: { type: 'run_started', turnId: 't1' } })
    expect(engine.getSnapshot().turns[1]?.run.startedAt).toBe(12345)
    transport.emit({ event: { type: 'run_started', turnId: 't1', startedAt: 1000 } })
    expect(engine.getSnapshot().turns[1]?.run.startedAt).toBe(1000)

    // Restored thread tier locks to thread tier; startNewThread resets to Base.
    transport.thread = [
      {
        id: 'turn-1',
        prompt: 'hello',
        createdAt: 1,
        run: { ...initialRunState(), status: 'done', modelTier: 'max' },
      },
    ]
    await engine.loadThread('thread-1')
    expect(engine.getSnapshot()).toMatchObject({ modelTier: 'max', modelTierLocked: true })
    engine.startNewThread()
    expect(engine.getSnapshot()).toMatchObject({ modelTier: 'base', modelTierLocked: false })

    const listener = vi.fn()
    engine.subscribe(listener)
    engine.setContextEnabled(true)
    expect(listener).not.toHaveBeenCalled()
    engine.setContextEnabled(false)
    expect(engine.getSnapshot().contextEnabled).toBe(false)
    expect(listener).toHaveBeenCalledTimes(1)
  })
})

describe('CopilotEngine thread transcripts and races', () => {
  const transcript: CopilotTranscriptTurn[] = [
    {
      id: 'th1-0',
      prompt: 'earlier question',
      createdAt: 1,
      run: { ...initialRunState(), status: 'done', text: 'earlier answer' },
    },
  ]

  it('restores stored turns, resumes active restored turns and drops stale consumer events', async () => {
    const { engine, transport } = makeEngine()
    const active: CopilotTranscriptTurn = {
      ...transcript[0]!,
      id: 't-live',
      run: { ...initialRunState(), status: 'streaming', turnId: 't-live', text: 'partial' },
    }
    transport.thread = [active]
    const pending = engine.loadThread('th1')
    expect(engine.getSnapshot().threadLoading).toBe(true)
    await pending

    expect(engine.getSnapshot()).toMatchObject({ threadId: 'th1', threadLoading: false })
    expect(transport.consumeCalls[0]?.restoredState).toEqual(active.run)
    transport.emit({ event: { type: 'message_delta', text: ' answer' } })
    expect(engine.getSnapshot().turns[0]?.run.text).toBe('partial answer')

    const stale = transport.consumeCalls[0]
    transport.thread = transcript
    await engine.loadThread('th2')
    stale?.onEvent({ event: { type: 'message_delta', text: ' stale' } })
    expect(engine.getSnapshot().turns[0]?.run.text).toBe('earlier answer')
  })

  it('blocks sends and mutations on shared read-only briefing threads and handles missing fetchThread', async () => {
    const { engine, transport } = makeEngine()
    transport.thread = transcript
    transport.readOnly = true
    await engine.loadThread('th1')
    await engine.send('try to reply')
    engine.cancel()
    await engine.approve('step-1', true)
    await engine.updateThread('th1', { title: 'mine' })
    await engine.deleteThread('th1')
    expect(engine.getSnapshot().threadReadOnly).toBe(true)
    expect(transport.createCalls).toEqual([])
    expect(transport.cancelled).toEqual([])
    expect(transport.updated).toEqual([])
    expect(transport.deleted).toEqual([])

    const bare = new FakeTransport()
    delete (bare as Partial<FakeTransport>).fetchThread
    const bareEngine = new CopilotEngine({ transport: bare })
    bareEngine.selectThread('th1')
    expect(bareEngine.getSnapshot()).toMatchObject({ threadId: 'th1', threadLoading: false })
  })

  it('handles overlapping thread loads, new-thread races, errors and re-selection rules', async () => {
    const warn = vi.fn()
    const { engine, transport } = makeEngine({ logger: { warn, error: vi.fn() } })

    // Overlapping loads: newer wins.
    transport.thread = transcript
    const first = engine.loadThread('th1')
    transport.thread = [{ ...transcript[0]!, prompt: 'newer question' }]
    await engine.loadThread('th2')
    await first
    expect(engine.getSnapshot().turns.map((t) => t.prompt)).toEqual(['newer question'])

    // User starting a new turn or new thread wins over in-flight load.
    transport.thread = transcript
    const loading1 = engine.loadThread('th3')
    await engine.send('new question')
    await loading1
    expect(engine.getSnapshot().turns.map((t) => t.prompt)).toEqual(['new question'])

    const loading2 = engine.loadThread('th4')
    engine.startNewThread()
    await loading2
    expect(engine.getSnapshot()).toMatchObject({ turns: [], threadLoading: false })

    // Re-selecting an active thread mid-stream keeps stream alive; switching aborts it.
    await engine.send('hello')
    transport.emit({ event: { type: 'run_started', turnId: 't1' } })
    transport.emit({ event: { type: 'message_delta', text: 'partial' } })
    transport.fetchCalls = []
    engine.selectThread('th1')
    await engine.loadThread('th1')
    expect(transport.consumeCalls[1]?.signal.aborted).toBe(false)
    expect(transport.fetchCalls).toEqual([])

    // Failed load leaves panel empty, warns, and allows retry.
    transport.threadError = new Error('gone')
    await engine.loadThread('th9')
    expect(transport.consumeCalls[1]?.signal.aborted).toBe(true)
    expect(engine.getSnapshot()).toMatchObject({ turns: [], threadLoading: false })
    expect(warn).toHaveBeenCalled()

    transport.threadError = undefined
    transport.thread = transcript
    await engine.loadThread('th9')
    await engine.loadThread('th9')
    expect(transport.fetchCalls).toEqual(['th9', 'th9'])
    expect(engine.getSnapshot().turns).toEqual(transcript)
  })

  it('drops late creates (both resolved and rejected) after the thread changed', async () => {
    const warn = vi.fn()
    const { engine, transport } = makeEngine({ logger: { warn, error: vi.fn() } })
    let open = () => undefined
    transport.createGate = new Promise<void>((resolve) => {
      open = resolve
    })
    transport.createResult = { turnId: 't9', threadId: 'th9' }
    transport.thread = transcript

    const sent = engine.send('hello')
    await engine.loadThread('th1')
    open()
    await sent
    expect(engine.getSnapshot()).toMatchObject({
      threadId: 'th1',
      turns: transcript,
      sending: false,
    })
    expect(transport.consumeCalls).toHaveLength(0)
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('thread changed'), { turnId: 't9' })

    let openErr = () => undefined
    transport.createGate = new Promise<void>((resolve) => {
      openErr = resolve
    })
    transport.createError = new Error('late failure')
    const sentErr = engine.send('hello')
    await engine.loadThread('th2')
    openErr()
    await sentErr
    expect(engine.getSnapshot()).toMatchObject({ threadId: 'th2', turns: transcript })
  })
})

describe('CopilotEngine cancellation, teardown grace, offline and resumption', () => {
  it('marks cancellation requested until confirmed, handles rejection/races, and cancels late creates', async () => {
    const warn = vi.fn()
    const { engine, transport } = makeEngine({ logger: { warn, error: vi.fn() } })
    // No-op when idle.
    engine.cancel()
    await engine.approve('s1', true)
    expect(transport.cancelled).toEqual([])

    await engine.send('hello')
    transport.emit({ event: { type: 'run_started', turnId: 't1' } })
    engine.cancel()
    expect(transport.consumeCalls[0]?.signal.aborted).toBe(false)
    expect(engine.getSnapshot().turns[0]?.run.cancellation).toEqual({ status: 'requested' })
    await flush()
    expect(transport.cancelled).toEqual(['t1'])
    transport.emit({ event: { type: 'cancelled' } })
    expect(engine.getSnapshot().turns[0]?.run).toMatchObject({ status: 'cancelled' })
    expect(engine.getSnapshot().turns[0]?.run.cancellation).toBeUndefined()

    // Rejected cancel leaves run active and records failure message.
    transport.finish()
    await flush()
    transport.cancelError = new Error('gateway unavailable')
    await engine.send('second')
    transport.emit({ event: { type: 'run_started', turnId: 't1' } })
    engine.cancel()
    await flush()
    expect(engine.getSnapshot().turns[1]?.run).toMatchObject({
      status: 'streaming',
      cancellation: {
        status: 'failed',
        message: 'Cancellation request failed: gateway unavailable The run is still active.',
      },
    })
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('cancel request failed'),
      expect.any(Error),
    )

    // Terminal done beats a late cancel rejection.
    let rejectCancel = () => undefined
    transport.cancelGate = new Promise<void>((resolve) => {
      rejectCancel = resolve
    })
    engine.cancel()
    transport.emit({ event: { type: 'done', turnId: 't1' } })
    rejectCancel()
    await flush()
    expect(engine.getSnapshot().turns[1]?.run.status).toBe('done')
    expect(engine.getSnapshot().turns[1]?.run.cancellation).toBeUndefined()

    // Cancelling while create is in flight cancels the created turn once it resolves.
    transport.cancelGate = undefined
    transport.cancelError = undefined
    let finishCreate = () => undefined
    transport.createGate = new Promise<void>((resolve) => {
      finishCreate = resolve
    })
    transport.createResult = { turnId: 'late-turn', threadId: 'late-thread' }
    const sending = engine.send('third')
    engine.cancel()
    await engine.loadThread('th9')
    finishCreate()
    await sending
    await flush()
    expect(transport.cancelled).toContain('late-turn')
  })

  it('survives StrictMode release/retain within grace and aborts once grace expires', async () => {
    vi.useFakeTimers()
    try {
      const { engine, transport } = makeEngine({ teardownGraceMs: 20 })
      engine.retain()
      await engine.send('hello')
      engine.release()
      engine.retain()
      vi.advanceTimersByTime(40)
      expect(transport.consumeCalls[0]?.signal.aborted).toBe(false)

      engine.release()
      vi.advanceTimersByTime(20)
      expect(transport.consumeCalls[0]?.signal.aborted).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })

  it('pauses offline, resumes with server streamUrl and lastEventId, and ignores reconnect when finished', async () => {
    const { engine, transport, online } = makeEngine()
    expect(engine.getSnapshot().online).toBe(true)
    transport.createResult = {
      turnId: '91',
      threadId: '12',
      streamUrl: '/api/copilot/turn/91/events',
    }

    await engine.send('hello')
    transport.emit({ event: { type: 'run_started', turnId: '91' } })
    transport.emit({ event: { type: 'message_delta', text: 'partial' }, id: 'e-3' })

    online.set(false)
    expect(engine.getSnapshot().online).toBe(false)
    expect(engine.getSnapshot().turns[0]?.run).toMatchObject({ status: 'paused', offline: true })
    expect(transport.consumeCalls[0]?.signal.aborted).toBe(true)

    online.set(true)
    await flush()
    expect(transport.consumeCalls).toHaveLength(2)
    expect(transport.consumeCalls[1]).toMatchObject({
      lastEventId: 'e-3',
      streamUrl: '/api/copilot/turn/91/events',
    })
    expect(engine.getSnapshot().turns[0]?.run.status).toBe('streaming')

    // Finished run does not reconnect on offline/online cycle; opening a thread clears old streamUrl.
    transport.emit({ event: { type: 'done' } })
    transport.finish()
    await flush()
    online.set(false)
    online.set(true)
    await flush()
    expect(transport.consumeCalls).toHaveLength(2)

    await engine.loadThread('12')
    transport.createResult = { turnId: '92', threadId: '12' }
    await engine.send('again')
    expect(transport.consumeCalls[2]?.streamUrl).toBeUndefined()
  })

  it('retries interrupted streams up to maxResumeAttempts and stops retrying if thread is abandoned', async () => {
    vi.useFakeTimers()
    try {
      const { engine, transport } = makeEngine({ maxResumeAttempts: 1, resumeDelayMs: 10 })
      await engine.send('hello')
      transport.fail(new StreamInterruptedError('e-7'))
      await flush()
      vi.advanceTimersByTime(10)
      await flush()
      expect(transport.consumeCalls).toHaveLength(2)
      expect(transport.consumeCalls[1]?.lastEventId).toBe('e-7')

      transport.fail(new StreamInterruptedError('e-8'))
      await flush()
      vi.advanceTimersByTime(10)
      await flush()
      expect(engine.getSnapshot().turns[0]?.run).toMatchObject({
        status: 'error',
        error: { retryable: true },
      })

      engine.startNewThread()
      await engine.send('abandoned')
      engine.startNewThread()
      vi.advanceTimersByTime(50)
      await flush()
      expect(transport.consumeCalls).toHaveLength(3)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('CopilotEngine analytics, thread housekeeping, freshness and browserOnlineSource', () => {
  it('emits privacy-safe message_sent, run_completed, run_failed and run_slow, catches callback errors, and skips restored runs', async () => {
    vi.useFakeTimers()
    try {
      const warn = vi.fn()
      const onLifecycleEvent = vi.fn()
      const { engine, transport } = makeEngine({
        onLifecycleEvent,
        now: () => 12_000,
        slowRunThresholdMs: 50,
        logger: { warn, error: vi.fn() },
      })

      await engine.send('private question', { route: '/assets/17' }, { contextIncluded: true })
      transport.emit({ event: { type: 'run_started', turnId: 't1', startedAt: 10_000 } })
      vi.advanceTimersByTime(60)
      transport.emit({ event: { type: 'message_delta', text: 'private answer' } })
      transport.emit({ event: { type: 'done', turnId: 't1' } })

      expect(onLifecycleEvent).toHaveBeenNthCalledWith(1, {
        type: 'message_sent',
        modelTier: 'base',
        surface: 'web',
        contextIncluded: true,
      })
      expect(onLifecycleEvent).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({ type: 'run_slow', turnId: 't1', elapsedMs: 50 }),
      )
      expect(onLifecycleEvent).toHaveBeenNthCalledWith(
        3,
        expect.objectContaining({
          type: 'run_completed',
          threadId: 'th1',
          turnId: 't1',
          durationMs: 2000,
        }),
      )
      expect(JSON.stringify(onLifecycleEvent.mock.calls)).not.toContain('private')

      // Failed run emits run_failed with code and cause, and a throwing callback is caught.
      transport.finish()
      await flush()
      onLifecycleEvent.mockClear()
      await engine.send('next')
      transport.emit({ event: { type: 'run_started', turnId: 't1', startedAt: 11_000 } })
      onLifecycleEvent.mockImplementationOnce(() => {
        throw new Error('analytics exploded')
      })
      transport.emit({
        event: { type: 'error', error: { message: 'out', code: 'budget', cause: 'budget' } },
      })
      expect(onLifecycleEvent).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'run_failed', code: 'budget', cause: 'budget' }),
      )
      expect(warn).toHaveBeenCalledWith(
        'netix-copilot: lifecycle callback failed',
        expect.any(Error),
      )

      // Restored streaming turn does not emit fresh run analytics.
      onLifecycleEvent.mockClear()
      transport.thread = [
        {
          id: 't-old',
          prompt: 'earlier',
          createdAt: 1,
          run: { ...initialRunState(), status: 'streaming', turnId: 't-old', text: 'partial' },
        },
      ]
      await engine.loadThread('th-old')
      transport.emit({ event: { type: 'done', turnId: 't-old' } })
      expect(onLifecycleEvent).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it('handles optimistic update/pin/delete, rollback on error, missing updateThread and list freshness', async () => {
    const THREADS: CopilotThread[] = [
      { id: 'th1', title: 'First', updatedAt: 1 },
      { id: 'th2', title: 'Second', updatedAt: 2, isPinned: false },
    ]
    const warn = vi.fn()
    const { engine, transport } = makeEngine({ logger: { warn, error: vi.fn() } })
    transport.threads = THREADS
    await engine.loadThreads()

    const seen: string[] = []
    engine.subscribe(() => seen.push(engine.getSnapshot().threads[0]?.title ?? ''))
    await engine.updateThread('th1', { title: 'Renamed' })
    expect(seen[0]).toBe('Renamed')
    expect(engine.getSnapshot().threads[0]).toEqual({ id: 'th1', title: 'Renamed', updatedAt: 99 })

    await engine.updateThread('th2', { isPinned: true })
    expect(engine.getSnapshot().threads.map((t) => [t.id, t.isPinned])).toEqual([
      ['th1', undefined],
      ['th2', true],
    ])

    // Rollback on refused update and refused delete.
    transport.threads = THREADS
    await engine.loadThreads()
    transport.updateError = new Error('forbidden')
    await expect(engine.updateThread('th1', { title: 'Nope' })).rejects.toThrow('forbidden')
    expect(engine.getSnapshot().threads).toEqual(THREADS)
    expect(warn).toHaveBeenCalled()
    transport.updateError = undefined

    transport.deleteError = new Error('gone wrong')
    await expect(engine.deleteThread('th1')).rejects.toThrow('gone wrong')
    expect(engine.getSnapshot().threads).toEqual(THREADS)
    transport.deleteError = undefined

    // Deleting the open thread clears the panel; deleting another keeps the rest.
    await engine.loadThread('th1')
    await engine.send('question')
    await engine.deleteThread('th1')
    expect(engine.getSnapshot()).toMatchObject({ turns: [], threads: [THREADS[1]] })
    expect(engine.getSnapshot().threadId).toBeUndefined()

    // Missing updateThread is a no-op.
    delete (transport as Partial<FakeTransport>).updateThread
    await expect(engine.updateThread('th2', { title: 'x' })).resolves.toBeUndefined()

    // List freshness: refetches once when a new thread settles and is missing from a loaded list.
    const fresh = makeEngine()
    const listSpy = vi.spyOn(fresh.transport, 'listThreads')
    await fresh.engine.loadThreads()
    await fresh.engine.send('hello')
    fresh.transport.emit({ event: { type: 'run_started', turnId: 't1' } })
    fresh.transport.threads = [{ id: 'th1', title: 'hello', updatedAt: 1 }]
    fresh.transport.emit({ event: { type: 'done', turnId: 't1' } })
    await flush()
    expect(listSpy).toHaveBeenCalledTimes(2)

    // Already-listed or never-loaded list is not refetched.
    listSpy.mockClear()
    fresh.transport.finish()
    await flush()
    await fresh.engine.send('again')
    fresh.transport.emit({ event: { type: 'run_started', turnId: 't1' } })
    fresh.transport.emit({ event: { type: 'done', turnId: 't1' } })
    await flush()
    expect(listSpy).not.toHaveBeenCalled()

    const unloaded = makeEngine()
    const unloadedSpy = vi.spyOn(unloaded.transport, 'listThreads')
    await unloaded.engine.send('hello')
    unloaded.transport.emit({ event: { type: 'run_started', turnId: 't1' } })
    unloaded.transport.emit({ event: { type: 'done', turnId: 't1' } })
    await flush()
    expect(unloadedSpy).not.toHaveBeenCalled()
  })

  it('binds stable rename/pin/remove actions in useCopilotThreadActions and logs failures', async () => {
    const transport = new FakeTransport()
    transport.threads = [{ id: 'th1', title: 'First', updatedAt: 1 }]
    const logger = { warn: vi.fn(), error: vi.fn() }
    const { result, rerender } = renderHook(
      () => ({ actions: useCopilotThreadActions(), engine: useCopilotEngine() }),
      { wrapper: copilotWrapper({ transport, adapters: { logger } }) },
    )
    const first = result.current.actions
    rerender()
    expect(result.current.actions).toBe(first)

    await act(() => result.current.engine.loadThreads())
    await act(() => result.current.actions.rename('th1', 'Renamed'))
    await act(() => result.current.actions.pin('th1', true))
    await act(() => result.current.actions.remove('th1'))
    expect(transport.updated).toEqual([
      ['th1', { title: 'Renamed' }],
      ['th1', { isPinned: true }],
    ])
    expect(transport.deleted).toEqual(['th1'])

    transport.updateError = new Error('forbidden')
    await expect(act(() => result.current.actions.rename('th1', 'x'))).resolves.toBeUndefined()
    expect(logger.warn).toHaveBeenCalledWith('netix-copilot: rename failed', expect.any(Error))
  })

  it('tracks navigator.onLine and window offline/online events in browserOnlineSource', () => {
    const source = browserOnlineSource()
    expect(source.isOnline()).toBe(true)
    const seen: boolean[] = []
    const unsubscribe = source.subscribe((online) => seen.push(online))
    window.dispatchEvent(new Event('offline'))
    window.dispatchEvent(new Event('online'))
    unsubscribe()
    window.dispatchEvent(new Event('offline'))
    expect(seen).toEqual([false, true])
  })
})
