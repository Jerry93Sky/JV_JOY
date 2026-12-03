import { useState, type ReactNode } from 'react'
import api from '@/api/client'

const previewTypes = new Set(['application/pdf', 'image/png', 'image/jpeg', 'image/gif', 'image/webp'])

export function PrivateFileButton({ url, name, children, download = false, className }: {
  url: string; name: string; children?: ReactNode; download?: boolean; className?: string
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function fetchFile() {
    if (busy) return
    setBusy(true)
    setError('')
    let tab: Window | null = null
    try {
      if (!url.startsWith('/uploads/')) throw new Error('Unsupported file reference')
      if (!download) {
        tab = window.open('about:blank', '_blank')
        if (tab) tab.opener = null
      }
      const { data } = await api.get<Blob>(url, {
        responseType: 'blob',
        params: download ? { download: '1' } : {},
        timeout: 120_000,
      })
      const inline = tab && previewTypes.has(data.type)
      const blob = URL.createObjectURL(inline ? data : new Blob([data], { type: 'application/octet-stream' }))
      if (inline && tab) {
        tab.location.replace(blob)
      } else {
        tab?.close()
        const link = document.createElement('a')
        link.href = blob
        link.download = name
        document.body.append(link)
        link.click()
        link.remove()
      }
      window.setTimeout(() => URL.revokeObjectURL(blob), 60_000)
    } catch {
      tab?.close()
      setError('Файл недоступен. Проверьте права доступа.')
    } finally { setBusy(false) }
  }
  return <span className={className}>
    <button type="button" disabled={busy} onClick={() => void fetchFile()} aria-label={download ? 'Скачать ' + name : undefined}
      className="max-w-full truncate text-left hover:underline disabled:opacity-50">
      {busy ? 'Загрузка…' : children ?? name}
    </button>
    {error && <span role="alert" className="block text-xs text-destructive">{error}</span>}
  </span>
}
