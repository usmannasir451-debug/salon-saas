'use client'

// M-6: shown when any page outside the dashboard fails to render.
import { useEffect } from 'react'
import Link from 'next/link'
import { Button, buttonVariants } from '@/components/ui/button'

export default function AppError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => { console.error(error) }, [error])

  return (
    <main className="flex min-h-screen items-center justify-center bg-gray-50 p-6">
      <div className="max-w-md text-center">
        <h1 className="text-xl font-semibold text-gray-900">Something went wrong</h1>
        <p className="mt-2 text-sm text-gray-600">This page couldn’t be shown. Try again, or go back to the home page.</p>
        <div className="mt-6 flex justify-center gap-2">
          <Button onClick={reset}>Try again</Button>
          <Link href="/" className={buttonVariants({ variant: 'outline' })}>Home</Link>
        </div>
        {error.digest && <p className="mt-4 text-xs text-gray-400">Reference: {error.digest}</p>}
      </div>
    </main>
  )
}
