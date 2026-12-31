'use client'

import { useRef, useState } from 'react'
import { ImagePlus, Loader2, Trash2, Upload } from 'lucide-react'
import { createClient } from '@/lib/supabase/client'
import { cn } from '@/lib/utils'

export const SITE_BUCKET = 'booking-site'
const MAX_BYTES = 5 * 1024 * 1024
const TYPES = ['image/jpeg', 'image/png', 'image/webp']

export function imageProblem(file: File): string | null {
  if (!TYPES.includes(file.type)) return 'Use a JPG, PNG or WebP picture.'
  if (file.size > MAX_BYTES) return 'The picture is bigger than 5 MB. Please use a smaller one.'
  return null
}

/** Shrinks big photos before upload so the public page stays fast (logos keep PNG transparency). */
async function prepare(file: File, maxSide: number): Promise<Blob> {
  if (typeof createImageBitmap === 'undefined') return file
  try {
    const bmp = await createImageBitmap(file)
    const scale = Math.min(1, maxSide / Math.max(bmp.width, bmp.height))
    if (scale >= 1 && file.size < 900 * 1024) { bmp.close(); return file }
    const w = Math.round(bmp.width * scale), h = Math.round(bmp.height * scale)
    const canvas = document.createElement('canvas')
    canvas.width = w; canvas.height = h
    canvas.getContext('2d')!.drawImage(bmp, 0, 0, w, h)
    bmp.close()
    const type = file.type === 'image/png' ? 'image/png' : 'image/webp'
    const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, type, 0.86))
    return blob && blob.size < file.size ? blob : file
  } catch {
    return file
  }
}

/** Uploads a picture into the salon's own folder and returns its public address. */
export async function uploadSiteImage(ownerId: string, kind: string, file: File, maxSide = 2400): Promise<string> {
  const problem = imageProblem(file)
  if (problem) throw new Error(problem)
  const sb = createClient()
  const blob = await prepare(file, maxSide)
  const type = blob.type || file.type
  const ext = type === 'image/png' ? 'png' : type === 'image/webp' ? 'webp' : 'jpg'
  const path = `${ownerId}/${kind}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}.${ext}`
  const { error } = await sb.storage.from(SITE_BUCKET).upload(path, blob, { contentType: type, upsert: false, cacheControl: '31536000' })
  if (error) throw new Error(error.message.toLowerCase().includes('bucket') ? 'Picture storage isn’t set up yet — run the 1 Jan database update.' : 'Couldn’t upload the picture. Please try again.')
  return sb.storage.from(SITE_BUCKET).getPublicUrl(path).data.publicUrl
}

/** Deletes an uploaded picture that is no longer used anywhere (best effort). */
export function removeSiteImage(url: string | null | undefined, keep: string[] = []) {
  if (!url || keep.includes(url) || !url.includes(`/${SITE_BUCKET}/`)) return
  const path = decodeURIComponent(url.split(`/${SITE_BUCKET}/`)[1] ?? '')
  if (path) void createClient().storage.from(SITE_BUCKET).remove([path])
}

export function ImageField({ label, hint, value, onChange, ownerId, kind, aspect = 'wide', maxSide, onError }: {
  label: string; hint?: string; value: string | null | undefined; onChange: (url: string | null) => void
  ownerId: string; kind: string; aspect?: 'wide' | 'square' | 'logo'; maxSide?: number; onError: (msg: string) => void
}) {
  const input = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)
  const [over, setOver] = useState(false)

  async function take(file: File | undefined) {
    if (!file) return
    setBusy(true)
    try { onChange(await uploadSiteImage(ownerId, kind, file, maxSide)) } catch (e) { onError((e as Error).message) } finally { setBusy(false) }
  }

  return (
    <div>
      <p className="mb-1.5 text-[13px] font-medium text-gray-800 dark:text-white/85">{label}</p>
      <div
        onDragOver={(e) => { e.preventDefault(); setOver(true) }} onDragLeave={() => setOver(false)}
        onDrop={(e) => { e.preventDefault(); setOver(false); void take(e.dataTransfer.files?.[0]) }}
        className={cn('group relative overflow-hidden rounded-xl border border-dashed transition-colors',
          over ? 'border-primary bg-primary/5' : 'border-gray-300 bg-gray-50 dark:border-white/15 dark:bg-white/5',
          aspect === 'wide' ? 'aspect-[16/8]' : aspect === 'square' ? 'aspect-square' : 'h-24')}>
        {value ? (
          <>
            <img src={value} alt="" className={cn('h-full w-full', aspect === 'logo' ? 'object-contain p-3' : 'object-cover')} />
            <div className="absolute inset-0 flex items-center justify-center gap-2 bg-black/45 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100">
              <button type="button" onClick={() => input.current?.click()} className="inline-flex items-center gap-1.5 rounded-lg bg-white px-3 py-1.5 text-xs font-semibold text-gray-900"><Upload className="h-3.5 w-3.5" />Replace</button>
              <button type="button" onClick={() => onChange(null)} className="inline-flex items-center gap-1.5 rounded-lg bg-white/90 px-3 py-1.5 text-xs font-semibold text-red-600"><Trash2 className="h-3.5 w-3.5" />Remove</button>
            </div>
          </>
        ) : (
          <button type="button" onClick={() => input.current?.click()} className="flex h-full w-full flex-col items-center justify-center gap-1 text-gray-500 hover:text-gray-800 dark:text-white/50">
            <ImagePlus className="h-5 w-5" />
            <span className="text-xs font-medium">Upload or drop a picture</span>
          </button>
        )}
        {busy && <div className="absolute inset-0 flex items-center justify-center bg-white/70 dark:bg-black/50"><Loader2 className="h-5 w-5 animate-spin text-primary" /></div>}
      </div>
      {hint && <p className="mt-1 text-[12px] text-gray-500 dark:text-white/45">{hint}</p>}
      <input ref={input} type="file" accept="image/jpeg,image/png,image/webp" className="hidden" onChange={(e) => { void take(e.target.files?.[0]); e.target.value = '' }} />
    </div>
  )
}
