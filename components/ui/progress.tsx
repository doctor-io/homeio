import { cn } from '@/lib/utils'

type ProgressProps = {
  /** 0–100. Leave undefined for a waiting bar that sweeps. */
  value?: number
  tone?: 'accent' | 'ok' | 'warn' | 'danger'
  size?: 'sm' | 'md'
  className?: string
  label: string
}

const fills = {
  accent: 'bg-accent-fill',
  ok: 'bg-[#22A05A]',
  warn: 'bg-warn',
  danger: 'bg-danger',
}

/** Progress from the Kit: rounded track, solid fill with a light sheen while it moves. */
export function Progress({ value, tone = 'accent', size = 'md', className, label }: ProgressProps) {
  const determinate = typeof value === 'number'
  const pct = determinate ? Math.max(0, Math.min(100, value)) : 40
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={determinate ? Math.round(pct) : undefined}
      className={cn(
        'relative w-full overflow-hidden rounded-full bg-surface-3',
        size === 'sm' ? 'h-1.5' : 'h-2',
        className,
      )}
    >
      <div
        className={cn(
          'animate-homeio-sheen h-full rounded-full transition-[width] duration-300 ease-[var(--ease-open)]',
          fills[tone],
          !determinate && 'absolute inset-y-0 left-0',
        )}
        style={{ width: `${pct}%` }}
      />
    </div>
  )
}

/** A 2.5px ring spinner for a step that is running. */
export function Spinner({ size = 18, className, label = 'Loading' }: { size?: number; className?: string; label?: string }) {
  return (
    <span
      role="status"
      aria-label={label}
      className={cn(
        'animate-homeio-spin inline-block shrink-0 rounded-full border-[2.5px] border-current border-t-transparent text-accent-fill',
        className,
      )}
      style={{ width: size, height: size }}
    />
  )
}
