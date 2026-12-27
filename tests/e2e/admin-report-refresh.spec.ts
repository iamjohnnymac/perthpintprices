import { expect, test, type Locator, type Page, type Route } from '@playwright/test'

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
      evidence_text: '', source_url: null, observed_at: null, created_at: ARRIVED,
    },
  }
}

const first = report('00000000-0000-4000-8000-000000000001', 9)
const second = report('00000000-0000-4000-8000-000000000002', 9.5)

const submission = {
  id: 1, pubName: 'New Arms', suburb: 'Armadale', address: '1 Example St', price: null, beerType: null,
  submitterEmail: null, status: 'pending', createdAt: ARRIVED,
}

function dashboard(reports: Array<ReturnType<typeof report>>, submissions: Array<typeof submission> = []) {
  return {
    overview: { totalPubs: 1, pricedPubs: 1, unpricedPubs: 0, suburbs: 1, avgPrice: 11.5, minPrice: 11.5, maxPrice: 11.5, vibeTagged: 0 },
    features: { happyHour: 0, cozyPubs: 0, sunsetSpots: 0, dadBars: 0, tabVenues: 0 },
    pushSubscriptions: { total: 0, active: 0 },
    priceReports: { total: 2, pending: reports.length, recent: reports },
    pubSubmissions: { total: submissions.length, pending: submissions.length, recent: submissions },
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

async function expectAllDisabled(actions: Locator, count: number) {
  await expect(actions).toHaveCount(count)
  for (const action of await actions.all()) await expect(action).toBeDisabled()
}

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
    expect(sent.map(body => [body.id, body.expected_report, body.expected_values])).toEqual([[first.id, first.loaded, first.values]])
    // The old rows are still there, as they were, with nothing to press.
    await expectAllDisabled(actions, 4)

    // Neither another tab nor another failed refresh makes the list current.
    await page.getByRole('button', { name: 'Health' }).click()
    await page.getByRole('button', { name: 'Reports' }).click()
    const refresh = page.getByRole('button', { name: 'Refresh' })
    await refresh.click()
    await expect(refresh).toBeEnabled()
    await expect(stale).toBeVisible()
    await expectAllDisabled(actions, 4)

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
  await expectAllDisabled(actions, 4)
})

const saved = { status: 200, json: { success: true, action: 'approved', warning: 'The price was saved, but refreshing the site failed.' } }

for (const [label, decision, message] of [
  ['refused', conflict, conflict.json.error],
  ['saved with a warning', saved, saved.json.warning],
] as const) {
  for (const back of ['before', 'after'] as const) {
    test(`a decision outlives a switch to another tab: ${label}, back ${back} the answer`, async ({ page }) => {
      const { stats, sent, actions, stale } = await openQueue(page, decision)
      const outcome = page.getByRole('alert').filter({ hasText: message })
      const tab = (name: string) => page.getByRole('button', { name, exact: true }).click()

      // A submission waits too: every action in the tab stops, not only the reports'.
      // Its other button, Create page, needs a listing picked first.
      const withSubmission = (...reports: Array<ReturnType<typeof report>>): Answer =>
        route => route.fulfill({ json: dashboard(reports, [submission]) })
      stats.answer = withSubmission(first, second)
      await page.getByRole('button', { name: 'Refresh' }).click()
      await expect(actions).toHaveCount(5)
      await expect(actions.last()).toBeEnabled()

      let release = () => {}
      const held = new Promise<void>(resolve => { release = resolve })
      await page.route('**/api/admin/review', async route => { await held; await route.fallback() })
      const asked = page.waitForRequest('**/api/admin/review')
      await actions.first().click()
      await asked

      await tab('Health')
      await expect(actions).toHaveCount(0)
      await tab('Reports')
      await expectAllDisabled(actions, 5)
      await expect(outcome).toHaveCount(0)
      // Not even a list that loads meanwhile: it may be from before the decision.
      const refresh = page.getByRole('button', { name: 'Refresh' })
      const reloaded = page.waitForResponse('**/api/admin/stats')
      await refresh.click()
      await reloaded
      await expect(refresh).toBeEnabled()
      await expectAllDisabled(actions, 5)

      if (back === 'after') await tab('Health')
      stats.answer = withSubmission(second)
      const refreshed = page.waitForResponse('**/api/admin/stats')
      release()
      await refreshed
      if (back === 'after') await tab('Reports')

      await expect(outcome).toBeVisible()
      await expect(stale).toHaveCount(0)
      await expect(actions).toHaveCount(3)
      await expect(actions.first()).toBeEnabled()
      await expect(actions.last()).toBeEnabled()
      expect(sent).toHaveLength(1)
    })

    test(`a decision outlives a switch to another tab: ${label}, back ${back} the answer, and the refresh fails`, async ({ page }) => {
      const { stats, sent, actions, stale } = await openQueue(page, decision)
      const outcome = page.getByRole('alert').filter({ hasText: message })
      const tab = (name: string) => page.getByRole('button', { name, exact: true }).click()

      let release = () => {}
      const held = new Promise<void>(resolve => { release = resolve })
      await page.route('**/api/admin/review', async route => { await held; await route.fallback() })
      const asked = page.waitForRequest('**/api/admin/review')
      await actions.first().click()
      await asked
      await tab('Health')
      if (back === 'before') {
        await tab('Reports')
        await expectAllDisabled(actions, 4)
      }

      stats.answer = serverError
      const refreshed = page.waitForResponse('**/api/admin/stats')
      release()
      await refreshed
      if (back === 'after') await tab('Reports')

      await expect(outcome).toBeVisible()
      await expect(stale).toBeVisible()
      await expectAllDisabled(actions, 4)
      expect(sent).toHaveLength(1)
    })
  }
}

test('signing out and in again does not forget a decision in flight', async ({ page }) => {
  const { stats, actions, stale } = await openQueue(page, conflict)
  let release = () => {}
  const held = new Promise<void>(resolve => { release = resolve })
  await page.route('**/api/admin/review', async route => { await held; await route.fallback() })
  const asked = page.waitForRequest('**/api/admin/review')
  await actions.first().click()
  await asked

  await page.locator('header button').last().click()
  await page.getByPlaceholder('Enter admin password').fill('stubbed')
  await page.getByRole('button', { name: 'Sign In' }).click()
  await expectAllDisabled(actions, 4)

  stats.answer = list(second)
  release()
  await expect(page.getByRole('alert').filter({ hasText: conflict.json.error })).toBeVisible()
  await expect(stale).toHaveCount(0)
  await expect(actions).toHaveCount(2)
  for (const action of await actions.all()) await expect(action).toBeEnabled()
})
