'use client'

import { Toaster as Sonner, type ToasterProps } from 'sonner'
import { useDomTheme } from '@/hooks/useDomTheme'

// Toasts from the "10 · Building blocks" board: a white (or dark) card with a
// soft status tile on the left and one action on the right.
const Toaster = ({ ...props }: ToasterProps) => {
  const theme = useDomTheme()

  return (
    <Sonner
      theme={theme}
      className="toaster group"
      toastOptions={{
        classNames: {
          toast:
            '!rounded-[var(--r-card)] !border !border-glass-edge !bg-glass-strong !text-fg !shadow-[var(--shadow-float)] !font-sans backdrop-blur-2xl !gap-3 !px-4 !py-3.5',
          title: '!text-[15px] !font-extrabold !text-fg',
          description: '!text-sm !font-medium !text-fg-2',
          actionButton:
            '!h-[34px] !rounded-full !bg-accent-soft !px-3.5 !text-[13px] !font-bold !text-accent-ink',
          cancelButton:
            '!h-[34px] !rounded-full !bg-surface-2 !px-3.5 !text-[13px] !font-bold !text-fg',
          closeButton: '!border-hairline !bg-surface !text-fg-2',
          success: '[&_[data-icon]]:!text-ok-ink',
          error: '[&_[data-icon]]:!text-danger-ink',
          warning: '[&_[data-icon]]:!text-warn-ink',
          info: '[&_[data-icon]]:!text-info-ink',
        },
      }}
      {...props}
    />
  )
}

export { Toaster }
