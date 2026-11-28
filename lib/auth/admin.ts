import 'server-only'
import { createClient } from '@/lib/supabase/server'

/**
 * Super-admin emails. Set ADMIN_EMAILS (comma separated) in the environment.
 * Falls back to the legacy NEXT_PUBLIC_ADMIN_EMAIL so existing deployments keep working.
 */
export function adminEmails(): string[] {
  const raw = process.env.ADMIN_EMAILS || process.env.NEXT_PUBLIC_ADMIN_EMAIL || ''
  return raw.split(',').map((e) => e.trim().toLowerCase()).filter(Boolean)
}

export function isAdminEmail(email?: string | null): boolean {
  if (!email) return false
  return adminEmails().includes(email.toLowerCase())
}

/** Returns the signed-in admin user, or null. Use at the top of every admin action. */
export async function getAdminUser() {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user || !isAdminEmail(user.email)) return null
  return user
}

export class NotAuthorizedError extends Error {
  constructor() { super('Not authorized') }
}

export async function requireAdmin() {
  const user = await getAdminUser()
  if (!user) throw new NotAuthorizedError()
  return user
}
