import { createServerClient } from '@supabase/ssr'
import { NextResponse, type NextRequest } from 'next/server'
import { accessState, type AccountAccess } from '@/lib/billing/access'

const AUTH_ROUTES = ['/login', '/signup', '/reset-password']
const APP_ROUTES = [
  '/dashboard', '/appointments', '/calendar', '/walkin', '/services', '/staff',
  '/clients', '/branches', '/team', '/settings', '/expenses', '/inventory',
  '/payroll', '/reports', '/reviews', '/export', '/onboarding', '/suspended',
  '/memberships', '/billing', '/support', '/gift-cards', '/orders', '/shifts', '/print', '/queue', '/my-queue',
]
// Pages a blocked or not-yet-onboarded owner can still reach
const ALWAYS_ALLOWED = ['/billing', '/support', '/suspended', '/onboarding', '/export']

function isAdmin(email?: string | null) {
  const raw = process.env.ADMIN_EMAILS || process.env.NEXT_PUBLIC_ADMIN_EMAIL || ''
  return !!email && raw.split(',').map((e) => e.trim().toLowerCase()).includes(email.toLowerCase())
}

function startsWithAny(pathname: string, routes: string[]) {
  return routes.some((r) => pathname === r || pathname.startsWith(r + '/'))
}

export async function middleware(request: NextRequest) {
  let response = NextResponse.next({ request })

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
  if (!url || !key) return response

  const supabase = createServerClient(url, key, {
    cookies: {
      getAll() {
        return request.cookies.getAll()
      },
      setAll(cookiesToSet) {
        cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value))
        response = NextResponse.next({ request })
        cookiesToSet.forEach(({ name, value, options }) => response.cookies.set(name, value, options))
      },
    },
  })

  const { pathname } = request.nextUrl
  const isAuthRoute = startsWithAny(pathname, AUTH_ROUTES)
  const isAppRoute = startsWithAny(pathname, APP_ROUTES)
  const isAdminRoute = startsWithAny(pathname, ['/admin'])

  if (!isAuthRoute && !isAppRoute && !isAdminRoute) return response // marketing + API

  let user: { id: string; email?: string } | null = null
  try {
    const { data } = await supabase.auth.getUser()
    user = data.user
  } catch {
    return response
  }

  // Background prefetches (Next <Link> warms pages before they're clicked) must never
  // receive an access redirect: the router caches it and replays it later. That made
  // every sidebar link and the "Open the calendar" button bounce back to /onboarding
  // after setup was finished. Answer prefetches with an empty, uncached response instead;
  // the real click is checked again here.
  const isPrefetch =
    request.headers.get('next-router-prefetch') === '1' ||
    request.headers.get('purpose') === 'prefetch' ||
    (request.headers.get('sec-purpose') ?? '').includes('prefetch')

  const redirect = (to: string) => {
    if (isPrefetch) return new NextResponse(null, { status: 204, headers: { 'Cache-Control': 'no-store' } })
    const r = NextResponse.redirect(new URL(to, request.url))
    response.cookies.getAll().forEach((c) => r.cookies.set(c))
    return r
  }

  if (!user && (isAppRoute || isAdminRoute)) {
    if (isPrefetch) return new NextResponse(null, { status: 204, headers: { 'Cache-Control': 'no-store' } })
    const login = new URL('/login', request.url)
    login.searchParams.set('next', pathname)
    return NextResponse.redirect(login)
  }

  if (user && isAuthRoute) {
    return redirect(isAdmin(user.email) ? '/admin' : '/dashboard')
  }

  if (isAdminRoute) {
    if (!isAdmin(user?.email)) return redirect('/dashboard')
    return response
  }

  if (user && isAppRoute) {
    try {
      const { data } = await supabase.rpc('get_account_access').maybeSingle<AccountAccess>()
      if (data) {
        const state = accessState(data)
        if (state.kind === 'blocked' && !startsWithAny(pathname, ALWAYS_ALLOWED)) {
          // Only the owner can fix billing; team members get an explanation page
          // (sending them to /billing, which is owner-only, looped forever).
          if (state.reason === 'suspended' || !data.is_owner) return redirect('/suspended')
          return redirect('/billing')
        }
        if (state.kind === 'blocked' && !data.is_owner && startsWithAny(pathname, ['/billing'])) {
          return redirect('/suspended')
        }
        if (
          data.is_owner && !data.onboarding_completed_at && state.kind !== 'blocked' &&
          !startsWithAny(pathname, ALWAYS_ALLOWED)
        ) {
          return redirect('/onboarding')
        }
      }
    } catch {
      // fail open on transient DB errors; RLS still protects all data
    }
  }

  return response
}

export const config = {
  matcher: [
    '/((?!_next/static|_next/image|favicon.ico|api/|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico|txt|xml)$).*)',
  ],
}
