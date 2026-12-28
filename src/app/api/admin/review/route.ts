import { NextRequest, NextResponse } from 'next/server'
import { revalidatePath, revalidateTag } from 'next/cache'
import type { SupabaseClient } from '@supabase/supabase-js'
import { reviewPriceReport } from './priceReportReview'
import { reviewPubSubmission } from './pubSubmissionReview'
import { PUBS_CACHE_TAG, VERIFIED_PRICE_PUBS_CACHE_TAG } from '@/lib/cachedPubs'
import { authenticateAdminRequest } from '@/lib/adminAuth'

export const dynamic = 'force-dynamic'

interface AdminReviewDeps {
  getServiceClient?: () => SupabaseClient
  revalidateTag?: (tag: string, profile: string) => void
  revalidatePath?: (path: string) => void
}

export async function handleAdminReview(request: NextRequest, deps: AdminReviewDeps = {}) {
  const auth = await authenticateAdminRequest(request, deps)
  if (!auth.authenticated) return auth.response
  const supabase = auth.supabase
  const expireTag = deps.revalidateTag ?? revalidateTag
  const expirePath = deps.revalidatePath ?? revalidatePath

  // A body that is not a JSON object has no type, id or action either.
  const body = await request.json().catch(() => null)
  const { type, id, action, target_slug, place_id, expected_identity, expected_before, expected_report, expected_values } = body ?? {}

  if (!type || !id || !action) {
    return NextResponse.json({ error: 'Missing type, id, or action' }, { status: 400 })
  }

  try {
    if (type === 'price_report') {
      const result = await reviewPriceReport(supabase, {
        id, action, target_slug, expected_identity, expected_before, expected_report, expected_values,
      })
      if ('suburbSlug' in result.body) {
        // Only an applied approval carries a suburb slug: the pubs table changed.
        // The list pages read the shared `pubs` cache; the pub detail page reads
        // its own `pub:<slug>` entry, and unpriced pages a third list. Expire all
        // three, or a page shows the old price for up to an hour after the others
        // have moved on.
        const { pubSlug, suburbSlug } = result.body
        const refreshes = [
          () => expireTag(PUBS_CACHE_TAG, 'max'),
          () => expireTag(`pub:${pubSlug}`, 'max'),
          () => expireTag(VERIFIED_PRICE_PUBS_CACHE_TAG, 'max'),
          ...(suburbSlug
            ? [() => expirePath(`/${suburbSlug}/${pubSlug}`), () => expirePath(`/${suburbSlug}`)]
            : []),
        ]
        // The price is committed by now. A refresh that fails must not read as a
        // failed save, or stop the others.
        let refreshFailed = false
        for (const refresh of refreshes) {
          try {
            refresh()
          } catch (error) {
            refreshFailed = true
            console.error('[admin review] cache refresh failed', error)
          }
        }
        if (refreshFailed) {
          return NextResponse.json({
            ...result.body,
            refreshFailed: true,
            warning: 'The price was saved, but refreshing the site failed. Public pages can show the old price for an hour or so. Do not approve it again.',
          })
        }
      }
      return NextResponse.json(result.body, { status: result.status })

    } else if (type === 'pub_submission') {
      const result = await reviewPubSubmission(supabase, { id, action, place_id })

      if (result.status === 200 && result.body.action === 'approved' && result.body.slug && result.body.suburbSlug) {
        expireTag(PUBS_CACHE_TAG, 'max')
        expireTag(`pub:${result.body.slug}`, 'max')
        expirePath(`/${result.body.suburbSlug}/${result.body.slug}`)
        expirePath(`/${result.body.suburbSlug}`)
        expirePath('/sitemap-pubs.xml')
        expirePath('/sitemap.xml')
      }

      return NextResponse.json(result.body, { status: result.status })
    }

    return NextResponse.json({ error: 'Invalid action' }, { status: 400 })
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Unknown error'
    return NextResponse.json({ error: message }, { status: 500 })
  }
}

export async function POST(request: NextRequest) {
  return handleAdminReview(request)
}
