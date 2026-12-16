'use client'

import { cn } from '@/lib/utils'

/**
 * On/off switch used across Settings. The knob is positioned from a fixed left edge and moves
 * exactly one knob-width, so it always sits inside the track in both states.
 */
export function Switch({ checked, onCheckedChange, id, disabled, className, ...aria }: {
  checked: boolean
  onCheckedChange: (v: boolean) => void
  id?: string
  disabled?: boolean
  className?: string
  'aria-label'?: string
  'aria-labelledby'?: string
  'aria-describedby'?: string
}) {
  return (
    <button
      id={id}
      type="button"
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      onClick={() => onCheckedChange(!checked)}
      className={cn(
        'relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full p-0 transition-colors duration-200',
        'outline-none focus-visible:ring-4 focus-visible:ring-primary/20 disabled:cursor-not-allowed disabled:opacity-50',
        checked ? 'bg-primary' : 'bg-gray-300 dark:bg-white/20',
        className,
      )}
      {...aria}
    >
      <span
        aria-hidden
        className={cn(
          'pointer-events-none absolute top-0.5 left-0.5 block size-5 rounded-full bg-white shadow-sm ring-0 transition-transform duration-200 motion-reduce:transition-none',
          checked ? 'translate-x-5' : 'translate-x-0',
        )}
      />
    </button>
  )
}
