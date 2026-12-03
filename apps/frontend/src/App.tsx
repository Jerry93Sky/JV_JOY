import { Routes, Route, Navigate } from 'react-router-dom'
import { canManageBms, canUseBms } from '@bms/shared'
import { useAuthStore } from './store/authStore'
import LoginPage from './pages/LoginPage'
import Layout from './components/Layout'
import DealsPage from './pages/DealsPage'
import LeadsPage from './pages/LeadsPage'
import ClientsPage from './pages/ClientsPage'
import WarehousePage from './pages/WarehousePage'
import SystemsPage from './pages/SystemsPage'
import FinancePage from './pages/FinancePage'
import SettingsPage from './pages/SettingsPage'
import VendorsPage from './pages/VendorsPage'
import JVLineLabPage from './modules/jv-line/JVLineLabPage'
import JVOrderPage from './modules/jv-order/JVOrderPage'
import JVProposalPrintPage from './modules/jv-order/JVProposalPrintPage'
import JVProposalIssuancePage from './modules/jv-order/JVProposalIssuancePage'
import JVInvoiceDraftPage from './modules/jv-order/JVInvoiceDraftPage'

function PrivateRoute({ children }: { children: React.ReactNode }) {
  const token = useAuthStore((s) => s.token)
  return token ? <>{children}</> : <Navigate to="/login" replace />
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
