import { redirect } from 'next/navigation'
import { createClient } from '@/lib/supabase/server'
import Sidebar from '@/components/Sidebar'
import FloatingWalkIn from '@/components/FloatingWalkIn'
import { RoleProvider, type UserCtx } from '@/components/RoleContext'
import { ConfirmProvider } from '@/components/ConfirmProvider'
import { PermissionGuard } from '@/components/PermissionGuard'
import { resolveFeatures } from '@/lib/features-core'
import type { UserRole } from '@/lib/types'
import AccountBanner from '@/components/AccountBanner'
import { accessState, type AccountAccess } from '@/lib/billing/access'

export default async function DashboardLayout({ children }: { children: React.ReactNode }) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()

  if (!user) redirect('/login')

  const { data: membership } = await supabase
    .from('salon_members')
    .select('owner_id, role, staff_id, permissions, display_name, branch_ids, team_roles(name)')
    .eq('member_user_id', user.id)
    .eq('status', 'active')
    .single()

  let role: UserRole = 'owner'
  let ownerId = user.id
  let staffId: string | undefined
  let permissions: string[] | null = null
  let displayName: string | null = null
  let branchIds: string[] | null = null
  let roleName: string | null = null
  const isOwner = !membership

  if (membership) {
    role = membership.role as Exclude<UserRole, 'owner'>
    ownerId = membership.owner_id
    staffId = membership.staff_id ?? undefined
    permissions = (membership.permissions as string[] | null) ?? null
    displayName = membership.display_name ?? null
    branchIds = (membership.branch_ids as string[] | null) ?? null
    // the database's own answer (null = every location; ignores deleted locations); the raw list if not updated yet
    const { data: mine, error: mineErr } = await supabase.rpc('my_branch_ids')
    if (!mineErr) branchIds = (mine as string[] | null) ?? null
    roleName = (membership.team_roles as unknown as { name?: string } | null)?.name ?? null
  }

  const { data: profile } = await supabase
    .from('profiles')
    .select('salon_name, salon_logo_url, enabled_modules, full_name')
    .eq('id', ownerId)
    .single()

  const enabledModules = (profile?.enabled_modules as string[] | null) ?? null
  // feature switches (separate read: before the 10 Dec database update the column doesn't exist → defaults)
  const { data: featRow } = await supabase.from('profiles').select('features').eq('id', ownerId).maybeSingle()
  const features = resolveFeatures((featRow as { features?: unknown } | null)?.features)

  // Account state for the trial / payment banner, and activity for the admin usage view
  const [{ data: access }] = await Promise.all([
    supabase.rpc('get_account_access').maybeSingle<AccountAccess>(),
    supabase.rpc('touch_last_active'),
  ])
  const state = access ? accessState(access) : { kind: 'ok' as const }

  const setupMode = isOwner && !!access && !access.onboarding_completed_at

  const ctx: UserCtx = { role, ownerId, staffId, permissions, enabledModules, isOwner, displayName, branchIds, features }

  return (
    <div className="sf-app min-h-screen">
      {/* pinned sidebar is restored before the first paint, so the page doesn't jump */}
      <script dangerouslySetInnerHTML={{ __html: "try{document.documentElement.dataset.sidebar=localStorage.getItem('sf.sidebar.pinned')==='1'?'pinned':'rail'}catch(e){}" }} />
      <RoleProvider value={ctx}>
      <ConfirmProvider>
        <Sidebar
          salonName={profile?.salon_name ?? undefined}
          salonLogoUrl={profile?.salon_logo_url ?? undefined}
          userEmail={user.email}
          role={role}
          ownerId={ownerId}
          permissions={permissions}
          enabledModules={enabledModules}
          features={features}
          displayName={displayName ?? (isOwner ? profile?.full_name ?? null : null)}
          roleName={roleName}
          setupMode={setupMode}
        />
        <div className="transition-[padding] duration-200 ease-out lg:pl-[var(--sf-sidebar-w)]">
          <main className="sf-main min-h-screen pt-14">
            <AccountBanner state={state} isOwner={isOwner} />
            <PermissionGuard>{children}</PermissionGuard>
          </main>
          <footer className="py-4 text-center text-[12px] text-[#a3a2b8]">
            SnipForce, a Mettle Technologies product
          </footer>
        </div>
        {!setupMode && <FloatingWalkIn />}
      </ConfirmProvider>
      </RoleProvider>
    </div>
  )
}
