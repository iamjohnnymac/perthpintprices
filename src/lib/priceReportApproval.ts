import {
  priceReportCheckedAt,
  priceReportConfidence,
  priceReportSource,
  reportSubmissionSource,
  type PriceConfidence,
  type PriceSource,
} from '@/lib/priceProvenance'

// What approving a price report means, shared by the admin queue (which shows it)
// and the review handler (which sends it to review_price_report() in the
// database). Safe to import from client components.

export type PriceReportKind = 'regular' | 'happy_hour' | 'stale_flag' | 'aggregator_lead'

/** The pub as the admin saw it: who it is, and every column an approval overwrites. */
export interface PubIdentity {
  id: number
  slug: string
  name: string
  suburb: string
}

export interface PubPriceFields {
  price: number | null
  price_verified: boolean | null
  price_source: string | null
  price_confidence: string | null
  last_verified: string | null
  price_verified_at: string | null
  beer_type: string | null
  last_updated: string | null
  updated_at: string | null
  happy_hour_price: number | null
}

export interface PubState {
  identity: PubIdentity
  fields: PubPriceFields
}

export type PriceReportValues =
  | {
    path: 'regular'
    price: number
    price_source: PriceSource
    price_confidence: PriceConfidence
    checked_at: string
    /** Null clears the beer on the pub: the report does not say what the price is for. */
    beer_type: string | null
  }
  | { path: 'happy_hour'; happy_hour_price: number }

/**
 * What the admin saw of the report itself. Sent back with an approval, so a
 * report edited after the page loaded is not approved on the strength of the
 * older version.
 */
export interface PriceReportPreview {
  price: number | null
  beer_type: string | null
  report_type: string | null
  price_source: PriceSource
  price_confidence: PriceConfidence
  checked_at: string | null
  evidence_text: string | null
  source_url: string | null
}

const IDENTITY_KEYS = ['id', 'slug', 'name', 'suburb'] as const

// The before-state each kind of approval must match, as review_price_report()
// requires it.
const OVERWRITTEN_FIELDS = {
  regular: [
    'price', 'price_verified', 'price_source', 'price_confidence', 'last_verified',
    'price_verified_at', 'beer_type', 'last_updated', 'updated_at',
  ],
  happy_hour: ['happy_hour_price', 'last_updated', 'updated_at'],
} as const satisfies Record<PriceReportValues['path'], ReadonlyArray<keyof PubPriceFields>>

export const PUB_STATE_COLUMNS = [...IDENTITY_KEYS, ...OVERWRITTEN_FIELDS.regular, 'happy_hour_price'] as const

export function toPubState(row: Record<string, any>): PubState {
  const { id, slug, name, suburb } = row
  return {
    identity: { id, slug, name, suburb },
    fields: {
      price: row.price,
      price_verified: row.price_verified,
      price_source: row.price_source,
      price_confidence: row.price_confidence,
      last_verified: row.last_verified,
      price_verified_at: row.price_verified_at,
      beer_type: row.beer_type,
      last_updated: row.last_updated,
      updated_at: row.updated_at,
      happy_hour_price: row.happy_hour_price,
    },
  }
}

export function priceReportKind(report: Record<string, any>): PriceReportKind {
  const source = reportSubmissionSource(report.submission_source, report.notes, report.report_type)
  if (source === 'aggregator_lead') return 'aggregator_lead'
  if (report.report_type === 'outdated_flag' || source === 'stale_flag') return 'stale_flag'
  return report.report_type === 'happy_hour_report' ? 'happy_hour' : 'regular'
}

/** Exactly what approving would write, or null when the report cannot set a price. */
export function priceReportValues(report: Record<string, any>, now: Date): PriceReportValues | null {
  const kind = priceReportKind(report)
  if (kind === 'happy_hour') return { path: 'happy_hour', happy_hour_price: report.reported_price }
  if (kind !== 'regular') return null

  const checkedAt = priceReportCheckedAt(report, now)
  if (!checkedAt) return null
  return {
    path: 'regular',
    price: report.reported_price,
    price_source: priceReportSource(report),
    price_confidence: priceReportConfidence(report),
    checked_at: checkedAt,
    beer_type: report.beer_type || null,
  }
}

export function priceReportPreview(report: Record<string, any>, now: Date): PriceReportPreview {
  return {
    price: report.reported_price ?? null,
    beer_type: report.beer_type || null,
    report_type: report.report_type ?? null,
    price_source: priceReportSource(report),
    price_confidence: priceReportConfidence(report),
    checked_at: priceReportCheckedAt(report, now),
    evidence_text: report.evidence_text || null,
    source_url: report.source_url || null,
  }
}

/** Whether the report still reads as it did to the admin. Null when they did not say. */
export function isSamePreview(shown: unknown, current: PriceReportPreview): boolean | null {
  const keys = Object.keys(current) as Array<keyof PriceReportPreview>
  const seen = pickAll(shown, keys)
  return seen && keys.every(key => seen[key] === current[key])
}

/**
 * The identity and before-state sent with an approval, cut to the keys the
 * database compares. Null when a key is missing: a caller that never looked at a
 * field must not pass for one that saw it empty.
 */
export function readExpectedState(
  path: PriceReportValues['path'],
  identity: unknown,
  fields: unknown,
): { identity: Record<string, unknown>; fields: Record<string, unknown> } | null {
  const expectedIdentity = pickAll(identity, IDENTITY_KEYS)
  const expectedFields = pickAll(fields, OVERWRITTEN_FIELDS[path])
  if (!expectedIdentity || !expectedFields || !Number.isInteger(expectedIdentity.id)) return null
  return { identity: expectedIdentity, fields: expectedFields }
}

function pickAll(value: unknown, keys: readonly string[]): Record<string, unknown> | null {
  if (typeof value !== 'object' || value === null) return null
  const source = value as Record<string, unknown>
  if (!keys.every(key => Object.hasOwn(source, key))) return null
  return Object.fromEntries(keys.map(key => [key, source[key]]))
}
