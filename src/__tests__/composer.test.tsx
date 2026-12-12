// Composer, TierMenu, ModelTierSelector and UsageMeter.

import { act, fireEvent, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

import { useCopilotState } from '../adapters/context'
import type { CopilotPageContext } from '../adapters/types'
import { Composer } from '../components/composer'
import { ModelTierSelector } from '../components/model-tier-selector'
import { renderWithCopilot, testAdapters, TestTransport } from './helpers'

function pageContext(patch: Partial<CopilotPageContext>): CopilotPageContext {
  const next = { ...testAdapters().pageContext, ...patch }
  if (patch.entity === undefined) delete next.entity
  return next
}

function TurnSpy() {
  const turn = useCopilotState().turns[0]
  if (!turn) return null
  return (
    <div>
      <span data-testid='bubble'>{turn.prompt}</span>
      <span data-testid='wire'>{turn.wirePrompt ?? turn.prompt}</span>
    </div>
  )
}

describe('Composer context chip', () => {
  it('shows the entity label, toggles inclusion and passes includeContext to transformPrompt', async () => {
    const transformPrompt = vi.fn((prompt: string) => `${prompt} WORK_ORDER_ID: 4242`)
    const transport = new TestTransport()
    const { getEngine } = renderWithCopilot(
      <>
        <Composer />
        <TurnSpy />
      </>,
      { adapters: { transformPrompt }, transport },
    )

    const chip = screen.getByRole('button', { name: 'Page context: AHU-1' })
    expect(chip.getAttribute('aria-pressed')).toBe('true')
    expect(chip.getAttribute('data-state')).toBe('on')
    expect(chip.querySelector('.nxcp-context-chip-label')?.textContent).toBe('@AHU-1')
    expect(chip.querySelector('.nxcp-context-chip-label')?.getAttribute('dir')).toBe('ltr')

    fireEvent.click(chip)
    expect(getEngine().getSnapshot().contextEnabled).toBe(false)
    expect(chip.getAttribute('aria-pressed')).toBe('false')
    expect(chip.getAttribute('data-state')).toBe('off')

    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'hi' } })
    await act(async () => {
      fireEvent.keyDown(screen.getByLabelText('Message'), { key: 'Enter' })
    })
    expect(transformPrompt).toHaveBeenCalledWith(
      'hi',
      expect.objectContaining({ includeContext: false }),
    )
    expect(transport.inputs[0]?.prompt).toBe('hi WORK_ORDER_ID: 4242')
    expect(transport.inputs[0]?.scope).toMatchObject({ app: 'test-ui', organization_id: 7 })
    expect(screen.getByTestId('bubble').textContent).toBe('hi')
    expect(screen.getByTestId('wire').textContent).toBe('hi WORK_ORDER_ID: 4242')
  })

  it.each<[Partial<CopilotPageContext>, string | null]>([
    [{ entity: { type: 'asset', id: 17 } }, 'Page context: asset 17'],
    [{ state: { module: 'alarms' } }, 'Page context: alarms'],
    [{}, null],
  ])('falls back cleanly for pageContext %j', (patch, expectedName) => {
    renderWithCopilot(<Composer />, { adapters: { pageContext: pageContext(patch) } })
    if (expectedName === null) {
      expect(document.querySelector('.nxcp-context-chip')).toBeNull()
    } else {
      expect(screen.getByRole('button', { name: expectedName })).toBeTruthy()
    }
  })
})

describe('Composer input, send/stop and surrounding chrome', () => {
  it('enables Send on input, ignores Shift+Enter, clears after send and flips to Stop', async () => {
    const transport = new TestTransport()
    const { getEngine } = renderWithCopilot(<Composer />, { transport })
    const box = screen.getByLabelText('Message') as HTMLTextAreaElement

    expect(box.rows).toBe(1)
    expect(screen.getByRole('button', { name: 'Send' }).hasAttribute('disabled')).toBe(true)
    expect(document.querySelector('.nxcp-disclaimer')?.textContent).toContain(
      'Answers can be wrong',
    )

    fireEvent.change(box, { target: { value: 'line 1\nline 2' } })
    expect(Number.parseInt(box.style.height, 10)).toBeLessThanOrEqual(120)
    await act(async () => {
      fireEvent.keyDown(box, { key: 'Enter', shiftKey: true })
    })
    expect(transport.inputs).toHaveLength(0)

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    })
    expect(box.value).toBe('')
    expect(document.querySelector('.nxcp-disclaimer')).toBeNull()

    const stop = screen.getByRole('button', { name: 'Stop' })
    expect(stop.getAttribute('data-busy')).toBe('true')
    await act(async () => {
      fireEvent.click(stop)
    })
    expect(transport.cancelled).toEqual(['t1'])
    expect(getEngine().getSnapshot().turns[0]?.run.cancellation?.status).toBe('requested')
    expect(screen.getByRole('button', { name: 'Stopping…' })).toBeTruthy()
  })

  it('switches placeholder and disables Send while offline', () => {
    renderWithCopilot(<Composer />)
    act(() => window.dispatchEvent(new Event('offline')))
    expect((screen.getByLabelText('Message') as HTMLTextAreaElement).placeholder).toMatch(
      /^Offline\./,
    )
    expect(screen.getByRole('button', { name: 'Send' }).hasAttribute('disabled')).toBe(true)
    act(() => window.dispatchEvent(new Event('online')))
  })

  it('replaces the composer with a read-only briefing notice', async () => {
    const transport = new TestTransport()
    transport.readOnly = true
    const { getEngine } = renderWithCopilot(<Composer />, { transport })
    await act(async () => {
      await getEngine().loadThread('shared-briefing')
    })
    expect(screen.getByText('This briefing was shared with you as read-only.')).toBeTruthy()
    expect(screen.queryByLabelText('Message')).toBeNull()
  })

  it('focuses the box from a press on the card surface without stealing presses from controls', () => {
    renderWithCopilot(<Composer />)
    const box = screen.getByRole('textbox', { name: 'Message' }) as HTMLTextAreaElement
    fireEvent.change(box, { target: { value: 'draft' } })
    box.blur()
    fireEvent.mouseDown(document.querySelector('.nxcp-composer-toolbar') as HTMLElement)
    expect(document.activeElement).toBe(box)
    expect(box.selectionStart).toBe(5)

    box.blur()
    const tier = screen.getByRole('button', { name: /^Response quality/ })
    expect(fireEvent.mouseDown(tier)).toBe(true)
    expect(document.activeElement).not.toBe(box)
  })

  it('renders host meta beneath the card without polluting the tier menu', () => {
    renderWithCopilot(<Composer meta={<span>Powered by Test</span>} />)
    expect(document.querySelector('.nxcp-compose-foot')?.textContent).toBe('Powered by Test')
    fireEvent.click(screen.getByRole('button', { name: /^Response quality/ }))
    const menu = screen.getByRole('dialog', { name: 'Response quality' })
    expect(menu.textContent).not.toContain('Powered by Test')
    expect(screen.getAllByRole('radio')).toHaveLength(3)
    expect(screen.queryByRole('button', { name: /^Usage/ })).toBeNull()
  })
})

describe('TierMenu, ModelTierSelector and UsageMeter', () => {
  it('translates tier options, closes on Escape or outside click and restores focus', () => {
    renderWithCopilot(<Composer />, { adapters: { t: (key) => `T:${key}` } })
    const pill = screen.getByRole('button', { name: 'T:copilot.tier.label: T:copilot.tier.base' })
    fireEvent.click(pill)
    expect(
      screen.getByRole('radio', { name: 'T:copilot.tier.base' }).getAttribute('aria-checked'),
    ).toBe('true')
    expect(screen.getByRole('radio', { name: 'T:copilot.tier.high' })).toBeTruthy()
    expect(screen.getByRole('radio', { name: 'T:copilot.tier.max' })).toBeTruthy()

    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(pill)

    fireEvent.click(pill)
    fireEvent.mouseDown(document.body)
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('lets ModelTierSelector switch tiers and locks once a turn is created', async () => {
    const { getEngine } = renderWithCopilot(<ModelTierSelector className='custom' />)
    const select = screen.getByRole('combobox', { name: 'Response quality' }) as HTMLSelectElement
    expect(select.closest('label')?.className).toContain('custom')
    expect(select.value).toBe('base')
    expect(select.disabled).toBe(false)

    fireEvent.change(select, { target: { value: 'max' } })
    expect(getEngine().getSnapshot().modelTier).toBe('max')

    await act(async () => {
      await getEngine().send('lock it')
    })
    expect(select.disabled).toBe(true)
    expect(select.closest('label')?.getAttribute('data-locked')).toBe('true')
    expect(select.closest('label')?.getAttribute('title')).toBe('Locked for this conversation')
  })

  it('renders calls, cost, model and high/low context levels in UsageMeter and handles bad locales', async () => {
    const transport = new TestTransport()
    const { getEngine } = renderWithCopilot(<Composer />, {
      transport,
      adapters: { locale: 'not_a_valid_locale!!!' },
    })
    await act(async () => {
      await getEngine().send('measure')
    })
    transport.emit({
      event: {
        type: 'usage',
        usage: {
          tokensIn: 190_000,
          tokensOut: 100,
          contextWindow: 200_000,
          calls: 3,
          costUsd: 0.0123,
          model: 'gpt-4.1',
        },
      },
    })
    const meter = screen.getByRole('button', { name: 'Usage: Context window 95%' })
    expect(meter.dataset.level).toBe('high')
    fireEvent.click(meter)
    const dialog = screen.getByRole('dialog', { name: 'Usage' })
    expect(dialog.textContent).toContain('Model calls3')
    expect(dialog.textContent).toContain('Cost$0.0123')
    expect(dialog.textContent).toContain('Modelgpt-4.1')
    expect(dialog.textContent).toContain('190000 of 200000 tokens')
  })
})
