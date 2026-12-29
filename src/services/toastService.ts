export type ToastType = 'ok' | 'err' | 'info'

export interface ToastAction {
  label: string
  onClick: () => void
}

export interface ToastMessage {
  id: number
  type: ToastType
  text: string
  actions?: ToastAction[]
}

type Listener = (toast: ToastMessage | null) => void

let seq = 0
let current: ToastMessage | null = null
let hideTimer: number | undefined
const listeners = new Set<Listener>()

function emit() {
  for (const fn of listeners) fn(current)
}

export function dismissToast() {
  if (hideTimer) {
    window.clearTimeout(hideTimer)
    hideTimer = undefined
  }
  if (current !== null) {
    current = null
    emit()
  }
}

export function notify(
  text: string,
  type: ToastType = 'ok',
  durationMs?: number,
  actions?: ToastAction[],
) {
  if (!text) return
  if (hideTimer) window.clearTimeout(hideTimer)
  const id = ++seq
  const effectiveDuration = durationMs ?? (actions && actions.length > 0 ? 5600 : 2800)
  current = { id, type, text, actions: actions && actions.length > 0 ? actions : undefined }
  emit()
  hideTimer = window.setTimeout(() => {
    if (current?.id === id) {
      current = null
      emit()
    }
  }, effectiveDuration)
}

export function subscribeToast(listener: Listener): () => void {
  listeners.add(listener)
  listener(current)
  return () => {
    listeners.delete(listener)
  }
}
