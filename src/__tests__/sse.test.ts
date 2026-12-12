import { describe, expect, it, vi } from 'vitest'

import { readSseStream, SseParser } from '../transport/sse'
import { encode, sseResponse } from './helpers'

describe('SseParser', () => {
  it('parses frames, joins multi-line data, strips one space, and ignores comments and unknown fields', () => {
    const parser = new SseParser()
    expect(parser.push(': ping\n: ping\n\n')).toEqual([])
    expect(parser.push('event: x\nunknown: ignored\ndata: one\ndata:  two\n\n')).toEqual([
      { event: 'x', data: 'one\n two' },
    ])
    // A field with no colon has an empty value, falling back to default event name.
    expect(parser.push('event\ndata: body\n\n')).toEqual([{ event: 'message', data: 'body' }])
  })

  it('reassembles frames across byte-by-byte chunks, CRLF and lone CR terminators', () => {
    const parser = new SseParser()
    const wire = 'event: message_delta\ndata: {"text":"hello"}\n\n'
    const collected = []
    for (const char of wire) collected.push(...parser.push(char))
    expect(collected).toEqual([{ event: 'message_delta', data: '{"text":"hello"}' }])

    expect(parser.push('event: done\r\ndata: {}\r\n\r\n')).toEqual([{ event: 'done', data: '{}' }])
    // Trailing CR is held back until the next chunk reveals whether it is CRLF or lone CR.
    expect(parser.push('data: a\r')).toEqual([])
    expect(parser.push('\n\n')).toEqual([{ event: 'message', data: 'a' }])
    expect(parser.push('data: a\rdata: b\r\r')).toEqual([])
    expect(parser.push('x')).toEqual([{ event: 'message', data: 'a\nb' }])
  })

  it('tracks lastEventId, handles id-only frames, seeding, NUL rejection and retry hints', () => {
    const parser = new SseParser()
    parser.push('id: bad\u0000id\nevent: a\ndata: {}\n\n')
    expect(parser.getLastEventId()).toBeUndefined()

    expect(parser.push('id: 12\n\n')).toEqual([])
    expect(parser.getLastEventId()).toBe('12')

    const next = parser.push('retry: 2500\nevent: b\ndata: {}\n\n')
    expect(next[0]).toEqual({ event: 'b', data: '{}', id: '12', retryMs: 2500 })

    const seeded = new SseParser()
    seeded.setLastEventId('99')
    const out = seeded.push('retry: soon\ndata: {}\n\n')
    expect(out[0]).toEqual({ event: 'message', data: '{}', id: '99' })
  })

  it('flushes trailing buffered lines with or without a final newline, and is a no-op when empty', () => {
    expect(new SseParser().flush()).toEqual([])

    const withNewline = new SseParser()
    expect(withNewline.push('event: done\ndata: {}\n')).toEqual([])
    expect(withNewline.flush()).toEqual([{ event: 'done', data: '{}' }])

    const withoutNewline = new SseParser()
    expect(withoutNewline.push('event: done\ndata: {"ok":true}')).toEqual([])
    expect(withoutNewline.flush()).toEqual([{ event: 'done', data: '{"ok":true}' }])
  })
})

describe('readSseStream', () => {
  it('delivers frames in order and reassembles split multi-byte UTF-8 characters', async () => {
    const bytes = encode('event: a\ndata: café\n\nevent: b\ndata: 2\n\n')
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytes.slice(0, 19))
        controller.enqueue(bytes.slice(19))
        controller.close()
      },
    })
    const seen: Array<[string, string]> = []
    await readSseStream(body, (frame) => seen.push([frame.event, frame.data]))
    expect(seen).toEqual([
      ['a', 'café'],
      ['b', '2'],
    ])
  })

  it('stops reading on abort and releases the reader lock when the consumer throws', async () => {
    const controller = new AbortController()
    const body = sseResponse(['event: a\ndata: 1\n\n', 'event: b\ndata: 2\n\n'])
      .body as ReadableStream<Uint8Array>
    const seen: string[] = []
    await readSseStream(
      body,
      (frame) => {
        seen.push(frame.event)
        controller.abort()
      },
      { signal: controller.signal },
    )
    expect(seen).toEqual(['a'])

    const throwingBody = sseResponse(['event: a\ndata: 1\n\n']).body as ReadableStream<Uint8Array>
    const onFrame = vi.fn(() => {
      throw new Error('boom')
    })
    await expect(readSseStream(throwingBody, onFrame)).rejects.toThrow('boom')
    expect(() => throwingBody.getReader()).not.toThrow()
  })
})
