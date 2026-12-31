import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { textsConfigured } from '@/lib/texts/run'

/** Which kinds of text can be chosen in Settings. */
export async function GET() {
  const { data: { user } } = await (await createClient()).auth.getUser()
  if (!user) return NextResponse.json({ error: 'Please sign in' }, { status: 401 })
  return NextResponse.json(textsConfigured())
}
