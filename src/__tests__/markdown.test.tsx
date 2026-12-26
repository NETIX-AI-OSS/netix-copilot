import { fireEvent, render, screen } from '@testing-library/react'
import { renderToString } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

import { Markdown, parseBlocks } from '../components/markdown'

function html(text: string, streaming = false): string {
  const { container } = render(<Markdown text={text} streaming={streaming} />)
  return container.innerHTML
}

describe('parseBlocks', () => {
  it('splits headings, paragraphs, lists, quotes, rules and fences', () => {
    const blocks = parseBlocks('# Title\n\nSome text\n\n- one\n- two\n\n> quoted\n\n---')
    expect(blocks.map((block) => block.kind)).toEqual([
      'heading',
      'paragraph',
      'list',
      'quote',
      'rule',
    ])
    expect(parseBlocks('')).toEqual([])
  })

  it.each([
    ['```sql\nSELECT 1', { kind: 'code', closed: false, language: 'sql', lines: ['SELECT 1'] }],
    ['```\nx\n```', { kind: 'code', closed: true, lines: ['x'] }],
    ['1. a\n2. b', { kind: 'list', ordered: true, items: ['a', 'b'] }],
    ['- a', { kind: 'list', ordered: false, items: ['a'] }],
  ])('parses %j', (input, expected) => {
    expect(parseBlocks(input)[0]).toMatchObject(expected)
  })
})

describe('Markdown', () => {
  it('renders inline formatting, soft line breaks and block elements', () => {
    const output = html(
      '## Second\n\na **bold**, *italic*, `code`\nline two\n\n1. first\n2. second\n\n> note\n\n---\n\n```sql\nSELECT 1\n```',
    )
    expect(output).toContain('<h2>Second</h2>')
    expect(output).toContain('<strong>bold</strong>')
    expect(output).toContain('<em>italic</em>')
    expect(output).toContain('<code>code</code>')
    expect(output).toContain('<br>')
    expect(output).toContain('<ol><li>first</li><li>second</li></ol>')
    expect(output).toContain('<blockquote>note</blockquote>')
    expect(output).toContain('<hr>')
    expect(output).toContain(
      '<pre data-closed="true"><code data-language="sql">SELECT 1</code></pre>',
    )
  })

  it('keeps unterminated inline markers literal mid-stream and promotes once closed', () => {
    expect(html('progress **half and `npm')).toBe('<p>progress **half and `npm</p>')
    expect(html('The answer is **four**')).toContain('<strong>four</strong>')
  })

  it('draws the streaming caret on empty input and on the trailing block', () => {
    expect(html('', true)).toContain('nxcp-caret')
    expect(html('```ts\nconst x = 1', true)).toContain('data-closed="false"')
    expect(html('```ts\nconst x = 1', true)).toContain('nxcp-caret')
    expect(html('> quote', true)).toContain('<blockquote>quote<span class="nxcp-caret"')
    expect(html('---', true)).toContain('<hr><span class="nxcp-caret"')
  })

  it('renders safe external and relative links while refusing javascript: URLs and raw HTML', () => {
    render(
      <Markdown text='[docs](https://example.com/x) [wo](/work-orders/12) [bad](javascript:alert(1)) <img src=x onerror=alert(1)>' />,
    )
    const external = screen.getByRole('link', { name: 'docs' })
    expect(external.getAttribute('href')).toBe('https://example.com/x')
    expect(external.getAttribute('rel')).toContain('noopener')
    expect(screen.getByRole('link', { name: 'wo' }).getAttribute('href')).toBe('/work-orders/12')
    expect(screen.queryByRole('link', { name: 'bad' })).toBeNull()
    expect(screen.getByText(/\[bad\]/)).toBeTruthy()
    expect(document.querySelector('img')).toBeNull()
  })
})

describe('Markdown onNavigate', () => {
  function setup(href: string) {
    const onNavigate = vi.fn()
    render(<Markdown text={`[go](${href})`} onNavigate={onNavigate} />)
    const link = screen.getByRole('link', { name: 'go' })
    // Reports whether the link handled the click itself, then stops jsdom from navigating.
    const handles = (init?: MouseEventInit) => {
      let handled = false
      const stop = (event: Event) => {
        handled = event.defaultPrevented
        event.preventDefault()
      }
      window.addEventListener('click', stop, { once: true })
      fireEvent.click(link, init)
      return handled
    }
    return { onNavigate, link, handles }
  }

  it.each([
    ['/work-orders/12?tab=log#last', '/work-orders/12?tab=log#last'],
    [`${window.location.origin}/assets/17?x=1`, '/assets/17?x=1'],
  ])('hands a plain click on %s to the host router', (href, target) => {
    const { onNavigate, link, handles } = setup(href)
    expect(link.getAttribute('href')).toBe(href)
    expect(link.getAttribute('target')).toBeNull()
    expect(handles()).toBe(true)
    expect(onNavigate).toHaveBeenCalledExactlyOnceWith(target)
  })

  it.each([
    { ctrlKey: true },
    { metaKey: true },
    { shiftKey: true },
    { altKey: true },
    { button: 1 },
  ])('leaves a click with %j to the browser', (init) => {
    const { onNavigate, handles } = setup('/work-orders/12')
    expect(handles(init)).toBe(false)
    expect(onNavigate).not.toHaveBeenCalled()
  })

  // The last two resolve to this origin, but with a path a router would read as another host.
  it.each([
    'https://example.com/x',
    '//evil.example/x',
    '/\\evil.example/x',
    'mailto:a@example.com',
    '/.//evil.example/x',
    `${window.location.origin}//evil.example/x`,
  ])('opens %s in a new tab without calling the host', (href) => {
    const { onNavigate, link, handles } = setup(href)
    expect(link.getAttribute('target')).toBe('_blank')
    expect(link.getAttribute('rel')).toBe('noreferrer noopener')
    expect(handles()).toBe(false)
    expect(onNavigate).not.toHaveBeenCalled()
  })

  it('hydrates server markup without a mismatch, then handles the in-app link', () => {
    const onNavigate = vi.fn()
    const answer = <Markdown text='[go](/work-orders/12)' onNavigate={onNavigate} />
    const container = document.createElement('div')
    vi.stubGlobal('window', undefined)
    try {
      container.innerHTML = renderToString(answer)
    } finally {
      vi.unstubAllGlobals()
    }
    document.body.append(container)
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    render(answer, { container, hydrate: true })
    expect(consoleError).not.toHaveBeenCalled()
    consoleError.mockRestore()

    const link = screen.getByRole('link', { name: 'go' })
    expect(link.getAttribute('target')).toBeNull()
    fireEvent.click(link)
    expect(onNavigate).toHaveBeenCalledExactlyOnceWith('/work-orders/12')
  })

  it('opens an in-app link in a new tab when the host gives no callback', () => {
    render(<Markdown text='[go](/work-orders/12)' />)
    expect(screen.getByRole('link', { name: 'go' }).getAttribute('target')).toBe('_blank')
  })

  it.each(['## [go](/a)', '- [go](/a)', '> [go](/a)'])('covers links inside %j', (text) => {
    const onNavigate = vi.fn()
    render(<Markdown text={text} onNavigate={onNavigate} />)
    fireEvent.click(screen.getByRole('link', { name: 'go' }))
    expect(onNavigate).toHaveBeenCalledWith('/a')
  })
})
