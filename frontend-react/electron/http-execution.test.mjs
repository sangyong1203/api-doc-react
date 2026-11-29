import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { Buffer } from 'node:buffer'

const { executeHttp } = createRequire(import.meta.url)('../dist-electron/electron/http-execution.cjs')

test('로컬 서버에서 일곱 메서드, UTF-8 본문, 오류 응답, 리다이렉트 비추적을 확인한다', async t => {
  const requests = []
  const server = createServer(async (request, response) => {
    const chunks = []
    for await (const chunk of request) { chunks.push(chunk) }
    requests.push({ method: request.method, url: request.url, body: Buffer.concat(chunks).toString('utf8'), headers: request.headers })
    if (request.url === '/redirect') {
      response.writeHead(307, { location: '/must-not-follow' }).end()
    } else {
      response.writeHead(request.method === 'DELETE' ? 422 : request.method === 'OPTIONS' ? 503 : 200, { 'content-type': 'text/plain' }).end('원본 응답\n')
    }
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => new Promise(resolve => server.close(resolve)))
  const base = `http://127.0.0.1:${server.address().port}`
  const input = { method: 'GET', url: base + '/items?tag=one&tag=two', headers: [{ name: 'Authorization', value: 'Bearer test-only' }], body: { format: 'text', text: '한 글\n' } }
  for (const method of ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']) {
    const response = await executeHttp({ ...input, method })
    const request = requests.at(-1)
    assert.equal(request.method, method)
    assert.equal(request.url, '/items?tag=one&tag=two')
    assert.equal(request.headers.authorization, 'Bearer test-only')
    assert.equal(request.body, ['GET', 'HEAD'].includes(method) ? '' : '한 글\n')
    assert.equal(response.body, method === 'HEAD' ? '' : '원본 응답\n')
    assert.equal(response.status, method === 'DELETE' ? 422 : method === 'OPTIONS' ? 503 : 200)
    assert.ok(response.headers.toLowerCase().includes('content-type: text/plain'))
  }
  assert.equal((await executeHttp({ ...input, url: base + '/redirect' })).status, 307)
  assert.equal(requests.length, 8)
  assert.equal(requests.at(-1).url, '/redirect')
  await assert.rejects(executeHttp({ ...input, url: 'file:///not-a-network-url' }), { code: 'INVALID_REQUEST' })
  await assert.rejects(executeHttp({ ...input, url: base.replace('://', '://user:secret@') }), { code: 'INVALID_REQUEST' })
  await assert.rejects(executeHttp({ ...input, headers: [{ name: 'Content-Length', value: '2' }] }), { code: 'INVALID_REQUEST' })
  assert.equal(requests.length, 8)
})
