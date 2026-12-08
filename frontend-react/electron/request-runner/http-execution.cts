import { request as httpRequest, validateHeaderName, validateHeaderValue } from 'node:http'
import { request as httpsRequest } from 'node:https'
import type { ClientRequest } from 'node:http'
import { HTTP_RESPONSE_LIMIT_MIB, type HttpResponse } from '../../src/types/desktopData.js'
import { object, text } from '../personal-data/personal-data-validation.cjs'
import { WorkspaceError } from '../workspace/workspace-format.cjs'

const MAX_BODY = 8 * 1024 * 1024
const MAX_RESPONSE = HTTP_RESPONSE_LIMIT_MIB * 1024 * 1024
const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']
const contentTypes = { json: 'application/json', text: 'text/plain; charset=utf-8', urlencoded: 'application/x-www-form-urlencoded' }
// Node가 메시지 프레이밍과 목적 호스트를 계산합니다.
const managedHeaders = new Set(['host', 'content-length', 'transfer-encoding', 'connection', 'upgrade', 'te', 'trailer', 'expect', 'proxy-authorization', 'proxy-connection', 'keep-alive'])

async function serializeMultipart(raw: unknown) {
  if (!Array.isArray(raw) || raw.length > 256) { throw new WorkspaceError('INVALID_REQUEST') }
  const form = new FormData()
  let size = 0
  for (const item of raw) {
    const part = object(item, ['kind', 'name', 'value', 'filename', 'contentType', 'bytes'], ['kind', 'name'])
    text(part.name)
    if (!part.name.trim() || part.name.length > 1024 || /[\r\n]/.test(part.name)) { throw new WorkspaceError('INVALID_REQUEST') }
    if (part.kind === 'text') {
      object(part, ['kind', 'name', 'value'])
      text(part.value)
      size += Buffer.byteLength(part.value)
      if (size > MAX_BODY) { throw new WorkspaceError('PAYLOAD_TOO_LARGE') }
      form.append(part.name, part.value)
    } else if (part.kind === 'file') {
      object(part, ['kind', 'name', 'filename', 'contentType', 'bytes'])
      text(part.filename); text(part.contentType)
      if (!(part.bytes instanceof Uint8Array) || !part.filename || part.filename.length > 1024
        || /[\\/\r\n]/.test(part.filename) || part.contentType.length > 256
        || !/^[\x20-\x7e]*$/.test(part.contentType)) { throw new WorkspaceError('INVALID_REQUEST') }
      size += part.bytes.byteLength
      if (size > MAX_BODY) { throw new WorkspaceError('PAYLOAD_TOO_LARGE') }
      form.append(part.name, new Blob([Uint8Array.from(part.bytes)], { type: part.contentType }), part.filename)
    } else { throw new WorkspaceError('INVALID_REQUEST') }
  }
  const encoded = new Response(form)
  const bytes = Buffer.from(await encoded.arrayBuffer())
  if (bytes.length > MAX_BODY) { throw new WorkspaceError('PAYLOAD_TOO_LARGE') }
  return { bytes, contentType: encoded.headers.get('content-type')! }
}

/** 전달된 편집 복사본으로 HTTP(S) 요청 한 건을 보냅니다. 원문 오류·주소·인증값을 기록하지 않습니다. */
export async function executeHttp(input: unknown, receiveBinary?: (bytes: Buffer, disposition: string | undefined) => void, signal?: AbortSignal): Promise<HttpResponse> {
  if (signal?.aborted) { throw new WorkspaceError('HTTP_CANCELLED') }
  const data = object(input, ['method', 'url', 'headers', 'body'])
  text(data.method); text(data.url)
  if (!METHODS.includes(data.method) || data.url.length > 32768 || !Array.isArray(data.headers) || data.headers.length > 100) {
    throw new WorkspaceError('INVALID_REQUEST')
  }
  const method = data.method
  let url: URL
  try {
    url = new URL(data.url)
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) { throw new Error() }
  } catch { throw new WorkspaceError('INVALID_REQUEST', '인증 정보가 포함되지 않은 HTTP 또는 HTTPS 주소를 입력하세요.') }
  const body = object(data.body, ['format', 'text', 'parts'], ['format'])
  if (body.format === 'multipart') { object(body, ['format', 'parts']) }
  else {
    object(body, ['format', 'text']); text(body.text)
    if (body.format !== 'none' && body.format !== 'json' && body.format !== 'text' && body.format !== 'urlencoded') { throw new WorkspaceError('INVALID_REQUEST') }
    if (Buffer.byteLength(body.text) > MAX_BODY) { throw new WorkspaceError('PAYLOAD_TOO_LARGE') }
  }
  const format = method === 'GET' || method === 'HEAD' ? 'none' : body.format
  const multipart = format === 'multipart' ? await serializeMultipart(body.parts) : null
  const bytes = format === 'none' ? null : multipart ? multipart.bytes : Buffer.from(body.text as string, 'utf8')
  const headers = ['Host', url.host, 'Connection', 'close']
  let hasContentType = false
  let headerBytes = 0
  for (const raw of data.headers) {
    const entry = object(raw, ['name', 'value'])
    text(entry.name); text(entry.value)
    const key = entry.name.toLowerCase()
    if (managedHeaders.has(key)) { throw new WorkspaceError('INVALID_REQUEST', 'Host·전송 프레이밍 헤더는 앱이 설정합니다.') }
    if (multipart && key === 'content-type') { continue }
    try { validateHeaderName(entry.name); validateHeaderValue(entry.name, entry.value) }
    catch { throw new WorkspaceError('INVALID_REQUEST', '요청 헤더의 이름과 값 형식을 확인하세요.') }
    headerBytes += Buffer.byteLength(entry.name) + Buffer.byteLength(entry.value) + 4
    if (headerBytes > 16 * 1024) { throw new WorkspaceError('PAYLOAD_TOO_LARGE') }
    hasContentType ||= key === 'content-type'
    headers.push(entry.name, entry.value)
  }
  let generatedContentType: string | null = null
  if (bytes) {
    headers.push('Content-Length', String(bytes.length))
    if (multipart) { generatedContentType = multipart.contentType }
    else if (!hasContentType && (format === 'json' || format === 'text' || format === 'urlencoded')) { generatedContentType = contentTypes[format] }
    if (generatedContentType) { headers.push('Content-Type', generatedContentType) }
  }
  const started = performance.now()
  return new Promise<HttpResponse>((resolve, reject) => {
    let outbound: ClientRequest
    const timeout = setTimeout(() => {
      reject(new WorkspaceError('HTTP_TIMEOUT', 'HTTP 요청 시간이 초과됐습니다.'))
      outbound?.destroy()
    }, 30_000)
    const fail = () => {
      clearTimeout(timeout)
      reject(signal?.aborted
        ? new WorkspaceError('HTTP_CANCELLED')
        : new WorkspaceError('HTTP_NETWORK_FAILED', '서버에 연결하거나 응답을 읽을 수 없습니다. 주소, 네트워크, 인증서를 확인해 주세요.'))
    }
    try {
      const send = url.protocol === 'https:' ? httpsRequest : httpRequest
      outbound = send(url, { method, headers, signal, agent: false, maxHeaderSize: 16 * 1024,
        ...(url.protocol === 'https:' ? { rejectUnauthorized: true } : {}) }, response => {
        const chunks: Buffer[] = []
        let sizeBytes = 0
        response.on('error', fail)
        response.on('data', (chunk: Buffer) => {
          sizeBytes += chunk.length
          if (sizeBytes > MAX_RESPONSE) {
            clearTimeout(timeout)
            reject(new WorkspaceError('HTTP_RESPONSE_TOO_LARGE', `응답 본문이 ${HTTP_RESPONSE_LIMIT_MIB} MiB를 초과했습니다.`))
            outbound.destroy()
          } else { chunks.push(chunk) }
        })
        response.on('end', () => {
          const durationMs = Math.round(performance.now() - started)
          clearTimeout(timeout)
          const rawHeaders = response.rawHeaders
          const lines = Array.from({ length: rawHeaders.length / 2 }, (_, i) => `${rawHeaders[i * 2]}: ${rawHeaders[i * 2 + 1]}`)
          const status = response.statusCode
          if (!status) { fail(); return }
          const encoding = response.headers['content-encoding']?.trim().toLowerCase()
          const contentType = response.headers['content-type'] ?? null
          const mediaType = contentType?.split(';', 1)[0].trim().toLowerCase() ?? ''
          let bodyKind: HttpResponse['bodyKind'] = 'text'
          let body = ''
          if (sizeBytes > 0) {
            if ((encoding && encoding !== 'identity')
              || /^(?:audio|video|font)\//.test(mediaType)
              || (mediaType.startsWith('image/') && mediaType !== 'image/svg+xml')
              || /^application\/(?:octet-stream|pdf|zip|gzip|wasm)$/.test(mediaType)) {
              bodyKind = 'binary'
            } else {
              try {
                body = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(Buffer.concat(chunks))
                if (body.includes('\0')) { throw new Error() }
              } catch {
                bodyKind = 'binary'
                body = ''
              }
              if (bodyKind === 'text' && (mediaType === 'application/json' || mediaType.endsWith('+json'))) {
                try {
                  JSON.parse(body.replace(/^\uFEFF/, ''))
                  bodyKind = 'json'
                } catch { /* 잘못된 JSON은 원문 텍스트로 표시합니다. */ }
              }
            }
          }
          if (bodyKind === 'binary' && receiveBinary) {
            receiveBinary(Buffer.concat(chunks), response.headers['content-disposition'])
          }
          resolve({ status, statusText: response.statusMessage ?? '', headers: lines.join('\n'), body, bodyKind, contentType,
            sizeBytes, durationMs, sent: { bodyBytes: bytes?.length ?? 0, generatedContentType } })
        })
      })
      outbound.on('error', fail)
      outbound.on('upgrade', (_response, socket) => { socket.destroy(); fail() })
      outbound.end(bytes ?? undefined)
    } catch { fail() }
  })
}
