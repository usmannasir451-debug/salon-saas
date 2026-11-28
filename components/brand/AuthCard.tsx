import { cn } from '@/lib/utils'

export function AuthCard({ title, subtitle, children, className, wide }: {
  title: string
  subtitle?: React.ReactNode
  children: React.ReactNode
  className?: string
  wide?: boolean
}) {
  return (
    <div className={cn('w-full rounded-2xl border border-sf-line/80 bg-white/90 p-6 shadow-[0_1px_2px_rgba(23,22,58,.04),0_24px_48px_-24px_rgba(31,29,79,.25)] backdrop-blur sm:p-8', wide ? 'max-w-lg' : 'max-w-md', className)}>
      <h1 className="font-display text-2xl font-bold tracking-tight text-sf-ink">{title}</h1>
      {subtitle && <p className="mt-1.5 text-sm text-sf-muted">{subtitle}</p>}
      <div className="mt-6">{children}</div>
    </div>
  )
}

export function Field({ label, htmlFor, hint, error, children, aside }: {
  label: string
  htmlFor: string
  hint?: string
  error?: string | null
  children: React.ReactNode
  aside?: React.ReactNode
}) {
  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between">
        <label htmlFor={htmlFor} className="text-sm font-medium text-sf-ink-2">{label}</label>
        {aside}
      </div>
      {children}
      {error ? <p className="text-xs text-red-600">{error}</p> : hint ? <p className="text-xs text-sf-muted">{hint}</p> : null}
    </div>
  )
}

export const inputCls =
  'h-11 w-full rounded-xl border border-sf-line bg-white px-3.5 text-[15px] text-sf-ink placeholder:text-slate-400 outline-none transition-[border-color,box-shadow] focus:border-[#8a80d9] focus:ring-4 focus:ring-[#6a5fc9]/15 disabled:bg-sf-soft'

export const primaryBtnCls =
  'inline-flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-sf-blue px-4 text-[15px] font-semibold text-white shadow-[inset_0_1px_0_rgb(255_255_255/0.15),0_10px_24px_-12px_rgb(60_53_145/0.8)] transition-colors hover:bg-sf-blue-dark disabled:opacity-60 disabled:pointer-events-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sf-blue'
