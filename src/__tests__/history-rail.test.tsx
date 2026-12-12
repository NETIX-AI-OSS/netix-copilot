import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

import type { CopilotAdapters } from '../adapters/types'
import type { HistoryRailProps } from '../components/history-rail'
import { HistoryRail } from '../components/history-rail'
import { ThreadList } from '../components/thread-list'
import type { CopilotThread } from '../types'
import { createFallbackTranslate } from '../ui/i18n'
import { renderWithCopilot, TestTransport } from './helpers'

const HOUR = 3_600_000
const DAY = 24 * HOUR
// Fixed local instant so calendar-day buckets match on every machine.
const NOW = new Date(2026, 8, 3, 14, 41).getTime()

const thread = (overrides: Partial<CopilotThread> & { id: string }): CopilotThread => ({
  title: overrides.id,
  updatedAt: NOW,
  ...overrides,
})

function makeThreadTransport(): TestTransport {
  const transport = new TestTransport()
  transport.threads = [
    thread({ id: 'today', title: 'Today thread', updatedAt: NOW - 2 * HOUR, modelTier: 'high' }),
    thread({ id: 'yesterday', title: 'Yesterday thread', updatedAt: NOW - 26 * HOUR }),
    thread({ id: 'week', title: 'Week thread', updatedAt: NOW - 3 * DAY, surface: 'mobile' }),
    thread({ id: 'earlier', title: 'Earlier thread', updatedAt: NOW - 20 * DAY, surface: 'kiosk' }),
    thread({ id: 'pinned', title: 'Pinned thread', updatedAt: NOW - 40 * DAY, isPinned: true }),
    thread({
      id: 'long',
      title: 'A very long conversation title that keeps going well past the clip point',
      updatedAt: NOW - 30 * DAY,
    }),
  ]
  return transport
}

function mount(
  transport = makeThreadTransport(),
  props: Partial<HistoryRailProps> = {},
  adapters: Partial<CopilotAdapters> = {},
) {
  return renderWithCopilot(<HistoryRail now={NOW} {...props} />, { transport, adapters })
}

const headings = () =>
  [...document.querySelectorAll('.nxcp-history-group')].map((node) => node.textContent ?? '')
const titles = () =>
  [...document.querySelectorAll('.nxcp-thread-title')].map((node) => node.textContent ?? '')
const stamp = (title: string) =>
  (screen.getByText(title).closest('.nxcp-thread') as HTMLElement).querySelector(
    '.nxcp-thread-time',
  )?.textContent

function openMenu(title: string): HTMLElement {
  const row = screen.getByText(title).closest('.nxcp-thread-row') as HTMLElement
  fireEvent.click(row.querySelector('.nxcp-thread-kebab') as HTMLElement)
  return row
}

describe('HistoryRail', () => {
  it('groups by local calendar day with pinned first and formats stamps by locale', async () => {
    const { unmount } = mount()
    expect(await screen.findByText('Today thread')).toBeTruthy()
    expect(headings()).toEqual(['Pinned', 'Today', 'Yesterday', 'This week', 'Earlier'])
    expect(titles()).toEqual([
      'Pinned thread',
      'Today thread',
      'Yesterday thread',
      'Week thread',
      'Earlier thread',
      'A very long conversation title that keeps going…',
    ])
    expect(stamp('Today thread')).toMatch(/^\d{2}:\d{2}$/)
    expect(stamp('Yesterday thread')).toBe('Yesterday')
    expect(stamp('Week thread')).toBe(
      new Date(NOW - 3 * DAY).toLocaleDateString(undefined, { weekday: 'short' }),
    )
    expect(stamp('Earlier thread')).toBe(
      new Date(NOW - 20 * DAY).toLocaleDateString(undefined, { day: 'numeric', month: 'short' }),
    )
    unmount()

    mount(makeThreadTransport(), {}, { locale: 'en-GB' })
    await screen.findByText('Today thread')
    const earlier = new Date(NOW - 20 * DAY)
    const dayMonth = { day: 'numeric', month: 'short' } as const
    expect(stamp('Earlier thread')).toBe(earlier.toLocaleDateString('en-GB', dayMonth))
    expect(stamp('Earlier thread')).not.toBe(earlier.toLocaleDateString('en-US', dayMonth))
    expect(stamp('Today thread')).toBe(
      new Date(NOW - 2 * HOUR).toLocaleTimeString('en-GB', {
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
      }),
    )
  })

  it('shows non-default tier and surface chips, translating surfaces and hiding defaults/unknowns', async () => {
    const transport = makeThreadTransport()
    transport.threads.push(
      thread({
        id: 'plain',
        title: 'Plain thread',
        updatedAt: NOW - 3 * DAY,
        surface: 'web',
        modelTier: 'base',
      }),
    )
    const t = createFallbackTranslate({ 'copilot.surface.mobile': 'Phone' })
    mount(transport, {}, { t })
    await screen.findByText('Today thread')

    expect(screen.getByText('High 5x').className).toBe('nxcp-badge')
    expect(screen.getByText('Phone').className).toBe('nxcp-badge')
    expect(screen.queryByText('Base 1x')).toBeNull()
    expect(screen.queryByText('web')).toBeNull()
    expect(screen.queryByText('kiosk')).toBeNull()
    expect(
      screen.getByText('Plain thread').closest('.nxcp-thread')?.querySelector('.nxcp-badge'),
    ).toBeNull()
    expect(
      screen.getByText('Earlier thread').closest('.nxcp-thread')?.querySelector('.nxcp-badge'),
    ).toBeNull()
  })

  it('searches client-side and selects a conversation with aria-current', async () => {
    const { getEngine } = mount()
    await screen.findByText('Today thread')
    const search = screen.getByRole('searchbox', { name: 'Search conversations' })
    fireEvent.change(search, { target: { value: 'WEEK' } })
    expect(titles()).toEqual(['Week thread'])
    expect(headings()).toEqual(['This week'])

    fireEvent.change(search, { target: { value: 'zzz' } })
    expect(screen.getByText('No conversations match "zzz".')).toBeTruthy()

    fireEvent.change(search, { target: { value: '' } })
    const row = screen.getByText('Today thread').closest('.nxcp-thread') as HTMLElement
    expect(row.getAttribute('aria-current')).toBeNull()
    await act(async () => {
      fireEvent.click(row)
    })
    expect(getEngine().getSnapshot().threadId).toBe('today')
    expect(
      (screen.getByText('Today thread').closest('.nxcp-thread') as HTMLElement).getAttribute(
        'aria-current',
      ),
    ).toBe('true')
  })

  it('pins and unpins through the transport and keeps newest-first order among pinned rows', async () => {
    const transport = makeThreadTransport()
    mount(transport)
    await screen.findByText('Today thread')
    openMenu('Week thread')
    expect(screen.getByRole('group', { name: 'Conversation actions' })).toBeTruthy()
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Pin' }))
    })
    expect(transport.patches).toEqual([['week', { isPinned: true }]])
    await waitFor(() => expect(titles().slice(0, 2)).toEqual(['Week thread', 'Pinned thread']))

    openMenu('Week thread')
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Unpin' }))
    })
    expect(transport.patches[1]).toEqual(['week', { isPinned: false }])
  })

  it('renames inline: Enter commits, blank falls back to Untitled, Escape cancels', async () => {
    const transport = makeThreadTransport()
    mount(transport)
    await screen.findByText('Today thread')

    openMenu('Today thread')
    fireEvent.click(screen.getByRole('button', { name: 'Rename' }))
    const input = screen.getByRole('textbox', { name: 'Rename' }) as HTMLInputElement
    expect(input.value).toBe('Today thread')
    fireEvent.change(input, { target: { value: 'Renamed' } })
    await act(async () => {
      fireEvent.keyDown(input, { key: 'Enter' })
    })
    expect(transport.patches).toEqual([['today', { title: 'Renamed' }]])
    expect(await screen.findByText('Renamed')).toBeTruthy()

    openMenu('Renamed')
    fireEvent.click(screen.getByRole('button', { name: 'Rename' }))
    fireEvent.change(screen.getByRole('textbox', { name: 'Rename' }), { target: { value: '  ' } })
    await act(async () => {
      fireEvent.keyDown(screen.getByRole('textbox', { name: 'Rename' }), { key: 'Enter' })
    })
    expect(transport.patches[1]).toEqual(['today', { title: 'Untitled' }])

    openMenu('Untitled')
    fireEvent.click(screen.getByRole('button', { name: 'Rename' }))
    fireEvent.change(screen.getByRole('textbox', { name: 'Rename' }), {
      target: { value: 'abandoned' },
    })
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Rename' }), { key: 'Escape' })
    expect(screen.queryByRole('textbox', { name: 'Rename' })).toBeNull()
    expect(transport.patches).toHaveLength(2)
  })

  it('deletes after inline confirmation, cancels cleanly and logs refused updates', async () => {
    const transport = makeThreadTransport()
    const notify = vi.fn()
    const logger = { warn: vi.fn(), error: vi.fn() }
    renderWithCopilot(<HistoryRail now={NOW} />, {
      transport,
      adapters: { notify },
      config: { logger },
    })
    await screen.findByText('Today thread')

    openMenu('Earlier thread')
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(transport.deleted).toEqual([])

    openMenu('Earlier thread')
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
    })
    expect(transport.deleted).toEqual(['earlier'])
    expect(screen.queryByText('Earlier thread')).toBeNull()
    expect(notify).toHaveBeenCalledWith({ message: 'Conversation deleted' })

    transport.refuseUpdate = true
    openMenu('Week thread')
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Pin' }))
    })
    await waitFor(() => expect(logger.warn).toHaveBeenCalled())
    expect(titles()[0]).toBe('Pinned thread')
  })

  it('exposes row actions as plain buttons in a group and closes on Escape or outside click', async () => {
    mount()
    await screen.findByText('Today thread')
    const row = openMenu('Today thread')
    expect(row.querySelector('.nxcp-thread-kebab')?.getAttribute('aria-haspopup')).toBeNull()
    expect(screen.queryByRole('menu')).toBeNull()
    const group = screen.getByRole('group', { name: 'Conversation actions' })
    expect([...group.querySelectorAll('button')].map((node) => node.textContent)).toEqual([
      'Pin',
      'Rename',
      'Delete',
    ])

    fireEvent.keyDown(row, { key: 'Escape' })
    expect(screen.queryByRole('group', { name: 'Conversation actions' })).toBeNull()

    openMenu('Today thread')
    fireEvent.mouseDown(screen.getByRole('group', { name: 'Conversation actions' }))
    expect(screen.getByRole('group', { name: 'Conversation actions' })).toBeTruthy()
    fireEvent.mouseDown(document.body)
    expect(screen.queryByRole('group', { name: 'Conversation actions' })).toBeNull()
  })

  it('handles New chat, compact mode, autoLoad, live clock fallback and ThreadList wrapper', async () => {
    const transport = makeThreadTransport()
    const { getEngine, unmount } = mount(transport, { autoLoad: false })
    expect(screen.getByText('Loading conversations…')).toBeTruthy()
    expect(transport.listCalls).toBe(0)
    unmount()

    const full = mount(transport)
    await screen.findByText('Today thread')
    expect(transport.listCalls).toBe(1)
    await act(async () => {
      fireEvent.click(screen.getByText('Today thread'))
    })
    fireEvent.click(screen.getByRole('button', { name: 'New' }))
    expect(full.getEngine().getSnapshot().threadId).toBeUndefined()
    full.unmount()

    const fresh = new TestTransport()
    fresh.threads = [thread({ id: 'fresh', title: 'Fresh thread', updatedAt: Date.now() })]
    const live = renderWithCopilot(<ThreadList />, { transport: fresh })
    expect(await screen.findByText('Fresh thread')).toBeTruthy()
    expect(headings()).toEqual(['Today'])
    expect(screen.queryByRole('button', { name: 'New' })).toBeNull()
    expect(document.querySelector('.nxcp-history')?.getAttribute('data-compact')).toBe('true')
    expect(getEngine).toBeDefined()
    live.unmount()
  })
})
