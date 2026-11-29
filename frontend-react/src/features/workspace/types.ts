export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'HEAD' | 'OPTIONS'

export type Workspace = { id: string; name: string }
export type WorkspaceCollection = { id: string; name: string }
export type WorkspaceFolder = { id: string; collectionId: string; name: string }

export type RequestField = {
  id: string
  enabled: boolean
  name: string
  value: string
}

export type FieldType = 'string' | 'number' | 'boolean' | 'object' | 'array' | 'string array' | 'number array' | 'boolean array' | 'object array' | 'null' | 'file'
export type FieldSpec = { required: boolean; type: FieldType; description: string; queryArrayFormat?: 'repeat' | 'comma' }
export type BodyField = FieldSpec & { id: string; parentId: string | null; name: string }
export type RequestSchema = {
  fields: Record<string, FieldSpec>
  body: BodyField[]
}

export type ErrorResponseExample = {
  id: string
  name: string
  status: string
  description: string
  fields: RequestField[]
}

export type RequestBodyFormat = 'none' | 'json' | 'text' | 'urlencoded' | 'multipart'
export type RequestAuth =
  | { kind: 'none' }
  | { kind: 'bearer'; token: string }
  | { kind: 'basic'; username: string; password: string }
  | { kind: 'apiKey'; name: string; value: string; location: 'header' | 'query' }

export type SampleRequest = {
  id: string
  name: string
  collectionId: string
  folderId: string | null
  method: HttpMethod
  url: string
  documentation?: { description: string; requestExample: string; responseExample: string }
  pathParams: RequestField[]
  queryParams: RequestField[]
  headers: RequestField[]
  apiVariables?: RequestField[]
  auth?: RequestAuth
  presetVariables?: RequestField[]
  body: string
  bodyFormat?: RequestBodyFormat
  textBody?: string
  urlencodedFields?: RequestField[]
  multipartFields?: RequestField[]
  // 브라우저에서 선택한 파일은 세트별 메모리 상태이며 공유 파일에 직렬화하지 않습니다.
  multipartFiles?: Record<string, { selectionId: string; file: File }>
  responseFields?: BodyField[]
  schema?: RequestSchema
  bodyView?: 'json' | 'fields'
  bodyValues?: Record<string, string>
  bodyEnabled?: Record<string, boolean>
  errorResponses: ErrorResponseExample[]
}

export type SampleResponse = {
  status: number
  statusText: string
  body: string
  headers: string
  durationMs: number
  sizeBytes: number
}

export type ExecutionState =
  | { status: 'idle' | 'running' | 'cancelled' }
  | { status: 'error'; message: string }
  | { status: 'complete'; response: SampleResponse }

export type RequestSnapshot = {
  requestUrl: string
  queryString?: string
  bodyFormat?: RequestBodyFormat
  body: string
  sentBodyBytes?: number
  pathParams: Array<Pick<RequestField, 'name' | 'value'>>
  queryParams: Array<Pick<RequestField, 'name' | 'value'>>
  headers: Array<Pick<RequestField, 'name' | 'value'>>
}

export type WorkspaceTab = {
  request: SampleRequest
  selectedPresetId: string | null
  saved: SampleRequest
  execution: ExecutionState
  requestSnapshot: RequestSnapshot | null
}

export type CreateWorkspaceResult = { status: 'created' } | { status: 'cancelled' } | { status: 'failed'; message: string }
