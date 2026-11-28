import Link from 'next/link'
import { cn } from '@/lib/utils'

/**
 * SnipForce mark: two offset blades forming an abstract "S" — reads as
 * precision/cutting without the clip-art scissors icon.
 */
export function LogoMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" aria-hidden="true" className={cn('h-7 w-7', className)}>
      <rect width="32" height="32" rx="7" fill="#1a4bd6" />
      <path d="M9 11.5c0-1.9 1.6-3.5 3.5-3.5H23l-2.6 4H12.6a.6.6 0 0 0 0 1.2h6.9c2 0 3.5 1.6 3.5 3.5" fill="none" stroke="#fff" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M23 20.5c0 1.9-1.6 3.5-3.5 3.5H9l2.6-4h7.8a.6.6 0 0 0 0-1.2h-6.9C10.6 18.8 9 17.2 9 15.3" fill="none" stroke="#7fe0bf" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

export function Logo({ className, href = '/', inverted = false }: { className?: string; href?: string | null; inverted?: boolean }) {
  const content = (
    <span className={cn('inline-flex items-center gap-2', className)}>
      <LogoMark />
      <span className={cn('font-display text-[17px] font-bold tracking-tight', inverted ? 'text-white' : 'text-sf-ink')}>
        SnipForce
      </span>
    </span>
  )
  if (!href) return content
  return (
    <Link href={href} aria-label="SnipForce home" className="rounded-md focus-visible:outline-2 focus-visible:outline-sf-blue">
      {content}
    </Link>
  )
}
