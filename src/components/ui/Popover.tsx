import * as Pop from '@radix-ui/react-popover'
import type { ComponentProps } from 'react'
import { cn } from '@/lib/cn'

export const Popover = Pop.Root
export const PopoverTrigger = Pop.Trigger
export const PopoverClose = Pop.Close

export function PopoverContent({ className, ...props }: ComponentProps<typeof Pop.Content>) {
  return (
    <Pop.Portal>
      <Pop.Content sideOffset={8} collisionPadding={10}
        className={cn('wb-popup bg-glass rounded-panel text-txt p-4', className)} {...props} />
    </Pop.Portal>
  )
}
