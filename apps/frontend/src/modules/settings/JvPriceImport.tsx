import { useState } from 'react'
import api from '@/api/client'
import { Button } from '@/components/ui/button'
import { priceError, priceFieldClass } from './jvCatalogUi'

type Workbook = { sheets: string[]; sheet: string; columns: string[]; headerRow: number; suggestedColumns: Record<string, string> }
type ImportRow = { row: number; sku: string; status: string; message?: string; value?: string; previousCost?: string }
type Preview = { rows: ImportRow[]; totals: Record<string, number>; missing: string[]; valid: boolean }
const columns = { sku: 'Артикул', cost: 'Закупочная цена / СС', name: 'Наименование', unit: 'Единица',
  currency: 'Валюта', category: 'Категория', sale: 'Продажная цена' }
const statusNames: Record<string, string> = { CHANGED: 'Изменится', UNCHANGED: 'Без изменений', ERROR: 'Ошибка',
  AMBIGUOUS: 'Неоднозначно', NEW_UNMAPPED: 'Новый артикул без правила' }

export default function JvPriceImport({ versionPath, revision, reason, onApplied }: {
  versionPath: string; revision: number; reason: string; onApplied: () => void
}) {
  const [file, setFile] = useState<File>()
  const [book, setBook] = useState<Workbook>()
  const [headerRow, setHeaderRow] = useState(1)
  const [mapping, setMapping] = useState<Record<string, string>>({})
  const [preview, setPreview] = useState<{ data: Preview; revision: number }>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function send<T>(target: string, value: File, params?: object) {
    const form = new FormData()
    form.set('file', value)
    return (await api.post<T>(target, form, { params })).data
  }
  async function inspect(value: File, sheet?: string) {
    setBusy(true);setError('');setPreview(undefined);setBook(undefined)
    try {
      const meta = await send<Workbook>('/jv/price-catalogs/import/inspect', value, { sheet })
      setBook(meta);setHeaderRow(meta.headerRow);setMapping(meta.suggestedColumns)
    } catch (error) { setError(priceError(error)) } finally { setBusy(false) }
  }
  async function run(operation: 'preview' | 'apply') {
    if (!file || !book) return
    setBusy(true);setError('')
    try {
      const data = await send<Preview>(versionPath + '/import/' + operation, file, {
        sheet: book.sheet, headerRow, revision, mapping: JSON.stringify(mapping),
        ...(operation === 'apply' ? { reason } : {}),
      })
      if (operation === 'preview') setPreview({ data, revision })
      else { setPreview(undefined);onApplied() }
    } catch (error) { setError(priceError(error)) } finally { setBusy(false) }
  }

  return <section className="space-y-3 rounded-lg border bg-card p-3">
    <h3 className="font-semibold">Импорт прайса Excel</h3>
    <label className="block text-sm">Файл .xlsx или .xlsm, до 4 МиБ<input accept=".xlsx,.xlsm" type="file" disabled={busy}
      className="block max-w-full" onChange={event => {
        const selected = event.target.files?.[0]
        setFile(selected)
        if (selected) void inspect(selected)
        else {setBook(undefined);setPreview(undefined)}
      }}/></label>
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    {book && <div className="grid gap-2 sm:grid-cols-3">
      <label className="text-sm">Лист<select disabled={busy} className={priceFieldClass} value={book.sheet}
        onChange={event => {if (file) void inspect(file, event.target.value)}}>
        {book.sheets.map(name => <option key={name}>{name}</option>)}</select></label>
      <label className="text-sm">Строка заголовков<input type="number" disabled={busy} className={priceFieldClass} min={1} max={5000}
        value={headerRow} onChange={event => {setHeaderRow(Number(event.target.value));setPreview(undefined)}}/></label>
      {Object.entries(columns).map(([field, label]) => <label key={field} className="text-sm">Колонка {label}
        <select className={priceFieldClass} disabled={busy} value={mapping[field] ?? ''} onChange={event => {
          const next = { ...mapping };if (event.target.value) next[field] = event.target.value;else delete next[field]
          setMapping(next);setPreview(undefined)
        }}>
          <option value="">Не выбрана</option>{book.columns.map(column => <option key={column}>{column}</option>)}
        </select></label>)}
      <Button className="justify-self-start" variant="outline" disabled={busy || !mapping.sku || !mapping.cost}
        onClick={() => void run('preview')}>Предпросмотр импорта</Button>
    </div>}
    {preview && <div className="space-y-2 text-sm" aria-label="Предпросмотр прайса">
      <p>{Object.entries(preview.data.totals).map(([status, count]) => `${statusNames[status]} ${count}`).join(' · ')}</p>
      <p>Отсутствуют в файле {preview.data.missing.length}. Их цены сохранятся.</p>
      <ul className="max-h-52 overflow-auto">{preview.data.rows.map(row => <li className="border-b py-1" key={row.row}>
        Строка {row.row} · {row.sku || 'Артикул отсутствует'} · {statusNames[row.status]}
        {row.message && ` · ${row.message}`}{row.value && ` · ${row.previousCost ? row.previousCost + ' → ' : ''}${row.value} ₽`}
      </li>)}</ul>
      <Button disabled={busy || !preview.data.valid || preview.revision !== revision || !reason.trim()}
        onClick={() => void run('apply')}>Применить импорт</Button>
    </div>}
  </section>
}
