export function LegalPage({ title, updated, children }: { title: string; updated: string; children: React.ReactNode }) {
  return (
    <article className="sf-container max-w-3xl py-16">
      <h1 className="font-display text-4xl font-extrabold tracking-tight text-sf-ink">{title}</h1>
      <p className="mt-2 text-sm text-sf-muted">Last updated {updated}</p>
      <div className="mt-10 space-y-6 text-[15px] leading-7 text-sf-ink-2 [&_h2]:mt-10 [&_h2]:font-display [&_h2]:text-xl [&_h2]:font-bold [&_h2]:text-sf-ink [&_ul]:list-disc [&_ul]:space-y-1.5 [&_ul]:pl-5 [&_a]:text-sf-blue [&_a]:underline">{children}</div>
    </article>
  )
}
