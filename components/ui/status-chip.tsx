import { cn } from '@/lib/utils'

export type StatusTone = 'ok' | 'neutral' | 'info' | 'warn' | 'danger'

const tones: Record<StatusTone, { chip: string; dot: string }> = {
  ok: { chip: 'bg-ok-soft text-ok-ink', dot: 'bg-ok' },
  neutral: { chip: 'bg-surface-2 text-fg-2', dot: 'bg-fg-3' },
  info: { chip: 'bg-info-soft text-info-ink', dot: 'bg-accent-fill' },
  warn: { chip: 'bg-warn-soft text-warn-ink', dot: 'bg-warn' },
  danger: { chip: 'bg-danger-soft text-danger-ink', dot: 'bg-danger' },
}

type StatusChipProps = React.ComponentProps<'span'> & {
  tone: StatusTone
  /** A running thing gets a breathing dot. */
  pulse?: boolean
}

/** Running, Stopped, Update ready, Restarted, Crashed… (the "Status" row of the Kit). */
export function StatusChip({ tone, pulse = false, className, children, ...props }: StatusChipProps) {
  const t = tones[tone]
  return (
    <span
      data-slot="status-chip"
      className={cn(
        'inline-flex h-[30px] items-center gap-1.5 rounded-full px-3 text-[13px] font-extrabold whitespace-nowrap',
        t.chip,
        className,
      )}
      {...props}
    >
      <span
        aria-hidden
        className={cn('size-[7px] shrink-0 rounded-full', t.dot, pulse && 'animate-homeio-pulse')}
      />
      {children}
    </span>
  )
}

/** The bare dot, for rows and tiles that already carry a label. */
export function StatusDot({ tone, pulse = false, className }: { tone: StatusTone; pulse?: boolean; className?: string }) {
  return (
    <span
      aria-hidden
      className={cn('inline-block size-[9px] shrink-0 rounded-full', tones[tone].dot, pulse && 'animate-homeio-pulse', className)}
    />
  )
}
