import {
  isSameReport, isSameValues, priceReportKind, priceReportValues, readExpectedReport, readExpectedState, toLoadedReport,
} from '@/lib/priceReportApproval'
import { toSuburbSlug } from '@/lib/urls'

// Supabase reports an update that matched no row as a success, so the stale-flag
// update here asks for the row back and checks that it got one.
const NOT_PENDING = 'This report is no longer pending. Reload to see its current status.'

const NOT_FOUND = 'Report not found'

const NO_REPORT_DATE = 'This report has no usable date, so its price cannot be given a checked date. Reject it, or ask for a fresh report.'

const NO_EXPECTED_STATE = 'This approval did not say which pub and price it was looking at. Reload and try again.'

const NO_EXPECTED_REPORT = 'This approval did not say what the report looked like. Reload and try again.'

const REPORT_CHANGED = 'This report changed since the page loaded, so nothing was saved. Reload and check it again.'

const CONFLICT = 'This pub has changed since the page loaded, so nothing was saved. Check its current details, then approve again.'

interface ReviewPriceReportArgs {
  id: string | number
  action: string
  target_slug?: string
  /** The target pub's id, slug, name and suburb as the admin saw them. */
  expected_identity?: unknown
  /** The columns this approval overwrites, as the admin saw them. */
  expected_before?: unknown
  /** The report as the admin's page loaded it: toLoadedReport() from the queue. */
  expected_report?: unknown
  /** What the page said approving would write: priceReportValues() from the queue. */
  expected_values?: unknown
}

export async function reviewPriceReport(
  supabase: any,
  { id, action, target_slug, expected_identity, expected_before, expected_report, expected_values }: ReviewPriceReportArgs,
  nowDate = new Date(),
) {
  if (action === 'reject') {
    return decide(supabase, { p_report_id: id, p_action: 'reject' })
  }

  if (action !== 'approve') {
    return { status: 400, body: { error: 'Invalid action' } }
  }

  const { data: report, error: reportErr } = await supabase
    .from('price_reports')
    .select('*')
    .eq('id', id)
    .maybeSingle()

  if (reportErr && !isMalformedId(reportErr)) {
    return { status: 500, body: { error: 'Failed to read report: ' + reportErr.message } }
  }
  if (!report) {
    return { status: 404, body: { error: NOT_FOUND } }
  }

  const expectedReport = readExpectedReport(expected_report)
  if (!expectedReport) {
    return { status: 400, body: { error: NO_EXPECTED_REPORT } }
  }
  // A quick exit, not the guard: the report can still change after this read.
  // review_price_report() makes the comparison that counts, on the row it has
  // locked. One that was already handled gets its real status below.
  if (report.status === 'pending' && !isSameReport(expectedReport, toLoadedReport(report))) {
    return { status: 409, body: { error: REPORT_CHANGED } }
  }

  const kind = priceReportKind(report)

  if (kind === 'aggregator_lead' || kind === 'stale_flag') {
    if (report.status !== 'pending') {
      return { status: 409, body: { error: NOT_PENDING } }
    }
    if (kind === 'aggregator_lead') {
      return {
        status: 409,
        body: { error: 'Aggregator leads need independent evidence before approval.' },
      }
    }

    const { data: reviewed, error: reviewErr } = await supabase
      .from('price_reports')
      .update({ status: 'reviewed', verified_at: nowDate.toISOString(), verified_by: 'admin' })
      .eq('id', id)
      .eq('status', 'pending')
      .select('id')

    // Surface a failed write (for example a status constraint that does not
    // allow 'reviewed') instead of telling the admin the flag was handled.
    if (reviewErr) {
      return { status: 500, body: { error: 'Failed to mark flag reviewed: ' + reviewErr.message } }
    }
    if (!reviewed || reviewed.length === 0) {
      return { status: 409, body: { error: NOT_PENDING } }
    }

    return { status: 200, body: { success: true, action: 'reviewed', pubSlug: target_slug || report.pub_slug } }
  }

  const expected = readExpectedState(kind, expected_identity, expected_before)
  if (!expected) {
    return { status: 400, body: { error: NO_EXPECTED_STATE } }
  }

  // A report that was already handled gets its real status from the database, which
  // needs no values for that. Without them nothing can be applied either, should
  // the report be pending again by then: these would not be what the page showed.
  const isPending = report.status === 'pending'
  const values = isPending ? priceReportValues(report, nowDate) : null
  // Without a usable date, refuse rather than pass approval day off as the
  // checked date.
  if (isPending && !values) {
    return { status: 409, body: { error: NO_REPORT_DATE } }
  }
  // The source of an old report comes from its notes, which are not in
  // expected_report. The database only accepts the source and confidence that its
  // locked row supports, so these are what the page showed or nothing is saved.
  if (values && !isSameValues(expected_values, values)) {
    return { status: 409, body: { error: REPORT_CHANGED } }
  }

  return decide(supabase, {
    p_report_id: id,
    p_action: 'approve',
    p_pub_id: expected.identity.id,
    p_expected_identity: expected.identity,
    p_expected_before: expected.fields,
    p_values: values,
    // What the page loaded, never the report read above.
    p_expected_report: expectedReport,
  })
}

/** Makes the decision in one database transaction and turns its result into a response. */
async function decide(supabase: any, args: Record<string, unknown>) {
  const { data, error } = await supabase.rpc('review_price_report', args)

  if (error) {
    if (isMalformedId(error)) return { status: 404, body: { error: NOT_FOUND } }
    // 22023: the function refused what it was asked to write.
    if (error.code === '22023') {
      return { status: 400, body: { error: 'Nothing was saved: ' + error.message } }
    }
    // An error with a code came from the database, which rolled everything back.
    // Without one the answer was lost, and the decision may have gone through.
    return {
      status: 500,
      body: {
        error: error.code
          ? 'Nothing was saved: ' + error.message
          : 'The database did not confirm this decision. Reload to see the current status of the report. Trying again cannot apply it twice.',
      },
    }
  }

  switch (data?.result) {
    case 'applied': {
      const suburb = data.pub_suburb
      return {
        status: 200,
        body: {
          success: true,
          action: 'approved',
          pubSlug: data.pub_slug,
          suburbSlug: typeof suburb === 'string' && suburb.trim() ? toSuburbSlug(suburb) : null,
          pubId: data.pub_id,
          historyId: data.history_id,
          checkedAt: data.checked_at,
        },
      }
    }
    case 'already_applied':
      return {
        status: 200,
        body: { success: true, action: 'already_approved', pubId: data.pub_id, historyId: data.history_id },
      }
    case 'rejected':
      return { status: 200, body: { success: true, action: 'rejected' } }
    case 'conflict':
      return { status: 409, body: { error: CONFLICT, found: data.found } }
    case 'report_changed':
      return { status: 409, body: { error: REPORT_CHANGED } }
    case 'not_pending':
      return { status: 409, body: { error: NOT_PENDING } }
    case 'not_found':
      return { status: 404, body: { error: NOT_FOUND } }
    case 'pub_not_found':
      return { status: 404, body: { error: 'That pub no longer exists, so nothing was saved.' } }
    default:
      return { status: 500, body: { error: 'The database gave an unexpected answer. Reload to see the current status of the report.' } }
  }
}

/** The id is not a uuid at all, so no report can have it. */
function isMalformedId(error: { code?: string }): boolean {
  return error.code === '22P02'
}
