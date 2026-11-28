import Link from 'next/link'
import { Logo } from '@/components/brand/Logo'

export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-screen bg-sf-soft flex flex-col">
      <header className="sf-container flex h-16 items-center justify-between">
        <Logo />
        <Link href="/contact" className="text-sm text-sf-muted hover:text-sf-ink">Need help?</Link>
      </header>
      <main className="flex-1 flex items-start sm:items-center justify-center px-4 py-8">{children}</main>
      <footer className="text-center text-xs text-sf-muted py-6">
        © {new Date().getFullYear()} SnipForce · A product by Mettle Technologies ·{' '}
        <Link href="/legal/privacy" className="hover:text-sf-ink">Privacy</Link> ·{' '}
        <Link href="/legal/terms" className="hover:text-sf-ink">Terms</Link>
      </footer>
    </div>
  )
}
