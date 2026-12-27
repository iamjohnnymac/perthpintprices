import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describe, it } from 'node:test'

import { planOfficialMenuImport } from './officialMenuImport'

const NOW = new Date('2026-12-27T08:00:00.000Z')
const row = {
  pub_slug: 'haynes-bar-and-grill',
  price: 12,
  beer_type: 'Swan Draught',
  evidence_text: 'Swan Draught pint 12',
  source_url: 'https://example.test/menu',
  observed_at: '2026-12-11T17:30:00+08:00',
  decision: 'approve_suggested',
}
const plan = (...rows: unknown[]) => planOfficialMenuImport(rows, 'approve_suggested', NOW)

describe('official menu import plan', () => {
  it("carries each row's own observation time", () => {
    const { planned, skipped } = plan(row, { ...row, observed_at: '2026-12-12T01:02:03.456789Z' })

    assert.deepEqual(planned.map(report => report.observed_at), ['2026-12-11T17:30:00+08:00', '2026-12-12T01:02:03.456789Z'])
    assert.deepEqual(skipped, [])
    assert.deepEqual(
      [planned[0].pub_slug, planned[0].reported_price, planned[0].beer_type, planned[0].submission_source],
      ['haynes-bar-and-grill', 12, 'Swan Draught', 'official_menu'],
    )
  })

  it('skips and reports a row without a usable observation time, and never dates it itself', () => {
    const { observed_at: _, ...undated } = row
    const bad = [undefined, null, '', 'yesterday', '2026-12-11', '2026-12-11T17:30:00', '2026-02-30T00:00:00Z', 1765445400000, '2026-12-27T08:00:00.001Z', '2999-01-01T00:00:00Z']
    const { matched, planned, skipped } = plan(undated, ...bad.map(observed_at => ({ ...row, observed_at })))

    assert.equal(matched, bad.length + 1)
    assert.deepEqual(planned, [])
    assert.equal(skipped.length, bad.length + 1)
    for (const entry of skipped) {
      assert.equal(entry.pub_slug, 'haynes-bar-and-grill')
      assert.match(entry.reason, /observed_at/)
    }
  })

  it('never replaces a beer name with a different one', () => {
    const garbled = ['Swan \\ Draught', 'Swan (mid', 'Swan)']
    const { planned, skipped } = plan(
      { ...row, beer_type: '  Single Fin  ' },
      { ...row, beer_type: '' },
      { ...row, beer_type: null },
      ...garbled.map(beer_type => ({ ...row, beer_type })),
    )

    assert.deepEqual(planned.map(report => report.beer_type), ['Single Fin', null, null])
    assert.deepEqual(skipped.map(entry => entry.beer_type), garbled)
    assert.ok(skipped.every(entry => /beer_type/.test(entry.reason)))
  })

  it('skips and reports a price finer than a cent instead of rounding it', () => {
    const finer = [9.104, '9.104', 9.999, 12.005, 9.1000001]
    const { planned, skipped } = plan(
      ...[9.1, '9.10', 9.95, 12, 29.99, '9.100'].map(price => ({ ...row, price })),
      ...finer.map(price => ({ ...row, price })),
    )

    assert.deepEqual(planned.map(report => report.reported_price), [9.1, 9.1, 9.95, 12, 29.99, 9.1])
    assert.deepEqual(skipped.map(entry => entry.price), finer)
    assert.ok(skipped.every(entry => entry.reason === 'price has more than two decimals'))
  })

  it('checks a price given as text before converting it, which could round the excess away', () => {
    assert.equal(Number('9.0000000000000001'), 9)
    const finer = ['9.101', '9.0000000000000001']
    const notPlain = ['9.1e0', '+9', '-9', ' 9', '9 ', '9 .10', '1,2', '$9', '9.', '.9', '0x9', '٩', '', 'Infinity']
    const { planned, skipped } = plan(
      ...['9.100', '9.10', '9', '12.5', ...finer, ...notPlain].map(price => ({ ...row, price })),
      ...[['9'], null, true].map(price => ({ ...row, price })),
    )

    assert.deepEqual(planned.map(report => report.reported_price), [9.1, 9.1, 9, 12.5])
    assert.deepEqual(skipped.map(entry => entry.reason), [
      ...finer.map(() => 'price has more than two decimals'),
      ...notPlain.map(() => 'price is not a plain amount such as 9.50'),
      ...Array(3).fill('price is not a number'),
    ])
  })

  it('reports the other reasons a row cannot be imported', () => {
    const { planned, skipped } = plan(
      { ...row, pub_slug: ' ' }, { ...row, source_url: '' }, { ...row, evidence_text: null }, { ...row, price: 45 }, { ...row, price: 'n/a' },
    )
    assert.deepEqual(planned, [])
    assert.deepEqual(skipped.map(entry => entry.reason.split(' ')[1]), ['pub_slug', 'source_url', 'evidence_text', 'is', 'is'])
  })

  it('leaves out rows with another decision unless asked for all', () => {
    const other = { ...row, decision: 'needs_manual_review' }
    assert.equal(plan(row, other, null).planned.length, 1)
    assert.equal(planOfficialMenuImport([row, other, null], 'all', NOW).planned.length, 2)
  })

  it('is what the importer uses', () => {
    // The script writes to a database when asked to, so it is read here, not run.
    const script = readFileSync('scripts/import-official-menu-review.mjs', 'utf8')
    assert.match(script, /planOfficialMenuImport\(review\.rows, decision, /)
    assert.doesNotMatch(script, /observed_at:|On tap/)
  })
})
