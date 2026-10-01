import * as React from 'react'

import { cn } from '@/lib/utils'

// 48px fields with a 16px radius; focus draws a 2px accent border, an invalid
// field a 2px red one (aria-invalid).
function Input({ className, type, ...props }: React.ComponentProps<'input'>) {
  return (
    <input
      type={type}
      data-slot="input"
      className={cn(
        'h-12 w-full min-w-0 rounded-2xl border border-line-strong bg-surface px-4 text-[15px] font-medium text-fg outline-none transition-[border-color,box-shadow] placeholder:text-fg-3 selection:bg-accent-fill selection:text-white',
        'file:inline-flex file:h-8 file:border-0 file:bg-transparent file:text-sm file:font-bold file:text-fg',
        'focus-visible:border-accent-fill focus-visible:shadow-[inset_0_0_0_1px_var(--accent-fill)]',
        'aria-invalid:border-danger-ink aria-invalid:shadow-[inset_0_0_0_1px_var(--danger-ink)]',
        'disabled:cursor-not-allowed disabled:bg-surface-2 disabled:text-fg-3',
        className,
      )}
      {...props}
    />
  )
}

export { Input }
