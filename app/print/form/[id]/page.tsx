import { redirect } from 'next/navigation'
import { createClient } from '@/lib/supabase/server'
import type { FormDetail } from '@/lib/forms'
import FormSheet from './FormSheet'

export const dynamic = 'force-dynamic'

/** A signed form on A4: /print/form/<id>?auto=1 (choose "Save as PDF" to send a copy). */
export default async function PrintFormPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | undefined>> }) {
  const { id } = await params
  const { auto } = await searchParams
  const sb = await createClient()
  const { data: { user } } = await sb.auth.getUser()
  if (!user) redirect('/login')
  const { data, error } = await sb.rpc('form_detail', { p_id: id })
  if (error || !data || !(data as FormDetail).snapshot) return <p style={{ padding: 24, fontFamily: 'sans-serif' }}>This form wasn’t found, or your role can’t open it.</p>
  return <FormSheet d={data as FormDetail} auto={auto === '1'} />
}
