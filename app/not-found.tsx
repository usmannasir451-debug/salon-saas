// M-6: friendly page for links that don't exist.
import Link from 'next/link'
import { buttonVariants } from '@/components/ui/button'

export default function NotFound() {
  return (
    <main className="flex min-h-screen items-center justify-center bg-gray-50 p-6">
      <div className="max-w-md text-center">
        <p className="text-sm font-medium text-primary">404</p>
        <h1 className="mt-1 text-xl font-semibold text-gray-900">Page not found</h1>
        <p className="mt-2 text-sm text-gray-600">The link may be old or mistyped.</p>
        <div className="mt-6 flex justify-center gap-2">
          <Link href="/dashboard" className={buttonVariants()}>Go to dashboard</Link>
          <Link href="/" className={buttonVariants({ variant: 'outline' })}>Home</Link>
        </div>
      </div>
    </main>
  )
}
