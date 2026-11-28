import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createTicket } from '@/lib/support'

/** POST — create a ticket from inside the app. Owner/business is resolved server-side. */
export async function POST(request: Request) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user?.email) return NextResponse.json({ error: 'Please sign in' }, { status: 401 })

  const body = (await request.json().catch(() => ({}))) as { subject?: string; message?: string; category?: string; priority?: string }
  const subject = (body.subject ?? '').trim().slice(0, 200)
  const message = (body.message ?? '').trim().slice(0, 10000)
  if (!subject || !message) return NextResponse.json({ error: 'Please add a subject and describe the issue' }, { status: 400 })

  const { data: access } = await supabase.rpc('get_account_access').maybeSingle<{ owner_id: string }>()
  const { data: member } = await supabase.from('salon_members').select('display_name').eq('member_user_id', user.id).maybeSingle()

  try {
    const ticket = await createTicket({
      ownerId: access?.owner_id ?? user.id,
      email: user.email,
      name: member?.display_name ?? (user.user_metadata?.full_name as string | undefined) ?? null,
      subject,
      body: message,
      channel: 'in_app',
      category: body.category,
      priority: body.priority === 'urgent' || body.priority === 'high' ? body.priority : 'normal',
    })
    return NextResponse.json({ ok: true, ticket })
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : 'Could not create ticket' }, { status: 500 })
  }
}
