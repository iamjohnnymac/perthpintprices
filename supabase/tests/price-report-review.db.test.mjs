/**
 * TEST ONLY. Proves public.review_price_report() on a real, throwaway PostgreSQL.
 *
 *   node --test --test-reporter=spec supabase/tests/price-report-review.db.test.mjs
 *
 * Node must be able to import TypeScript (22.18 or later), because the parity
 * cases compare the function with src/lib/priceProvenance.ts itself.
 *
 * Needs Docker and the postgres:16-alpine image. Starts its own container with no
 * published port, applies baseline.sql and then every migration in order, and
 * removes the container and its volume afterwards. It takes no connection string,
 * so it cannot be pointed at a real project.
 *
 * Case names D1 to D15 are the acceptance cases of DEV-91.
 */
import assert from 'node:assert/strict'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { readdirSync, readFileSync } from 'node:fs'
import { after, before, beforeEach, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  priceReportCheckedAt, priceReportConfidence, priceReportSource, REPORT_SUBMISSION_SOURCES,
} from '../../src/lib/priceProvenance.ts'

const IMAGE = 'postgres:16-alpine'
const CONTAINER = `ppp-dev91-dbtest-${process.pid}`
const HERE = fileURLToPath(new URL('.', import.meta.url))
const MIGRATIONS = fileURLToPath(new URL('../migrations/', import.meta.url))

const SKIPPED_MIGRATIONS = {
  '20260305050331_enable_pg_net_extension.sql':
    'pg_net is not in the plain postgres image; nothing left after 20260721000000 uses it',
  '20260305050350_create_webhook_notification_triggers.sql':
    'the recorded file does not parse ("AS $" closed by "$$"), and 20260721000000 drops everything it creates',
}

const SIGNATURE = 'public.review_price_report(uuid,text,bigint,jsonb,jsonb,jsonb,jsonb)'
const PSQL = ['psql', '-X', '-q', '-A', '-t', '-U', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-v', 'VERBOSITY=verbose']

/* ---------- database access ---------- */

function sql(text) {
  try {
    return execFileSync('docker', ['exec', '-i', CONTAINER, ...PSQL], { input: text, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 }).trim()
  } catch (error) {
    throw new Error(String(error.stderr || error.message).trim(), { cause: error })
  }
}

const literal = value => value === null || value === undefined
  ? 'null'
  : `'${(typeof value === 'object' ? JSON.stringify(value) : String(value)).replaceAll("'", "''")}'`

/** Rows of a query, as Postgres itself writes them to JSON. */
const rows = query => JSON.parse(sql(`select coalesce(json_agg(q), '[]') from (${query}) as q;`))
const pub = id => rows(`select * from public.pubs where id = ${id}`)[0]
const report = id => rows(`select * from public.price_reports where id = '${id}'`)[0]
const history = () => rows(`select * from public.price_history order by id`)

/** A second, really concurrent connection that can hold a transaction open. */
class Session {
  constructor(name) {
    this.name = name
    this.process = spawn('docker', ['exec', '-i', '-e', `PGAPPNAME=${name}`, CONTAINER, ...PSQL.map(arg => arg === 'ON_ERROR_STOP=1' ? 'ON_ERROR_STOP=0' : arg)])
    this.output = ''
    this.marks = 0
    this.process.stdout.on('data', chunk => { this.output += chunk })
    this.process.stderr.on('data', chunk => { this.output += chunk })
  }

  /** Sends SQL; resolves with everything printed once the server has finished it. */
  run(text) {
    const mark = `--mark-${++this.marks}--`
    const from = this.output.length
    this.process.stdin.write(`${text}\n\\echo ${mark}\n`)
    return waitFor(() => {
      const end = this.output.indexOf(mark, from)
      return end >= 0 && { text: this.output.slice(from, end).trim() }
    }, `${this.name} to finish`).then(done => done.text)
  }

  close() {
    this.process.stdin.end()
    return new Promise(resolve => this.process.once('close', resolve))
  }
}

async function waitFor(check, what, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const value = check()
    if (value) return value
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`)
    await new Promise(resolve => setTimeout(resolve, 25))
  }
}

const waitUntilBlocked = name => waitFor(
  () => sql(`select count(*) from pg_stat_activity where application_name = '${name}' and wait_event_type = 'Lock';`) === '1',
  `${name} to be blocked on a lock`,
)

/* ---------- calling the function ---------- */

const IDENTITY = ['id', 'slug', 'name', 'suburb']
const REGULAR_FIELDS = ['price', 'price_verified', 'price_source', 'price_confidence', 'last_verified', 'price_verified_at', 'beer_type', 'last_updated', 'updated_at']
const HAPPY_HOUR_FIELDS = ['happy_hour_price', 'last_updated', 'updated_at']
const REPORT_KEYS = ['pub_slug', 'report_type', 'submission_source', 'reported_price', 'beer_type', 'evidence_text', 'source_url', 'observed_at', 'created_at']
const pick = (row, keys) => Object.fromEntries(keys.map(key => [key, row[key]]))
const without = (object, key) => Object.fromEntries(Object.entries(object).filter(([name]) => name !== key))

/** The arguments of a correct approval, given what is in the database now. */
function approval(reportId, pubId, { identity = {}, fields = {}, values = {}, loaded = {} } = {}) {
  const [{ target, source }] = rows(`
    select to_json(p) as target, to_json(r) as source
    from public.pubs p, public.price_reports r where p.id = ${pubId} and r.id = '${reportId}'
  `)
  const happyHour = source.report_type === 'happy_hour_report'
  const official = source.submission_source === 'official_menu'
  return {
    reportId,
    pubId,
    identity: { ...pick(target, IDENTITY), ...identity },
    fields: { ...pick(target, happyHour ? HAPPY_HOUR_FIELDS : REGULAR_FIELDS), ...fields },
    values: {
      ...(happyHour
        ? { path: 'happy_hour', happy_hour_price: source.reported_price }
        : {
          path: 'regular',
          price: source.reported_price,
          price_source: official ? 'official_menu' : 'crowdsourced',
          price_confidence: official ? 'high' : 'medium',
          checked_at: official ? source.observed_at : source.created_at,
          beer_type: source.beer_type,
        }),
      ...values,
    },
    loaded: { ...pick(source, REPORT_KEYS), ...loaded },
  }
}

const approveSql = ({ reportId, pubId, identity, fields, values, loaded }) =>
  `select public.review_price_report(${literal(reportId)}, 'approve', ${literal(pubId)}, ${literal(identity)}, ${literal(fields)}, ${literal(values)}, ${literal(loaded)});`
const rejectSql = reportId => `select public.review_price_report(${literal(reportId)}, 'reject');`
const asService = text => `set role service_role;\n${text}`

const approve = args => JSON.parse(sql(asService(approveSql(args))))
const reject = reportId => JSON.parse(sql(asService(rejectSql(reportId))))

/** Everything the function could touch, for "nothing was written" checks. */
const EVERYTHING = `
  select json_agg(t order by id) from public.pubs t;
  select json_agg(t order by id) from public.price_history t;
  select json_agg(t order by id) from public.price_reports t;
`
const everything = () => sql(EVERYTHING)

/**
 * One approval, with the whole state read before and after it. All in one psql
 * run, because starting psql is most of what this file spends its time on.
 */
function attempt(args) {
  const input = `${EVERYTHING}\n\\echo ---\nset role service_role;\n${approveSql(args)}\nreset role;\n\\echo ---\n${EVERYTHING}`
  const { stdout, stderr } = spawnSync(
    'docker', ['exec', '-i', CONTAINER, ...PSQL, '-v', 'ON_ERROR_STOP=0'], { input, encoding: 'utf8' },
  )
  const [before, answer, after] = stdout.split('---\n').map(part => part.trim())
  assert.ok(before && after, `the state was not read: ${stderr}`)
  return { before, after, error: stderr, result: answer ? JSON.parse(answer) : null }
}

function assertRefused(args, pattern, label) {
  const { before, after, error, result } = attempt(args)
  assert.equal(result, null, label)
  assert.match(error, /22023/, label)
  assert.match(error, pattern, label)
  assert.equal(after, before, `${label}: something was written`)
}

function assertConflict(args, label) {
  const { before, after, error, result } = attempt(args)
  assert.equal(error, '', label)
  assert.equal(result.result, 'conflict', label)
  assert.equal(after, before, `${label}: something was written`)
  return result.found
}

function assertReportChanged(args, label) {
  const { before, after, error, result } = attempt(args)
  assert.equal(error, '', label)
  assert.deepEqual(result, { result: 'report_changed', report_id: args.reportId }, label)
  assert.equal(after, before, `${label}: something was written`)
}

/**
 * The answer to approving reports onto pub 1 with many different values, one per
 * line of `cases` (a query giving report_id and values). Each call is undone, so
 * all of them start from the same state. "applied", or the error it raised.
 */
function outcomes(cases) {
  const target = pub(1)
  return JSON.parse(sql(`
    create function pg_temp.outcome(report_id uuid, new_values jsonb) returns text language plpgsql as $$
    declare
      loaded jsonb := (
        select jsonb_object_agg(key, to_jsonb(r)->key)
        from public.price_reports r, unnest(array[${REPORT_KEYS.map(literal)}]) as key where r.id = report_id
      );
    begin
      raise exception using errcode = 'UNDO1', message =
        public.review_price_report(report_id, 'approve', 1, ${literal(pick(target, IDENTITY))}, ${literal(pick(target, REGULAR_FIELDS))}, new_values, loaded)->>'result';
    exception when others then
      return case when sqlstate = 'UNDO1' then sqlerrm else sqlstate || ' ' || sqlerrm end;
    end $$;
    select json_agg(json_build_object('report_id', report_id, 'values', "values", 'outcome', pg_temp.outcome(report_id, "values")))
    from (${cases}) as cases;
  `))
}

/* ---------- fixtures ---------- */

const ARRIVED = '2026-12-13T03:20:00.123456+00:00'
const OBSERVED = '2026-12-11T09:30:00.654321+00:00'
// The first moment both sides accept, and the last one neither does.
const FIRST = '0001-01-01T00:00:00+00:00'
const BEFORE_FIRST = '0001-12-31T23:59:59.999999+00:00 BC'
const CHECKED_BEFORE = '2026-06-02T04:05:06.789012+00:00'
const REPORT = {
  regular: '00000000-0000-4000-8000-000000000001',
  official: '00000000-0000-4000-8000-000000000002',
  happyHour: '00000000-0000-4000-8000-000000000003',
  secondRegular: '00000000-0000-4000-8000-000000000004',
  unknown: '00000000-0000-4000-8000-00000000dead',
}

function seed() {
  sql(`
    truncate public.price_reports, public.price_history, public.pubs restart identity cascade;
    insert into public.pubs (id, name, suburb, slug, price, price_verified, price_source, price_confidence,
      last_verified, price_verified_at, beer_type, last_updated, updated_at, happy_hour_price)
    values
      (1, 'Haynes Bar', 'Armadale', 'haynes-bar', 11.50, true, 'crowdsourced', 'medium',
        '${CHECKED_BEFORE}', '${CHECKED_BEFORE}', 'Old Lager', '2026-06-03', '2026-06-03T00:00:00.5Z', 8.00),
      (2, 'O''Malley''s', 'Fremantle', 'omalleys', null, false, null, null, null, null, null, '2026-05-01', null, null),
      (3, 'The Third', 'Perth', 'the-third', 10, true, 'andrew', 'high', '${CHECKED_BEFORE}', '${CHECKED_BEFORE}',
        'Swan', '2026-05-01', '2026-05-01T00:00:00Z', null);
    insert into public.price_reports (id, pub_slug, reported_price, beer_type, report_type, submission_source,
      source_url, evidence_text, observed_at, created_at)
    values
      ('${REPORT.regular}', 'haynes-bar', 9.10, 'House Lager', 'price_report', 'manual', null, null, '${OBSERVED}', '${ARRIVED}'),
      ('${REPORT.official}', 'haynes-bar', 12, 'Swan Draught', 'price_report', 'official_menu', 'https://example.test/menu', 'Swan 12', '${OBSERVED}', '${ARRIVED}'),
      ('${REPORT.happyHour}', 'haynes-bar', 7, 'House Lager', 'happy_hour_report', 'manual', null, null, null, '${ARRIVED}'),
      ('${REPORT.secondRegular}', 'haynes-bar', 9.80, null, 'price_report', 'manual', null, null, null, '${ARRIVED}');
  `)
}

before(async () => {
  execFileSync('docker', ['run', '-d', '--rm', '--name', CONTAINER, '-e', 'POSTGRES_HOST_AUTH_METHOD=trust', '--network', 'none', IMAGE], { stdio: 'pipe' })
  // The image starts a temporary server first; only the final one listens on TCP.
  await waitFor(() => {
    try {
      execFileSync('docker', ['exec', CONTAINER, 'pg_isready', '-q', '-h', '127.0.0.1', '-U', 'postgres'], { stdio: 'pipe' })
      return true
    } catch {
      return false
    }
  }, 'PostgreSQL to start', 60_000)

  sql(readFileSync(`${HERE}baseline.sql`, 'utf8'))
  console.log(sql('select version();'))
  for (const name of readdirSync(MIGRATIONS).sort()) {
    if (SKIPPED_MIGRATIONS[name]) {
      console.log(`skipped ${name}: ${SKIPPED_MIGRATIONS[name]}`)
      continue
    }
    try {
      sql(readFileSync(`${MIGRATIONS}${name}`, 'utf8'))
    } catch (error) {
      throw new Error(`${name}: ${error.message}`, { cause: error })
    }
    console.log(`applied ${name}`)
  }
})

after(() => {
  execFileSync('docker', ['rm', '-f', '-v', CONTAINER], { stdio: 'pipe' })
})

beforeEach(seed)

/* ---------- the proof ---------- */

describe('approving', () => {
  it('D1 writes exactly one pub, one history row and the link', () => {
    const pubBefore = pub(1)
    const others = JSON.stringify([pub(2), pub(3)])
    const otherReports = JSON.stringify([report(REPORT.official), report(REPORT.happyHour), report(REPORT.secondRegular)])
    const started = Date.now()

    const result = approve(approval(REPORT.regular, 1))

    const [row, ...extra] = history()
    assert.deepEqual(extra, [])
    const writtenAt = row.changed_at
    assert.ok(Math.abs(Date.parse(writtenAt) - started) < 60_000, writtenAt)
    assert.deepEqual(result, {
      result: 'applied',
      report_id: REPORT.regular,
      pub_id: 1,
      history_id: row.id,
      pub_slug: 'haynes-bar',
      pub_suburb: 'Armadale',
      checked_at: ARRIVED,
    })
    assert.deepEqual(pub(1), {
      ...pubBefore,
      price: 9.1,
      price_verified: true,
      price_source: 'crowdsourced',
      price_confidence: 'medium',
      last_verified: ARRIVED,
      price_verified_at: ARRIVED,
      beer_type: 'House Lager',
      last_updated: writtenAt.slice(0, 10),
      updated_at: writtenAt,
    })
    assert.deepEqual(row, {
      id: row.id,
      pub_id: 1,
      price: 9.1,
      happy_hour_price: null,
      beer_type: null,
      changed_at: writtenAt,
      change_type: 'update',
      source: 'crowdsourced',
      verified_at: ARRIVED,
      confidence: 'medium',
    })
    const stored = report(REPORT.regular)
    assert.deepEqual(
      pick(stored, ['status', 'verified_by', 'verified_at', 'applied_pub_id', 'applied_history_id', 'pub_slug']),
      { status: 'verified', verified_by: 'admin', verified_at: writtenAt, applied_pub_id: 1, applied_history_id: row.id, pub_slug: 'haynes-bar' },
    )
    assert.deepEqual(stored.applied_before, {
      identity: { id: 1, slug: 'haynes-bar', name: 'Haynes Bar', suburb: 'Armadale' },
      fields: {
        price: 11.5,
        price_verified: true,
        price_source: 'crowdsourced',
        price_confidence: 'medium',
        last_verified: CHECKED_BEFORE,
        price_verified_at: CHECKED_BEFORE,
        beer_type: 'Old Lager',
        last_updated: '2026-06-03',
        updated_at: '2026-06-03T00:00:00.5+00:00',
      },
    })
    assert.equal(JSON.stringify([pub(2), pub(3)]), others)
    assert.equal(JSON.stringify([report(REPORT.official), report(REPORT.happyHour), report(REPORT.secondRegular)]), otherReports)
  })

  it('D1 clears the beer on the pub when the report names none', () => {
    for (const unnamed of ['null', `''`]) {
      sql(`update public.price_reports set beer_type = ${unnamed} where id = '${REPORT.secondRegular}';`)
      assert.equal(approve(approval(REPORT.secondRegular, 1)).result, 'applied')
      assert.deepEqual(pick(pub(1), ['price', 'beer_type']), { price: 9.8, beer_type: null })
      assert.equal(report(REPORT.secondRegular).applied_before.fields.beer_type, 'Old Lager')
      seed()
    }
  })

  it('D2 a repeat writes nothing and returns the same ids', () => {
    const args = approval(REPORT.regular, 1)
    const first = approve(args)
    const before = everything()

    const second = approve(args)

    assert.deepEqual(second, {
      result: 'already_applied',
      status: 'verified',
      report_id: REPORT.regular,
      pub_id: first.pub_id,
      history_id: first.history_id,
    })
    assert.equal(everything(), before)
    // Asking for a different pub is not the same approval, so it is not "already applied".
    const elsewhere = approve({ ...args, pubId: 2 })
    assert.deepEqual([elsewhere.result, elsewhere.pub_id], ['not_pending', 1])
    assert.equal(everything(), before)
  })

  it('D9 a remapped approval stores the pub it wrote and leaves the report slug alone', () => {
    const own = JSON.stringify(pub(1))
    const result = approve(approval(REPORT.regular, 2))

    assert.deepEqual([result.result, result.pub_id, result.pub_slug], ['applied', 2, 'omalleys'])
    assert.equal(JSON.stringify(pub(1)), own)
    assert.deepEqual(pick(pub(2), ['price', 'price_verified', 'beer_type', 'last_verified']), {
      price: 9.1, price_verified: true, beer_type: 'House Lager', last_verified: ARRIVED,
    })
    assert.deepEqual(rows(`
      select r.pub_slug, p.slug as applied_slug, h.pub_id as history_pub_id
      from public.price_reports r
      join public.pubs p on p.id = r.applied_pub_id
      join public.price_history h on h.id = r.applied_history_id
    `), [{ pub_slug: 'haynes-bar', applied_slug: 'omalleys', history_pub_id: 2 }])
  })

  it('D10 traces every history row to its report by ids alone in a look-alike batch', () => {
    sql(`
      truncate public.price_reports cascade;
      insert into public.price_reports (id, pub_slug, reported_price, beer_type, submission_source, source_url, evidence_text, observed_at)
      select ('00000000-0000-4000-8000-0000000001' || lpad(n::text, 2, '0'))::uuid, slug, 12, 'Swan Draught', 'official_menu',
        'https://example.test/menu', 'Swan 12', '${OBSERVED}'
      from unnest(array['haynes-bar', 'omalleys', 'the-third']) with ordinality as t(slug, n);
    `)
    assert.equal(sql('select count(distinct (created_at, reported_price, beer_type, observed_at)) from public.price_reports;'), '1')
    const id = n => `00000000-0000-4000-8000-0000000001${String(n).padStart(2, '0')}`

    // Reports 1 and 2 are swapped onto each other's pub; report 3 goes to its own.
    const targets = { [id(1)]: 2, [id(2)]: 1, [id(3)]: 3 }
    const results = Object.entries(targets).map(([reportId, pubId]) => approve(approval(reportId, pubId)))

    assert.deepEqual(results.map(result => result.result), ['applied', 'applied', 'applied'])
    const links = rows(`
      select r.id as report_id, r.applied_pub_id, h.id as history_id, h.pub_id
      from public.price_history h join public.price_reports r on r.applied_history_id = h.id order by r.id
    `)
    assert.deepEqual(links, Object.entries(targets).map(([reportId, pubId], index) => ({
      report_id: reportId, applied_pub_id: pubId, history_id: results[index].history_id, pub_id: pubId,
    })))
    assert.equal(history().length, 3)
  })
})

describe('concurrent sessions', () => {
  async function race(firstSql, secondSql) {
    const first = new Session('ppp-first')
    const second = new Session('ppp-second')
    try {
      await first.run('set role service_role; begin;')
      await second.run('set role service_role;')
      const firstResult = JSON.parse(await first.run(firstSql))
      const pending = second.run(secondSql)
      // The second call really is waiting on the first, not merely later.
      await waitUntilBlocked('ppp-second')
      await first.run('commit;')
      return [firstResult, JSON.parse(await pending)]
    } finally {
      await Promise.all([first.close(), second.close()])
    }
  }

  const publicState = () => [rows('select * from public.pubs order by id'), history()]

  /**
   * Sends an approval while another session holds an uncommitted edit of the same
   * report, then commits the edit. `before` is the pubs and history from before
   * either began, and `edited` the report exactly as the edit left it.
   */
  async function approveDuringEdit(args, change) {
    const before = publicState()
    const editor = new Session('ppp-editor')
    const approver = new Session('ppp-approver')
    try {
      const edited = JSON.parse(await editor.run(
        `begin; update public.price_reports r set ${change} where id = '${args.reportId}' returning to_json(r);`,
      ))
      await approver.run('set role service_role;')
      const pending = approver.run(approveSql(args))
      await waitUntilBlocked('ppp-approver')
      await editor.run('commit;')
      return { answer: await pending, before, edited }
    } finally {
      await Promise.all([editor.close(), approver.close()])
    }
  }

  // The app's own comparison cannot see this: the edit is not committed when the
  // approval is sent. None of these edits changes the price, beer, source,
  // confidence or checked date, so nothing else in the function would notice.
  for (const [label, reportId, change] of [
    ['its evidence', REPORT.official, `evidence_text = 'Swan schooner 12'`],
    ['the pub it is for', REPORT.regular, `pub_slug = 'omalleys'`],
    ['the time it says it was seen', REPORT.regular, `observed_at = observed_at + interval '1 microsecond'`],
    ['its arrival', REPORT.happyHour, `created_at = created_at - interval '1 microsecond'`],
  ]) {
    it(`refuses a report when someone else is changing ${label}`, async () => {
      const { answer, before, edited } = await approveDuringEdit(approval(reportId, 1), change)
      assert.deepEqual(JSON.parse(answer), { result: 'report_changed', report_id: reportId })
      assert.deepEqual([publicState(), report(reportId)], [before, edited])
      // Loaded again, the edited report can be approved.
      assert.equal(approve(approval(reportId, 1)).result, 'applied')
    })
  }

  // The page never shows the notes. They only matter to a report from before
  // submission_source existed, whose source is worked out from them.
  for (const source of [`'manual'`, 'null']) {
    it(`intended: applies what the page showed when only the notes change under it and the source stays the same (submission_source ${source})`, async () => {
      sql(`update public.price_reports set submission_source = ${source}, notes = 'Sent by a local' where id = '${REPORT.regular}';`)
      const args = approval(REPORT.regular, 1)
      const { answer } = await approveDuringEdit(args, `notes = 'Sent by another local'`)

      const result = JSON.parse(answer)
      assert.deepEqual([result.result, result.checked_at], ['applied', args.values.checked_at])
      assert.deepEqual(pick(pub(1), ['price', 'price_source', 'price_confidence', 'last_verified', 'beer_type']), {
        price: args.values.price,
        price_source: args.values.price_source,
        price_confidence: args.values.price_confidence,
        last_verified: args.values.checked_at,
        beer_type: args.values.beer_type,
      })
      assert.equal(history().length, 1)
    })
  }

  it('refuses a report without a submission_source when an edit to its notes changes its source', async () => {
    sql(`update public.price_reports set submission_source = null, notes = 'Sent by a local' where id = '${REPORT.regular}';`)
    const args = approval(REPORT.regular, 1)
    assert.equal(args.values.price_source, 'crowdsourced')
    const { answer, before, edited } = await approveDuringEdit(args, `notes = 'Submitted via menu scan'`)

    assert.match(answer, /22023: the source does not match the report/)
    assert.deepEqual([publicState(), report(REPORT.regular)], [before, edited])
    assert.equal(edited.status, 'pending')
  })

  it('D3 two approvals of one report apply once', async () => {
    const args = approval(REPORT.regular, 1)
    const [first, second] = await race(approveSql(args), approveSql(args))

    assert.equal(first.result, 'applied')
    assert.deepEqual([second.result, second.pub_id, second.history_id], ['already_applied', 1, first.history_id])
    assert.equal(history().length, 1)
  })

  it('D3 holds when many sessions start together', async () => {
    const args = approval(REPORT.regular, 1)
    const sessions = Array.from({ length: 8 }, (_, index) => new Session(`ppp-many-${index}`))
    try {
      await Promise.all(sessions.map(session => session.run('set role service_role;')))
      const results = (await Promise.all(sessions.map(session => session.run(approveSql(args))))).map(text => JSON.parse(text))
      assert.equal(results.filter(result => result.result === 'applied').length, 1)
      assert.equal(results.filter(result => result.result === 'already_applied').length, 7)
      assert.equal(new Set(results.map(result => result.history_id)).size, 1)
      assert.equal(history().length, 1)
    } finally {
      await Promise.all(sessions.map(session => session.close()))
    }
  })

  it('D4 approve first, reject second: stays approved', async () => {
    const [first, second] = await race(approveSql(approval(REPORT.regular, 1)), rejectSql(REPORT.regular))

    assert.equal(first.result, 'applied')
    assert.deepEqual([second.result, second.status, second.history_id], ['not_pending', 'verified', first.history_id])
    assert.equal(report(REPORT.regular).status, 'verified')
    assert.equal(pub(1).price, 9.1)
    assert.equal(history().length, 1)
  })

  it('D4 reject first, approve second: stays rejected and the pub is untouched', async () => {
    const pubBefore = pub(1)
    const [first, second] = await race(rejectSql(REPORT.regular), approveSql(approval(REPORT.regular, 1)))

    assert.equal(first.result, 'rejected')
    assert.deepEqual([second.result, second.status, second.pub_id], ['not_pending', 'rejected', null])
    assert.deepEqual(pick(report(REPORT.regular), ['status', 'applied_pub_id', 'applied_history_id', 'applied_before']), {
      status: 'rejected', applied_pub_id: null, applied_history_id: null, applied_before: null,
    })
    assert.deepEqual(pub(1), pubBefore)
    assert.deepEqual(history(), [])
  })

  it('D5 two reports for one pub from the same before-state: the second conflicts', async () => {
    const [first, second] = await race(
      approveSql(approval(REPORT.regular, 1)),
      approveSql(approval(REPORT.secondRegular, 1)),
    )

    assert.equal(first.result, 'applied')
    assert.equal(second.result, 'conflict')
    assert.equal(second.found.fields.price, 9.1)
    assert.equal(pub(1).price, 9.1)
    assert.equal(report(REPORT.secondRegular).status, 'pending')
    assert.equal(history().length, 1)
  })

  it('D5 two happy-hour reports for one pub on one day: the second conflicts', async () => {
    for (const firstPrice of [7, 8]) {
      const [firstArgs, secondArgs] = twoHappyHoursToday(firstPrice)
      const [first, second] = await race(approveSql(firstArgs), approveSql(secondArgs))
      assertSecondHappyHourRefused(first, second, firstPrice)
      seed()
    }
  })
})

/**
 * Two happy-hour approvals from one look at a pub whose last_updated is already
 * today. With 8 the first writes the price that was there, so neither the price
 * nor the date moves.
 */
function twoHappyHoursToday(firstPrice) {
  sql(`
    update public.pubs set last_updated = now() at time zone 'UTC' where id = 1;
    update public.price_reports set reported_price = ${firstPrice} where id = '${REPORT.happyHour}';
    update public.price_reports set report_type = 'happy_hour_report', reported_price = 6 where id = '${REPORT.secondRegular}';
  `)
  return [approval(REPORT.happyHour, 1), approval(REPORT.secondRegular, 1)]
}

function assertSecondHappyHourRefused(first, second, firstPrice) {
  assert.deepEqual([first.result, second.result], ['applied', 'conflict'], `first price ${firstPrice}`)
  assert.equal(second.found.fields.happy_hour_price, firstPrice)
  assert.equal(pub(1).happy_hour_price, firstPrice)
  assert.equal(report(REPORT.secondRegular).status, 'pending')
}

describe('forced failures', () => {
  for (const [label, table, event] of [
    ['the pub update', 'pubs', 'update'],
    ['the history insert', 'price_history', 'insert'],
    ['the report update', 'price_reports', 'update'],
  ]) {
    it(`D6 nothing persists when ${label} fails after writing`, () => {
      const args = approval(REPORT.regular, 1)
      const before = everything()
      sql(`
        create function public.test_fail() returns trigger language plpgsql as $$ begin raise exception 'forced failure on %', tg_table_name; end $$;
        create trigger test_fail after ${event} on public.${table} for each row execute function public.test_fail();
      `)
      try {
        assert.throws(() => approve(args), new RegExp(`forced failure on ${table}`))
        assert.equal(everything(), before)
        assert.equal(report(REPORT.regular).status, 'pending')
      } finally {
        sql(`drop trigger test_fail on public.${table}; drop function public.test_fail();`)
      }
      // The same call then succeeds, so the failure was the only thing stopping it.
      assert.equal(approve(args).result, 'applied')
    })
  }
})

describe('guards', () => {
  it('D7 refuses a different identity and returns the one it found', () => {
    const args = approval(REPORT.regular, 1)
    for (const identity of [{ id: 2 }, { slug: 'omalleys' }, { name: 'Haynes Bar & Grill' }, { suburb: 'Kelmscott' }, { suburb: null }]) {
      const found = assertConflict({ ...args, identity: { ...args.identity, ...identity } }, JSON.stringify(identity))
      assert.deepEqual(found.identity, { id: 1, slug: 'haynes-bar', name: 'Haynes Bar', suburb: 'Armadale' })
    }
  })

  it('D8 refuses when any field it would overwrite has changed', () => {
    const later = '2026-06-02T04:05:06.789013+00:00'
    const wrong = {
      price: [11, 11.504, null],
      price_verified: [false, null],
      price_source: ['andrew', null],
      price_confidence: ['high', null],
      last_verified: [later, null],
      price_verified_at: [later, null],
      beer_type: ['old lager', '', null],
      last_updated: ['2026-06-04', null],
      updated_at: ['2026-06-03T00:00:00Z', null],
    }
    assert.deepEqual(Object.keys(wrong), REGULAR_FIELDS)
    const args = approval(REPORT.regular, 1)
    for (const [field, values] of Object.entries(wrong)) {
      for (const value of values) {
        const found = assertConflict({ ...args, fields: { ...args.fields, [field]: value } }, `${field}=${value}`)
        // args.fields is the pub as it really is.
        assert.deepEqual(found.fields, args.fields)
      }
    }
    // Unchanged, the same arguments go through: only the changed field stopped them.
    assert.equal(approve(args).result, 'applied')
  })

  it('D8 refuses a value where the pub has null, and accepts null for null', () => {
    for (const fields of [{ price: 5 }, { price_source: 'andrew' }, { last_verified: ARRIVED }, { beer_type: '' }]) {
      assertConflict(approval(REPORT.regular, 2, { fields }), JSON.stringify(fields))
    }
    assert.equal(approve(approval(REPORT.regular, 2)).result, 'applied')
  })

  it('D8 matches the same value written another way', () => {
    const result = approve(approval(REPORT.regular, 1, {
      fields: { price: '11.5', last_verified: '2026-06-02T12:05:06.789012+08:00' },
    }))
    assert.equal(result.result, 'applied')
  })

  it('D8 treats a missing key as an error, even when the pub has null there', () => {
    const args = approval(REPORT.regular, 2)
    for (const key of REGULAR_FIELDS) {
      assertRefused({ ...args, fields: without(args.fields, key) }, new RegExp(`missing keys: before\\.${key}`), key)
    }
    for (const key of IDENTITY) {
      assertRefused({ ...args, identity: without(args.identity, key) }, new RegExp(`missing keys: identity\\.${key}`), key)
    }
    for (const key of ['price', 'price_source', 'price_confidence', 'checked_at', 'beer_type']) {
      assertRefused({ ...args, values: without(args.values, key) }, new RegExp(`missing keys: values\\.${key}`), key)
    }
    for (const part of ['identity', 'fields', 'values', 'loaded', 'pubId']) {
      assertRefused({ ...args, [part]: null }, /are required/, part)
    }
  })

  it('D8 refuses a key in the wrong object, so nothing can stand in for the before-state', () => {
    const args = approval(REPORT.regular, 1)
    // The stale beer is what the admin saw; the true one hides in the identity.
    assertRefused(
      { ...args, fields: { ...args.fields, beer_type: 'Older Lager' }, identity: { ...args.identity, beer_type: 'Old Lager' } },
      /unexpected keys: identity\.beer_type/, 'true beer in the identity',
    )
    for (const [part, label, keys] of [
      ['identity', 'identity', [...REGULAR_FIELDS, 'happy_hour_price', 'extra']],
      ['fields', 'before', [...IDENTITY, 'happy_hour_price', 'extra']],
      ['values', 'values', ['happy_hour_price', 'last_verified', 'extra']],
    ]) {
      for (const key of keys) {
        assertRefused({ ...args, [part]: { ...args[part], [key]: null } }, new RegExp(`unexpected keys: ${label}\\.${key}`), `${label}.${key}`)
      }
    }
    const happyHour = approval(REPORT.happyHour, 1)
    for (const [part, label, key] of [['identity', 'identity', 'happy_hour_price'], ['fields', 'before', 'price'], ['values', 'values', 'price']]) {
      assertRefused({ ...happyHour, [part]: { ...happyHour[part], [key]: 8 } }, new RegExp(`unexpected keys: ${label}\\.${key}`), `happy hour ${label}.${key}`)
    }
  })

  it('refuses when any part of the report differs from what the page loaded', () => {
    sql(`update public.price_reports set evidence_text = '' where id = '${REPORT.official}';`)
    const later = '2026-12-11T09:30:00.654322+00:00'
    const wrong = {
      pub_slug: ['omalleys', 'Haynes-bar', null],
      report_type: ['happy_hour_report', null],
      submission_source: ['manual', null],
      reported_price: [12.5, 12.001, null],
      beer_type: ['swan draught', 'Swan Draught ', '', null],
      evidence_text: ['Swan 12', ' ', null],
      source_url: ['https://example.test/menu/', '', null],
      observed_at: [later, null],
      created_at: [later, null],
    }
    assert.deepEqual(Object.keys(wrong), REPORT_KEYS)
    // An empty text makes this medium; the source URL alone is not evidence.
    const args = approval(REPORT.official, 1, { values: { price_confidence: 'medium' } })
    for (const [key, values] of Object.entries(wrong)) {
      for (const value of values) {
        assertReportChanged({ ...args, loaded: { ...args.loaded, [key]: value } }, `${key}=${JSON.stringify(value)}`)
      }
    }
    // A value where the report has null. The page saw this one with no beer or link.
    const plain = approval(REPORT.secondRegular, 1)
    for (const [key, value] of [['beer_type', ''], ['evidence_text', ''], ['source_url', ''], ['observed_at', ARRIVED]]) {
      assert.equal(plain.loaded[key], null, key)
      assertReportChanged({ ...plain, loaded: { ...plain.loaded, [key]: value } }, `${key} was null`)
    }
    const happyHour = approval(REPORT.happyHour, 1)
    assertReportChanged({ ...happyHour, loaded: { ...happyHour.loaded, evidence_text: 'x' } }, 'happy hour')

    // The same values go through, however the price and times are written.
    assert.equal(approve({ ...args, loaded: { ...args.loaded, reported_price: '12.000', observed_at: '2026-12-11T17:30:00.654321+08:00' } }).result, 'applied')
  })

  it('says a report changed, not that it cannot set a price, when it became a flag or a lead', () => {
    const args = approval(REPORT.regular, 1)
    for (const change of [`submission_source = 'aggregator_lead'`, `submission_source = 'stale_flag'`, `report_type = 'outdated_flag'`]) {
      sql(`update public.price_reports set ${change} where id = '${REPORT.regular}';`)
      assertReportChanged(args, change)
      seed()
    }
  })

  it('refuses an approval that does not say exactly what the page loaded', () => {
    for (const reportId of [REPORT.regular, REPORT.happyHour]) {
      const args = approval(reportId, 1)
      for (const key of REPORT_KEYS) {
        assertRefused({ ...args, loaded: without(args.loaded, key) }, new RegExp(`missing keys: report\\.${key}`), key)
      }
      for (const key of ['id', 'status', 'notes', 'extra']) {
        assertRefused({ ...args, loaded: { ...args.loaded, [key]: null } }, new RegExp(`unexpected keys: report\\.${key}`), key)
      }
      for (const loaded of [null, [], '"text"']) {
        assertRefused({ ...args, loaded }, /are required/, JSON.stringify(loaded))
      }
    }
  })

  it('D11 publishes the observation time of an official menu', () => {
    const result = approve(approval(REPORT.official, 1))

    assert.equal(result.checked_at, OBSERVED)
    assert.deepEqual(pick(pub(1), ['price', 'price_source', 'last_verified', 'price_verified_at']), {
      price: 12, price_source: 'official_menu', last_verified: OBSERVED, price_verified_at: OBSERVED,
    })
    assert.deepEqual(pick(history()[0], ['source', 'verified_at']), { source: 'official_menu', verified_at: OBSERVED })
  })

  it('D11 refuses every other date', () => {
    const date = /checked date is not one this report supports/
    const refuse = (reportId, checked_at) => assertRefused(
      approval(reportId, 1, { values: { checked_at } }), date, `${reportId} ${checked_at}`,
    )

    for (const reportId of [REPORT.regular, REPORT.official]) {
      for (const checked_at of [null, '2026-12-13T03:20:00.123457+00:00', '2026-12-12T00:00:00Z', '2999-01-01T00:00:00Z', 'infinity', '-infinity', 'now']) {
        refuse(reportId, checked_at)
      }
    }
    // Only an official menu may use the observation time, and it must.
    refuse(REPORT.regular, OBSERVED)
    refuse(REPORT.official, ARRIVED)
    // A report that does not say where it came from is not an official menu.
    sql(`update public.price_reports set submission_source = null where id = '${REPORT.regular}';`)
    refuse(REPORT.regular, OBSERVED)
    // An observation later than the report's arrival is never usable, even when it matches.
    sql(`update public.price_reports set observed_at = created_at + interval '1 microsecond' where id = '${REPORT.official}';`)
    refuse(REPORT.official, report(REPORT.official).observed_at)
    assert.equal(approve(approval(REPORT.official, 1, { values: { checked_at: ARRIVED } })).result, 'applied')
  })

  it('D11 refuses a report that says it arrived in the future or has no arrival time', () => {
    for (const created of [`now() + interval '1 minute'`, 'null', `'infinity'`, `'-infinity'`, `'0044-03-15T12:00:00Z BC'`, `'${BEFORE_FIRST}'`]) {
      sql(`update public.price_reports set created_at = ${created} where id in ('${REPORT.regular}', '${REPORT.official}');`)
      for (const reportId of [REPORT.regular, REPORT.official]) {
        assertRefused(approval(reportId, 1), /checked date/, `${created} ${reportId}`)
      }
    }
  })

  it('D11 accepts exactly the date the admin page derives, for every source', () => {
    sql(`
      truncate public.price_reports cascade;
      insert into public.price_reports (pub_slug, reported_price, submission_source, evidence_text, source_url, created_at, observed_at)
      select 'haynes-bar', 12, source, 'Swan 12', 'https://example.test/menu', arrived::timestamptz, observed::timestamptz
      from unnest(array[${REPORT_SUBMISSION_SOURCES.map(literal)}, null]) as source,
        unnest(array['${ARRIVED}', '${FIRST}', '${BEFORE_FIRST}', '0044-03-15T12:00:00Z BC']) as arrived,
        unnest(array[null, '-infinity', 'infinity', '${OBSERVED}', '2026-12-13T03:20:00.123455Z', '${ARRIVED}', '2026-12-13T03:20:00.123457Z',
          '0044-03-15T12:00:00Z BC', '${BEFORE_FIRST}', '${FIRST}']) as observed;
    `)
    const reports = rows('select * from public.price_reports').filter(row => !['aggregator_lead', 'stale_flag'].includes(row.submission_source))
    assert.equal(reports.length, 7 * 4 * 10)
    const derived = new Map(reports.map(row => [row.id, priceReportCheckedAt(row, new Date())]))
    assert.deepEqual(new Set(derived.values()), new Set([ARRIVED, OBSERVED, '2026-12-13T03:20:00.123455+00:00', FIRST, null]))

    // Each report is offered its own two dates and some that belong to no report.
    const offers = reports.flatMap(row => [...new Set([row.created_at, row.observed_at, OBSERVED, FIRST, 'infinity', null])].map(checked_at => ({
      report_id: row.id,
      values: {
        path: 'regular', price: 12, beer_type: null, checked_at,
        price_source: priceReportSource(row), price_confidence: priceReportConfidence(row),
      },
    })))
    const answers = outcomes(`select * from json_to_recordset(${literal(offers)}) as offer(report_id uuid, "values" jsonb)`)
    assert.equal(answers.length, offers.length)
    for (const { report_id, values, outcome } of answers) {
      const expected = derived.get(report_id) !== null && values.checked_at === derived.get(report_id)
        ? 'applied'
        : '22023 the checked date is not one this report supports'
      assert.equal(outcome, expected, JSON.stringify([reports.find(row => row.id === report_id), values]))
    }
    assert.equal(answers.filter(answer => answer.outcome === 'applied').length, [...derived.values()].filter(Boolean).length)
  })

  it('accepts exactly the source and confidence the admin page derives, for every kind of report', () => {
    const [{ definition }] = rows(`
      select pg_get_constraintdef(oid) as definition from pg_constraint where conname = 'price_reports_submission_source_check'
    `)
    const allowed = [...definition.matchAll(/'([a-z_]+)'/g)].map(match => match[1])
    assert.deepEqual([...allowed].sort(), [...REPORT_SUBMISSION_SOURCES].sort())

    // Notes only matter to a report without a stored source. The blank text is
    // blank to JavaScript's trim(), which counts more characters than SQL's.
    const text = `unnest(array[null, '', E' \\t\\n\\u00a0\\u2003\\ufeff', 'x'])`
    sql(`
      truncate public.price_reports cascade;
      insert into public.price_reports (pub_slug, reported_price, submission_source, notes, evidence_text, source_url, created_at)
      select 'haynes-bar', 12, source, notes, evidence, url, '${ARRIVED}'
      from unnest(array[${allowed.map(literal)}, null]) as source,
        unnest(array[null, 'Sent by a local', 'Submitted via Menu Scan', '[source:tier-c-report-hero] hello', '[source:tier_c_report_hero]']) as notes,
        ${text} as evidence, ${text} as url;
    `)
    const reports = rows('select * from public.price_reports')
    assert.equal(reports.length, 9 * 5 * 4 * 4)

    // Every source with every confidence, including ones no report may claim.
    const answers = outcomes(`
      select r.id as report_id, jsonb_build_object('path', 'regular', 'price', 12, 'beer_type', null,
        'checked_at', r.created_at, 'price_source', source, 'price_confidence', confidence) as "values"
      from public.price_reports r,
        unnest(array['andrew', 'crowdsourced', 'menu_scan', 'official_menu', 'venue_submission', 'aggregator_lead', 'stale_flag', 'manual', null]) as source,
        unnest(array['high', 'medium', 'low', null]) as confidence
    `)
    assert.equal(answers.length, reports.length * 9 * 4)
    const byId = new Map(reports.map(row => [row.id, row]))
    const accepted = new Map()
    for (const { report_id, values, outcome } of answers) {
      const row = byId.get(report_id)
      const label = () => JSON.stringify([row, values])
      if (['aggregator_lead', 'stale_flag'].includes(row.submission_source)) {
        assert.equal(outcome, '22023 this kind of report cannot set a price', label())
        continue
      }
      const rightSource = values.price_source === priceReportSource(row)
      const rightConfidence = values.price_confidence === priceReportConfidence(row)
      if (rightSource && rightConfidence) {
        assert.equal(outcome, 'applied', label())
        accepted.set(report_id, `${row.submission_source}: ${values.price_source} ${values.price_confidence}`)
      } else {
        assert.equal(outcome, `22023 the ${rightSource ? 'confidence' : 'source'} does not match the report`, label())
      }
    }
    assert.equal(accepted.size, 7 * 5 * 4 * 4)
    console.log(`accepted: ${[...new Set(accepted.values())].sort().join(', ')}`)
  })

  it('D13 refuses any price that is not the reported price to the cent', () => {
    const good = approval(REPORT.regular, 1)
    for (const price of [9.104, 9.1000001, 9.11, 9, -9.1, null, 'NaN']) {
      assertRefused({ ...good, values: { ...good.values, price } }, /exactly the reported price/, `price ${price}`)
    }
    // Even when the stored report itself carries more than two decimals, which the
    // column type prevents today. The failed call ends the session, so all of this
    // rolls back.
    const args = approval(REPORT.regular, 1, { values: { price: 9.104 }, loaded: { reported_price: 9.104 } })
    const before = everything()
    assert.throws(() => sql(`
      begin;
      drop view public.price_reporter_leaderboard, public.pub_price_confirmations;
      alter table public.price_reports alter column reported_price type numeric;
      update public.price_reports set reported_price = 9.104 where id = '${REPORT.regular}';
      ${asService(approveSql(args))}
      commit;
    `), /22023.*exactly the reported price/)
    assert.equal(everything(), before)
  })

  it('refuses a path, source, beer or report kind the report does not support', () => {
    assertRefused(approval(REPORT.regular, 1, { values: { path: 'happy_hour', happy_hour_price: 9.1 } }), /path does not match/, 'happy-hour path')
    assertRefused(approval(REPORT.happyHour, 1, { values: { path: 'regular' } }), /path does not match/, 'regular path')
    assertRefused(approval(REPORT.regular, 1, { values: { price_source: 'official_menu' } }), /source does not match/, 'official source')
    assertRefused(approval(REPORT.official, 1, { values: { price_source: 'crowdsourced' } }), /source does not match/, 'official report, other source')
    assertRefused(approval(REPORT.regular, 1, { values: { price_source: 'andrew', price_confidence: 'high' } }), /source does not match/, 'manual report as a phone call')
    assertRefused(approval(REPORT.regular, 1, { values: { price_confidence: 'high' } }), /confidence does not match/, 'manual report as high')
    assertRefused(approval(REPORT.regular, 1, { values: { beer_type: 'Something Else' } }), /beer does not match/, 'beer')
    for (const change of [`submission_source = 'aggregator_lead'`, `submission_source = 'stale_flag'`, `report_type = 'outdated_flag'`]) {
      sql(`update public.price_reports set ${change} where id = '${REPORT.regular}';`)
      assertRefused(approval(REPORT.regular, 1), /cannot set a price/, change)
      seed()
    }
  })

  it('D14 tells an unknown report from one that is no longer pending', () => {
    const args = approval(REPORT.regular, 1)
    assert.deepEqual(approve({ ...args, reportId: REPORT.unknown }), { result: 'not_found' })
    assert.deepEqual(reject(REPORT.unknown), { result: 'not_found' })

    assert.deepEqual(reject(REPORT.regular), { result: 'rejected', report_id: REPORT.regular })
    const stored = report(REPORT.regular)
    assert.deepEqual([stored.status, stored.verified_by, stored.applied_pub_id], ['rejected', 'admin', null])
    assert.ok(stored.verified_at)

    const before = everything()
    for (const again of [() => approve(args), () => reject(REPORT.regular)]) {
      assert.deepEqual(again(), { result: 'not_pending', status: 'rejected', report_id: REPORT.regular, pub_id: null, history_id: null })
    }
    assert.equal(everything(), before)

    // A report approved before links were stored is handled, but not "already applied".
    sql(`update public.price_reports set status = 'verified' where id = '${REPORT.secondRegular}';`)
    assert.equal(approve(approval(REPORT.secondRegular, 1)).result, 'not_pending')
  })

  it('reports an unknown pub without touching the report', () => {
    const before = everything()
    const args = { ...approval(REPORT.regular, 1), pubId: 999 }
    assert.deepEqual(approve(args), { result: 'pub_not_found', report_id: REPORT.regular })
    assert.equal(everything(), before)
  })
})

describe('D12 privileges', () => {
  it('only service_role may execute the function', () => {
    const args = approval(REPORT.regular, 1)
    const before = everything()
    for (const role of ['anon', 'authenticated']) {
      assert.equal(sql(`select has_function_privilege('${role}', '${SIGNATURE}', 'execute');`), 'f')
      for (const call of [approveSql(args), rejectSql(REPORT.regular)]) {
        assert.throws(() => sql(`set role ${role};\n${call}`), /42501.*permission denied for function review_price_report/)
      }
    }
    assert.equal(everything(), before)
    assert.equal(sql(`select has_function_privilege('service_role', '${SIGNATURE}', 'execute');`), 't')
  })

  it('the link is readable by service_role and by nobody public', () => {
    approve(approval(REPORT.regular, 1))
    const read = 'select applied_pub_id, applied_history_id, applied_before from public.price_reports where applied_pub_id is not null'
    for (const role of ['anon', 'authenticated']) {
      assert.equal(sql(`set role ${role}; select count(*) from (${read}) as q;`), '0', role)
      // The report links to a row this role can read; that row must not link back.
      assert.equal(sql(`set role ${role}; select count(*) from public.price_history;`), '1', role)
    }
    assert.equal(sql(`set role service_role; select count(*) from (${read}) as q;`), '1')
    assert.deepEqual(rows(`select column_name from information_schema.columns where table_name = 'price_history' and column_name ~ 'report|applied'`), [])
  })

  it('a public report can still be submitted, but not with a link', () => {
    approve(approval(REPORT.regular, 1))
    const linked = history()[0].id
    const insert = (columns, values) => `insert into public.price_reports (pub_slug, reported_price${columns}) values ('omalleys', 9${values});`
    for (const role of ['anon', 'authenticated']) {
      sql(`set role ${role}; ${insert('', '')}`)
      for (const [column, value] of [['applied_pub_id', '1'], ['applied_history_id', String(linked)], ['applied_before', `'{}'`]]) {
        assert.throws(() => sql(`set role ${role}; ${insert(`, ${column}`, `, ${value}`)}`), /42501.*row-level security/, `${role} ${column}`)
      }
    }
    assert.equal(sql(`select count(*) from public.price_reports where pub_slug = 'omalleys';`), '2')
  })

  it('runs with a fixed search path as a definer function', () => {
    assert.deepEqual(rows(`select prosecdef, proconfig from pg_proc where oid = '${SIGNATURE}'::regprocedure`), [
      { prosecdef: true, proconfig: ['search_path=""', 'TimeZone=UTC'] },
    ])
  })

  it('the migration can be run twice', () => {
    approve(approval(REPORT.regular, 1))
    const before = everything()
    sql(readFileSync(`${MIGRATIONS}20261227000000_atomic_price_report_review.sql`, 'utf8'))
    assert.equal(everything(), before)
  })
})

describe('D15 happy hour', () => {
  it('changes only the happy-hour price, and links the report', () => {
    const pubBefore = pub(1)
    const others = JSON.stringify([pub(2), pub(3)])
    const args = approval(REPORT.happyHour, 1)

    const result = approve(args)

    assert.deepEqual(result, {
      result: 'applied', report_id: REPORT.happyHour, pub_id: 1, history_id: null,
      pub_slug: 'haynes-bar', pub_suburb: 'Armadale', checked_at: null,
    })
    const stored = report(REPORT.happyHour)
    assert.deepEqual(pub(1), {
      ...pubBefore, happy_hour_price: 7, last_updated: stored.verified_at.slice(0, 10), updated_at: stored.verified_at,
    })
    assert.deepEqual(history(), [])
    assert.deepEqual(pick(stored, ['status', 'applied_pub_id', 'applied_history_id', 'applied_before']), {
      status: 'verified',
      applied_pub_id: 1,
      applied_history_id: null,
      applied_before: {
        identity: { id: 1, slug: 'haynes-bar', name: 'Haynes Bar', suburb: 'Armadale' },
        fields: { happy_hour_price: 8, last_updated: '2026-06-03', updated_at: '2026-06-03T00:00:00.5+00:00' },
      },
    })
    assert.equal(JSON.stringify([pub(2), pub(3)]), others)
    assert.equal(approve(args).result, 'already_applied')
  })

  it('two reports from one look at the pub: the second conflicts, even when the first changed no price', () => {
    for (const firstPrice of [7, 8]) {
      const [firstArgs, secondArgs] = twoHappyHoursToday(firstPrice)
      assertSecondHappyHourRefused(approve(firstArgs), approve(secondArgs), firstPrice)
      // Looked at again, the second report can be approved.
      assert.equal(approve(approval(REPORT.secondRegular, 1)).result, 'applied')
      seed()
    }
  })

  it('has the same guards', () => {
    for (const change of [
      { identity: { name: 'Other' } }, { fields: { happy_hour_price: null } }, { fields: { happy_hour_price: 8.004 } },
      { fields: { last_updated: '2026-06-04' } }, { fields: { updated_at: '2026-06-03T00:00:00Z' } }, { fields: { updated_at: null } },
    ]) {
      assertConflict(approval(REPORT.happyHour, 1, change), JSON.stringify(change))
    }
    const args = approval(REPORT.happyHour, 1)
    for (const key of HAPPY_HOUR_FIELDS) {
      assertRefused({ ...args, fields: without(args.fields, key) }, new RegExp(`missing keys: before\\.${key}`), key)
    }
    assertRefused(approval(REPORT.happyHour, 1, { values: { happy_hour_price: 7.001 } }), /exactly the reported price/, 'three decimals')
  })

  it('persists nothing when the report update fails', () => {
    const args = approval(REPORT.happyHour, 1)
    const before = everything()
    sql(`
      create function public.test_fail() returns trigger language plpgsql as $$ begin raise exception 'forced failure'; end $$;
      create trigger test_fail after update on public.price_reports for each row execute function public.test_fail();
    `)
    try {
      assert.throws(() => approve(args), /forced failure/)
      assert.equal(everything(), before)
    } finally {
      sql('drop trigger test_fail on public.price_reports; drop function public.test_fail();')
    }
  })
})
