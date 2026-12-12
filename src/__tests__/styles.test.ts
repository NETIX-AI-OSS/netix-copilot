// Stylesheet invariants: widened tokens derive from v0.3 tokens, no literal colours leak
// outside the token block, rotated chevrons use physical edges, and trace tokens declare no fallbacks.

import { describe, expect, it } from 'vitest'

import { COPILOT_CSS } from '../ui/styles'

const tokenBlock = COPILOT_CSS.slice(0, COPILOT_CSS.indexOf('}'))

describe('COPILOT_CSS', () => {
  it('derives the widened tokens from the v0.3 host tokens', () => {
    for (const pattern of [
      /--nxcp-surface-3: color-mix\(in srgb, var\(--nxcp-surface-muted\)/,
      /--nxcp-border-strong: color-mix\(in srgb, var\(--nxcp-border\)/,
      /--nxcp-text-tertiary: color-mix\(in srgb, var\(--nxcp-text-muted\)/,
      /--nxcp-accent-subtle: color-mix\(in srgb, var\(--nxcp-accent\)/,
      /--nxcp-focus-ring: 0 0 0 3px color-mix\(in srgb, var\(--nxcp-accent\)/,
    ]) {
      expect(tokenBlock).toMatch(pattern)
    }
  })

  it('paints nothing outside the token block in a literal brand or hex colour', () => {
    const rules = COPILOT_CSS.slice(tokenBlock.length)
    expect(rules).not.toMatch(/rgba\(29, 99, 224/)
    expect(rules).not.toMatch(/#[0-9a-f]{3,8}\b/i)
  })

  it('draws both chevrons with physical edges so rotation stays coherent under RTL', () => {
    for (const selector of ['.nxcp-chevron {', '.nxcp-tier-chevron {']) {
      const start = COPILOT_CSS.indexOf(selector)
      const rule = COPILOT_CSS.slice(start, COPILOT_CSS.indexOf('}', start))
      expect(rule).toContain('border-right: 1.5px solid currentColor')
      expect(rule).toContain('border-bottom: 1.5px solid currentColor')
      expect(rule).not.toContain('border-inline-end')
    }
  })

  it('leaves no fallback value on trace tokens', () => {
    expect(COPILOT_CSS).not.toMatch(/var\(--nxcp-[\w-]+, /)
  })
})
