'use client'

import { createContext, useContext } from 'react'
import type { UserRole } from '@/lib/types'
import type { FeatureMap } from '@/lib/features-core'

export interface UserCtx {
  role: UserRole
  ownerId: string
  staffId?: string
  permissions?: string[] | null
  enabledModules?: string[] | null
  isOwner: boolean
  displayName?: string | null
  /** Locations this user may use; null/undefined = all */
  branchIds?: string[] | null
  /** Settings → Features switches */
  features?: FeatureMap
}

const defaultCtx: UserCtx = { role: 'owner', ownerId: '', isOwner: true }
export const RoleContext = createContext<UserCtx>(defaultCtx)
export const useUserContext = () => useContext(RoleContext)

export function RoleProvider({ value, children }: { value: UserCtx; children: React.ReactNode }) {
  return <RoleContext.Provider value={value}>{children}</RoleContext.Provider>
}
