import { act, render, renderHook } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

import {
  useCopilotConfig,
  useCopilotEngine,
  useCopilotRegenerate,
  useCopilotRun,
} from '../adapters/context'
import type { CopilotThemeTokens } from '../adapters/types'
import { buildScope, resolveCopilotPrompt } from '../adapters/types'
import { copilotDeepLink } from '../adapters/url'
import { CopilotHttpError, isResourceError, joinUrl, requestJson } from '../transport/http'
import { modelTierMetadata } from '../types'
import { createFallbackTranslate, interpolate } from '../ui/i18n'
import { hostVariableTheme, themeToCssVars } from '../ui/theme'
import { COPILOT_Z_INDEX, COPILOT_Z_INDEX_NOTES } from '../ui/z-index'
import { copilotWrapper, errorResponse, jsonResponse, testAdapters, TestTransport } from './helpers'

describe('buildScope', () => {
  it('normalizes page context, omits empty parameter maps and passes host state through', () => {
    expect(buildScope(testAdapters().pageContext)).toEqual({
      app: 'test-ui',
      route: '/assets/17',
      organization_id: 7,
      user_id: 42,
      route_params: { assetId: '17' },
      search_params: { tab: 'health' },
      entity: { type: 'asset', id: '17', label: 'AHU-1' },
    })
    expect(
      buildScope({
        app: 'a',
        route: '/',
        routeParams: {},
        searchParams: {},
        user: { id: 1, organizationId: 2 },
        state: { selectedTags: ['t1'] },
      }),
    ).toEqual({
      app: 'a',
      route: '/',
      organization_id: 2,
      user_id: 1,
      state: { selectedTags: ['t1'] },
    })
  })
})

describe('resolveCopilotPrompt', () => {
  const context = { pageContext: testAdapters().pageContext, isFirstMessage: true }

  it('resolves untransformed, string-transformed, display-overridden and blank-guarded prompts', () => {
    expect(resolveCopilotPrompt('  what is the status?  ', undefined, context)).toEqual({
      display: 'what is the status?',
      wire: 'what is the status?',
    })
    expect(
      resolveCopilotPrompt('status?', (prompt) => `${prompt} WORK_ORDER_ID: 4242`, context),
    ).toEqual({ display: 'status?', wire: 'status? WORK_ORDER_ID: 4242' })
    expect(
      resolveCopilotPrompt(
        'status?',
        () => ({ wire: 'status? WO 1', display: 'status? (WO 1)' }),
        context,
      ),
    ).toEqual({ display: 'status? (WO 1)', wire: 'status? WO 1' })
    expect(resolveCopilotPrompt('keep me', () => '   ', context)).toEqual({
      display: 'keep me',
      wire: 'keep me',
    })
    expect(resolveCopilotPrompt('keep me', () => ({ wire: '', display: '' }), context)).toEqual({
      display: 'keep me',
      wire: 'keep me',
    })
  })

  it('passes thread metadata to the transform and skips it for blank input', () => {
    const transform = vi.fn(() => 'x')
    resolveCopilotPrompt('a', transform, { ...context, isFirstMessage: false, threadId: '9' })
    expect(transform).toHaveBeenCalledWith(
      'a',
      expect.objectContaining({ isFirstMessage: false, threadId: '9' }),
    )
    transform.mockClear()
    expect(resolveCopilotPrompt('   ', transform, context)).toEqual({ display: '', wire: '' })
    expect(transform).not.toHaveBeenCalled()
  })
})

describe('http helpers', () => {
  it('joins relative paths without doubling slashes and leaves absolute URLs untouched', () => {
    expect(joinUrl('https://x.example.com/', '/api/y/')).toBe('https://x.example.com/api/y/')
    expect(joinUrl('https://x.example.com', 'api/y/')).toBe('https://x.example.com/api/y/')
    expect(joinUrl('https://x.example.com', 'https://other/z')).toBe('https://other/z')
  })

  it('classifies DRF 404s as resource errors and router 404/405/501 as missing routes', () => {
    const resource = new CopilotHttpError(404, JSON.stringify({ detail: 'No such thread.' }))
    expect(resource.isRouteMissing).toBe(false)
    expect(resource.isResourceError).toBe(true)
    expect(resource.detail).toBe('No such thread.')
    expect(resource.message).toBe('No such thread.')
    expect(isResourceError(resource)).toBe(true)

    expect(new CopilotHttpError(404, '').message).toMatch(/status 404/)
    expect(new CopilotHttpError(500, '').isRouteMissing).toBe(false)
    expect(new CopilotHttpError(403, '').isRouteMissing).toBe(false)

    // Router/proxy/malformed bodies on 404 and any 405/501 remain missing-route errors.
    for (const [status, body] of [
      [404, ''],
      [404, '<html>404</html>'],
      [404, '{not valid json'],
      [404, '[{"detail":"x"}]'],
      [404, '{"error":"nope"}'],
      [404, '{"detail":""}'],
      [404, '{"detail":{"nested":1}}'],
      [405, JSON.stringify({ detail: 'Method "POST" not allowed.' })],
      [501, JSON.stringify({ detail: 'Not implemented.' })],
    ] as const) {
      const err = new CopilotHttpError(status, body)
      expect(err.isRouteMissing).toBe(true)
      if (status === 404) expect(isResourceError(err)).toBe(false)
    }
  })

  it('handles HTTP errors, empty 204 bodies, optional async auth tokens and global fetch', async () => {
    const failFetch = vi.fn(async () => errorResponse(403, 'forbidden'))
    await expect(
      requestJson({ baseUrl: 'https://x', fetchImpl: failFetch as never }, '/a/'),
    ).rejects.toMatchObject({ status: 403, body: 'forbidden' })

    const emptyFetch = vi.fn(async () => ({
      ok: true,
      status: 204,
      headers: new Headers(),
      text: async () => '',
    }))
    await expect(
      requestJson({ baseUrl: 'https://x', fetchImpl: emptyFetch as never }, '/a/'),
    ).resolves.toEqual({})

    const okFetch = vi.fn(async () => jsonResponse({ ok: true }))
    await requestJson({ baseUrl: 'https://x', fetchImpl: okFetch as never }, '/a/')
    expect(
      (
        (okFetch.mock.calls[0] as unknown as [string, RequestInit])[1].headers as Record<
          string,
          string
        >
      ).Authorization,
    ).toBeUndefined()

    await requestJson(
      { baseUrl: 'https://x', fetchImpl: okFetch as never, getAuthToken: async () => 'later' },
      '/a/',
    )
    expect(
      (
        (okFetch.mock.calls[1] as unknown as [string, RequestInit])[1].headers as Record<
          string,
          string
        >
      ).Authorization,
    ).toBe('Bearer later')

    const globalSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(jsonResponse({ ok: 1 }))
    await expect(requestJson({ baseUrl: 'https://x' }, '/a/')).resolves.toEqual({ ok: 1 })
    globalSpy.mockRestore()
  })
})

describe('i18n, theme, url, z-index and tier metadata', () => {
  it('interpolates placeholders and falls back with host overrides', () => {
    expect(interpolate('{a} then {b} {missing}', { a: 1, b: 'two' })).toBe('1 then two {missing}')
    expect(createFallbackTranslate()('nope.nothing')).toBe('nope.nothing')
    expect(createFallbackTranslate({ 'copilot.dock.title': 'Aura' })('copilot.dock.title')).toBe(
      'Aura',
    )
  })

  it('maps theme tokens to CSS variables and derives hostVariableTheme with overrides', () => {
    expect(Object.keys(themeToCssVars({}))).toEqual([])
    expect(
      themeToCssVars({ accent: '#111', radius: '4px', radiusXl: '20px', colorScheme: 'dark' }),
    ).toEqual({
      '--nxcp-accent': '#111',
      '--nxcp-radius': '4px',
      '--nxcp-radius-xl': '20px',
      colorScheme: 'dark',
    })
    const theme = hostVariableTheme({ domainCafm: 'var(--brand-cafm)' })
    expect(theme.surface).toBe('var(--card, #ffffff)')
    expect(theme.domainCafm).toBe('var(--brand-cafm)')
    expect(theme.colorScheme).toBeUndefined()
  })

  it('paints the dock elevation from shadow unless elev3 is given', () => {
    const elevation = (theme: CopilotThemeTokens) =>
      (themeToCssVars(theme) as Record<string, string>)['--nxcp-elev-3']
    expect(elevation({ shadow: 'none' })).toBe('none')
    expect(elevation({ elev3: 'inset 0 0 0 1px red', shadow: 'none' })).toBe('inset 0 0 0 1px red')
    expect(elevation(hostVariableTheme({ shadow: 'none' }))).toBe('none')
    expect(elevation(hostVariableTheme({ shadow: 'none', elev3: '0 0 1px red' }))).toBe(
      '0 0 1px red',
    )
    expect(elevation(hostVariableTheme())).toContain('var(--elev-3,')
  })

  it('builds deep links, orders z-index layers safely and resolves model tier metadata', () => {
    expect(copilotDeepLink()).toBe('/?ai_open=1')
    expect(copilotDeepLink('55')).toBe('/?ai_open=1&thread=55')
    expect(copilotDeepLink('55', '/systems/lake')).toBe('/systems/lake?ai_open=1&thread=55')

    expect(COPILOT_Z_INDEX.dock).toBeGreaterThan(COPILOT_Z_INDEX_NOTES.vizUiMaxChrome)
    for (const layer of Object.values(COPILOT_Z_INDEX)) {
      expect(layer).toBeLessThan(COPILOT_Z_INDEX_NOTES.sonnerToaster)
    }
    expect(COPILOT_Z_INDEX.dock).toBeLessThan(COPILOT_Z_INDEX.launcher)
    expect(COPILOT_Z_INDEX.launcher).toBeLessThan(COPILOT_Z_INDEX.popover)
    expect(COPILOT_Z_INDEX.popover).toBeLessThan(COPILOT_Z_INDEX.overlay)

    expect(modelTierMetadata('high')).toEqual({ key: 'high', label: 'High 5x', multiplier: 5 })
    expect(modelTierMetadata('unknown' as never).key).toBe('base')
  })
})

describe('provider hooks and guards', () => {
  it('explains itself when a hook is used outside CopilotProvider', () => {
    const Orphan = () => {
      useCopilotEngine()
      return null
    }
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    expect(() => render(<Orphan />)).toThrow(/inside <CopilotProvider>/)
    spy.mockRestore()
  })

  it('exposes latest run, config and ignores regenerate for an unknown turn id', async () => {
    const transport = new TestTransport()
    const wrapper = copilotWrapper({
      transport,
      config: {
        baseUrl: 'https://ml.example.com',
        teardownGraceMs: 5,
        maxResumeAttempts: 2,
        resumeDelayMs: 0,
        conversationSurface: 'embed',
        slowRunThresholdMs: 5000,
      },
    })
    const { result } = renderHook(
      () => ({
        run: useCopilotRun(),
        config: useCopilotConfig(),
        engine: useCopilotEngine(),
        regenerate: useCopilotRegenerate(),
      }),
      { wrapper },
    )
    expect(result.current.run).toBeUndefined()
    expect(result.current.config.conversationSurface).toBe('embed')

    act(() => result.current.regenerate('missing-turn'))
    expect(transport.inputs).toHaveLength(0)

    await act(async () => {
      await result.current.engine.send('hello')
    })
    expect(result.current.run?.turnId).toBe('t1')
  })
})
