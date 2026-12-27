import { expect, test, type Page, type Route } from '@playwright/test'

// The admin page after a decision whose list refresh fails. Everything the page
// asks for is stubbed here, so nothing is read from or written to a database.

const ARRIVED = '2026-12-13T03:20:00.123456+00:00'
const STALE = 'The list could not be refreshed, so it may not show your last decision. Reload before deciding anything else.'

const pub = {
  identity: { id: 1, slug: 'test-arms', name: 'Test Arms', suburb: 'Armadale' },
  fields: {
    price: 11.5, price_verified: true, price_source: 'crowdsourced', price_confidence: 'medium',
    last_verified: ARRIVED, price_verified_at: ARRIVED, beer_type: 'Old Lager',
    last_updated: '2026-06-03', updated_at: '2026-06-03T00:00:00+00:00', happy_hour_price: null,
  },
}

function report(id: string, price: number) {
  return {
    id,
    pubSlug: 'test-arms',
    reportedPrice: price,
    beerType: 'House Lager',
    reporter: 'Local',
    reportType: 'price_report',
    submissionSource: 'manual',
    sourceUrl: null,
    evidenceText: null,
    observedAt: null,
    status: 'pending',
    createdAt: ARRIVED,
    kind: 'regular',
    values: {
      path: 'regular', price, price_source: 'crowdsourced', price_confidence: 'medium', checked_at: ARRIVED, beer_type: 'House Lager',
    },
    loaded: {
      pub_slug: 'test-arms', report_type: 'price_report', submission_source: 'manual', reported_price: price, beer_type: 'House Lager',
      evidence_text: '', source_url: null, notes: null, observed_at: null, created_at: ARRIVED,
    },
  }
}

const first = report('00000000-0000-4000-8000-000000000001', 9)
const second = report('00000000-0000-4000-8000-000000000002', 9.5)

function dashboard(reports: Array<ReturnType<typeof report>>) {
  return {
    overview: { totalPubs: 1, pricedPubs: 1, unpricedPubs: 0, suburbs: 1, avgPrice: 11.5, minPrice: 11.5, maxPrice: 11.5, vibeTagged: 0 },
    features: { happyHour: 0, cozyPubs: 0, sunsetSpots: 0, dadBars: 0, tabVenues: 0 },
    pushSubscriptions: { total: 0, active: 0 },
    priceReports: { total: 2, pending: reports.length, recent: reports },
    pubSubmissions: { total: 0, pending: 0, recent: [] },
    snapshot: null,
    priceHistory: { totalChanges: 0, recent: [] },
    recentlyUpdated: [],
    agentActivity: [],
    unpricedPubs: [],
    pubsList: [pub],
    generatedAt: new Date().toISOString(),
  }
}

type Answer = (route: Route) => Promise<void>
const list = (...reports: Array<ReturnType<typeof report>>): Answer => route => route.fulfill({ json: dashboard(reports) })
const serverError: Answer = route => route.fulfill({ status: 500, json: { error: 'simulated' } })
const noConnection: Answer = route => route.abort()

/** Opens the queue with both reports in it. `stats.answer` decides every later refresh. */
async function openQueue(page: Page, decision: { status: number; json: object }) {
  const stats = { answer: list(first, second) }
  const sent: Array<Record<string, unknown>> = []
  await page.route('**/api/admin/stats', route => stats.answer(route))
  await page.route('**/api/admin/review', async route => {
    sent.push(route.request().postDataJSON())
    await route.fulfill(decision)
  })
  await page.goto('/admin')
  await page.getByPlaceholder('Enter admin password').fill('stubbed')
  await page.getByRole('button', { name: 'Sign In' }).click()
  await page.getByRole('button', { name: 'Reports' }).click()
  const actions = page.getByRole('button', { name: /^(Approve|Reject)$/ })
  await expect(actions).toHaveCount(4)
  for (const action of await actions.all()) await expect(action).toBeEnabled()
  return { stats, sent, actions, stale: page.getByRole('alert').filter({ hasText: STALE }) }
}

const approved = { status: 200, json: { success: true, action: 'approved' } }
const conflict = { status: 409, json: { error: 'This pub has changed since the page loaded.' } }

for (const [label, decision, failure] of [
  ['a saved approval, then a server error', approved, serverError],
  ['a saved approval, then no connection', approved, noConnection],
  ['a refused approval, then a server error', conflict, serverError],
] as const) {
  test(`stale queue stays disabled until a refresh works: ${label}`, async ({ page }) => {
    const { stats, sent, actions, stale } = await openQueue(page, decision)

    stats.answer = failure
    await actions.first().click()

    await expect(stale).toBeVisible()
    expect(sent.map(body => [body.id, body.expected_report])).toEqual([[first.id, first.loaded]])
    // The old rows are still there, as they were, with nothing to press.
    await expect(actions).toHaveCount(4)
    for (const action of await actions.all()) await expect(action).toBeDisabled()

    // Neither another tab nor another failed refresh makes the list current.
    await page.getByRole('button', { name: 'Health' }).click()
    await page.getByRole('button', { name: 'Reports' }).click()
    const refresh = page.getByRole('button', { name: 'Refresh' })
    await refresh.click()
    await expect(refresh).toBeEnabled()
    await expect(stale).toBeVisible()
    for (const action of await actions.all()) await expect(action).toBeDisabled()

    stats.answer = list(second)
    await refresh.click()
    await expect(stale).toHaveCount(0)
    await expect(actions).toHaveCount(2)
    for (const action of await actions.all()) await expect(action).toBeEnabled()
    expect(sent).toHaveLength(1)
  })
}

test('a refresh asked for before the decision does not pass for the one after it', async ({ page }) => {
  const { stats, actions, stale } = await openQueue(page, approved)

  let release = () => {}
  const held = new Promise<void>(resolve => { release = resolve })
  stats.answer = async route => { await held; await list(first, second)(route) }
  const early = page.waitForRequest('**/api/admin/stats')
  await page.getByRole('button', { name: 'Refresh' }).click()
  await early

  stats.answer = serverError
  await actions.first().click()
  await expect(stale).toBeVisible()

  const late = page.waitForResponse(response => response.url().endsWith('/api/admin/stats') && response.ok())
  release()
  await (await late).finished()
  // Give the page the chance to act on it before looking.
  await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 250)))
  await expect(stale).toBeVisible()
  for (const action of await actions.all()) await expect(action).toBeDisabled()
})
