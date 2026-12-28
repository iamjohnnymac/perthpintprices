'use client'

import { useState, useEffect, useCallback, useRef } from 'react'
import {
  DollarSign, Bell, ChartColumn, Activity, FileText, Heart,
  Beer, Sunset, Users, Trophy, MapPin, TriangleAlert, Shield,
  Clock, RefreshCw, LogOut, Check, X, ChevronDown, ChevronUp,
  Eye, EyeOff, LoaderCircle, Store, AudioWaveform, Search, ExternalLink
} from 'lucide-react'
import AndrewTestCall from './AndrewTestCall'
import ApprovalPreview from './ApprovalPreview'

import type { GooglePlaceMatch } from '@/lib/googlePlaces'
import { reportSubmissionSourceLabel } from '@/lib/priceProvenance'
import type { LoadedPriceReport, PriceReportKind, PriceReportValues, PubState } from '@/lib/priceReportApproval'

/* ================================================================
   TYPES
   ================================================================ */

interface DashboardData {
  overview: {
    totalPubs: number
    pricedPubs: number
    unpricedPubs: number
    suburbs: number
    avgPrice: number
    minPrice: number
    maxPrice: number
    vibeTagged: number
  }
  features: {
    happyHour: number
    cozyPubs: number
    sunsetSpots: number
    dadBars: number
    tabVenues: number
  }
  pushSubscriptions: { total: number; active: number }
  priceReports: {
    total: number
    pending: number
    recent: Array<{
      id: string
      pubSlug: string
      reportedPrice: number | null
      beerType: string
      reporter: string
      reportType: string
      submissionSource: string | null
      sourceUrl: string | null
      evidenceText: string | null
      observedAt: string | null
      status: string
      createdAt: string
      kind: PriceReportKind
      values: PriceReportValues | null
      loaded: LoadedPriceReport
    }>
  }
  pubSubmissions: {
    total: number
    pending: number
    recent: Array<{
      id: number
      pubName: string
      suburb: string
      address: string
      price: number | null
      beerType: string | null
      submitterEmail: string | null
      status: string
      createdAt: string
    }>
  }
  snapshot: any
  priceHistory: {
    totalChanges: number
    recent: Array<{
      pubSlug: string
      pubName: string
      price: number
      happyHourPrice: number | null
      changeType: string
      source: string | null
      changedAt: string
    }>
  }
  recentlyUpdated: Array<{
    name: string
    suburb: string
    price: number
    lastUpdated: string
  }>
  agentActivity: Array<{
    action: string
    category: string
    details: any
    status: string
    createdAt: string
  }>
  unpricedPubs: Array<{ name: string; suburb: string }>
  pubsList: PubState[]
  generatedAt: string
}

/* ================================================================
   HELPERS
   ================================================================ */

function timeAgo(date: string): string {
  const seconds = Math.floor((Date.now() - new Date(date).getTime()) / 1000)
  if (seconds < 60) return `${seconds}s ago`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}m ago`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h ago`
  const days = Math.floor(hours / 24)
  return `${days}d ago`
}

function sourceLabel(url: string): string {
  try {
    const parsed = new URL(url)
    return parsed.hostname.replace(/^www\./, '')
  } catch {
    return 'Source'
  }
}

/* ================================================================
   SMALL COMPONENTS
   ================================================================ */

function StatCard({ label, value, sub, icon: Icon }: {
  label: string; value: string | number; sub?: string; icon?: React.ElementType
}) {
  return (
    <div className="bg-white border-3 border-ink rounded-card p-4 shadow-hard-sm">
      <div className="flex items-center gap-2 mb-1">
        {Icon && <Icon size={14} className="text-gray-mid" />}
        <p className="font-mono text-[0.6rem] font-bold uppercase tracking-[0.08em] text-gray-mid">{label}</p>
      </div>
      <p className="font-mono text-2xl font-extrabold text-ink">{value}</p>
      {sub && <p className="font-mono text-[0.65rem] text-gray-mid mt-1">{sub}</p>}
    </div>
  )
}

function StatusBadge({ status }: { status: string }) {
  const styles: Record<string, string> = {
    pending: 'bg-amber-pale text-ink border-amber',
    verified: 'bg-green-pale text-green border-green',
    approved: 'bg-green-pale text-green border-green',
    rejected: 'bg-red-pale text-red border-red',
    success: 'bg-green-pale text-green border-green',
    error: 'bg-red-pale text-red border-red',
    warning: 'bg-amber-pale text-ink border-amber',
  }
  return (
    <span className={`inline-flex items-center gap-1 px-2 py-0.5 border-2 rounded-pill font-mono text-[0.6rem] font-bold uppercase tracking-[0.05em] ${styles[status] || 'bg-gray-light text-gray-mid border-gray'}`}>
      {status}
    </span>
  )
}

function CategoryIcon({ category }: { category: string }) {
  const icons: Record<string, React.ElementType> = {
    scraper: RefreshCw,
    deployment: ChartColumn,
    'price-update': DollarSign,
    security: Shield,
    notification: Bell,
    submission: FileText,
  }
  const Icon = icons[category] || Activity
  return <Icon size={14} className="text-gray-mid" />
}

function SectionTitle({ children }: { children: React.ReactNode }) {
  return (
    <h3 className="font-mono text-[0.7rem] font-bold uppercase tracking-[0.08em] text-ink mb-3">{children}</h3>
  )
}

/* ================================================================
   LOGIN SCREEN
   ================================================================ */

function LoginScreen({ onLogin }: { onLogin: (pw: string, remember: boolean) => void }) {
  const [password, setPassword] = useState('')
  const [remember, setRemember] = useState(false)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const [showPassword, setShowPassword] = useState(false)

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setLoading(true)
    setError('')
    try {
      const res = await fetch('/api/admin/stats', {
        headers: { Authorization: `Bearer ${password}` },
      })
      if (res.ok) {
        onLogin(password, remember)
      } else if (res.status === 429) {
        setError('Too many attempts. Try again later.')
      } else {
        setError('Wrong password')
      }
    } catch {
      setError('Connection error')
    }
    setLoading(false)
  }

  return (
    <div className="min-h-screen bg-[#FDF8F0] flex items-center justify-center px-6">
      <div className="w-full max-w-sm">
        <div className="text-center mb-8">
          <div className="inline-flex items-center gap-2 mb-2">
            <div className="w-9 h-9 bg-amber border-3 border-ink rounded-md flex items-center justify-center shadow-[2px_2px_0_#171717]">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none"><path d="M12 2v20M2 12h20M4.93 4.93l14.14 14.14M19.07 4.93L4.93 19.07" stroke="white" strokeWidth="2.5" strokeLinecap="round"/></svg>
            </div>
            <span className="font-mono text-[1.15rem] sm:text-[1.25rem] font-extrabold text-ink tracking-[-0.04em] leading-none">Perth Pint Prices</span>
          </div>
          <p className="font-mono text-[0.7rem] font-bold uppercase tracking-[0.1em] text-gray-mid">Admin Dashboard</p>
        </div>

        <form onSubmit={handleSubmit} className="bg-white border-3 border-ink rounded-card p-6 shadow-hard-sm space-y-4">
          <div>
            <label className="block font-mono text-[0.65rem] font-bold uppercase tracking-[0.08em] text-ink mb-2">Password</label>
            <div className="relative">
              <input
                type={showPassword ? 'text' : 'password'}
                name="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="w-full px-4 py-3 bg-off-white border-3 border-ink rounded-card font-mono text-sm text-ink focus:outline-none focus:border-amber pr-10"
                placeholder="Enter admin password"
                autoComplete="current-password"
                autoFocus
              />
              <button
                type="button"
                onClick={() => setShowPassword(!showPassword)}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-mid hover:text-ink transition-colors"
              >
                {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
              </button>
            </div>
          </div>

          <label className="flex items-start gap-3 cursor-pointer">
            <input
              type="checkbox"
              checked={remember}
              onChange={(e) => setRemember(e.target.checked)}
              className="mt-0.5 h-4 w-4 shrink-0 accent-amber"
            />
            <span>
              <span className="block font-mono text-[0.7rem] font-bold text-ink">Remember me on this device</span>
              <span className="block mt-0.5 font-mono text-[0.6rem] text-gray-mid">Only use this on your own device.</span>
            </span>
          </label>

          {error && (
            <div className="flex items-center gap-2 text-red font-mono text-[0.7rem] font-bold bg-red-pale border-2 border-red rounded-card px-3 py-2">
              <TriangleAlert size={14} />
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={loading || !password}
            className="w-full py-3 bg-amber text-white font-mono text-[0.75rem] font-bold uppercase tracking-[0.05em] border-3 border-ink rounded-card shadow-hard-sm hover:translate-x-[1.5px] hover:translate-y-[1.5px] hover:shadow-hard-hover disabled:opacity-50 disabled:cursor-not-allowed transition-all"
          >
            {loading ? <LoaderCircle size={16} className="animate-spin mx-auto" /> : 'Sign In'}
          </button>
        </form>
      </div>
    </div>
  )
}

/* ================================================================
   TABS
   ================================================================ */

type TabId = 'overview' | 'activity' | 'reports' | 'andrew' | 'health'

const TABS: { id: TabId; label: string; icon: React.ElementType }[] = [
  { id: 'overview', label: 'Overview', icon: ChartColumn },
  { id: 'activity', label: 'Activity', icon: Activity },
  { id: 'reports', label: 'Reports', icon: FileText },
  { id: 'andrew', label: 'Andrew', icon: AudioWaveform },
  { id: 'health', label: 'Health', icon: Heart },
]

/* ================================================================
   TAB: OVERVIEW
   ================================================================ */

function OverviewTab({ data }: { data: DashboardData }) {
  return (
    <div className="space-y-8">
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <StatCard label="Total Venues" value={data.overview.totalPubs} icon={Store} />
        <StatCard label="Priced" value={data.overview.pricedPubs} sub={`${data.overview.unpricedPubs} TBC`} icon={DollarSign} />
        <StatCard label="Suburbs" value={data.overview.suburbs} icon={MapPin} />
        <StatCard label="Avg Price" value={`$${data.overview.avgPrice.toFixed(2)}`} sub={`$${data.overview.minPrice} – $${data.overview.maxPrice}`} icon={Beer} />
      </div>

      <div>
        <SectionTitle>Feature Coverage</SectionTitle>
        <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
          <StatCard label="Happy Hour" value={data.features.happyHour} icon={Clock} />
          <StatCard label="Cozy Pubs" value={data.features.cozyPubs} icon={Heart} />
          <StatCard label="Sunset Spots" value={data.features.sunsetSpots} icon={Sunset} />
          <StatCard label="Dad Bars" value={data.features.dadBars} icon={Users} />
          <StatCard label="TAB Venues" value={data.features.tabVenues} icon={Trophy} />
        </div>
      </div>

      <div>
        <SectionTitle>Recently Updated</SectionTitle>
        <div className="bg-white border-3 border-ink rounded-card shadow-hard-sm overflow-hidden">
          {data.recentlyUpdated.map((pub, i) => (
            <div key={i} className={`flex items-center justify-between px-4 py-3 ${i > 0 ? 'border-t-2 border-ink/10' : ''}`}>
              <div>
                <p className="font-mono text-[0.8rem] font-bold text-ink">{pub.name}</p>
                <p className="font-mono text-[0.65rem] text-gray-mid">{pub.suburb}</p>
              </div>
              <div className="text-right">
                <p className="font-mono text-[0.85rem] font-extrabold text-ink tabular-nums">{pub.price ? `$${Number(pub.price).toFixed(2)}` : 'TBC'}</p>
                <p className="font-mono text-[0.6rem] text-gray-mid">{timeAgo(pub.lastUpdated)}</p>
              </div>
            </div>
          ))}
        </div>
      </div>

      <div>
        <SectionTitle>Price Change History</SectionTitle>
        <div className="bg-white border-3 border-ink rounded-card shadow-hard-sm overflow-hidden">
          {data.priceHistory.recent.length === 0 ? (
            <p className="font-mono text-[0.75rem] text-gray-mid px-4 py-6 text-center">No price changes recorded yet</p>
          ) : (
            data.priceHistory.recent.map((h, i) => (
              <div key={i} className={`flex items-center justify-between px-4 py-3 ${i > 0 ? 'border-t-2 border-ink/10' : ''}`}>
                <div>
                  <p className="font-mono text-[0.8rem] font-bold text-ink">{h.pubName}</p>
                  <p className="font-mono text-[0.65rem] text-gray-mid">{h.source || h.changeType}</p>
                </div>
                <div className="text-right">
                  <p className="font-mono text-[0.85rem] font-extrabold text-ink tabular-nums">${Number(h.price).toFixed(2)}</p>
                  <p className="font-mono text-[0.6rem] text-gray-mid">{timeAgo(h.changedAt)}</p>
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  )
}

/* ================================================================
   TAB: ACTIVITY
   ================================================================ */

function ActivityTab({ data }: { data: DashboardData }) {
  return (
    <div className="space-y-3">
      <SectionTitle>Agent Activity Log</SectionTitle>
      <div className="bg-white border-3 border-ink rounded-card shadow-hard-sm overflow-hidden">
        {data.agentActivity.length === 0 ? (
          <p className="font-mono text-[0.75rem] text-gray-mid px-4 py-6 text-center">No activity recorded</p>
        ) : (
          data.agentActivity.map((a, i) => (
            <div key={i} className={`flex items-start gap-3 px-4 py-3 ${i > 0 ? 'border-t-2 border-ink/10' : ''}`}>
              <div className="mt-0.5">
                <CategoryIcon category={a.category} />
              </div>
              <div className="flex-1 min-w-0">
                <p className="font-mono text-[0.75rem] font-medium text-ink">{a.action}</p>
                <div className="flex items-center gap-2 mt-1.5">
                  <StatusBadge status={a.status} />
                  <span className="font-mono text-[0.6rem] text-gray-mid">{timeAgo(a.createdAt)}</span>
                </div>
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  )
}

/* ================================================================
   TAB: REPORTS (with approve/reject)
   ================================================================ */

function PlaceMatchPicker({
  pubName,
  suburb,
  password,
  selected,
  onSelect,
}: {
  pubName: string
  suburb: string
  password: string
  selected: GooglePlaceMatch | null
  onSelect: (place: GooglePlaceMatch | null) => void
}) {
  const [query, setQuery] = useState(`${pubName} ${suburb} WA`)
  const [results, setResults] = useState<GooglePlaceMatch[]>([])
  const [searching, setSearching] = useState(false)
  const [searchError, setSearchError] = useState<string | null>(null)
  const [hasSearched, setHasSearched] = useState(false)

  const searchPlaces = async () => {
    const trimmedQuery = query.trim()
    if (trimmedQuery.length < 3) return

    setSearching(true)
    setSearchError(null)
    setHasSearched(true)

    try {
      const response = await fetch(`/api/admin/places?q=${encodeURIComponent(trimmedQuery)}`, {
        headers: { Authorization: `Bearer ${password}` },
      })
      const result = await response.json()

      if (!response.ok) {
        setResults([])
        setSearchError(result.error || 'Google Places search failed.')
      } else {
        setResults(result.places || [])
      }
    } catch {
      setResults([])
      setSearchError('Could not reach Google Places.')
    } finally {
      setSearching(false)
    }
  }

  if (selected) {
    return (
      <div className="mt-3 bg-green-pale border-2 border-green rounded-card p-3">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="font-mono text-[0.58rem] font-bold uppercase tracking-[0.08em] text-green">Official listing selected</p>
            <p className="font-mono text-[0.75rem] font-bold text-ink mt-1">{selected.name}</p>
            <p className="font-mono text-[0.6rem] text-gray-mid mt-1">{selected.address}</p>
          </div>
          <button
            type="button"
            onClick={() => onSelect(null)}
            className="shrink-0 font-mono text-[0.58rem] font-bold text-gray-mid hover:text-ink transition-colors"
          >
            Change
          </button>
        </div>
      </div>
    )
  }

  return (
    <div className="mt-3 bg-off-white border-2 border-ink/20 rounded-card p-3">
      <p className="font-mono text-[0.58rem] font-bold uppercase tracking-[0.08em] text-ink">Official Google listing</p>
      <form
        className="flex flex-col sm:flex-row gap-2 mt-2"
        onSubmit={(event) => {
          event.preventDefault()
          searchPlaces()
        }}
      >
        <input
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Pub name and suburb"
          className="min-w-0 flex-1 bg-white border-2 border-ink rounded-card px-3 py-2 font-mono text-[0.7rem] text-ink placeholder:text-gray-mid focus:outline-none focus:border-amber"
        />
        <button
          type="submit"
          disabled={searching || query.trim().length < 3}
          className="inline-flex items-center justify-center gap-1.5 bg-ink text-white border-3 border-ink rounded-pill shadow-hard-sm px-4 py-2 font-mono text-[0.62rem] font-bold uppercase tracking-[0.05em] hover:bg-amber disabled:opacity-50 transition-colors"
        >
          {searching ? <LoaderCircle size={12} className="animate-spin" /> : <Search size={12} />}
          Find pub
        </button>
      </form>

      {searchError && <p className="font-mono text-[0.6rem] text-red mt-2">{searchError}</p>}
      {!searching && hasSearched && !searchError && results.length === 0 && (
        <p className="font-mono text-[0.6rem] text-gray-mid mt-2">No matching Google listings found.</p>
      )}

      {results.length > 0 && (
        <div className="space-y-2 mt-3">
          {results.map((place) => (
            <div key={place.placeId} className="bg-white border-2 border-ink rounded-card p-3">
              <div className="flex flex-col sm:flex-row sm:items-center gap-3">
                <div className="min-w-0 flex-1">
                  <p className="font-mono text-[0.72rem] font-bold text-ink">{place.name}</p>
                  <p className="font-mono text-[0.58rem] text-gray-mid mt-1">{place.address}</p>
                  {place.businessStatus && (
                    <p className="font-mono text-[0.52rem] font-bold uppercase tracking-[0.05em] text-green mt-1.5">
                      {place.businessStatus.replace(/_/g, ' ')}
                    </p>
                  )}
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  {place.googleMapsUri && (
                    <a
                      href={place.googleMapsUri}
                      target="_blank"
                      rel="noreferrer"
                      aria-label={`Open ${place.name} in Google Maps`}
                      className="inline-flex items-center justify-center size-9 border-2 border-ink rounded-pill text-ink hover:bg-amber-pale transition-colors"
                    >
                      <ExternalLink size={13} />
                    </a>
                  )}
                  <button
                    type="button"
                    onClick={() => onSelect(place)}
                    className="inline-flex items-center justify-center gap-1.5 bg-amber text-white border-3 border-ink rounded-pill shadow-hard-sm px-4 py-2 font-mono text-[0.6rem] font-bold uppercase tracking-[0.05em] hover:translate-x-[1px] hover:translate-y-[1px] hover:shadow-hard-hover transition-all"
                  >
                    <Check size={12} /> Select
                  </button>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

interface DecisionState {
  /** The decision being made, from the click until the refresh after it has ended. */
  actionLoading: string | null
  setActionLoading: (key: string | null) => void
  /** How the last decision went. */
  actionMessage: { text: string; isError: boolean } | null
  setActionMessage: (message: DecisionState['actionMessage']) => void
  /** A decision was answered and the list has not been fetched again since. */
  listIsStale: boolean
}

function ReportsTab({ data, password, decision, onRefresh }: {
  data: DashboardData
  password: string
  decision: DecisionState
  onRefresh: () => Promise<void>
}) {
  const { actionLoading, setActionLoading, actionMessage, setActionMessage, listIsStale } = decision
  const [showUnpriced, setShowUnpriced] = useState(false)
  const [pubOverrides, setPubOverrides] = useState<Record<string, string>>({})
  const [pubSearches, setPubSearches] = useState<Record<string, string>>({})
  const [selectedPlaces, setSelectedPlaces] = useState<Record<string, GooglePlaceMatch>>({})

  const busy = actionLoading !== null || listIsStale

  const pubsList = data.pubsList || []
  const pubsBySlug = new Map(pubsList.map(p => [p.identity.slug, p]))

  const handleReview = async (
    type: 'price_report' | 'pub_submission',
    id: string | number,
    action: 'approve' | 'reject',
    target?: PubState,
    report?: { loaded: LoadedPriceReport; values: PriceReportValues | null },
  ) => {
    const key = `${type}-${id}-${action}`
    setActionLoading(key)
    setActionMessage(null)
    try {
      const payload: Record<string, unknown> = { type, id, action }
      if (type === 'price_report' && action === 'approve' && target) {
        payload.target_slug = target.identity.slug
        // The pub exactly as this page shows it. The server refuses the approval
        // if any of it has changed.
        payload.expected_identity = target.identity
        payload.expected_before = target.fields
      }
      if (type === 'price_report' && action === 'approve') {
        // The report exactly as this page loaded it, and what the page said
        // approving would write, for the same reason.
        payload.expected_report = report?.loaded
        payload.expected_values = report?.values
      }
      if (type === 'pub_submission' && action === 'approve' && selectedPlaces[String(id)]) {
        payload.place_id = selectedPlaces[String(id)].placeId
      }
      const res = await fetch('/api/admin/review', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${password}`,
        },
        body: JSON.stringify(payload),
      })
      const result = await res.json()
      if (!res.ok) {
        setActionMessage({ text: result.error || 'Action failed', isError: true })
      } else if (result.warning) {
        setActionMessage({ text: result.warning, isError: false })
      } else if (result.action === 'already_approved') {
        setActionMessage({ text: 'That report was already approved. Nothing changed.', isError: false })
      }
    } catch {
      setActionMessage({ text: 'No answer from the server. Check the status below before trying again.', isError: true })
    }
    // Also after a failure: someone else may have handled the report, or the pub
    // may have changed. If this fails too, the list stays stale and the buttons
    // stay disabled until a refresh succeeds.
    await onRefresh()
    setActionLoading(null)
  }

  return (
    <div className="space-y-8">
      {listIsStale && actionLoading === null && (
        <div role="alert" className="flex items-center gap-2 font-mono text-[0.7rem] font-bold border-2 rounded-card px-3 py-2 text-red bg-red-pale border-red">
          <TriangleAlert size={14} className="shrink-0" />
          The list could not be refreshed, so it may not show your last decision. Reload before deciding anything else.
        </div>
      )}
      {actionMessage && (
        <div role="alert" className={`flex items-center gap-2 font-mono text-[0.7rem] font-bold border-2 rounded-card px-3 py-2 ${actionMessage.isError ? 'text-red bg-red-pale border-red' : 'text-ink bg-amber-pale border-amber'}`}>
          <TriangleAlert size={14} className="shrink-0" />
          {actionMessage.text}
          <button onClick={() => setActionMessage(null)} aria-label="Dismiss" className="ml-auto hover:text-ink transition-colors"><X size={14} /></button>
        </div>
      )}

      {/* Price Reports */}
      <div>
        <div className="flex items-center justify-between mb-3">
          <SectionTitle>Price Reports</SectionTitle>
          {data.priceReports.pending > 0 && (
            <span className="bg-amber text-white font-mono text-[0.6rem] font-bold uppercase tracking-[0.05em] px-2.5 py-1 border-2 border-ink rounded-pill">
              {data.priceReports.pending} pending
            </span>
          )}
        </div>
        <div className="bg-white border-3 border-ink rounded-card shadow-hard-sm overflow-hidden">
          {data.priceReports.recent.length === 0 ? (
            <p className="font-mono text-[0.75rem] text-gray-mid px-4 py-6 text-center">No price reports yet</p>
          ) : (
            data.priceReports.recent.map((r, i) => {
              const isPending = r.status === 'pending'
              const approveKey = `price_report-${r.id}-approve`
              const target = pubsBySlug.get(pubOverrides[String(r.id)] || r.pubSlug)
              const setsPrice = r.kind === 'regular' || r.kind === 'happy_hour'
              const rejectKey = `price_report-${r.id}-reject`
              return (
                <div key={r.id} className={`px-4 py-4 ${i > 0 ? 'border-t-2 border-ink/10' : ''}`}>
                  <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
                    <div className="flex-1 min-w-0">
                      <p className="font-mono text-[0.85rem] font-bold text-ink">{r.pubSlug.replace(/-/g, ' ').replace(/\b\w/g, l => l.toUpperCase())}</p>
                      {isPending && !target && (
                        <p className="font-mono text-[0.6rem] font-bold text-red mt-1 flex items-center gap-1">
                          <TriangleAlert size={10} /> Pub not found — select the correct pub below
                        </p>
                      )}
                      {isPending && (
                        <div className="mt-1.5 relative">
                          <input
                            type="text"
                            placeholder="Search to remap pub..."
                            value={pubSearches[String(r.id)] || ''}
                            onChange={(e) => {
                              setPubSearches(prev => ({ ...prev, [String(r.id)]: e.target.value }))
                              if (!e.target.value) setPubOverrides(prev => { const n = { ...prev }; delete n[String(r.id)]; return n })
                            }}
                            className="w-full font-mono text-[0.7rem] bg-off-white border-2 border-ink/20 rounded-card px-3 py-1.5 text-ink placeholder:text-gray-mid/50 focus:outline-none focus:border-amber transition-colors"
                          />
                          {pubSearches[String(r.id)] && !pubOverrides[String(r.id)] && (
                            <div className="absolute z-10 top-full left-0 right-0 mt-1 bg-white border-2 border-ink rounded-card shadow-hard-sm max-h-32 overflow-y-auto">
                              {pubsList
                                .filter(p => p.identity.name.toLowerCase().includes((pubSearches[String(r.id)] || '').toLowerCase()))
                                .slice(0, 8)
                                .map(p => (
                                  <button
                                    key={p.identity.slug}
                                    onClick={() => {
                                      setPubOverrides(prev => ({ ...prev, [String(r.id)]: p.identity.slug }))
                                      setPubSearches(prev => ({ ...prev, [String(r.id)]: p.identity.name }))
                                    }}
                                    className="w-full text-left px-3 py-1.5 font-mono text-[0.7rem] text-ink hover:bg-amber-pale transition-colors"
                                  >
                                    {p.identity.name}, {p.identity.suburb}
                                  </button>
                                ))}
                            </div>
                          )}
                          {pubOverrides[String(r.id)] && (
                            <button
                              onClick={() => {
                                setPubOverrides(prev => { const n = { ...prev }; delete n[String(r.id)]; return n })
                                setPubSearches(prev => ({ ...prev, [String(r.id)]: '' }))
                              }}
                              className="absolute right-2 top-1/2 -translate-y-1/2 font-mono text-[0.55rem] font-bold text-gray-mid hover:text-red transition-colors"
                            >
                              Clear
                            </button>
                          )}
                        </div>
                      )}
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 mt-1.5">
                        {r.reportType === 'outdated_flag' ? (
                          <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 bg-amber-pale text-ink border-2 border-amber rounded-pill font-mono text-[0.55rem] font-bold uppercase tracking-[0.05em]">
                            <TriangleAlert size={9} />Stale flag
                          </span>
                        ) : (
                          <span className="font-mono text-[0.9rem] font-extrabold text-ink tabular-nums">${Number(r.reportedPrice).toFixed(2)}</span>
                        )}
                        {r.reportType === 'happy_hour_report' && (
                          <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 bg-amber-pale text-ink border-2 border-amber rounded-pill font-mono text-[0.55rem] font-bold uppercase tracking-[0.05em]">
                            <Clock size={9} />HH
                          </span>
                        )}
                        {r.beerType && <span className="font-mono text-[0.65rem] text-gray-mid">{r.beerType}</span>}
                        <span className="font-mono text-[0.65rem] text-gray-mid">by {r.reporter}</span>
                        {r.submissionSource && r.submissionSource !== 'stale_flag' && (
                          <span className="font-mono text-[0.6rem] font-bold uppercase tracking-[0.05em] text-amber">
                            {reportSubmissionSourceLabel(r.submissionSource)}
                          </span>
                        )}
                      </div>
                      {isPending && setsPrice && !r.values && (
                        <p className="mt-1.5 font-mono text-[0.65rem] font-bold text-red">
                          No usable report date, so this price cannot be approved. Reject it or ask for a fresh report.
                        </p>
                      )}
                      {(r.evidenceText || r.sourceUrl) && (
                        <div className="mt-2 border-l-3 border-amber pl-3 space-y-1">
                          {r.evidenceText && (
                            <p className="font-mono text-[0.65rem] text-ink break-words">{r.evidenceText}</p>
                          )}
                          {r.sourceUrl && (
                            <a
                              href={r.sourceUrl}
                              target="_blank"
                              rel="noreferrer"
                              className="block font-mono text-[0.58rem] text-gray-mid hover:text-amber break-words transition-colors"
                            >
                              {sourceLabel(r.sourceUrl)}
                            </a>
                          )}
                        </div>
                      )}
                      {isPending && r.values && target && (
                        <ApprovalPreview pub={target} values={r.values} reportSlug={r.pubSlug} />
                      )}
                      <div className="flex items-center gap-2 mt-2">
                        <StatusBadge status={r.status} />
                        <span className="font-mono text-[0.6rem] text-gray-mid">{timeAgo(r.createdAt)}</span>
                      </div>
                    </div>
                    {isPending && (
                      <div className="grid grid-cols-2 gap-2 w-full sm:flex sm:items-center sm:w-auto shrink-0">
                        <button
                          onClick={() => handleReview('price_report', r.id, 'approve', target, r)}
                          disabled={busy || (setsPrice && (!r.values || !target))}
                          className="flex items-center justify-center gap-1.5 px-3 sm:px-4 py-2 bg-green text-white font-mono text-[0.65rem] font-bold uppercase tracking-[0.05em] border-3 border-ink rounded-card shadow-hard-sm hover:translate-x-[1px] hover:translate-y-[1px] hover:shadow-hard-hover disabled:opacity-50 transition-all"
                        >
                          {actionLoading === approveKey ? <LoaderCircle size={12} className="animate-spin" /> : <Check size={12} />}
                          Approve
                        </button>
                        <button
                          onClick={() => handleReview('price_report', r.id, 'reject')}
                          disabled={busy}
                          className="flex items-center justify-center gap-1.5 px-3 sm:px-4 py-2 bg-red text-white font-mono text-[0.65rem] font-bold uppercase tracking-[0.05em] border-3 border-ink rounded-card shadow-hard-sm hover:translate-x-[1px] hover:translate-y-[1px] hover:shadow-hard-hover disabled:opacity-50 transition-all"
                        >
                          {actionLoading === rejectKey ? <LoaderCircle size={12} className="animate-spin" /> : <X size={12} />}
                          Reject
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              )
            })
          )}
        </div>
      </div>

      {/* Pub Submissions */}
      <div>
        <div className="flex items-center justify-between mb-3">
          <SectionTitle>Pub Submissions</SectionTitle>
          {data.pubSubmissions.pending > 0 && (
            <span className="bg-amber text-white font-mono text-[0.6rem] font-bold uppercase tracking-[0.05em] px-2.5 py-1 border-2 border-ink rounded-pill">
              {data.pubSubmissions.pending} pending
            </span>
          )}
        </div>
        <div className="bg-white border-3 border-ink rounded-card shadow-hard-sm overflow-hidden">
          {data.pubSubmissions.recent.length === 0 ? (
            <p className="font-mono text-[0.75rem] text-gray-mid px-4 py-6 text-center">No pub submissions yet</p>
          ) : (
            data.pubSubmissions.recent.map((s, i) => {
              const isPending = s.status === 'pending'
              const approveKey = `pub_submission-${s.id}-approve`
              const rejectKey = `pub_submission-${s.id}-reject`
              return (
                <div key={s.id} className={`px-4 py-4 ${i > 0 ? 'border-t-2 border-ink/10' : ''}`}>
                  <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
                    <div className="flex-1 min-w-0">
                      <p className="font-mono text-[0.85rem] font-bold text-ink">{s.pubName}</p>
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 mt-1.5">
                        <span className="font-mono text-[0.65rem] text-gray-mid flex items-center gap-1">
                          <MapPin size={10} />{s.suburb}
                        </span>
                        {s.address && <span className="font-mono text-[0.65rem] text-gray-mid">{s.address}</span>}
                        {s.price && <span className="font-mono text-[0.9rem] font-extrabold text-ink tabular-nums">${Number(s.price).toFixed(2)}</span>}
                        {s.beerType && <span className="font-mono text-[0.65rem] text-gray-mid">{s.beerType}</span>}
                      </div>
                      {s.submitterEmail && (
                        <p className="font-mono text-[0.6rem] text-gray-mid mt-1">{s.submitterEmail}</p>
                      )}
                      {isPending && (
                        <PlaceMatchPicker
                          pubName={s.pubName}
                          suburb={s.suburb}
                          password={password}
                          selected={selectedPlaces[String(s.id)] || null}
                          onSelect={(place) => {
                            setSelectedPlaces((previous) => {
                              const next = { ...previous }
                              if (place) next[String(s.id)] = place
                              else delete next[String(s.id)]
                              return next
                            })
                          }}
                        />
                      )}
                      <div className="flex items-center gap-2 mt-2">
                        <StatusBadge status={s.status} />
                        <span className="font-mono text-[0.6rem] text-gray-mid">{timeAgo(s.createdAt)}</span>
                      </div>
                    </div>
                    {isPending && (
                      <div className="grid grid-cols-2 gap-2 w-full sm:flex sm:items-center sm:w-auto shrink-0">
                        <button
                          onClick={() => handleReview('pub_submission', s.id, 'approve')}
                          disabled={busy || !selectedPlaces[String(s.id)]}
                          title={!selectedPlaces[String(s.id)] ? 'Select the official Google listing first' : undefined}
                          className="flex items-center justify-center gap-1.5 px-3 sm:px-4 py-2 bg-green text-white font-mono text-[0.65rem] font-bold uppercase tracking-[0.05em] border-3 border-ink rounded-pill shadow-hard-sm hover:translate-x-[1px] hover:translate-y-[1px] hover:shadow-hard-hover disabled:opacity-50 transition-all"
                        >
                          {actionLoading === approveKey ? <LoaderCircle size={12} className="animate-spin" /> : <Check size={12} />}
                          Create page
                        </button>
                        <button
                          onClick={() => handleReview('pub_submission', s.id, 'reject')}
                          disabled={busy}
                          className="flex items-center justify-center gap-1.5 px-3 sm:px-4 py-2 bg-red text-white font-mono text-[0.65rem] font-bold uppercase tracking-[0.05em] border-3 border-ink rounded-pill shadow-hard-sm hover:translate-x-[1px] hover:translate-y-[1px] hover:shadow-hard-hover disabled:opacity-50 transition-all"
                        >
                          {actionLoading === rejectKey ? <LoaderCircle size={12} className="animate-spin" /> : <X size={12} />}
                          Reject
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              )
            })
          )}
        </div>
      </div>

      {/* Unpriced Pubs */}
      <div>
        <button
          onClick={() => setShowUnpriced(!showUnpriced)}
          className="flex items-center gap-2 font-mono text-[0.7rem] font-bold uppercase tracking-[0.08em] text-ink hover:text-amber transition-colors"
        >
          Unpriced Venues ({data.unpricedPubs.length})
          {showUnpriced ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
        </button>
        {showUnpriced && (
          <div className="bg-white border-3 border-ink rounded-card shadow-hard-sm mt-3 overflow-hidden max-h-64 overflow-y-auto">
            {data.unpricedPubs.map((p, i) => (
              <div key={i} className={`flex items-center justify-between px-4 py-2.5 ${i > 0 ? 'border-t-2 border-ink/10' : ''}`}>
                <span className="font-mono text-[0.75rem] font-medium text-ink">{p.name}</span>
                <span className="font-mono text-[0.65rem] text-gray-mid">{p.suburb}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

/* ================================================================
   TAB: HEALTH
   ================================================================ */

function HealthTab({ data }: { data: DashboardData }) {
  const snapshot = data.snapshot
  return (
    <div className="space-y-8">
      <div>
        <SectionTitle>Push Notifications</SectionTitle>
        <div className="grid grid-cols-2 gap-3">
          <StatCard label="Subscribers" value={data.pushSubscriptions.total} icon={Bell} />
          <StatCard label="Active" value={data.pushSubscriptions.active} icon={Check} />
        </div>
      </div>

      {snapshot && (
        <div>
          <SectionTitle>Latest Weekly Snapshot</SectionTitle>
          <div className="bg-white border-3 border-ink rounded-card shadow-hard-sm p-5 space-y-4">
            <div className="flex items-center justify-between">
              <span className="font-mono text-[0.6rem] font-bold uppercase tracking-[0.08em] text-gray-mid">Snapshot Date</span>
              <span className="font-mono text-[0.8rem] font-bold text-ink">{new Date(snapshot.snapshot_date).toLocaleDateString()}</span>
            </div>
            <div className="grid grid-cols-2 gap-4">
              <div>
                <span className="font-mono text-[0.6rem] font-bold uppercase tracking-[0.08em] text-gray-mid">Avg Price</span>
                <p className="font-mono text-lg font-extrabold text-ink tabular-nums">${Number(snapshot.avg_price || 0).toFixed(2)}</p>
              </div>
              <div>
                <span className="font-mono text-[0.6rem] font-bold uppercase tracking-[0.08em] text-gray-mid">Median Price</span>
                <p className="font-mono text-lg font-extrabold text-ink tabular-nums">${Number(snapshot.median_price || 0).toFixed(2)}</p>
              </div>
              <div>
                <span className="font-mono text-[0.6rem] font-bold uppercase tracking-[0.08em] text-gray-mid">Total Pubs</span>
                <p className="font-mono text-lg font-extrabold text-ink">{snapshot.total_pubs}</p>
              </div>
              <div>
                <span className="font-mono text-[0.6rem] font-bold uppercase tracking-[0.08em] text-gray-mid">Suburbs</span>
                <p className="font-mono text-lg font-extrabold text-ink">{snapshot.total_suburbs}</p>
              </div>
            </div>
          </div>
        </div>
      )}

      <div>
        <SectionTitle>Data Quality</SectionTitle>
        <div className="bg-white border-3 border-ink rounded-card shadow-hard-sm p-5 space-y-4">
          <div>
            <div className="flex items-center justify-between mb-2">
              <span className="font-mono text-[0.7rem] font-medium text-ink">Price Coverage</span>
              <span className="font-mono text-[0.75rem] font-extrabold text-ink">
                {data.overview.totalPubs > 0
                  ? Math.round((data.overview.pricedPubs / data.overview.totalPubs) * 100)
                  : 0}%
              </span>
            </div>
            <div className="w-full bg-off-white border-2 border-ink rounded-pill h-4 overflow-hidden">
              <div
                className="bg-amber h-full rounded-pill transition-all"
                style={{ width: `${data.overview.totalPubs > 0 ? (data.overview.pricedPubs / data.overview.totalPubs) * 100 : 0}%` }}
              />
            </div>
          </div>
          <div className="flex items-center justify-between pt-2 border-t-2 border-ink/10">
            <span className="font-mono text-[0.7rem] font-medium text-ink">Vibe Tagged</span>
            <span className="font-mono text-[0.75rem] font-extrabold text-ink">
              {data.overview.vibeTagged} / {data.overview.totalPubs}
            </span>
          </div>
          <div className="flex items-center justify-between pt-2 border-t-2 border-ink/10">
            <span className="font-mono text-[0.7rem] font-medium text-ink">Price Reports</span>
            <span className="font-mono text-[0.75rem] font-extrabold text-ink">
              {data.priceReports.total} ({data.priceReports.pending} pending)
            </span>
          </div>
        </div>
      </div>
    </div>
  )
}

/* ================================================================
   MAIN DASHBOARD
   ================================================================ */

export default function AdminDashboard() {
  const [password, setPassword] = useState<string | null>(null)
  const [data, setData] = useState<DashboardData | null>(null)
  const [loading, setLoading] = useState(false)
  const [activeTab, setActiveTab] = useState<TabId>('overview')
  const [error, setError] = useState<string | null>(null)
  // Everything about the last decision is kept here, not in the Reports tab, so it
  // outlives a switch to another tab. The list is stale from the answer to a
  // decision until a fetch started after that answer works.
  const [actionLoading, setActionLoading] = useState<string | null>(null)
  const [actionMessage, setActionMessage] = useState<DecisionState['actionMessage']>(null)
  const [listIsStale, setListIsStale] = useState(false)
  const latestFetch = useRef(0)

  const fetchData = useCallback(async () => {
    if (!password) return
    // An answer asked for before a decision must not pass for the one after it.
    const thisFetch = ++latestFetch.current
    const isLatest = () => thisFetch === latestFetch.current
    setLoading(true)
    setError(null)
    try {
      const res = await fetch('/api/admin/stats', {
        headers: { Authorization: `Bearer ${password}` },
      })
      const fetched = res.ok ? await res.json() : null
      if (!isLatest()) return
      if (fetched) {
        setData(fetched)
        setListIsStale(false)
      } else {
        setError('Failed to fetch data')
      }
    } catch {
      if (!isLatest()) return
      setError('Connection error')
    }
    setLoading(false)
  }, [password])

  useEffect(() => {
    if (password) fetchData()
  }, [password, fetchData])

  const handleLogin = (pw: string, remember: boolean) => {
    setPassword(pw)
    if (typeof window !== 'undefined') {
      if (remember) {
        localStorage.setItem('arvo-admin', pw)
        sessionStorage.removeItem('arvo-admin')
      } else {
        sessionStorage.setItem('arvo-admin', pw)
        localStorage.removeItem('arvo-admin')
      }
    }
  }

  useEffect(() => {
    if (typeof window !== 'undefined') {
      const saved = localStorage.getItem('arvo-admin') || sessionStorage.getItem('arvo-admin')
      if (saved) setPassword(saved)
    }
  }, [])

  if (!password) {
    return <LoginScreen onLogin={handleLogin} />
  }

  return (
    <div className="min-h-screen bg-[#FDF8F0]">
      {/* Header */}
      <header className="bg-white border-b-3 border-ink sticky top-0 z-50">
        <div className="max-w-container mx-auto px-6 py-4 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <div className="w-7 h-7 bg-amber border-2 border-ink rounded-md flex items-center justify-center shadow-[2px_2px_0_#171717]">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none"><path d="M12 2v20M2 12h20M4.93 4.93l14.14 14.14M19.07 4.93L4.93 19.07" stroke="white" strokeWidth="2.5" strokeLinecap="round"/></svg>
            </div>
            <span className="font-mono text-[0.95rem] sm:text-[1.05rem] font-extrabold text-ink tracking-[-0.04em] leading-none">Perth Pint Prices</span>
            <span className="font-mono text-[0.65rem] font-bold uppercase tracking-[0.08em] text-gray-mid sm:ml-1">admin</span>
          </div>
          <div className="flex items-center gap-1 sm:gap-2">
            <button
              onClick={fetchData}
              disabled={loading}
              className="flex items-center gap-1.5 px-4 py-2 font-mono text-[0.65rem] font-bold uppercase tracking-[0.05em] text-ink bg-white border-3 border-ink rounded-card shadow-hard-sm hover:translate-x-[1px] hover:translate-y-[1px] hover:shadow-hard-hover disabled:opacity-50 transition-all"
            >
              <RefreshCw size={12} className={loading ? 'animate-spin' : ''} />
              Refresh
            </button>
            <button
              onClick={() => {
                setPassword(null)
                setData(null)
                sessionStorage.removeItem('arvo-admin')
                localStorage.removeItem('arvo-admin')
              }}
              className="flex items-center gap-1.5 px-3 py-2 text-gray-mid hover:text-ink transition-colors"
            >
              <LogOut size={14} />
            </button>
          </div>
        </div>
      </header>

      <div className="max-w-container mx-auto px-6 py-8">
        {/* Tabs */}
        <div className="flex gap-2 mb-8">
          {TABS.map((tab) => {
            const Icon = tab.icon
            const isActive = activeTab === tab.id
            const hasPending = tab.id === 'reports' && data &&
              ((data.priceReports?.pending || 0) + (data.pubSubmissions?.pending || 0)) > 0
            return (
              <button
                key={tab.id}
                onClick={() => setActiveTab(tab.id)}
                aria-label={tab.label}
                className={`flex-1 flex items-center justify-center gap-1.5 px-3 py-2.5 font-mono text-[0.65rem] font-bold uppercase tracking-[0.05em] border-3 border-ink rounded-card transition-all relative ${
                  isActive
                    ? 'bg-amber text-white shadow-hard-sm'
                    : 'bg-white text-gray-mid hover:text-ink shadow-hard-sm hover:translate-x-[1px] hover:translate-y-[1px] hover:shadow-hard-hover'
                }`}
              >
                <Icon size={14} />
                <span className="hidden sm:inline">{tab.label}</span>
                {hasPending && (
                  <span className={`absolute -top-1.5 -right-1.5 w-3 h-3 border-2 border-ink rounded-full ${isActive ? 'bg-white' : 'bg-amber'}`} />
                )}
              </button>
            )
          })}
        </div>

        {error && (
          <div className="flex items-center gap-2 text-red font-mono text-[0.7rem] font-bold bg-red-pale border-2 border-red rounded-card px-3 py-2 mb-6">
            <TriangleAlert size={14} />
            {error}
          </div>
        )}

        {loading && !data && (
          <div className="flex items-center justify-center py-20">
            <LoaderCircle size={24} className="animate-spin text-amber" />
          </div>
        )}

        {data && (
          <>
            {activeTab === 'overview' && <OverviewTab data={data} />}
            {activeTab === 'activity' && <ActivityTab data={data} />}
            {activeTab === 'reports' && (
              <ReportsTab
                data={data}
                password={password}
                decision={{ actionLoading, setActionLoading, actionMessage, setActionMessage, listIsStale }}
                onRefresh={() => {
                  setListIsStale(true)
                  return fetchData()
                }}
              />
            )}
            {activeTab === 'andrew' && <AndrewTestCall password={password} />}
            {activeTab === 'health' && <HealthTab data={data} />}
          </>
        )}

        {data && (
          <p className="text-center font-mono text-[0.6rem] text-gray-mid mt-10 pb-6">
            Last fetched {timeAgo(data.generatedAt)}
          </p>
        )}
      </div>
    </div>
  )
}
