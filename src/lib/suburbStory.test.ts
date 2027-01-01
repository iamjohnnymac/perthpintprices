import assert from 'node:assert/strict'
import test from 'node:test'
import { getSuburbMetaText, getSuburbStory } from './suburbStory'
import type { SuburbInfo } from './supabase'
import type { Pub } from '@/types/pub'

const pub = (id: number, regularPrice: number | null, overrides: Partial<Pub> = {}) => ({
  id, name: `Pub ${id}`, slug: `pub-${id}`, suburb: 'Port Kennedy', regularPrice, price: regularPrice,
  priceVerified: true, happyHour: null, isHappyHourNow: false, ...overrides,
}) as Pub

function metaFor(pubs: Pub[]) {
  const suburb = { name: 'Port Kennedy', slug: 'port-kennedy', pubCount: pubs.length, verifiedCount: 0 } as SuburbInfo
  return getSuburbMetaText(suburb, getSuburbStory({ suburb, pubs, nearbySuburbs: [], perthAvgPrice: 11, suburbSlug: 'port-kennedy' }))
}

test('suburb title counts pubs with a checked price, not every listed pub', () => {
  const pubs = [pub(1, 10), pub(2, 12.5), pub(3, null), pub(4, 8, { priceVerified: false })]
  assert.deepEqual(metaFor(pubs), {
    title: 'Cheapest Pints in Port Kennedy: 2 Pubs from $10.00',
    description: 'Checked pint prices for 2 of 4 pubs in Port Kennedy, Perth. Cheapest checked pint: $10.00 at Pub 1. Checked average: $11.25. Find the best deals near you.',
  })
})

test('listing another pub without a price leaves the suburb title alone', () => {
  const before = metaFor([pub(1, 10), pub(2, null)])
  const after = metaFor([pub(1, 10), pub(2, null), pub(3, null)])
  assert.equal(before.title, 'Cheapest Pints in Port Kennedy: 1 Pub from $10.00')
  assert.equal(after.title, before.title)
  assert.match(after.description, /^Checked pint prices for 1 of 3 pubs in Port Kennedy, Perth\./)
})

test('suburb title promises no price when none is checked', () => {
  assert.deepEqual(metaFor([pub(1, null), pub(2, 9, { priceVerified: false })]), {
    title: 'Pints in Port Kennedy: 2 Pubs Listed',
    description: '2 pubs listed in Port Kennedy, Perth. No checked pint price there yet. See nearby suburbs or report a price.',
  })
  assert.equal(metaFor([pub(1, null)]).title, 'Pints in Port Kennedy: 1 Pub Listed')
})
