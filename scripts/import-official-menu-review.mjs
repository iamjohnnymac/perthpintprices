#!/usr/bin/env node
/**
 * Import approved official-menu review rows as pending price_reports.
 *
 * Default mode is dry-run: it writes a local import plan and does not touch
 * Supabase. Use --write only after reviewing the plan.
 *
 * Every row needs its own observed_at, the time the menu was read, as an ISO
 * time with a zone. Rows without one are skipped and listed, never given a date here.
 *
 * Usage:
 *   npm run import:official-menu-review
 *   npm run import:official-menu-review -- --file scripts/official-menu-review.suggested.json --write
 */
import { createClient } from '@supabase/supabase-js'
import { readFileSync, writeFileSync } from 'node:fs'
import { config } from 'dotenv'

import { planOfficialMenuImport } from '../src/lib/officialMenuImport.ts'

config({ path: '.env.local' })

const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://ifxkoblvgttelzboenpi.supabase.co'
const args = process.argv.slice(2)
const shouldWrite = args.includes('--write')
const reviewFile = arg('--file') || 'scripts/official-menu-review.suggested.json'
const output = arg('--output') || 'scripts/official-menu-import-plan.json'
const decision = arg('--decision') || 'approve_suggested'

const review = JSON.parse(readFileSync(reviewFile, 'utf8'))
if (!Array.isArray(review.rows)) {
  throw new Error(`${reviewFile} must contain a review "rows" array`)
}

const startedAt = new Date()
const { matched, planned: plannedRows, skipped } = planOfficialMenuImport(review.rows, decision, startedAt)
let existingRows = []
let insertRows = plannedRows
let inserted = 0
let writeKeyMode = 'none'

if (shouldWrite) {
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY
  // The duplicate check reads price_reports, which the anon key cannot do.
  if (!serviceKey) {
    throw new Error('SUPABASE_SERVICE_ROLE_KEY is required when using --write')
  }
  writeKeyMode = 'service_role'

  const supabase = createClient(SUPABASE_URL, serviceKey, { auth: { persistSession: false } })
  const { data: existing, error: existingErr } = await supabase
    .from('price_reports')
    .select('id, pub_slug, reported_price, source_url, evidence_text')
    .eq('submission_source', 'official_menu')

  if (existingErr) {
    throw new Error(`existing report lookup failed: ${existingErr.message}`)
  }

  existingRows = existing || []
  const existingKeys = new Set(existingRows.map(reportKey))
  insertRows = plannedRows.filter((row) => !existingKeys.has(reportKey(row)))

  if (insertRows.length > 0) {
    const { error: insertErr } = await supabase.from('price_reports').insert(insertRows)
    if (insertErr) {
      throw new Error(`insert failed: ${insertErr.message}`)
    }
    inserted = insertRows.length
  }
}

const artifact = {
  generated_at: startedAt.toISOString(),
  mode: shouldWrite ? 'write' : 'dry_run',
  review_file: reviewFile,
  decision,
  summary: {
    review_rows: review.rows.length,
    matched_rows: matched,
    skipped_rows: skipped.length,
    planned_rows: plannedRows.length,
    existing_official_menu_rows: existingRows.length,
    insertable_rows: insertRows.length,
    inserted,
  },
  write_key_mode: writeKeyMode,
  rows: insertRows,
  skipped,
}

writeFileSync(output, JSON.stringify(artifact, null, 2))

console.log(`Review file: ${reviewFile}`)
console.log(`Decision: ${decision}`)
console.log(`Mode: ${shouldWrite ? 'write' : 'dry run (no writes)'}`)
console.log(`Write key mode: ${writeKeyMode}`)
console.log(`Planned rows: ${plannedRows.length}`)
console.log(`Skipped rows: ${skipped.length}`)
for (const row of skipped) {
  console.log(`  - ${row.pub_slug || '(no pub_slug)'} $${row.price} ${row.beer_type || ''}: ${row.reason}`)
}
console.log(`Insertable rows: ${insertRows.length}`)
console.log(`Inserted rows: ${inserted}`)
console.log(`Output: ${output}`)

function reportKey(row) {
  return [
    row.pub_slug,
    Number(row.reported_price).toFixed(2),
    row.source_url || '',
    row.evidence_text || '',
  ].join('\n')
}

function arg(flag) {
  const index = args.indexOf(flag)
  return index >= 0 ? args[index + 1] : null
}
