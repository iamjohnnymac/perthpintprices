export type PriceConfidence = 'high' | 'medium' | 'low'
export type ReportSubmissionSource =
  | 'manual'
  | 'menu_scan'
  | 'tier_c_report_hero'
  | 'official_menu'
  | 'venue_submission'
  | 'community_bounty'
  | 'aggregator_lead'
  | 'stale_flag'

export type PriceSource =
  | 'andrew'
  | 'crowdsourced'
  | 'menu_scan'
  | 'official_menu'
  | 'venue_submission'
  | 'aggregator_lead'
  | 'stale_flag'

export const REPORT_SUBMISSION_SOURCES: readonly ReportSubmissionSource[] = [
  'manual',
  'menu_scan',
  'tier_c_report_hero',
  'official_menu',
  'venue_submission',
  'community_bounty',
  'aggregator_lead',
  'stale_flag',
]

interface ReportProvenanceInput {
  submission_source?: unknown
  source_url?: unknown
  evidence_text?: unknown
  notes?: unknown
  report_type?: unknown
}

export function normalizePriceConfidence(value: unknown): PriceConfidence | null {
  if (typeof value !== 'string') return null
  const confidence = value.trim().toLowerCase()
  return confidence === 'high' || confidence === 'medium' || confidence === 'low'
    ? confidence
    : null
}

export function normalizeReportSubmissionSource(value: unknown): ReportSubmissionSource | null {
  if (typeof value !== 'string') return null
  const normalized = value.trim().toLowerCase().replace(/-/g, '_')
  return REPORT_SUBMISSION_SOURCES.includes(normalized as ReportSubmissionSource)
    ? normalized as ReportSubmissionSource
    : null
}

export function reportSubmissionSource(
  submissionSource: unknown,
  notes?: unknown,
  reportType?: unknown,
): ReportSubmissionSource {
  const normalized = normalizeReportSubmissionSource(submissionSource)
  if (normalized) return normalized

  if (reportType === 'outdated_flag') return 'stale_flag'
  if (typeof notes === 'string') {
    const normalizedNotes = notes.toLowerCase()
    if (normalizedNotes.includes('menu scan')) return 'menu_scan'
    if (
      normalizedNotes.includes('[source:tier-c-report-hero]') ||
      normalizedNotes.includes('[source:tier_c_report_hero]')
    ) {
      return 'tier_c_report_hero'
    }
  }

  return 'manual'
}

export function priceReportSource(input: ReportProvenanceInput | unknown, notes?: unknown): PriceSource {
  const submissionSource = isReportProvenanceInput(input)
    ? reportSubmissionSource(input.submission_source, input.notes, input.report_type)
    : reportSubmissionSource(input, notes ?? input)

  if (
    submissionSource === 'manual' ||
    submissionSource === 'tier_c_report_hero' ||
    submissionSource === 'community_bounty'
  ) {
    return 'crowdsourced'
  }

  return submissionSource
}

export function priceReportConfidence(input: ReportProvenanceInput | unknown, notes?: unknown): PriceConfidence {
  const submissionSource = isReportProvenanceInput(input)
    ? reportSubmissionSource(input.submission_source, input.notes, input.report_type)
    : reportSubmissionSource(input, notes ?? input)

  if (submissionSource === 'official_menu') {
    return hasEvidence(input) && hasSourceUrl(input) ? 'high' : 'medium'
  }
  if (submissionSource === 'venue_submission') return 'medium'
  if (submissionSource === 'menu_scan') return 'low'
  if (submissionSource === 'community_bounty') return hasEvidence(input) ? 'medium' : 'low'
  if (submissionSource === 'aggregator_lead') return 'low'
  if (submissionSource === 'stale_flag') return 'low'
  return 'medium'
}

// Admin display label only: the stored submission source is unchanged.
export function reportSubmissionSourceLabel(source: string): string {
  if (normalizeReportSubmissionSource(source) === 'tier_c_report_hero') {
    return 'Community report · previously unpriced'
  }
  return source.replace(/_/g, ' ')
}

export function describePriceSource(source: string | null | undefined): string | null {
  if (!source) return null
  const normalized = source.trim().toLowerCase()

  if (normalized === 'andrew' || normalized === 'phone_agent' || normalized.startsWith('elevenlabs')) {
    return 'by Andrew'
  }
  if (normalized === 'menu_scan') {
    return 'from a menu scan'
  }
  if (normalized === 'official_menu') {
    return 'from an official menu'
  }
  if (normalized === 'venue_submission') {
    return 'from the venue'
  }
  if (normalized === 'aggregator_lead') {
    return 'spotted online'
  }
  if (normalized === 'crowdsourced' || normalized === 'manual' || normalized === 'community_bounty') {
    return 'by a local'
  }
  if (normalized === 'tier_c_report_hero') {
    return 'by a local'
  }

  return `by ${source}`
}

function isReportProvenanceInput(value: unknown): value is ReportProvenanceInput {
  return typeof value === 'object' && value !== null
}

function hasEvidence(value: unknown): boolean {
  return isReportProvenanceInput(value) &&
    typeof value.evidence_text === 'string' &&
    value.evidence_text.trim().length > 0
}

function hasSourceUrl(value: unknown): boolean {
  return isReportProvenanceInput(value) &&
    typeof value.source_url === 'string' &&
    value.source_url.trim().length > 0
}

// A timestamp exactly as Postgres returns one: date, time, optional fraction of
// any length, and a zone. Anything looser is left to Date(), which guesses.
const STORED_TIMESTAMP = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?(?:Z|([+-])(\d{2})(?::?(\d{2}))?)$/

// 0001-01-01T00:00:00Z. review_price_report() starts at the same moment.
const FIRST_SECOND = Date.parse('0001-01-01T00:00:00Z')

// Reads a stored timestamp without Date(): whole seconds since the epoch in
// milliseconds, plus the fraction of a second as text. Null when the text is
// not a real moment (30 February, hour 24, an offset past 15:59), or is before
// year 1, where Postgres stops writing four-digit years without a "BC".
interface StoredTimestamp {
  seconds: number
  fraction: string
}

function readStoredTimestamp(value: unknown): StoredTimestamp | null {
  if (typeof value !== 'string') return null
  const match = STORED_TIMESTAMP.exec(value)
  if (!match) return null
  const [year, month, day, hour, minute, second] = match.slice(1, 7).map(Number)
  const offsetHours = Number(match[9] ?? 0)
  const offsetMinutes = Number(match[10] ?? 0)
  if (hour > 23 || minute > 59 || second > 59 || offsetHours > 15 || offsetMinutes > 59) return null

  const local = new Date(0)
  local.setUTCFullYear(year, month - 1, day)
  local.setUTCHours(hour, minute, second, 0)
  if (local.getUTCFullYear() !== year || local.getUTCMonth() !== month - 1 || local.getUTCDate() !== day) return null

  const offset = (offsetHours * 60 + offsetMinutes) * 60_000
  const seconds = local.getTime() - (match[8] === '-' ? -offset : offset)
  if (year === 0 || seconds < FIRST_SECOND) return null
  return { seconds, fraction: match[7] ?? '' }
}

// Whole seconds first, then the fraction as text, so one microsecond counts.
function isLater(a: StoredTimestamp, b: StoredTimestamp): boolean {
  if (a.seconds !== b.seconds) return a.seconds > b.seconds
  const width = Math.max(a.fraction.length, b.fraction.length)
  return a.fraction.padEnd(width, '0') > b.fraction.padEnd(width, '0')
}

// A stored timestamp that can stand as a checked date. Returns the stored text
// unchanged, so the pub keeps the same instant to the microsecond. A missing,
// malformed, impossible or future value gives null.
export function reportCheckedAt(recordedAt: unknown, now: Date): string | null {
  const stored = readStoredTimestamp(recordedAt)
  if (!stored || isLater(stored, readStoredTimestamp(now.toISOString())!)) return null
  return recordedAt as string
}

// The public checked date of an approved price report: the report's recorded
// arrival, or for an official menu the time the menu was read, when that is
// recorded and no later than the arrival. The admin sees this date on the queue
// row and accepts it by approving, the same way the price is accepted: nothing
// here proves when a report really arrived. Null means the report cannot be
// approved. review_price_report() in the database refuses any other date.
export function priceReportCheckedAt(
  report: ReportProvenanceInput & { created_at?: unknown; observed_at?: unknown },
  now: Date,
): string | null {
  const arrivedAt = reportCheckedAt(report.created_at, now)
  if (!arrivedAt || priceReportSource(report) !== 'official_menu') return arrivedAt
  const observed = readStoredTimestamp(report.observed_at)
  return observed && !isLater(observed, readStoredTimestamp(arrivedAt)!)
    ? report.observed_at as string
    : arrivedAt
}

/** A checked date as the pub page prints it: Perth calendar day, with the year. */
export function formatCheckedDate(checkedAt: string): string {
  const stored = readStoredTimestamp(checkedAt)
  if (!stored) return ''
  return new Date(stored.seconds).toLocaleDateString('en-AU', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'Australia/Perth',
  })
}
