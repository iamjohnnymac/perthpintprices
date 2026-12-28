import { seededVariant } from '@/lib/seededVariant'
import type { SuburbInfo } from '@/lib/supabase'
import type { Pub } from '@/types/pub'

export interface SuburbStoryCard {
  id: 'spread' | 'average' | 'coverage' | 'happy-hour' | 'nearby'
  label: string
  title: string
  body: string
  href?: string
  linkLabel?: string
}

export interface SuburbStoryFaq {
  question: string
  answer: string
}

export interface CheaperNearbySuburb {
  name: string
  slug: string
  avgPrice: number | null
  cheapestPrice: number | null
  verifiedCount: number
}

export interface SuburbStory {
  verifiedPubs: Pub[]
  verifiedCount: number
  missingCount: number
  coveragePercent: number
  suburbAvgPrice: number | null
  minPrice: number | null
  maxPrice: number | null
  cheapestPub: Pub | null
  happyHourCount: number
  activeHappyHourCount: number
  cheaperNearbySuburbs: CheaperNearbySuburb[]
  cards: SuburbStoryCard[]
  faqs: SuburbStoryFaq[]
}

interface SuburbStoryInput {
  suburb: SuburbInfo
  pubs: Pub[]
  nearbySuburbs: SuburbInfo[]
  perthAvgPrice: number
  suburbSlug: string
}

function money(value: number): string {
  return `$${value.toFixed(2).replace(/\.00$/, '')}`
}

function numericPrice(price: string | number | null | undefined): number | null {
  if (price == null || price === 'TBC') return null
  const value = Number(price)
  return Number.isFinite(value) && value > 0 ? value : null
}

function priceWord(delta: number): string {
  if (Math.abs(delta) < 0.25) return 'about level with'
  return delta < 0 ? 'under' : 'over'
}

function joinNames(items: { name: string }[]): string {
  if (items.length === 0) return ''
  if (items.length === 1) return items[0].name
  return `${items.slice(0, -1).map(item => item.name).join(', ')} and ${items[items.length - 1].name}`
}

function question(seed: string, kind: 'cheapest' | 'average' | 'happyHour' | 'nearby' | 'missing', suburbName: string): string {
  const pools = {
    cheapest: [
      `Where is the cheapest verified pint in ${suburbName}?`,
      `What is the cheapest pint we have checked in ${suburbName}?`,
      `Which ${suburbName} pub is cheapest right now?`,
    ],
    average: [
      `Is ${suburbName} cheaper than the Perth average?`,
      `How does ${suburbName} compare with Perth overall?`,
      `Is a pint in ${suburbName} dear by Perth standards?`,
    ],
    happyHour: [
      `Are there happy hours in ${suburbName}?`,
      `Which ${suburbName} pubs list happy hours?`,
      `Can I find a happy-hour pint in ${suburbName}?`,
    ],
    nearby: [
      `What should I check near ${suburbName}?`,
      `Which nearby suburbs have checked pint data?`,
      `Where else nearby has pint prices?`,
    ],
    missing: [
      `Why are prices missing in ${suburbName}?`,
      `Why are some ${suburbName} pubs marked TBC?`,
      `How complete is the ${suburbName} price list?`,
    ],
  } as const

  return seededVariant(`${seed}:${kind}`, pools[kind])
}

/**
 * Search title and description for a suburb page. Any count beside a price is the number of pubs
 * with a checked price, never the number listed.
 */
export function getSuburbMetaText(
  suburb: Pick<SuburbInfo, 'name' | 'pubCount'>,
  story: Pick<SuburbStory, 'verifiedCount' | 'minPrice' | 'cheapestPub' | 'suburbAvgPrice'>,
): { title: string; description: string } {
  const { name, pubCount } = suburb
  const { verifiedCount, minPrice, cheapestPub, suburbAvgPrice } = story
  const listed = `${pubCount} ${pubCount === 1 ? 'pub' : 'pubs'}`

  if (minPrice === null || !cheapestPub || suburbAvgPrice === null) {
    return {
      title: `Pints in ${name}: ${pubCount} ${pubCount === 1 ? 'Pub' : 'Pubs'} Listed`,
      description: `${listed} listed in ${name}, Perth. No checked pint price there yet. See nearby suburbs or report a price.`,
    }
  }

  return {
    title: `Cheapest Pints in ${name}: ${verifiedCount} ${verifiedCount === 1 ? 'Pub' : 'Pubs'} from $${minPrice.toFixed(2)}`,
    description: [
      `Checked pint prices for ${verifiedCount} of ${listed} in ${name}, Perth.`,
      `Cheapest checked pint: $${minPrice.toFixed(2)} at ${cheapestPub.name}.`,
      `Checked average: $${suburbAvgPrice.toFixed(2)}.`,
      'Find the best deals near you.',
    ].join(' '),
  }
}

export function getSuburbStory(input: SuburbStoryInput): SuburbStory {
  const { suburb, pubs, nearbySuburbs, perthAvgPrice, suburbSlug } = input
  const verifiedPubs = pubs
    .filter(pub => pub.regularPrice !== null && pub.regularPrice > 0 && pub.priceVerified)
    .sort((a, b) => (a.regularPrice ?? Number.MAX_VALUE) - (b.regularPrice ?? Number.MAX_VALUE))
  const verifiedCount = verifiedPubs.length
  const missingCount = Math.max(pubs.length - verifiedCount, 0)
  const coveragePercent = pubs.length > 0 ? Math.round((verifiedCount / pubs.length) * 100) : 0
  const prices = verifiedPubs.map(pub => pub.regularPrice as number)
  const suburbAvgPrice = prices.length > 0
    ? prices.reduce((sum, price) => sum + price, 0) / prices.length
    : null
  const minPrice = prices.length > 0 ? prices[0] : null
  const maxPrice = prices.length > 0 ? prices[prices.length - 1] : null
  const cheapestPub = verifiedPubs[0] ?? null
  const happyHourPubs = pubs.filter(pub => pub.happyHour && pub.happyHour.trim() !== '')
  const activeHappyHourCount = pubs.filter(pub => pub.isHappyHourNow).length
  const happyHourCount = happyHourPubs.length
  const nearbyWithPrices = nearbySuburbs
    .map(ns => ({
      name: ns.name,
      slug: ns.slug,
      avgPrice: numericPrice(ns.avgPrice),
      cheapestPrice: numericPrice(ns.cheapestPrice),
      verifiedCount: ns.verifiedCount,
    }))
    .filter(ns => ns.verifiedCount > 0 && (ns.avgPrice !== null || ns.cheapestPrice !== null))
  const nearbyPriceSuburbs = nearbyWithPrices
    .sort((a, b) => (a.avgPrice ?? a.cheapestPrice ?? Number.MAX_VALUE) - (b.avgPrice ?? b.cheapestPrice ?? Number.MAX_VALUE))
    .slice(0, 2)

  const cards: SuburbStoryCard[] = []

  if (verifiedCount >= 2 && minPrice !== null && maxPrice !== null && suburbAvgPrice !== null) {
    const spread = maxPrice - minPrice
    cards.push({
      id: 'spread',
      label: 'Price spread',
      title: `${money(minPrice)} to ${money(maxPrice)}`,
      body: spread >= 2
        ? `The checked pints in ${suburb.name} span ${money(spread)}. Pick the pub, not just the suburb.`
        : `The checked pints in ${suburb.name} sit in a tight ${money(spread)} band, which is tidy work.`
      ,
      href: cheapestPub ? `/${suburbSlug}/${cheapestPub.slug}` : undefined,
      linkLabel: cheapestPub ? `${cheapestPub.name} is lowest` : undefined,
    })
  } else if (verifiedCount === 1 && cheapestPub && minPrice !== null) {
    cards.push({
      id: 'spread',
      label: 'Checked price',
      title: `One at ${money(minPrice)}`,
      body: `Only ${cheapestPub.name} has a verified pint price here so far. Useful as a starting point, not a suburb average.`,
      href: `/${suburbSlug}/${cheapestPub.slug}`,
      linkLabel: `See ${cheapestPub.name}`,
    })
  } else {
    cards.push({
      id: 'spread',
      label: 'Checked price',
      title: 'No verified pint yet',
      body: `${suburb.name} is on the map, but no pub here has a checked pint price yet. Better blank than made up.`,
    })
  }

  // (No 'average' card — the suburb average + Perth comparison is already shown
  // in the hero stat strip and the answer-first lead, so a card here just
  // duplicates it and pads the grid to an odd count.)

  if (happyHourCount > 0) {
    const activeLine = activeHappyHourCount > 0
      ? `${activeHappyHourCount} ${activeHappyHourCount === 1 ? 'is' : 'are'} running right now.`
      : 'None are live at this minute.'
    cards.push({
      id: 'happy-hour',
      label: 'Happy hours',
      title: `${happyHourCount} ${happyHourCount === 1 ? 'venue' : 'venues'}`,
      body: `${happyHourCount} ${happyHourCount === 1 ? 'pub lists' : 'pubs list'} a happy-hour window. ${activeLine}`,
    })
  } else {
    cards.push({
      id: 'happy-hour',
      label: 'Happy hours',
      title: 'None logged',
      body: `No ${suburb.name} happy-hour windows are in the database yet. That may mean quiet data, not quiet taps.`,
    })
  }

  if (missingCount > 0) {
    cards.push({
      id: 'coverage',
      label: 'Coverage',
      title: `${missingCount} still TBC`,
      body: `${verifiedCount} of ${pubs.length} ${pubs.length === 1 ? 'venue has' : 'venues have'} a verified pint price. The rest stay marked TBC until checked.`,
    })
  } else if (pubs.length > 0) {
    cards.push({
      id: 'coverage',
      label: 'Coverage',
      title: `${coveragePercent}% checked`,
      body: `Every tracked ${suburb.name} venue on this page has a checked pint price.`,
    })
  }

  if (nearbyPriceSuburbs.length > 0) {
    const names = joinNames(nearbyPriceSuburbs)
    const first = nearbyPriceSuburbs[0]
    cards.push({
      id: 'nearby',
      label: 'Nearby check',
      title: names,
      body: `${names} ${nearbyPriceSuburbs.length === 1 ? 'has' : 'have'} checked price data nearby. Compare the pub rows before you move suburbs.`,
      href: `/${first.slug}`,
      linkLabel: `See ${first.name}`,
    })
  }

  const faqs: SuburbStoryFaq[] = []

  if (cheapestPub && minPrice !== null) {
    faqs.push({
      question: question(suburb.slug, 'cheapest', suburb.name),
      answer: `${cheapestPub.name} is the cheapest verified pint we have in ${suburb.name} at ${money(minPrice)}.`,
    })
  } else {
    faqs.push({
      question: question(suburb.slug, 'missing', suburb.name),
      answer: `No ${suburb.name} pub has a verified pint price yet. Pubs stay TBC until a price is reported or checked.`,
    })
  }

  if (suburbAvgPrice !== null && verifiedCount >= 2 && perthAvgPrice > 0) {
    const delta = suburbAvgPrice - perthAvgPrice
    const relation = priceWord(delta)
    faqs.push({
      question: question(suburb.slug, 'average', suburb.name),
      answer: relation === 'about level with'
        ? `${suburb.name}'s checked average is ${money(suburbAvgPrice)}, about level with Perth's ${money(perthAvgPrice)} average.`
        : `${suburb.name}'s checked average is ${money(suburbAvgPrice)}, ${money(Math.abs(delta))} ${relation} Perth's ${money(perthAvgPrice)} average.`,
    })
  }

  faqs.push({
    question: question(suburb.slug, 'happyHour', suburb.name),
    answer: happyHourCount > 0
      ? `${happyHourCount} ${happyHourCount === 1 ? 'pub lists' : 'pubs list'} a happy-hour window in ${suburb.name}${activeHappyHourCount > 0 ? `, with ${activeHappyHourCount} live right now` : ''}.`
      : `No happy-hour windows are logged for ${suburb.name} yet.`,
  })

  if (nearbyPriceSuburbs.length > 0) {
    const names = joinNames(nearbyPriceSuburbs)
    faqs.push({
      question: question(suburb.slug, 'nearby', suburb.name),
      answer: `${names} ${nearbyPriceSuburbs.length === 1 ? 'has' : 'have'} checked pint data nearby, so compare the specific pub rows before you pick a suburb.`,
    })
  }

  return {
    verifiedPubs,
    verifiedCount,
    missingCount,
    coveragePercent,
    suburbAvgPrice,
    minPrice,
    maxPrice,
    cheapestPub,
    happyHourCount,
    activeHappyHourCount,
    cheaperNearbySuburbs: nearbyPriceSuburbs,
    cards,
    faqs,
  }
}
