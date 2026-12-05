import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'

const [origin, configPath, stage, receiptPath] = process.argv.slice(2)
assert.ok(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin ?? '') && ['create','verify'].includes(stage) && receiptPath)
const settings = Object.fromEntries((await readFile(configPath,'utf8')).trim().split(/\r?\n/).map(line=>line.split('=')))
assert.match(settings.PROJECT,/^jv-tester-[0-9a-f]{16}$/)
assert.equal(Number(settings.JV_TESTER_PORT),Number(new URL(origin).port))

async function request(path, { method='GET', body, token, expect=200 }={}) {
  const form = body instanceof FormData
  const response = await fetch(origin+path,{
    method, redirect:'error', signal:AbortSignal.timeout(30000),
    headers:{ ...(token?{authorization:`Bearer ${token}`}:{}), ...(body&&!form?{'content-type':'application/json'}:{}) },
    ...(body?{body:form?body:JSON.stringify(body)}:{}),
  })
  assert.equal(response.status, expect, `${method} ${path}`)
  return response.headers.get('content-type')?.includes('application/json') ? response.json() : response.text()
}
const login = (login,password) => request('/api/auth/login',{method:'POST',body:{login,password}})
const owner = await login('admin',settings.JV_TESTER_ADMIN_PASSWORD)
assert.equal(owner.user.role,'OWNER')
const get = (path,expect=200) => request(path,{token:owner.token,expect})
const post = (path,body,expect=201,token=owner.token) => request(path,{method:'POST',body,token,expect})

async function verify(receipt) {
  const orderPath = `/api/jv/orders/${receipt.orderId}`
  assert.deepEqual((await get(orderPath+'/revisions')).map(row=>row.version),[2,1])
  const snapshot = await get(orderPath+`/calculation-snapshots/${receipt.snapshotId}`)
  assert.equal(snapshot.contentSha256,receipt.snapshotSha256)
  assert.deepEqual(snapshot.result.calculation.totalSalePrice,receipt.price)
  const proposal = await get(`/api/jv/proposal-issuance/${receipt.proposalId}`)
  assert.equal(proposal.issue.number,receipt.issueNumber)
  assert.deepEqual(proposal.payload.totalSalePrice,receipt.price)
  const invoice = await get(`/api/jv/deals/${receipt.dealId}/invoice-drafts/${receipt.invoiceId}`)
  assert.equal(invoice.status,'DRAFT')
  assert.deepEqual(invoice.source.commercial.totalSalePrice,receipt.price)
  await request(receipt.file,{expect:401})
  assert.equal(await get(receipt.file),receipt.attachment)
  console.log('Both revisions, historical snapshot digest, issued proposal, invoice draft and attachment verified')
}

if (stage === 'verify') {
  await verify(JSON.parse(await readFile(receiptPath,'utf8')))
} else {
  const tag = randomBytes(5).toString('hex')
  const loginName = 'p2-engineer-'+tag
  const password = randomBytes(24).toString('hex')
  const account = await post('/api/users',{login:loginName,password,firstName:'Synthetic',lastName:'P2 Engineer',role:'ENGINEER'})
  const engineer = await login(loginName,password)
  assert.equal(engineer.user.id,account.id)
  const company = await post('/api/companies',{name:'Synthetic P2 '+tag,type:'OOO'})
  const contact = await post('/api/contacts',{firstName:'P2',lastName:'Synthetic '+tag,phone:'+100'+String(Date.now()).slice(-8)})
  const deal = await post('/api/deals',{contactId:contact.id,companyId:company.id,assigneeId:owner.user.id,direction:'PRIVATE'})
  const attachment = 'Synthetic package attachment '+tag+'\n'
  const form = new FormData()
  form.append('file',new Blob([attachment],{type:'text/plain'}),'package-check.txt')
  const file = (await post(`/api/companies/${company.id}/upload`,form,200)).file.url
  const config = await get('/api/jv/orders/form-config?profile=RETAIL')
  const draft = {profile:'RETAIL',uiSchemaVersion:config.schemaVersion,rulesVersion:config.rulesVersion,
    priceSnapshotVersion:config.priceSnapshotVersion,dealId:deal.id,contactId:contact.id,
    positions:[{id:randomUUID(),family:'LINE',slot:1,quantity:'1',inputs:config.families.LINE}]}
  const order = await post('/api/jv/orders',draft)
  const path = `/api/jv/orders/${order.id}`
  draft.positions[0].quantity = '2'
  const update = {method:'PUT',body:{version:1,draft},token:owner.token}
  assert.equal((await request(path,update)).version,2)
  await request(path,{...update,expect:409})
  const snapshot = await post(path+'/calculation-snapshots',{version:2})
  const proposalRoute = path+'/proposal-drafts'
  const blank = await post(proposalRoute,{snapshotId:snapshot.id})
  const proposal = await post(proposalRoute+`/${blank.id}/revise`,
    {terms:{recipient:'Synthetic P2',requisites:'Test',payment:'Test',timeframe:'Test',delivery:'Test'}})
  const review = proposalRoute+`/${proposal.id}/review`
  const issueRoute = `/api/jv/proposal-issuance/${proposal.id}/issue`
  await post(issueRoute,undefined,409,engineer.token)
  await post(review,{action:'SUBMIT'})
  await post(review,{action:'APPROVE'},403,engineer.token)
  await post(review,{action:'APPROVE'})
  const issue = await post(issueRoute,undefined,201,engineer.token)
  assert.deepEqual(await post(issueRoute,undefined,200,engineer.token),issue)
  const invoice = await post(`/api/jv/deals/${deal.id}/issued-proposals/${proposal.id}/invoice-draft`,undefined,201,engineer.token)
  const receipt = {orderId:order.id,snapshotId:snapshot.id,snapshotSha256:snapshot.contentSha256,dealId:deal.id,
    proposalId:proposal.id,issueNumber:issue.number,invoiceId:invoice.id,file,attachment,price:snapshot.result.calculation.totalSalePrice}
  await verify(receipt)
  await request(`/api/users/${account.id}`,{method:'PATCH',token:owner.token,body:{isActive:false}})
  await writeFile(receiptPath,JSON.stringify(receipt,null,2)+'\n')
}
