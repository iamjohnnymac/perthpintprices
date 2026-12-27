import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  describePriceSource,
  formatCheckedDate,
  normalizeReportSubmissionSource,
  normalizePriceConfidence,
  priceReportConfidence,
  priceReportSource,
  reportCheckedAt,
  reportSubmissionSource,
  reportSubmissionSourceLabel,
} from './priceProvenance'

describe('price provenance helpers', () => {
  it('keeps only supported confidence values', () => {
    assert.equal(normalizePriceConfidence('HIGH'), 'high')
    assert.equal(normalizePriceConfidence('medium'), 'medium')
    assert.equal(normalizePriceConfidence('success'), null)
    assert.equal(normalizePriceConfidence(null), null)
  })

  it('classifies report provenance from notes', () => {
    assert.equal(priceReportSource('Submitted via menu scan'), 'menu_scan')
    assert.equal(priceReportConfidence('Submitted via menu scan'), 'low')
    assert.equal(priceReportSource('[source:tier-c-report-hero]'), 'crowdsourced')
    assert.equal(priceReportConfidence('[source:tier-c-report-hero]'), 'medium')
  })

  it('normalizes only supported structured submission sources', () => {
    assert.equal(normalizeReportSubmissionSource('menu_scan'), 'menu_scan')
    assert.equal(normalizeReportSubmissionSource('tier-c-report-hero'), 'tier_c_report_hero')
    assert.equal(normalizeReportSubmissionSource('scraped_menu'), null)
    assert.equal(reportSubmissionSource(undefined, undefined, 'outdated_flag'), 'stale_flag')
  })

  it('prefers structured submission source over legacy notes', () => {
    assert.equal(
      priceReportSource({ submission_source: 'official_menu', notes: 'Submitted via menu scan' }),
      'official_menu',
    )
    assert.equal(
      priceReportConfidence({
        submission_source: 'official_menu',
        source_url: 'https://example.com/menu',
        evidence_text: 'Swan Draught pint $10',
      }),
      'high',
    )
    assert.equal(priceReportConfidence({ submission_source: 'official_menu' }), 'medium')
    assert.equal(priceReportConfidence({ submission_source: 'community_bounty' }), 'low')
    assert.equal(priceReportConfidence({ submission_source: 'community_bounty', evidence_text: 'Photo shows $9' }), 'medium')
  })

  it('labels the unpriced-venue report source for the admin queue without changing other sources', () => {
    assert.equal(reportSubmissionSourceLabel('tier_c_report_hero'), 'Community report · previously unpriced')
    assert.equal(reportSubmissionSourceLabel('tier-c-report-hero'), 'Community report · previously unpriced')
    assert.equal(reportSubmissionSourceLabel('manual'), 'manual')
    assert.equal(reportSubmissionSourceLabel('menu_scan'), 'menu scan')
    assert.equal(reportSubmissionSourceLabel('official_menu'), 'official menu')
    assert.equal(reportSubmissionSourceLabel('aggregator_lead'), 'aggregator lead')
    assert.equal(reportSubmissionSourceLabel('some_future_source'), 'some future source')
    assert.equal(priceReportSource({ submission_source: 'tier_c_report_hero' }), 'crowdsourced')
    assert.equal(priceReportConfidence({ submission_source: 'tier_c_report_hero' }), 'medium')
    assert.equal(describePriceSource('tier_c_report_hero'), 'by a local')
  })

  it('renders short source phrases for the pub page', () => {
    assert.equal(describePriceSource('andrew'), 'by Andrew')
    assert.equal(describePriceSource('ElevenLabs conv_123'), 'by Andrew')
    assert.equal(describePriceSource('crowdsourced'), 'by a local')
    assert.equal(describePriceSource('menu_scan'), 'from a menu scan')
    assert.equal(describePriceSource('official_menu'), 'from an official menu')
    assert.equal(describePriceSource('venue_submission'), 'from the venue')
    assert.equal(describePriceSource('aggregator_lead'), 'spotted online')
    assert.equal(describePriceSource(null), null)
  })

  it('gives an approved report the date its queue row shows, in Perth time with the year', () => {
    const now = new Date('2026-12-27T04:00:00.000Z')

    // Two minutes apart either side of Perth midnight: different published days.
    assert.equal(formatCheckedDate(reportCheckedAt('2026-12-13T15:59:00.000Z', now)!), '13 Dec 2026')
    assert.equal(formatCheckedDate(reportCheckedAt('2026-12-13T16:01:00.000Z', now)!), '14 Dec 2026')
    assert.equal(reportCheckedAt('2026-12-13T11:20:00+08:00', now), '2026-12-13T03:20:00.000Z')
    assert.equal(formatCheckedDate(reportCheckedAt('2001-01-01T00:00:00.000Z', now)!), '1 Jan 2001')
    assert.equal(reportCheckedAt(now.toISOString(), now), now.toISOString())
  })

  it('gives no checked date when the report date is missing, unreadable or in the future', () => {
    const now = new Date('2026-12-27T04:00:00.000Z')

    for (const value of [undefined, null, '', 'not-a-date', 'infinity', 20261213, {}, '2026-12-27T04:00:00.001Z', '2999-01-01T00:00:00.000Z']) {
      assert.equal(reportCheckedAt(value, now), null, String(value))
    }
  })
})
