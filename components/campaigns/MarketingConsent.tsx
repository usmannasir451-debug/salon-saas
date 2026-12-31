'use client'

import { useCallback, useEffect, useState } from 'react'
import { toast } from 'sonner'
import { createClient } from '@/lib/supabase/client'
import { useConfirm } from '@/components/ConfirmProvider'
import { useUserContext } from '@/components/RoleContext'
import { useFeatures } from '@/lib/features'
import { can } from '@/lib/permissions'
import { campaignError } from '@/lib/campaigns/core'

type State = { consent: 'yes' | 'no' | null; at: string | null; source: string | null; has_email: boolean }
const HOW: Record<string, string> = { booking: 'when booking online', team: 'recorded by your team', client: 'the client unsubscribed', app: 'in the client app' }

/** On a client's profile: may the salon send them offers and news by email? */
export function MarketingConsent({ phone, locale }: { phone: string; locale: string }) {
  const ctx = useUserContext()
  const askConfirm = useConfirm()
  const { features } = useFeatures()
  const [s, setS] = useState<State | null>(null)
  const mayEdit = can(ctx, 'clients_edit') || can(ctx, 'campaigns')
  const load = useCallback(async () => {
    const { data, error } = await createClient().rpc('client_marketing', { p_key: phone })
    setS(error ? null : (data as State | null))
  }, [phone])
  useEffect(() => { if (features.campaigns) void load() }, [load, features.campaigns])
  if (!features.campaigns || !s) return null

  async function set(v: string) {
    if (v === 'yes' && s!.consent === 'no' && !(await askConfirm({ title: 'Did this client agree again?', body: 'They said no to offers and news. Change this only if they have told you they want them now.', confirmLabel: 'Yes, they agreed' }))) return
    const { error } = await createClient().rpc('client_marketing_set', { p_key: phone, p_consent: v || null })
    if (error) toast.error(campaignError(error.message)); else toast.success('Saved')
    void load()
  }
  return (
    <div className="space-y-1">
      <label htmlFor="cp-marketing" className="text-xs font-medium">Offers and news by email</label>
      <select id="cp-marketing" disabled={!mayEdit} value={s.consent ?? ''} onChange={(e) => void set(e.target.value)} className="h-9 w-full rounded-md border border-input bg-white px-2 text-sm text-gray-800 disabled:opacity-70">
        <option value="" disabled={s.source === 'client' && s.consent === 'no'}>Not asked</option><option value="yes">Agreed</option><option value="no">Said no</option>
      </select>
      {s.consent && s.at && <p className="text-[12px] text-gray-500">{new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }).format(new Date(s.at))}{s.source && HOW[s.source] ? `, ${HOW[s.source]}` : ''}</p>}
      {!s.has_email && s.consent === 'yes' && <p className="text-[12px] text-amber-800">No email saved yet.</p>}
    </div>
  )
}
