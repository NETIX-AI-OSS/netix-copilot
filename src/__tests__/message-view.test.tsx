// The assistant block's anatomy: meta row, trace mount point, answer, artifacts, banners.

import { fireEvent, screen } from '@testing-library/react'
import { beforeAll, describe, expect, it, vi } from 'vitest'

import { MessageView } from '../components/message-view'
import type { ReasoningTraceProps } from '../components/reasoning-trace'
import { toCsv } from '../components/result-table'
import type { RunState } from '../types'
import { makeTurn, renderWithCopilot } from './helpers'

vi.mock('../components/reasoning-trace', () => ({
  ReasoningTrace: ({ run, defaultOpen }: ReasoningTraceProps) => (
    <div data-testid='trace' data-open={String(defaultOpen)} data-status={run.status} />
  ),
}))

const turn = (run: Partial<RunState>, createdAt = Date.UTC(2026, 8, 3, 9, 5)) =>
  makeTurn(run, { prompt: 'why is AHU-1 offline?', createdAt })

describe('MessageView meta row and trace mount', () => {
  it('omits header row for a plain answer, hides wirePrompt and stamps time in the strip', () => {
    renderWithCopilot(
      <MessageView
        turn={{
          ...turn({ text: 'It lost power.' }),
          wirePrompt: 'why is AHU-1 offline? ASSET_ID: 17',
        }}
      />,
    )
    expect(document.querySelector('.nxcp-bubble')?.textContent).toBe('why is AHU-1 offline?')
    expect(screen.queryByText(/ASSET_ID/)).toBeNull()
    expect(document.querySelector('.nxcp-assistant-meta')).toBeNull()
    const time = document.querySelector('.nxcp-actions time') as HTMLTimeElement
    expect(time.getAttribute('dateTime')).toBe('2026-09-03T09:05:00.000Z')
    expect(time.textContent).toBe(
      new Date(Date.UTC(2026, 8, 3, 9, 5)).toLocaleTimeString(undefined, {
        hour: '2-digit',
        minute: '2-digit',
      }),
    )
  })

  it('shows tier chip only above Base and orders meta, trace, answer and actions', () => {
    const { rerenderInProvider } = renderWithCopilot(
      <MessageView turn={turn({ text: 'Answer.', modelTier: 'high' })} />,
    )
    expect(screen.getByText('High 5x').className).toBe('nxcp-assistant-chip')
    const block = document.querySelector('.nxcp-assistant') as HTMLElement
    expect([...block.children].map((c) => c.className || c.getAttribute('data-testid'))).toEqual([
      'nxcp-assistant-meta',
      'trace',
      'nxcp-answer',
      'nxcp-actions',
    ])

    rerenderInProvider(<MessageView turn={turn({ modelTier: 'base' })} />)
    expect(screen.queryByText('Base 1x')).toBeNull()
  })

  it('flags error, cancelled and queued statuses and toggles trace defaultOpen by live state', () => {
    const { rerenderInProvider } = renderWithCopilot(
      <MessageView turn={turn({ status: 'error', error: { message: 'Budget exceeded.' } })} />,
    )
    expect(screen.getByText('Request failed').getAttribute('data-tone')).toBe('warning')
    expect(screen.getByRole('alert').textContent).toBe('Budget exceeded.')
    expect(screen.getByTestId('trace').getAttribute('data-open')).toBe('false')

    rerenderInProvider(<MessageView turn={turn({ status: 'cancelled' })} />)
    expect(screen.getAllByText('Cancelled.')).toHaveLength(1)
    expect(screen.getByText('Cancelled.').getAttribute('data-tone')).toBe('warning')

    rerenderInProvider(<MessageView turn={turn({ status: 'queued', queuePosition: 2 })} />)
    expect(screen.getByTestId('trace').dataset.status).toBe('queued')
    expect(screen.queryByText('Queued at position 2.')).toBeNull()

    rerenderInProvider(<MessageView turn={turn({ status: 'streaming' })} />)
    expect(screen.getByTestId('trace').getAttribute('data-open')).toBe('true')
  })
})

describe('MessageView answer body, typography and artifacts', () => {
  it('places the streaming caret inline on the last paragraph and clears it on done', () => {
    const { rerenderInProvider } = renderWithCopilot(
      <MessageView turn={turn({ status: 'streaming', text: 'First.\n\nIt lost' })} />,
    )
    const answer = document.querySelector('.nxcp-answer') as HTMLElement
    expect(answer.lastElementChild?.tagName).toBe('P')
    expect(answer.lastElementChild?.lastElementChild?.className).toBe('nxcp-caret')
    expect(answer.querySelectorAll('.nxcp-caret')).toHaveLength(1)

    rerenderInProvider(<MessageView turn={turn({ status: 'done', text: 'It lost power.' })} />)
    expect(document.querySelector('.nxcp-caret')).toBeNull()
  })

  it('enhances built-in and host-rendered markdown once streaming ends', () => {
    renderWithCopilot(<MessageView turn={turn({ text: 'Live readings:\n\n- Supply fan: On' })} />)
    const answer = document.querySelector('.nxcp-answer') as HTMLElement
    expect(answer.firstElementChild?.className).toBe('nxcp-answer-lede')
    expect(answer.querySelector(':scope > ul.nxcp-kv > li > .nxcp-kv-label')?.textContent).toBe(
      'Supply fan:',
    )

    const renderMarkdown = vi.fn(() => (
      <ul>
        <li>Supply fan: On</li>
      </ul>
    ))
    const host = renderWithCopilot(
      <MessageView turn={turn({ status: 'streaming', text: '**bold**' })} />,
      { adapters: { renderMarkdown } },
    )
    expect(renderMarkdown).toHaveBeenCalledWith('**bold**', { streaming: true })
    expect(host.container.querySelector('.nxcp-kv')).toBeNull()
    expect(host.container.querySelector('.nxcp-answer > .nxcp-caret')).toBeTruthy()

    host.rerenderInProvider(<MessageView turn={turn({ status: 'done', text: '**bold**' })} />)
    expect(
      host.container.querySelector('.nxcp-answer > ul.nxcp-kv .nxcp-kv-value')?.textContent,
    ).toBe(' On')
  })

  it('wraps charts, result tables, approval cards with full arguments and offline banners', () => {
    const comment = 'A'.repeat(260)
    const renderChart = vi.fn(() => <canvas data-testid='chart' />)
    const { rerenderInProvider } = renderWithCopilot(
      <MessageView
        turn={turn({
          status: 'streaming',
          charts: [
            { id: 'c1', option: { series: [] }, title: 'Supply temperature' },
            { id: 'c2', option: { series: [] } },
          ],
          resultData: { columns: ['a'], rows: [{ a: 1 }], raw: null },
          steps: [
            {
              id: 'approve-1',
              title: 'Comment on work order',
              status: 'awaiting_approval',
              arguments: { work_order_id: 55, comment },
            },
            { id: 's2', title: 'Read live values', status: 'ok' },
          ],
        })}
      />,
      { adapters: { renderChart } },
    )
    expect(screen.getByRole('region', { name: 'Supply temperature' })).toBeTruthy()
    expect(screen.getByRole('region', { name: 'Chart' })).toBeTruthy()
    expect(renderChart).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'c1' }),
      expect.objectContaining({ height: 280, streaming: true }),
    )
    expect(screen.getByRole('region', { name: 'Result' }).querySelector('table')).toBeTruthy()
    expect(screen.getByRole('region', { name: 'Approval required' })).toBeTruthy()
    expect(document.querySelector('.nxcp-approval-arguments')?.textContent).toContain(comment)

    rerenderInProvider(<MessageView turn={turn({ status: 'paused', offline: true })} />)
    expect(screen.getByText(/Offline\./)).toBeTruthy()
  })
})

describe('MessageView links', () => {
  it('sends an in-app answer link through the onNavigate adapter', () => {
    const onNavigate = vi.fn()
    renderWithCopilot(<MessageView turn={turn({ text: 'See [WO 12](/work-orders/12).' })} />, {
      adapters: { onNavigate },
    })
    fireEvent.click(screen.getByRole('link', { name: 'WO 12' }))
    expect(onNavigate).toHaveBeenCalledExactlyOnceWith('/work-orders/12')
  })
})

describe('CSV export', () => {
  const createObjectURL = vi.fn(() => 'blob:copilot')
  const click = vi.fn()

  beforeAll(() => {
    Object.assign(URL, { createObjectURL, revokeObjectURL: vi.fn() })
    HTMLAnchorElement.prototype.click = click
  })

  it('exports all rows with CSV quoting and leaves missing cells empty', () => {
    const rows = Array.from({ length: 12 }, (_, index) => ({
      name: index === 0 ? 'Ali "The Wrench", Sr.' : `tech-${index}`,
      closed: index,
    }))
    const notify = vi.fn()
    renderWithCopilot(
      <MessageView turn={turn({ resultData: { columns: ['name', 'closed'], rows, raw: null } })} />,
      { adapters: { notify } },
    )
    expect(screen.getAllByRole('row')).toHaveLength(11)
    fireEvent.click(screen.getByRole('button', { name: 'Download CSV' }))

    const blob = createObjectURL.mock.calls[0]?.[0] as unknown as Blob
    expect(blob.type).toBe('text/csv;charset=utf-8')
    expect(click).toHaveBeenCalledTimes(1)
    expect(notify).toHaveBeenCalledWith({ message: 'Table exported, 12 rows' })

    const lines = toCsv({ columns: ['name', 'closed'], rows, raw: null }).split('\n')
    expect(lines).toHaveLength(13)
    expect(lines[0]).toBe('"name","closed"')
    expect(lines[1]).toBe('"Ali ""The Wrench"", Sr.","0"')
    expect(lines[12]).toBe('"tech-11","11"')
    expect(toCsv({ columns: ['a', 'b'], rows: [{ a: 1 }], raw: null })).toBe('"a","b"\n"1",""')
  })
})
