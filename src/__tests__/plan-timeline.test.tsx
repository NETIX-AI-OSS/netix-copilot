import { screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import { PlanTimeline } from '../components/plan-timeline'
import { makeStep, renderWithCopilot } from './helpers'

describe('PlanTimeline', () => {
  it('renders nothing when there are no steps', () => {
    const { container } = renderWithCopilot(<PlanTimeline hasPlan steps={[]} />)
    expect(container.querySelector('.nxcp-timeline')).toBeNull()
  })

  it('renders flat rows with status dots, args, title fallback and formatted durations', () => {
    renderWithCopilot(
      <PlanTimeline
        hasPlan
        steps={[
          makeStep('s1', {
            tool: 'realtime_data_retrieve',
            argsSummary: 'AHU-1',
            status: 'ok',
            durationMs: 210,
          }),
          makeStep('s2', { title: 'Run check', status: 'running', durationMs: 1500 }),
          makeStep('s3', { tool: 'write_action', status: 'awaiting_approval' }),
        ]}
      />,
    )
    expect(screen.getByText('Plan')).toBeTruthy()
    const rows = document.querySelectorAll('.nxcp-timeline .nxcp-step')
    expect(rows).toHaveLength(3)
    expect(rows[0]?.querySelector('.nxcp-dot')?.getAttribute('data-status')).toBe('ok')
    expect(rows[0]?.querySelector('.nxcp-step-tool')?.textContent).toBe('realtime_data_retrieve')
    expect(rows[0]?.querySelector('.nxcp-step-args')?.textContent).toBe('AHU-1')
    expect(rows[0]?.querySelector('.nxcp-step-duration')?.textContent).toBe('210 ms')
    expect(rows[1]?.querySelector('.nxcp-step-tool')?.textContent).toBe('Run check')
    expect(rows[1]?.querySelector('.nxcp-step-duration')?.textContent).toBe('1.5 s')
    expect(rows[2]?.querySelector('.nxcp-step-duration')).toBeNull()
  })

  it('labels the region as steps when the run had no plan', () => {
    renderWithCopilot(<PlanTimeline hasPlan={false} steps={[makeStep('s1', { tool: 'sql' })]} />)
    expect(screen.getByText('Steps')).toBeTruthy()
    expect(screen.queryByText('Plan')).toBeNull()
  })
})
