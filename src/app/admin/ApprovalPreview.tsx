import { describePriceSource, formatCheckedDate } from '@/lib/priceProvenance'
import type { PriceReportValues, PubState } from '@/lib/priceReportApproval'

const money = (price: number | null) => price === null ? 'None' : `$${Number(price).toFixed(2)}`
const checked = (date: string | null) => (date && formatCheckedDate(date)) || 'No date'

function currentPrice({ price, price_verified }: PubState['fields']): string {
  if (price === null) return 'None, shows as TBC'
  return price_verified === false ? `${money(price)}, hidden as TBC` : money(price)
}

/** What approving a report would change, next to what the pub's page says now. */
export default function ApprovalPreview({ pub, values, reportSlug }: {
  pub: PubState
  values: PriceReportValues
  reportSlug: string
}) {
  const { identity, fields } = pub
  const rows: Array<[label: string, now: string, after: string]> = values.path === 'happy_hour'
    ? [
      ['Happy hour', money(fields.happy_hour_price), money(values.happy_hour_price)],
      ['Pint', currentPrice(fields), 'No change'],
    ]
    : [
      ['Pint', currentPrice(fields), money(values.price)],
      ['Beer', fields.beer_type || 'Not named', values.beer_type || (fields.beer_type ? 'Not stated; the current name will be cleared' : 'Not stated')],
      ['Source', describePriceSource(fields.price_source) || 'Not recorded', describePriceSource(values.price_source) || values.price_source],
      ['Checked', checked(fields.last_verified), checked(values.checked_at)],
      ['Happy hour', money(fields.happy_hour_price), 'No change'],
    ]
  const showsHappyHour = values.path === 'happy_hour' || fields.happy_hour_price !== null

  return (
    <div className="mt-3 bg-off-white border-2 border-ink/20 rounded-card p-3 font-mono text-[0.65rem] text-ink">
      <p className="text-[0.75rem] font-bold break-words">{identity.name}, {identity.suburb}</p>
      <p className="text-[0.6rem] text-gray-mid break-words">
        Pub #{identity.id} · {identity.slug}
        {identity.slug !== reportSlug && ` · the report was for ${reportSlug}`}
      </p>
      <table className="w-full mt-2 table-fixed text-left align-top">
        <thead>
          <tr className="text-[0.55rem] uppercase tracking-[0.05em] text-gray-mid">
            <td className="w-[4.75rem]" />
            <th scope="col" className="font-bold pb-1 pr-2">On the site now</th>
            <th scope="col" className="font-bold pb-1">After approval</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(([label, now, after]) => (
            <tr key={label} className="border-t border-ink/10 align-top">
              <th scope="row" className="font-normal text-gray-mid py-1 pr-2">{label}</th>
              <td className="py-1 pr-2 break-words">{now}</td>
              <td className={`py-1 break-words ${after.startsWith('No change') ? 'text-gray-mid' : 'font-bold'}`}>{after}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {showsHappyHour && (
        <p className="mt-2 text-[0.6rem] text-gray-mid">
          Happy-hour prices have no checked date of their own, so nothing here says how old one is.
        </p>
      )}
    </div>
  )
}
