import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  describePriceSource,
  formatCheckedDate,
  normalizeReportSubmissionSource,
  normalizePriceConfidence,
  priceReportCheckedAt,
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
    assert.equal(formatCheckedDate(reportCheckedAt('2026-12-14T00:01:00+08:00', now)!), '14 Dec 2026')
    assert.equal(formatCheckedDate(reportCheckedAt('2001-01-01T00:00:00+00:00', now)!), '1 Jan 2001')
    // Postgres forms the browser's own date parser would refuse or guess at.
    assert.equal(formatCheckedDate('2026-12-13T16:01:00.123456+08'), '13 Dec 2026')
    assert.equal(formatCheckedDate('2026-12-13 23:59:59.999999+08'), '13 Dec 2026')
    assert.equal(formatCheckedDate('2026-12-13T16:00:00.000000+00:00'), '14 Dec 2026')
    assert.equal(formatCheckedDate('not-a-date'), '')
  })

  it('returns the stored timestamp unchanged, to the microsecond', () => {
    const now = new Date('2026-12-27T04:00:00.000Z')

    for (const stored of [
      '2026-12-13T16:01:00.123456+00:00',
      '2026-12-13 16:01:00.123456+00',
      '2026-12-13T16:01:00Z',
      '2026-12-14T00:01:00.5+08:00',
      '2026-12-13T08:31:00-0730',
      '2024-02-29T00:00:00+00:00',
      '2026-12-27T04:00:00.000000+00:00',
      '2026-12-27T12:00:00+08:00',
    ]) {
      assert.equal(reportCheckedAt(stored, now), stored)
    }
  })

  it('counts a timestamp one microsecond after now as the future', () => {
    const now = new Date('2026-12-27T15:00:00.000Z')
    assert.equal(reportCheckedAt('2026-12-27T15:00:00.000000+00:00', now), '2026-12-27T15:00:00.000000+00:00')
    assert.equal(reportCheckedAt('2026-12-27T15:00:00.000001+00:00', now), null)
    assert.equal(reportCheckedAt('2026-12-27T15:00:00.0000000001Z', now), null)
    assert.equal(reportCheckedAt('2026-12-27T15:00:00.001+00:00', now), null)
    assert.equal(reportCheckedAt('2026-12-27T23:00:00.000001+08:00', now), null)

    const later = new Date('2026-12-27T15:00:00.250Z')
    assert.equal(reportCheckedAt('2026-12-27T15:00:00.25+00:00', later), '2026-12-27T15:00:00.25+00:00')
    assert.equal(reportCheckedAt('2026-12-27T15:00:00.249999+00:00', later), '2026-12-27T15:00:00.249999+00:00')
    assert.equal(reportCheckedAt('2026-12-27T15:00:00.250001+00:00', later), null)
    assert.equal(reportCheckedAt('2026-12-27T15:00:01+00:00', later), null)
  })

  it('gives no checked date when the report date is missing, malformed, impossible or in the future', () => {
    const now = new Date('2026-12-27T04:00:00.000Z')

    for (const value of [
      undefined, null, '', 'not-a-date', 'infinity', 20261213, {}, new Date('2026-12-13T00:00:00Z'),
      '2026-12-13', '2026-12-13 Mar', 'Dec 13 2026', '2026-12-13T16:01:00', '2026-12-13t16:01:00z',
      ' 2026-12-13T16:01:00Z', '2026-12-13T16:01:00Z junk',
      '2026-02-30T00:00:00Z', '2026-13-01T00:00:00Z', '2026-12-13T24:00:00Z', '2026-12-13T12:60:00Z', '2026-12-13T12:00:60Z',
      '2026-12-13T12:00:00+9999', '2026-12-13T12:00:00+16:00', '0012-01-01 10:30:00',
      '2026-12-27T04:00:00.001Z', '2999-01-01T00:00:00.000Z',
    ]) {
      assert.equal(reportCheckedAt(value, now), null, String(value))
    }
  })

  it('reads four-digit years from the first moment of year 1, as the database does', () => {
    const now = new Date('2026-12-27T04:00:00.000Z')

    for (const value of ['0001-01-01T00:00:00+00:00', '0001-01-01T00:00:00.000001+00:00', '0001-01-01T08:00:00+08:00']) {
      assert.equal(reportCheckedAt(value, now), value)
    }
    for (const value of [
      '0001-12-31T23:59:59.999999+00:00 BC', '0044-03-15T12:00:00+00:00 BC',
      '0000-12-31T23:59:59.999999+00:00', '0000-01-01T00:00:00Z', '0000-12-31T23:00:00-08:00', '0001-01-01T07:59:59+08:00',
    ]) {
      assert.equal(reportCheckedAt(value, now), null, value)
    }
  })
})

describe('priceReportCheckedAt', () => {
  const now = new Date('2026-12-27T08:00:00.000Z')
  const created_at = '2026-12-13T03:20:00.123456+00:00'
  const official = { submission_source: 'official_menu', created_at }

  it('uses the observation time of an official menu, to the microsecond, up to the arrival itself', () => {
    for (const observed_at of ['2026-12-11T09:30:00.654321+00:00', '2026-12-13T03:20:00.123455+00:00', '2026-12-13T11:20:00.123456+08:00']) {
      assert.equal(priceReportCheckedAt({ ...official, observed_at }, now), observed_at)
    }
    assert.equal(priceReportCheckedAt({ ...official, observed_at: '2026-12-13T03:20:00.123457+00:00' }, now), created_at)
  })

  it('uses the arrival for every other source, and null when the arrival is unusable', () => {
    const observed_at = '2026-12-11T09:30:00+00:00'
    assert.equal(priceReportCheckedAt({ submission_source: 'manual', created_at, observed_at }, now), created_at)
    assert.equal(priceReportCheckedAt({ created_at, observed_at, notes: 'official menu' }, now), created_at)
    assert.equal(priceReportCheckedAt(official, now), created_at)
    assert.equal(priceReportCheckedAt({ submission_source: 'official_menu', observed_at }, now), null)
    assert.equal(priceReportCheckedAt({ ...official, created_at: null, observed_at }, now), null)
    assert.equal(priceReportCheckedAt({ ...official, created_at: '2999-01-01T00:00:00Z', observed_at }, now), null)
  })
})
