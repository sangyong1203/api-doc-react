import test from 'node:test'
import { prepareRequest } from './requestVariables.ts'
import { Buffer, File } from 'node:buffer'
import assert from 'node:assert/strict'
import { getRequestBody, addBodyField, arrayPlaceholder, changeBodyFieldType, hasChildFields, createMultipartForm, describeMultipart, withDefaultBodyView, createRequestUrl, serializeQuery, queryFieldError, validateRequest, validateMultipart, fieldValueError, importBody, parseFieldValue, serializeBody, validateStructure } from './requestSchema.ts'
import { applyPayload, copyPayload } from '../payload-presets/types.ts'

test('요청 헤더는 기존 타입과 필수 설정의 영향을 받지 않고 활성 행의 이름을 검사한다', () => {
  const header = { id: 'header', enabled: true, name: 'X-Example', value: 'text' }
  const request = { headers: [header], pathParams: [], queryParams: [], bodyFormat: 'none',
    schema: { fields: { header: { type: 'number', required: true, description: '' } }, body: [] } }
  assert.equal(validateRequest(request), null)
  assert.equal(validateRequest({ ...request, headers: [{ ...header, value: '' }] }), null)
  assert.ok(validateRequest({ ...request, headers: [{ ...header, name: '' }] }))
})

test('JSON 구조와 0·false·null·배열 루트가 왕복 변환된다', () => {
  for (const data of [{ a: 0, b: false, c: null, list: [{ same: 1 }, { same: 2 }], empty: [] }, [1, 'text', false, null], false, 0, null, '']) {
    const imported = importBody(JSON.stringify(data), [])
    assert.deepEqual(JSON.parse(serializeBody(imported.fields, imported.values)), data)
  }
  assert.equal(parseFieldValue('false', 'boolean'), false)
  assert.throws(() => parseFieldValue('"false"', 'boolean'))
  assert.throws(() => parseFieldValue('0', 'boolean'))
  assert.throws(() => parseFieldValue('1', 'boolean'))
  assert.equal(parseFieldValue('true', 'boolean'), true)
})

test('명세 ID와 설명을 유지하고 잘못된 원문은 변환하지 않는다', () => {
  const first = importBody('{"a":{"value":1},"b":{"value":2}}', [])
  const annotated = first.fields.map((field) => ({ ...field, description: '설명', required: true }))
  const next = importBody('{"a":{"value":3},"b":{"value":4}}', annotated)
  assert.deepEqual(next.fields, annotated)
  assert.throws(() => importBody('{broken', annotated))
  const sibling = next.fields.find((field) => field.name === 'a')
  const duplicate = { ...sibling, id: 'duplicate' }
  assert.throws(() => serializeBody([...next.fields, duplicate], next.values), /중복/)
})

test('필수값과 숫자·불리언 입력을 검증한다', () => {
  const spec = { type: 'number', required: true, description: '' }
  assert.equal(fieldValueError('0', spec), null)
  assert.ok(fieldValueError('', spec))
  assert.ok(fieldValueError('"1"', spec))
  assert.equal(fieldValueError('false', { ...spec, type: 'boolean' }), null)
})

test('세트 적용은 API 명세·키·구조를 보존하고 값만 복원한다', () => {
  const request = { id: 'api', pathParams: [], headers: [], queryParams: [{ id: 'q', name: 'old', value: '1', enabled: true }], body: '', schema: { fields: { q: { type: 'number', required: false, description: '공통' } }, body: [] } }
  const preset = copyPayload(request)
  assert.equal('name' in preset.queryParams[0], false)
  request.documentation = { description: 'API 공통 설명', requestExample: '{"value":0}', responseExample: '{"ok":false}' }
  assert.equal('documentation' in copyPayload(request), false)
  request.queryParams[0].name = 'renamed'
  request.queryParams[0].value = '9'
  request.queryParams.push({ id: 'new', name: 'added', value: '7', enabled: true })
  const restored = applyPayload(request, preset)
  assert.equal(restored.queryParams[0].name, 'renamed')
  assert.equal(restored.queryParams[0].value, '1')
  assert.equal(restored.queryParams[1].name, 'added')
  assert.equal(restored.queryParams[1].value, '')
  assert.equal(restored.schema, request.schema)
  assert.deepEqual(restored.documentation, request.documentation)
  restored.queryParams[0].value = '3'
  assert.equal(preset.queryParams[0].value, '1')
})


test('응답 명세의 중복 키는 같은 부모 안에서만 거부한다', () => {
  const { fields } = importBody('{"a":{"id":1},"b":{"id":2}}', [])
  assert.equal(validateStructure(fields), null)
  const a = fields.find((field) => field.name === 'a')
  assert.ok(validateStructure([...fields, { ...a, id: 'duplicate' }]))
})


test('단일 타입 배열은 하위 필드 없이 값으로 저장하고 원소 타입을 검증한다', () => {
  for (const [type, data] of [['string array', ['A', 'B']], ['number array', [0, 2]], ['boolean array', [false, true]]]) {
    const imported = importBody(JSON.stringify(data), [])
    assert.equal(imported.fields[0].type, type)
    assert.equal(imported.fields.length, 1)
    assert.equal(hasChildFields(type), false)
    assert.ok(arrayPlaceholder(type))
    assert.deepEqual(JSON.parse(serializeBody(imported.fields, imported.values)), data)
  }
  assert.throws(() => parseFieldValue('[1,"2"]', 'number array'))
  assert.throws(() => parseFieldValue('[false]', 'string array'))
  assert.throws(() => parseFieldValue('{}', 'number array'))
})

test('객체 배열은 객체 항목을 유지하고 빈 배열의 지정 타입을 보존한다', () => {
  const imported = importBody('[{"id":1},{"id":2}]', [])
  assert.equal(imported.fields[0].type, 'object array')
  assert.equal(hasChildFields('object array'), true)
  assert.deepEqual(JSON.parse(serializeBody(imported.fields, imported.values)), [{ id: 1 }, { id: 2 }])
  const first = importBody('[1,2]', [])
  assert.equal(importBody('[]', first.fields).fields[0].type, 'number array')
  assert.throws(() => changeBodyFieldType(first.fields, first.values, first.fields[0], 'object array'))
  const generic = changeBodyFieldType(first.fields, first.values, first.fields[0], 'array')
  assert.deepEqual(JSON.parse(serializeBody(generic.fields, generic.values)), [1, 2])
})


test('객체 배열의 추가는 항목 객체 안에 문자열 필드를 추가한다', () => {
  const empty = importBody('[]', [], 'object array')
  const added = addBodyField(empty.fields, empty.values, empty.fields[0])
  assert.equal(added.fields.length, 3)
  assert.equal(added.fields[2].type, 'string')
  assert.equal(added.fields[2].parentId, added.fields[1].id)
  assert.deepEqual(JSON.parse(serializeBody(added.fields, added.values)), [{ field1: '' }])
  const second = addBodyField(added.fields, added.values, added.fields[0])
  assert.deepEqual(JSON.parse(serializeBody(second.fields, second.values)), [{ field1: '', field2: '' }])
  const multiple = importBody('[{"id":1},{"id":2}]', [])
  const changed = addBodyField(multiple.fields, multiple.values, multiple.fields[0])
  assert.deepEqual(JSON.parse(serializeBody(changed.fields, changed.values)), [{ id: 1, field1: '' }, { id: 2, field1: '' }])
  const primitive = importBody('[1,2]', [])
  assert.deepEqual(addBodyField(primitive.fields, primitive.values, primitive.fields[0]), primitive)
})


test('선택 boolean·number 빈 값은 생략하고 필수값과 입력된 타입은 검증한다', () => {
  const imported = importBody('{"flag":false,"count":0}', [])
  const flag = imported.fields.find((field) => field.name === 'flag')
  const count = imported.fields.find((field) => field.name === 'count')
  const empty = { ...imported.values, [flag.id]: '', [count.id]: '' }
  assert.deepEqual(JSON.parse(serializeBody(imported.fields, empty)), {})
  assert.deepEqual(JSON.parse(serializeBody(imported.fields, imported.values)), { flag: false, count: 0 })
  assert.throws(() => serializeBody(imported.fields.map((field) => field.id === flag.id ? { ...field, required: true } : field), empty), /필수값/)
  assert.throws(() => serializeBody(imported.fields, { ...empty, [flag.id]: 'wrong' }), /boolean/)
  assert.throws(() => serializeBody(imported.fields, { ...empty, [count.id]: 'wrong' }), /number/)
})


test('Multipart Form은 텍스트·파일·중복 키를 보존하고 비활성 행은 제외한다', async () => {
  const file = new File(['sample'], 'sample.txt', { type: 'text/plain' })
  const request = { bodyFormat: 'multipart', multipartFields: [
    { id: 'text1', name: 'tag', value: 'A', enabled: true },
    { id: 'text2', name: 'tag', value: 'B', enabled: true },
    { id: 'upload', name: 'file', value: '', enabled: true },
    { id: 'off', name: 'ignored', value: 'off', enabled: false },
  ], multipartFiles: { upload: { selectionId: 'selected', file } }, schema: { fields: { upload: { type: 'file', required: true, description: '' } }, body: [] } }
  const form = createMultipartForm(request)
  assert.deepEqual(form.getAll('tag'), ['A', 'B'])
  assert.equal(form.has('ignored'), false)
  assert.equal(form.get('file').name, 'sample.txt')
  assert.equal(await form.get('file').text(), 'sample')
  const preview = JSON.parse(describeMultipart(request))
  assert.deepEqual(preview[2].file, { name: 'sample.txt', size: 6 })
  assert.equal(JSON.stringify(preview).includes('sample"'), false)
})

test('필수 파일 누락과 JSON에서의 file 타입을 거부한다', () => {
  const request = { multipartFields: [{ id: 'upload', name: 'file', value: '', enabled: true }], schema: { fields: { upload: { type: 'file', required: true } } } }
  assert.match(validateMultipart(request), /파일을 선택/)
  assert.throws(() => createMultipartForm(request), /파일을 선택/)
  assert.throws(() => parseFieldValue('data', 'file'), /Multipart Form/)
  const fields = importBody('{"file":""}', [])
  assert.ok(validateRequest({ pathParams: [], queryParams: [], headers: [], bodyView: 'fields', schema: { fields: {}, body: fields.fields.map((field) => field.name === 'file' ? { ...field, type: 'file' } : field) }, bodyValues: fields.values }))
})

test('파일 선택은 세트별로 복원하고 파일 내용은 메타데이터 미리보기에 포함하지 않는다', () => {
  const firstFile = new File(['first'], 'same.txt')
  const secondFile = new File(['second'], 'same.txt')
  const request = { pathParams: [], queryParams: [], headers: [], body: '', bodyFormat: 'multipart', multipartFields: [{ id: 'upload', name: 'file', value: '', enabled: true }], multipartFiles: { upload: { selectionId: 'first', file: firstFile } } }
  const first = copyPayload(request)
  const changed = { ...request, multipartFiles: { upload: { selectionId: 'second', file: secondFile } } }
  assert.notEqual(JSON.stringify(first), JSON.stringify(copyPayload(changed)))
  const restored = applyPayload(changed, first)
  assert.equal(restored.multipartFiles.upload.file, firstFile)
  assert.equal(restored.multipartFiles.upload.selectionId, 'first')
  delete restored.multipartFiles.upload
  assert.equal(first.multipartFiles.upload.file, firstFile)
})


test('본문 기본 보기는 필드 편집이며 잘못된 JSON과 명시적 원문 선택은 보존한다', () => {
  const initial = withDefaultBodyView({ body: '{"name":"로봇"}' })
  assert.equal(initial.bodyView, 'fields')
  assert.deepEqual(JSON.parse(serializeBody(initial.schema.body, initial.bodyValues)), { name: '로봇' })
  assert.equal(withDefaultBodyView({ body: '' }).bodyView, 'fields')
  const broken = withDefaultBodyView({ body: '{broken' })
  assert.equal(broken.bodyView, 'json')
  assert.equal(broken.body, '{broken')
  const raw = { body: '{}', bodyView: 'json' }
  assert.equal(withDefaultBodyView(raw), raw)
})


test('Query 배열은 키 반복을 기본으로 순서·중복·0·false를 보존한다', () => {
  const fields = [
    { id: 'ids', name: 'ids', value: '[0,2,2]', enabled: true },
    { id: 'flag', name: 'flag', value: '[false,true]', enabled: true },
    { id: 'again', name: 'ids', value: '9', enabled: true },
    { id: 'off', name: 'off', value: 'broken', enabled: false },
  ]
  const specs = { ids: { type: 'number array', required: false }, flag: { type: 'boolean array', required: false } }
  const result = serializeQuery(fields, specs)
  assert.equal(result.queryString, 'ids=0&ids=2&ids=2&flag=false&flag=true&ids=9')
  assert.equal(result.fields.length, 6)
  assert.equal(fields[0].value, '[0,2,2]')
})

test('Query 쉼표 구분은 원소별 예약문자와 한글을 인코딩한다', () => {
  const fields = [{ id: 'tags', name: '태그', value: '["A&B","x,y","한 글","a+b"]', enabled: true }]
  const specs = { tags: { type: 'string array', queryArrayFormat: 'comma', required: false } }
  const result = serializeQuery(fields, specs)
  assert.equal(result.queryString, `${encodeURIComponent('태그')}=A%26B,x%2Cy,${encodeURIComponent('한 글')},a%2Bb`)
  assert.deepEqual(result.fields, [{ name: '태그', value: 'A&B,x,y,한 글,a+b' }])
})

test('Query 빈 선택 배열은 생략하며 필수 빈 배열과 원소 타입 오류는 거부한다', () => {
  const field = { id: 'ids', name: 'ids', value: '[]', enabled: true }
  const optional = { type: 'number array', required: false }
  assert.equal(serializeQuery([field], { ids: optional }).queryString, '')
  assert.equal(serializeQuery([{ ...field, value: '' }], { ids: optional }).queryString, '')
  assert.ok(queryFieldError('[]', { ...optional, required: true }))
  assert.throws(() => serializeQuery([{ ...field, value: '[1,"bad"]' }], { ids: optional }))
  assert.throws(() => serializeQuery([{ ...field, name: '' }], { ids: optional }))
})


test('Request URL은 기존 Query를 보존하고 fragment를 전송 대상에서 제외한다', () => {
  assert.equal(createRequestUrl('https://api.test/items', 'ids=1&ids=2'), 'https://api.test/items?ids=1&ids=2')
  assert.equal(createRequestUrl('https://api.test/items?limit=10#section', 'ids=1,2'), 'https://api.test/items?limit=10&ids=1,2')
  assert.equal(createRequestUrl('https://api.test/items?', 'page=1'), 'https://api.test/items?page=1')
  assert.equal(createRequestUrl('https://api.test/items?limit=10&', 'page=1'), 'https://api.test/items?limit=10&page=1')
  assert.equal(createRequestUrl('{{baseUrl}}/items#section', ''), '{{baseUrl}}/items')
})


test('Body 사용 해제는 값과 명세를 유지하고 실행용 본문에서만 제외한다', () => {
  const imported = importBody('{"name":"robot","count":0,"active":false,"nested":{"secret":"value"}}', [])
  const nested = imported.fields.find((field) => field.name === 'nested')
  const name = imported.fields.find((field) => field.name === 'name')
  const request = { body: '', bodyView: 'fields', schema: { fields: {}, body: imported.fields }, bodyValues: imported.values, bodyEnabled: { [nested.id]: false, [name.id]: false } }
  const original = JSON.parse(JSON.stringify(request))
  assert.deepEqual(JSON.parse(getRequestBody(request)), { count: 0, active: false })
  assert.deepEqual(request, original)
  assert.deepEqual(JSON.parse(getRequestBody({ ...request, bodyEnabled: {} })), { name: 'robot', count: 0, active: false, nested: { secret: 'value' } })
})

test('사용 해제된 Body 필드와 부모의 하위 필드는 값 검증과 배열 출력에서 제외한다', () => {
  const imported = importBody('{"count":1,"nested":{"required":1},"items":[{"value":1},{"value":2}]}', [])
  const count = imported.fields.find((field) => field.name === 'count')
  const nested = imported.fields.find((field) => field.name === 'nested')
  const required = imported.fields.find((field) => field.name === 'required')
  const array = imported.fields.find((field) => field.name === 'items')
  const first = imported.fields.find((field) => field.parentId === array.id)
  const fields = imported.fields.map((field) => field.id === count.id || field.id === required.id ? { ...field, required: true } : field)
  const values = { ...imported.values, [count.id]: 'invalid', [required.id]: '' }
  assert.deepEqual(JSON.parse(serializeBody(fields, values, { [count.id]: false, [nested.id]: false, [first.id]: false })), { items: [{ value: 2 }] })
  assert.throws(() => serializeBody(fields, values))
})

test('JSON 원문 보기에서도 Body 사용 여부를 적용하며 편집 원문은 보존한다', () => {
  const body = '{"name":"robot","count":0}'
  const imported = importBody(body, [])
  const name = imported.fields.find((field) => field.name === 'name')
  const request = { body, bodyView: 'json', schema: { fields: {}, body: imported.fields }, bodyEnabled: { [name.id]: false } }
  assert.deepEqual(JSON.parse(getRequestBody(request)), { count: 0 })
  assert.equal(request.body, body)
  assert.equal(getRequestBody({ ...request, bodyEnabled: {} }), body)
})

test('Body 사용 여부는 입력 세트별로 복사·복원하고 API 명세를 변경하지 않는다', () => {
  const imported = importBody('{"name":"robot"}', [])
  const name = imported.fields.find((field) => field.name === 'name')
  const request = { pathParams: [], queryParams: [], headers: [], body: '', bodyView: 'fields', schema: { fields: {}, body: imported.fields }, bodyValues: imported.values, bodyEnabled: { [name.id]: false } }
  const preset = copyPayload(request)
  request.bodyEnabled[name.id] = true
  const restored = applyPayload(request, preset)
  assert.equal(restored.bodyEnabled[name.id], false)
  assert.equal(request.bodyEnabled[name.id], true)
  assert.equal(restored.schema, request.schema)
  restored.bodyEnabled[name.id] = true
  assert.equal(preset.bodyEnabled[name.id], false)
})

test('URL 인코딩 폼은 활성 중복 키의 순서와 문자열을 보존하고 텍스트는 원문을 유지한다', () => {
  const request = { pathParams: [], queryParams: [], headers: [], body: '', bodyFormat: 'urlencoded', textBody: '  한 글\n&+  ',
    urlencodedFields: [
      { id: 'one', name: 'tag', enabled: true, value: '한 글 &+' },
      { id: 'two', name: 'tag', enabled: false, value: 'skip' },
      { id: 'three', name: 'tag', enabled: true, value: 'end' },
    ] }
  assert.equal(getRequestBody(request), 'tag=%ED%95%9C+%EA%B8%80+%26%2B&tag=end')
  assert.equal(getRequestBody({ ...request, bodyFormat: 'text' }), '  한 글\n&+  ')
  assert.equal(getRequestBody({ ...request, bodyFormat: 'none' }), '')
  const previous = copyPayload(request)
  const edited = { ...request, textBody: 'current', urlencodedFields: request.urlencodedFields.map(field => ({ ...field, value: 'current' })) }
  assert.deepEqual(applyPayload(edited, previous).urlencodedFields, request.urlencodedFields)
  assert.equal(applyPayload(edited, previous).textBody, request.textBody)
})
test('변수 치환은 세트 → API → 환경을 적용하고 템플릿 원문을 유지한다', () => {
  const variable = (name, value, enabled = true) => ({ name, value, enabled })
  const field = (id, value, enabled = true) => ({ id, ...variable(id, value, enabled) })
  const request = { method: 'POST', url: '{{baseUrl}}/items/{id}', bodyFormat: 'json', bodyView: 'fields',
    body: '', pathParams: [field('id', '{{item}}')], queryParams: [field('q', '{{tag}}'), field('ignored', '{{missing}}', false)],
    headers: [field('X-Site', '{{site}}')], errorResponses: [],
    apiVariables: [variable('site', 'api'), variable('item', 'a/b')],
    presetVariables: [variable('site', '', true), variable('tag', 'disabled', false)],
    schema: { fields: {}, body: [{ id: 'root', name: '$', parentId: null, type: 'number', required: true }] },
    bodyValues: { root: '{{count}}' } }
  const environment = [variable('baseUrl', 'https://example.invalid'), variable('tag', '환경 +'), variable('site', 'environment'), variable('count', '42')]
  const result = prepareRequest(request, environment)
  assert.equal(result.url, 'https://example.invalid/items/a%2Fb?q=%ED%99%98%EA%B2%BD%20%2B')
  assert.equal(result.request.headers[0].value, '')
  assert.equal(result.body, '42')
  assert.equal(request.headers[0].value, '{{site}}')
  assert.match(prepareRequest(request, environment.filter(variable => variable.name !== 'tag')).error, /Query q: tag 변수 누락/)
  assert.match(prepareRequest(request, [...environment, variable('count', 'bad')]).error, /number/)
  assert.match(prepareRequest(request, [...environment, { ...variable('tag', ''), secret: true }]).error, /비밀값 미설정/)
  assert.equal(prepareRequest({ ...request, method: 'HEAD' }, environment.filter(variable => variable.name !== 'count')).body, '')
})
test('인증 참조를 요청에 적용하고 미리보기에는 자동 생성한 인증값을 숨긴다', () => {
  const request = { method: 'GET', url: 'https://example.invalid/items', pathParams: [], queryParams: [], headers: [], body: '', errorResponses: [] }
  const vars = [['token', 'sample-token'], ['user', 'user'], ['password', 'sample-password'], ['key', 'a +&']].map(([name, value]) => ({ name, value, enabled: true }))
  const bearer = prepareRequest({ ...request, auth: { kind: 'bearer', token: '{{token}}' } }, vars)
  assert.equal(bearer.request.headers[0].value, 'Bearer sample-token')
  assert.equal(bearer.preview.headers[0].value, '[인증값 숨김]')
  const basic = prepareRequest({ ...request, auth: { kind: 'basic', username: '{{user}}', password: '{{password}}' } }, vars)
  assert.equal(basic.request.headers[0].value, `Basic ${Buffer.from('user:sample-password').toString('base64')}`)
  const auth = { kind: 'apiKey', name: 'key', value: '{{key}}', location: 'query' }
  const query = prepareRequest({ ...request, auth }, vars)
  assert.equal(query.url, 'https://example.invalid/items?key=a%20%2B%26')
  assert.ok(!query.preview.url.includes('a%20%2B%26'))
  assert.equal(prepareRequest({ ...request, auth: { ...auth, location: 'header' } }, vars).request.headers[0].value, 'a +&')
  assert.match(prepareRequest({ ...request, url: `${request.url}?%6bey=existing`, auth }, vars).error, /Query.*이미 있습니다/)
  assert.match(prepareRequest({ ...request, headers: [{ name: 'authorization', value: 'existing', enabled: true }], auth: { kind: 'bearer', token: '{{token}}' } }, vars).error, /Header.*이미 있습니다/)
  assert.match(prepareRequest({ ...request, auth: { kind: 'bearer', token: 'actual-value' } }, vars).error, /변수명/)
  assert.match(prepareRequest({ ...request, auth: { kind: 'bearer', token: '{{missing}}' } }, vars).error, /설정되지 않았습니다/)
  assert.equal(prepareRequest({ ...request, auth: { kind: 'none' } }, vars).request.headers.length, 0)
})
test('세션 비밀값은 구성된 요청에만 들어가고 URL·Path·Query·Header·본문 미리보기에서 가려진다', () => {
  const secret = 'sample-secret-token'
  const field = name => ({ id: name, name, enabled: true, value: '{{token}}' })
  const request = { method: 'POST', url: 'https://example.invalid/{{token}}/{id}', bodyFormat: 'text', textBody: '{{token}}',
    pathParams: [field('id')], queryParams: [field('q')], headers: [field('X-Token')], errorResponses: [], body: '',
    auth: { kind: 'bearer', token: '{{token}}' } }
  const environment = [{ name: 'token', enabled: true, secret: true, secretRef: 'ref', value: '' }]
  assert.match(prepareRequest(request, environment).error, /비밀값 미설정/)
  const prepared = prepareRequest(request, environment, ref => ref === 'ref' ? secret : undefined)
  assert.equal(prepared.request.headers[1].value, `Bearer ${secret}`)
  assert.equal(prepared.body, secret)
  assert.ok(prepared.url.includes(secret))
  assert.ok(!JSON.stringify(prepared.preview).includes(secret))
  assert.equal(environment[0].value, '')
  assert.equal(request.textBody, '{{token}}')
})
