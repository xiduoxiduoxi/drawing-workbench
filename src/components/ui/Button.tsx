import type { ComponentProps } from 'react'
import { cn } from '@/lib/cn'

const variants = {
  primary: 'bg-accent text-accent-ink hover:brightness-105',
  soft: 'bg-accent-soft text-accent hover:bg-mist',
  secondary: 'bg-panel text-txt border-line hover:border-line2 hover:bg-subtle',
  ghost: 'text-muted hover:bg-subtle hover:text-txt',
  danger: 'bg-bad-soft text-bad hover:bg-bad/15',
  icon: 'text-muted hover:bg-subtle hover:text-accent',
}

export interface ButtonProps extends ComponentProps<'button'> {
  variant?: keyof typeof variants
  size?: 'xs' | 'sm' | 'md'
}

export function Button({ type = 'button', variant = 'secondary', size = 'md', className, ...props }: ButtonProps) {
  return <button type={type} data-size={size} data-variant={variant}
    className={cn('wb-btn wb-focus inline-flex items-center justify-center rounded-control',
      'border border-transparent', variants[variant], className)} {...props} />
}
