import type { Metadata } from 'next'
import BreadcrumbJsonLd from '@/components/BreadcrumbJsonLd'
import { buildArticleJsonLd } from '@/lib/articleJsonLd'
import { formatAudPrice, getLatestPriceCheck, getPintPriceStats } from '@/lib/pintPriceStats'
import { getPricedSuburbCount, getSuburbExtremes } from '@/lib/suburbStats'
import { getAllPubLastModifiedPairs } from '@/lib/supabase'
import { getCachedPubs } from '@/lib/cachedPubs'
import { pubUrl } from '@/lib/urls'
import PintIndexPage from './PintIndexPage'
import Link from 'next/link'

const canonical = 'https://perthpintprices.com/insights/pint-index'
const description = "The median pint in Perth, tracked across the pubs we cover and updated as prices come in — the spread by suburb, the quarter's moves, and who's still under $10."
const fallbackModified = '2026-05-31T00:00:00.000Z'

export const revalidate = 3600

export const metadata: Metadata = {
  title: 'Perth Pint Index™: Live Beer Price Tracker',
  description,
  alternates: { canonical },
  openGraph: {
    title: 'Perth Pint Index™: Live Beer Price Tracker | Perth Pint Prices',
    description: "Track Perth's average pint price over time across the venues we cover.",
    url: canonical,
    type: 'website',
    siteName: 'Perth Pint Prices',
    locale: 'en_AU',
    images: [{ url: 'https://perthpintprices.com/og-image.png', width: 1200, height: 630, alt: 'Perth Pint Index - Live Beer Price Tracker' }],
  },
  twitter: { card: 'summary_large_image' },
}

function latestModifiedDate(values: Array<{ lastModified: string | null }>): string {
  return values
    .map(value => {
      if (!value.lastModified) return null
      const date = new Date(value.lastModified)
      return Number.isNaN(date.getTime()) ? null : date.toISOString()
    })
    .filter((value): value is string => Boolean(value))
    .sort()
    .at(-1) || fallbackModified
}

export default async function Page() {
  const [pubDates, pubs] = await Promise.all([
    getAllPubLastModifiedPairs(),
    getCachedPubs(),
  ])
  const latestPubModified = latestModifiedDate(pubDates)
  const stats = getPintPriceStats(pubs)
  const { cheapest: cheapestSuburb, priciest: priciestSuburb } = getSuburbExtremes(pubs, 2)
  const distribution: Record<string, number> = {}
  for (const verifiedPub of stats.verifiedPubs) {
    const floor = Math.floor(verifiedPub.regularPrice as number)
    const bucket = `$${floor}-${floor + 1}`
    distribution[bucket] = (distribution[bucket] || 0) + 1
  }
  const live = {
    avgPrice: stats.averagePrice ?? 0,
    medianPrice: stats.medianPrice ?? 0,
    verifiedCount: stats.verifiedCount,
    pricedSuburbCount: getPricedSuburbCount(pubs),
    cheapestSuburb: cheapestSuburb?.suburb ?? '',
    cheapestSuburbAvg: cheapestSuburb?.avgPrice ?? 0,
    priciestSuburb: priciestSuburb?.suburb ?? '',
    priciestSuburbAvg: priciestSuburb?.avgPrice ?? 0,
    distribution,
  }
  const articleJsonLd = buildArticleJsonLd({
    url: canonical,
    headline: 'Perth Pint Index: Live Beer Price Tracker',
    description,
    // The page is built from venue rows, so any row change can modify it (the sitemap uses the same date).
    // "Reviewed" says prices were checked, so it follows the newest price check instead.
    dateModified: latestPubModified,
    lastReviewed: getLatestPriceCheck(pubs),
  })

  return (
    <>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(articleJsonLd).replace(/</g, '\\u003c') }}
      />
      <BreadcrumbJsonLd items={[
        { name: 'Home', url: 'https://perthpintprices.com' },
        { name: 'Discover', url: 'https://perthpintprices.com/discover' },
        { name: 'Perth Pint Index™', url: canonical },
      ]} />
      <div className="sr-only" aria-hidden="true">
        <h1>Perth Pint Index - Live Beer Price Tracker</h1>
        <p>The median pint in Perth, tracked across every pub we cover and updated as prices come in. The Index shows the spread by suburb, which way prices moved this quarter, and the pubs still holding under $10.</p>
        <Link href="/">Home</Link>
        <Link href="/discover">Discover</Link>
        <Link href="/happy-hour">Happy Hours</Link>
      </div>
      <PintIndexPage live={live} stats={{
        averagePrice: formatAudPrice(stats.averagePrice),
        medianPrice: formatAudPrice(stats.medianPrice),
        verifiedCount: stats.verifiedCount,
        trackedCount: stats.trackedCount,
        suburbCount: stats.suburbCount,
        underTenCount: stats.underTenCount,
        cheapestName: stats.cheapestPub?.name ?? null,
        cheapestSuburb: stats.cheapestPub?.suburb ?? null,
        cheapestPrice: formatAudPrice(stats.cheapestPub?.regularPrice),
        cheapestUrl: stats.cheapestPub ? pubUrl(stats.cheapestPub) : null,
      }} />
    </>
  )
}
