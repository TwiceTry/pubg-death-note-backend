import { ref } from 'vue'

export type ToastType = 'info' | 'success' | 'error'

interface ToastItem {
  id: number
  type: ToastType
  message: string
}

const toasts = ref<ToastItem[]>([])
let seq = 0

function dismiss(id: number) {
  toasts.value = toasts.value.filter((t) => t.id !== id)
}

export function useToast() {
  function show(message: string, type: ToastType = 'info', duration = 2500) {
    const id = ++seq
    toasts.value.push({ id, type, message })
    setTimeout(() => dismiss(id), duration)
  }

  return {
    toasts,
    show,
    dismiss,
    info: (m: string) => show(m, 'info'),
    success: (m: string) => show(m, 'success'),
    error: (m: string) => show(m, 'error'),
  }
}
