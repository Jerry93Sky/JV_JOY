import { useState } from 'react'
import { canManageBms } from '@bms/shared'
import { useAuthStore } from '@/store/authStore'
import { Package, ArrowDownToLine, ArrowUpFromLine } from 'lucide-react'
import ProductsTab from '@/modules/warehouse/ProductsTab'
import ReceiptsTab from '@/modules/warehouse/ReceiptsTab'
import WriteoffsTab from '@/modules/warehouse/WriteoffsTab'

type Tab = 'products' | 'receipts' | 'writeoffs'

const tabs = [
  { id: 'products' as Tab, label: 'Товары', icon: Package },
  { id: 'receipts' as Tab, label: 'Приход', icon: ArrowDownToLine },
  { id: 'writeoffs' as Tab, label: 'Списания', icon: ArrowUpFromLine },
]

export default function WarehousePage() {
  const [tab, setTab] = useState<Tab>('products')
  const role = useAuthStore(state => state.user?.role)
  const manager = canManageBms(role)
  const active = manager ? tab : 'products'

  return (
    <div className="space-y-4">
      <h1 className="text-xl font-semibold">Склад</h1>
      <div className="flex border rounded-md overflow-hidden w-fit">
        {tabs.filter(({ id }) => manager || id === 'products').map(({ id, label, icon: Icon }) => (
          <button key={id} onClick={() => setTab(id)}
            className={`flex items-center gap-2 px-4 py-2 text-sm transition-colors ${active === id ? 'bg-primary text-primary-foreground' : 'hover:bg-muted'}`}>
            <Icon size={15} />{label}
          </button>
        ))}
      </div>
      {active === 'products' && <ProductsTab />}
      {active === 'receipts' && <ReceiptsTab />}
      {active === 'writeoffs' && <WriteoffsTab />}
    </div>
  )
}
