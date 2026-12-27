// Plans set the location and staff limits a business gets when you assign one in the admin panel.
// (Prices and online checkout were removed: plans are agreed with each customer after a demo.)

export type Plan = {
  id: string
  name: string
  tagline: string | null
  description: string | null
  max_branches: number | null
  max_staff: number | null
  extra_branch_allowed: boolean
  extra_staff_allowed: boolean
  contact_sales: boolean
  recommend_min_branches: number | null
  recommend_min_staff: number | null
  modules: string[]
  features: string[]
  highlight: boolean
  is_public: boolean
  is_active: boolean
  sort_order: number
  trial_days: number
}
