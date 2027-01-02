import 'server-only'
import { redirect } from 'next/navigation'
import { createClient } from '@supabase/supabase-js'

type Query = Record<string, string | string[] | undefined>

/**
 * The salon changed its link name: send old links (printed codes, Google, clients' phones) on to the new one, with
 * everything after the "?" kept. Returns when there is nowhere to go. Deliberately not a permanent redirect: browsers
 * remember those, and a salon that changes its name back would trap its visitors in a loop.
 */
export async function followMovedLink(slug: string, path: (slug: string) => string, query: Query = {}): Promise<void> {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL, key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
  if (!url || !key) return
  const { data, error } = await createClient(url, key, { auth: { persistSession: false } }).rpc('booking_slug_redirect', { p_slug: slug })
  const now = error ? null : (data as string | null)
  if (!now || now === slug) return
  const q = new URLSearchParams(Object.entries(query).flatMap(([k, v]) => (v === undefined ? [] : [v].flat().map((x) => [k, x]))))
  redirect(path(now) + (q.size ? `?${q}` : ''))
}
