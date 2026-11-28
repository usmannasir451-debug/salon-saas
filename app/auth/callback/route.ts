import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { NextResponse } from 'next/server'

/**
 * Handles Supabase email links: signup confirmation, password recovery and
 * team invites. Only relative "next" paths are honoured (no open redirects).
 */
export async function GET(request: Request) {
  const { searchParams, origin } = new URL(request.url)
  const code = searchParams.get('code')
  const rawNext = searchParams.get('next') ?? '/dashboard'
  const next = rawNext.startsWith('/') && !rawNext.startsWith('//') ? rawNext : '/dashboard'

  if (!code) return NextResponse.redirect(`${origin}/login?error=link`)

  const supabase = await createClient()
  const { error } = await supabase.auth.exchangeCodeForSession(code)
  if (error) return NextResponse.redirect(`${origin}/login?error=expired`)

  // Team invite acceptance: link this login to the pending membership the owner created.
  const { data: { user } } = await supabase.auth.getUser()
  const invitedBy = user?.user_metadata?.owner_id as string | undefined
  if (user?.email && invitedBy && process.env.SUPABASE_SERVICE_ROLE_KEY) {
    await createAdminClient()
      .from('salon_members')
      .update({ member_user_id: user.id, status: 'active', joined_at: new Date().toISOString() })
      .eq('owner_id', invitedBy)
      .eq('email', user.email.toLowerCase())
      .eq('status', 'pending')
      .is('member_user_id', null)
  }

  return NextResponse.redirect(`${origin}${next}`)
}
