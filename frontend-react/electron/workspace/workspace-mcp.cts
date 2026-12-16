import { randomBytes, timingSafeEqual } from 'node:crypto'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import type { McpConnection, McpPreview, WorkspaceSnapshot } from '../../src/types/desktopData.js'
import { WorkspaceError } from './workspace-format.cjs'

import { collectionIdPattern, createPreview, parsePreviewInput, previewInputSchema } from './workspace-mcp-preview.cjs'

function result(value: Record<string, unknown>, isError = false) {
  return { structuredContent: value, content: [{ type: 'text' as const, text: JSON.stringify(value) }], isError }
}

function failure(code: string, message: string) {
  return result({ ok: false, error: { code, message } }, true)
}

/** 저장된 URL에서 연결 정보와 쿼리를 제거하고 경로 템플릿만 노출합니다. */
function requestPath(url: string): string | null {
  const path = url.replace(/^(?:https?:)?\/\/[^/?#]+/i, '').replace(/^\{\{[^{}]+\}\}(?=\/|$)/, '').split(/[?#]/, 1)[0]
  return path.startsWith('/') && !path.startsWith('//') ? path : path === '' ? '/' : null
}

function listApis(snapshot: WorkspaceSnapshot, collectionId?: string) {
  const manifest = JSON.parse(snapshot.workspace.json) as {
    collections: { id: string; name: string; apiIds: string[]; folders: { apiIds: string[] }[] }[]
  }
  const collections = manifest.collections.filter(collection => !collectionId || collection.id === collectionId)
  if (collectionId && collections.length === 0) {
    return failure('NOT_FOUND', 'Collection not found.')
  }

  const apis = new Map(snapshot.apis.map(document => {
    const api = JSON.parse(document.json) as {
      id: string; name: string; method: string; url: string; presets: { id: string; name: string }[]
    }
    return [api.id, {
      id: api.id, name: api.name, method: api.method, path: requestPath(api.url),
      presets: api.presets.map(({ id, name }) => ({ id, name })),
    }]
  }))
  return result({ ok: true, data: {
    collections: collections.map(({ id, name, apiIds, folders }) => ({
      id, name, apis: [...apiIds, ...folders.flatMap(folder => folder.apiIds)].map(apiId => apis.get(apiId)),
    })),
    environments: snapshot.environments.map(document => {
      const { id, name } = JSON.parse(document.json) as { id: string; name: string }
      return { id, name }
    }),
  } })
}

export class WorkspaceMcp {
  private active?: { handle: string; server: ReturnType<typeof createServer>; connection: McpConnection; preview?: McpPreview }

  status(handle: string): McpConnection | null {
    return this.active?.handle === handle && this.active.connection.url ? this.active.connection : null
  }

  preview(handle: string): McpPreview | null {
    return this.active?.handle === handle ? this.active.preview ?? null : null
  }

  stop(handle?: string): void {
    const active = this.active
    if (!active || (handle && active.handle !== handle)) { return }
    this.active = undefined
    const close = () => {
      active.server.close()
      active.server.closeAllConnections()
    }
    if (active.server.listening) { close() } else { active.server.once('listening', close) }
  }

  /** readSnapshot은 연결된 창과 핸들을 매 호출마다 검증하여 저장 파일을 다시 읽습니다. */
  async start(handle: string, readSnapshot: () => Promise<WorkspaceSnapshot>): Promise<McpConnection> {
    const existing = this.status(handle)
    if (existing) { return existing }
    if (this.active?.handle === handle) { throw new WorkspaceError('BUSY') }
    this.stop()
    const token = randomBytes(32).toString('hex')
    const connection = { url: '', token }
    const expected = Buffer.from(`Bearer ${token}`)
    let previewRequest = 0
    const server = createServer(async (request, response) => {
      const endpoint = connection.url ? new URL(connection.url) : null
      if (!endpoint || this.active?.connection !== connection || request.headers.host !== endpoint.host
        || (request.headers.origin !== undefined && request.headers.origin !== endpoint.origin)) {
        response.writeHead(403).end()
        return
      }
      const supplied = Buffer.from(request.headers.authorization ?? '')
      if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
        response.writeHead(401, { 'WWW-Authenticate': 'Bearer' }).end()
        return
      }
      if (request.url !== '/mcp') {
        response.writeHead(404).end()
        return
      }

      const mcp = new Server({ name: 'apidoc', version: '1.0.0' }, { capabilities: { tools: {} } })
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })
      mcp.setRequestHandler(ListToolsRequestSchema, () => ({
        tools: [{
          name: 'list_apis',
          description: 'List saved APIDoc APIs, payload presets and environments in the connected workspace.',
          inputSchema: { type: 'object', properties: { collectionId: { type: 'string', pattern: collectionIdPattern } }, additionalProperties: false },
          outputSchema: {
            type: 'object',
            oneOf: [
              {
                properties: {
                  ok: { const: true },
                  data: { type: 'object', required: ['collections', 'environments'], properties: {
                    collections: { type: 'array', items: { type: 'object', required: ['id', 'name', 'apis'] } },
                    environments: { type: 'array', items: { type: 'object', required: ['id', 'name'] } },
                  } },
                },
                required: ['ok', 'data'],
              },
              {
                properties: { ok: { const: false }, error: { type: 'object', required: ['code', 'message'] } },
                required: ['ok', 'error'],
              },
            ],
          },
          annotations: { readOnlyHint: true, openWorldHint: false },
        }, {
          name: 'preview_import',
          description: 'Compare API definitions with one APIDoc collection without saving. Use list_apis to find the collection. Prefer OpenAPI 3.1 from the target project, resolve local references, and check routes, controllers and DTOs. Send project-relative source file and line for each API. Include only confirmed parameters, body and responses. Put ambiguities in reviewNotes. Report the summary and direct the user to MCP connection > Import preview.',
          inputSchema: previewInputSchema,
          outputSchema: { type: 'object', required: ['ok'], properties: {
            ok: { type: 'boolean' },
            data: { type: 'object', required: ['previewId', 'items', 'counts'] },
            error: { type: 'object', required: ['code', 'message'] },
          } },
          annotations: { openWorldHint: false, destructiveHint: false },
        }],
      }))
      mcp.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
        if (params.name === 'preview_import') {
          const parsed = parsePreviewInput(params.arguments)
          if (!parsed.valid) { return failure('INVALID_INPUT', parsed.errorMessage) }
          const requestNumber = ++previewRequest
          try {
            const snapshot = await readSnapshot()
            const active = this.active
            if (active?.connection !== connection) { return failure('WORKSPACE_NOT_OPEN', 'Connection ended.') }
            const preview = createPreview(snapshot, parsed.data, requestPath)
            if (!preview) { return failure('NOT_FOUND', 'Collection not found.') }
            if (requestNumber !== previewRequest) { return failure('PREVIEW_SUPERSEDED', 'A newer preview was requested.') }
            active.preview = preview
            const counts = { new: 0, changed: 0, unchanged: 0, conflict: 0 }
            for (const item of preview.items) { counts[item.status]++ }
            return result({ ok: true, data: { ...preview, counts } })
          } catch (error) {
            return error instanceof WorkspaceError && error.code === 'WORKSPACE_NOT_OPEN'
              ? failure('WORKSPACE_NOT_OPEN', 'Connection ended.')
              : failure('WORKSPACE_UNAVAILABLE', 'Saved workspace could not be read.')
          }
        }
        if (params.name !== 'list_apis') { return failure('NOT_FOUND', 'Tool not found.') }
        const { collectionId, ...unknownFields } = params.arguments ?? {}
        if (Object.keys(unknownFields).length || (collectionId !== undefined && (typeof collectionId !== 'string' || !new RegExp(collectionIdPattern).test(collectionId)))) {
          return failure('INVALID_INPUT', 'Invalid collection ID or arguments.')
        }
        try {
          const snapshot = await readSnapshot()
          if (this.active?.connection !== connection) { return failure('WORKSPACE_NOT_OPEN', 'Connection ended.') }
          return listApis(snapshot, collectionId)
        } catch (error) {
          return error instanceof WorkspaceError && error.code === 'WORKSPACE_NOT_OPEN'
            ? failure('WORKSPACE_NOT_OPEN', 'Connection ended.')
            : failure('WORKSPACE_UNAVAILABLE', 'Saved workspace could not be read.')
        }
      })
      response.once('close', () => { void mcp.close().catch(() => {}) })
      try {
        let body: unknown
        if (request.method === 'POST') {
          const chunks: Buffer[] = []
          let size = 0
          for await (const chunk of request.iterator({ destroyOnReturn: false })) {
            size += chunk.length
            if (size > 64 * 1024) {
              response.writeHead(413, { Connection: 'close' }).end()
              return
            }
            chunks.push(chunk)
          }
          try {
            body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
          } catch {
            response.writeHead(400, { 'Content-Type': 'application/json' }).end(JSON.stringify({
              jsonrpc: '2.0', error: { code: -32700, message: 'Invalid JSON' }, id: null,
            }))
            return
          }
        }
        if (this.active?.connection !== connection) { response.writeHead(403).end(); return }
        await mcp.connect(transport)
        await transport.handleRequest(request, response, body)
      } catch {
        if (!response.headersSent) { response.writeHead(500) }
        if (!response.writableEnded) { response.end() }
      }
    })
    server.requestTimeout = 10_000
    this.active = { handle, server, connection }
    try {
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject)
        server.listen(0, '127.0.0.1', resolve)
      })
      if (this.active?.connection !== connection) { throw new WorkspaceError('WORKSPACE_NOT_OPEN') }
      connection.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`
      return connection
    } catch (error) {
      if (this.active?.connection === connection) { this.stop(handle) }
      throw error
    }
  }
}
