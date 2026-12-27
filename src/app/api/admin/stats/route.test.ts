import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { NextRequest } from 'next/server'
import { handleAdminStats } from './route'

describe('admin stats authentication', () => {
  it('reserves a failed attempt using the durable database limiter', async () => {
    process.env.ADMIN_PASSWORD = 'correct-password'
    const rpcCalls: string[] = []
    const client = {
      async rpc(name: string) {
        rpcCalls.push(name)
        return { data: { allowed: true }, error: null }
      },
      from() {
        return { insert: async () => ({ error: null }) }
      },
    }

    const response = await handleAdminStats(new NextRequest('http://localhost/api/admin/stats', {
      headers: { authorization: 'Bearer wrong-password', 'x-forwarded-for': '192.0.2.1' },
    }), { getServiceClient: () => client as never })

    assert.equal(response.status, 401)
    assert.deepEqual(rpcCalls, ['reserve_admin_auth_attempt'])
  })

  it('returns 429 when the failed attempt crosses the durable limit', async () => {
    process.env.ADMIN_PASSWORD = 'correct-password'
    const client = {
      async rpc(name: string) {
        assert.equal(name, 'reserve_admin_auth_attempt')
        return { data: { allowed: false, retry_after_seconds: 900 }, error: null }
      },
      from() {
        return { insert: async () => ({ error: null }) }
      },
    }

    const response = await handleAdminStats(new NextRequest('http://localhost/api/admin/stats', {
      headers: { authorization: 'Bearer wrong-password', 'x-forwarded-for': '192.0.2.2' },
    }), { getServiceClient: () => client as never })

    assert.equal(response.status, 429)
    assert.equal(response.headers.get('retry-after'), '900')
  })
})

describe('admin stats price-report queue', () => {
  it('sends the nine report columns the page decides on, and never the notes', async () => {
    process.env.ADMIN_PASSWORD = 'correct-password'
    const report = {
      id: '00000000-0000-4000-8000-000000000001',
      pub_slug: 'haynes-bar-and-grill',
      reported_price: 9,
      beer_type: 'House Lager',
      reporter_name: 'Local',
      report_type: 'price_report',
      submission_source: null,
      source_url: null,
      evidence_text: '',
      notes: 'Submitted via menu scan. SENTINEL-7f3a',
      observed_at: null,
      created_at: '2026-12-13T03:20:00.123456+00:00',
      status: 'pending',
    }
    const client = {
      rpc: async () => ({ data: { allowed: true }, error: null }),
      from(table: string) {
        const answer = { data: table === 'price_reports' ? [report] : [], count: 1, error: null }
        const builder: any = new Proxy({}, {
          get: (_, key) => key === 'then'
            ? (resolve: (value: unknown) => unknown) => Promise.resolve(answer).then(resolve)
            : () => builder,
        })
        return builder
      },
    }

    const response = await handleAdminStats(new NextRequest('http://localhost/api/admin/stats', {
      headers: { authorization: 'Bearer correct-password', 'x-forwarded-for': '192.0.2.6' },
    }), { getServiceClient: () => client as never })
    const body = await response.text()

    assert.equal(response.status, 200)
    assert.doesNotMatch(body, /SENTINEL/)
    const [row] = JSON.parse(body).priceReports.recent
    assert.deepEqual(row.loaded, {
      pub_slug: 'haynes-bar-and-grill',
      report_type: 'price_report',
      submission_source: null,
      reported_price: 9,
      beer_type: 'House Lager',
      evidence_text: '',
      source_url: null,
      observed_at: null,
      created_at: '2026-12-13T03:20:00.123456+00:00',
    })
    // The notes were read on the server: they are why this is a menu scan.
    assert.equal(row.values.price_source, 'menu_scan')
  })
})
