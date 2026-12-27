# SEO Master Reference — Perth Pint Prices (perthpintprices.com)

Last updated: 2026-03-08 · Reconciled 2026-05-31

Historical SEO strategy, not current implementation guidance. Use `AGENTS.md`, `docs/seo/suburb-indexability-policy-2026-07-21.md`, the relevant dated policies under `docs/seo/`, and current code and configuration for live behaviour. This document's earlier best practices were sourced from Backlinko (backlinko.com) unless noted otherwise.

> **Note — 2026-05-31 reconciliation.** This March-2026 playbook has been corrected inline, but read these deltas first:
> - **Deleted features:** pub-golf, pint-crawl, leaderboard, and the weekly "Pint Report" page were removed (2026-05). Ignore any lingering reference to them.
> - **Route structure:** pub/suburb detail pages are now `/[suburb]/[pub]` and `/[suburb]`. The old `/pub/[slug]` and `/suburb/[slug]` are 301 redirect stubs; `/guides` and `/insights` now 301-redirect to `/discover` in `vercel.json`.
> - **Core Web Vitals:** FID was retired — the live metric is **INP < 200ms**.
> - **Google Business Profile:** deprioritised — a service-area aggregator can't rank in the local 3-pack (`seo-research-2026.md §1`).
> - **www → apex:** already redirects. The live response is a 308 from the Vercel domain setting, although `vercel.json` also declares a 301. Google treats both as permanent. It is not the "critical" win the older action plan implied.
> - April 2026 research (AEO/GEO, MenuItem schema, Information Gain): see **`seo-research-2026.md`**. `PROJECT-STATUS.md` is a historical log.

---

## 1. Implementation snapshot (2026-07-21)

### Sitemaps (`src/app/sitemap*.xml/route.ts`, `src/lib/sitemapData.ts`)

`/sitemap.xml` is an XML sitemap index with three observable feeds:

| Feed | 2026-07-21 inventory | Policy |
|------|-------------------|--------|
| `/sitemap-content.xml` | 32 | Canonical editorial, tool, article, transport-hub and happy-hour URLs, including `/suburbs` |
| `/sitemap-suburbs.xml` | 150 | A suburb is included when it has at least one legitimate venue |
| `/sitemap-pubs.xml` | 833 | Every legitimate pub, regardless of missing, stale or unverified price data |

Confirmed permanent closures, duplicates, invalid rows, redirects (including `/guides` and `/insights`), 404/410, admin, API and signal URLs are excluded. Price verification and freshness never affect pub membership.

`lastModified` is source-based: articles use their content record; editorial routes use explicit real-change dates; live-data routes use eligible pub data; pubs use the later of their own `last_verified` and `updated_at`, then `last_updated`; and suburbs use the latest eligible venue date. Missing/invalid pub dates use the documented fixed fallback, while a suburb without a valid venue date falls back to the latest eligible inventory date and then the same fixed fallback. Confirmed closures cannot advance freshness.

### Robots (`src/app/robots.ts`)

```
User-Agent: *
Allow: /
Disallow: /admin
Disallow: /api/
Disallow: /signal/
Sitemap: https://perthpintprices.com/sitemap.xml
```

The same allow/disallow set is emitted explicitly for GPTBot, PerplexityBot and Google-Extended. `/signal/*` pages also publish `noindex, nofollow`; privileged admin/API data remains protected by authentication, because robots directives are crawl guidance rather than access control.

### Global metadata (`src/app/layout.tsx`)

- **metadataBase**: `https://perthpintprices.com`
- **Title**: "Perth Pint Prices | Perth's pint prices, sorted."
- **Description**: Dynamic — pulls venue count, suburb count from database
- **Keywords**: Perth, pint prices, beer, pubs, happy hour, Western Australia, cheap drinks, Perth Pint Prices
- **OG image**: Static `/og-image.png` (1200x630) — shared across all pages
- **Twitter card**: `summary_large_image` on homepage, `summary` on detail pages
- **Locale**: `en_AU`
- **Theme color**: `#FDF8F0`
- **Analytics**: Google Analytics `G-1WN68Q85SY`

### Per-page metadata

Every page has: title, description, canonical URL, Open Graph tags. All set via Next.js `metadata` exports or `generateMetadata()` for dynamic pages.

### JSON-LD structured data

| Page | Schema types |
|------|-------------|
| Homepage | WebSite |
| Pub detail (`/[suburb]/[pub]`) | BreadcrumbList + BarOrPub (address, geo, priceRange) |
| Suburb detail (`/[suburb]`) | BreadcrumbList + ItemList (all pubs ranked by price) |
| All content pages | BreadcrumbList (via `BreadcrumbJsonLd` component) |

### ISR (Incremental Static Regeneration)

| Revalidation | Pages |
|-------------|-------|
| 300s (5 min) | Homepage, pub pages, suburb pages, suburbs list |

### Static pre-generation

- **Pub pages**: All slugs pre-built via `generateStaticParams()`
- **Suburb pages**: Top 15 suburbs pre-built (northbridge, fremantle, perth, subiaco, leederville, mount-lawley, victoria-park, scarborough, joondalup, mandurah, cottesloe, claremont, east-perth, south-perth, midland). Others generated on-demand via `dynamicParams: true`

### Canonical URLs

Set on every page via `alternates: { canonical: '...' }`. Format: `https://perthpintprices.com/[path]`

---

## 2. Historical audit findings (2026-03-08)

### High priority

| Issue | Impact | Fix |
|-------|--------|-----|
| No dynamic OG images | Social sharing shows generic image for every page. Kills click-through from Facebook, Reddit, Twitter | Build `opengraph-image.tsx` for `/pub/[slug]` and `/suburb/[slug]` showing pub name, price, suburb |
| No `next/image` usage (March 2026 finding; now used in source) | Images lacked framework optimisation at the time | Verify remaining images against current source before planning more migration |
| No content targeting informational keywords | We only rank for navigational queries. Missing all "cheapest pints perth", "perth happy hour" traffic | Create SEO landing pages (see keyword targets below) |
| FAQ section missing FAQPage schema (March 2026 finding; now present on homepage) | Homepage FAQ lacked schema at the time | Completed; see `src/app/page.tsx` |

### Medium priority

| Issue | Impact | Fix |
|-------|--------|-----|
| Some page titles >60 chars | Get truncated in Google search results | Trim titles: "Perth Suburb Pint Price Rankings: Cheapest Suburbs for Beer \| Perth Pint Prices" is 67 chars |
| No Google Business Profile | Missing from local search entirely | Deprioritised — a service-area aggregator can't rank in the local 3-pack (`seo-research-2026.md §1`) |
| /guides and /insights redirect to /discover | — | Done: both use 301 redirects in `vercel.json` |
| No internal search logging | Don't know what users search for on the site | Log filter/search queries to understand demand |

### Low priority

| Issue | Impact | Fix |
|-------|--------|-----|
| Uniform title pattern (X: Y \| Perth Pint Prices) | Every page uses identical structure — looks templated | Vary a few titles (drop subtitle on some, use dash instead of colon) |
| Single static OG image for all pages | Less impactful than dynamic images but worth noting | Addressed by dynamic OG images above |

---

## 3. Keyword targets

### Primary keywords (create or optimise pages for these)

| Keyword | Search intent | Suggested page | Priority | Status |
|---------|--------------|----------------|----------|--------|
| cheapest pints in perth | Transactional | Dedicated landing page or enhanced homepage | High | Not started |
| perth happy hour deals | Transactional | `/happy-hour` — needs more text content | High | Page exists, needs content |
| best pubs in northbridge | Local + informational | `/northbridge` — needs editorial content | High | Page exists, needs content |
| best pubs in fremantle | Local + informational | `/fremantle` — needs editorial content | High | Page exists, needs content |
| perth beer prices | Informational | `/insights/pint-index` — needs intro text | Medium | Page exists, needs content |
| cheap drinks perth | Transactional | Broader version of cheapest pints page | Medium | Not started |
| perth pub guide | Informational | `/discover` — needs intro paragraph | Medium | Page exists, needs content |
| best pubs in scarborough | Local | `/scarborough` — needs editorial | Medium | Page exists, needs content |
| best pubs in cottesloe | Local | `/cottesloe` — needs editorial | Medium | Page exists, needs content |
| best pubs in subiaco | Local | `/subiaco` — needs editorial | Medium | Page exists, needs content |
| best pubs in leederville | Local | `/leederville` — needs editorial | Medium | Page exists, needs content |
| perth beer garden | Informational | `/guides/beer-weather` or new page | Low | Partial |

### Keyword research process (Backlinko)

1. Start with seed keywords from your niche ("perth pints", "cheap beer perth")
2. Evaluate search intent by checking what currently ranks (are results lists? guides? tools?)
3. Pick keywords where your data gives you an unfair advantage (real-time prices beat static blog posts)
4. Target long-tail variations: "cheapest pint in northbridge right now" vs "cheap beer perth"
5. Match content format to intent: transactional = prices/CTAs, informational = depth/guides

Source: backlinko.com/keyword-research

---

## 4. Content strategy

### The Skyscraper Technique (Backlinko)

Our biggest advantage: **real-time, verified data**. Most competing content for "cheapest pints perth" is:
- Blog posts from 2023-2024 (stale)
- Timeout/Broadsheet listicles (5-10 pubs, no prices)
- Reddit threads (anecdotal, outdated)

**Our play:**
1. Google each target keyword
2. Analyse what currently ranks and who links to it
3. Create a better version using our live data (300+ venues, real prices, updated weekly)
4. Reach out to anyone linking to the inferior content

Source: backlinko.com/skyscraper-technique

### Content types to create

**Evergreen pages (update automatically from database):**
- "Cheapest pints in Perth" — ranked list, auto-updated from Supabase
- "Perth happy hour deals this week" — filtered view of happy hour data
- Suburb guides: "Best pubs in Northbridge" with prices, descriptions, map

**Editorial content (manual, periodic):**
- "Perth Pint Report" — weekly email/page with price movements
- "Beer price trends in Perth" — quarterly analysis of Pint Index data
- Suburb spotlights — deep dives on specific areas

### On-page content rules (Backlinko)

- Every data-heavy page needs at least 200-300 words of intro text for Google to understand context
- Target 1,500+ words on competitive keyword pages
- Use target keyword in: title tag, H1, first 100 words, URL slug
- Use related keywords naturally throughout (LSI keywords)
- Internal link to related pages using descriptive anchor text
- Break content with H2/H3 subheadings containing keyword variations
- Add alt text to all images with relevant keywords

Source: backlinko.com/on-page-seo

### Search intent matching (Backlinko)

| Intent type | What user wants | Our content format |
|-------------|----------------|-------------------|
| Transactional | Find a cheap pint NOW | Price tables, live data, "near me" filters, CTAs |
| Informational | Learn about Perth pub scene | Guides, suburb profiles, trend analysis |
| Local | Find pubs in a specific area | Suburb pages with maps, directions, prices |
| Navigational | Find Perth Pint Prices specifically | Homepage — already covered |

Always check what Google currently shows for your target keyword. If page-1 results are all lists, create a list. If they're guides, create a guide. Don't fight the intent.

Source: backlinko.com/hub/seo/search-intent

---

## 5. Link building playbook

### Tier 1: Local media (highest value, do first)

| Target | Angle | Contact method |
|--------|-------|---------------|
| Perth Now | "New site tracks every pint price in Perth — here's the data" | Newsroom email / journalist DM |
| WAtoday | Same angle, focus on price trends | Newsroom email |
| The West Australian | "The Perth Pint Index shows beer prices rose X% this year" | Newsroom email |
| 6PR / Nova93.7 | Radio segment: "Where to find Perth's cheapest pint" | Station email / social DM |

**Why this works:** Journalists love data stories. You have unique data nobody else has. A single Perth Now link is worth more than 50 directory listings.

### Tier 2: Community (free, builds audience)

| Target | Action |
|--------|--------|
| r/perth | Post: "I built a site that tracks every pint price in Perth. Here's the data." Don't be salesy. |
| r/australia | If r/perth does well, cross-post with Perth context |
| Perth Facebook groups | Share in "Perth Foodies", "What's on in Perth", "Perth Social" |
| Product Hunt | Launch as a product — "Perth Pint Prices: Perth's pint prices, sorted" |

### Tier 3: Local directories and citations (NAP consistency)

List Perth Pint Prices on these as a "service area business" with consistent name/URL:
- True Local
- Yelp AU
- Hotfrog
- Yellow Pages AU
- StartLocal
- Aussie Web

**NAP consistency** (Backlinko local SEO): Name, Address, Phone must be identical across every listing. For a web-only business, use consistent name + URL everywhere.

Source: backlinko.com/local-seo-guide

### Tier 4: Niche outreach

| Target | Angle |
|--------|-------|
| UWA Pelican / Curtin Crib | "Cheapest pints near campus — we have the data" |
| Perth food/drink bloggers | Personalised email showing data for their suburb |
| Hostel/backpacker sites | "Where to find cheap pints in Perth" — perfect for backpacker audience |
| Tourism WA resource pages | "Things to do in Perth" — suggest adding Perth Pint Prices as a resource |
| Event sites (Eventbrite, Meetup) | Sponsor or feature in pub crawl events |

### Tier 5: Resource page link building

1. Google: `"things to do in Perth" inurl:resources` or `"Perth links" inurl:links`
2. Find pages that list Perth resources, tools, or guides
3. Email the site owner: "Hey, I noticed your Perth resources page. We built perthpintprices.com — real-time pint prices across 300+ venues. Might be useful for your readers."

Source: backlinko.com/link-building

---

## 6. Technical SEO checklist

### Done

- [x] Dynamic XML sitemap with priority tiers
- [x] robots.txt (blocks /admin, /api/)
- [x] Canonical URLs on all pages
- [x] JSON-LD: WebSite, BarOrPub, ItemList, BreadcrumbList
- [x] Open Graph tags on all pages
- [x] Twitter Card tags
- [x] ISR with appropriate revalidation periods
- [x] Static pre-generation for pub and suburb pages
- [x] Clean URL structure (kebab-case, semantic)
- [x] Proper heading hierarchy (H1 → H2 → H3)
- [x] ARIA labels and sr-only text for accessibility
- [x] Google Analytics installed
- [x] PWA manifest configured
- [x] HTTPS enabled
- [x] Mobile-responsive design
- [x] Humanizer audit complete (AI text patterns removed from copy)

### Historical to-do list (verify against current source)

- [ ] **Dynamic OG images** for pub and suburb pages
- [ ] **next/image migration** for remaining images; `next/image` is already used in source
- [x] **FAQPage schema** on homepage FAQ section
- [ ] **Google Business Profile** setup
- [ ] **Google Search Console** — submit sitemap, monitor indexation
- [ ] **Core Web Vitals audit** — measure LCP, INP, CLS
- [x] **301 redirect verification** for /guides → /discover and /insights → /discover (`vercel.json`)
- [ ] **Title tag audit** — trim any over 60 characters
- [ ] **Internal search logging** — capture user filter/search queries
- [ ] **FAQ schema** on guide pages with Q&A content
- [ ] **LocalBusiness schema** — consider for featured/partner venues
- [ ] **Intro text** on data-heavy pages (Discover, Happy Hour, Suburbs list)

### Technical SEO principles (Backlinko)

- **Crawlability**: Make sure Google can find and crawl all important pages. Sitemap + internal links are your two tools. Block what shouldn't be indexed (admin, API).
- **Indexation**: Monitor Search Console for "Excluded" pages. Fix "Discovered — currently not indexed" issues by adding internal links and content.
- **Site speed**: Core Web Vitals matter. LCP < 2.5s, INP < 200ms, CLS < 0.1. Use next/image, compress assets, minimise third-party scripts.
- **Mobile-first**: Google indexes mobile version first. Test all pages on mobile. Touch targets > 48px.
- **Structured data**: Use schema.org markup for rich snippets. Test with Google Rich Results Test.
- **Canonical tags**: One canonical per page. Prevents duplicate content issues.
- **Internal linking**: Every important page should be reachable in 3 clicks from homepage. Use descriptive anchor text.

Source: backlinko.com/technical-seo-guide

---

## 7. Ongoing maintenance

### Weekly

- [ ] Check Google Search Console for crawl errors and indexation issues
- [ ] Review "Performance" report for keyword impressions and clicks
- [ ] Check for any new "Page experience" warnings
- [ ] Verify sitemap is being crawled (check "Sitemaps" report)

### Monthly

- [ ] Review keyword rankings for target keywords
- [ ] Check backlink profile (new links, lost links)
- [ ] Update any stale content or outdated prices
- [ ] Review Core Web Vitals scores
- [ ] Check competitor content for target keywords — have they published anything new?

### Quarterly

- [ ] Full technical SEO audit (crawl errors, broken links, redirect chains)
- [ ] Update structured data if schema.org specs change
- [ ] Review and update keyword targets based on Search Console data
- [ ] Audit page titles and descriptions for click-through rate
- [ ] Review internal linking structure

---

## 8. Backlinko reference summary

### On-page SEO (backlinko.com/on-page-seo)

- Title tags: under 60 chars, include primary keyword, front-load important words
- Meta descriptions: under 160 chars, include keyword, write for click-through
- H1: one per page, include target keyword naturally
- Content: comprehensive, addresses search intent fully, 1,500+ words for competitive topics
- Internal links: descriptive anchor text, link related content, build topical clusters
- URLs: clean, keyword-containing, hyphen-separated
- Images: descriptive alt text, compressed, relevant filenames

### Local SEO (backlinko.com/local-seo-guide)

- Google Business Profile is #1 factor for local visibility
- NAP consistency across all citations (Name, Address, Phone/URL)
- Location-specific keywords in titles and headers
- Local schema markup (LocalBusiness, BarOrPub)
- Encourage and respond to reviews
- Create location-specific landing pages
- Build local backlinks from community organisations and news

### Technical SEO (backlinko.com/technical-seo-guide)

- Site speed: optimise images, minimise JS, use caching
- Mobile-first: responsive design, touch-friendly, fast mobile load
- Crawlability: XML sitemap, clean robots.txt, internal linking
- Structured data: schema.org markup for rich results
- HTTPS: security signal, required for modern SEO
- Core Web Vitals: LCP, INP, CLS — measure and optimise

### Content marketing (backlinko.com/content-marketing-strategy)

- Create content worth linking to (data, original research, comprehensive guides)
- Linkable assets: statistics, frameworks, tools, calculators
- Promote content through targeted outreach
- Build topical authority through consistent coverage
- Demonstrate expertise with detailed, actionable information

### Link building (backlinko.com/link-building, backlinko.com/skyscraper-technique)

- Skyscraper Technique: find linked content, make better version, outreach
- Build relationships before asking for links
- Focus on relevance over volume
- Local links (news, community, directories) are most valuable for local sites
- Resource page outreach: find "resources" or "links" pages in your niche
- Create data-driven content that earns natural links

### Search intent (backlinko.com/hub/seo/search-intent)

- Match content format to what Google already shows for that keyword
- Transactional intent: prices, comparisons, CTAs
- Informational intent: guides, explanations, depth
- Navigational intent: brand pages
- Study top-ranking pages to understand what Google thinks users want

---

## Key files

| File | Purpose |
|------|---------|
| `src/app/sitemap*.xml/route.ts`, `src/lib/sitemapData.ts`, `src/lib/sitemapXml.ts` | Segmented XML sitemap index, inventories, freshness and serialization |
| `src/app/robots.ts` | Robots.txt configuration |
| `src/app/layout.tsx` | Global metadata, OG image, analytics |
| `src/app/page.tsx` | Homepage metadata + WebSite JSON-LD |
| `src/app/[suburb]/[pub]/page.tsx` | Pub detail metadata + BarOrPub JSON-LD |
| `src/app/[suburb]/page.tsx` | Suburb metadata + ItemList JSON-LD |
| `src/app/pub/[slug]/route.ts`, `src/app/suburb/[slug]/route.ts` | Legacy 301 redirect stubs |
| `src/components/BreadcrumbJsonLd.tsx` | Reusable breadcrumb schema component |
| `src/components/FAQ.tsx` | Homepage FAQ (needs FAQPage schema) |
| `public/og-image.png` | Static OG image (1200x630) |
| `public/manifest.json` | PWA manifest |
| `docs/SEO-MASTER.md` | This file |
