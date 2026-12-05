import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFile } from 'node:fs/promises'

const [origin, state, countArg, templateOrder] = process.argv.slice(2)
const count = Number(countArg)
assert.ok([250, 2500].includes(count))
assert.match(templateOrder, /^[a-z0-9-]{15,40}$/)
const url = new URL(origin)
assert.equal(url.protocol, 'https:')
assert.equal(url.origin, origin)
assert.match(url.hostname, /^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/)
const settings = Object.fromEntries((await readFile(state, 'utf8')).trim().split(/\r?\n/).map(line => line.split('=')))
const project = settings.PROJECT
assert.match(project, /^jv-tester-[0-9a-f]{16}$/)
const marker = await fetch(url.origin + '/__jv_tester_acceptance', { redirect: 'error', signal: AbortSignal.timeout(6000) })
assert.equal(marker.status, 200)
assert.equal((await marker.text()).trim(), project)

const pg = project + '-postgres-1'
const label = execFileSync('docker', ['inspect', '--format', '{{index .Config.Labels "com.docker.compose.project"}}', pg], {encoding:'utf8'}).trim()
assert.equal(label, project)
const sql = `
BEGIN;
CREATE TEMP TABLE p2_source AS SELECT * FROM "JvOrder" WHERE id = '${templateOrder}';
DO $$ BEGIN
  IF current_database() <> 'jvjoy_tester' OR (SELECT COUNT(*) FROM p2_source) <> 1
  THEN RAISE EXCEPTION 'Wrong performance database or missing source order'; END IF;
END $$;
INSERT INTO "Company" (id, name, type)
SELECT 'p2-company-' || n, 'Synthetic company ' || n, 'OOO'
FROM generate_series(1, ${count}) AS n ON CONFLICT (id) DO NOTHING;
INSERT INTO "Contact" (id, "lastName", "firstName", phone, email)
SELECT 'p2-contact-' || n, 'Synthetic ' || n, 'P2', '0000000000', 'contact' || n || '@example.invalid'
FROM generate_series(1, ${count}) AS n ON CONFLICT (id) DO NOTHING;
INSERT INTO "ContactCompany" ("contactId", "companyId")
SELECT 'p2-contact-' || n, 'p2-company-' || n FROM generate_series(1, ${count}) AS n ON CONFLICT DO NOTHING;
INSERT INTO "Deal" (id, number, direction, "creatorId", "assigneeId", "contactId", "companyId", "updatedAt")
SELECT 'p2-deal-' || n, 'P2-' || n, (CASE WHEN n % 2 = 0 THEN 'PRIVATE' ELSE 'DEALER' END)::"Direction",
    s."authorId", s."authorId", 'p2-contact-' || n, 'p2-company-' || n, now()
FROM generate_series(1, ${count}) AS n CROSS JOIN p2_source s ON CONFLICT (id) DO NOTHING;
INSERT INTO "JvOrder" (id, "updatedAt", "authorId", version, profile, "uiSchemaVersion", "rulesVersion", "contactId", "dealId", draft)
SELECT 'p2-order-' || n, now(), s."authorId", 2, s.profile, s."uiSchemaVersion", s."rulesVersion",
    'p2-contact-' || n, 'p2-deal-' || n,
    s.draft || jsonb_build_object('contactId','p2-contact-' || n, 'dealId','p2-deal-' || n)
FROM generate_series(1, ${count}) AS n CROSS JOIN p2_source s ON CONFLICT (id) DO NOTHING;
INSERT INTO "JvOrderRevision" (id, "orderId", version, "authorId", snapshot)
SELECT o.id || '-r' || v, o.id, v, o."authorId",
    CASE WHEN v=1 THEN jsonb_set(o.draft,'{positions,0,quantity}','"1"'::jsonb) ELSE o.draft END
FROM "JvOrder" o CROSS JOIN generate_series(1,2) AS v
WHERE o.id LIKE 'p2-order-%' ON CONFLICT DO NOTHING;
COMMIT;
SELECT json_build_object(
 'companies',(SELECT COUNT(*) FROM "Company" WHERE id LIKE 'p2-company-%'),
 'contacts',(SELECT COUNT(*) FROM "Contact" WHERE id LIKE 'p2-contact-%'),
 'deals',(SELECT COUNT(*) FROM "Deal" WHERE id LIKE 'p2-deal-%'),
 'orders',(SELECT COUNT(*) FROM "JvOrder" WHERE id LIKE 'p2-order-%'),
 'revisions',(SELECT COUNT(*) FROM "JvOrderRevision" WHERE id LIKE 'p2-order-%')
);
`
const result = execFileSync('docker', [
  'exec', '-i', pg, 'psql', '-XAtq', '-v', 'ON_ERROR_STOP=1', '-U', 'jvtester', '-d', 'jvjoy_tester',
], { input: sql, encoding: 'utf8' }).trim()
const corpus = JSON.parse(result)
assert.deepEqual(corpus, { companies:count, contacts:count, deals:count, orders:count, revisions:count*2 })
console.log(JSON.stringify(corpus))
