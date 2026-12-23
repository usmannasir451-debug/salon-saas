'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { toast } from 'sonner'
import { formatDistanceToNow } from 'date-fns'
import { createClient } from '@/lib/supabase/client'
import { useUserContext } from '@/components/RoleContext'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import {
  createTeamMember, updateTeamMember, resetTeamMemberPassword, toggleTeamMemberStatus, deleteTeamMember,
} from './actions'
import {
  Building2, Check, Copy, Eye, KeyRound, Loader2, Lock, Pencil, Plus, ShieldCheck, Trash2, UserCog, UserPlus, Users,
} from 'lucide-react'
import { PERMISSION_GROUPS, PERM_LABEL, ROLE_TEMPLATES, OWNER_ONLY, togglePerm } from '@/lib/permissions'
import { useConfirm } from '@/components/ConfirmProvider'

type Role = {
  id: string; name: string; description: string | null; permissions: string[]
  appointment_scope: 'all' | 'own'; can_delete: boolean
}
type Member = {
  id: string; member_user_id: string | null; email: string; display_name: string | null; status: string
  role_id: string | null; branch_ids: string[] | null; staff_id: string | null; last_active_at: string | null; joined_at: string | null
}
type Ref = { id: string; name: string }

const ACCESS_LABEL = PERM_LABEL

const selectCls = 'h-9 w-full rounded-[10px] border border-input bg-card px-2.5 text-sm shadow-[0_1px_2px_rgb(23_22_58/0.04)] outline-none focus-visible:ring-4 focus-visible:ring-[#6a5fc9]/15'

function genPassword() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789'
  const a = new Uint32Array(12); crypto.getRandomValues(a)
  return Array.from(a, (n) => chars[n % chars.length]).join('')
}

export default function TeamPage() {
  const askConfirm = useConfirm()
  const { ownerId, isOwner } = useUserContext()
  const [tab, setTab] = useState<'users' | 'roles'>('users')
  const [roles, setRoles] = useState<Role[]>([])
  const [members, setMembers] = useState<Member[]>([])
  const [branches, setBranches] = useState<Ref[]>([])
  const [staff, setStaff] = useState<Ref[]>([])
  const [loading, setLoading] = useState(true)

  const [userDialog, setUserDialog] = useState<Member | 'new' | null>(null)
  const [roleDialog, setRoleDialog] = useState<Role | 'new' | (typeof ROLE_TEMPLATES)[number] | null>(null)
  const [credentials, setCredentials] = useState<{ email: string; password: string } | null>(null)
  const [resetFor, setResetFor] = useState<Member | null>(null)

  const load = useCallback(async () => {
    if (!ownerId) return
    const supabase = createClient()
    const [r, m, b, s] = await Promise.all([
      supabase.from('team_roles').select('*').eq('owner_id', ownerId).order('created_at'),
      supabase.from('salon_members').select('id, member_user_id, email, display_name, status, role_id, branch_ids, staff_id, last_active_at, joined_at').eq('owner_id', ownerId).order('joined_at', { ascending: false }),
      supabase.from('branches').select('id, name').eq('user_id', ownerId).order('name'),
      supabase.from('staff').select('id, name').eq('user_id', ownerId).eq('is_active', true).order('name'),
    ])
    if (r.error) toast.error(/team_roles/.test(r.error.message) ? 'Run the 20261129e database update in Supabase to enable roles.' : r.error.message)
    setRoles((r.data as Role[]) ?? [])
    setMembers((m.data as Member[]) ?? [])
    setBranches((b.data as Ref[]) ?? [])
    setStaff((s.data as Ref[]) ?? [])
    setLoading(false)
  }, [ownerId])

   
  useEffect(() => { void load() }, [load])

  const roleById = useMemo(() => new Map(roles.map((r) => [r.id, r])), [roles])
  const usersPerRole = useMemo(() => {
    const m = new Map<string, number>()
    for (const u of members) if (u.role_id) m.set(u.role_id, (m.get(u.role_id) ?? 0) + 1)
    return m
  }, [members])

  if (!isOwner) {
    return <div className="p-8 text-sm text-gray-500">Only the business owner can manage users and roles.</div>
  }

  const branchText = (ids: string[] | null) => {
    if (!ids || ids.length === 0) return branches.length > 1 ? 'All locations' : 'All'
    return ids.map((id) => branches.find((b) => b.id === id)?.name ?? '—').join(', ')
  }

  async function toggle(m: Member) {
    const next = m.status === 'active' ? 'inactive' : 'active'
    const res = await toggleTeamMemberStatus(m.id, next)
    if (res.error) { toast.error(res.error); return }
    toast.success(next === 'active' ? 'Login re-activated' : 'Login deactivated — they can no longer sign in')
    void load()
  }
  async function remove(m: Member) {
    if (!(await askConfirm({ title: `Remove ${m.display_name || m.email}?`, body: 'They will no longer be able to sign in.', confirmLabel: 'Remove', danger: true }))) return
    const res = await deleteTeamMember(m.id)
    if (res.error) { toast.error(res.error); return }
    toast.success('User removed'); void load()
  }

  return (
    <div className="mx-auto max-w-6xl space-y-6 p-4 md:p-6 lg:p-8">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-bold text-gray-900"><UserCog className="h-5 w-5 text-primary" /> Users &amp; roles</h1>
          <p className="mt-1 max-w-2xl text-sm text-gray-500">
            Users are people who sign in — managers, receptionists, cashiers. Roles decide what they can open.
            Stylists who only perform services don’t need a login: add them under <Link href="/staff" className="text-primary hover:underline">Staff</Link>.
          </p>
        </div>
        {tab === 'users'
          ? <Button onClick={() => setUserDialog('new')} className="gap-1.5"><UserPlus className="size-4" /> Add user</Button>
          : <Button onClick={() => setRoleDialog('new')} className="gap-1.5"><Plus className="size-4" /> New role</Button>}
      </div>

      <div className="flex w-fit gap-1 rounded-[11px] bg-[#ecebf3] p-[3px] text-sm dark:bg-muted">
        {([['users', 'Users', Users, members.length], ['roles', 'Roles', ShieldCheck, roles.length]] as const).map(([k, l, I, n]) => (
          <button key={k} type="button" onClick={() => setTab(k)}
            className={`flex items-center gap-1.5 whitespace-nowrap rounded-[8px] px-3.5 py-1.5 font-medium transition ${tab === k ? 'bg-card text-gray-900 shadow-sm' : 'text-gray-500 hover:text-gray-900'}`}>
            <I className="size-4" /> {l} <span className="rounded-full bg-[#ecebf3] px-1.5 text-[11px] text-gray-500 dark:bg-white/10">{n}</span>
          </button>
        ))}
      </div>

      {loading ? (
        <div className="space-y-2">{[0, 1, 2].map((i) => <div key={i} className="sf-skeleton h-16" />)}</div>
      ) : tab === 'users' ? (
        members.length === 0 ? (
          <div className="rounded-2xl bg-card p-10 text-center shadow-sf-card ring-1 ring-[#e6e5ef] dark:ring-white/8">
            <Users className="mx-auto size-8 text-[#8a80d9]" />
            <p className="mt-3 font-semibold text-gray-900">No users yet</p>
            <p className="mx-auto mt-1 max-w-sm text-sm text-gray-500">Give your manager, receptionist or cashier their own login. You choose their role and which locations they can use.</p>
            <Button className="mt-4 gap-1.5" onClick={() => setUserDialog('new')}><UserPlus className="size-4" /> Add the first user</Button>
          </div>
        ) : (
          <div className="overflow-hidden rounded-2xl bg-card shadow-sf-card ring-1 ring-[#e6e5ef] dark:ring-white/8">
            <table className="w-full text-sm">
              <thead className="border-b border-[#efeef5] bg-[#faf9fd] text-left dark:border-white/8 dark:bg-white/3">
                <tr><th className="px-4 py-2.5">User</th><th className="px-4 py-2.5">Role</th><th className="hidden px-4 py-2.5 md:table-cell">Locations</th><th className="hidden px-4 py-2.5 lg:table-cell">Last active</th><th className="px-4 py-2.5" /></tr>
              </thead>
              <tbody>
                {members.map((m) => {
                  const r = m.role_id ? roleById.get(m.role_id) : undefined
                  const linked = m.staff_id ? staff.find((s) => s.id === m.staff_id)?.name : null
                  return (
                    <tr key={m.id} className={`border-b border-[#efeef5] last:border-0 dark:border-white/6 ${m.status !== 'active' ? 'opacity-60' : ''}`}>
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-3">
                          <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-[#ecebf5] text-xs font-semibold text-[#3c3591]">
                            {(m.display_name || m.email).slice(0, 2).toUpperCase()}
                          </span>
                          <div className="min-w-0">
                            <p className="truncate font-semibold text-gray-900">{m.display_name || m.email.split('@')[0]}{m.status !== 'active' && <span className="ml-2 text-xs font-normal text-gray-500">(deactivated)</span>}</p>
                            <p className="truncate text-xs text-gray-500">{m.email}{linked ? ` · staff profile: ${linked}` : ''}</p>
                          </div>
                        </div>
                      </td>
                      <td className="px-4 py-3">
                        {r ? <span className="inline-flex items-center gap-1 rounded-full bg-[#efeefb] px-2.5 py-0.5 text-xs font-medium text-[#3c3591] dark:bg-white/10 dark:text-white">{r.name}</span>
                           : <span className="text-xs text-amber-700">No role</span>}
                      </td>
                      <td className="hidden px-4 py-3 text-gray-600 md:table-cell">{branchText(m.branch_ids)}</td>
                      <td className="hidden px-4 py-3 text-gray-500 lg:table-cell">{m.last_active_at ? formatDistanceToNow(new Date(m.last_active_at), { addSuffix: true }) : 'Never signed in'}</td>
                      <td className="px-4 py-3">
                        <div className="flex justify-end gap-1">
                          <Button size="icon-sm" variant="ghost" title="Edit" onClick={() => setUserDialog(m)}><Pencil className="size-4" /></Button>
                          {m.member_user_id && <Button size="icon-sm" variant="ghost" title="Reset password" onClick={() => setResetFor(m)}><KeyRound className="size-4" /></Button>}
                          <Button size="icon-sm" variant="ghost" title={m.status === 'active' ? 'Deactivate' : 'Re-activate'} onClick={() => toggle(m)}>{m.status === 'active' ? <Lock className="size-4" /> : <Check className="size-4" />}</Button>
                          <Button size="icon-sm" variant="ghost" title="Remove" className="text-red-600 hover:bg-red-50" onClick={() => remove(m)}><Trash2 className="size-4" /></Button>
                        </div>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )
      ) : (
        <div className="grid gap-4 md:grid-cols-2">
          {roles.length === 0 && (
            <div className="rounded-2xl border border-dashed border-[#cfcbf2] p-6 md:col-span-2">
              <p className="font-semibold text-gray-900">Create the roles your salon needs</p>
              <p className="mt-1 text-sm text-gray-500">A role is a set of permissions — what someone can see and do. Start from scratch, or from one of these and change anything:</p>
              <div className="mt-3 flex flex-wrap gap-2">
                {ROLE_TEMPLATES.map((t) => <Button key={t.name} size="sm" variant="outline" onClick={() => setRoleDialog(t)}>{t.name}</Button>)}
                <Button size="sm" onClick={() => setRoleDialog('new')} className="gap-1.5"><Plus className="size-4" /> From scratch</Button>
              </div>
            </div>
          )}
          {roles.map((r) => (
            <div key={r.id} className="rounded-2xl bg-card p-5 shadow-sf-card ring-1 ring-[#e6e5ef] dark:ring-white/8">
              <div className="flex items-start gap-3">
                <span className="flex size-10 items-center justify-center rounded-xl bg-[#f1f0f7] text-[#3c3591]"><ShieldCheck className="size-5" /></span>
                <div className="min-w-0 flex-1">
                  <p className="font-semibold text-gray-900">{r.name}</p>
                  <p className="text-xs text-gray-500">{usersPerRole.get(r.id) ?? 0} user{(usersPerRole.get(r.id) ?? 0) === 1 ? '' : 's'}{r.description ? ` · ${r.description}` : ''}</p>
                </div>
                <Button size="icon-sm" variant="ghost" onClick={() => setRoleDialog(r)} title="Edit role"><Pencil className="size-4" /></Button>
              </div>
              <div className="mt-3 flex flex-wrap gap-1.5">
                <span className="inline-flex items-center gap-1 rounded-full bg-[#fdf0f6] px-2 py-0.5 text-[11.5px] font-medium text-[#941c5a]">
                  <Eye className="size-3" /> {r.appointment_scope === 'own' ? 'Own appointments only' : 'All appointments in their locations'}
                </span>
                {r.permissions.includes('orders_refund') && <span className="rounded-full bg-[#fde2e2] px-2 py-0.5 text-[11.5px] font-medium text-[#b42318]">Can refund</span>}
                {r.permissions.filter((p) => p !== 'orders_refund').map((p) => ACCESS_LABEL[p] && (
                  <span key={p} className="rounded-full bg-[#f2f1fc] px-2 py-0.5 text-[11.5px] text-[#3f3797] dark:bg-white/8 dark:text-white/80">{ACCESS_LABEL[p]}</span>
                ))}
              </div>
            </div>
          ))}
          {roles.length > 0 && <p className="text-xs text-gray-500 md:col-span-2">{OWNER_ONLY.join(', ')} are always owner-only. Templates: {ROLE_TEMPLATES.map((t, i) => <button key={t.name} type="button" className="text-primary hover:underline" onClick={() => setRoleDialog(t)}>{t.name}{i < ROLE_TEMPLATES.length - 1 ? ',' : ''} </button>)}</p>}
        </div>
      )}

      {userDialog && (
        <UserDialog
          member={userDialog === 'new' ? null : userDialog}
          roles={roles} branches={branches} staff={staff}
          onClose={() => setUserDialog(null)}
          onCreated={(c) => { setUserDialog(null); if (c) setCredentials(c); void load() }}
        />
      )}
      {roleDialog && (
        <RoleDialog
          role={roleDialog === 'new' || !('id' in roleDialog) ? null : roleDialog}
          template={roleDialog !== 'new' && !('id' in roleDialog) ? roleDialog : null}
          ownerId={ownerId}
          inUse={roleDialog !== 'new' && 'id' in roleDialog ? usersPerRole.get(roleDialog.id) ?? 0 : 0}
          onClose={() => setRoleDialog(null)}
          onSaved={() => { setRoleDialog(null); void load() }}
        />
      )}
      {credentials && (
        <Dialog open onOpenChange={(o) => { if (!o) setCredentials(null) }}>
          <DialogContent className="sm:max-w-md">
            <DialogHeader><DialogTitle>User created</DialogTitle></DialogHeader>
            <p className="text-sm text-gray-600">Share these sign-in details with them. They can change the password after signing in.</p>
            <div className="space-y-2 rounded-xl bg-[#f6f5fb] p-3 font-mono text-sm dark:bg-white/5">
              <p>Email: {credentials.email}</p>
              {credentials.password && <p>Password: {credentials.password}</p>}
            </div>
            <DialogFooter>
              <Button variant="outline" size="sm" className="gap-1.5" onClick={() => { void navigator.clipboard.writeText(`SnipForce sign-in\n${window.location.origin}/login\nEmail: ${credentials.email}${credentials.password ? `\nPassword: ${credentials.password}` : ''}`); toast.success('Copied') }}><Copy className="size-4" /> Copy</Button>
              <Button size="sm" onClick={() => setCredentials(null)}>Done</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
      {resetFor && <ResetDialog member={resetFor} onClose={() => setResetFor(null)} />}
    </div>
  )
}

function UserDialog({ member, roles, branches, staff, onClose, onCreated }: {
  member: Member | null; roles: Role[]; branches: Ref[]; staff: Ref[]
  onClose: () => void; onCreated: (c: { email: string; password: string } | null) => void
}) {
  const [name, setName] = useState(member?.display_name ?? '')
  const [email, setEmail] = useState(member?.email ?? '')
  const [password, setPassword] = useState(() => genPassword())
  const [roleId, setRoleId] = useState(member?.role_id ?? roles.find((r) => r.name === 'Cashier')?.id ?? roles[0]?.id ?? '')
  const [allBranches, setAllBranches] = useState(!member?.branch_ids || member.branch_ids.length === 0)
  const [branchIds, setBranchIds] = useState<string[]>(member?.branch_ids ?? (branches.length === 1 ? [] : []))
  const [staffId, setStaffId] = useState(member?.staff_id ?? '')
  const [saving, setSaving] = useState(false)
  const role = roles.find((r) => r.id === roleId)

  async function save() {
    if (!name.trim()) { toast.error('Enter their name'); return }
    if (!member && !/^\S+@\S+\.\S+$/.test(email.trim())) { toast.error('Enter a valid email'); return }
    if (!member && password.length < 8) { toast.error('Password must be at least 8 characters'); return }
    if (!allBranches && branchIds.length === 0) { toast.error('Choose at least one location'); return }
    const access = { roleId, branchIds: allBranches ? null : branchIds, staffId: staffId || null }
    setSaving(true)
    const res = member
      ? await updateTeamMember(member.id, name, access)
      : await createTeamMember(name, email, password, access)
    setSaving(false)
    if ('error' in res && res.error) { toast.error(res.error); return }
    toast.success(member ? 'User updated' : 'User created')
    const created = res as { email?: string; password?: string | null }
    onCreated(!member && created.email ? { email: created.email, password: created.password ?? '' } : null)
  }

  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose() }}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader><DialogTitle>{member ? 'Edit user' : 'Add user'}</DialogTitle></DialogHeader>
        <div className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5"><Label htmlFor="u-n">Name</Label><Input id="u-n" value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Sara Ahmed" /></div>
            <div className="space-y-1.5"><Label htmlFor="u-e">Email (sign-in)</Label><Input id="u-e" type="email" value={email} disabled={!!member} onChange={(e) => setEmail(e.target.value)} placeholder="sara@salon.com" /></div>
          </div>
          {!member && (
            <div className="space-y-1.5">
              <Label htmlFor="u-p">Password</Label>
              <div className="flex gap-2"><Input id="u-p" value={password} onChange={(e) => setPassword(e.target.value)} className="font-mono" /><Button type="button" variant="outline" size="sm" onClick={() => setPassword(genPassword())}>New</Button></div>
            </div>
          )}
          <div className="space-y-1.5">
            <Label htmlFor="u-r">Role</Label>
            {roles.length === 0 && <p className="text-xs text-amber-700">Create a role first (Roles tab) — it decides what this user can see and do.</p>}
            <select id="u-r" className={selectCls} value={roleId} onChange={(e) => setRoleId(e.target.value)}>
              {roles.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
            </select>
            {role && (
              <p className="text-[12.5px] text-gray-500">
                {role.appointment_scope === 'own' ? 'Sees only appointments assigned to them' : 'Sees all appointments in their locations'} · {role.permissions.map((p) => ACCESS_LABEL[p]).filter(Boolean).join(', ') || 'no pages'}
              </p>
            )}
          </div>
          {branches.length > 1 && (
            <div className="space-y-1.5">
              <Label>Locations</Label>
              <div className="grid grid-cols-2 gap-1 rounded-[11px] bg-[#ecebf3] p-[3px] text-sm dark:bg-muted">
                <button type="button" onClick={() => setAllBranches(true)} className={`rounded-[8px] px-3 py-1.5 ${allBranches ? 'bg-card font-medium shadow-sm' : 'text-gray-500'}`}>All locations</button>
                <button type="button" onClick={() => setAllBranches(false)} className={`rounded-[8px] px-3 py-1.5 ${!allBranches ? 'bg-card font-medium shadow-sm' : 'text-gray-500'}`}>Selected locations</button>
              </div>
              {!allBranches && (
                <div className="grid gap-1.5 rounded-xl border border-[#e6e5ef] p-2.5 sm:grid-cols-2 dark:border-white/10">
                  {branches.map((b) => (
                    <label key={b.id} className="flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-sm hover:bg-[#f7f6fd] dark:hover:bg-white/5">
                      <input type="checkbox" className="size-4" checked={branchIds.includes(b.id)}
                        onChange={(e) => setBranchIds(e.target.checked ? [...branchIds, b.id] : branchIds.filter((x) => x !== b.id))} />
                      <Building2 className="size-3.5 text-gray-400" /> {b.name}
                    </label>
                  ))}
                </div>
              )}
              <p className="text-[12px] text-gray-500">They only see and work with these locations: bookings, sales, orders, shifts and cash drawer, clients served there, staff who work there, expenses and reports. Anything they record goes to one of them.</p>
            </div>
          )}
          <div className="space-y-1.5">
            <Label htmlFor="u-s">Staff profile <span className="font-normal text-gray-400">{role?.appointment_scope === 'own' ? '(required for this role)' : '(optional)'}</span></Label>
            <select id="u-s" className={selectCls} value={staffId} onChange={(e) => setStaffId(e.target.value)}>
              <option value="">Not linked</option>
              {staff.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
            <p className="text-[12px] text-gray-500">Link only if this person also performs services, so “own appointments” knows which are theirs.</p>
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" size="sm" onClick={onClose}>Cancel</Button>
          <Button size="sm" onClick={save} disabled={saving || !roleId} className="gap-1.5">{saving && <Loader2 className="size-4 animate-spin" />} {member ? 'Save changes' : 'Create user'}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function RoleDialog({ role, template, ownerId, inUse, onClose, onSaved }: {
  role: Role | null; template: (typeof ROLE_TEMPLATES)[number] | null; ownerId: string; inUse: number; onClose: () => void; onSaved: () => void
}) {
  const askConfirm = useConfirm()
  const [name, setName] = useState(role?.name ?? template?.name ?? '')
  const [description, setDescription] = useState(role?.description ?? template?.description ?? '')
  const [perms, setPerms] = useState<string[]>(role?.permissions ?? template?.permissions ?? ['calendar', 'appointments'])
  const [scope, setScope] = useState<'all' | 'own'>(role?.appointment_scope ?? template?.scope ?? 'all')
  const [saving, setSaving] = useState(false)
  const allKeys = PERMISSION_GROUPS.flatMap((g) => g.modules.flatMap((m) => [m.page.key, ...m.actions.map((x) => x.key)]))

  async function save() {
    if (!name.trim()) { toast.error('Give the role a name'); return }
    setSaving(true)
    const supabase = createClient()
    // 'v2' marks a role made with the detailed permissions (the database adds nothing to it)
    const list = [...new Set([...perms.filter((p) => allKeys.includes(p)), 'v2'])]
    const row = { owner_id: ownerId, name: name.trim(), description: description.trim() || null, permissions: list, appointment_scope: scope }
    const { error } = role ? await supabase.from('team_roles').update(row).eq('id', role.id) : await supabase.from('team_roles').insert(row)
    setSaving(false)
    if (error) { toast.error(/duplicate|unique/i.test(error.message) ? 'A role with that name already exists' : error.message); return }
    toast.success(role ? (inUse ? `Role updated — ${inUse} user${inUse === 1 ? '' : 's'} see the change next time a page loads` : 'Role updated') : 'Role created')
    onSaved()
  }
  async function remove() {
    if (!role) return
    if (inUse > 0) { toast.error('Move its users to another role first'); return }
    if (!(await askConfirm({ title: `Delete the role “${role.name}”?`, confirmLabel: 'Delete', danger: true }))) return
    const { error } = await createClient().from('team_roles').delete().eq('id', role.id)
    if (error) { toast.error(error.message); return }
    toast.success('Role deleted'); onSaved()
  }

  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose() }}>
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader><DialogTitle>{role ? 'Edit role' : 'New role'}</DialogTitle></DialogHeader>
        <div className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5"><Label htmlFor="r-n">Role name</Label><Input id="r-n" value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Senior cashier" /></div>
            <div className="space-y-1.5"><Label htmlFor="r-d">Description <span className="font-normal text-gray-400">(optional)</span></Label><Input id="r-d" value={description} onChange={(e) => setDescription(e.target.value)} /></div>
          </div>
          <div className="space-y-1.5">
            <Label>Appointments they can see</Label>
            <div className="grid gap-2 sm:grid-cols-2">
              {([['all', 'All appointments in their locations', 'Front desk, cashiers, managers'], ['own', 'Only appointments assigned to them', 'Stylists with a login']] as const).map(([v, t, h]) => (
                <button key={v} type="button" onClick={() => setScope(v)}
                  className={`rounded-xl border p-3 text-left transition ${scope === v ? 'border-[#8a80d9] bg-[#f7f6fd] ring-2 ring-[#6a5fc9]/15 dark:bg-white/5' : 'border-[#e6e5ef] hover:border-[#cfcbf2] dark:border-white/10'}`}>
                  <p className="text-sm font-semibold text-gray-900">{t}</p><p className="text-xs text-gray-500">{h}</p>
                </button>
              ))}
            </div>
          </div>
          <div>
            <div className="mb-1.5 flex items-center justify-between">
              <Label>What they can see and do</Label>
              <div className="flex gap-2 text-xs">
                <button type="button" className="text-primary hover:underline" onClick={() => setPerms(allKeys)}>Everything</button>
                <button type="button" className="text-gray-500 hover:underline" onClick={() => setPerms([])}>Clear</button>
              </div>
            </div>
            <div className="divide-y divide-[#efeef5] rounded-xl border border-[#e6e5ef] dark:divide-white/8 dark:border-white/10">
              {PERMISSION_GROUPS.map((g) => (
                <div key={g.group} className="p-3">
                  <p className="mb-1.5 text-xs font-semibold text-gray-500">{g.group}</p>
                  <div className="grid gap-x-4 gap-y-2 sm:grid-cols-2">
                    {g.modules.map((m) => {
                      const on = perms.includes(m.page.key)
                      return (
                        <div key={m.key} className="rounded-lg p-1.5">
                          <label className="flex cursor-pointer items-start gap-2 text-sm" title={m.page.hint}>
                            <input type="checkbox" className="mt-0.5 size-4" checked={on} onChange={(e) => setPerms(togglePerm(perms, m.page.key, e.target.checked))} aria-label={`${m.label}: ${m.page.label}`} />
                            <span><span className="font-medium text-gray-900">{m.label}</span>
                              <span className="block text-[12px] text-gray-500">{m.page.label}{m.page.hint ? ` — ${m.page.hint}` : ''}</span></span>
                          </label>
                          {m.actions.map((x) => (
                            <label key={x.key} className={`ml-6 mt-1 flex items-start gap-2 text-[13px] ${on ? 'cursor-pointer' : 'opacity-50'}`} title={x.hint}>
                              <input type="checkbox" className="mt-0.5 size-3.5" disabled={!on} checked={perms.includes(x.key)} onChange={(e) => setPerms(togglePerm(perms, x.key, e.target.checked))} aria-label={`${m.label}: ${x.label}`} />
                              <span className={x.sensitive ? 'text-[#b42318]' : 'text-gray-700'}>{x.label}{x.hint && <span className="block text-[11.5px] text-gray-400">{x.hint}</span>}</span>
                            </label>
                          ))}
                        </div>
                      )
                    })}
                  </div>
                </div>
              ))}
            </div>
            <p className="mt-1.5 text-xs text-gray-500">Always yours only: {OWNER_ONLY.join(', ')}. Which locations each person can use is set on the user.</p>
          </div>
        </div>
        <DialogFooter className="sm:justify-between">
          {role ? <Button variant="ghost" size="sm" className="text-red-600 hover:bg-red-50" onClick={remove}><Trash2 className="size-4" /> Delete role</Button> : <span />}
          <div className="flex gap-2">
            <Button variant="outline" size="sm" onClick={onClose}>Cancel</Button>
            <Button size="sm" onClick={save} disabled={saving} className="gap-1.5">{saving && <Loader2 className="size-4 animate-spin" />} {role ? 'Save role' : 'Create role'}</Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function ResetDialog({ member, onClose }: { member: Member; onClose: () => void }) {
  const [pw, setPw] = useState(() => genPassword())
  const [saving, setSaving] = useState(false)
  async function save() {
    setSaving(true)
    const res = await resetTeamMemberPassword(member.id, member.member_user_id ?? '', pw)
    setSaving(false)
    if (res.error) { toast.error(res.error); return }
    void navigator.clipboard?.writeText(pw)
    toast.success('Password changed and copied')
    onClose()
  }
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose() }}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader><DialogTitle>Reset password</DialogTitle></DialogHeader>
        <p className="text-sm text-gray-600">New password for {member.display_name || member.email}:</p>
        <div className="flex gap-2"><Input value={pw} onChange={(e) => setPw(e.target.value)} className="font-mono" /><Button variant="outline" size="sm" onClick={() => setPw(genPassword())}>New</Button></div>
        <DialogFooter>
          <Button variant="outline" size="sm" onClick={onClose}>Cancel</Button>
          <Button size="sm" onClick={save} disabled={saving} className="gap-1.5">{saving && <Loader2 className="size-4 animate-spin" />} Set password</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
