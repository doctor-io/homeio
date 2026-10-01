import * as React from 'react'
import { Slot } from '@radix-ui/react-slot'
import { cva, type VariantProps } from 'class-variance-authority'

import { cn } from '@/lib/utils'

// Buttons from the "10 · Building blocks" board: always pills, three heights
// (34 icon or compact, 44 normal, 52 primary call to action), bold labels.
const buttonVariants = cva(
  "inline-flex shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-full font-sans font-bold outline-none transition-[background-color,color,box-shadow,transform] duration-150 active:scale-[0.98] disabled:pointer-events-none disabled:bg-surface-3 disabled:text-fg-3 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-[18px] focus-visible:ring-[3px] focus-visible:ring-ring/40 aria-invalid:ring-[3px] aria-invalid:ring-danger/30",
  {
    variants: {
      variant: {
        default: 'bg-accent-fill font-extrabold text-white hover:bg-accent-hover',
        destructive: 'bg-danger-fill font-extrabold text-white hover:brightness-95',
        secondary: 'bg-surface-2 text-fg hover:bg-surface-3',
        tonal: 'bg-accent-soft font-extrabold text-accent-ink hover:brightness-[0.97]',
        outline: 'border border-line-strong bg-surface text-fg hover:bg-surface-2',
        ghost: 'bg-transparent text-fg hover:bg-hover',
        link: 'bg-transparent px-2 font-extrabold text-link hover:text-[var(--link-hover)]',
      },
      size: {
        sm: 'h-[34px] gap-1.5 px-3.5 text-[13px]',
        default: 'h-11 px-5 text-[15px]',
        lg: 'h-[52px] px-7 text-base',
        icon: 'size-11',
        'icon-sm': 'size-[34px]',
        'icon-lg': 'size-[52px]',
      },
    },
    defaultVariants: {
      variant: 'default',
      size: 'default',
    },
  },
)

function Button({
  className,
  variant,
  size,
  asChild = false,
  ...props
}: React.ComponentProps<'button'> &
  VariantProps<typeof buttonVariants> & {
    asChild?: boolean
  }) {
  const Comp = asChild ? Slot : 'button'

  return (
    <Comp
      data-slot="button"
      className={cn(buttonVariants({ variant, size, className }))}
      {...props}
    />
  )
}

export { Button, buttonVariants }
