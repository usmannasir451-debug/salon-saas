'use server'

import { createAdminClient } from '@/lib/supabase/admin'
import { createClient } from '@/lib/supabase/server'
import { revalidatePath } from 'next/cache'

async function getOwnerUser() {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return null

  // Confirm caller is an owner (not a team member)
  const { data: ownMembership } = await supabase
    .from('salon_members')
    .select('id')
    .eq('member_user_id', user.id)
    .eq('status', 'active')
    .maybeSingle()

  if (ownMembership) return null // team member, not owner
  return user
}

export async function createTeamMember(
  displayName: string,
  email: string,
  password: string,
  permissions: string[],
  branchId?: string | null
) {
  const user = await getOwnerUser()
  if (!user) return { error: 'Only salon owners can create team members' }

  if (!process.env.SUPABASE_SERVICE_ROLE_KEY) {
    return { error: 'SUPABASE_SERVICE_ROLE_KEY is required to create team members' }
  }

  const supabase = await createClient()

  // Check for duplicate
  const { data: existing } = await supabase
    .from('salon_members')
    .select('id')
    .eq('owner_id', user.id)
    .eq('email', email.toLowerCase())
    .maybeSingle()

  if (existing) return { error: 'This email already exists in your team' }

  const admin = createAdminClient()
  const normalized = email.trim().toLowerCase()

  // Is there already a login with this email?
  const { data: existingId } = await admin.rpc('find_auth_user_id_by_email', { p_email: normalized })
  const existingAuthId = (existingId as string | null) ?? null

  let memberUserId: string
  if (existingAuthId) {
    // Never attach a login that already belongs to another business
    const [{ data: ownsSalon }, { data: otherMembership }] = await Promise.all([
      admin.from('profiles').select('id, salon_name, onboarding_completed_at, billing_mode').eq('id', existingAuthId).maybeSingle(),
      admin.from('salon_members').select('id').eq('member_user_id', existingAuthId).neq('owner_id', user.id).limit(1).maybeSingle(),
    ])
    const isOtherOwner = !!ownsSalon && (!!ownsSalon.salon_name || !!ownsSalon.onboarding_completed_at || ownsSalon.billing_mode === 'manual')
    if (existingAuthId === user.id || isOtherOwner || otherMembership) {
      return { error: 'This email is already used by another SnipForce account. Please use a different email.' }
    }
    memberUserId = existingAuthId
  } else {
    const { data: authData, error: authError } = await admin.auth.admin.createUser({
      email: normalized,
      password,
      email_confirm: true,
      user_metadata: { invited_by: user.id },
    })
    if (authError) return { error: authError.message }
    memberUserId = authData.user.id
  }

  // Server-side insert: linking a login is a privileged operation (see DB trigger)
  const { error: insertError } = await admin.from('salon_members').insert({
    owner_id: user.id,
    member_user_id: memberUserId,
    email: normalized,
    role: 'staff',
    display_name: displayName.trim(),
    permissions,
    status: 'active',
    joined_at: new Date().toISOString(),
    branch_id: branchId || null,
  })

  if (insertError) return { error: insertError.message }

  revalidatePath('/team')
  return { success: true, email: normalized, password: existingAuthId ? null : password }
}

export async function updateTeamMember(
  memberId: string,
  displayName: string,
  permissions: string[],
  branchId?: string | null
) {
  const user = await getOwnerUser()
  if (!user) return { error: 'Only salon owners can edit team members' }

  const supabase = await createClient()
  const { error } = await supabase
    .from('salon_members')
    .update({ display_name: displayName.trim(), permissions, branch_id: branchId ?? null })
    .eq('id', memberId)
    .eq('owner_id', user.id)

  if (error) return { error: error.message }

  revalidatePath('/team')
  return { success: true }
}

export async function resetTeamMemberPassword(
  memberId: string,
  _memberUserId: string,
  newPassword: string
) {
  const user = await getOwnerUser()
  if (!user) return { error: 'Only salon owners can reset passwords' }
  if (!newPassword || newPassword.length < 8) return { error: 'Password must be at least 8 characters' }

  if (!process.env.SUPABASE_SERVICE_ROLE_KEY) {
    return { error: 'SUPABASE_SERVICE_ROLE_KEY is required' }
  }

  // Never trust the user id from the browser — look it up from the owner's own team
  const supabase = await createClient()
  const { data: member } = await supabase
    .from('salon_members')
    .select('member_user_id')
    .eq('id', memberId)
    .eq('owner_id', user.id)
    .maybeSingle()
  if (!member?.member_user_id) return { error: 'Team member not found' }

  const admin = createAdminClient()
  const { error: authError } = await admin.auth.admin.updateUserById(member.member_user_id, {
    password: newPassword,
  })
  if (authError) return { error: authError.message }

  return { success: true }
}

export async function toggleTeamMemberStatus(memberId: string, newStatus: 'active' | 'inactive') {
  const user = await getOwnerUser()
  if (!user) return { error: 'Only salon owners can update team members' }

  const supabase = await createClient()
  const { error } = await supabase
    .from('salon_members')
    .update({ status: newStatus })
    .eq('id', memberId)
    .eq('owner_id', user.id)

  if (error) return { error: error.message }

  revalidatePath('/team')
  return { success: true }
}

export async function deleteTeamMember(memberId: string) {
  const user = await getOwnerUser()
  if (!user) return { error: 'Only salon owners can remove team members' }

  const supabase = await createClient()
  const { error } = await supabase
    .from('salon_members')
    .delete()
    .eq('id', memberId)
    .eq('owner_id', user.id)

  if (error) return { error: error.message }

  revalidatePath('/team')
  return { success: true }
}
