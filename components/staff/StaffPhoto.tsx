'use client'

import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { Camera, Loader2 } from 'lucide-react'
import { createClient } from '@/lib/supabase/client'
import { Button } from '@/components/ui/button'

const MAX = 2 * 1024 * 1024
const TYPES = ['image/jpeg', 'image/png', 'image/webp']

const oldPath = (u: string | null) => (u && u.includes('/staff-photos/') ? decodeURIComponent(u.split('/staff-photos/')[1] ?? '') : '')

/** Checks a picture before upload; returns a message when it can't be used. */
export function photoProblem(file: File): string | null {
  if (!TYPES.includes(file.type)) return 'Use a JPG, PNG or WebP picture.'
  if (file.size > MAX) return 'The picture is bigger than 2 MB. Please use a smaller one.'
  return null
}

/** Uploads a team member's photo and saves it on their record (replacing any old one). Returns the new address. */
export async function uploadStaffPhoto(ownerId: string, staffId: string, file: File, oldUrl: string | null): Promise<string> {
  const sb = createClient()
  const ext = file.type === 'image/png' ? 'png' : file.type === 'image/webp' ? 'webp' : 'jpg'
  const path = `${ownerId}/${staffId}-${Date.now()}.${ext}`
  const { error: upErr } = await sb.storage.from('staff-photos').upload(path, file, { contentType: file.type, upsert: false })
  if (upErr) throw new Error(upErr.message.toLowerCase().includes('bucket') ? 'Photo storage isn’t set up yet — run the 25 Dec database update.' : 'Couldn’t upload the photo. Please try again.')
  const publicUrl = sb.storage.from('staff-photos').getPublicUrl(path).data.publicUrl
  const { error } = await sb.from('staff').update({ photo_url: publicUrl }).eq('id', staffId)
  if (error) throw new Error('Couldn’t save the photo.')
  const old = oldPath(oldUrl) // the previous picture is no longer used
  if (old) void sb.storage.from('staff-photos').remove([old])
  return publicUrl
}

/** Photo shown wherever the team member appears. Existing staff: saves straight away. New staff (no id yet):
 *  the picture is kept until the record is saved (onPending). */
export function StaffPhoto({ ownerId, staffId, name, url, onChange, onPending }: {
  ownerId: string; staffId: string | null; name: string; url: string | null; onChange: (url: string | null) => void
  onPending?: (file: File | null) => void
}) {
  const input = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)
  const [preview, setPreview] = useState<string | null>(null)
  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview) }, [preview])

  async function upload(file: File) {
    const problem = photoProblem(file)
    if (problem) { toast.error(problem); return }
    if (!staffId) { setPreview(URL.createObjectURL(file)); onPending?.(file); return }
    setBusy(true)
    try {
      const publicUrl = await uploadStaffPhoto(ownerId, staffId, file, url)
      onChange(publicUrl)
      toast.success('Photo saved')
    } catch (e) {
      toast.error((e as Error).message)
    } finally { setBusy(false) }
  }

  async function remove() {
    if (!staffId) { setPreview(null); onPending?.(null); return }
    setBusy(true)
    const sb = createClient()
    const { error } = await sb.from('staff').update({ photo_url: null }).eq('id', staffId)
    setBusy(false)
    if (error) { toast.error('Couldn’t remove the photo.'); return }
    const old = oldPath(url)
    if (old) void sb.storage.from('staff-photos').remove([old])
    onChange(null)
  }

  return (
    <div className="flex items-center gap-3">
      {(preview ?? url)
        ? <img src={preview ?? url ?? ''} alt={name} className="h-14 w-14 rounded-full object-cover ring-1 ring-gray-200" />
        : <span className="flex h-14 w-14 items-center justify-center rounded-full bg-gray-100 text-lg font-semibold text-gray-500">{(name || '?').slice(0, 1).toUpperCase()}</span>}
      <div className="flex flex-wrap items-center gap-2">
        <input ref={input} type="file" accept={TYPES.join(',')} className="hidden" aria-label="Staff photo"
          onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void upload(f) }} />
        <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => input.current?.click()}>
          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Camera className="h-4 w-4" />} {(preview ?? url) ? 'Change photo' : 'Add photo'}
        </Button>
        {(preview ?? url) && <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => void remove()}>Remove</Button>}
        <span className="w-full text-xs text-gray-500">Shown to customers when they choose who to see.</span>
      </div>
    </div>
  )
}
