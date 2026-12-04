import { useEffect, useRef, useState, type FormEvent } from 'react'
import { type PriceProfile, rationalToDecimalExact, type ExactRational } from '@bms/shared/jv'
import api from '@/api/client'
import { Button } from '@/components/ui/button'
import { useAuthStore } from '@/store/authStore'
import JvPriceImport from './JvPriceImport'
import { priceError, priceFieldClass } from './jvCatalogUi'

const root = '/jv/price-catalogs'
const labels = { COMPLETATION: 'Комплектация', RETAIL: 'Розница' }
const categories = { material: 'Материалы', component: 'Комплектующие', consumable: 'Расходники' }
const statuses: Record<string, string> = { DRAFT: 'Черновик', PENDING_APPROVAL: 'На согласовании',
  APPROVED: 'Утверждён', ACTIVE: 'Активен', SUPERSEDED: 'Заменён' }
const eventLabels: Record<string, string> = { CREATE: 'Создан черновик', MANUAL: 'Цена изменена', EXCEL_LITERAL: 'Цена из Excel',
  IMPORT: 'Импорт', SUBMIT: 'Передан на согласование', APPROVE: 'Утверждён', RETURN: 'Возвращён в черновик', ACTIVATE: 'Активирован' }

type Version = { id: string; number: number; revision: number; state: string; status: string;
  token: string; updatedAt: string; authorId: string; author?: string; comment: string }
type Catalog = { profile: PriceProfile; name: string; positions: number; active: Version | null }
type Change = { amount: ExactRational; percent: ExactRational | null }
type PriceRow = { sku: string; name: string; unit: string; category: keyof typeof categories; editable: boolean;
  cost: string; previousCost: string; sourceCell: string; source: string; changedAt: string | null; changed: boolean; difference: Change }
type Event = { id: string; createdAt: string; actor: string; action: string; version?: { number: number };
  reason: string; previousValue: string | null; value: string | null }
type Estimate = { materialCost?: ExactRational; costSubtotal?: ExactRational; sale?: ExactRational; version: string; rules: string }
type Impact = { scenario: string; status: string; previous: Estimate; proposed: Estimate; saleChange: Change | null; materialChange: Change | null; costChange: Change | null }

function exact(value: ExactRational | null | undefined) {
  return value ? rationalToDecimalExact(value) ?? value.numerator + '/' + value.denominator : '—'
}

function percent(value: ExactRational | null) {
  if (!value) return '—'
  const scaled = BigInt(value.numerator) * 100n
  const denominator = BigInt(value.denominator)
  const units = (scaled < 0n ? -scaled : scaled) + denominator / 2n
  const digits = (units / denominator).toString().padStart(3, '0')
  return (scaled < 0n ? '−' : '') + digits.slice(0, -2) + ',' + digits.slice(-2) + '%'
}

export default function JvPriceCatalogTab() {
  const role = useAuthStore(state => state.user?.role)
  const [profile, setProfile] = useState<PriceProfile>('COMPLETATION')
  const [catalogs, setCatalogs] = useState<Catalog[]>([])
  const [selected, setSelected] = useState<string | null>(null)
  const [active, setActive] = useState<string | null>(null)
  const [versions, setVersions] = useState<Version[]>([])
  const [versionOffset, setVersionOffset] = useState(0)
  const [nextVersions, setNextVersions] = useState<number | null>(null)
  const [version, setVersion] = useState<Version | null>(null)
  const [rows, setRows] = useState<PriceRow[]>([])
  const [total, setTotal] = useState(0)
  const [offset, setOffset] = useState(0)
  const [query, setQuery] = useState('')
  const [category, setCategory] = useState('')
  const [sort, setSort] = useState('sku')
  const [changed, setChanged] = useState(false)
  const [refresh, setRefresh] = useState(0)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const [reason, setReason] = useState('')
  const [edit, setEdit] = useState<{sku: string; value: string} | null>(null)
  const [impact, setImpact] = useState<Impact | null>(null)
  const [history, setHistory] = useState<{ label: string; path: string; rows: Event[]; nextOffset: number | null } | null>(null)
  const createRequest = useRef<{ comment: string; profile: PriceProfile; id: string }>()
  const path = `${root}/${profile}`
  const versionPath = `${path}/versions/${selected ?? 'baseline'}`
  const draft = version?.id === selected && version?.state === 'DRAFT'

  useEffect(() => {
    const request = new AbortController()
    const options = { signal: request.signal }
    Promise.all([api.get<Catalog[]>(root + '/', options),
      api.get(path + '/versions', { ...options, params: { offset: versionOffset } })]).then(([catalog, list]) => {
      setCatalogs(catalog.data);setVersions(list.data.versions);setActive(list.data.activeVersionId)
      setNextVersions(list.data.nextOffset)
    }).catch(error => { if (!request.signal.aborted) setError(priceError(error)) })
    return () => request.abort()
  }, [path, refresh, versionOffset])

  useEffect(() => {
    const request = new AbortController()
    api.get(versionPath + '/rows', { signal: request.signal, params: {
      offset, q: query, sort, category: category || undefined, changed: changed ? '1' : undefined,
    } }).then(({ data }) => { setRows(data.rows);setTotal(data.total);setVersion(data.version) })
      .catch(error => { if (!request.signal.aborted) setError(priceError(error)) })
    return () => request.abort()
  }, [versionPath, offset, query, sort, category, changed, refresh])

  function choose(id: string | null) { setSelected(id);setOffset(0);setEdit(null);setHistory(null);setImpact(null);setRows([]);setVersion(null) }
  function refreshed() { setRefresh(value => value + 1);setImpact(null);setError('') }
  async function act(run: () => Promise<unknown>, message: string) {
    setBusy(true);setError('');setNotice('')
    try { await run();refreshed();setNotice(message);return true }
    catch (error) { setError(priceError(error));return false }
    finally { setBusy(false) }
  }
  function create() {
    void act(async () => {
      const comment = reason.trim()
      if (createRequest.current?.comment !== comment || createRequest.current.profile !== profile) {
        createRequest.current = { comment, profile, id: crypto.randomUUID() }
      }
      const { data } = await api.post<Version>(path + '/versions', { comment, requestId: createRequest.current.id })
      createRequest.current = undefined
      choose(data.id);setVersionOffset(0)
    }, 'Черновик создан.')
  }
  function save(event: FormEvent) {
    event.preventDefault()
    if (!edit || !version) return
    void act(() => api.patch(versionPath + '/rows', { ...edit, revision: version.revision, reason }), 'Изменение сохранено.')
      .then(saved => { if (saved) setEdit(null) })
  }
  function transition(action: 'submit' | 'approve' | 'return') {
    if (!version) return
    void act(() => api.post(versionPath + '/' + action, { revision: version.revision, reason }), 'Статус версии обновлён.')
  }
  function activation() {
    if (!impact || impact.status !== 'VERIFIED_ENGINE') return
    void act(() => api.post(versionPath + '/activate', { expected: active, reason }), 'Действующий прайс изменён.')
  }
  async function showImpact() {
    setError('');setBusy(true)
    try { setImpact((await api.get<Impact>(versionPath + '/impact')).data) }
    catch (error) { setError(priceError(error)) }
    finally { setBusy(false) }
  }
  async function showHistory(label: string, url: string, offset = 0) {
    setError('')
    try {
      const { data } = await api.get(url, { params: { offset } })
      setHistory({ label, path: url, rows: data.rows, nextOffset: data.nextOffset })
    } catch (error) { setError(priceError(error)) }
  }

  return <section className="min-w-0 space-y-4">
    <h2 className="text-lg font-semibold">Прайсы JV</h2>
    <div className="grid gap-3 md:grid-cols-2">{catalogs.map(catalog => <button key={catalog.profile} type="button" disabled={busy}
      aria-pressed={catalog.profile === profile} className={`rounded-lg border bg-card p-3 text-left ${catalog.profile === profile ? 'border-primary' : ''}`}
      onClick={() => {setProfile(catalog.profile);choose(catalog.active?.id ?? null);setVersionOffset(0)}}>
      <strong>{labels[catalog.profile]}</strong><span className="block text-sm">{catalog.name} · {catalog.positions} позиций</span>
      <span className="block text-sm">Активная версия {catalog.active?.number ?? 1}
        {catalog.active && ` · ${new Date(catalog.active.updatedAt).toLocaleDateString('ru-RU')} · ${catalog.active.author ?? catalog.active.authorId}`}</span>
    </button>)}</div>
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    {notice && <p role="status" className="text-sm">{notice}</p>}
    <div className="grid gap-3 rounded-lg border bg-card p-3 md:grid-cols-2">
      <label className="min-w-0 text-sm">Версия<select aria-label="Версия прайса" className={priceFieldClass} disabled={busy} value={selected ?? 'baseline'}
        onChange={event => choose(event.target.value === 'baseline' ? null : event.target.value)}>
        <option value="baseline">Версия 1 · {active ? 'Исходная' : 'Активна'}</option>
        {version && !versions.some(v => v.id === version.id) && <option value={version.id}>Версия {version.number}</option>}
        {versions.map(v => <option value={v.id} key={v.id}>Версия {v.number} · {statuses[v.status]}</option>)}
      </select></label>
      <label className="text-sm">Причина изменения<input value={reason} onChange={event => setReason(event.target.value)}
        maxLength={500} className={priceFieldClass}/></label>
      <div className="flex flex-wrap gap-2 md:col-span-2">
        <Button type="button" disabled={busy || !reason.trim()} onClick={create}>Создать черновик</Button>
        <Button type="button" variant="outline" disabled={busy} onClick={() => choose(active)}>Активная версия</Button>
        <Button type="button" variant="outline" disabled={busy} onClick={() => void showImpact()}>Оценить изменения</Button>
        <Button type="button" variant="outline" onClick={() => void showHistory('История версий', path + '/events')}>История версий</Button>
        {draft && <Button disabled={busy || !reason.trim()} onClick={() => transition('submit')}>Передать на согласование</Button>}
        {role === 'OWNER' && version?.state === 'PENDING_APPROVAL' && <>
          <Button disabled={busy || !reason.trim()} onClick={() => transition('approve')}>Утвердить</Button>
          <Button variant="outline" disabled={busy || !reason.trim()} onClick={() => transition('return')}>Вернуть в черновик</Button>
        </>}
        {role === 'OWNER' && selected !== active && (!selected || version?.state === 'APPROVED') &&
          <Button disabled={busy || !reason.trim() || impact?.status !== 'VERIFIED_ENGINE'} onClick={activation}>Активировать версию</Button>}
        {!!versionOffset && <Button variant="outline" onClick={() => setVersionOffset(v => Math.max(0, v - 50))}>Новые версии</Button>}
        {nextVersions !== null && <Button variant="outline" onClick={() => setVersionOffset(nextVersions)}>Более ранние версии</Button>}
      </div>
      {version?.comment && <p className="text-sm text-muted-foreground md:col-span-2">{version.comment}</p>}
    </div>

    {impact && <section aria-label="Последствия изменения цены" className="space-y-2 rounded-lg border bg-card p-3 text-sm">
      <h3 className="font-semibold">{impact.scenario}</h3>
      <p>{impact.status === 'VERIFIED_ENGINE' ? 'Контрольный расчёт завершён' : 'Сравнение не подтверждено'}</p>
      <p>Материалы Q52 {exact(impact.previous.materialCost)} → {exact(impact.proposed.materialCost)} ₽
        {impact.materialChange && ` · Δ ${exact(impact.materialChange.amount)} ₽ · ${percent(impact.materialChange.percent)}`}</p>
      <p>Подытог Q56 до монтажа {exact(impact.previous.costSubtotal)} → {exact(impact.proposed.costSubtotal)} ₽
        {impact.costChange && ` · Δ ${exact(impact.costChange.amount)} ₽ · ${percent(impact.costChange.percent)}`}</p>
      <p>Продажный итог {exact(impact.previous.sale)} → {exact(impact.proposed.sale)} ₽
        {impact.saleChange && ` · Δ ${exact(impact.saleChange.amount)} ₽ · ${percent(impact.saleChange.percent)}`}</p>
      <p className="break-all text-muted-foreground">{impact.previous.rules} · {impact.previous.version} → {impact.proposed.version}</p>
    </section>}

    <div className="grid gap-2 sm:grid-cols-4">
      <label className="text-sm">Поиск<input className={priceFieldClass} value={query} maxLength={100}
        onChange={event => { setQuery(event.target.value);setOffset(0) }}/></label>
      <label className="text-sm">Категория<select className={priceFieldClass} value={category}
        onChange={event => {setCategory(event.target.value);setOffset(0)}}>
        <option value="">Все категории</option>{Object.entries(categories).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
      </select></label>
      <label className="text-sm">Сортировка<select className={priceFieldClass} value={sort}
        onChange={event => {setSort(event.target.value);setOffset(0)}}>
        <option value="sku">Артикул</option><option value="name">Наименование</option><option value="category">Категория</option>
      </select></label>
      <label className="self-end py-2 text-sm"><input type="checkbox" className="mr-2" checked={changed}
        onChange={event => {setChanged(event.target.checked);setOffset(0)}}/>Только изменения</label>
    </div>
    <div className="overflow-auto rounded-lg border bg-card" role="region" aria-label="Материалы и цены JV" tabIndex={0}>
      <table className="w-full text-left text-sm">
        <thead className="border-b bg-muted/40"><tr>{['Артикул','Наименование','Категория','Ед.','СС, ₽','Продажа','Разница с активной','Источник','Изменено','Действия']
          .map(header => <th className="p-2 font-medium" key={header}>{header}</th>)}</tr></thead>
        <tbody>{rows.map(row => <tr key={row.sku} className={`border-b last:border-b-0 ${row.changed ? 'bg-primary/10' : ''}`}>
          <td className="p-2 font-medium">{row.sku}</td><td className="p-2">{row.name}</td>
          <td className="p-2">{categories[row.category]}</td><td className="whitespace-nowrap p-2">{row.unit}</td>
          <td className="p-2 tabular-nums">{row.cost}</td><td className="p-2">По расчёту</td>
          <td className="p-2 tabular-nums">{row.changed ? `${row.previousCost} → ${row.cost} · ${exact(row.difference.amount)} · ${percent(row.difference.percent)}` : '—'}</td>
          <td className="p-2">{row.source === 'MANUAL' ? 'Веб-редактор' : row.sourceCell}</td>
          <td className="p-2">{row.changedAt ? new Date(row.changedAt).toLocaleDateString('ru-RU') : '—'}</td>
          <td className="space-y-1 p-2">{draft && row.editable && <Button variant="outline" size="sm" disabled={busy}
            onClick={() => setEdit({ sku: row.sku, value: row.cost })}>Изменить цену</Button>}
            <Button variant="ghost" size="sm" onClick={() => void showHistory(row.sku, path + '/items/' + row.sku + '/history')}>История</Button></td>
        </tr>)}</tbody>
      </table>
    </div>
    <div className="flex flex-wrap items-center gap-2 text-sm"><span>{total ? offset + 1 : 0}–{Math.min(total, offset + 25)} из {total}</span>
      <Button variant="outline" size="sm" disabled={!offset} onClick={() => setOffset(value => value - 25)}>Назад</Button>
      <Button variant="outline" size="sm" disabled={offset + 25 >= total} onClick={() => setOffset(value => value + 25)}>Далее</Button>
    </div>
    {edit && draft && <form onSubmit={save} className="flex flex-wrap items-end gap-2 rounded-lg border bg-card p-3">
      <label className="text-sm">Новая цена {edit.sku}<input className={priceFieldClass} inputMode="decimal" maxLength={40}
        value={edit.value} onChange={event => setEdit({ ...edit, value: event.target.value })}/></label>
      <Button disabled={busy || !reason.trim() || !edit.value.trim()}>Сохранить цену</Button>
      <Button type="button" variant="outline" onClick={() => setEdit(null)}>Отмена</Button>
    </form>}
    {draft && version && <JvPriceImport key={version.id} versionPath={versionPath} revision={version.revision}
      reason={reason} onApplied={() => {refreshed();setNotice('Импорт сохранён в черновик.')}}/>}
    {history && <section className="space-y-2 rounded-lg border bg-card p-3 text-sm">
      <div className="flex items-center justify-between"><h3 className="font-semibold">{history.label}</h3><Button variant="ghost" onClick={() => setHistory(null)}>Закрыть</Button></div>
      {history.rows.length === 0 && <p>Изменений пока нет.</p>}
      <ul className="divide-y">{history.rows.map(event => <li className="py-2" key={event.id}>
        {new Date(event.createdAt).toLocaleString('ru-RU')} · {event.actor} · {eventLabels[event.action] ?? event.action}
        {event.version && ` · версия ${event.version.number}`}{history.label !== 'История версий' && ` · ${event.previousValue ?? '—'} → ${event.value ?? '—'} ₽`}
        <span className="block text-muted-foreground">{event.reason}</span></li>)}</ul>
      {history.nextOffset !== null && <Button variant="outline" onClick={() => void showHistory(history.label, history.path, history.nextOffset!)}>Следующая страница истории</Button>}
    </section>}
  </section>
}
