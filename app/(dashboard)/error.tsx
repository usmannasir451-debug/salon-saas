'use client'

// M-6: if a dashboard page fails to render, show a way back instead of a blank screen.
// The sidebar stays in place because this boundary sits inside the dashboard layout.
import { useEffect } from 'react'
import Link from 'next/link'
import { Button, buttonVariants } from '@/components/ui/button'

export default function DashboardError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => { console.error(error) }, [error])

  return (
    <div className="flex min-h-[60vh] items-center justify-center p-6">
      <div className="max-w-md text-center">
        <h1 className="text-xl font-semibold text-gray-900">This page didn’t load</h1>
        <p className="mt-2 text-sm text-gray-600">
          Something went wrong while showing this page. Your data is safe. Try again, or go back to the dashboard.
        </p>
        <div className="mt-6 flex justify-center gap-2">
          <Button onClick={reset}>Try again</Button>
          <Link href="/dashboard" className={buttonVariants({ variant: 'outline' })}>Go to dashboard</Link>
        </div>
        {error.digest && <p className="mt-4 text-xs text-gray-400">Reference: {error.digest}</p>}
      </div>
    </div>
  )
}
