import { Routes, Route, Navigate } from 'react-router-dom'
import { lazy, Suspense } from 'react'
import { canManageBms, canUseBms } from '@bms/shared'
import { useAuthStore } from './store/authStore'
import LoginPage from './pages/LoginPage'

const Layout = lazy(() => import('./components/Layout'))
const DealsPage = lazy(() => import('./pages/DealsPage'))
const LeadsPage = lazy(() => import('./pages/LeadsPage'))
const ClientsPage = lazy(() => import('./pages/ClientsPage'))
const WarehousePage = lazy(() => import('./pages/WarehousePage'))
const SystemsPage = lazy(() => import('./pages/SystemsPage'))
const FinancePage = lazy(() => import('./pages/FinancePage'))
const SettingsPage = lazy(() => import('./pages/SettingsPage'))
const VendorsPage = lazy(() => import('./pages/VendorsPage'))
const JVLineLabPage = lazy(() => import('./modules/jv-line/JVLineLabPage'))
const JVOrderPage = lazy(() => import('./modules/jv-order/JVOrderPage'))
const JVProposalPrintPage = lazy(() => import('./modules/jv-order/JVProposalPrintPage'))
const JVProposalIssuancePage = lazy(() => import('./modules/jv-order/JVProposalIssuancePage'))
const JVInvoiceDraftPage = lazy(() => import('./modules/jv-order/JVInvoiceDraftPage'))

function PrivateRoute({ children }: { children: React.ReactNode }) {
  const token = useAuthStore((s) => s.token)
  return token ? <Suspense fallback={<p role="status" className="p-4">Загружаем раздел…</p>}>{children}</Suspense> : <Navigate to="/login" replace />
}

function BmsRoute({ children, manager = false }: { children: React.ReactNode; manager?: boolean }) {
  const role = useAuthStore(state => state.user?.role)
  const allowed = manager ? canManageBms(role) : canUseBms(role)
  return allowed ? <>{children}</> : <p role="status">У вашей роли нет доступа к этому разделу.</p>
}

export default function App() {
  return (
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route path="/jv/orders/:orderId/proposal-drafts/:proposalId/print" element={<PrivateRoute><JVProposalPrintPage /></PrivateRoute>} />
      <Route path="/jv/proposal-issuance/:proposalId/print" element={<PrivateRoute><JVProposalPrintPage issued /></PrivateRoute>} />
      <Route path="/jv/invoice-drafts/:dealId/:draftId/print" element={<PrivateRoute><JVInvoiceDraftPage print /></PrivateRoute>} />
      <Route
        path="/"
        element={
          <PrivateRoute>
            <Layout />
          </PrivateRoute>
        }
      >
        <Route index element={<Navigate to="/leads" replace />} />
        <Route path="leads" element={<BmsRoute><LeadsPage /></BmsRoute>} />
        <Route path="deals" element={<BmsRoute><DealsPage /></BmsRoute>} />
        <Route path="clients" element={<BmsRoute><ClientsPage /></BmsRoute>} />
        <Route path="warehouse" element={<BmsRoute><WarehousePage /></BmsRoute>} />
        <Route path="systems" element={<BmsRoute manager><SystemsPage /></BmsRoute>} />
        <Route path="finance" element={<BmsRoute manager><FinancePage /></BmsRoute>} />
        <Route path="settings" element={<BmsRoute manager><SettingsPage /></BmsRoute>} />
        <Route path="vendors" element={<BmsRoute><VendorsPage /></BmsRoute>} />
        <Route path="jv-line-lab" element={<JVLineLabPage />} />
        <Route path="jv/orders/new" element={<JVOrderPage />} />
        <Route path="jv/proposal-issuance" element={<JVProposalIssuancePage />} />
        <Route path="jv/invoice-drafts/:dealId/:draftId" element={<JVInvoiceDraftPage />} />
      </Route>
    </Routes>
  )
}
