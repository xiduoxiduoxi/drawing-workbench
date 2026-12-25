import type { ComponentProps } from 'react'
import { cn } from '@/lib/cn'

const tones = {
  neutral: 'bg-subtle text-muted',
  success: 'bg-ok-soft text-ok',
  warning: 'bg-warn/10 text-warn',
  danger: 'bg-bad-soft text-bad',
}

export function Badge({ tone = 'neutral', className, ...props }: ComponentProps<'span'> & { tone?: keyof typeof tones }) {
  return <span className={cn('inline-flex items-center rounded-full px-2 py-0.5 text-xs', tones[tone], className)} {...props} />
}
