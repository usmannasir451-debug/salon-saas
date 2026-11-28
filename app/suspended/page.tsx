import Link from 'next/link'
import { redirect } from 'next/navigation'
import { createClient } from '@/lib/supabase/server'
import { Logo } from '@/components/brand/Logo'
import { Mail, MessageCircle, LifeBuoy } from 'lucide-react'

export const metadata = { title: 'Account paused', robots: { index: false } }

export default async function SuspendedPage() {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/login')

  const whatsapp = process.env.NEXT_PUBLIC_SUPPORT_WHATSAPP ?? '923171116067'

  return (
    <div className="flex min-h-screen flex-col items-center justify-center bg-sf-soft px-4">
      <div className="w-full max-w-md">
        <div className="mb-8 flex justify-center"><Logo /></div>
        <div className="rounded-xl border border-sf-line bg-white p-8 text-center">
          <h1 className="font-display text-2xl font-bold text-sf-ink">Your account is paused</h1>
          <p className="mt-3 text-sf-muted">Access to this SnipForce account has been paused. Your data is safe. Contact us and we’ll help you restore access.</p>
          <div className="mt-7 grid gap-2.5">
            <Link href="/support" className="inline-flex h-11 items-center justify-center gap-2 rounded-lg bg-sf-blue font-semibold text-white hover:bg-sf-blue-dark"><LifeBuoy className="h-4 w-4" /> Open a support request</Link>
            <a href="mailto:hello@mettletechnologies.com" className="inline-flex h-11 items-center justify-center gap-2 rounded-lg border border-sf-line font-semibold text-sf-ink hover:bg-sf-soft"><Mail className="h-4 w-4" /> hello@mettletechnologies.com</a>
            {whatsapp && <a href={`https://wa.me/${whatsapp}`} target="_blank" rel="noopener noreferrer" className="inline-flex h-11 items-center justify-center gap-2 rounded-lg border border-sf-line font-semibold text-sf-ink hover:bg-sf-soft"><MessageCircle className="h-4 w-4 text-emerald-600" /> WhatsApp</a>}
          </div>
        </div>
        <form action="/auth/signout" method="post" className="mt-4 text-center">
          <button type="submit" className="text-sm text-sf-muted hover:text-sf-ink">Sign out</button>
        </form>
      </div>
    </div>
  )
}
