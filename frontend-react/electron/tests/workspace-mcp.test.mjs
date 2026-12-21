import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import { executeHttp } from '../../dist-electron/electron/request-runner/http-execution.cjs'
import { readFileSync } from 'node:fs'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { WorkspaceMcpIdentity } from '../../dist-electron/electron/workspace/workspace-mcp-identity.cjs'
import { WorkspaceMcp } from '../../dist-electron/electron/workspace/workspace-mcp.cjs'

const { valid: [{ files }] } = JSON.parse(readFileSync(new URL('../../../doc/storage-v1.samples.json', import.meta.url), 'utf8'))
const documents = Object.entries(files).map(([path, data]) => ({ path, id: data.id, json: JSON.stringify(data) }))
const snapshot = {
  revision: 'sha256:' + '0'.repeat(64),
  workspace: documents.find(document => document.path === 'workspace.json'),
  apis: documents.filter(document => document.path.startsWith('apis/')),
  environments: documents.filter(document => document.path.startsWith('environments/')),
}

test('MCP lists saved metadata and revokes a workspace connection', async t => {
  const mcp = new WorkspaceMcp()
  t.after(() => mcp.stop())
  assert.equal(mcp.status('first'), null)

  const connection = await mcp.start('first', async () => snapshot)
  const request = headers => fetch(connection.url, { headers })
  const authorization = { Authorization: `Bearer ${connection.token}` }
  assert.equal((await request({})).status, 401)
  assert.equal((await request({ ...authorization, Origin: 'https://example.org' })).status, 403)

  const client = new Client({ name: 'apidoc-test', version: '1.0.0' })
  t.after(() => client.close())
  await client.connect(new StreamableHTTPClientTransport(new URL(connection.url), { requestInit: { headers: authorization } }))
  assert.deepEqual((await client.listTools()).tools.map(tool => tool.name), ['list_apis', 'preview_import', 'apply_import', 'run_api_test'])
  const listing = (await client.callTool({ name: 'list_apis' })).structuredContent
  assert.equal(listing.ok, true)
  const apis = listing.data.collections.flatMap(collection => collection.apis)
  assert.equal(apis.length, snapshot.apis.length)
  assert.ok(apis.some(api => api.path === '/robots/{{robotId}}'))
  assert.ok(apis.every(api => !('url' in api) && api.presets.every(preset => Object.keys(preset).length === 2)))
  assert.ok(listing.data.environments.every(environment => Object.keys(environment).length === 2))

  const collectionId = listing.data.collections[0].id
  const filtered = await client.callTool({ name: 'list_apis', arguments: { collectionId } })
  assert.deepEqual(filtered.structuredContent.data.collections.map(collection => collection.id), [collectionId])
  assert.equal((await client.callTool({ name: 'list_apis', arguments: { collectionId: 'invalid' } })).structuredContent.error.code, 'INVALID_INPUT')
  const missing = await client.callTool({ name: 'list_apis', arguments: { collectionId: '11111111-1111-4111-8111-111111111111' } })
  assert.equal(missing.structuredContent.error.code, 'NOT_FOUND')

  const next = await mcp.start('second', async () => ({ ...snapshot, apis: [], environments: [] }))
  assert.equal(mcp.status('first'), null)
  await assert.rejects(client.listTools())
  assert.equal((await fetch(next.url, { headers: authorization })).status, 401)
  mcp.stop('second')
  await assert.rejects(fetch(next.url, { headers: { Authorization: `Bearer ${next.token}` } }))
})

test('MCP reuses the saved port and token across server instances', async t => {
  const folder = await mkdtemp(path.join(tmpdir(), 'apidoc-mcp-identity-'))
  t.after(() => rm(folder, { recursive: true, force: true }))
  const file = path.join(folder, 'identity.bin')
  // Substitutes a reversible test cipher for the native keychain.
  const cipher = {
    isAsyncEncryptionAvailable: async () => true,
    encryptStringAsync: async value => Buffer.from(Buffer.from(value).toString('base64')),
    decryptStringAsync: async value => ({ result: Buffer.from(value.toString(), 'base64').toString() }),
  }
  const identities = new WorkspaceMcpIdentity(file, cipher)
  assert.equal(await identities.read(), undefined)
  const first = new WorkspaceMcp()
  const second = new WorkspaceMcp()
  t.after(() => { first.stop(); second.stop() })
  const connection = await first.start(null)
  await identities.save({ port: Number(new URL(connection.url).port), token: connection.token })
  assert.equal((await readFile(file, 'utf8')).includes(connection.token), false)
  const identity = await new WorkspaceMcpIdentity(file, cipher).read()
  await assert.rejects(second.start(null, undefined, undefined, undefined, undefined, identity), { code: 'EADDRINUSE' })
  first.stop()
  assert.deepEqual(await second.start(null, undefined, undefined, undefined, undefined, identity), connection)

  second.selectWorkspace('selected', async () => snapshot)
  assert.deepEqual(second.status('selected'), connection)
  const client = new Client({ name: 'reconnect-test', version: '1.0.0' })
  t.after(() => client.close())
  await client.connect(new StreamableHTTPClientTransport(new URL(connection.url), {
    requestInit: { headers: { Authorization: `Bearer ${connection.token}` } },
  }))
  assert.equal((await client.callTool({ name: 'list_apis' })).structuredContent.ok, true)
  second.releaseWorkspace('selected')
  assert.deepEqual(second.status(null), connection)
  assert.equal((await client.callTool({ name: 'list_apis' })).structuredContent.error.code, 'WORKSPACE_NOT_OPEN')
})

test('MCP creates its first workspace and collection on the same connection', async t => {
  const mcp = new WorkspaceMcp()
  t.after(() => mcp.stop())
  let current = snapshot
  let approvals = 0
  let notifications = 0
  const connection = await mcp.start(null, undefined, undefined, undefined, {
    async createWorkspace(name, isCurrent) {
      assert.equal(isCurrent(), true)
      if (++approvals === 1) { return null }
      mcp.attach('created', async () => current, async (_operationId, revision, changes) => {
        assert.equal(revision, current.revision)
        assert.equal(changes.length, 1)
        assert.equal(changes[0].kind, 'workspace')
        current = { ...current, workspace: { ...current.workspace, json: changes[0].json } }
      }, async () => { throw new Error('Unexpected HTTP execution') })
      return { id: current.workspace.id, name }
    },
    collectionCreated(handle) {
      assert.equal(handle, 'created')
      notifications++
    },
  })
  const client = new Client({ name: 'setup-test', version: '1.0.0' })
  t.after(() => client.close())
  await client.connect(new StreamableHTTPClientTransport(new URL(connection.url), {
    requestInit: { headers: { Authorization: `Bearer ${connection.token}` } },
  }))
  const call = async (name, args = {}) => (await client.callTool({ name, arguments: args })).structuredContent
  assert.ok((await client.listTools()).tools.some(tool => tool.name === 'create_workspace'))
  assert.equal((await call('list_apis')).error.code, 'WORKSPACE_NOT_OPEN')
  assert.equal((await call('create_collection', { name: 'EMS' })).error.code, 'WORKSPACE_NOT_OPEN')
  assert.equal((await call('create_workspace', { name: 'EMS', path: '/tmp' })).error.code, 'INVALID_INPUT')
  assert.equal((await call('create_workspace', { name: 'EMS' })).data.status, 'cancelled')
  assert.equal((await call('create_workspace', { name: 'EMS' })).data.status, 'created')
  assert.equal(mcp.status('created'), connection)
  assert.equal((await call('create_workspace', { name: 'Again' })).error.code, 'WORKSPACE_ALREADY_EXISTS')
  const created = (await call('create_collection', { name: 'EMS' })).data
  const existing = (await call('create_collection', { name: ' ems ' })).data
  assert.deepEqual(existing, { ...created, status: 'existing' })
  assert.equal(notifications, 1)
  assert.deepEqual((await call('list_apis', { collectionId: created.id })).data.collections, [
    { id: created.id, name: 'EMS', apis: [] },
  ])
})

test('MCP preview classifies candidates and only exposes the active workspace preview', async t => {
  const mcp = new WorkspaceMcp()
  t.after(() => mcp.stop())
  const workspaceDoc = JSON.parse(snapshot.workspace.json)
  const collection = workspaceDoc.collections[0]
  const savedId = collection.apiIds[0]
  const saved = {
    id: savedId, name: 'Order lookup', method: 'GET', url: '{{baseUrl}}/orders/{{id}}',
    request: { path: [{ name: 'id', type: 'string', required: true }], query: [], headers: [], body: { format: 'none' } },
    response: { success: [], errors: [] },
  }
  const activeSnapshot = { ...snapshot, apis: [{ id: savedId, json: JSON.stringify(saved) }] }
  const connection = await mcp.start('orders', async () => activeSnapshot)
  const client = new Client({ name: 'preview-test', version: '1.0.0' })
  t.after(() => client.close())
  await client.connect(new StreamableHTTPClientTransport(new URL(connection.url), {
    requestInit: { headers: { Authorization: `Bearer ${connection.token}` } },
  }))
  const lookup = {
    method: 'GET', path: '/orders/{id}', name: 'Order lookup',
    parameters: [{ in: 'path', name: 'id', type: 'string', required: true }],
    responses: [], source: { file: 'src/orders-server.mjs', line: 8 },
  }
  const preview = candidates => client.callTool({ name: 'preview_import', arguments: { collectionId: collection.id, candidates } })
  const same = (await preview([lookup])).structuredContent.data
  assert.equal(same.items[0].status, 'unchanged')
  const result = (await preview([
    {
      ...lookup, parameters: [...lookup.parameters, { in: 'query', name: 'includeItems', type: 'boolean', required: false }],
      responses: [{ status: 200, mediaType: 'application/json', schema: { type: 'object', properties: { items: { type: 'array' } } } }],
    },
    {
      method: 'POST', path: '/orders', name: 'Create order', parameters: [],
      requestBody: { mediaType: 'application/json', schema: { type: 'object', required: ['item'], properties: { item: { type: 'string' } } } },
      responses: [{ status: 201 }], source: { file: 'src/orders-server.mjs', line: 17 },
    },
    { ...lookup, path: '/current-orders/{id}' },
  ])).structuredContent.data

  assert.deepEqual(result.counts, { changed: 1, new: 1, unchanged: 0, conflict: 1 })
  assert.equal(result.items[0].changes.find(change => change.field === 'QUERY includeItems')?.proposed, 'boolean')
  assert.equal(result.items[0].changes.find(change => change.field === '응답 200/items')?.proposed, 'array')
  assert.equal(result.items[1].changes.find(change => change.field === '요청 본문/item')?.proposed, 'string · 필수')
  assert.equal(result.items[2].matches[0].apiId, savedId)
  assert.equal(mcp.preview('orders').previewId, result.previewId)
  assert.equal(mcp.preview('other'), null)
  assert.equal((await preview([{ ...lookup, source: { file: '../secret', line: 1 } }])).structuredContent.error.code, 'INVALID_INPUT')
  assert.equal((await preview([{ ...lookup, path: '//outside' }])).structuredContent.error.code, 'INVALID_INPUT')
  assert.equal(mcp.preview('orders').previewId, result.previewId)
  assert.equal(JSON.parse(activeSnapshot.apis[0].json).url, saved.url)

  const duplicate = (await preview([lookup, { ...lookup, path: '/orders/{orderId}' }])).structuredContent.data
  assert.equal(duplicate.counts.conflict, 2)
  mcp.stop('orders')
  assert.equal(mcp.preview('orders'), null)
})

test('MCP import queues explicit add and update choices and writes once after approval', async t => {
  const mcp = new WorkspaceMcp()
  t.after(() => mcp.stop())
  const manifest = JSON.parse(snapshot.workspace.json)
  const collectionId = manifest.collections[0].id
  const existing = JSON.parse(snapshot.apis[0].json)
  let writes = 0
  const connection = await mcp.start('orders', async () => snapshot, async (_operationId, revision, changes) => {
    assert.equal(revision, snapshot.revision)
    assert.equal(changes.length, 3)
    const update = JSON.parse(changes.find(change => change.id === existing.id).json)
    assert.equal(update.id, existing.id)
    assert.deepEqual(update.documentation, existing.documentation)
    assert.deepEqual(update.presets, existing.presets)
    assert.match(update.url, /\/v2\/robots\//)
    const added = JSON.parse(changes.find(change => change.kind === 'api' && change.id !== existing.id).json)
    assert.equal(added.url, '{{baseUrl}}/orders/{{device_id}}')
    const { values } = added.presets[0]
    assert.deepEqual(values.path[added.request.path[0].id], { enabled: true, value: '1' })
    assert.deepEqual(values.query[added.request.query[0].id], { enabled: true, value: 'true' })
    const bodySamples = Object.fromEntries(added.request.body.json
      .filter(field => Object.hasOwn(values.body.fields, field.id))
      .map(field => [field.name, values.body.fields[field.id]]))
    assert.deepEqual(bodySamples, { item: 'example', date: '2026-01-01', status: 'active', tags: '["alpha"]' })
    writes++
  })
  const client = new Client({ name: 'import-test', version: '1.0.0' })
  t.after(() => client.close())
  await client.connect(new StreamableHTTPClientTransport(new URL(connection.url), {
    requestInit: { headers: { Authorization: `Bearer ${connection.token}` } },
  }))
  const preview = (await client.callTool({ name: 'preview_import', arguments: { collectionId, candidates: [
    { method: 'GET', path: '/v2/robots/{robotId}', name: existing.name, parameters: [], responses: [], source: { file: 'routes.mjs', line: 1 } },
    { method: 'POST', path: '/orders/{device_id}', name: '주문 생성', parameters: [
      { in: 'path', name: 'device_id', type: 'integer', required: true },
      { in: 'query', name: 'active', type: 'boolean', required: true },
    ], responses: [], requestBody: { mediaType: 'application/json', schema: {
      type: 'object', required: ['item', 'date', 'status', 'tags'], properties: {
        item: { type: 'string' },
        date: { type: 'string', format: 'date' },
        status: { type: 'string', enum: ['active', 'inactive'] },
        tags: { type: 'array', items: { type: 'string', enum: ['alpha'] } },
        note: { type: 'string' },
      },
    } },
      source: { file: 'routes.mjs', line: 8 } },
  ] } })).structuredContent.data
  const { previewId, items } = preview
  const selections = [
    { candidateId: items[0].candidateId, action: 'update', apiId: existing.id },
    { candidateId: items[1].candidateId, action: 'add' },
  ]
  const apply = selections => client.callTool({ name: 'apply_import', arguments: { previewId, selections } })
  const pending = (await apply(selections)).structuredContent.data
  assert.deepEqual(pending.issues, [])
  assert.equal(pending.status, 'pending_approval')
  assert.equal(pending.selections[0].apiId, existing.id)
  assert.equal(writes, 0)
  const decision = { previewId, handle: 'orders', approve: true }
  await assert.rejects(mcp.decide({ ...decision, dirtyApiIds: [existing.id] }), { code: 'FILE_CONFLICT' })
  assert.equal(writes, 0)
  const approved = await mcp.decide({ ...decision, dirtyApiIds: [] })
  assert.equal(approved.status, 'applied')
  assert.equal((await apply(selections)).structuredContent.data.status, 'applied')
  assert.equal((await apply()).structuredContent.data.status, 'applied')
  assert.equal(writes, 1)
})

test('MCP tests enforce origin and one-time approval and return only check metadata', async t => {
  const mcp = new WorkspaceMcp()
  let requests = 0
  const apiServer = createServer((request, response) => {
    requests++
    const status = request.method === 'POST' ? 201 : 200
    response.writeHead(status, { 'Content-Type': 'application/json', 'X-Private': 'internal-header' })
      .end(JSON.stringify({ items: ['private-value'] }))
  })
  apiServer.listen(0, '127.0.0.1')
  await once(apiServer, 'listening')
  t.after(() => { mcp.stop(); apiServer.close(); apiServer.closeAllConnections() })
  const origin = `http://127.0.0.1:${apiServer.address().port}`
  const base = JSON.parse(snapshot.apis[0].json)
  const apis = ['GET', 'POST'].map(method => {
    const api = { ...base, id: randomUUID(), name: `Orders ${method}`, method, url: '{{baseUrl}}/orders' }
    return { id: api.id, json: JSON.stringify(api) }
  })
  const connection = await mcp.start('tests', async () => ({ ...snapshot, apis }), undefined, (request, _revision, signal) => {
    const { method, url, headers, body } = request
    return executeHttp({ method, url, headers, body }, undefined, signal)
  })
  const client = new Client({ name: 'http-test', version: '1.0.0' })
  t.after(() => client.close())
  await client.connect(new StreamableHTTPClientTransport(new URL(connection.url), {
    requestInit: { headers: { Authorization: `Bearer ${connection.token}` } },
  }))
  const environmentId = snapshot.environments[0].id
  const action = input => mcp.testCommand({ handle: 'tests', ...input })
  const call = async args => (await client.callTool({ name: 'run_api_test', arguments: args })).structuredContent
  const expect = { status: 200, fields: [{ pointer: '/items', type: 'array' }, { pointer: '/missing', type: 'string' }] }
  const descriptor = { requestId: randomUUID(), apiId: apis[0].id, environmentId, expect }
  assert.equal((await call(descriptor)).error.code, 'DESTINATION_DENIED')
  action({ action: 'configure', policy: { environmentId, origin } })
  const blocked = (await call(descriptor)).data
  function prepare(job, url = origin + '/orders') {
    action({ action: 'prepared', approvalId: job.approvalId, request: { url, headers: [], body: { format: 'none', text: '' } } })
  }
  prepare(blocked, 'http://127.0.0.1:1/orders')
  assert.equal((await call({ approvalId: blocked.approvalId })).data.code, 'DESTINATION_DENIED')
  assert.equal(requests, 0)

  async function complete(approvalId) {
    for (let index = 0; index < 100; index++) {
      const { data } = await call({ approvalId })
      if (data.status === 'completed') { return data }
      assert.notEqual(data.status, 'failed', data.code)
      await delay(10)
    }
    throw new Error('MCP test did not complete')
  }

  const read = (await call({ ...descriptor, requestId: randomUUID() })).data
  prepare(read)
  const output = await complete(read.approvalId)
  assert.equal(output.statusCode, 200)
  assert.equal(output.passed, false)
  assert.deepEqual(output.checks.map(check => check.actual), [200, 'array', 'missing'])
  assert.doesNotMatch(JSON.stringify(output), /private-value|internal-header/)

  const write = (await call({ requestId: randomUUID(), apiId: apis[1].id, environmentId, expect: { status: 201 } })).data
  prepare(write)
  assert.equal((await call({ approvalId: write.approvalId })).data.status, 'pending_approval')
  assert.equal(requests, 1)
  action({ action: 'decide', approvalId: write.approvalId, approve: true })
  action({ action: 'decide', approvalId: write.approvalId, approve: true })
  assert.equal((await complete(write.approvalId)).passed, true)
  assert.equal((await call({ approvalId: write.approvalId })).data.statusCode, 201)
  assert.equal(requests, 2)
})
