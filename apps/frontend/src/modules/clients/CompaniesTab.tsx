import { useState, useEffect, useRef } from 'react'
import { canManageBms } from '@bms/shared'
import { useAuthStore } from '@/store/authStore'
import { rowEdit } from '@/lib/row-edit'
import { Plus, Pencil, Trash2, Percent } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useCompanies, useDeleteCompany, type Company } from '@/api/companies'
import CompanyDialog from './CompanyDialog'
import CompanyCard from './CompanyCard'

const COMPANY_TYPE_LABELS: Record<string, string> = {
  OOO: 'ООО', IP: 'ИП', AO: 'АО', SZ: 'СЗ', AGENT: 'Агент',
}

export default function CompaniesTab({ search, openCompanyId }: { search: string; openCompanyId?: string | null }) {
  const manager = canManageBms(useAuthStore(state => state.user?.role))
  const { data: companies = [], isLoading } = useCompanies(search || undefined)
  const deleteCompany = useDeleteCompany()
  const [editing, setEditing] = useState<Company | null>(null)
  const [creating, setCreating] = useState(false)
  const [viewingId, setViewingId] = useState<string | null>(null)
  const clickTimer = useRef<ReturnType<typeof setTimeout>>()
  useEffect(() => () => clearTimeout(clickTimer.current), [])

  // Открываем компанию по id из URL
  useEffect(() => {
    if (openCompanyId) setViewingId(openCompanyId)
  }, [openCompanyId])

  if (viewingId) {
    return <CompanyCard companyId={viewingId} onBack={() => setViewingId(null)} onEdit={() => { const c = companies.find(x => x.id === viewingId); if (c) setEditing(c); setViewingId(null) }} />
  }

  if (isLoading) return <div className="text-muted-foreground text-sm">Загрузка...</div>

  return (
    <div>
      <div className="flex justify-end mb-3">
        <Button size="sm" onClick={() => setCreating(true)}>
          <Plus size={15} className="mr-1" /> Добавить компанию
        </Button>
      </div>

      <p className="text-xs text-muted-foreground md:hidden">Прокрутите таблицу вправо, чтобы увидеть все действия.</p>
      <div className="border rounded-lg overflow-x-auto" role="region" aria-label="Таблица компаний, горизонтальная прокрутка" tabIndex={0}>
        <table className="w-full min-w-max text-sm">
          <thead className="bg-muted text-muted-foreground">
            <tr>
              <th className="text-left px-4 py-2 font-medium">Название</th>
              <th className="text-left px-4 py-2 font-medium">Тип</th>
              <th className="text-left px-4 py-2 font-medium">ИНН</th>
              <th className="text-left px-4 py-2 font-medium">Контакты</th>
              <th className="text-left px-4 py-2 font-medium">Скидка</th>
              <th className="px-4 py-2" />
            </tr>
          </thead>
          <tbody>
            {companies.length === 0 && (
              <tr><td colSpan={6} className="text-center py-8 text-muted-foreground">Компании не найдены</td></tr>
            )}
            {companies.map(c => (
              <tr key={c.id} {...rowEdit(() => { clearTimeout(clickTimer.current); setEditing(c) })} className="border-t hover:bg-muted/50 cursor-pointer" onClick={e => {
                clearTimeout(clickTimer.current)
                // Give a double click time to arrive before opening the single-click view.
                if (e.detail === 1) clickTimer.current = setTimeout(() => setViewingId(c.id), 500)
              }}>
                <td className="px-4 py-2 font-medium">{c.name}</td>
                <td className="px-4 py-2">
                  <span className="bg-secondary text-secondary-foreground text-xs px-2 py-0.5 rounded-full">
                    {COMPANY_TYPE_LABELS[c.type] || c.type}
                  </span>
                </td>
                <td className="px-4 py-2 text-muted-foreground">{c.inn || '—'}</td>
                <td className="px-4 py-2 text-muted-foreground">
                  {c.contacts?.length ?? 0} чел.
                </td>
                <td className="px-4 py-2">
                  {(c.currentDiscount ?? 0) > 0 ? (
                    <span className="flex items-center gap-1 text-green-400 font-medium">
                      <Percent size={13} />{c.currentDiscount}%
                    </span>
                  ) : '—'}
                </td>
                <td className="px-4 py-2">
                  <div className="flex gap-1 justify-end">
                    <Button variant="ghost" size="icon" onClick={e => { e.stopPropagation(); setEditing(c) }}><Pencil size={14} /></Button>
                    {manager && <Button variant="ghost" size="icon" className="text-destructive hover:text-destructive" aria-label="Удалить компанию"
                      onClick={e => { e.stopPropagation(); if (confirm('Удалить компанию?')) deleteCompany.mutate(c.id) }}>
                      <Trash2 size={14} />
                    </Button>}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {(creating || editing) && (
        <CompanyDialog
          company={editing ?? undefined}
          onClose={() => { setCreating(false); setEditing(null) }}
        />
      )}
    </div>
  )
}
