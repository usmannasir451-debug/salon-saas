import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { NextResponse } from 'next/server'
import type { EmailOtpType } from '@supabase/supabase-js'

/**
 * Handles Supabase email links: signup confirmation, password recovery and
 * team invites. Only relative "next" paths are honoured (no open redirects).
 *
 * Supabase can hand the login back in three shapes, depending on how the email
 * was sent; all three are accepted:
 *   ?code=…                 (PKCE — password reset from the browser)
 *   ?token_hash=…&type=…    (email templates that link here directly)
 *   #access_token=…         (signup and invite emails sent from the server) — a URL
 *                           fragment never reaches the server, so we hand over to
 *                           /auth/confirm, which reads it in the browser, signs the
 *                           user in and comes back here to finish.
 */
export async function GET(request: Request) {
  const { searchParams, origin } = new URL(request.url)
  const code = searchParams.get('code')
  const tokenHash = searchParams.get('token_hash')
  const type = searchParams.get('type') as EmailOtpType | null
  const rawNext = searchParams.get('next') ?? '/dashboard'
  const next = rawNext.startsWith('/') && !rawNext.startsWith('//') ? rawNext : '/dashboard'

  const supabase = await createClient()

  if (code) {
    const { error } = await supabase.auth.exchangeCodeForSession(code)
    if (error) return NextResponse.redirect(`${origin}/login?error=expired`)
  } else if (tokenHash && type) {
    const { error } = await supabase.auth.verifyOtp({ token_hash: tokenHash, type })
    if (error) return NextResponse.redirect(`${origin}/login?error=expired`)
  }

  const { data: { user } } = await supabase.auth.getUser()
  if (!user) {
    // No code and no session yet: the login is probably in the URL fragment.
    // Browsers keep the fragment across this redirect.
    return NextResponse.redirect(`${origin}/auth/confirm?next=${encodeURIComponent(next)}`)
  }

  // Team invite acceptance: link this login to the pending membership the owner created.
  const invitedBy = user.user_metadata?.owner_id as string | undefined
  if (user.email && invitedBy && process.env.SUPABASE_SERVICE_ROLE_KEY) {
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
