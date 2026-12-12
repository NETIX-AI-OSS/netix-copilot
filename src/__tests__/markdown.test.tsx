import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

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
