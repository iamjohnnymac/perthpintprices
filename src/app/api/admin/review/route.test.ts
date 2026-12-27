import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { NextRequest } from 'next/server'
import { formatCheckedDate, reportCheckedAt } from '@/lib/priceProvenance'
import { handleAdminReview } from './route'

describe('admin review authentication', () => {
  it('uses the shared durable limiter before privileged writes', async () => {
    process.env.ADMIN_PASSWORD = 'correct-password'
    const client = {
      async rpc(name: string) {
        assert.equal(name, 'reserve_admin_auth_attempt')
        return { data: { allowed: false, retry_after_seconds: 700 }, error: null }
      },
    }
    const response = await handleAdminReview(new NextRequest('http://localhost/api/admin/review', {
      method: 'POST',
      headers: { authorization: 'Bearer wrong-password', 'x-forwarded-for': '192.0.2.3' },
      body: '{}',
    }), { getServiceClient: () => client as never })

    assert.equal(response.status, 429)
    assert.equal(response.headers.get('retry-after'), '700')
  })
})

type ReportRow = Record<string, unknown>
type PubRow = { slug: string; suburb: string | null }
/** A write the double should fail, e.g. 'price_reports.update' or 'price_history.insert'. */
type FailingWrite = 'price_reports.update' | 'price_reports.update.no-rows' | 'price_history.insert'

/**
 * Minimal service-client double: passes the admin limiter and holds one price
 * report and some pubs. Like Supabase, an update returns the rows its filters
 * matched (limited to the selected columns, or null when nothing was selected)
 * and treats matching no row as a success. Report updates change the stored
 * report, so a second request sees the status the first one left.
 */
function reviewClient(report: ReportRow, pubs: PubRow[], failing: FailingWrite[] = []) {
  const reportRow: ReportRow = { status: 'pending', ...report }
  const pubUpdates: Array<{ slug: unknown; payload: Record<string, unknown> }> = []
  const reportUpdates: Array<Record<string, unknown>> = []
  const historyInserts: Array<Record<string, unknown>> = []
  const failingWrites = failing as string[]
  const fail = (write: string) => failingWrites.includes(write)
    ? { message: `simulated ${write} failure` }
    : null

  function query(table: string) {
    let updatePayload: Record<string, unknown> | null = null
    const filters: Record<string, unknown> = {}
    let columns: string | null = null
    const project = (row: Record<string, unknown>) => !columns || columns === '*'
      ? row
      : Object.fromEntries(columns.split(',').map(column => [column.trim(), row[column.trim()]]))
    const matching = (): Array<Record<string, unknown>> => {
      const source: Array<Record<string, unknown>> = table === 'price_reports'
        ? [reportRow]
        : table === 'pubs' ? pubs.map(pub => ({ id: 1, ...pub })) : []
      return source.filter(row => Object.entries(filters).every(([column, value]) => row[column] === value))
    }
    const builder = {
      select(selected = '*') {
        columns = selected
        return builder
      },
      insert: async (row: Record<string, unknown>) => {
        if (table === 'price_history') historyInserts.push(row)
        return { data: null, error: fail(`${table}.insert`) }
      },
      update(payload: Record<string, unknown>) {
        updatePayload = payload
        if (table === 'price_reports') reportUpdates.push(payload)
        return builder
      },
      eq(column: string, value: unknown) {
        filters[column] = value
        if (column === 'slug' && table === 'pubs' && updatePayload) {
          pubUpdates.push({ slug: value, payload: updatePayload })
        }
        return builder
      },
      async single() {
        const [row] = matching().map(project)
        return row ? { data: row, error: null } : { data: null, error: { message: 'not found' } }
      },
      then(resolve: (value: { data: unknown[] | null; error: { message: string } | null }) => unknown) {
        if (!updatePayload) return Promise.resolve({ data: matching().map(project), error: null }).then(resolve)
        const error = fail(`${table}.update`)
        if (error) return Promise.resolve({ data: null, error }).then(resolve)
        const hits = failingWrites.includes(`${table}.update.no-rows`) ? [] : matching()
        if (table === 'price_reports') hits.forEach(row => Object.assign(row, updatePayload))
        return Promise.resolve({ data: columns ? hits.map(project) : null, error: null }).then(resolve)
      },
    }
    return builder
  }

  return {
    pubUpdates,
    reportUpdates,
    historyInserts,
    async rpc(name: string) {
      return name === 'reserve_admin_auth_attempt'
        ? { data: { allowed: true }, error: null }
        : { data: null, error: null }
    },
    from: (table: string) => query(table),
  }
}

async function reviewPrice(
  report: ReportRow,
  pubs: PubRow[],
  body: Record<string, unknown>,
  failing: FailingWrite[] = [],
  client = reviewClient(report, pubs, failing),
) {
  process.env.ADMIN_PASSWORD = 'correct-password'
  const tags: string[] = []
  const paths: string[] = []
  const response = await handleAdminReview(new NextRequest('http://localhost/api/admin/review', {
    method: 'POST',
    headers: { authorization: 'Bearer correct-password', 'x-forwarded-for': '192.0.2.4' },
    body: JSON.stringify({ type: 'price_report', id: 'report-1', ...body }),
  }), {
    getServiceClient: () => client as never,
    revalidateTag: tag => { tags.push(tag) },
    revalidatePath: path => { paths.push(path) },
  })
  return {
    response,
    tags,
    paths,
    pubUpdates: client.pubUpdates,
    reportUpdates: client.reportUpdates,
    historyInserts: client.historyInserts,
  }
}

const haynes = { slug: 'haynes-bar-and-grill', suburb: 'Armadale' }
const regularReport = {
  id: 'report-1',
  pub_slug: haynes.slug,
  reported_price: 9,
  beer_type: 'House Lager',
  report_type: 'price_report',
  submission_source: 'manual',
  notes: null,
  created_at: '2026-12-13T03:20:00.000Z',
}

describe('admin price report cache invalidation', () => {
  it('expires the pub detail entry as well as the shared list cache on approval', async () => {
    const { response, tags, paths } = await reviewPrice(regularReport, [haynes], { action: 'approve' })

    assert.equal(response.status, 200)
    assert.deepEqual(tags, ['pubs', 'pub:haynes-bar-and-grill'])
    assert.deepEqual(paths, ['/armadale/haynes-bar-and-grill', '/armadale'])
  })

  it('expires the same entries for an approved happy-hour price', async () => {
    const { response, tags, paths, pubUpdates } = await reviewPrice(
      { ...regularReport, report_type: 'happy_hour_report', reported_price: 7 },
      [haynes],
      { action: 'approve' },
    )

    assert.equal(response.status, 200)
    assert.equal(pubUpdates[0].payload.happy_hour_price, 7)
    assert.equal('price' in pubUpdates[0].payload, false)
    assert.deepEqual(tags, ['pubs', 'pub:haynes-bar-and-grill'])
    assert.deepEqual(paths, ['/armadale/haynes-bar-and-grill', '/armadale'])
  })

  it('follows the admin pub override, not the slug on the report', async () => {
    const target = { slug: 'the-norfolk-hotel', suburb: 'Fremantle' }
    const { response, tags, paths, pubUpdates } = await reviewPrice(
      regularReport,
      [haynes, target],
      { action: 'approve', target_slug: target.slug },
    )

    assert.equal(response.status, 200)
    assert.equal(pubUpdates[0].slug, target.slug)
    assert.deepEqual(tags, ['pubs', 'pub:the-norfolk-hotel'])
    assert.deepEqual(paths, ['/fremantle/the-norfolk-hotel', '/fremantle'])
  })

  it('still expires both tags when the pub row has no suburb to build a path from', async () => {
    const { response, tags, paths } = await reviewPrice(
      regularReport,
      [{ slug: haynes.slug, suburb: null }],
      { action: 'approve' },
    )

    assert.equal(response.status, 200)
    assert.deepEqual(tags, ['pubs', 'pub:haynes-bar-and-grill'])
    assert.deepEqual(paths, [])
  })

  it('expires nothing when no pub row was written', async () => {
    const reviewedFlag = await reviewPrice(
      { ...regularReport, report_type: 'outdated_flag', submission_source: 'stale_flag' },
      [haynes],
      { action: 'approve' },
    )
    assert.equal(reviewedFlag.response.status, 200)
    assert.deepEqual(reviewedFlag.pubUpdates, [])
    assert.deepEqual([reviewedFlag.tags, reviewedFlag.paths], [[], []])

    const rejected = await reviewPrice(regularReport, [haynes], { action: 'reject' })
    assert.equal(rejected.response.status, 200)
    assert.deepEqual([rejected.tags, rejected.paths], [[], []])

    const missingPub = await reviewPrice(regularReport, [], { action: 'approve' })
    assert.equal(missingPub.response.status, 404)
    assert.deepEqual([missingPub.tags, missingPub.paths], [[], []])
  })
})

describe('admin price report checked date', () => {
  const REPORTED = '2026-12-13T03:20:00.000Z'
  const approvedAfter = Date.parse('2026-12-20T00:00:00.000Z')

  it('stamps the recorded report date, not the day it was approved', async () => {
    const { response, pubUpdates, historyInserts, reportUpdates } = await reviewPrice(
      { ...regularReport, created_at: REPORTED },
      [haynes],
      { action: 'approve' },
    )
    const payload = pubUpdates[0].payload

    assert.equal(response.status, 200)
    assert.equal(payload.last_verified, REPORTED)
    assert.equal(payload.price_verified_at, REPORTED)
    assert.equal(historyInserts[0].verified_at, REPORTED)
    // When the row changed and when the admin reviewed it are still approval time.
    assert.ok(Date.parse(String(payload.last_updated)) > approvedAfter)
    assert.equal(historyInserts[0].changed_at, payload.last_updated)
    assert.equal(reportUpdates.at(-1)?.verified_at, payload.last_updated)
    // The page-modified stamp is the approval instant, not the checked date.
    assert.equal(payload.updated_at, payload.last_updated)
  })

  it('ignores the date the reporter typed, whatever it says', async () => {
    for (const observed_at of ['2026-12-11T09:00:00.000Z', '2026-03-12T00:00:00.000Z', '2001-12-01T10:30:00.000Z', '2999-01-01T00:00:00.000Z']) {
      const { pubUpdates, historyInserts } = await reviewPrice(
        { ...regularReport, created_at: REPORTED, observed_at },
        [haynes],
        { action: 'approve' },
      )

      assert.equal(pubUpdates[0].payload.last_verified, REPORTED, observed_at)
      assert.equal(pubUpdates[0].payload.price_verified_at, REPORTED, observed_at)
      assert.equal(historyInserts[0].verified_at, REPORTED, observed_at)
    }
  })

  it('publishes the same Perth day the queue row showed, either side of midnight', async () => {
    // Two minutes apart, and both "13d ago" in the queue, but different Perth days.
    for (const [created_at, perthDay] of [
      ['2026-12-13T15:59:00.000Z', '13 Dec 2026'],
      ['2026-12-13T16:01:00.000Z', '14 Dec 2026'],
    ]) {
      const shown = reportCheckedAt(created_at, new Date())
      const { pubUpdates, historyInserts } = await reviewPrice(
        { ...regularReport, created_at },
        [haynes],
        { action: 'approve' },
      )

      assert.equal(formatCheckedDate(String(shown)), perthDay)
      assert.equal(pubUpdates[0].payload.last_verified, shown)
      assert.equal(pubUpdates[0].payload.price_verified_at, shown)
      assert.equal(historyInserts[0].verified_at, shown)
      assert.equal(formatCheckedDate(String(pubUpdates[0].payload.last_verified)), perthDay)
    }
  })

  it('keeps the recorded instant to the microsecond in all three evidence fields', async () => {
    const created_at = '2026-12-13T16:01:00.123456+00:00'
    const { response, pubUpdates, historyInserts } = await reviewPrice(
      { ...regularReport, created_at },
      [haynes],
      { action: 'approve' },
    )

    assert.equal(response.status, 200)
    assert.equal(pubUpdates[0].payload.last_verified, created_at)
    assert.equal(pubUpdates[0].payload.price_verified_at, created_at)
    assert.equal(historyInserts[0].verified_at, created_at)
  })

  it('treats a report dated one microsecond after the approval as the future', async t => {
    t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-27T15:00:00.000Z') })

    const atApproval = await reviewPrice(
      { ...regularReport, created_at: '2026-12-27T15:00:00.000000+00:00' },
      [haynes],
      { action: 'approve' },
    )
    assert.equal(atApproval.response.status, 200)
    assert.equal(atApproval.pubUpdates.length, 1)

    const justAfter = await reviewPrice(
      { ...regularReport, created_at: '2026-12-27T15:00:00.000001+00:00' },
      [haynes],
      { action: 'approve' },
    )
    assert.equal(justAfter.response.status, 409)
    assert.deepEqual(
      [justAfter.pubUpdates.length, justAfter.historyInserts.length, justAfter.reportUpdates.length, justAfter.tags, justAfter.paths],
      [0, 0, 0, [], []],
    )
  })

  it('refuses a regular price whose report date is missing, unreadable or in the future, and writes nothing', async () => {
    for (const created_at of [undefined, null, '', 'not-a-date', 'infinity', 20261213, '2026-12-13', '2026-02-30T00:00:00Z', '2999-01-01T00:00:00.000Z']) {
      const { response, pubUpdates, historyInserts, reportUpdates, tags, paths } = await reviewPrice(
        { ...regularReport, created_at },
        [haynes],
        { action: 'approve' },
      )

      assert.equal(response.status, 409, String(created_at))
      assert.match((await response.json()).error, /no usable date/)
      assert.equal(pubUpdates.length, 0, String(created_at))
      assert.equal(historyInserts.length, 0, String(created_at))
      assert.equal(reportUpdates.length, 0, String(created_at))
      assert.deepEqual([tags, paths], [[], []], String(created_at))
    }
  })

  it('still lets a report with no usable date be rejected', async () => {
    const { response, reportUpdates } = await reviewPrice(
      { ...regularReport, created_at: null },
      [haynes],
      { action: 'reject' },
    )

    assert.equal(response.status, 200)
    assert.equal(reportUpdates.at(-1)?.status, 'rejected')
  })

  it('shows a community report as a dated local report at medium confidence', async () => {
    const { pubUpdates, historyInserts } = await reviewPrice(
      { ...regularReport, submission_source: 'tier_c_report_hero', created_at: REPORTED },
      [haynes],
      { action: 'approve' },
    )
    const payload = pubUpdates[0].payload

    assert.equal(payload.price, 9)
    assert.equal(payload.beer_type, 'House Lager')
    assert.equal(payload.price_source, 'crowdsourced')
    assert.equal(payload.price_confidence, 'medium')
    // Still switched on for display: false would show the pub as TBC.
    assert.equal(payload.price_verified, true)
    assert.equal(historyInserts[0].source, 'crowdsourced')
    assert.equal(historyInserts[0].confidence, 'medium')
  })

  it('leaves the checked date alone for a happy-hour price, whatever the report date', async () => {
    const { pubUpdates, historyInserts } = await reviewPrice(
      { ...regularReport, report_type: 'happy_hour_report', created_at: null },
      [haynes],
      { action: 'approve' },
    )

    assert.equal('last_verified' in pubUpdates[0].payload, false)
    assert.equal('price_verified_at' in pubUpdates[0].payload, false)
    assert.equal(historyInserts.length, 0)
  })
})

describe('admin price report write failures', () => {
  const staleFlag = { ...regularReport, report_type: 'outdated_flag', submission_source: 'stale_flag' }

  it('reports a stale flag that could not be marked reviewed', async () => {
    // e.g. a status check constraint that does not allow 'reviewed'
    const { response, reportUpdates, pubUpdates, tags } = await reviewPrice(
      staleFlag, [haynes], { action: 'approve' }, ['price_reports.update'],
    )
    const body = await response.json()

    assert.equal(response.status, 500)
    assert.match(body.error, /Failed to mark flag reviewed: simulated/)
    assert.equal(body.success, undefined)
    assert.equal(reportUpdates[0].status, 'reviewed')
    assert.deepEqual([pubUpdates, tags], [[], []])
  })

  it('reports a rejection that was not saved', async () => {
    const { response } = await reviewPrice(
      regularReport, [haynes], { action: 'reject' }, ['price_reports.update'],
    )

    assert.equal(response.status, 500)
    assert.match((await response.json()).error, /Failed to reject report/)
  })

  it('says the price changed, and still expires the caches, when the report cannot be marked verified', async () => {
    const { response, tags, paths, pubUpdates } = await reviewPrice(
      regularReport, [haynes], { action: 'approve' }, ['price_reports.update'],
    )
    const body = await response.json()

    assert.equal(response.status, 500)
    assert.equal(pubUpdates[0].payload.price, 9)
    assert.match(body.error, /pub price was updated.*report could not be marked verified: simulated.*Do not approve or reject this report again/)
    assert.equal(body.pubUpdated, true)
    assert.deepEqual(tags, ['pubs', 'pub:haynes-bar-and-grill'])
    assert.deepEqual(paths, ['/armadale/haynes-bar-and-grill', '/armadale'])
  })

  it('reports a missing price history row after the price was written', async () => {
    const { response, tags, reportUpdates } = await reviewPrice(
      regularReport, [haynes], { action: 'approve' }, ['price_history.insert'],
    )
    const body = await response.json()

    assert.equal(response.status, 500)
    assert.match(body.error, /price history was not recorded/)
    assert.equal(reportUpdates[0].status, 'verified')
    assert.deepEqual(tags, ['pubs', 'pub:haynes-bar-and-grill'])
  })
})

describe('admin price report updates that match no pending report', () => {
  const staleFlag = { ...regularReport, report_type: 'outdated_flag', submission_source: 'stale_flag' }

  it('refuses to approve a report that is already resolved, without writing the pub', async () => {
    for (const status of ['verified', 'rejected', 'reviewed']) {
      const { response, pubUpdates, reportUpdates, tags, paths } = await reviewPrice(
        { ...regularReport, status }, [haynes], { action: 'approve' },
      )

      assert.equal(response.status, 409)
      assert.match((await response.json()).error, /no longer pending/)
      assert.deepEqual([pubUpdates, reportUpdates, tags, paths], [[], [], [], []])
    }
  })

  it('does not write the pub again on a repeat click after a partial failure', async () => {
    const client = reviewClient(regularReport, [haynes], ['price_history.insert'])
    const first = await reviewPrice(regularReport, [haynes], { action: 'approve' }, [], client)
    assert.equal(first.response.status, 500)
    assert.equal((await first.response.json()).pubUpdated, true)
    assert.equal(client.pubUpdates.length, 1)

    const second = await reviewPrice(regularReport, [haynes], { action: 'approve' }, [], client)
    assert.equal(second.response.status, 409)
    assert.equal(client.pubUpdates.length, 1)
    assert.deepEqual([second.tags, second.paths], [[], []])

    const reject = await reviewPrice(regularReport, [haynes], { action: 'reject' }, [], client)
    assert.equal(reject.response.status, 409)
  })

  it('does not report a rejection that changed no report', async () => {
    const alreadyVerified = await reviewPrice(
      { ...regularReport, status: 'verified' }, [haynes], { action: 'reject' },
    )
    assert.equal(alreadyVerified.response.status, 409)
    assert.equal((await alreadyVerified.response.json()).success, undefined)

    const vanished = await reviewPrice(
      regularReport, [haynes], { action: 'reject' }, ['price_reports.update.no-rows'],
    )
    assert.equal(vanished.response.status, 409)
  })

  it('does not report a stale flag as reviewed when no report was updated', async () => {
    const { response, pubUpdates, tags } = await reviewPrice(
      staleFlag, [haynes], { action: 'approve' }, ['price_reports.update.no-rows'],
    )

    assert.equal(response.status, 409)
    assert.equal((await response.json()).success, undefined)
    assert.deepEqual([pubUpdates, tags], [[], []])
  })

  it('treats a verification that changed no report as a partial failure', async () => {
    for (const report of [regularReport, { ...regularReport, report_type: 'happy_hour_report' }]) {
      const { response, pubUpdates, tags, paths } = await reviewPrice(
        report, [haynes], { action: 'approve' }, ['price_reports.update.no-rows'],
      )
      const body = await response.json()

      assert.equal(response.status, 500)
      assert.equal(pubUpdates.length, 1)
      assert.equal(body.pubUpdated, true)
      assert.match(body.error, /pub price was updated.*report could not be marked verified/)
      assert.deepEqual(tags, ['pubs', 'pub:haynes-bar-and-grill'])
      assert.deepEqual(paths, ['/armadale/haynes-bar-and-grill', '/armadale'])
    }
  })
})
