import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { loadInsights } from '@/lib/insights-load'
import { formatMoney } from '@/lib/region'

/**
 * Optional written summary of the insights, by Claude. Off unless ANTHROPIC_API_KEY is set.
 * The server recomputes the insights from the database with the signed-in user's own access,
 * and the model only sees those computed findings — it is told not to add facts or numbers.
 */
export const runtime = 'nodejs'

const enabled = () => !!process.env.ANTHROPIC_API_KEY
const recent = new Map<string, number[]>()   // light per-instance limit: 10 summaries an hour per user

export async function GET() {
  return NextResponse.json({ enabled: enabled() })
}

export async function POST(req: Request) {
  if (!enabled()) return NextResponse.json({ error: 'AI summaries are not set up.' }, { status: 501 })
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Please sign in again.' }, { status: 401 })

  const now = Date.now()
  const hits = (recent.get(user.id) ?? []).filter((t) => now - t < 3600_000)
  if (hits.length >= 10) return NextResponse.json({ error: 'You’ve asked for a lot of summaries this hour — try again later.' }, { status: 429 })
  recent.set(user.id, [...hits, now])

  const body = await req.json().catch(() => ({})) as { from?: string; to?: string; branch?: string | null; branches?: unknown; currency?: string }
  const d = /^\d{4}-\d{2}-\d{2}$/
  if (!d.test(body.from ?? '') || !d.test(body.to ?? '')) return NextResponse.json({ error: 'Bad dates' }, { status: 400 })
  const currency = /^[A-Z]{3}$/.test(body.currency ?? '') ? body.currency! : 'USD'
  const branch = typeof body.branch === 'string' && /^[0-9a-f-]{36}$/i.test(body.branch) ? body.branch : null

  const branches = Array.isArray(body.branches) ? body.branches.filter((b): b is string => typeof b === 'string' && /^[0-9a-f-]{36}$/i.test(b)).slice(0, 100) : []
  const res = await loadInsights(supabase, { from: body.from!, to: body.to!, branch, branches }, (n) => formatMoney(n, currency))
  if ('error' in res) return NextResponse.json({ error: res.error }, { status: 400 })
  if (!res.report.enoughData) return NextResponse.json({ summary: null })

  const findings = res.report.insights.map((i) => `- [${i.kind}] ${i.title}. ${i.detail}`).join('\n')
  const prompt = `You are a business advisor for a salon owner. Below are findings computed from the salon's own records for ${body.from} to ${body.to}.
Write a short briefing (at most 120 words) in plain, friendly English: one sentence on overall health, then the three most important things to do next, as a numbered list.
Use ONLY the findings below. Do not invent numbers, causes, benchmarks or facts that are not stated. If findings are few, say so briefly.

Findings:
${findings}`

  try {
    const r = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': process.env.ANTHROPIC_API_KEY!, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model: process.env.INSIGHTS_AI_MODEL || 'claude-haiku-5-5', max_tokens: 400, messages: [{ role: 'user', content: prompt }] }),
    })
    const j = await r.json() as { content?: { type: string; text?: string }[]; error?: { message?: string } }
    if (!r.ok) { console.error('[insights summary]', j.error?.message); return NextResponse.json({ error: 'The summary service is unavailable right now.' }, { status: 502 }) }
    const text = (j.content ?? []).filter((c) => c.type === 'text').map((c) => c.text).join('').trim()
    return NextResponse.json({ summary: text || null })
  } catch (e) {
    console.error('[insights summary]', e)
    return NextResponse.json({ error: 'The summary service is unavailable right now.' }, { status: 502 })
  }
}
