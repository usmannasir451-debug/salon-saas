'use client'

import { useCallback, useEffect, useState } from 'react'
import { toast } from 'sonner'
import { createClient } from '@/lib/supabase/client'
import { textProblem } from '@/lib/texts/words'

type Recent = { id: string; client_name: string | null; channel: string; status: string; error: string | null; created_at: string }
type State = { channel: 'off' | 'sms' | 'whatsapp'; audience: 'all' | 'no_email'; limit: number; used: number; recent: Recent[] }
const STATUS: Record<string, string> = { sending: 'Sending', sent: 'Sent', delivered: 'Delivered', read: 'Read' }
const inp = 'h-9 rounded-md border border-gray-200 bg-white px-2 text-sm text-gray-900 disabled:opacity-60'

/** Settings → Online booking → reminders: SMS or WhatsApp as well as email. Saves straight away. */
export function TextReminders({ locale }: { locale?: string }) {
  const [s, setS] = useState<State | null>(null)
  const [ready, setReady] = useState<{ sms: boolean; whatsapp: boolean }>({ sms: false, whatsapp: false })

  const load = useCallback(async () => {
    const [{ data, error }, r] = await Promise.all([
      createClient().rpc('text_overview'),
      fetch('/api/texts').then((x) => (x.ok ? x.json() : null)).catch(() => null),
    ])
    setS(error ? null : (data as State))
    if (r) setReady(r)
  }, [])
  useEffect(() => { void load() }, [load])

  if (!s) return null // before the 31 Dec update
  const none = !ready.sms && !ready.whatsapp
  const left = Math.max(0, s.limit - s.used)

  async function save(next: Partial<State>) {
    const v = { ...s!, ...next }
    setS(v)
    const { error } = await createClient().rpc('text_settings_save', { p_channel: v.channel, p_audience: v.audience })
    if (error) toast.error('Not saved. Please try again.'); else toast.success('Saved')
    void load()
  }

  return (
    <div className="mt-5 border-t border-gray-100 pt-4">
      <h3 className="font-semibold text-gray-900">Text reminders</h3>
      {(none || s.limit === 0) && s.channel === 'off' ? (
        <p className="mt-1 text-sm text-gray-500">Remind clients by SMS or WhatsApp too. Texts cost extra, so ask SnipForce support to switch them on for your salon.</p>
      ) : (
        <>
          <div className="mt-3 flex flex-wrap items-center gap-2 text-sm text-gray-700">
            <select aria-label="Text reminders" className={inp} value={s.channel} onChange={(e) => void save({ channel: e.target.value as State['channel'] })}>
              <option value="off">Don’t send texts</option>
              <option value="sms" disabled={!ready.sms}>Send an SMS</option>
              <option value="whatsapp" disabled={!ready.whatsapp}>Send a WhatsApp message</option>
            </select>
            {s.channel !== 'off' && (
              <select aria-label="Who gets a text" className={inp} value={s.audience} onChange={(e) => void save({ audience: e.target.value as State['audience'] })}>
                <option value="all">to every client with a phone number</option>
                <option value="no_email">only to clients without an email address</option>
              </select>
            )}
          </div>
          {s.channel !== 'off' && (
            <p className="mt-2 text-xs text-gray-500">
              Sent at the time chosen above, but only between 8 AM and 9 PM. {s.channel === 'sms' ? 'SMS goes to numbers in your own country only. ' : ''}Clients can reply STOP.
            </p>
          )}
          <p className={`mt-2 text-sm ${s.channel !== 'off' && left === 0 ? 'font-medium text-amber-800' : 'text-gray-700'}`}>
            {s.used.toLocaleString()} of {s.limit.toLocaleString()} texts used this month.
            {s.channel !== 'off' && left === 0 ? ' No more will be sent until next month. Contact support for a bigger allowance.' : ''}
          </p>
          {s.recent.length > 0 && (
            <details className="mt-3 text-sm">
              <summary className="cursor-pointer font-medium text-gray-700">Latest texts</summary>
              <ul className="mt-2 divide-y divide-gray-100">
                {s.recent.map((r) => (
                  <li key={r.id} className="flex flex-wrap justify-between gap-x-4 py-1.5">
                    <span className="text-gray-900">{r.client_name ?? 'Client'}</span>
                    <span className={STATUS[r.status] ? 'text-gray-500' : 'text-amber-800'}>
                      {STATUS[r.status] ?? textProblem(r.error)}, {new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(r.created_at))}
                    </span>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </>
      )}
    </div>
  )
}
