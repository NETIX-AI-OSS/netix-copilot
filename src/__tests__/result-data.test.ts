// result_data arrives in multiple shapes (object tables, arrays, scalars, JSON strings).

import { describe, expect, it } from 'vitest'

import { formatResultCell, normalizeResultData } from '../transport/result-data'

describe('normalizeResultData', () => {
  it('reads { columns, data } and row aliases, preserving the raw payload', () => {
    const raw = {
      columns: ['technician', 'closed'],
      data: [
        { technician: 'Ali', closed: 12 },
        { technician: 'Sam', closed: 9 },
      ],
    }
    expect(normalizeResultData(raw)).toEqual({
      columns: ['technician', 'closed'],
      rows: [
        { technician: 'Ali', closed: 12 },
        { technician: 'Sam', closed: 9 },
      ],
      raw,
    })
    for (const key of ['rows', 'records', 'results']) {
      expect(normalizeResultData({ columns: ['a'], [key]: [{ a: 1 }] })?.rows).toEqual([{ a: 1 }])
    }
  })

  it('lines positional rows up with declared columns or derives column_N names', () => {
    expect(
      normalizeResultData({
        columns: ['status', 'count'],
        data: [
          ['Open', 4],
          ['Closed', 7, 'extra'],
        ],
      })?.rows,
    ).toEqual([
      { status: 'Open', count: 4 },
      { status: 'Closed', count: 7, column_3: 'extra' },
    ])
    expect(normalizeResultData([[10, 20]])).toEqual({
      columns: ['column_1', 'column_2'],
      rows: [{ column_1: 10, column_2: 20 }],
      raw: [[10, 20]],
    })
  })

  it('derives columns from ragged row objects, primitive lists, plain objects and JSON text', () => {
    expect(
      normalizeResultData([
        { id: 1, label: 'AHU-1' },
        { id: 2, note: 'extra' },
      ])?.columns,
    ).toEqual(['id', 'label', 'note'])
    expect(normalizeResultData(['a', 'b'])).toMatchObject({
      columns: ['value'],
      rows: [{ value: 'a' }, { value: 'b' }],
    })
    expect(normalizeResultData({ total: 12, open: 4 })).toMatchObject({
      columns: ['key', 'value'],
      rows: [
        { key: 'total', value: 12 },
        { key: 'open', value: 4 },
      ],
    })
    expect(normalizeResultData('{"columns":["a"],"data":[{"a":1}]}')?.rows).toEqual([{ a: 1 }])
    // Non-string/number column entries are ignored rather than crashing.
    expect(normalizeResultData({ columns: [null, 1, 'b'], data: [[10, 20]] })?.columns).toEqual([
      '1',
      'b',
    ])
  })

  it.each<[unknown, unknown]>([
    ['not json at all', 'not json at all'],
    [42, 42],
  ])('keeps scalar %j as a scalar without throwing', (input, raw) => {
    expect(normalizeResultData(input)).toEqual({ columns: [], rows: [], raw })
  })

  it.each([undefined, null, '', '   ', [], {}])('returns undefined when empty: %j', (input) => {
    expect(normalizeResultData(input)).toBeUndefined()
  })

  it('caps the column count at 40', () => {
    const wide: Record<string, number> = {}
    for (let index = 0; index < 80; index += 1) wide[`c${index}`] = index
    expect(normalizeResultData([wide])?.columns).toHaveLength(40)
    expect(normalizeResultData({ columns: Object.keys(wide), data: [wide] })?.columns).toHaveLength(
      40,
    )
  })
})

describe('formatResultCell', () => {
  it.each<[any, string]>([
    ['a', 'a'],
    [3, '3'],
    [false, 'false'],
    [{ a: 1 }, '{"a":1}'],
    [[1, 2], '[1,2]'],
    [undefined, ''],
    [null, ''],
  ])('formats %j as %j', (value, expected) => {
    expect(formatResultCell(value)).toBe(expected)
  })
})
