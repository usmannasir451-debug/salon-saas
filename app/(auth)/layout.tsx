import Link from 'next/link'
import { Check } from 'lucide-react'
import { Logo } from '@/components/brand/Logo'
import { ProductPreview } from '@/components/marketing/ProductPreview'

export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="grid min-h-screen bg-white lg:grid-cols-[minmax(0,1fr)_minmax(0,1.05fr)]">
      <div className="relative flex min-h-screen flex-col">
        <div aria-hidden className="pointer-events-none absolute inset-0 bg-[radial-gradient(600px_300px_at_0%_0%,#f7cfe0_0%,transparent_60%),radial-gradient(500px_300px_at_100%_100%,#e2d4f6_0%,transparent_60%)] opacity-60 lg:opacity-40" />
        <header className="relative flex h-16 items-center justify-between px-6 sm:px-10">
          <Logo />
          <Link href="/contact" className="text-sm text-sf-muted hover:text-sf-ink">Need help?</Link>
        </header>
        <main className="relative flex flex-1 items-start justify-center px-4 py-8 sm:items-center">{children}</main>
        <footer className="relative py-6 text-center text-xs text-sf-muted">
          © {new Date().getFullYear()} SnipForce · A product by Mettle Technologies ·{' '}
          <Link href="/legal/privacy" className="hover:text-sf-ink">Privacy</Link> ·{' '}
          <Link href="/legal/terms" className="hover:text-sf-ink">Terms</Link>
        </footer>
      </div>

      <aside className="relative hidden overflow-hidden bg-sf-navy lg:flex lg:flex-col lg:justify-center lg:px-14 xl:px-20" aria-hidden>
        <div className="absolute -top-32 -right-24 size-[28rem] rounded-full bg-[#e9a5c6]/35 blur-3xl" />
        <div className="absolute -bottom-40 -left-20 size-[30rem] rounded-full bg-[#8a80d9]/40 blur-3xl" />
        <div className="absolute inset-0 bg-[radial-gradient(circle_at_1px_1px,rgb(255_255_255/0.06)_1px,transparent_0)] [background-size:22px_22px]" />
        <div className="relative max-w-xl">
          <p className="text-sm font-semibold uppercase tracking-[0.12em] text-[#f2a7c9]">Salon & spa software</p>
          <h2 className="mt-3 font-display text-4xl font-bold leading-tight tracking-tight text-white">Your whole front desk, beautifully organised.</h2>
          <ul className="mt-6 space-y-2.5 text-[15px] text-white/75">
            {['Calendar, online booking and reminders', 'Checkout, memberships and loyalty', 'Staff, payroll and reports in one place'].map((t) => (
              <li key={t} className="flex items-center gap-2.5"><span className="flex size-5 items-center justify-center rounded-full bg-white/10"><Check className="size-3 text-[#f2a7c9]" /></span>{t}</li>
            ))}
          </ul>
          <div className="mt-10 [transform:perspective(1600px)_rotateY(-8deg)_rotateX(4deg)] drop-shadow-[0_40px_60px_rgba(0,0,0,0.45)]">
            <ProductPreview kind="calendar" />
          </div>
        </div>
      </aside>
    </div>
  )
}
