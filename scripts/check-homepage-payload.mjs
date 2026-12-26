import { stat } from 'node:fs/promises'
import { findHomepageFiles } from './build-outputs.mjs'

const [htmlFile, rscFile] = findHomepageFiles()
const budgets = [
  [htmlFile, 500_000],
  [rscFile, 425_000],
]

for (const [file, limit] of budgets) {
  const { size } = await stat(file)
  if (size > limit) {
    throw new Error(`[homepage-payload] ${file} is ${size} bytes; budget is ${limit}`)
  }
  console.log(`[homepage-payload] PASS: ${file} is ${size} bytes (budget ${limit})`)
}
