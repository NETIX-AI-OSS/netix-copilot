import { screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import { AgentCard } from '../components/agent-card'
import type { PlanStep } from '../types'
import { makeStep, renderWithCopilot } from './helpers'

const agentStep = (extra: Partial<PlanStep>): PlanStep =>
  makeStep('call-1', {
    title: 'call_facilities_agent',
    tool: 'call_facilities_agent',
    status: 'running',
    ...extra,
  })

describe('AgentCard', () => {
  it('names the specialist, its domain and the task the orchestrator gave it', () => {
    renderWithCopilot(<AgentCard step={agentStep({ task: 'Retrieve readings for AHU-01' })} />)
    const card = screen.getByRole('region', { name: 'Facilities specialist' })
    expect(card.dataset.domain).toBe('netix')
    expect(card.querySelector('.nxcp-agent-domain')?.textContent).toBe('NETIX.AI')
    expect(card.querySelector('.nxcp-agent-task')?.textContent).toBe(
      'Task: Retrieve readings for AHU-01',
    )
    expect(card.querySelector('.nxcp-glyph')?.getAttribute('data-glyph')).toBe('ring')
    expect(card.textContent).toContain('Running')
  })

  it('puts a CAFM specialist on the CAFM lane from its class spelling', () => {
    renderWithCopilot(
      <AgentCard step={agentStep({ tool: undefined, kind: 'agent', agent: 'WorkOrdersAgent' })} />,
    )
    const card = screen.getByRole('region', { name: 'Work orders specialist' })
    expect(card.dataset.domain).toBe('cafm')
    expect(card.querySelector('.nxcp-agent-domain')?.textContent).toBe('CAFM AI')
  })

  it('shows refining feedback, reported duration, live elapsed time and nested children', () => {
    const { rerenderInProvider } = renderWithCopilot(
      <AgentCard
        step={agentStep({
          status: 'ok',
          feedback: 'Include the standby unit too',
          durationMs: 3400,
        })}
      />,
    )
    expect(screen.getByText('Refining').closest('p')?.textContent).toBe(
      'Refining · Include the standby unit too',
    )
    expect(document.querySelector('.nxcp-agent-duration')?.textContent).toBe('3.4 s')
    expect(document.querySelector('.nxcp-glyph')?.getAttribute('data-glyph')).toBe('tick')

    rerenderInProvider(
      <AgentCard step={agentStep({ startedAt: 10_000 })} nowMs={12_500}>
        <ol className='nested'>
          <li>child</li>
        </ol>
      </AgentCard>,
    )
    expect(document.querySelector('.nxcp-agent-duration')?.textContent).toBe('2.5 s')
    expect(document.querySelector('.nxcp-agent .nested')?.textContent).toBe('child')
  })
})
