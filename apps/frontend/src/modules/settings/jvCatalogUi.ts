import { isAxiosError } from 'axios'

export const priceFieldClass = 'w-full min-w-0 rounded-md border bg-background px-2 py-1.5 text-sm'

export function priceError(error: unknown) {
  if (isAxiosError(error)) {
    if (error.response?.status === 413) return 'Файл превышает лимит загрузки.'
    return error.response?.data?.error?.message ?? 'Не удалось выполнить операцию с прайсом.'
  }
  return 'Не удалось выполнить операцию с прайсом.'
}
