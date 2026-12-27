import { priceReportConfidence, priceReportSource, reportSubmissionSource } from '@/lib/priceProvenance'
import { toSuburbSlug } from '@/lib/urls'

// Supabase reports an update that matched no row as a success, so every report
// update here asks for the row back and checks that it got one.
const NOT_PENDING = 'This report is no longer pending. Reload to see its current status.'

function validTime(value: unknown): number | null {
  if (typeof value !== 'string' && !(value instanceof Date)) return null
  const time = new Date(value).getTime()
  return Number.isFinite(time) ? time : null
}

// The checked date a visitor sees is the day the report arrived, not the day an
// admin approved it. created_at is set by the database. The reporter's own
// observed_at is not used: it is unchecked input and can name any date.
export function reportEvidenceDate(report: { created_at?: unknown }, nowDate: Date): string {
  const now = nowDate.getTime()
  return new Date(Math.min(validTime(report.created_at) ?? now, now)).toISOString()
}

interface ReviewPriceReportArgs {
  id: string | number
  action: string
  target_slug?: string
}

export async function reviewPriceReport(
  supabase: any,
  { id, action, target_slug }: ReviewPriceReportArgs,
  nowDate = new Date(),
) {
  const now = nowDate.toISOString()

  if (action === 'reject') {
    const { data: rejected, error: rejectErr } = await supabase
      .from('price_reports')
      .update({ status: 'rejected', verified_at: now, verified_by: 'admin' })
      .eq('id', id)
      .eq('status', 'pending')
      .select('id')

    if (rejectErr) {
      return { status: 500, body: { error: 'Failed to reject report: ' + rejectErr.message } }
    }
    if (!rejected || rejected.length === 0) {
      return { status: 409, body: { error: NOT_PENDING } }
    }

    return { status: 200, body: { success: true, action: 'rejected' } }
  }

  if (action !== 'approve') {
    return { status: 400, body: { error: 'Invalid action' } }
  }

  const { data: report, error: reportErr } = await supabase
    .from('price_reports')
    .select('*')
    .eq('id', id)
    .single()

  if (reportErr || !report) {
    return { status: 404, body: { error: 'Report not found' } }
  }

  // Only a pending report may be approved, so a repeat click on a stale admin
  // row cannot write the pub a second time.
  if (report.status !== 'pending') {
    return { status: 409, body: { error: NOT_PENDING } }
  }

  const submissionSource = reportSubmissionSource(
    report.submission_source,
    report.notes,
    report.report_type,
  )

  if (submissionSource === 'aggregator_lead') {
    return {
      status: 409,
      body: { error: 'Aggregator leads need independent evidence before approval.' },
    }
  }

  if (report.report_type === 'outdated_flag' || submissionSource === 'stale_flag') {
    const { data: reviewed, error: reviewErr } = await supabase
      .from('price_reports')
      .update({ status: 'reviewed', verified_at: now, verified_by: 'admin' })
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

  const slug = target_slug || report.pub_slug
  const priceSource = priceReportSource(report)
  const priceConfidence = priceReportConfidence(report)
  const isHappyHour = report.report_type === 'happy_hour_report'
  const checkedAt = reportEvidenceDate(report, nowDate)
  const updatePayload: Record<string, unknown> = {
    last_updated: now,
  }

  if (isHappyHour) {
    updatePayload.happy_hour_price = report.reported_price
  } else {
    updatePayload.price = report.reported_price
    // price_verified is the switch that shows a price on the site (false reads
    // as TBC). How far the price can be trusted is price_source and
    // price_confidence, written below.
    updatePayload.price_verified = true
    // The page changes now, whatever day the price was seen: sitemap and
    // structured-data dates read updated_at.
    updatePayload.updated_at = now
    updatePayload.last_verified = checkedAt
    updatePayload.price_verified_at = checkedAt
    updatePayload.price_source = priceSource
    updatePayload.price_confidence = priceConfidence
    if (report.beer_type) {
      updatePayload.beer_type = report.beer_type
    }
  }

  const { data: updatedPubs, error: pubErr } = await supabase
    .from('pubs')
    .update(updatePayload)
    .eq('slug', slug)
    .select('slug, suburb')

  if (pubErr) {
    return { status: 500, body: { error: 'Failed to update pub: ' + pubErr.message } }
  }

  if (!updatedPubs || updatedPubs.length === 0) {
    return { status: 404, body: { error: `No pub found with slug "${slug}"` } }
  }

  // The pub row is written from here on. Later failures must still report the
  // slug so the route expires the caches for the price that did change.
  const suburb = updatedPubs[0]?.suburb
  const suburbSlug = typeof suburb === 'string' && suburb.trim() ? toSuburbSlug(suburb) : null
  const followUpErrors: string[] = []

  if (!isHappyHour) {
    const { data: pub, error: pubIdErr } = await supabase
      .from('pubs')
      .select('id')
      .eq('slug', slug)
      .single()

    if (pubIdErr || !pub) {
      followUpErrors.push('price history was not recorded')
    } else {
      const { error: historyErr } = await supabase.from('price_history').insert({
        pub_id: pub.id,
        price: report.reported_price,
        change_type: 'update',
        source: priceSource,
        changed_at: now,
        verified_at: checkedAt,
        confidence: priceConfidence,
      })
      if (historyErr) followUpErrors.push('price history was not recorded: ' + historyErr.message)
    }
  }

  const { data: verified, error: verifyErr } = await supabase
    .from('price_reports')
    .update({ status: 'verified', verified_at: now, verified_by: 'admin' })
    .eq('id', id)
    .select('id')
  if (verifyErr) {
    followUpErrors.push('the report could not be marked verified: ' + verifyErr.message)
  } else if (!verified || verified.length === 0) {
    followUpErrors.push('the report could not be marked verified')
  }

  if (followUpErrors.length > 0) {
    return {
      status: 500,
      body: {
        error: `The pub price was updated, but ${followUpErrors.join('; ')}. Do not approve or reject this report again. Reload to see its current status.`,
        pubUpdated: true,
        pubSlug: slug,
        suburbSlug,
      },
    }
  }

  return { status: 200, body: { success: true, action: 'approved', pubSlug: slug, suburbSlug } }
}
