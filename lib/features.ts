'use client'

import { useUserContext } from '@/components/RoleContext'
import { DEFAULT_FEATURES, type FeatureMap } from './features-core'

export * from './features-core'

/** The salon's feature switches (loaded with the page; defaults before the 10 Dec database update). */
export function useFeatures(_ownerId?: string | null): { features: FeatureMap; ready: boolean } {
  const ctx = useUserContext()
  return { features: ctx.features ?? DEFAULT_FEATURES, ready: true }
}
