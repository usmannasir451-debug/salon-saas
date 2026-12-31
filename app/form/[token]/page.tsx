import type { Metadata } from 'next'
import { createClient as createSbClient } from '@supabase/supabase-js'
import type { PublicForm } from '@/lib/forms'
import FormPageView from './FormPageView'

export const dynamic = 'force-dynamic'
export const metadata: Metadata = { title: { absolute: 'Your form' }, robots: { index: false, follow: false }, referrer: 'no-referrer' }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** A client's private form link. The link is the key; once signed it never shows the answers again. */
export default async function PublicFormPage({ params, searchParams }: { params: Promise<{ token: string }>; searchParams: Promise<Record<string, string | undefined>> }) {
  const { token } = await params
  const { here } = await searchParams
  let data: PublicForm | null = null
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
  if (UUID.test(token) && url && key) {
    const { data: d, error } = await createSbClient(url, key, { auth: { persistSession: false } }).rpc('form_public', { p_token: token })
    if (error) console.error('[form]', error.message)
    data = (d as PublicForm | null) ?? null
  }
  if (!data) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-[#f7f7fa] px-4">
        <div className="max-w-sm rounded-2xl bg-white p-8 text-center ring-1 ring-gray-200">
          <p className="text-lg font-semibold text-gray-900">This form isn’t available</p>
          <p className="mt-2 text-sm text-gray-500">It may no longer be needed. Please ask the salon for a new link.</p>
        </div>
      </main>
    )
  }
  return <FormPageView token={token} data={data} inSalon={here === '1'} />
}
