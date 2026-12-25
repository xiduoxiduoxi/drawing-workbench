import * as Menu from '@radix-ui/react-dropdown-menu'
import type { ComponentProps, ReactNode } from 'react'
import { cn } from '@/lib/cn'

export const DropdownMenu = Menu.Root
export const DropdownMenuTrigger = Menu.Trigger

export function DropdownMenuContent({ className, ...props }: ComponentProps<typeof Menu.Content>) {
  return (
    <Menu.Portal>
      <Menu.Content sideOffset={8} collisionPadding={10}
        className={cn('wb-popup wb-menu bg-glass text-txt rounded-panel', className)} {...props} />
    </Menu.Portal>
  )
}

type ItemProps = ComponentProps<typeof Menu.Item> & { trailing?: ReactNode }

export function DropdownMenuItem({ className, children, trailing, ...props }: ItemProps) {
  return (
    <Menu.Item className={cn('wb-item rounded-control', className)} {...props}>
      {children}
      {trailing != null && <span className="ml-auto text-muted tabular-nums text-xs">{trailing}</span>}
    </Menu.Item>
  )
}

export function DropdownMenuSeparator({ className, ...props }: ComponentProps<typeof Menu.Separator>) {
  return <Menu.Separator className={cn('my-1 h-px bg-line', className)} {...props} />
}
