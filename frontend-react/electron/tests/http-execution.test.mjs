import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { Buffer } from 'node:buffer'

const { executeHttp } = createRequire(import.meta.url)('../../dist-electron/electron/request-runner/http-execution.cjs')

test('교차 출처 리다이렉트와 쿠키 자동 재전송을 막는다', async t => {
  const received = []
  const destination = createServer((_request, response) => {
    received.push('destination')
    response.end()
  })
  destination.listen(0, '127.0.0.1')
  t.after(() => new Promise(resolve => destination.close(resolve)))
  await once(destination, 'listening')
  const location = `http://localhost:${destination.address().port}/target`
  const source = createServer((request, response) => {
    received.push({ cookie: request.headers.cookie, authorization: request.headers.authorization })
    if (request.url === '/redirect') {
      response.writeHead(302, { Location: location, 'Set-Cookie': 'session=server-only; Path=/' }).end()
      return
    }
    response.end()
  })
  source.listen(0, '127.0.0.1')
  t.after(() => new Promise(resolve => source.close(resolve)))
  await once(source, 'listening')
  const base = `http://127.0.0.1:${source.address().port}`
  const input = { method: 'GET', body: { format: 'none', text: '' } }
  const result = await executeHttp({ ...input, url: base + '/redirect', headers: [
    { name: 'Authorization', value: 'Bearer test-only' },
    { name: 'Cookie', value: 'manual=1' },
  ] })
  assert.equal(result.status, 302)
  assert.ok(result.headers.includes(`Location: ${location}`))
  assert.ok(result.headers.includes('Set-Cookie: session=server-only; Path=/'))
  await executeHttp({ ...input, url: base + '/next', headers: [] })
  assert.deepEqual(received, [
    { cookie: 'manual=1', authorization: 'Bearer test-only' },
    { cookie: undefined, authorization: undefined },
  ])
})

test('30초 타임아웃과 연결 단절을 구분한다', async t => {
  const server = createServer((request, response) => {
    if (request.url === '/disconnect') { response.destroy(); return }
    response.writeHead(200).write('partial')
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    server.closeAllConnections()
    return new Promise(resolve => server.close(resolve))
  })
  const base = `http://127.0.0.1:${server.address().port}`
  const input = { method: 'GET', headers: [], body: { format: 'none', text: '' } }
  await assert.rejects(executeHttp({ ...input, url: base + '/disconnect' }), { code: 'HTTP_NETWORK_FAILED' })

  t.mock.timers.enable({ apis: ['setTimeout'] })
  const requestStarted = once(server, 'request')
  const timedOut = assert.rejects(executeHttp({ ...input, url: base + '/slow' }), { code: 'HTTP_TIMEOUT' })
  await requestStarted
  t.mock.timers.tick(30_000)
  await timedOut
  t.mock.timers.reset()
})

test('응답 형식, 원본 크기, 수신 완료 시간 및 8 MiB 경계를 확인한다', async t => {
  const limit = 8 * 1024 * 1024
  const json = '{"id":9007199254740993,"message":"한글"}'
  const cases = [
    ['application/problem+json', json, 'json', json],
    ['application/json', '{잘못된 JSON', 'text', '{잘못된 JSON'],
    ['text/plain', ' 한글\n', 'text', ' 한글\n'],
    ['application/octet-stream', 'ASCII', 'binary', ''],
    ['text/plain', Buffer.of(0xff), 'binary', ''],
    ['application/json', '', 'text', ''],
    ['application/octet-stream', Buffer.alloc(limit), 'binary', ''],
    ['application/octet-stream', Buffer.alloc(limit + 1), null, ''],
  ]
  const server = createServer((request, response) => {
    const [contentType, body] = cases[Number(request.url.slice(1))]
    response.writeHead(422, { 'Content-Type': contentType, 'Set-Cookie': ['a=1', 'b=2'] })
    response.flushHeaders()
    setTimeout(() => response.end(body), 25)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => new Promise(resolve => server.close(resolve)))
  const base = `http://127.0.0.1:${server.address().port}`
  for (const [index, [contentType, body, bodyKind, expectedBody]] of cases.entries()) {
    const result = executeHttp({ method: 'GET', url: `${base}/${index}`, headers: [], body: { format: 'none', text: '' } })
    if (bodyKind === null) {
      await assert.rejects(result, { code: 'HTTP_RESPONSE_TOO_LARGE', message: '응답 본문이 8 MiB를 초과했습니다.' })
      continue
    }
    const response = await result
    assert.equal(response.status, 422)
    assert.equal(response.contentType, contentType)
    assert.equal(response.bodyKind, bodyKind)
    assert.equal(response.body, expectedBody)
    assert.equal(response.sizeBytes, Buffer.byteLength(body))
    assert.ok(response.durationMs >= 20)
    assert.match(response.headers, /Set-Cookie: a=1\nSet-Cookie: b=2/)
  }
})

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

test('요청 형식별 실제 바이트, Multipart 경계값·중복 키·파일명을 확인한다', async t => {
  const received = []
  const server = createServer(async (request, response) => {
    const chunks = []
    for await (const bytes of request) { chunks.push(bytes) }
    received.push({ bytes: Buffer.concat(chunks), contentType: request.headers['content-type'], url: request.url,
      contentLength: request.headers['content-length'] })
    response.writeHead(204).end()
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => new Promise(resolve => server.close(resolve)))
  const input = { method: 'POST', url: `http://127.0.0.1:${server.address().port}/items?tag=%ED%95%9C&tag=%2B`, headers: [] }
  for (const [format, text, contentType] of [
    ['json', '{"names":["한 글","+"]}', 'application/json'],
    ['text', ' 첫 줄\n두 번째 줄  ', 'text/plain; charset=utf-8'],
    ['urlencoded', 'tag=%ED%95%9C+%EA%B8%80&tag=%2B', 'application/x-www-form-urlencoded'],
  ]) {
    const result = await executeHttp({ ...input, body: { format, text } })
    const request = received.at(-1)
    assert.deepEqual(request.bytes, Buffer.from(text))
    assert.equal(request.contentType, contentType)
    assert.equal(request.url, '/items?tag=%ED%95%9C&tag=%2B')
    assert.deepEqual(result.sent, { bodyBytes: request.bytes.length, generatedContentType: contentType })
  }
  const body = { format: 'multipart', parts: [
    { kind: 'text', name: 'tag', value: '첫 번째' },
    { kind: 'file', name: 'tag', filename: '한글.bin', contentType: 'application/octet-stream', bytes: Uint8Array.of(0, 255, 13, 10, 128) },
    { kind: 'text', name: 'tag', value: '+&' },
  ] }
  const result = await executeHttp({ ...input, headers: [{ name: 'content-type', value: 'multipart/form-data; boundary=not-used' }], body })
  const request = received.at(-1)
  assert.match(request.contentType, /^multipart\/form-data; boundary=/)
  assert.ok(!request.contentType.includes('not-used'))
  assert.equal(Number(request.contentLength), request.bytes.length)
  assert.deepEqual(result.sent, { bodyBytes: request.bytes.length, generatedContentType: request.contentType })
  const parsed = [...(await new Response(request.bytes, { headers: { 'content-type': request.contentType } }).formData()).entries()]
  assert.deepEqual(parsed.map(([key]) => key), ['tag', 'tag', 'tag'])
  assert.equal(parsed[0][1], '첫 번째')
  assert.equal(parsed[1][1].name, '한글.bin')
  assert.deepEqual(new Uint8Array(await parsed[1][1].arrayBuffer()), body.parts[1].bytes)
  assert.equal(parsed[2][1], '+&')
  await assert.rejects(executeHttp({ ...input, body: { ...body, parts: [{ ...body.parts[1], filename: '/private/file.bin' }] } }), { code: 'INVALID_REQUEST' })
  await assert.rejects(executeHttp({ ...input, body: { ...body, parts: [{ ...body.parts[1], bytes: new Uint8Array(8 * 1024 * 1024) }] } }), { code: 'PAYLOAD_TOO_LARGE' })
  assert.equal(received.length, 4)
})
