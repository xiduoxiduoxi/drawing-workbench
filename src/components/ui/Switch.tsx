import * as Radix from '@radix-ui/react-switch'
import type { ComponentProps } from 'react'
import { cn } from '@/lib/cn'

export function Switch({ className, ...props }: ComponentProps<typeof Radix.Root>) {
  return (
    <Radix.Root className={cn('wb-switch wb-focus rounded-full bg-line2 data-[state=checked]:bg-accent', className)} {...props}>
      <Radix.Thumb className="block size-4 rounded-full bg-panel" />
    </Radix.Root>
  )
}
