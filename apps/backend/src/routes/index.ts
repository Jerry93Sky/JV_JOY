import { FastifyInstance } from 'fastify'
import { authRoutes } from './auth'
import { userRoutes } from './users'
import { dealRoutes } from './deals'
import { leadRoutes } from './leads'
import { contactRoutes } from './contacts'
import { companyRoutes } from './companies'
import { productRoutes } from './products'
import { receiptRoutes } from './receipts'
import { writeoffRoutes } from './writeoffs'
import { supplierRoutes } from './suppliers'
import { systemRoutes } from './systems'
import { financeRoutes } from './finance'
import { settingsRoutes } from './settings'
import { fileDownloadRoutes, fileRoutes } from './files'
import { glassRoutes } from './glass'
import { vendorRoutes } from './vendors'
import { jvRoutes, type JvRouteOptions } from './jv'
import { jvOrderPersistenceRoutes } from './jvOrders'
import { jvProposalIssuanceRoutes } from './jvProposalIssuance'
import { jvInvoiceDraftRoutes } from './jvInvoiceDrafts'
import { jvPriceCatalogRoutes } from './jvPriceCatalogs'

export async function registerRoutes(app: FastifyInstance, jvOptions?: JvRouteOptions) {
  app.register(authRoutes, { prefix: '/api/auth' })
  app.register(userRoutes, { prefix: '/api/users' })
  app.register(dealRoutes, { prefix: '/api/deals' })
  app.register(leadRoutes, { prefix: '/api/leads' })
  app.register(contactRoutes, { prefix: '/api/contacts' })
  app.register(companyRoutes, { prefix: '/api/companies' })
  app.register(productRoutes, { prefix: '/api/products' })
  app.register(receiptRoutes, { prefix: '/api/receipts' })
  app.register(writeoffRoutes, { prefix: '/api/writeoffs' })
  app.register(supplierRoutes, { prefix: '/api/suppliers' })
  app.register(systemRoutes, { prefix: '/api/systems' })
  app.register(financeRoutes, { prefix: '/api/finance' })
  app.register(settingsRoutes, { prefix: '/api/settings' })
  app.register(fileRoutes, { prefix: '/api' })
  app.register(fileDownloadRoutes, { prefix: '/api/uploads' })
  app.register(fileDownloadRoutes, { prefix: '/uploads' })
  app.register(glassRoutes, { prefix: '/api/glass-types' })
  app.register(vendorRoutes, { prefix: '/api/vendors' })
  app.register(jvRoutes, { ...jvOptions, prefix: '/api/jv' })
  app.register(jvPriceCatalogRoutes, { prefix: '/api/jv/price-catalogs' })
  app.register(jvOrderPersistenceRoutes, { prefix: '/api/jv' })
  app.register(jvProposalIssuanceRoutes, { prefix: '/api/jv' })
  app.register(jvInvoiceDraftRoutes, { prefix: '/api/jv' })
}
