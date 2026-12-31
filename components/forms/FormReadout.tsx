import { answerText, type FormDetail } from '@/lib/forms'

/** A signed form in full: what was asked, what was answered, what was agreed to, and the signature. Used on screen and on paper. */
export function FormReadout({ d }: { d: FormDetail }) {
  const s = d.snapshot
  const when = (iso: string) => new Intl.DateTimeFormat(d.business.locale, { dateStyle: 'long', timeStyle: 'short', timeZone: d.business.timezone }).format(new Date(iso))
  const day = (iso: string) => new Intl.DateTimeFormat(d.business.locale, { dateStyle: 'long', timeZone: 'UTC' }).format(new Date(iso + 'T12:00:00Z'))
  if (!s) return null
  return (
    <div className="space-y-4 text-sm text-gray-800">
      {d.status === 'void' && <p className="rounded-lg border border-red-200 bg-red-50 p-3 text-red-800">Withdrawn{d.voided_at ? ` on ${when(d.voided_at)}` : ''}: {d.void_reason}</p>}
      {d.alerts.length > 0 && (
        <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-amber-950">
          <p className="font-semibold">Check before the treatment</p>
          <ul className="mt-1 list-disc space-y-1 pl-5">{d.alerts.map((a, i) => <li key={i}>{a.question} <strong>Yes{a.details ? `: ${a.details}` : ''}</strong></li>)}</ul>
        </div>
      )}
      {s.intro && <p className="whitespace-pre-wrap text-gray-600">{s.intro}</p>}
      <dl className="divide-y divide-gray-100">
        {s.fields.map((f) => f.type === 'heading'
          ? <div key={f.id} className="pt-4 pb-1.5"><dt className="font-semibold text-gray-900">{f.label}</dt></div>
          : <div key={f.id} className="break-inside-avoid py-2"><dt className="text-gray-500">{f.label}</dt><dd className="mt-0.5 font-medium whitespace-pre-wrap text-gray-900">{answerText(f, d.answers?.[f.id], day)}</dd></div>)}
      </dl>
      {s.consent_text && <div className="border-t border-gray-200 pt-3"><p className="font-semibold text-gray-900">Agreed to</p><p className="mt-1 whitespace-pre-wrap text-gray-700">{s.consent_text}</p></div>}
      <div className="break-inside-avoid border-t border-gray-200 pt-3">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        {d.signature && <img src={d.signature} alt={`Signature of ${d.signed_name}`} className="h-20 rounded bg-white" />}
        <p className="font-medium text-gray-900">{d.signed_name}</p>
        {d.signed_at && <p className="text-gray-500">{d.signature ? 'Signed' : 'Submitted'} {when(d.signed_at)}{d.signed_in_salon ? ', in the salon' : ', through a private link'}</p>}
        {d.expires_on && <p className="text-gray-500">Valid until {day(d.expires_on)}</p>}
      </div>
    </div>
  )
}
