import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { NextRequest } from 'next/server'
import { priceReportValues, toLoadedReport, toPubState } from '@/lib/priceReportApproval'
import { handleAdminStats } from '../stats/route'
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

describe('a request that is not a JSON object', () => {
  it('is refused before anything is read or written', async () => {
    process.env.ADMIN_PASSWORD = 'correct-password'
    for (const body of ['', '{"type": "price_report"', 'null', '[]', '"approve"', '7', 'true']) {
      const touched: string[] = []
      const client = {
        async rpc(name: string) {
          touched.push(name)
          return { data: { allowed: true }, error: null }
        },
        from: (table: string) => touched.push(table),
      }
      const response = await handleAdminReview(new NextRequest('http://localhost/api/admin/review', {
        method: 'POST',
        headers: { authorization: 'Bearer correct-password', 'x-forwarded-for': '192.0.2.6' },
        body,
      }), { getServiceClient: () => client as never })

      assert.equal(response.status, 400, body)
      assert.deepEqual(await response.json(), { error: 'Missing type, id, or action' }, body)
      // The sign-in limiter, and nothing after it.
      assert.deepEqual(touched, ['reserve_admin_auth_attempt', 'clear_admin_rate_limit'], body)
    }
  })
})

type Row = Record<string, unknown>
type RpcAnswer = { data: unknown; error: { code?: string; message: string } | null }

const REPORT_ID = '00000000-0000-4000-8000-000000000001'
const ARRIVED = '2026-12-13T03:20:00.123456+00:00'
const OBSERVED = '2026-12-11T09:30:00.654321+00:00'

const haynes = {
  id: 7,
  slug: 'haynes-bar-and-grill',
  name: 'Haynes Bar and Grill',
  suburb: 'Armadale',
  price: 11.5,
  price_verified: true,
  price_source: 'crowdsourced',
  price_confidence: 'medium',
  last_verified: '2026-06-02T04:05:06.789012+00:00',
  price_verified_at: '2026-06-02T04:05:06.789012+00:00',
  beer_type: null,
  last_updated: '2026-06-03',
  updated_at: null,
  happy_hour_price: 8,
}
const regularReport = {
  id: REPORT_ID,
  pub_slug: haynes.slug,
  reported_price: 9,
  beer_type: 'House Lager',
  report_type: 'price_report',
  submission_source: 'manual',
  source_url: null,
  evidence_text: null,
  notes: null,
  observed_at: null,
  created_at: ARRIVED,
  status: 'pending',
}
const officialReport = {
  ...regularReport,
  submission_source: 'official_menu',
  source_url: 'https://example.test/menu',
  evidence_text: 'House Lager pint 9',
  observed_at: OBSERVED,
}
const happyHourReport = { ...regularReport, report_type: 'happy_hour_report', reported_price: 7 }
const staleFlag = { ...regularReport, report_type: 'outdated_flag', submission_source: 'stale_flag', reported_price: null }

const { identity, fields } = toPubState(haynes)
const shown = { action: 'approve', expected_identity: identity, expected_before: fields }

/** The report as the page would have loaded it, unless the test says otherwise. */
const loadedFrom = (report: Row | null) => toLoadedReport(report ?? regularReport)

const APPLIED = {
  result: 'applied',
  report_id: REPORT_ID,
  pub_id: 7,
  history_id: 41,
  pub_slug: haynes.slug,
  pub_suburb: 'Armadale',
  checked_at: ARRIVED,
}

/**
 * Service-client double: passes the admin limiter, holds one report, and answers
 * review_price_report() with whatever the test says the database decided. What
 * that function really does is proved against PostgreSQL in supabase/tests.
 * Direct writes are recorded so a test can show there are none.
 */
function reviewClient(report: Row | null, answer: Partial<RpcAnswer> = {}, options: {
  readError?: { code?: string; message: string }
  updateError?: { message: string }
  /** Another admin's change, landing after the report was read. */
  afterRead?: Row
} = {}) {
  const stored = report && { ...report }
  const loaded = loadedFrom(report)
  const values = priceReportValues(report ?? regularReport, new Date())
  const decisions: Row[] = []
  const directWrites: Array<{ table: string; payload: Row }> = []

  function query(table: string) {
    let payload: Row | null = null
    const filters: Row = {}
    const matches = () => stored && Object.entries(filters).every(([column, value]) => stored[column] === value)
    const builder = {
      select: () => builder,
      eq(column: string, value: unknown) {
        filters[column] = value
        return builder
      },
      insert: async (row: Row) => {
        directWrites.push({ table, payload: row })
        return { data: null, error: null }
      },
      update(values: Row) {
        payload = values
        return builder
      },
      async maybeSingle() {
        if (options.readError) return { data: null, error: options.readError }
        const row = matches() ? { ...stored } : null
        if (stored && options.afterRead) Object.assign(stored, options.afterRead)
        return { data: row, error: null }
      },
      then(resolve: (value: unknown) => unknown) {
        directWrites.push({ table, payload: payload! })
        if (options.updateError) return Promise.resolve({ data: null, error: options.updateError }).then(resolve)
        const hit = matches()
        if (hit) Object.assign(stored!, payload)
        return Promise.resolve({ data: hit ? [{ id: stored!.id }] : [], error: null }).then(resolve)
      },
    }
    return builder
  }

  return {
    stored,
    loaded,
    values,
    decisions,
    directWrites,
    async rpc(name: string, args: Row) {
      if (name === 'reserve_admin_auth_attempt') return { data: { allowed: true }, error: null }
      if (name !== 'review_price_report') return { data: null, error: null }
      decisions.push(args)
      return { data: null, error: null, ...answer }
    },
    from: (table: string) => query(table),
  }
}

async function review(
  client: ReturnType<typeof reviewClient>,
  body: Row,
  failingRefresh: (name: string) => boolean = () => false,
) {
  process.env.ADMIN_PASSWORD = 'correct-password'
  const tags: string[] = []
  const paths: string[] = []
  const refresh = (list: string[]) => (name: string) => {
    if (failingRefresh(name)) throw new Error(`cannot refresh ${name}`)
    list.push(name)
  }
  const response = await handleAdminReview(new NextRequest('http://localhost/api/admin/review', {
    method: 'POST',
    headers: { authorization: 'Bearer correct-password', 'x-forwarded-for': '192.0.2.4' },
    body: JSON.stringify({ type: 'price_report', id: REPORT_ID, expected_report: client.loaded, expected_values: client.values, ...body }),
  }), {
    getServiceClient: () => client as never,
    revalidateTag: refresh(tags),
    revalidatePath: refresh(paths),
  })
  return { status: response.status, body: await response.json(), tags, paths }
}

const without = (object: object, key: string) => Object.fromEntries(Object.entries(object).filter(([name]) => name !== key))

describe('approving a price report', () => {
  it('makes one database decision with what the admin saw and nothing else', async () => {
    const client = reviewClient(regularReport, { data: APPLIED })
    const { status, body } = await review(client, shown)

    assert.equal(status, 200)
    assert.deepEqual(body, {
      success: true,
      action: 'approved',
      pubSlug: haynes.slug,
      suburbSlug: 'armadale',
      pubId: 7,
      historyId: 41,
      checkedAt: ARRIVED,
    })
    assert.deepEqual(client.directWrites, [])
    assert.deepEqual(client.decisions, [{
      p_report_id: REPORT_ID,
      p_action: 'approve',
      p_pub_id: 7,
      p_expected_identity: { id: 7, slug: haynes.slug, name: haynes.name, suburb: 'Armadale' },
      p_expected_before: {
        price: 11.5,
        price_verified: true,
        price_source: 'crowdsourced',
        price_confidence: 'medium',
        last_verified: haynes.last_verified,
        price_verified_at: haynes.price_verified_at,
        beer_type: null,
        last_updated: '2026-06-03',
        updated_at: null,
      },
      p_values: {
        path: 'regular',
        price: 9,
        price_source: 'crowdsourced',
        price_confidence: 'medium',
        checked_at: ARRIVED,
        beer_type: 'House Lager',
      },
      p_expected_report: {
        pub_slug: haynes.slug,
        report_type: 'price_report',
        submission_source: 'manual',
        reported_price: 9,
        beer_type: 'House Lager',
        evidence_text: null,
        source_url: null,
        observed_at: null,
        created_at: ARRIVED,
      },
    }])
  })

  it('sends only the happy-hour price for a happy-hour report, whatever its date', async () => {
    const client = reviewClient({ ...happyHourReport, created_at: null }, { data: { ...APPLIED, history_id: null, checked_at: null } })
    const { status, body } = await review(client, shown)

    assert.equal(status, 200)
    assert.equal(body.historyId, null)
    assert.deepEqual(client.decisions[0].p_expected_before, { happy_hour_price: 8, last_updated: '2026-06-03', updated_at: null })
    assert.deepEqual(client.decisions[0].p_values, { path: 'happy_hour', happy_hour_price: 7 })
  })

  it('targets the pub the admin was shown, not the slug on the report', async () => {
    const target = { ...identity, id: 12, slug: 'the-norfolk-hotel', name: 'The Norfolk Hotel', suburb: 'Fremantle' }
    const client = reviewClient(regularReport, { data: { ...APPLIED, pub_id: 12, pub_slug: target.slug, pub_suburb: 'Fremantle' } })
    const { tags, paths } = await review(client, { ...shown, expected_identity: target })

    assert.equal(client.decisions[0].p_pub_id, 12)
    assert.deepEqual(client.decisions[0].p_expected_identity, target)
    assert.deepEqual(tags, ['pubs', 'pub:the-norfolk-hotel', 'verified-price-pubs'])
    assert.deepEqual(paths, ['/fremantle/the-norfolk-hotel', '/fremantle'])
  })

  it('refuses an approval that does not say what the admin saw', async () => {
    const bodies: Row[] = [
      { action: 'approve' },
      { action: 'approve', target_slug: haynes.slug },
      { ...shown, expected_identity: undefined },
      { ...shown, expected_before: null },
      { ...shown, expected_identity: { ...identity, id: '7' } },
      ...['id', 'slug', 'name', 'suburb'].map(key => ({ ...shown, expected_identity: without(identity, key) })),
      // beer_type and updated_at are null on this pub: left out is still not the same as null.
      ...Object.keys(fields).filter(key => key !== 'happy_hour_price')
        .map(key => ({ ...shown, expected_before: without(fields, key) })),
    ]
    for (const body of bodies) {
      const client = reviewClient(regularReport, { data: APPLIED })
      const result = await review(client, body)
      assert.equal(result.status, 400, JSON.stringify(body))
      assert.match(result.body.error, /did not say which pub and price/)
      assert.deepEqual([client.decisions, client.directWrites, result.tags], [[], [], []])
    }
  })

  it('refuses a report that changed between the queue load and the approval', async () => {
    const changes: Array<[Row, Row]> = [
      [regularReport, { pub_slug: 'the-norfolk-hotel' }],
      [regularReport, { reported_price: 9.5 }],
      [regularReport, { beer_type: 'Swan Draught' }],
      [regularReport, { beer_type: null }],
      [regularReport, { report_type: 'happy_hour_report' }],
      // Would otherwise be marked reviewed, with no price saved.
      [regularReport, { report_type: 'outdated_flag' }],
      [regularReport, { submission_source: 'stale_flag' }],
      [regularReport, { submission_source: 'venue_submission' }],
      [regularReport, { submission_source: null, notes: 'Submitted via menu scan' }],
      [regularReport, { created_at: '2026-12-13T03:20:00.123457+00:00' }],
      // The confidence only depends on there being evidence and a link, so nothing
      // else in the approval would notice different ones.
      [officialReport, { evidence_text: 'House Lager schooner 9' }],
      [officialReport, { source_url: 'https://example.test/another-menu' }],
      [officialReport, { evidence_text: 'House Lager pint 9 ' }],
      [officialReport, { evidence_text: null }],
      [officialReport, { source_url: '' }],
      [regularReport, { evidence_text: '' }],
      [officialReport, { observed_at: '2026-12-11T09:30:00.654322+00:00' }],
      [officialReport, { observed_at: null }],
      [happyHourReport, { reported_price: 6 }],
      [happyHourReport, { beer_type: 'Swan Draught' }],
      [staleFlag, { report_type: 'price_report', submission_source: 'manual', reported_price: 9 }],
    ]
    for (const [loaded, change] of changes) {
      const client = reviewClient({ ...loaded, ...change }, { data: APPLIED })
      const { status, body, tags } = await review(client, { ...shown, expected_report: loadedFrom(loaded) })

      const label = JSON.stringify(change)
      assert.equal(status, 409, label)
      assert.match(body.error, /This report changed since the page loaded, so nothing was saved\. Reload/, label)
      assert.deepEqual([client.decisions, client.directWrites, tags], [[], [], []], label)
    }
  })

  it('refuses an approval that does not say what the report looked like', async () => {
    for (const report of [regularReport, happyHourReport, staleFlag]) {
      const loaded = loadedFrom(report)
      for (const expected_report of [undefined, null, {}, 'yes', ...Object.keys(loaded).map(key => without(loaded, key))]) {
        const client = reviewClient(report, { data: APPLIED })
        const { status, body } = await review(client, { ...shown, expected_report })
        assert.equal(status, 400, JSON.stringify(expected_report))
        assert.match(body.error, /did not say what the report looked like/)
        assert.deepEqual([client.decisions, client.directWrites], [[], []])
      }
    }
  })

  // The page is not sent the notes, so a report that differs only there is the
  // same report, unless it is old enough for its source to come from them.
  const legacyReport = { ...regularReport, submission_source: null, notes: 'Sent by a local' }

  it('approves a report whose notes were edited, when the page would still show the same', async () => {
    for (const loaded of [regularReport, legacyReport]) {
      const client = reviewClient({ ...loaded, notes: 'Sent by another local' }, { data: APPLIED })
      const { status } = await review(client, {
        ...shown, expected_report: loadedFrom(loaded), expected_values: priceReportValues(loaded, new Date()),
      })
      assert.equal(status, 200)
      assert.deepEqual(client.decisions[0].p_values, priceReportValues(loaded, new Date()))
    }
  })

  it('refuses a report whose edited notes give it another source than the page showed', async () => {
    const client = reviewClient({ ...legacyReport, notes: 'Submitted via menu scan' }, { data: APPLIED })
    assert.deepEqual(client.loaded, loadedFrom(legacyReport))
    const { status, body } = await review(client, { ...shown, expected_values: priceReportValues(legacyReport, new Date()) })

    assert.equal(status, 409)
    assert.match(body.error, /This report changed since the page loaded/)
    assert.deepEqual([client.decisions, client.directWrites], [[], []])
  })

  it('refuses an approval that does not say what the page would have written', async () => {
    for (const report of [regularReport, happyHourReport]) {
      const values = priceReportValues(report, new Date())!
      for (const expected_values of [undefined, null, {}, 'yes', ...Object.keys(values).map(key => without(values, key))]) {
        const client = reviewClient(report, { data: APPLIED })
        assert.equal((await review(client, { ...shown, expected_values })).status, 409, JSON.stringify(expected_values))
        assert.deepEqual([client.decisions, client.directWrites], [[], []])
      }
    }
  })

  it('refuses a report read without its dates, which the page could not have been shown', async () => {
    // PostgREST returns every column, null or not. JSON drops an undefined one, so
    // the approval arrives without the key.
    for (const column of ['observed_at', 'created_at']) {
      for (const report of [regularReport, officialReport]) {
        const client = reviewClient({ ...report, [column]: undefined }, { data: APPLIED })
        const { status, body } = await review(client, shown)
        assert.equal(status, 400, column)
        assert.match(body.error, /did not say what the report looked like/)
        assert.deepEqual([client.decisions, client.directWrites], [[], []])
      }
    }
  })

  it('gives a handled report its real status, whatever the page showed', async () => {
    const client = reviewClient({ ...regularReport, status: 'rejected', reported_price: 10 }, { data: { result: 'not_pending', status: 'rejected' } })
    const { status, body } = await review(client, { ...shown, expected_report: loadedFrom(regularReport) })
    assert.equal(status, 409)
    assert.match(body.error, /no longer pending/)
    // What the page loaded goes to the database, not what this request read.
    assert.deepEqual(client.decisions[0].p_expected_report, loadedFrom(regularReport))
  })

  it('says so when the database finds the report changed after this request read it', async () => {
    for (const report of [officialReport, happyHourReport]) {
      const client = reviewClient(report, { data: { result: 'report_changed', report_id: REPORT_ID } }, {
        afterRead: { evidence_text: 'House Lager schooner 9' },
      })
      const { status, body, tags, paths } = await review(client, shown)

      assert.equal(status, 409)
      assert.match(body.error, /This report changed since the page loaded, so nothing was saved\. Reload/)
      assert.equal(body.success, undefined)
      assert.deepEqual(client.decisions.map(args => args.p_expected_report), [loadedFrom(report)])
      assert.deepEqual([client.directWrites, tags, paths], [[], [], []])
    }
  })

  it('returns what the database found when the pub has changed', async () => {
    const found = { identity: { ...identity, name: 'Haynes' }, fields: { price: 10 } }
    const { status, body, tags, paths } = await review(
      reviewClient(regularReport, { data: { result: 'conflict', report_id: REPORT_ID, found } }), shown,
    )

    assert.equal(status, 409)
    assert.match(body.error, /has changed since the page loaded, so nothing was saved/)
    assert.deepEqual(body.found, found)
    assert.deepEqual([tags, paths], [[], []])
  })

  it('answers a repeat with the same ids and no refresh', async () => {
    const { status, body, tags, paths } = await review(
      reviewClient({ ...regularReport, status: 'verified' }, {
        data: { result: 'already_applied', status: 'verified', report_id: REPORT_ID, pub_id: 7, history_id: 41 },
      }),
      shown,
    )

    assert.equal(status, 200)
    assert.deepEqual(body, { success: true, action: 'already_approved', pubId: 7, historyId: 41 })
    assert.deepEqual([tags, paths], [[], []])
  })

  it('sends no values for a report it finds already handled, and answers with its real status', async () => {
    const notPending = { error: 'This report is no longer pending. Reload to see its current status.' }
    const alreadyApproved = { success: true, action: 'already_approved', pubId: 7, historyId: 41 }
    const handled: Array<[Row, number, Row]> = [
      [{ result: 'not_pending', status: 'rejected', report_id: REPORT_ID, pub_id: null, history_id: null }, 409, notPending],
      [{ result: 'not_pending', status: 'verified', report_id: REPORT_ID, pub_id: 12, history_id: 40 }, 409, notPending],
      [{ result: 'already_applied', status: 'verified', report_id: REPORT_ID, pub_id: 7, history_id: 41 }, 200, alreadyApproved],
    ]
    for (const [data, expectedStatus, expectedBody] of handled) {
      for (const loaded of [regularReport, officialReport, happyHourReport, legacyReport]) {
        // The notes were edited too, which gives the legacy report another source.
        const client = reviewClient({ ...loaded, status: data.status, notes: 'Submitted via menu scan' }, { data })
        const { status, body, tags, paths } = await review(client, {
          ...shown, expected_values: priceReportValues(loaded, new Date()),
        })

        assert.deepEqual([status, body], [expectedStatus, expectedBody])
        assert.equal(client.decisions.length, 1)
        assert.equal(client.decisions[0].p_values, null)
        // Everything else is still what the page sent.
        assert.equal(client.decisions[0].p_pub_id, 7)
        assert.deepEqual(client.decisions[0].p_expected_identity, identity)
        assert.deepEqual(client.decisions[0].p_expected_report, loadedFrom(loaded))
        assert.deepEqual([client.directWrites, tags, paths], [[], [], []])
      }
    }
  })

  it('tells an unknown report, a handled report and an unknown pub apart', async () => {
    const unknown = await review(reviewClient(null), shown)
    assert.deepEqual([unknown.status, unknown.body.error], [404, 'Report not found'])

    const notUuid = await review(reviewClient(null, {}, { readError: { code: '22P02', message: 'invalid input syntax for type uuid' } }), { ...shown, id: 'nope' })
    assert.deepEqual([notUuid.status, notUuid.body.error], [404, 'Report not found'])

    const vanished = await review(reviewClient(regularReport, { data: { result: 'not_found' } }), shown)
    assert.equal(vanished.status, 404)

    const handled = await review(reviewClient({ ...regularReport, status: 'rejected' }, { data: { result: 'not_pending', status: 'rejected' } }), shown)
    assert.equal(handled.status, 409)
    assert.match(handled.body.error, /no longer pending/)

    const noPub = await review(reviewClient(regularReport, { data: { result: 'pub_not_found' } }), shown)
    assert.equal(noPub.status, 404)
    assert.match(noPub.body.error, /pub no longer exists/)
    assert.deepEqual([noPub.tags, noPub.paths], [[], []])
  })

  it('never offers an aggregator lead to the database', async () => {
    const client = reviewClient({ ...regularReport, submission_source: 'aggregator_lead' }, { data: APPLIED })
    const { status, body } = await review(client, shown)

    assert.equal(status, 409)
    assert.match(body.error, /independent evidence/)
    assert.deepEqual([client.decisions, client.directWrites], [[], []])
  })
})

describe('the checked date of an approved price', () => {
  async function checkedAt(report: Row) {
    const client = reviewClient(report, { data: APPLIED })
    const { status, body } = await review(client, shown)
    return { status, body, client, sent: (client.decisions[0]?.p_values as Row | undefined)?.checked_at }
  }

  it('is the time an official menu was read', async () => {
    const { sent, client } = await checkedAt(officialReport)
    assert.equal(sent, OBSERVED)
    assert.equal((client.decisions[0].p_values as Row).price_source, 'official_menu')
    assert.equal((client.decisions[0].p_values as Row).price_confidence, 'high')
  })

  it('falls back to the arrival when an official menu has no earlier observation time', async () => {
    for (const observed_at of [null, '', 'yesterday', '2026-12-11', '2026-02-30T00:00:00Z', '-infinity', '0044-03-15T12:00:00+00:00 BC', '2026-12-13T03:20:00.123457+00:00', '2999-01-01T00:00:00Z']) {
      assert.equal((await checkedAt({ ...officialReport, observed_at })).sent, ARRIVED, String(observed_at))
    }
  })

  it('ignores the date anyone else typed', async () => {
    for (const submission_source of ['manual', 'menu_scan', 'tier_c_report_hero', 'venue_submission', 'community_bounty', null]) {
      assert.equal((await checkedAt({ ...officialReport, submission_source })).sent, ARRIVED, String(submission_source))
    }
  })

  it('refuses a report whose own date is missing, unreadable or in the future', async () => {
    for (const report of [regularReport, officialReport]) {
      for (const created_at of [null, '', 'not-a-date', 'infinity', '0044-03-15T12:00:00+00:00 BC', 20261213, '2026-12-13', '2026-02-30T00:00:00Z', '2999-01-01T00:00:00.000Z']) {
        const { status, body, client } = await checkedAt({ ...report, created_at })
        assert.equal(status, 409, String(created_at))
        assert.match(body.error, /no usable date/)
        assert.deepEqual([client.decisions, client.directWrites], [[], []], String(created_at))
      }
    }
  })

  it('treats a report dated one microsecond after the approval as the future', async t => {
    t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-27T15:00:00.000Z') })
    assert.equal((await checkedAt({ ...regularReport, created_at: '2026-12-27T15:00:00.000000+00:00' })).status, 200)
    assert.equal((await checkedAt({ ...regularReport, created_at: '2026-12-27T15:00:00.000001+00:00' })).status, 409)
  })

  it('is the date the admin queue showed for the same report', async () => {
    for (const report of [
      regularReport,
      officialReport,
      { ...officialReport, observed_at: '2026-12-14T00:00:00+00:00' },
      { ...officialReport, submission_source: null, notes: 'Submitted via menu scan' },
      // Empty text is not the same as none, and must survive the trip.
      { ...regularReport, beer_type: '', evidence_text: '', source_url: '', notes: ' ' },
      happyHourReport,
    ]) {
      const result = (data: unknown) => ({ data, count: 1, error: null })
      const statsClient = {
        rpc: async () => ({ data: { allowed: true }, error: null }),
        from(table: string) {
          const answer = result(table === 'pubs' ? [haynes] : table === 'price_reports' ? [report] : [])
          const builder: any = new Proxy({}, {
            get: (_, key) => key === 'then'
              ? (resolve: (value: unknown) => unknown) => Promise.resolve(answer).then(resolve)
              : () => builder,
          })
          return builder
        },
      }
      const stats = await handleAdminStats(new NextRequest('http://localhost/api/admin/stats', {
        headers: { authorization: 'Bearer correct-password', 'x-forwarded-for': '192.0.2.5' },
      }), { getServiceClient: () => statsClient as never })
      const queue = await stats.json()
      const target = queue.pubsList[0]

      // Send back exactly what the queue showed, as the admin page does.
      const client = reviewClient(report, { data: APPLIED })
      const { status } = await review(client, {
        action: 'approve',
        expected_identity: target.identity,
        expected_before: target.fields,
        expected_report: queue.priceReports.recent[0].loaded,
        expected_values: queue.priceReports.recent[0].values,
      })

      assert.equal(status, 200)
      assert.deepEqual(queue.priceReports.recent[0].values, client.decisions[0].p_values)
      assert.equal(client.decisions[0].p_pub_id, haynes.id)
      assert.deepEqual(client.decisions[0].p_expected_report, loadedFrom(report))
    }
  })
})

describe('refreshing the site after an approval', () => {
  it('expires every cached copy of the price', async () => {
    for (const report of [regularReport, happyHourReport]) {
      const { tags, paths } = await review(reviewClient(report, { data: APPLIED }), shown)
      assert.deepEqual(tags, ['pubs', 'pub:haynes-bar-and-grill', 'verified-price-pubs'])
      assert.deepEqual(paths, ['/armadale/haynes-bar-and-grill', '/armadale'])
    }
  })

  it('still expires the tags when the pub has no suburb to build a path from', async () => {
    const { tags, paths } = await review(reviewClient(regularReport, { data: { ...APPLIED, pub_suburb: null } }), shown)
    assert.deepEqual(tags, ['pubs', 'pub:haynes-bar-and-grill', 'verified-price-pubs'])
    assert.deepEqual(paths, [])
  })

  it('says the price was saved when a refresh fails, and tries the rest', async t => {
    t.mock.method(console, 'error', () => {})
    const { status, body, tags, paths } = await review(
      reviewClient(regularReport, { data: APPLIED }), shown, name => name === 'pubs' || name === '/armadale',
    )

    assert.equal(status, 200)
    assert.equal(body.success, true)
    assert.equal(body.historyId, 41)
    assert.equal(body.refreshFailed, true)
    assert.match(body.warning, /was saved, but refreshing the site failed/)
    assert.deepEqual(tags, ['pub:haynes-bar-and-grill', 'verified-price-pubs'])
    assert.deepEqual(paths, ['/armadale/haynes-bar-and-grill'])
  })
})

describe('a decision the database did not make', () => {
  it('says nothing was saved when the database refused or rolled back', async () => {
    for (const [code, status] of [['22023', 400], ['P0001', 500], ['23514', 500], ['PGRST202', 500]] as const) {
      for (const body of [shown, { action: 'reject' }]) {
        const result = await review(reviewClient(regularReport, { error: { code, message: 'simulated' } }), body)
        assert.equal(result.status, status, code)
        assert.equal(result.body.error, 'Nothing was saved: simulated')
        assert.equal(result.body.success, undefined)
        assert.deepEqual([result.tags, result.paths], [[], []])
      }
    }
  })

  it('does not claim either way when the answer was lost', async () => {
    const result = await review(reviewClient(regularReport, { error: { code: '', message: 'TypeError: fetch failed' } }), shown)
    assert.equal(result.status, 500)
    assert.match(result.body.error, /did not confirm/)
    assert.doesNotMatch(result.body.error, /Nothing was saved/)
  })

  it('does not report success for an answer it does not know', async () => {
    for (const data of [null, {}, { result: 'something_new' }]) {
      const result = await review(reviewClient(regularReport, { data }), shown)
      assert.equal(result.status, 500)
      assert.equal(result.body.success, undefined)
      assert.deepEqual(result.tags, [])
    }
  })
})

describe('rejecting a price report', () => {
  it('uses the same database decision and refreshes nothing', async () => {
    const client = reviewClient({ ...regularReport, created_at: null }, { data: { result: 'rejected', report_id: REPORT_ID } })
    const { status, body, tags, paths } = await review(client, { action: 'reject' })

    assert.equal(status, 200)
    assert.deepEqual(body, { success: true, action: 'rejected' })
    assert.deepEqual(client.decisions, [{ p_report_id: REPORT_ID, p_action: 'reject' }])
    assert.deepEqual([client.directWrites, tags, paths], [[], [], []])
  })

  it('tells an unknown report from one already handled', async () => {
    const unknown = await review(reviewClient(null, { data: { result: 'not_found' } }), { action: 'reject' })
    assert.deepEqual([unknown.status, unknown.body.error], [404, 'Report not found'])

    const notUuid = await review(reviewClient(null, { error: { code: '22P02', message: 'invalid input syntax for type uuid' } }), { action: 'reject', id: 'nope' })
    assert.deepEqual([notUuid.status, notUuid.body.error], [404, 'Report not found'])

    const handled = await review(reviewClient(regularReport, { data: { result: 'not_pending', status: 'verified' } }), { action: 'reject' })
    assert.equal(handled.status, 409)
    assert.match(handled.body.error, /no longer pending/)
  })
})

describe('approving a stale flag', () => {
  it('marks the flag reviewed without asking for a pub or setting a price', async () => {
    const client = reviewClient(staleFlag)
    const { status, body, tags, paths } = await review(client, { action: 'approve' })

    assert.equal(status, 200)
    assert.deepEqual(body, { success: true, action: 'reviewed', pubSlug: haynes.slug })
    assert.equal(client.stored?.status, 'reviewed')
    assert.deepEqual(client.directWrites.map(write => write.table), ['price_reports'])
    assert.deepEqual([client.decisions, tags, paths], [[], [], []])
  })

  it('leaves a flag alone when someone else handled it after it was read', async () => {
    // The update itself must ask for a pending report: the read cannot see this.
    const client = reviewClient(staleFlag, {}, { afterRead: { status: 'rejected' } })
    const { status, body } = await review(client, { action: 'approve' })

    assert.equal(status, 409)
    assert.match(body.error, /no longer pending/)
    assert.equal(client.stored?.status, 'rejected')
  })

  it('refuses a flag that was already handled', async () => {
    const client = reviewClient({ ...staleFlag, status: 'reviewed' })
    assert.equal((await review(client, { action: 'approve' })).status, 409)
    assert.deepEqual(client.directWrites, [])
  })

  it('reports a flag that could not be marked reviewed', async () => {
    // e.g. a status check constraint that does not allow 'reviewed'
    const { status, body } = await review(
      reviewClient(staleFlag, {}, { updateError: { message: 'simulated' } }), { action: 'approve' },
    )
    assert.equal(status, 500)
    assert.match(body.error, /Failed to mark flag reviewed: simulated/)
    assert.equal(body.success, undefined)
  })
})
