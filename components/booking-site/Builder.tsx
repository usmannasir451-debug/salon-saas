'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import { toast } from 'sonner'
import {
  ArrowDown, ArrowUp, Check, Copy, Download, ExternalLink, Eye, EyeOff, Globe, Image as ImageIcon, LayoutTemplate, Loader2,
  Monitor, Palette, Phone, RotateCcw, Search, Share2, Smartphone, Sparkles, Trash2, Type, Undo2, Upload, AlertTriangle, Plus, Paintbrush,
} from 'lucide-react'
import { createClient } from '@/lib/supabase/client'
import { useConfirm } from '@/components/ConfirmProvider'
import { Switch } from '@/components/ui/switch'
import { QrCode } from '@/components/QrCode'
import { cn } from '@/lib/utils'
import { isValidSlug, slugify } from '@/lib/booking'
import {
  FONTS, PRESETS, PRESET_KEYS, SECTIONS, applyPreset, compactConfig, contrastWarnings, resolveSite, siteErrorMessage,
  type FontKey, type SiteColors, type SiteConfig,
} from '@/lib/booking-site'
import { ImageField, removeSiteImage, uploadSiteImage } from './ImageField'

type Meta = { published: SiteConfig | null; published_at: string | null; slug: string | null; enabled: boolean; name: string; logo: string | null; phone: string | null; address: string | null; active: boolean }
type Tab = 'theme' | 'brand' | 'colors' | 'type' | 'layout' | 'content' | 'contact' | 'share' | 'seo'
const TABS: { key: Tab; label: string; icon: React.ElementType }[] = [
  { key: 'theme', label: 'Theme', icon: Sparkles },
  { key: 'brand', label: 'Brand', icon: Paintbrush },
  { key: 'colors', label: 'Colours', icon: Palette },
  { key: 'type', label: 'Fonts', icon: Type },
  { key: 'layout', label: 'Layout', icon: LayoutTemplate },
  { key: 'content', label: 'Content', icon: ImageIcon },
  { key: 'contact', label: 'Contact', icon: Phone },
  { key: 'share', label: 'Share', icon: Share2 },
  { key: 'seo', label: 'Google', icon: Search },
]

const field = 'h-10 w-full rounded-lg border border-gray-200 bg-white px-3 text-sm text-gray-900 outline-none transition focus:border-primary focus:ring-3 focus:ring-primary/15 dark:border-white/10 dark:bg-white/5 dark:text-white'
const area = 'w-full rounded-lg border border-gray-200 bg-white px-3 py-2.5 text-sm text-gray-900 outline-none transition focus:border-primary focus:ring-3 focus:ring-primary/15 dark:border-white/10 dark:bg-white/5 dark:text-white'
/** JSON with sorted keys: the database stores objects with its own key order, so compare by content. */
function stable(v: unknown): string {
  const norm = (x: unknown): unknown => Array.isArray(x) ? x.map(norm) : x && typeof x === 'object'
    ? Object.fromEntries(Object.keys(x as object).sort().map((k) => [k, norm((x as Record<string, unknown>)[k])])) : x
  return JSON.stringify(norm(compactConfig(v ?? {})))
}
const same = (a: unknown, b: unknown) => stable(a) === stable(b)

function Label({ children, hint, count }: { children: React.ReactNode; hint?: string; count?: [number, number] }) {
  return (
    <div className="mb-1.5 flex items-baseline justify-between gap-2">
      <span className="text-[13px] font-medium text-gray-800 dark:text-white/85">{children}{hint && <span className="ml-1 font-normal text-gray-400">{hint}</span>}</span>
      {count && <span className={cn('text-[11px] tabular-nums', count[0] > count[1] ? 'text-red-600' : 'text-gray-400')}>{count[0]}/{count[1]}</span>}
    </div>
  )
}
function Group({ title, children, action }: { title: string; children: React.ReactNode; action?: React.ReactNode }) {
  return (
    <section className="border-b border-gray-100 px-5 py-5 last:border-0 dark:border-white/5">
      <div className="mb-3.5 flex items-center justify-between"><h3 className="text-[11px] font-semibold uppercase tracking-[0.12em] text-gray-500 dark:text-white/45">{title}</h3>{action}</div>
      <div className="space-y-4">{children}</div>
    </section>
  )
}
function Seg<T extends string>({ value, options, onChange }: { value: T; options: { v: T; label: string }[]; onChange: (v: T) => void }) {
  return (
    <div className="grid gap-1 rounded-lg bg-gray-100 p-1 dark:bg-white/5" style={{ gridTemplateColumns: `repeat(${options.length}, minmax(0, 1fr))` }}>
      {options.map((o) => (
        <button key={o.v} type="button" onClick={() => onChange(o.v)} aria-pressed={value === o.v}
          className={cn('h-8 rounded-md text-[12.5px] font-medium transition', value === o.v ? 'bg-white text-gray-900 shadow-sm dark:bg-white/15 dark:text-white' : 'text-gray-500 hover:text-gray-800 dark:text-white/55')}>{o.label}</button>
      ))}
    </div>
  )
}

export default function BookingSiteBuilder({ ownerId }: { ownerId: string }) {
  const sb = useMemo(() => createClient(), [])
  const askConfirm = useConfirm()
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [config, setConfig] = useState<SiteConfig>({})
  const [meta, setMeta] = useState<Meta | null>(null)
  const [tab, setTab] = useState<Tab>('theme')
  const [device, setDevice] = useState<'desktop' | 'mobile'>('desktop')
  const [save, setSave] = useState<'saved' | 'saving' | 'error' | 'idle'>('idle')
  const [publishing, setPublishing] = useState(false)
  const frame = useRef<HTMLIFrameElement>(null)
  const savedRef = useRef<string>('')
  const firstLoad = useRef(true)

  // ── load ──
  useEffect(() => {
    sb.rpc('booking_site_get').then(({ data, error }) => {
      if (error) { setLoadError(siteErrorMessage(error.message)); setLoading(false); return }
      const d = data as { draft: SiteConfig; published: SiteConfig | null; published_at: string | null; slug: string | null; enabled: boolean; name: string | null; logo: string | null; phone: string | null; address: string | null; active: boolean }
      setConfig(d.draft ?? {})
      savedRef.current = stable(d.draft ?? {})
      setMeta({ published: d.published, published_at: d.published_at, slug: d.slug, enabled: d.enabled, name: d.name ?? 'Your salon', logo: d.logo, phone: d.phone, address: d.address, active: d.active })
      setLoading(false)
    })
  }, [sb])

  const business = useMemo(() => ({ name: meta?.name ?? 'Your salon', logo: meta?.logo, phone: meta?.phone, address: meta?.address }), [meta])
  const site = useMemo(() => resolveSite(config, business), [config, business])
  const warnings = useMemo(() => contrastWarnings(site), [site])
  const unpublished = !!meta && !same(config, meta.published ?? {})
  const neverPublished = !!meta && !meta.published_at

  // ── live preview: send every change straight into the frame ──
  const push = useCallback(() => { frame.current?.contentWindow?.postMessage({ type: 'sf-site-config', config }, window.location.origin) }, [config])
  useEffect(() => { push() }, [push])
  useEffect(() => {
    const onMsg = (e: MessageEvent) => { if (e.origin === window.location.origin && e.data?.type === 'sf-preview-ready') push() }
    window.addEventListener('message', onMsg)
    return () => window.removeEventListener('message', onMsg)
  }, [push])

  // ── draft autosave (the live page doesn't change until Publish) ──
  useEffect(() => {
    if (loading || loadError) return
    if (firstLoad.current) { firstLoad.current = false; return }
    const json = JSON.stringify(compactConfig(config))
    if (stable(config) === savedRef.current) return
    setSave('saving')
    const t = setTimeout(async () => {
      const { error } = await sb.rpc('booking_site_save', { p_draft: JSON.parse(json) })
      if (error) { setSave('error'); toast.error(siteErrorMessage(error.message)); return }
      savedRef.current = stable(config)
      setSave('saved')
    }, 800)
    return () => clearTimeout(t)
  }, [config, loading, loadError, sb])

  // warn before leaving with an unsaved draft
  useEffect(() => {
    const h = (e: BeforeUnloadEvent) => { if (save === 'saving') { e.preventDefault(); e.returnValue = '' } }
    window.addEventListener('beforeunload', h)
    return () => window.removeEventListener('beforeunload', h)
  }, [save])

  // ── helpers to edit the draft ──
  const set = (patch: (c: SiteConfig) => SiteConfig) => setConfig((c) => patch(structuredClone(c)))
  const setContent = (k: keyof NonNullable<SiteConfig['content']>, v: unknown) => set((c) => ({ ...c, content: { ...(c.content ?? {}), [k]: v } }))
  const setContact = (k: string, v: string) => set((c) => ({ ...c, contact: { ...(c.contact ?? {}), [k]: v } }))
  const setColor = (k: keyof SiteColors, v: string | undefined) => set((c) => { const colors = { ...(c.colors ?? {}) }; if (v) colors[k] = v; else delete colors[k]; return { ...c, colors } })
  const setTypo = (patch: Partial<NonNullable<SiteConfig['typography']>>) => set((c) => ({ ...c, typography: { ...(c.typography ?? {}), ...patch } }))
  const setStyle = (patch: Partial<NonNullable<SiteConfig['style']>>) => set((c) => ({ ...c, style: { ...(c.style ?? {}), ...patch } }))
  const setLayout = (patch: Partial<NonNullable<SiteConfig['layout']>>) => set((c) => ({ ...c, layout: { ...(c.layout ?? {}), ...patch } }))
  const keepUrls = () => {
    const p = meta?.published
    return [p?.content?.logo, p?.content?.hero, ...(p?.content?.gallery ?? []).map((g) => g.url)].filter(Boolean) as string[]
  }
  const replaceImage = (k: 'logo' | 'hero', url: string | null) => { removeSiteImage(config.content?.[k], keepUrls()); setContent(k, url ?? undefined) }

  async function publish() {
    setPublishing(true)
    const { data, error } = await sb.rpc('booking_site_publish', { p_draft: compactConfig(config) })
    setPublishing(false)
    if (error) { toast.error(siteErrorMessage(error.message)); return }
    savedRef.current = stable(config); setSave('saved')
    setMeta((m) => (m ? { ...m, published: structuredClone(compactConfig(config)), published_at: data as string } : m))
    toast.success(meta?.enabled ? 'Your booking website is live' : 'Published — turn on online booking to open it to clients')
  }
  async function discard() {
    if (!(await askConfirm({ title: 'Discard unpublished changes?', body: 'Your draft goes back to the website clients see now.', confirmLabel: 'Discard changes', danger: true }))) return
    const { data, error } = await sb.rpc('booking_site_discard')
    if (error) { toast.error(siteErrorMessage(error.message)); return }
    savedRef.current = stable(data ?? {}); setConfig((data ?? {}) as SiteConfig); setSave('saved')
  }
  async function resetAll() {
    if (!(await askConfirm({ title: 'Start again from the default design?', body: 'Your draft is cleared (pictures, text and colours). The live website doesn’t change until you publish.', confirmLabel: 'Reset draft', danger: true }))) return
    const { error } = await sb.rpc('booking_site_reset')
    if (error) { toast.error(siteErrorMessage(error.message)); return }
    savedRef.current = stable({}); setConfig({}); setSave('saved')
    toast.success('Draft reset to the default design')
  }

  if (loading) return <div className="flex h-[calc(100vh-3.5rem)] items-center justify-center"><Loader2 className="h-6 w-6 animate-spin text-primary" /></div>
  if (loadError || !meta) return (
    <div className="mx-auto max-w-lg px-6 py-20 text-center">
      <AlertTriangle className="mx-auto h-8 w-8 text-amber-500" />
      <p className="mt-3 font-semibold text-gray-900 dark:text-white">The booking website couldn’t be opened</p>
      <p className="mt-1 text-sm text-gray-500">{loadError}</p>
    </div>
  )

  const link = `${typeof window !== 'undefined' ? window.location.origin : 'https://snip-force.com'}/book/${meta.slug ?? ''}`

  return (
    <div className="flex h-[calc(100vh-3.5rem)] flex-col bg-[#f4f4f8] dark:bg-[#0d0c18]">
      {/* top bar */}
      <div className="flex flex-wrap items-center gap-3 border-b border-gray-200 bg-white px-4 py-2.5 dark:border-white/10 dark:bg-[#141327]">
        <div className="min-w-0">
          <h1 className="flex items-center gap-2 text-[15px] font-semibold text-gray-900 dark:text-white"><Globe className="h-4 w-4 text-primary" />Booking website</h1>
          <p className="text-[12px] text-gray-500 dark:text-white/50">
            {save === 'saving' ? 'Saving draft…' : save === 'error' ? <span className="text-red-600">Draft not saved</span> : 'Draft saved'}
            {' · '}
            {neverPublished ? 'Not published yet — clients see the default design' : unpublished ? <span className="font-medium text-amber-600">Unpublished changes</span> : <span className="text-emerald-600">Live is up to date</span>}
          </p>
        </div>
        <div className="mx-auto hidden items-center rounded-lg bg-gray-100 p-1 sm:flex dark:bg-white/5" role="group" aria-label="Preview size">
          {([['desktop', Monitor, 'Desktop'], ['mobile', Smartphone, 'Mobile']] as const).map(([k, I, l]) => (
            <button key={k} type="button" onClick={() => setDevice(k)} aria-pressed={device === k}
              className={cn('inline-flex h-8 items-center gap-1.5 rounded-md px-3 text-[13px] font-medium', device === k ? 'bg-white text-gray-900 shadow-sm dark:bg-white/15 dark:text-white' : 'text-gray-500 dark:text-white/55')}><I className="h-4 w-4" />{l}</button>
          ))}
        </div>
        <div className="ml-auto flex items-center gap-2">
          <a href="/booking-preview" target="_blank" rel="noreferrer" className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-gray-200 px-3 text-[13px] font-medium text-gray-700 sm:hidden dark:border-white/10 dark:text-white/80"><Eye className="h-4 w-4" />Preview</a>
          {meta.slug && meta.enabled && <a href={`/book/${meta.slug}`} target="_blank" rel="noreferrer" className="hidden h-9 items-center gap-1.5 rounded-lg px-3 text-[13px] font-medium text-gray-600 hover:bg-gray-100 md:inline-flex dark:text-white/70 dark:hover:bg-white/5"><ExternalLink className="h-4 w-4" />View live</a>}
          {unpublished && !neverPublished && <button type="button" onClick={discard} className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-gray-200 px-3 text-[13px] font-medium text-gray-700 hover:bg-gray-50 dark:border-white/10 dark:text-white/80"><Undo2 className="h-4 w-4" /><span className="hidden sm:inline">Discard</span></button>}
          <button type="button" onClick={publish} disabled={publishing || save === 'saving' || (!unpublished && !neverPublished)}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-primary px-4 text-[13px] font-semibold text-white shadow-sm hover:bg-primary/90 disabled:opacity-50">
            {publishing ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />}{neverPublished ? 'Publish website' : unpublished ? 'Publish changes' : 'Published'}
          </button>
        </div>
      </div>

      {!meta.enabled && (
        <div className="flex items-center gap-2 border-b border-amber-200 bg-amber-50 px-4 py-2 text-[13px] text-amber-900">
          <AlertTriangle className="h-4 w-4 shrink-0" />Online booking is switched off, so clients can’t open your website yet. <Link href="/settings/booking" className="font-semibold underline">Turn it on</Link>
        </div>
      )}

      <div className="flex min-h-0 flex-1">
        {/* tab rail */}
        <nav className="flex w-[68px] shrink-0 flex-col gap-0.5 overflow-y-auto border-r border-gray-200 bg-white py-2 dark:border-white/10 dark:bg-[#141327]" aria-label="Customise">
          {TABS.map(({ key, label, icon: I }) => (
            <button key={key} type="button" onClick={() => setTab(key)} aria-current={tab === key}
              className={cn('mx-1.5 flex flex-col items-center gap-1 rounded-lg py-2 text-[10.5px] font-medium transition', tab === key ? 'bg-primary/10 text-primary' : 'text-gray-500 hover:bg-gray-50 hover:text-gray-900 dark:text-white/50 dark:hover:bg-white/5')}>
              <I className="h-[18px] w-[18px]" />{label}
            </button>
          ))}
        </nav>

        {/* panel */}
        <aside data-panel="site" className="w-full shrink-0 overflow-y-auto border-r border-gray-200 bg-white sm:w-[340px] dark:border-white/10 dark:bg-[#17162b]">
          {tab === 'theme' && (
            <>
              <Group title="Start from a style">
                <div className="grid grid-cols-2 gap-2.5">
                  {PRESET_KEYS.map((k) => {
                    const p = PRESETS[k]; const pal = p.theme === 'dark' ? p.dark : p.light
                    const on = site.preset === k
                    return (
                      <button key={k} type="button" aria-pressed={on}
                        onClick={async () => {
                          if (on) return
                          const custom = !!(config.colors && Object.keys(config.colors).length) || !!config.typography || !!config.style
                          if (custom && !(await askConfirm({ title: `Switch to ${p.label}?`, body: 'Your colour, font and style changes are replaced by this style. Your text, pictures and contact details stay.', confirmLabel: `Use ${p.label}` }))) return
                          setConfig((c) => applyPreset(c, k))
                        }}
                        className={cn('overflow-hidden rounded-xl border text-left transition', on ? 'border-primary ring-2 ring-primary/25' : 'border-gray-200 hover:border-gray-300 dark:border-white/10')}>
                        <div className="relative h-20 p-2.5" style={{ background: pal.background }}>
                          <span className="block text-[17px] leading-none" style={{ fontFamily: FONTS[p.typography.heading].family, color: pal.text, fontWeight: p.typography.headingWeight, textTransform: p.typography.uppercase ? 'uppercase' : 'none', letterSpacing: p.typography.uppercase ? '0.08em' : undefined }}>Aa</span>
                          <span className="mt-2 block h-1.5 w-12 rounded-full" style={{ background: pal.muted, opacity: 0.5 }} />
                          <span className="absolute bottom-2.5 left-2.5 inline-block h-4 w-14" style={{ background: pal.primary, borderRadius: p.style.button === 'pill' ? 999 : p.style.radius / 2 }} />
                          <span className="absolute bottom-2.5 right-2.5 flex gap-1">{[pal.secondary, pal.accent].map((x) => <span key={x} className="h-3.5 w-3.5 rounded-full ring-1 ring-black/10" style={{ background: x }} />)}</span>
                          {on && <span className="absolute right-2 top-2 flex h-5 w-5 items-center justify-center rounded-full bg-primary text-white"><Check className="h-3 w-3" /></span>}
                        </div>
                        <div className="px-2.5 py-2"><p className="text-[13px] font-semibold text-gray-900 dark:text-white">{p.label}</p><p className="truncate text-[11px] text-gray-500 dark:text-white/50">{p.blurb}</p></div>
                      </button>
                    )
                  })}
                </div>
              </Group>
              <Group title="Theme">
                <Seg value={site.theme} options={[{ v: 'light', label: 'Light' }, { v: 'dark', label: 'Dark' }]}
                  onChange={(v) => set((c) => { const colors = { ...(c.colors ?? {}) }; for (const k of ['background', 'surface', 'text', 'muted'] as const) delete colors[k]; return { ...c, theme: v, colors } })} />
                <p className="text-[12px] text-gray-500 dark:text-white/45">Background, card and text colours follow the theme. Your brand colours stay.</p>
              </Group>
              <Group title="Start over">
                <button type="button" onClick={resetAll} className="inline-flex items-center gap-1.5 text-[13px] font-medium text-red-600 hover:underline"><RotateCcw className="h-4 w-4" />Reset draft to the default design</button>
              </Group>
            </>
          )}

          {tab === 'brand' && (
            <>
              <Group title="Logo & name">
                <ImageField label="Logo" hint="PNG with a transparent background looks best." aspect="logo" maxSide={800} ownerId={ownerId} kind="logo"
                  value={config.content?.logo ?? null} onChange={(u) => replaceImage('logo', u)} onError={(m) => toast.error(m)} />
                {!config.content?.logo && meta.logo && <p className="-mt-2 text-[12px] text-gray-500">Using the logo from Settings until you upload one here.</p>}
                <div><Label count={[(config.content?.name ?? '').length, 80]}>Salon name</Label>
                  <input className={field} maxLength={80} placeholder={meta.name} value={config.content?.name ?? ''} onChange={(e) => setContent('name', e.target.value)} /></div>
                <div><Label count={[(config.content?.tagline ?? '').length, 140]}>Tagline</Label>
                  <input className={field} maxLength={140} placeholder="e.g. Hair, skin and nails in the heart of Gulberg" value={config.content?.tagline ?? ''} onChange={(e) => setContent('tagline', e.target.value)} /></div>
              </Group>
              <Group title="Buttons & notices">
                <div><Label count={[(config.content?.cta ?? '').length, 30]}>Booking button text</Label>
                  <input className={field} maxLength={30} placeholder="Book now" value={config.content?.cta ?? ''} onChange={(e) => setContent('cta', e.target.value)} /></div>
                <div><Label hint="(optional)" count={[(config.content?.announcement ?? '').length, 160]}>Announcement bar</Label>
                  <input className={field} maxLength={160} placeholder="e.g. 20% off facials this week" value={config.content?.announcement ?? ''} onChange={(e) => setContent('announcement', e.target.value)} /></div>
              </Group>
            </>
          )}

          {tab === 'colors' && (
            <>
              <Group title="Brand colours" action={config.colors && Object.keys(config.colors).length ? <button type="button" className="text-[12px] font-medium text-primary hover:underline" onClick={() => set((c) => ({ ...c, colors: undefined }))}>Reset colours</button> : undefined}>
                {([['primary', 'Primary', 'Buttons, links and highlights'], ['secondary', 'Secondary', 'Soft backgrounds'], ['accent', 'Accent', 'Small details']] as const).map(([k, l, h]) => (
                  <ColorRow key={k} label={l} hint={h} value={site.colors[k]} custom={!!config.colors?.[k]} onChange={(v) => setColor(k, v)} />
                ))}
              </Group>
              <Group title="Page & text">
                {([['background', 'Background'], ['surface', 'Cards'], ['text', 'Text'], ['muted', 'Secondary text']] as const).map(([k, l]) => (
                  <ColorRow key={k} label={l} value={site.colors[k]} custom={!!config.colors?.[k]} onChange={(v) => setColor(k, v)} />
                ))}
              </Group>
              <Group title="Buttons">
                <ColorRow label="Button colour" hint="Same as primary unless you change it" value={site.colors.button} custom={!!config.colors?.button} onChange={(v) => setColor('button', v)} />
                <ColorRow label="Button text" hint="Black or white is picked for you" value={site.colors.buttonText} custom={!!config.colors?.buttonText} onChange={(v) => setColor('buttonText', v)} />
              </Group>
              {warnings.length > 0 && (
                <div className="mx-5 mb-5 space-y-1 rounded-lg border border-amber-200 bg-amber-50 p-3 text-[12.5px] text-amber-900">
                  {warnings.map((w) => <p key={w} className="flex gap-1.5"><AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />{w}</p>)}
                </div>
              )}
            </>
          )}

          {tab === 'type' && (
            <>
              <Group title="Typefaces">
                <FontPicker label="Headings" value={site.typography.heading} onChange={(v) => setTypo({ heading: v })} />
                <FontPicker label="Body text" value={site.typography.body} onChange={(v) => setTypo({ body: v })} />
              </Group>
              <Group title="Style">
                <div><Label>Text size</Label><Seg value={site.typography.scale} options={[{ v: 'compact', label: 'Compact' }, { v: 'regular', label: 'Regular' }, { v: 'large', label: 'Large' }]} onChange={(v) => setTypo({ scale: v })} /></div>
                <div><Label>Heading weight <span className="ml-1 tabular-nums text-gray-400">{site.typography.headingWeight}</span></Label>
                  <input type="range" min={300} max={800} step={100} value={site.typography.headingWeight} onChange={(e) => setTypo({ headingWeight: Number(e.target.value) })} className="w-full accent-[var(--primary)]" /></div>
                <label className="flex items-center justify-between gap-3 text-[13px] font-medium text-gray-800 dark:text-white/85">Capital-letter headings<Switch checked={site.typography.uppercase} onCheckedChange={(v) => setTypo({ uppercase: v })} /></label>
              </Group>
            </>
          )}

          {tab === 'layout' && (
            <>
              <Group title="Top of the page">
                <div className="grid grid-cols-2 gap-2">
                  {([['split', 'Split'], ['centered', 'Centred'], ['banner', 'Full banner'], ['minimal', 'Minimal']] as const).map(([k, l]) => (
                    <button key={k} type="button" aria-pressed={site.layout.hero === k} onClick={() => setLayout({ hero: k })}
                      className={cn('rounded-xl border p-2 text-left transition', site.layout.hero === k ? 'border-primary ring-2 ring-primary/20' : 'border-gray-200 hover:border-gray-300 dark:border-white/10')}>
                      <HeroThumb kind={k} />
                      <span className="mt-1.5 block text-[12.5px] font-medium text-gray-800 dark:text-white/85">{l}</span>
                    </button>
                  ))}
                </div>
                {site.layout.hero === 'banner' && (
                  <div><Label>Picture darkening <span className="ml-1 tabular-nums text-gray-400">{site.layout.overlay}%</span></Label>
                    <input type="range" min={0} max={85} value={site.layout.overlay} onChange={(e) => setLayout({ overlay: Number(e.target.value) })} className="w-full accent-[var(--primary)]" /></div>
                )}
              </Group>
              <Group title="Sections" action={<span className="text-[11px] text-gray-400">Show, hide and reorder</span>}>
                <ul className="space-y-1.5">
                  {site.layout.sections.map((s, i, all) => (
                    <li key={s.key} className={cn('flex items-center gap-2 rounded-lg border px-2.5 py-2', s.on ? 'border-gray-200 bg-white dark:border-white/10 dark:bg-white/5' : 'border-dashed border-gray-200 bg-gray-50 opacity-70 dark:border-white/10 dark:bg-transparent')}>
                      <div className="min-w-0 flex-1"><p className="text-[13px] font-medium text-gray-900 dark:text-white">{SECTIONS[s.key].label}</p><p className="truncate text-[11px] text-gray-500 dark:text-white/45">{SECTIONS[s.key].hint}</p></div>
                      <button type="button" aria-label={`Move ${SECTIONS[s.key].label} up`} disabled={i === 0} onClick={() => setLayout({ sections: move(all, i, -1) })} className="rounded p-1 text-gray-400 hover:bg-gray-100 hover:text-gray-800 disabled:opacity-30 dark:hover:bg-white/10"><ArrowUp className="h-4 w-4" /></button>
                      <button type="button" aria-label={`Move ${SECTIONS[s.key].label} down`} disabled={i === all.length - 1} onClick={() => setLayout({ sections: move(all, i, 1) })} className="rounded p-1 text-gray-400 hover:bg-gray-100 hover:text-gray-800 disabled:opacity-30 dark:hover:bg-white/10"><ArrowDown className="h-4 w-4" /></button>
                      <button type="button" aria-label={s.on ? `Hide ${SECTIONS[s.key].label}` : `Show ${SECTIONS[s.key].label}`} disabled={s.key === 'booking'} title={s.key === 'booking' ? 'Booking always stays on the page' : undefined}
                        onClick={() => setLayout({ sections: all.map((x) => (x.key === s.key ? { ...x, on: !x.on } : x)) })} className="rounded p-1 text-gray-400 hover:bg-gray-100 hover:text-gray-800 disabled:opacity-30 dark:hover:bg-white/10">{s.on ? <Eye className="h-4 w-4" /> : <EyeOff className="h-4 w-4" />}</button>
                    </li>
                  ))}
                </ul>
                <p className="text-[12px] text-gray-500 dark:text-white/45">Empty sections (no photos, no offers…) are hidden automatically.</p>
              </Group>
              <Group title="Shapes">
                <div><Label>Corner rounding <span className="ml-1 tabular-nums text-gray-400">{site.style.radius}px</span></Label>
                  <input type="range" min={0} max={28} value={site.style.radius} onChange={(e) => setStyle({ radius: Number(e.target.value) })} className="w-full accent-[var(--primary)]" /></div>
                <div><Label>Cards</Label><Seg value={site.style.card} options={[{ v: 'flat', label: 'Flat' }, { v: 'bordered', label: 'Outline' }, { v: 'shadow', label: 'Shadow' }, { v: 'outline-bold', label: 'Bold' }]} onChange={(v) => setStyle({ card: v })} /></div>
                <div><Label>Buttons</Label><Seg value={site.style.button} options={[{ v: 'solid', label: 'Solid' }, { v: 'outline', label: 'Outline' }, { v: 'pill', label: 'Pill' }]} onChange={(v) => setStyle({ button: v })} /></div>
                <div><Label>Pictures</Label><Seg value={site.style.image} options={[{ v: 'rounded', label: 'Rounded' }, { v: 'square', label: 'Square' }, { v: 'arch', label: 'Arch' }]} onChange={(v) => setStyle({ image: v })} /></div>
                <div><Label>Gallery</Label><Seg value={site.layout.gallery} options={[{ v: 'grid', label: 'Grid' }, { v: 'mosaic', label: 'Mosaic' }, { v: 'strip', label: 'Slider' }]} onChange={(v) => setLayout({ gallery: v })} /></div>
              </Group>
            </>
          )}

          {tab === 'content' && (
            <>
              <Group title="Main picture">
                <ImageField label="Banner / hero picture" hint="Wide photos work best (at least 1600 px across)." ownerId={ownerId} kind="hero"
                  value={config.content?.hero ?? null} onChange={(u) => replaceImage('hero', u)} onError={(m) => toast.error(m)} />
              </Group>
              <Group title="About">
                <div><Label count={[(config.content?.about ?? '').length, 2000]}>Your story</Label>
                  <textarea className={area} rows={6} maxLength={2000} placeholder="Who you are, what you're known for, what clients can expect…" value={config.content?.about ?? ''} onChange={(e) => setContent('about', e.target.value)} /></div>
                <div>
                  <Label hint="(up to 4)">Highlights</Label>
                  <div className="space-y-2">
                    {[0, 1, 2, 3].map((i) => (
                      <input key={i} className={field} maxLength={60} placeholder={['e.g. Organic products', 'e.g. Women-only floor', 'e.g. 10+ years experience', 'e.g. Free parking'][i]}
                        value={config.content?.highlights?.[i] ?? ''} onChange={(e) => { const h = [...(config.content?.highlights ?? [])]; h[i] = e.target.value; setContent('highlights', h) }} />
                    ))}
                  </div>
                </div>
              </Group>
              <GalleryEditor ownerId={ownerId} gallery={config.content?.gallery ?? []} keep={keepUrls()} onChange={(g) => setContent('gallery', g)} />
            </>
          )}

          {tab === 'contact' && (
            <>
              <Group title="Get in touch">
                <div><Label hint="(shown on the page)">Phone</Label><input className={field} inputMode="tel" placeholder={meta.phone ?? '0300 1234567'} value={config.contact?.phone ?? ''} onChange={(e) => setContact('phone', e.target.value)} /></div>
                <div><Label>WhatsApp number</Label><input className={field} inputMode="tel" placeholder="0300 1234567" value={config.contact?.whatsapp ?? ''} onChange={(e) => setContact('whatsapp', e.target.value)} /></div>
                <div><Label>Email</Label><input className={field} type="email" placeholder="hello@yoursalon.com" value={config.contact?.email ?? ''} onChange={(e) => setContact('email', e.target.value)} /></div>
                <div><Label>Address</Label><textarea className={area} rows={2} maxLength={300} placeholder={meta.address ?? 'Street, area, city'} value={config.contact?.address ?? ''} onChange={(e) => setContact('address', e.target.value)} /></div>
                <div><Label hint="(Google Maps link, optional)">Map link</Label><input className={field} placeholder="https://maps.app.goo.gl/…" value={config.contact?.map ?? ''} onChange={(e) => setContact('map', e.target.value)} /></div>
              </Group>
              <Group title="Social links">
                {([['instagram', 'Instagram', 'https://instagram.com/yoursalon'], ['facebook', 'Facebook', 'https://facebook.com/yoursalon'], ['tiktok', 'TikTok', 'https://tiktok.com/@yoursalon'], ['youtube', 'YouTube', 'https://youtube.com/@yoursalon'], ['website', 'Website', 'https://yoursalon.com']] as const).map(([k, l, ph]) => {
                  const v = config.contact?.[k] ?? ''
                  const bad = v && !/^https:\/\/[^\s"'<>\\]+$/.test(v)
                  return (
                    <div key={k}><Label>{l}</Label><input className={cn(field, bad && 'border-red-400')} placeholder={ph} value={v} onChange={(e) => setContact(k, e.target.value.trim())} />
                      {bad && <p className="mt-1 text-[12px] text-red-600">Start with https://</p>}</div>
                  )
                })}
              </Group>
            </>
          )}

          {tab === 'share' && <SharePanel meta={meta} link={link} name={site.content.name} onSlug={(slug) => setMeta((m) => (m ? { ...m, slug } : m))} />}

          {tab === 'seo' && (
            <Group title="How you appear on Google">
              <div><Label count={[(config.seo?.title ?? '').length, 70]}>Page title</Label>
                <input className={field} maxLength={70} placeholder={site.seo.title} value={config.seo?.title ?? ''} onChange={(e) => set((c) => ({ ...c, seo: { ...(c.seo ?? {}), title: e.target.value } }))} /></div>
              <div><Label count={[(config.seo?.description ?? '').length, 200]}>Description</Label>
                <textarea className={area} rows={3} maxLength={200} placeholder={site.seo.description} value={config.seo?.description ?? ''} onChange={(e) => set((c) => ({ ...c, seo: { ...(c.seo ?? {}), description: e.target.value } }))} /></div>
              <div className="rounded-xl border border-gray-200 bg-white p-4 dark:border-white/10 dark:bg-white/5">
                <p className="truncate text-[12px] text-gray-500">{link.replace(/^https?:\/\//, '')}</p>
                <p className="mt-0.5 truncate text-[17px] text-[#1a0dab] dark:text-[#8ab4f8]">{site.seo.title}</p>
                <p className="mt-0.5 line-clamp-2 text-[13px] text-gray-600 dark:text-white/60">{site.seo.description}</p>
              </div>
              <p className="text-[12px] text-gray-500 dark:text-white/45">Your page also tells search engines your address, opening hours and booking link, and shows your banner picture when shared on WhatsApp or Facebook.</p>
            </Group>
          )}
        </aside>

        {/* live preview */}
        <div className="relative hidden min-w-0 flex-1 sm:block">
          <PreviewFrame device={device} frameRef={frame} />
        </div>
      </div>
    </div>
  )
}

function move<T>(list: T[], i: number, d: number): T[] {
  const out = [...list]; const j = i + d
  if (j < 0 || j >= out.length) return out
  ;[out[i], out[j]] = [out[j], out[i]]
  return out
}

function ColorRow({ label, hint, value, custom, onChange }: { label: string; hint?: string; value: string; custom: boolean; onChange: (v: string | undefined) => void }) {
  const [text, setText] = useState(value)
  useEffect(() => setText(value), [value])
  return (
    <div className="flex items-center gap-3">
      <label className="relative h-9 w-9 shrink-0 cursor-pointer overflow-hidden rounded-lg ring-1 ring-black/10" style={{ background: value }}>
        <input type="color" value={value} onChange={(e) => onChange(e.target.value)} className="absolute inset-0 cursor-pointer opacity-0" aria-label={label} />
      </label>
      <div className="min-w-0 flex-1">
        <p className="text-[13px] font-medium text-gray-800 dark:text-white/85">{label}</p>
        {hint && <p className="truncate text-[11px] text-gray-500 dark:text-white/45">{hint}</p>}
      </div>
      <input value={text} onChange={(e) => { setText(e.target.value); if (/^#[0-9a-fA-F]{6}$/.test(e.target.value)) onChange(e.target.value.toLowerCase()) }}
        className="h-8 w-[84px] rounded-md border border-gray-200 bg-white px-2 font-mono text-[12px] uppercase text-gray-800 outline-none focus:border-primary dark:border-white/10 dark:bg-white/5 dark:text-white" aria-label={`${label} hex code`} />
      {custom && <button type="button" onClick={() => onChange(undefined)} aria-label={`Reset ${label}`} title="Back to the style’s colour" className="rounded p-1 text-gray-400 hover:bg-gray-100 hover:text-gray-700 dark:hover:bg-white/10"><RotateCcw className="h-3.5 w-3.5" /></button>}
    </div>
  )
}

function FontPicker({ label, value, onChange }: { label: string; value: FontKey; onChange: (v: FontKey) => void }) {
  const keys = Object.keys(FONTS) as FontKey[]
  return (
    <div>
      <Label>{label}</Label>
      <div className="grid max-h-56 grid-cols-2 gap-1.5 overflow-y-auto pr-1">
        {keys.map((k) => (
          <button key={k} type="button" onClick={() => onChange(k)} aria-pressed={value === k}
            className={cn('rounded-lg border px-2.5 py-2 text-left transition', value === k ? 'border-primary bg-primary/5 ring-1 ring-primary/30' : 'border-gray-200 hover:border-gray-300 dark:border-white/10')}>
            <span className="block truncate text-[16px] leading-tight text-gray-900 dark:text-white" style={{ fontFamily: FONTS[k].family }}>{FONTS[k].label}</span>
            <span className="text-[10.5px] text-gray-400">{FONTS[k].kind === 'serif' ? 'Serif' : 'Sans'}</span>
          </button>
        ))}
      </div>
    </div>
  )
}

function HeroThumb({ kind }: { kind: 'split' | 'centered' | 'banner' | 'minimal' }) {
  const bar = (w: string, c = 'bg-gray-300') => <span className={cn('block h-1.5 rounded-full', c)} style={{ width: w }} />
  return (
    <div className="flex aspect-[16/10] w-full overflow-hidden rounded-md bg-gray-100 p-1.5 dark:bg-white/5">
      {kind === 'split' && <div className="flex w-full gap-1.5"><div className="flex flex-1 flex-col justify-center gap-1">{bar('80%', 'bg-gray-500')}{bar('60%')}<span className="mt-1 block h-2 w-8 rounded-sm bg-primary" /></div><div className="flex-1 rounded bg-gradient-to-br from-primary/40 to-primary/15" /></div>}
      {kind === 'centered' && <div className="flex w-full flex-col items-center gap-1 pt-1">{bar('55%', 'bg-gray-500')}{bar('35%')}<span className="block h-2 w-8 rounded-sm bg-primary" /><div className="mt-auto h-1/3 w-full rounded bg-gradient-to-r from-primary/40 to-primary/15" /></div>}
      {kind === 'banner' && <div className="flex w-full flex-col justify-end gap-1 rounded bg-gradient-to-br from-gray-700 to-gray-500 p-1.5">{bar('60%', 'bg-white')}{bar('40%', 'bg-white/60')}<span className="block h-2 w-8 rounded-sm bg-primary" /></div>}
      {kind === 'minimal' && <div className="flex w-full flex-col justify-center gap-1.5">{bar('85%', 'bg-gray-600')}{bar('70%', 'bg-gray-600')}<span className="block h-px w-full bg-gray-300" />{bar('30%')}</div>}
    </div>
  )
}

function GalleryEditor({ ownerId, gallery, keep, onChange }: { ownerId: string; gallery: { url: string; caption?: string }[]; keep: string[]; onChange: (g: { url: string; caption?: string }[]) => void }) {
  const input = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(0)
  async function add(files: FileList | null) {
    if (!files?.length) return
    const room = 12 - gallery.length
    const list = Array.from(files).slice(0, room)
    if (files.length > room) toast.error(`You can show up to 12 photos — ${room} more fit.`)
    setBusy(list.length)
    const added: { url: string }[] = []
    for (const f of list) {
      try { added.push({ url: await uploadSiteImage(ownerId, 'gallery', f, 1800) }) } catch (e) { toast.error((e as Error).message) }
      setBusy((n) => n - 1)
    }
    if (added.length) onChange([...gallery, ...added])
  }
  return (
    <Group title={`Gallery · ${gallery.length}/12`} action={gallery.length < 12 ? <button type="button" onClick={() => input.current?.click()} className="inline-flex items-center gap-1 text-[12px] font-semibold text-primary hover:underline"><Plus className="h-3.5 w-3.5" />Add photos</button> : undefined}>
      {gallery.length === 0 && !busy ? (
        <button type="button" onClick={() => input.current?.click()} className="flex w-full flex-col items-center gap-1 rounded-xl border border-dashed border-gray-300 bg-gray-50 py-8 text-gray-500 hover:text-gray-800 dark:border-white/15 dark:bg-white/5">
          <ImageIcon className="h-5 w-5" /><span className="text-xs font-medium">Add photos of your salon and your work</span><span className="text-[11px] text-gray-400">JPG, PNG or WebP · up to 5 MB each</span>
        </button>
      ) : (
        <ul className="space-y-2">
          {gallery.map((g, i) => (
            <li key={g.url} className="flex items-center gap-2.5 rounded-lg border border-gray-200 p-1.5 dark:border-white/10">
              <img src={g.url} alt="" className="h-14 w-14 shrink-0 rounded-md object-cover" />
              <input className="h-8 min-w-0 flex-1 rounded-md border border-transparent bg-transparent px-2 text-[13px] text-gray-800 outline-none hover:border-gray-200 focus:border-primary dark:text-white" maxLength={120} placeholder="Caption (optional)"
                value={g.caption ?? ''} onChange={(e) => onChange(gallery.map((x, j) => (j === i ? { ...x, caption: e.target.value } : x)))} />
              <div className="flex flex-col">
                <button type="button" aria-label="Move photo up" disabled={i === 0} onClick={() => onChange(move(gallery, i, -1))} className="rounded p-0.5 text-gray-400 hover:text-gray-800 disabled:opacity-30"><ArrowUp className="h-3.5 w-3.5" /></button>
                <button type="button" aria-label="Move photo down" disabled={i === gallery.length - 1} onClick={() => onChange(move(gallery, i, 1))} className="rounded p-0.5 text-gray-400 hover:text-gray-800 disabled:opacity-30"><ArrowDown className="h-3.5 w-3.5" /></button>
              </div>
              <button type="button" aria-label="Remove photo" onClick={() => { removeSiteImage(g.url, keep); onChange(gallery.filter((_, j) => j !== i)) }} className="rounded p-1.5 text-gray-400 hover:bg-red-50 hover:text-red-600"><Trash2 className="h-4 w-4" /></button>
            </li>
          ))}
          {Array.from({ length: busy }).map((_, i) => <li key={`b${i}`} className="flex h-[70px] items-center justify-center rounded-lg border border-dashed border-gray-200"><Loader2 className="h-4 w-4 animate-spin text-primary" /></li>)}
        </ul>
      )}
      <p className="text-[12px] text-gray-500 dark:text-white/45">The first photo also appears next to your About text.</p>
      <input ref={input} type="file" multiple accept="image/jpeg,image/png,image/webp" className="hidden" onChange={(e) => { void add(e.target.files); e.target.value = '' }} />
    </Group>
  )
}

function SharePanel({ meta, link, name, onSlug }: { meta: Meta; link: string; name: string; onSlug: (s: string) => void }) {
  const sb = useMemo(() => createClient(), [])
  const askConfirm = useConfirm()
  const [slug, setSlug] = useState(meta.slug ?? slugify(name))
  const [status, setStatus] = useState<'yours' | 'available' | 'taken' | 'reserved' | 'invalid' | 'checking' | null>(meta.slug ? 'yours' : null)
  const [saving, setSaving] = useState(false)
  const [copied, setCopied] = useState(false)
  const qrWrap = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!slug) { setStatus('invalid'); return }
    if (!isValidSlug(slug)) { setStatus(/^[a-z0-9-]+$/.test(slug) && slug.length >= 3 ? 'reserved' : 'invalid'); return }
    setStatus('checking')
    const t = setTimeout(async () => {
      const { data, error } = await sb.rpc('booking_slug_status', { p_slug: slug })
      setStatus(error ? null : (data as 'yours' | 'available' | 'taken' | 'reserved' | 'invalid'))
    }, 350)
    return () => clearTimeout(t)
  }, [slug, sb])

  async function saveSlug() {
    if (meta.slug && !(await askConfirm({ title: 'Change your booking link?', body: <>Your old link <b>/book/{meta.slug}</b> keeps working and sends clients to the new one. Update the link on your social profiles and printed QR codes when you can.</>, confirmLabel: 'Change link' }))) return
    setSaving(true)
    const { data, error } = await sb.rpc('booking_set_slug', { p_slug: slug })
    setSaving(false)
    if (error) { toast.error(siteErrorMessage(error.message)); return }
    onSlug(data as string); setStatus('yours'); toast.success('Booking link updated')
  }

  const shareText = `Book your next appointment at ${name}: ${link}`
  const copy = async () => { try { await navigator.clipboard.writeText(link); setCopied(true); setTimeout(() => setCopied(false), 1500) } catch { toast.error('Couldn’t copy — select the link and copy it.') } }

  function downloadQr(kind: 'png' | 'svg') {
    const svg = qrWrap.current?.querySelector('svg')
    if (!svg) return
    const xml = new XMLSerializer().serializeToString(svg)
    const file = `${(meta.slug ?? 'booking').replace(/[^a-z0-9-]/g, '')}-qr`
    if (kind === 'svg') {
      const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([xml], { type: 'image/svg+xml' })); a.download = `${file}.svg`; a.click(); URL.revokeObjectURL(a.href); return
    }
    const img = new window.Image()
    img.onload = () => {
      const size = 1200, c = document.createElement('canvas'); c.width = size; c.height = size
      const ctx = c.getContext('2d')!; ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, size, size); ctx.imageSmoothingEnabled = false; ctx.drawImage(img, 0, 0, size, size)
      c.toBlob((b) => { if (!b) return; const a = document.createElement('a'); a.href = URL.createObjectURL(b); a.download = `${file}.png`; a.click(); URL.revokeObjectURL(a.href) }, 'image/png')
    }
    img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(xml)
  }

  const msg: Record<string, React.ReactNode> = {
    yours: <span className="text-emerald-600">This is your current link</span>,
    available: <span className="text-emerald-600">Available</span>,
    taken: <span className="text-red-600">Already taken — try another</span>,
    reserved: <span className="text-red-600">Reserved word — try another</span>,
    invalid: <span className="text-red-600">3–40 lowercase letters, numbers or dashes</span>,
    checking: <span className="text-gray-400">Checking…</span>,
  }

  return (
    <>
      <Group title="Your booking link">
        <div>
          <div className="flex items-center overflow-hidden rounded-lg border border-gray-200 bg-gray-50 focus-within:border-primary focus-within:ring-3 focus-within:ring-primary/15 dark:border-white/10 dark:bg-white/5">
            <span className="shrink-0 pl-3 text-[13px] text-gray-500">/book/</span>
            <input value={slug} onChange={(e) => setSlug(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 40))} aria-label="Link name"
              className="h-10 min-w-0 flex-1 bg-transparent pr-3 text-sm font-medium text-gray-900 outline-none dark:text-white" />
          </div>
          <p className="mt-1.5 text-[12px]">{status && msg[status]}</p>
        </div>
        {status === 'available' && <button type="button" onClick={saveSlug} disabled={saving} className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-primary px-4 text-[13px] font-semibold text-white disabled:opacity-50">{saving && <Loader2 className="h-4 w-4 animate-spin" />}{meta.slug ? 'Change link' : 'Save link'}</button>}
        {meta.slug && (
          <div className="flex gap-2">
            <button type="button" onClick={copy} className="inline-flex h-9 flex-1 items-center justify-center gap-1.5 rounded-lg border border-gray-200 text-[13px] font-medium text-gray-800 hover:bg-gray-50 dark:border-white/10 dark:text-white">{copied ? <Check className="h-4 w-4 text-emerald-600" /> : <Copy className="h-4 w-4" />}{copied ? 'Copied' : 'Copy link'}</button>
            <a href={`/book/${meta.slug}`} target="_blank" rel="noreferrer" className="inline-flex h-9 flex-1 items-center justify-center gap-1.5 rounded-lg border border-gray-200 text-[13px] font-medium text-gray-800 hover:bg-gray-50 dark:border-white/10 dark:text-white"><ExternalLink className="h-4 w-4" />Open</a>
          </div>
        )}
      </Group>
      {meta.slug && (
        <>
          <Group title="QR code">
            <div className="flex items-center gap-4">
              <div ref={qrWrap} className="rounded-xl border border-gray-200 bg-white p-2"><QrCode value={link} size={120} label={`QR code for ${link}`} /></div>
              <div className="space-y-2">
                <p className="text-[12px] text-gray-500 dark:text-white/50">Print it at reception, on cards or on your mirror.</p>
                <div className="flex gap-2">
                  <button type="button" onClick={() => downloadQr('png')} className="inline-flex h-8 items-center gap-1 rounded-lg border border-gray-200 px-2.5 text-[12px] font-medium text-gray-800 hover:bg-gray-50 dark:border-white/10 dark:text-white"><Download className="h-3.5 w-3.5" />PNG</button>
                  <button type="button" onClick={() => downloadQr('svg')} className="inline-flex h-8 items-center gap-1 rounded-lg border border-gray-200 px-2.5 text-[12px] font-medium text-gray-800 hover:bg-gray-50 dark:border-white/10 dark:text-white"><Download className="h-3.5 w-3.5" />SVG</button>
                </div>
              </div>
            </div>
          </Group>
          <Group title="Share">
            <div className="grid grid-cols-2 gap-2">
              <a href={`https://wa.me/?text=${encodeURIComponent(shareText)}`} target="_blank" rel="noopener noreferrer" className="inline-flex h-9 items-center justify-center rounded-lg bg-[#25D366] text-[13px] font-semibold text-white hover:brightness-95">WhatsApp</a>
              <a href={`https://www.facebook.com/sharer/sharer.php?u=${encodeURIComponent(link)}`} target="_blank" rel="noopener noreferrer" className="inline-flex h-9 items-center justify-center rounded-lg bg-[#1877F2] text-[13px] font-semibold text-white hover:brightness-95">Facebook</a>
              <a href={`https://twitter.com/intent/tweet?text=${encodeURIComponent(shareText)}`} target="_blank" rel="noopener noreferrer" className="inline-flex h-9 items-center justify-center rounded-lg bg-gray-900 text-[13px] font-semibold text-white hover:bg-black">X</a>
              <button type="button" onClick={() => { if (navigator.share) navigator.share({ title: name, text: `Book at ${name}`, url: link }).catch(() => {}); else void copy() }} className="inline-flex h-9 items-center justify-center gap-1.5 rounded-lg border border-gray-200 text-[13px] font-semibold text-gray-800 hover:bg-gray-50 dark:border-white/10 dark:text-white"><Share2 className="h-4 w-4" />More</button>
            </div>
            <p className="text-[12px] text-gray-500 dark:text-white/45">Tip: add the link to your Instagram bio and Google Business profile.</p>
          </Group>
        </>
      )}
    </>
  )
}

/** The real booking page in a frame: desktop is drawn at 1280 px and scaled to fit; mobile at 390 px. */
function PreviewFrame({ device, frameRef }: { device: 'desktop' | 'mobile'; frameRef: React.RefObject<HTMLIFrameElement | null> }) {
  const box = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ w: 0, h: 0 })
  useEffect(() => {
    if (!box.current) return
    const ro = new ResizeObserver(([e]) => setSize({ w: e.contentRect.width, h: e.contentRect.height }))
    ro.observe(box.current)
    return () => ro.disconnect()
  }, [])
  const desktopW = 1280
  const scale = device === 'desktop' ? Math.min(1, (size.w - 48) / desktopW) : 1
  return (
    <div ref={box} className="absolute inset-0 overflow-hidden bg-[radial-gradient(circle_at_1px_1px,#d9d8e3_1px,transparent_0)] [background-size:18px_18px] dark:bg-[radial-gradient(circle_at_1px_1px,#2a2940_1px,transparent_0)]">
      {size.w > 0 && (device === 'desktop' ? (
        <div className="absolute left-1/2 top-6 origin-top overflow-hidden rounded-xl bg-white shadow-[0_20px_60px_-20px_rgba(20,18,60,.35)] ring-1 ring-black/10"
          style={{ width: desktopW, height: (size.h - 48) / scale, transform: `translateX(-50%) scale(${scale})` }}>
          <div className="flex h-9 items-center gap-1.5 border-b border-gray-200 bg-gray-50 px-3"><span className="h-2.5 w-2.5 rounded-full bg-[#ff5f57]" /><span className="h-2.5 w-2.5 rounded-full bg-[#febc2e]" /><span className="h-2.5 w-2.5 rounded-full bg-[#28c840]" /></div>
          <iframe ref={frameRef} src="/booking-preview" title="Booking website preview (desktop)" className="h-[calc(100%-36px)] w-full border-0" />
        </div>
      ) : (
        <div className="absolute left-1/2 top-6 -translate-x-1/2 rounded-[44px] bg-[#111] p-3 shadow-[0_20px_60px_-20px_rgba(20,18,60,.45)]" style={{ height: Math.min(860, size.h - 48) }}>
          <div className="h-full w-[390px] overflow-hidden rounded-[34px] bg-white">
            <iframe ref={frameRef} src="/booking-preview" title="Booking website preview (mobile)" className="h-full w-full border-0" />
          </div>
        </div>
      ))}
    </div>
  )
}
