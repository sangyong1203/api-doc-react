import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { WorkspaceMcp } from '../../dist-electron/electron/workspace/workspace-mcp.cjs'

const { valid: [{ files }] } = JSON.parse(readFileSync(new URL('../../../doc/storage-v1.samples.json', import.meta.url), 'utf8'))
const documents = Object.entries(files).map(([path, data]) => ({ path, id: data.id, json: JSON.stringify(data) }))
const snapshot = {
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
  assert.deepEqual((await client.listTools()).tools.map(tool => tool.name), ['list_apis', 'preview_import'])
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
