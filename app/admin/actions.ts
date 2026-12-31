'use server'

import { createAdminClient } from '@/lib/supabase/admin'
import { getAdminUser } from '@/lib/auth/admin'
import { revalidatePath } from 'next/cache'

const DENIED = { error: 'Not authorized' } as const

export async function toggleSalonStatus(userId: string, newStatus: 'active' | 'suspended') {
  if (!(await getAdminUser())) return DENIED
  const supabase = createAdminClient()
  const { error } = await supabase
    .from('profiles')
    .update({ subscription_status: newStatus })
    .eq('id', userId)

  if (error) {
    console.error('[toggleSalonStatus]', error)
    return { error: error.message }
  }
  revalidatePath('/admin')
  return { success: true }
}

const ALL_MODULES = [
  'dashboard','appointments','calendar','walkin','services','staff','clients',
  'inventory','expenses','payroll','attendance','reports_pnl','reviews',
  'performance','branches','team_members','settings',
]

export async function createSalonAccount(
  salonName: string,
  email: string,
  password: string,
  maxBranches = 1,
  maxStaff = 10,
  enabledModules: string[] = ALL_MODULES,
) {
  if (!(await getAdminUser())) return DENIED
  const supabase = createAdminClient()

  const { data: authData, error: authError } = await supabase.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
    user_metadata: { salon_name: salonName },
  })

  if (authError) {
    console.error('[createSalonAccount] auth error:', authError)
    return { error: authError.message }
  }

  const { error: profileError } = await supabase.from('profiles').upsert({
    id: authData.user.id,
    email,
    salon_name: salonName,
    subscription_status: 'active',
    billing_mode: 'manual',
    trial_ends_at: null,
    max_branches: maxBranches,
    max_staff: maxStaff,
    enabled_modules: enabledModules,
  })

  if (profileError) {
    console.error('[createSalonAccount] profile error:', profileError)
    return { error: profileError.message }
  }

  revalidatePath('/admin')
  return { data: { userId: authData.user.id, email, salonName } }
}

/** Texts cost money, so each salon gets a monthly allowance here. 0 = none. */
export async function updateTextAllowance(userId: string, limit: number) {
  if (!(await getAdminUser())) return DENIED
  if (!Number.isInteger(limit) || limit < 0 || limit > 100000) return { error: 'Texts per month must be between 0 and 100,000' }
  const { error } = await createAdminClient().from('text_settings').upsert({ owner_id: userId, monthly_limit: limit, updated_at: new Date().toISOString() }, { onConflict: 'owner_id' })
  if (error) { console.error('[updateTextAllowance]', error); return { error: error.message } }
  revalidatePath('/admin')
  return { success: true }
}

export async function updateSalonLimits(userId: string, maxBranches: number, maxStaff: number) {
  if (!(await getAdminUser())) return DENIED
  const supabase = createAdminClient()
  const { error } = await supabase
    .from('profiles')
    .update({ max_branches: maxBranches, max_staff: maxStaff })
    .eq('id', userId)

  if (error) {
    console.error('[updateSalonLimits]', error)
    return { error: error.message }
  }
  revalidatePath('/admin')
  return { success: true }
}

export async function resetSalonPassword(userId: string, newPassword: string) {
  if (!(await getAdminUser())) return DENIED
  const supabase = createAdminClient()

  const { error: authError } = await supabase.auth.admin.updateUserById(userId, {
    password: newPassword,
  })

  if (authError) {
    console.error('[resetSalonPassword] auth error:', authError)
    return { error: authError.message }
  }

  revalidatePath('/admin')
  return { success: true }
}

export async function deleteSalonAccount(userId: string) {
  if (!(await getAdminUser())) return DENIED
  const supabase = createAdminClient()

  // Deleting the auth user cascades to profiles and all related data
  const { error } = await supabase.auth.admin.deleteUser(userId)

  if (error) {
    console.error('[deleteSalonAccount]', error)
    return { error: error.message }
  }

  revalidatePath('/admin')
  return { success: true }
}

export async function changeSalonEmail(userId: string, newEmail: string) {
  if (!(await getAdminUser())) return DENIED
  const supabase = createAdminClient()

  const { error: authError } = await supabase.auth.admin.updateUserById(userId, {
    email: newEmail,
  })

  if (authError) {
    console.error('[changeSalonEmail] auth error:', authError)
    return { error: authError.message }
  }

  const { error: profileError } = await supabase
    .from('profiles')
    .update({ email: newEmail })
    .eq('id', userId)

  if (profileError) {
    console.error('[changeSalonEmail] profile error:', profileError)
    return { error: profileError.message }
  }

  revalidatePath('/admin')
  return { success: true }
}

export async function getSalonDetails(userId: string) {
  if (!(await getAdminUser())) return DENIED
  const supabase = createAdminClient()

  const [membersRes, apptRes, walkinRes] = await Promise.all([
    supabase
      .from('salon_members')
      .select('id, email, role, display_name, status, joined_at, permissions, last_active_at')
      .eq('owner_id', userId),
    supabase
      .from('appointments')
      .select('*', { count: 'exact', head: true })
      .eq('user_id', userId),
    supabase
      .from('walk_ins')
      .select('total')
      .eq('user_id', userId)
      .eq('payment_status', 'paid'),
  ])

  if (membersRes.error) return { error: membersRes.error.message }

  const revenue = (walkinRes.data ?? []).reduce(
    (sum: number, w: { total: number }) => sum + (w.total ?? 0),
    0
  )

  return {
    members: membersRes.data ?? [],
    appointmentCount: apptRes.count ?? 0,
    revenue,
  }
}

export async function getLeads() {
  if (!(await getAdminUser())) return DENIED
  const supabase = createAdminClient()
  const { data, error } = await supabase
    .from('leads')
    .select('*')
    .order('created_at', { ascending: false })

  if (error) {
    console.error('[getLeads]', error)
    return { error: error.message }
  }
  return { data: data ?? [] }
}

export async function updateSalonModules(userId: string, modules: string[]) {
  if (!(await getAdminUser())) return DENIED
  const supabase = createAdminClient()
  const { error } = await supabase
    .from('profiles')
    .update({ enabled_modules: modules })
    .eq('id', userId)

  if (error) {
    console.error('[updateSalonModules]', error)
    return { error: error.message }
  }
  revalidatePath('/admin')
  return { success: true }
}

export async function updateLead(id: string, updates: { status?: string; notes?: string }) {
  if (!(await getAdminUser())) return DENIED
  const supabase = createAdminClient()
  const { error } = await supabase.from('leads').update(updates).eq('id', id)

  if (error) {
    console.error('[updateLead]', error)
    return { error: error.message }
  }
  return { success: true }
}
