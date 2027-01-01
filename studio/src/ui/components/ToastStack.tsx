import { useEffect, useRef, useState } from 'react'
import './ToastStack.css'

export type ToastType = 'info' | 'success' | 'warning' | 'error'
export interface ToastItem {
  id: string
  message: string
  type: ToastType
}

interface ToastStackProps {
  toasts: ToastItem[]
  onDismiss: (id: string) => void
  onCopy: (message: string) => void
}

const icons: Record<ToastType, string> = {
  info: 'ℹ',
  success: '✓',
  warning: '⚠',
  error: '✕',
}

export function ToastStack({ toasts, onDismiss, onCopy }: ToastStackProps) {
  const [pausedIds, setPausedIds] = useState<Set<string>>(() => new Set())
  const timers = useRef(new Map<string, {
    timer: ReturnType<typeof setTimeout>
    remaining: number
    startedAt: number
  }>())

  useEffect(() => {
    const activeIds = new Set(toasts.map(toast => toast.id))
    for (const [id, entry] of timers.current) {
      if (!activeIds.has(id)) {
        clearTimeout(entry.timer)
        timers.current.delete(id)
      }
    }
    for (const toast of toasts) {
      if (pausedIds.has(toast.id) || timers.current.has(toast.id)) continue
      const remaining = toast.type === 'error' ? 4500 : 3000
      const entry = { remaining, startedAt: Date.now(), timer: setTimeout(() => {
        timers.current.delete(toast.id)
        onDismiss(toast.id)
      }, remaining) }
      timers.current.set(toast.id, entry)
    }
  }, [toasts, pausedIds, onDismiss])

  useEffect(() => () => {
    for (const entry of timers.current.values()) clearTimeout(entry.timer)
  }, [])

  return <div className="toast-stack" aria-live="polite">
    {toasts.map(toast => <button key={toast.id} type="button"
      className={`toast-item toast-${toast.type}`} onClick={() => {
        onCopy(toast.message)
        onDismiss(toast.id)
      }}
      onMouseEnter={() => {
        const entry = timers.current.get(toast.id)
        if (entry) {
          clearTimeout(entry.timer)
          entry.remaining = Math.max(0, entry.remaining - (Date.now() - entry.startedAt))
        }
        setPausedIds(current => new Set(current).add(toast.id))
      }}
      onMouseLeave={() => {
        setPausedIds(current => {
          const next = new Set(current)
          next.delete(toast.id)
          return next
        })
        const entry = timers.current.get(toast.id)
        if (entry) {
          entry.startedAt = Date.now()
          entry.timer = setTimeout(() => {
            timers.current.delete(toast.id)
            onDismiss(toast.id)
          }, entry.remaining)
        }
      }}>
      <span className="toast-icon" aria-hidden="true">{icons[toast.type]}</span>
      <span>{toast.message}</span>
    </button>)}
  </div>
}
