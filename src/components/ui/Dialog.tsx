import * as Radix from '@radix-ui/react-dialog'
import { X } from 'lucide-react'
import { useState, type ReactElement, type ReactNode } from 'react'
import { Button } from './Button'
import { cn } from '@/lib/cn'

interface DialogProps extends Omit<Radix.DialogProps, 'modal'> {
  variant?: 'modal' | 'sheet' | 'palette'
  onCloseAutoFocus?: Radix.DialogContentProps['onCloseAutoFocus']
  title: ReactNode
  description?: ReactNode
  trigger?: ReactElement
  className?: string
}

export function Dialog({ title, description, trigger, children, variant = 'modal', className,
  open, defaultOpen = false, onOpenChange, onCloseAutoFocus }: DialogProps) {
  const [internalOpen, setInternalOpen] = useState(defaultOpen)
  function change(next: boolean) {
    if (open === undefined) setInternalOpen(next)
    onOpenChange?.(next)
  }

  return (
    <Radix.Root open={open ?? internalOpen} onOpenChange={change}>
      {trigger && <Radix.Trigger asChild>{trigger}</Radix.Trigger>}
      <Radix.Portal>
        <Radix.Overlay className="wb-overlay" onMouseDown={event => {
          if (event.button !== 0 || event.ctrlKey || event.target !== event.currentTarget) return
          event.preventDefault()
          change(false)
        }} />
        <Radix.Content className={cn('wb-dialog bg-elevated text-txt', className)} data-variant={variant}
          {...(!description && { 'aria-describedby': undefined })}
          onCloseAutoFocus={onCloseAutoFocus}
          onPointerDownOutside={event => event.preventDefault()}>
          {variant === 'palette' ? <Radix.Title className="sr-only">{title}</Radix.Title> : (
            <div className="flex items-center justify-between gap-3">
              <Radix.Title className="m-0 text-base">{title}</Radix.Title>
              <Radix.Close asChild><Button variant="icon" size="sm" aria-label="关闭"><X size={17} /></Button></Radix.Close>
            </div>
          )}
          {description && <Radix.Description className="text-muted">{description}</Radix.Description>}
          {children}
        </Radix.Content>
      </Radix.Portal>
    </Radix.Root>
  )
}
