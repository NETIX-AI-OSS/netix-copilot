import { act, render } from '@testing-library/react'
import type { ReactNode } from 'react'
import { createElement, StrictMode, useEffect } from 'react'

import type { CopilotConfig } from '../adapters/context'
import { CopilotProvider, useCopilotEngine } from '../adapters/context'
import type { CopilotAdapters } from '../adapters/types'
import type { CopilotEngine, CopilotTurnView } from '../runtime/engine'
import { initialRunState } from '../runtime/run-store'
import type {
  ConsumeRunOptions,
  CopilotTranscriptTurn,
  CopilotTransport,
  CreatedTurn,
  ThreadPatch,
  TransportName,
} from '../transport/types'
import type { CopilotThread, EnvelopedEvent, PlanStep, RunState, SendTurnInput } from '../types'
import { createFallbackTranslate } from '../ui/i18n'

export function encode(text: string): Uint8Array {
  return new TextEncoder().encode(text)
}

// Build a Response whose body streams the supplied chunks, one enqueue per chunk.
export function sseResponse(chunks: string[], init: ResponseInit = {}): Response {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encode(chunk))
      controller.close()
    },
  })
  return {
    ok: true,
    status: 200,
    headers: new Headers({ 'content-type': 'text/event-stream', ...(init.headers ?? {}) }),
    body,
    text: async () => chunks.join(''),
  } as unknown as Response
}

export function jsonResponse(payload: unknown, status = 200): Response {
  const text = JSON.stringify(payload)
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers({ 'content-type': 'application/json' }),
    body: null,
    text: async () => text,
  } as unknown as Response
}

export function errorResponse(status: number, body = ''): Response {
  return {
    ok: false,
    status,
    headers: new Headers({ 'content-type': 'application/json' }),
    body: null,
    text: async () => body,
  } as unknown as Response
}

export function frames(...events: Array<{ event: string; data: unknown; id?: string }>): string[] {
  return events.map((entry) => {
    const id = entry.id === undefined ? '' : `id: ${entry.id}\n`
    return `${id}event: ${entry.event}\ndata: ${JSON.stringify(entry.data)}\n\n`
  })
}

export function testAdapters(overrides: Partial<CopilotAdapters> = {}): CopilotAdapters {
  return {
    pageContext: {
      app: 'test-ui',
      route: '/assets/17',
      routeParams: { assetId: '17' },
      searchParams: { tab: 'health' },
      user: { id: 42, organizationId: 7, name: 'Test User' },
      entity: { type: 'asset', id: 17, label: 'AHU-1' },
    },
    renderChart: () => null,
    hasPermission: () => true,
    t: createFallbackTranslate(),
    theme: { colorScheme: 'light', accent: '#2f6df6' },
    ...overrides,
  }
}

// A sleep that resolves immediately, so poll loops run at full speed under test.
export const instantSleep = async (): Promise<void> => Promise.resolve()

export function stubTransport(overrides: Partial<CopilotTransport> = {}): CopilotTransport {
  return {
    name: 'sse',
    createTurn: async () => ({ turnId: 't1' }),
    consumeRun: () => new Promise<void>(() => undefined),
    cancelTurn: async () => undefined,
    respondToApproval: async () => undefined,
    listThreads: async () => [],
    ...overrides,
  }
}

export class TestTransport implements CopilotTransport {
  readonly name: TransportName
  inputs: SendTurnInput[] = []
  consumeCalls: ConsumeRunOptions[] = []
  cancelled: string[] = []
  decisions: Array<[string, string, boolean]> = []
  patches: Array<[string, ThreadPatch]> = []
  deleted: string[] = []
  threads: CopilotThread[] = []
  thread: CopilotTranscriptTurn[] = []
  listCalls = 0
  hold = true
  holdThread = false
  readOnly = false
  threadId: string | undefined = 'th1'
  approvalError: Error | undefined
  refuseUpdate = false
  autoFinishEvents: EnvelopedEvent[] = []

  constructor(name: TransportName = 'sse') {
    this.name = name
  }

  async createTurn(input: SendTurnInput): Promise<CreatedTurn> {
    this.inputs.push(input)
    return {
      turnId: `t${this.inputs.length}`,
      ...(this.threadId ? { threadId: this.threadId } : {}),
    }
  }

  consumeRun(options: ConsumeRunOptions): Promise<void> {
    this.consumeCalls.push(options)
    if (!this.hold) {
      for (const entry of this.autoFinishEvents) options.onEvent(entry)
      return Promise.resolve()
    }
    return new Promise<void>((resolve) => {
      options.signal.addEventListener('abort', () => resolve(), { once: true })
    })
  }

  async cancelTurn(turnId: string): Promise<void> {
    this.cancelled.push(turnId)
  }

  async respondToApproval(turnId: string, stepId: string, approved: boolean): Promise<void> {
    if (this.approvalError) throw this.approvalError
    this.decisions.push([turnId, stepId, approved])
  }

  async listThreads(): Promise<CopilotThread[]> {
    this.listCalls += 1
    return this.threads
  }

  async fetchThread(): Promise<CopilotTranscriptTurn[]> {
    if (this.holdThread) return new Promise<CopilotTranscriptTurn[]>(() => undefined)
    return this.thread
  }

  async fetchThreadAccess(): Promise<{ readOnly: boolean }> {
    return { readOnly: this.readOnly }
  }

  async updateThread(id: string, patch: ThreadPatch): Promise<CopilotThread> {
    if (this.refuseUpdate) throw new Error('refused')
    this.patches.push([id, patch])
    const saved = { ...this.threads.find((entry) => entry.id === id)!, ...patch }
    this.threads = this.threads.map((entry) => (entry.id === id ? saved : entry))
    return saved
  }

  async deleteThread(id: string): Promise<void> {
    this.deleted.push(id)
    this.threads = this.threads.filter((entry) => entry.id !== id)
  }

  emit(enveloped: EnvelopedEvent): void {
    act(() => {
      this.consumeCalls[this.consumeCalls.length - 1]?.onEvent(enveloped)
    })
  }
}

export function makeStep(id: string, extra: Partial<PlanStep> = {}): PlanStep {
  return { id, title: id, status: 'ok', ...extra }
}

export function makeTurn(
  run: Partial<RunState> = {},
  extra: Partial<Omit<CopilotTurnView, 'run'>> = {},
): CopilotTurnView {
  return {
    id: 'turn-1',
    prompt: 'why?',
    createdAt: 1,
    ...extra,
    run: { ...initialRunState(), status: 'done', ...run },
  }
}

export interface RenderCopilotOptions {
  adapters?: Partial<CopilotAdapters>
  config?: Partial<CopilotConfig>
  transport?: CopilotTransport
  strict?: boolean
}

export function copilotWrapper(options: RenderCopilotOptions = {}) {
  const transport = options.transport ?? stubTransport()
  const config: CopilotConfig = { baseUrl: 'https://x', ...options.config }
  const adapters = testAdapters(options.adapters)
  return function Wrapper({ children }: { children?: ReactNode }) {
    const node = createElement(CopilotProvider, { config, adapters, transport }, children)
    return options.strict ? createElement(StrictMode, null, node) : node
  }
}

export function renderWithCopilot(ui: ReactNode, options: RenderCopilotOptions = {}) {
  let engine: CopilotEngine | undefined
  function Probe() {
    const current = useCopilotEngine()
    useEffect(() => {
      engine = current
    }, [current])
    return null
  }
  const transport = options.transport ?? new TestTransport()
  const config: CopilotConfig = { baseUrl: 'https://ml.example.com', ...options.config }
  const adapters = testAdapters(options.adapters)
  const wrap = (node: ReactNode) => {
    const tree = createElement(
      CopilotProvider,
      { config, adapters, transport },
      createElement(Probe),
      node,
    )
    return options.strict ? createElement(StrictMode, null, tree) : tree
  }
  const utils = render(wrap(ui))
  return {
    ...utils,
    transport,
    getEngine: () => engine!,
    rerenderInProvider: (next: ReactNode) => utils.rerender(wrap(next)),
  }
}
