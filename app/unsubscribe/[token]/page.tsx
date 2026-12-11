import type { Metadata } from 'next'

export const metadata: Metadata = { title: 'Email preferences · SnipForce', robots: { index: false } }

/** Confirmation page linked from business emails ("Stop these emails to this address"). */
export default async function UnsubscribePage({ params, searchParams }: { params: Promise<{ token: string }>; searchParams: Promise<{ done?: string }> }) {
  const { token } = await params
  const { done } = await searchParams
  const valid = /^[0-9a-f-]{36}$/i.test(token)
  return (
    <main className="flex min-h-screen items-center justify-center bg-[#f4f3f9] p-6">
      <div className="w-full max-w-md rounded-2xl border border-[#e6e5ef] bg-white p-8 text-center shadow-sm">
        {!valid ? (
          <p className="text-sm text-gray-600">This link isn’t valid.</p>
        ) : done ? (
          <>
            <h1 className="text-xl font-bold text-[#17163a]">You’re unsubscribed</h1>
            <p className="mt-2 text-sm text-gray-600">This address won’t get these business emails any more. The salon owner can turn them back on in Settings → Notifications.</p>
          </>
        ) : (
          <>
            <h1 className="text-xl font-bold text-[#17163a]">Stop these emails?</h1>
            <p className="mt-2 text-sm text-gray-600">This address will stop getting the salon’s reports and alerts from SnipForce.</p>
            <form method="post" action={`/api/notifications/unsubscribe?t=${token}`} className="mt-6">
              <button type="submit" className="inline-flex h-10 items-center rounded-lg bg-[#1f1d4f] px-5 text-sm font-semibold text-white hover:bg-[#2b2867]">Unsubscribe</button>
            </form>
          </>
        )}
      </div>
    </main>
  )
}
