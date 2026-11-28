import * as React from 'react'
import { cn } from '@/lib/utils'

export type TextareaProps = React.TextareaHTMLAttributes<HTMLTextAreaElement>

const Textarea = React.forwardRef<HTMLTextAreaElement, TextareaProps>(
  ({ className, ...props }, ref) => {
    return (
      <textarea
        className={cn(
          'flex min-h-[72px] w-full rounded-[10px] border border-input bg-card px-3 py-2 text-sm shadow-[0_1px_2px_rgb(23_22_58/0.04)] transition-[border-color,box-shadow] placeholder:text-muted-foreground hover:border-[#c9c7da] focus-visible:outline-none focus-visible:border-[#8a80d9] focus-visible:ring-4 focus-visible:ring-[#6a5fc9]/15 dark:bg-input/30 disabled:cursor-not-allowed disabled:opacity-50',
          className
        )}
        ref={ref}
        {...props}
      />
    )
  }
)
Textarea.displayName = 'Textarea'

export { Textarea }
