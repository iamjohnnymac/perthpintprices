import { reportCheckedAt } from './priceProvenance'

// The pure half of scripts/import-official-menu-review.mjs: which reviewed menu
// rows become pending price reports, and which are skipped and why.

const IMPORTER_VERSION = 'official-menu-review-import-v2'

export interface OfficialMenuImportPlan {
  /** Rows carrying the requested decision, importable or not. */
  matched: number
  planned: Array<Record<string, unknown>>
  skipped: Array<{ pub_slug: string | null; price: unknown; beer_type: unknown; reason: string }>
}

export function planOfficialMenuImport(rows: unknown[], decision: string, now: Date): OfficialMenuImportPlan {
  const matching = rows.filter((row): row is Record<string, unknown> =>
    typeof row === 'object' && row !== null
    && (decision === 'all' || (row as Record<string, unknown>).decision === decision))

  const plan: OfficialMenuImportPlan = { matched: matching.length, planned: [], skipped: [] }
  for (const row of matching) {
    const reason = skipReason(row, now)
    if (reason) {
      const { pub_slug, price, beer_type } = row
      plan.skipped.push({ pub_slug: typeof pub_slug === 'string' ? pub_slug : null, price, beer_type, reason })
    } else {
      plan.planned.push(toPriceReportRow(row))
    }
  }
  return plan
}

function skipReason(row: Record<string, unknown>, now: Date): string | null {
  if (!hasText(row.pub_slug)) return 'no pub_slug'
  if (!hasText(row.source_url)) return 'no source_url'
  if (!hasText(row.evidence_text)) return 'no evidence_text'

  // Text is checked as written: converting it first can round the excess away.
  if (typeof row.price === 'string') {
    if (!/^\d+(\.\d+)?$/.test(row.price)) return 'price is not a plain amount such as 9.50'
    if (!/^\d+(\.\d{1,2}0*)?$/.test(row.price)) return 'price has more than two decimals'
  } else if (typeof row.price !== 'number') {
    return 'price is not a number'
  }
  const price = Number(row.price)
  if (!Number.isFinite(price) || price < 3 || price > 30) return 'price is not between $3 and $30'
  // The report column would round it, and publish a price the menu does not say.
  if (Number(price.toFixed(2)) !== price) return 'price has more than two decimals'

  // The date the public page will show. The time of this run is not it.
  if (!reportCheckedAt(row.observed_at, now)) {
    return 'observed_at is not a past ISO time with a zone, e.g. 2026-12-11T17:30:00+08:00'
  }

  // A garbled name is skipped for a person to fix, never swapped for another name.
  if (row.beer_type !== null && row.beer_type !== undefined && typeof row.beer_type !== 'string') return 'beer_type is not text'
  if (typeof row.beer_type === 'string' && /[\\()]/.test(row.beer_type)) return 'beer_type looks garbled: it contains \\, ( or )'
  return null
}

function toPriceReportRow(row: Record<string, unknown>): Record<string, unknown> {
  return {
    pub_slug: row.pub_slug,
    reported_price: Number(row.price),
    // No name on the menu line stays unknown.
    beer_type: hasText(row.beer_type) ? row.beer_type.trim() : null,
    reporter_name: 'Official menu crawler',
    report_type: 'price_report',
    notes: `Official menu review import: ${row.decision}`,
    submission_source: 'official_menu',
    source_url: row.source_url,
    evidence_text: row.evidence_text,
    observed_at: row.observed_at,
    raw_extraction: {
      review_row: row,
    },
    extractor_version: IMPORTER_VERSION,
  }
}

function hasText(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}
