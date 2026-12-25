import * as Radix from '@radix-ui/react-tooltip'
import type { ReactElement, ReactNode } from 'react'

export const TooltipProvider = Radix.Provider

export function Tooltip({ children, content }: { children: ReactElement; content: ReactNode }) {
  return (
    <Radix.Root>
      <Radix.Trigger asChild>{children}</Radix.Trigger>
      <Radix.Portal>
        <Radix.Content className="wb-popup bg-elevated rounded-control px-3 py-2 text-xs text-txt"
          sideOffset={6} collisionPadding={8}>{content}</Radix.Content>
      </Radix.Portal>
    </Radix.Root>
  )
}
