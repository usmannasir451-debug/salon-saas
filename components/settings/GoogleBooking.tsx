'use client'

import { useState } from 'react'
import { Check, Copy } from 'lucide-react'
import { toast } from 'sonner'

/** How the owner gets a "Book online" button on Google Search and Maps: their own link, one per location. */
export function GoogleBooking({ link, branches }: { link: string; branches: { id: string; name: string }[] }) {
  const [copied, setCopied] = useState<string | null>(null)
  // Google wants a link that belongs to that one location
  const links = branches.length > 1 ? branches.map((b) => ({ id: b.id, name: b.name, url: `${link}?location=${b.id}` })) : [{ id: 'one', name: 'Your link', url: link }]
  async function copy(id: string, url: string) {
    try { await navigator.clipboard.writeText(url); setCopied(id); setTimeout(() => setCopied((c) => (c === id ? null : c)), 2000) }
    catch { toast.error('Couldn’t copy. Select the link and copy it yourself.') }
  }
  return (
    <section className="mt-6 rounded-xl border border-gray-200 bg-white p-5">
      <h2 className="font-semibold text-gray-900">Get bookings from Google</h2>
      <p className="mt-1 text-sm text-gray-500">Add your booking link to your Google Business Profile, so people who find you on Google Search or Maps can book straight away.</p>
      <ul className="mt-4 divide-y divide-gray-100 rounded-lg border border-gray-200">
        {links.map((l) => (
          <li key={l.id} className="flex items-center gap-3 px-3 py-2">
            <span className="min-w-0 flex-1"><span className="block text-sm font-medium text-gray-900">{l.name}</span><span className="block truncate text-xs text-gray-500 select-all">{l.url}</span></span>
            <button type="button" onClick={() => void copy(l.id, l.url)} aria-label={`Copy the link for ${l.name}`} className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-md border border-gray-200 px-3 text-sm font-medium text-gray-700 hover:bg-gray-50">
              {copied === l.id ? <><Check className="size-4 text-emerald-600" /> Copied</> : <><Copy className="size-4" /> Copy</>}
            </button>
          </li>
        ))}
      </ul>
      <ol className="mt-4 list-decimal space-y-1 ps-5 text-sm text-gray-700">
        <li>Signed in as the owner of the profile, search Google for “my business”.</li>
        <li>Choose <strong>Booking</strong>, then <strong>Add link</strong>. In Google Maps it’s under <strong>Edit profile</strong>.</li>
        <li>Paste the link and choose <strong>Save</strong>.{links.length > 1 ? ' Do this for each location’s profile, with its own link.' : ''}</li>
      </ol>
      <p className="mt-3 text-xs text-gray-500">Your profile must be verified by Google, and Google checks the link before showing it. Booking links aren’t offered in every country.</p>
    </section>
  )
}
