import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import Fastify from 'fastify'
import { registerPlugins } from '../../src/plugins'
import { registerOperations } from '../../src/lib/operations'
import { registerRoutes } from '../../src/routes'
import { prisma } from '../../src/lib/prisma'
import { getJvUiFormConfig } from '../../src/domain/jv/jvCalculationService'

test('concurrent CRM numbering and JV compare-and-swap preserve committed facts', async () => {
  const database = new URL(process.env.DATABASE_URL ?? 'http://invalid')
  if (!['/jv_r71', '/jvtest'].includes(database.pathname) && !(database.pathname === '/jv_r72' && database.port === '55472')
    && !(database.pathname === '/jv_r73' && database.port === '55474' && database.username === 'r73test')
    && !(database.pathname === '/jv_r73_lab' && database.port === '55476' && database.username === 'r73lab')
    || database.hostname !== '127.0.0.1') {
    throw new Error('Use an isolated R7 or CI PostgreSQL database.')
  }
  process.env.JWT_SECRET = 'isolated-test-key'
  const app = Fastify()
  await registerPlugins(app, async identity => identity)
  registerOperations(app, () => prisma.$queryRaw`SELECT 1`)
  await registerRoutes(app)
  await app.ready()
  const run = 'r71-' + randomUUID()
  const users = await Promise.all(['OWNER','ADMIN'].map((role, i) => prisma.user.create({
    data:{login:run+'-'+i,password:'unused-synthetic-hash',firstName:'Synthetic',lastName:'R71',role:role as 'OWNER'|'ADMIN'},
  })))
  const headers = users.map(user => ({authorization:'Bearer '+ app.jwt.sign({id:user.id,role:user.role})}))
  const contact = await prisma.contact.create({ data:{firstName:'Synthetic',lastName:'R71',phone:run} })
  try {
    const results = await Promise.all(Array.from({length:8},(_,i) =>
      app.inject({method:'POST',url:i%2 ? '/api/deals' : '/api/leads',headers:headers[i%2],
        payload:{contactId:contact.id,assigneeId:users[i%2].id,direction:'PRIVATE',comment:run}})))
    assert.deepEqual(results.map(r=>r.statusCode),Array(8).fill(201))
    assert.equal(new Set(results.map(r=>r.json().number)).size,8)
    const deals = await prisma.deal.findMany({where:{comment:run},include:{events:true,dealEvents:true}})
    assert.equal(deals.length,8)
    assert.ok(deals.every(deal=>(deal.isLead?deal.events:deal.dealEvents).filter(event=>event.type==='CREATED').length===1))

    const config = getJvUiFormConfig('COMPLETATION')
    const draft = {profile:config.profile,uiSchemaVersion:config.schemaVersion,rulesVersion:config.rulesVersion,
      dealId:deals.find(deal=>!deal.isLead)!.id,
      positions:[{id:'p1',family:'LINE',slot:1,quantity:'1',inputs:config.families.LINE}]}
    const create = {method:'POST' as const,url:'/api/jv/orders',headers:{...headers[0],'idempotency-key':run},payload:draft}
    const duplicate = await Promise.all([app.inject(create),app.inject(create)])
    assert.deepEqual(duplicate.map(response=>response.statusCode).sort(),[200,201])
    const id = duplicate[0].json().id
    assert.equal(id,duplicate[1].json().id)

    const competing = await Promise.all(headers.map((auth,i)=>app.inject({method:'PUT',url:'/api/jv/orders/'+id,headers:auth,
      payload:{version:1,draft:{...draft,positions:[{...draft.positions[0],quantity:String(i+2)}]}}})))
    assert.deepEqual(competing.map(response=>response.statusCode).sort(),[200,409])
    const winner = competing.findIndex(response=>response.statusCode===200)
    const saved = await prisma.jvOrder.findUniqueOrThrow({where:{id},include:{revisions:{orderBy:{version:'asc'}}}})
    assert.equal(saved.version,2)
    assert.equal(saved.dealId,draft.dealId)
    assert.deepEqual(saved.revisions.map(revision=>[revision.version,revision.authorId]),[[1,users[0].id],[2,users[winner].id]])
    assert.deepEqual(saved.revisions[1].snapshot,saved.draft)
  } finally {
    await app.close()
    await prisma.$disconnect()
  }
})
