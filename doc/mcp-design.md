# Apidoc MCP 연결·도구 계약

관련 기능 [12. MCP 기반 API 등록·테스트](plan.md#12-mcp-기반-api-등록테스트) · [개발 진행 현황](progress.md)

## 연결과 승인

- Electron Main이 PC 앱 시작 시 `127.0.0.1`에만 Streamable HTTP `/mcp`를 연다. 클라이언트는 MCP 초기화 후 `tools/list`로 도구를 발견한다. 첫 연결 구현은 [MCP TypeScript SDK](https://ts.sdk.modelcontextprotocol.io/) 채택 방향으로 설계한다. 사용 버전과 Electron 호환성을 확인하고 의존성 추가 승인을 받은 후 설치한다.
- 연결 토큰은 HTTP `Authorization: Bearer …`로 전달한다. Main에서 Host, 요청에 Origin이 있으면 Origin, 토큰, 연결된 작업 공간을 검증한다. 연결 끄기와 앱 종료는 서버를 중지한다. 작업 공간 전환 시 이전 공간의 미리보기와 테스트 권한을 해제하고 서버 주소와 토큰은 유지한다. 공유 파일과 로그에서 토큰을 제외한다.
- PC 앱 헤더의 **MCP**에서 작업 공간을 열기 전에도 서버 상태를 확인하고 Codex·Antigravity 탭에서 현재 주소와 토큰이 포함된 설정을 복사할 수 있다. 작업 공간 생성 요청을 받으면 사용자가 APIDoc에서 저장할 폴더를 선택하고, 생성 후 같은 연결에 해당 작업 공간을 연결한다. 처음 선택된 포트와 토큰을 앱 사용자 데이터에 OS 보안 저장소로 암호화해 저장하고 재실행 시 재사용한다. 기존 포트를 열 수 없으면 설정 창에 충돌을 표시한다. 연결을 수동으로 끈 경우 해당 앱 실행 중에는 자동 실행하지 않는다. 등록 미리보기와 실행 승인은 현재 작업 공간 창에서 표시하는 방향으로 구현 전에 화면 구성을 확인한다.
- 소스는 에이전트가 자신의 프로젝트에서 읽는다. APIDoc에는 구조화된 명세와 프로젝트 상대 경로·줄 번호를 전달한다. 명세가 있으면 OpenAPI 3.1을 사용하고 소스와 비교한다.

## 공통 계약

- 도구 입력은 JSON Schema로 선언하고 Main에서 검증한다. 도구 결과는 `structuredContent`에 담고, 같은 JSON을 텍스트 콘텐츠로도 제공한다.
- 성공은 `{ "ok": true, "data": {} }`, 도구 오류는 `{ "ok": false, "error": { "code": "...", "message": "..." } }`를 반환한다. 도구 오류에는 `isError: true`를 설정한다. 연결 인증 실패는 HTTP 계층에서 처리한다.
- `collectionId`, `apiId`, `environmentId`, `presetId`는 APIDoc에 저장된 ID다. `previewId`, `candidateId`, `approvalId`는 연결된 작업 공간과 호출 목적에 묶인다. 에이전트는 연결된 작업 공간의 데이터만 조회·선택할 수 있다.

## 도구별 입력·출력

| 도구 | 입력 | 성공 결과 | 대표 실패 |
| --- | --- | --- | --- |
| `create_workspace` | `name` | 작업 공간 생성 및 기존 연결에 연결. 폴더 선택 취소 시 `cancelled` | `WORKSPACE_ALREADY_EXISTS`, `BUSY` |
| `create_collection` | `name` | 연결된 작업 공간의 새 컬렉션 또는 같은 이름의 기존 컬렉션 ID·이름 | `WORKSPACE_NOT_OPEN`, `FILE_CONFLICT` |
| `list_apis` | 선택 `collectionId` | 컬렉션 ID·이름, API ID·이름·메서드·경로, 선택 가능한 환경·payload 세트의 ID·이름 | `NOT_FOUND` |
| `preview_import` | `collectionId`, `candidates` | `previewId`, 후보별 상태 `new/changed/unchanged/conflict`, 기존 API ID와 변경 필드·확인 필요 항목 | `INVALID_INPUT`, `NOT_FOUND` |
| `apply_import` | `previewId`, 최초 호출은 `selections`에 `candidateId`와 `action: add/update` 지정. 업데이트는 기존 `apiId`도 지정 | `pending_approval`, `applying`, `applied`, `rejected`, `failed`와 선택 대상·차단 사유. 저장 완료 시 API ID 반환 | `PREVIEW_EXPIRED`, `CONFLICT`, `SELECTION_CHANGED` |
| `run_api_test` | 최초 호출은 UUID `requestId`, `apiId`, `environmentId`, 선택 `presetId`, 선택 `expect`. 상태 조회는 `approvalId`만 전달 | 준비·승인 대기·실행 중·완료·실패 상태. 완료 시 HTTP 상태·소요 밀리초·검증 결과 반환 | `DESTINATION_DENIED`, `MISSING_VALUE`, `HTTP_TIMEOUT`, `APPROVAL_DENIED` |

- 후보는 `method`, `path`, `name`, `parameters`, `responses`, `source`를 포함한다. 선택 필드는 `requestBody`와 `reviewNotes`다. 파라미터는 `in`(`path/query/header`), `name`, `required`, `type`을 사용한다. 본문과 응답은 미디어 타입과 근거가 있는 스키마를 담는다. 불확실한 항목은 `reviewNotes`에 적는다.
- 에이전트는 먼저 `list_apis`로 컬렉션 ID를 확인하고, OpenAPI 3.1 또는 소스에서 확인한 후보를 `preview_import`로 보낸다. 예를 들어 “이 프로젝트의 주문 API를 분석해서 APIDoc의 주문 컬렉션에 등록 미리보기로 보내 줘”라고 요청한다. 경로 파라미터는 `{name}`, 소스 근거는 프로젝트 상대 경로와 1부터 시작하는 줄 번호로 전달한다. `$ref`는 프로젝트 안에서 해석해 전달한다.
- 작업 공간 헤더의 **MCP → 미리보기 열기**에서 최신 결과 한 건의 상태·변경 항목·기존 API 후보·소스 근거를 확인한다. 메서드와 경로 구조가 같은 API를 비교하며, 경로가 다르지만 이름이 같은 API는 연결 대상 확인이 필요한 충돌로 표시한다. 헤더의 필수 여부·타입과 해석되지 않은 스키마 구성은 확인 필요 항목에 표시한다. 연결을 해제하면 해당 미리보기도 해제된다.
- 미리보기의 리비전을 기준으로 에이전트가 대화에서 정한 API 추가·업데이트 요청을 받는다. **MCP → 미리보기 열기 → 선택 항목 등록**에서 앱 사용자가 기존 대상과 실제 반영할 변경을 확인·승인한다. 저장은 선택 묶음으로 진행한다. 기존 API ID·이름·설명·입력 세트는 유지하며 확인된 필드를 병합한다. 새 API의 필수 Path·Query·JSON 본문 입력은 타입별 샘플값으로 채운다. JSON 본문 스키마의 날짜·시간 형식과 열거값을 샘플에 반영한다. JSON 객체의 요청·성공 응답 명세를 반영하고, 오류 응답은 상태 코드만 등록한다.
- 같은 `previewId`를 선택 목록 없이 다시 호출해 상태를 조회할 수 있다. 같은 목록을 재전송해도 동일한 승인 요청이나 저장 결과를 반환한다. 선택을 변경하려면 미리보기를 다시 생성한다. 승인 시 대상 탭의 미저장 편집과 디스크 리비전을 확인한다. 기존 입력 세트와 호환되지 않는 요청은 승인 화면에 사유를 표시한다.
- **MCP → 테스트 요청**에서 저장된 개발 환경 하나와 허용 주소의 HTTP(S) 출처를 지정한다. 최종 URL의 출처를 검사하고, GET·HEAD·OPTIONS는 허용 범위에서 바로 실행한다. POST·PUT·PATCH·DELETE는 같은 화면에서 **한 번 실행**을 선택해야 전송한다. 연결 해제 시 허용 범위와 대기 요청이 초기화되며 실행 중인 요청은 취소를 시도한다.
- 반복 호출은 최초 `requestId` 또는 반환된 `approvalId`로 기존 상태를 조회한다. 실행 전 저장 리비전이 변경되면 에이전트에서 새 테스트를 요청해야 한다. 비밀값은 선택한 환경의 앱 세션에서 읽고, 인증값·응답 본문·헤더는 도구 결과에 포함하지 않는다.
- 첫 검증 조건은 기대 HTTP 상태와 JSON Pointer 필드 존재·타입이다. 각 조건의 기대값, 실제 상태나 타입, 통과 여부를 반환하며 필드 누락과 JSON 응답 부재를 구분한다. `passed`는 검증 조건이 없을 때 `null`이다. 전송 실패는 HTTP 오류 응답과 별도 상태로 반환한다.

### 요청·결과 예시

```json
{
  "collectionId": "11111111-1111-4111-8111-111111111111",
  "candidates": [{
    "method": "GET",
    "path": "/orders/{orderId}",
    "name": "주문 조회",
    "parameters": [
      {"in":"path","name":"orderId","required":true,"type":"string"},
      {"in":"query","name":"includeItems","required":false,"type":"boolean"}
    ],
    "responses": [
      {"status":200,"mediaType":"application/json","schema":{"type":"object","properties":{"id":{"type":"string"},"items":{"type":"array"}}}},
      {"status":404,"mediaType":"application/json","schema":{"type":"object","properties":{"error":{"type":"string"}}}}
    ],
    "source": {"file":"orders-server.mjs","line":8}
  }]
}
```

| 호출 | 요청 예시 | 결과 예시 |
| --- | --- | --- |
| `create_workspace` | `name` | 작업 공간 생성 및 기존 연결에 연결. 폴더 선택 취소 시 `cancelled` | `WORKSPACE_ALREADY_EXISTS`, `BUSY` |
| `create_collection` | `name` | 연결된 작업 공간의 새 컬렉션 또는 같은 이름의 기존 컬렉션 ID·이름 | `WORKSPACE_NOT_OPEN`, `FILE_CONFLICT` |
| `list_apis` | `{}` | 선택 가능한 컬렉션과 개발 환경 목록. 빈 컬렉션의 API 목록은 `[]` |
| `preview_import` | 위 JSON | `{previewId: "p1", items: [{candidateId: "c1", status: "new"}]}` |
| `apply_import` | `{previewId: "p1", selections: [{candidateId: "c1", action: "add"}, {candidateId: "c2", action: "update", apiId: "기존 API ID"}]}` | 승인 전 `{status: "pending_approval"}`, 승인 후 `{status: "applied", apiIds: […]}` |
| `run_api_test` | 요청 UUID와 등록된 API ID·개발 환경 ID, `expect: {status: 200, fields: [{pointer: "/items", type: "array"}]}`. 반환된 `approvalId`로 상태 재조회 | `{status: "completed", statusCode: 200, durationMs: 12, passed: true, checks: […]}` |

미리보기 이후 파일이 변경된 예시 `{"ok":false,"error":{"code":"CONFLICT","message":"작업 공간이 변경되었습니다. 미리보기를 다시 생성하세요."}}`.

## 최초 검증 샘플

프레임워크 없이 Node.js 내장 HTTP 서버를 사용한다. Codex와 Antigravity의 소스 분석과 MCP 연결을 외부 패키지 설치 없이 검증할 수 있다. OpenAPI 경로는 동일한 API 계약을 OpenAPI 3.1.0으로 준비해 소스 기반 결과와 비교한다.

### Windows 통합 검증 절차

1. Windows에서 APIDoc을 실행하고 검증용 작업 공간을 연다. 아래 샘플 서버를 별도 프로젝트에 두고 실행한다. APIDoc에 개발 환경을 추가해 `baseUrl`을 `http://127.0.0.1:4319`로 설정한다. **MCP → 테스트 요청**에서 같은 환경과 주소를 허용한다.
2. Codex와 Antigravity에서 각각 별도의 검증용 컬렉션을 사용한다. [클라이언트 연결 안내](../frontend-react/README.md#mcp로-codexantigravity-연결)에 따라 설정을 복사한 뒤 저장된 API 목록을 조회한다. 대상 프로젝트를 열고 샘플 API의 소스 근거가 포함된 미리보기를 요청한다.
3. 대화에서 신규 추가와 업데이트 대상을 지정하고, APIDoc의 **미리보기 열기 → 선택 항목 등록**으로 승인한다. 같은 요청을 다시 조회해 기존 결과가 반환되는지 확인한다. 앱을 재실행해 등록한 API와 기존 입력 세트를 다시 조회한다.
4. `GET`은 기본 입력 세트의 `orderId`에 `demo-1`을 넣거나 환경 변수로 제공하고, `200`과 `/items` 배열을 확인한다. `POST`는 `item` 값이 있는 입력 세트를 선택한다. **한 번 실행** 승인 전에는 API 서버로 요청이 전송되지 않고 승인 후 `201`을 받는지 확인한다.
5. 미저장 편집과 외부 파일 변경이 있는 API의 등록을 각각 요청해 파일이 보호되는지 확인한다. 허용 주소를 다른 포트로 바꿔 실제 요청이 거부되는지 확인한다. 검증용 서버를 지연시켜 `HTTP_TIMEOUT`을 확인하고, 에이전트 결과와 공유 파일에 인증값이 포함되지 않는지 확인한다.
6. APIDoc에서 **연결 끄기**를 누르고 기존 클라이언트 설정으로 조회가 실패하는지 확인한다. 연결을 다시 켜면 주소와 토큰을 갱신한다. 작업 공간을 전환하거나 앱을 종료할 때도 기존 연결이 해제되는지 확인한다.

Forge의 Windows x64 포터블 패키지는 Windows 런타임 사전 검증에 사용할 수 있다. NSIS 설치 프로그램을 통한 검증은 [설치 및 배포](progress/10-release.md#1003-windows-pc-앱-설치업데이트제거)의 설치본을 사용한다.

아래 내용을 별도 테스트 프로젝트의 `orders-server.mjs`로 저장하고 `node orders-server.mjs`로 실행한다. Apidoc 개발 환경의 `baseUrl`은 `http://127.0.0.1:4319`로 설정한다.

```js
import { createServer } from 'node:http'

const orders = new Map([['demo-1', { id: 'demo-1', items: ['book'] }]])

createServer(async (request, response) => {
  const url = new URL(request.url, 'http://127.0.0.1:4319')
  const match = /^\/orders\/([a-z0-9-]+)$/.exec(url.pathname)
  if (request.method === 'GET' && match) {
    const order = orders.get(match[1])
    const includeItems = url.searchParams.get('includeItems') === 'true'
    const result = order ? { id: order.id, items: includeItems ? order.items : [] } : { error: 'Order not found' }
    response.writeHead(order ? 200 : 404, { 'Content-Type': 'application/json' }).end(JSON.stringify(result))
    return
  }

  if (request.method === 'POST' && url.pathname === '/orders') {
    try {
      let body = ''
      for await (const chunk of request) {
        body += chunk
        if (body.length > 4096) {
          response.writeHead(413).end()
          return
        }
      }
      const { item } = JSON.parse(body)
      if (typeof item !== 'string' || !item.trim()) {
        response.writeHead(400).end()
        return
      }
      const order = { id: `demo-${orders.size + 1}`, items: [item] }
      orders.set(order.id, order)
      response.writeHead(201, { 'Content-Type': 'application/json' }).end(JSON.stringify(order))
    } catch {
      response.writeHead(400).end()
    }
    return
  }

  response.writeHead(404).end()
}).listen(4319, '127.0.0.1')
```

| 시나리오 | 기대 결과 |
| --- | --- |
| `GET /orders/demo-1?includeItems=true` | 200, `/items`는 배열 |
| `GET /orders/unknown` | 404, `/error`는 문자열 |
| `POST /orders`에 `{"item":"pen"}` 전송 | 앱 승인 전에는 전송 대기. 승인 후 201, `/id`는 문자열 |
| 같은 명세로 재등록 | 동일 항목으로 표시하고 기존 API ID 유지 |
| 미리보기 이후 API 파일 수정 | 최신 명세로 미리보기 재생성 필요 |

### OpenAPI 비교 입력

다음 내용을 샘플 프로젝트의 `openapi.yaml`로 저장해 사용한다. 소스 기반 후보와 메서드·경로·파라미터·응답 코드가 일치하는지 비교한다.

```yaml
openapi: 3.1.0
info: {title: Orders fixture, version: 1.0.0}
paths:
  /orders/{orderId}:
    get:
      parameters:
        - {name: orderId, in: path, required: true, schema: {type: string}}
        - {name: includeItems, in: query, schema: {type: boolean}}
      responses:
        '200':
          description: 주문 조회 성공
          content:
            application/json:
              schema: {$ref: '#/components/schemas/Order'}
        '404':
          description: 주문 없음
          content:
            application/json:
              schema: {type: object, properties: {error: {type: string}}}
  /orders:
    post:
      requestBody:
        required: true
        content:
          application/json:
            schema: {type: object, required: [item], properties: {item: {type: string}}}
      responses:
        '201':
          description: 주문 생성 성공
          content:
            application/json:
              schema: {$ref: '#/components/schemas/Order'}
        '400': {description: 잘못된 주문 입력}
        '413': {description: 입력 크기 초과}
components:
  schemas:
    Order:
      type: object
      required: [id, items]
      properties:
        id: {type: string}
        items: {type: array, items: {type: string}}
```
