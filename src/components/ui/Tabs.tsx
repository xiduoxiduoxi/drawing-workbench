import * as Radix from '@radix-ui/react-tabs'
import type { ComponentProps } from 'react'
import { cn } from '@/lib/cn'

type TabsProps = ComponentProps<typeof Radix.Root> & { variant?: 'pill' | 'underline' }

export function Tabs({ variant = 'pill', ...props }: TabsProps) {
  return <Radix.Root data-tabs={variant} {...props} />
}

export function TabsList({ className, ...props }: ComponentProps<typeof Radix.List>) {
  return <Radix.List className={cn('wb-tabs inline-flex gap-1', className)} {...props} />
}

export function TabsTrigger({ className, ...props }: ComponentProps<typeof Radix.Trigger>) {
  return <Radix.Trigger className={cn('wb-tab wb-focus text-muted', className)} {...props} />
}

export const TabsContent = Radix.Content
