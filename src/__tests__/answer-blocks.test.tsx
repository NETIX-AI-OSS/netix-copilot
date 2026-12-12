import { render } from '@testing-library/react'
import type { ReactNode } from 'react'
import { describe, expect, it } from 'vitest'

import { AnswerBlocks } from '../components/answer-blocks'
import { Markdown } from '../components/markdown'

function answer(children: ReactNode) {
  const utils = render(<AnswerBlocks>{children}</AnswerBlocks>)
  const root = () => utils.container.querySelector('.nxcp-answer') as HTMLElement
  return { ...utils, root }
}

const md = (text: string, streaming = false) =>
  answer(<Markdown text={text} streaming={streaming} />)
const READINGS = '- Supply fan: On\n- Supply air temperature: 17.7°C'

describe('AnswerBlocks key-value lists', () => {
  it('turns a label: value list into label and value spans and preserves bold labels', () => {
    const { root } = md(READINGS)
    const list = root().querySelector('ul') as HTMLElement
    expect(list.classList.contains('nxcp-kv')).toBe(true)
    const rows = [...list.querySelectorAll('li')].map((item) => [
      item.querySelector('.nxcp-kv-label')?.textContent,
      item.querySelector('.nxcp-kv-value')?.textContent?.trim(),
    ])
    expect(rows).toEqual([
      ['Supply fan:', 'On'],
      ['Supply air temperature:', '17.7°C'],
    ])

    const bold = md('- **Supply fan**: On\n- **Mode**: *Auto*')
    expect([...bold.root().querySelectorAll('.nxcp-kv-label')].map((el) => el.innerHTML)).toEqual([
      '<strong>Supply fan</strong>:',
      '<strong>Mode</strong>:',
    ])
    expect(bold.root().querySelector('.nxcp-kv-value em')?.textContent).toBe('Auto')
  })

  it.each(['- Supply fan: On\n- Check the filter', '- **Supply fan: On**', '- a: b', '- See: '])(
    'leaves non-kv list untouched: %j',
    (text) => {
      const { root } = md(text)
      expect(root().querySelector('.nxcp-kv')).toBeNull()
      expect(root().querySelector('.nxcp-kv-label')).toBeNull()
    },
  )

  it('skips outer items holding a nested list while still enhancing the inner kv list', () => {
    const { root } = answer(
      <ul>
        <li>
          Fans:{' '}
          <ul>
            <li>Supply: On</li>
          </ul>
        </li>
      </ul>,
    )
    expect(root().querySelector(':scope > ul')?.classList.contains('nxcp-kv')).toBe(false)
    expect(root().querySelector('li li')?.parentElement?.classList.contains('nxcp-kv')).toBe(true)
  })
})

describe('AnswerBlocks tables and lede', () => {
  it('wraps a table once in a scroller and marks numeric cells', () => {
    const table = (
      <table>
        <thead>
          <tr>
            <th>Asset</th>
            <th>kWh</th>
            <th>2024</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>AHU-1</td>
            <td>1,204.5</td>
            <td>-3%</td>
          </tr>
          <tr>
            <td>Total</td>
            <td>17.7 °C</td>
            <td>n/a</td>
          </tr>
        </tbody>
      </table>
    )
    const { root, rerender } = answer(table)
    expect(root().querySelector(':scope > .nxcp-answer-scroll > table')).toBeTruthy()
    expect(
      [...root().querySelectorAll('.nxcp-answer-num')].map((cell) => cell.textContent),
    ).toEqual(['2024', '1,204.5', '-3%', '17.7 °C'])
    rerender(<AnswerBlocks>{table}</AnswerBlocks>)
    expect(root().querySelectorAll('.nxcp-answer-scroll')).toHaveLength(1)
  })

  it.each<[string, boolean, boolean]>([
    [`AHU-1 is running normally.\n\n${READINGS}`, false, true],
    ['AHU-1 is running normally.\n\n## Readings', false, true],
    ['AHU-1 is running normally.\n\n- Supply', true, true],
    ['AHU-1 is running normally.\n\nNothing else to report.', false, false],
    ['AHU-1 is running normally.', false, false],
    [`## Readings\n\n${READINGS}`, false, false],
    [`${'AHU-1 is running normally. '.repeat(7)}\n\n${READINGS}`, false, false],
  ])('marks lede=%s when streaming=%s for %j', (text, streaming, expected) => {
    const { root } = md(text, streaming)
    expect(root().firstElementChild?.classList.contains('nxcp-answer-lede')).toBe(expected)
  })
})

describe('AnswerBlocks streaming and host markup', () => {
  it('defers kv enhancement until streaming finishes and stays idempotent across rerenders', () => {
    const full = `AHU-1 is running normally.\n\n${READINGS}\n\nAll readings are within range.`
    const { root, rerender } = md(
      'AHU-1 is running normally.\n\n- Supply fan: On\n- Supply air',
      true,
    )
    expect(root().querySelector('.nxcp-kv')).toBeNull()
    expect(root().querySelector('ul > li:last-child > .nxcp-caret')).toBeTruthy()

    rerender(
      <AnswerBlocks>
        <Markdown text={full} streaming />
      </AnswerBlocks>,
    )
    expect(root().querySelector('.nxcp-kv')).toBeNull()
    expect(root().lastElementChild?.lastElementChild?.className).toBe('nxcp-caret')

    for (let pass = 0; pass < 2; pass += 1) {
      rerender(
        <AnswerBlocks>
          <Markdown text={full} />
        </AnswerBlocks>,
      )
      expect(root().querySelector('.nxcp-caret')).toBeNull()
      expect(root().querySelectorAll('.nxcp-kv')).toHaveLength(1)
      expect(root().querySelectorAll('.nxcp-kv-label')).toHaveLength(2)
      expect(root().querySelector('.nxcp-kv-value .nxcp-kv-label')).toBeNull()
    }
  })

  it('survives token-by-token streaming including bare list markers', () => {
    const text = 'Readings:\n\n- **Supply fan**: On\n- Supply air temperature: 17.7°C\n\nDone.'
    const { root, rerender } = md(text.slice(0, 3), true)
    for (let cut = 4; cut <= text.length; cut += 1) {
      rerender(
        <AnswerBlocks>
          <Markdown text={text.slice(0, cut)} streaming />
        </AnswerBlocks>,
      )
      expect(root().querySelectorAll('.nxcp-caret')).toHaveLength(1)
      expect(root().querySelector('.nxcp-kv')).toBeNull()
    }
    rerender(
      <AnswerBlocks>
        <Markdown text={text} />
      </AnswerBlocks>,
    )
    expect(root().textContent).toBe('Readings:Supply fan: OnSupply air temperature: 17.7°CDone.')
    expect(root().querySelector('.nxcp-kv-label')?.innerHTML).toBe('<strong>Supply fan</strong>:')
  })

  it('waits for a host fragment sibling caret before enhancing host markup', () => {
    const fragment = (
      <ul>
        <li>Supply fan: On</li>
      </ul>
    )
    const { root, rerender } = answer(
      <>
        {fragment}
        <span className='nxcp-caret' aria-hidden='true' />
      </>,
    )
    expect(root().querySelector('.nxcp-kv')).toBeNull()
    rerender(<AnswerBlocks>{fragment}</AnswerBlocks>)
    expect(root().querySelector('.nxcp-caret')).toBeNull()
    expect(root().querySelector('ul.nxcp-kv .nxcp-kv-label')?.textContent).toBe('Supply fan:')
    expect(root().querySelector('ul.nxcp-kv .nxcp-kv-value')?.textContent).toBe(' On')
  })
})
