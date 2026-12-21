# API Doc — React

REST API를 등록·호출·문서화하고, API별 여러 payload 세트를 재사용하는 도구입니다. Electron Windows 앱과 브라우저 개발 화면에서 같은 React UI를 사용합니다. 현재 화면의 데이터와 요청 실행은 메모리·샘플 기반이며 실제 파일 저장·개인 DB의 화면 연동·API 실행은 후속 구현입니다.

개발 범위·순서·완료 기준은 [개발 기획](../doc/plan.md), 전체 상태는 [개발 진행 현황](../doc/progress.md), 기능별 현재·검증·남은 작업은 현황에서 연결한 `doc/progress/`의 단계별 문서에서 관리합니다. 작업 시 [프로젝트 규칙](../AGENTS.md)을 함께 확인합니다.

## 설치 및 실행

개발 기준은 Node.js `24.22.3`, npm `11.19.1`입니다. `.nvmrc`는 Node 버전을 고정하며 `engines.node`는 `>=24.22.3 <25`로 24 계열을 사용합니다. 저장된 패키지 버전은 `package.json`과 `package-lock.json`으로 관리합니다.

프로젝트 루트에서 실행합니다.

```powershell
cd frontend-react
npm ci
npm run dev
```

터미널에 표시된 로컬 주소로 접속합니다. 기본 주소는 `http://127.0.0.1:5173`이며 사용 중이면 다음 포트를 사용합니다.

Windows PowerShell에서 실행 정책 때문에 `npm`이 차단되면 `npm.cmd`를 사용합니다. 의존성을 재설치하기 전에는 해당 프로젝트의 개발 서버를 종료해 네이티브 모듈 파일 점유를 해제합니다.

| 명령어 | 동작 |
| --- | --- |
| `npm run dev` | 개발 서버 실행 |
| `npm run type-check` | React·Vite 설정·Electron의 TypeScript 검사 |
| `npm run lint` | ESLint 검사 |
| `npm run build` | 타입 검사 후 `dist/`에 배포 파일 생성 |
| `npm run preview` | 빌드 결과를 로컬에서 확인 |
| `npm run desktop:dev` | Electron 코드 컴파일 후 Vite와 PC 앱 함께 실행 |
| `npm run desktop:build` | Main·Preload를 `dist-electron/`에 컴파일 |
| `npm run desktop:test` | Electron 코드 컴파일 후 IPC 호출자·입력 보안 테스트 |
| `npm run desktop:sqlite-test` | 개발 Electron에서 임시 SQLite DB 저장·재실행 검증 |
| `npm run desktop:sqlite-test:packaged` | 패키징 앱의 ASAR 내부 SQLite Worker 검증 |
| `npm run desktop:compat-test` | 이전 버전 SQLite 데이터의 읽기·수정·재열기 호환성 검증 |
| `npm run desktop:package` | 전체 빌드와 저장소 호환성 검사 통과 후 Windows x64 실행 폴더 생성 |

린트는 타사 배포 파일 `src/lib/xlsx/XLSX.min.js` 한 파일을 제외하며, 직접 작성한 Excel 모듈과 나머지 프로젝트 코드는 검사합니다.

경로 별칭 `@/`는 `src/`를 가리킵니다. `components.json`에는 shadcn/ui 경로와 스타일 설정을 관리합니다.

## PC 앱 실행과 패키징

아래 명령은 의존성 설치(`npm ci`)를 마친 뒤 `frontend-react`에서 실행합니다.

### 개발 모드 실행

`npm run desktop:dev`를 실행합니다. Windows PowerShell에서 `npm` 실행이 차단되면 `npm.cmd run desktop:dev`를 사용합니다. 개발용 Vite는 `127.0.0.1:5176`부터 빈 포트를 사용하고, 앱 종료 시 함께 정리합니다. React 변경은 HMR로 반영하며 Main·Preload를 수정한 경우 개발 명령을 다시 실행합니다.

### Windows x64 패키징

```powershell
npm.cmd run desktop:package
```

빌드와 저장소 호환성 검사를 통과하면 `out/APIDOC-win32-x64/APIDOC.exe`가 생성됩니다. 이 명령의 대상은 Windows x64로 고정되어 있습니다. 다시 패키징하기 전에 실행 중인 앱을 종료하고, 다른 PC로 옮길 때는 `APIDOC-win32-x64` 폴더 전체를 복사합니다. Windows 설치 프로그램·서명·자동 업데이트는 후속 범위입니다.

### macOS Apple Silicon 로컬 설치

```bash
npm run build && npm run desktop:compat-test && \
  npx --no-install electron-forge package --platform=darwin --arch=arm64 && \
  open out/APIDOC-darwin-arm64
```

Finder에서 `APIDOC.app`을 **응용 프로그램** 폴더로 드래그한 뒤 실행합니다. 같은 Mac에서 직접 빌드해 사용할 때는 `.dmg`, Developer ID 인증서, Apple 공증이 필요하지 않습니다. macOS 설치 파일과 정식 배포 검증 범위는 [개발 기획 10.07](../doc/plan.md)을 참고하세요.

패키징한 앱은 내장 화면을 `apidoc://app/`에서 로드하며 실행할 때 Vite 서버나 별도의 Node.js 설치가 필요하지 않습니다.

개발용 개인 데이터 경로는 `%APPDATA%/APIDOC Development`, 패키징 앱은 Electron의 `userData` 경로를 사용합니다. 앱을 다시 실행해 같은 작업 폴더를 열면 SQLite에 기록된 탭 설정과 저장 이력을 사용할 수 있습니다. 미저장 편집은 현재 앱 세션에서 유지됩니다. 이전 버전 데이터의 검증 범위는 [개인 저장소 설계](../doc/personal-storage-design.md#이전-버전-호환성-검증)를 참고하세요.

같은 프로필의 앱을 중복 실행하면 기존 창을 활성화합니다. 종료 시 숨겨진 공간의 API 편집·열린 폼의 미저장 내용·실행 중인 요청을 확인합니다. 취소가 기본 선택이며 취소하면 편집을 유지합니다. 브라우저 개발 화면에서도 새로고침·창 닫기 전에 미저장 상태를 확인합니다.

### 작업 폴더 저장과 Git 공유

1. 앱의 작업 공간 메뉴에서 작업 폴더를 만들거나 기존 폴더를 엽니다. API·입력 세트·문서를 편집한 뒤 **저장**을 눌러 공유 JSON에 반영합니다.
2. 외부 Git 도구에서 `workspace.json`, `apis/`, `environments/`의 변경을 확인하고 커밋·push합니다. 개인 설정과 저장 이력은 앱 사용자 데이터 폴더의 SQLite에 저장됩니다. 환경 템플릿에는 비밀 참조를 저장하고 실제 비밀값은 각 앱 세션에서 입력합니다.
3. 팀원은 외부 Git 도구로 clone하거나 pull한 뒤 해당 폴더를 엽니다. 이미 열린 폴더에 변경이 감지되면 **파일 변경 반영**을 선택합니다. 현재 편집과 겹치면 편집을 먼저 확인하고, Git 병합 충돌은 외부 도구에서 해결한 뒤 폴더를 다시 엽니다.

#### 앱에서 HTTPS Git 인증 설정

1. HTTPS `origin`이 설정된 Git 작업 폴더를 열고 상단의 **Git 인증 설정**을 선택합니다.
2. 표시된 원격 저장소 URL을 확인합니다. Git 사용자 이름과 해당 저장소에 접근할 수 있는 액세스 토큰을 입력하고 **인증 정보 저장**을 누릅니다. 원격으로 올리려면 토큰에 쓰기 권한이 필요합니다.
3. **원격 변경 확인**과 **로컬 변경 검토 → 올릴 커밋 확인 → 원격에 올리기**에서 저장된 인증을 사용합니다. 인증은 이 기기의 앱 전용 데이터에 OS 암호화로 보관되며, 앱을 다시 열어도 같은 원격 URL에 자동으로 사용됩니다.

토큰이 만료되면 같은 화면에서 **인증 정보 교체**를 선택합니다. 사용을 중단하려면 **저장된 인증 정보 삭제**를 선택합니다. 현재 앱 내 Git 기능은 설치된 Git 실행 파일을 사용합니다. [Windows용 Git 번들 및 검증 현황](../doc/progress/08-git-sharing.md#0808-git-실행-환경인증-검증)

### MCP로 Codex·Antigravity 연결

PC 앱을 열면 작업 공간이 없어도 MCP 서버가 자동으로 시작됩니다. 상단 **MCP**를 열고 같은 PC에서 사용하는 클라이언트의 설정 탭을 선택합니다. 복사한 설정에는 주소와 연결 토큰이 모두 포함됩니다.

- **Codex**에서 **Codex 설정 복사**를 누르고 개인 `~/.codex/config.toml`에 붙여 넣습니다. 기존 `apidoc` 설정이 있으면 해당 블록을 교체합니다. VS Code에서는 macOS `⌘⇧P`, Windows `Ctrl+Shift+P`로 명령 팔레트를 열고 `Developer: Reload Window`를 실행합니다. [Codex MCP 설정](https://developers.openai.com/codex/mcp)
- **Antigravity IDE**에서 **Antigravity 설정 복사**를 누르고 **MCP Servers → Manage MCP Servers → View raw config**를 엽니다. 개인 `mcp_config.json`에 복사한 설정을 붙여 넣습니다. 이미 `mcpServers`가 있으면 그 안의 `apidoc` 항목만 추가하거나 교체합니다. [Antigravity MCP 설정](https://antigravity.google/docs/mcp/)

#### 첫 작업 공간과 컬렉션 만들기

1. 작업 공간이 없다면 에이전트에게 “APIDoc에 EMS 작업 공간을 만들어 줘”라고 요청합니다. APIDoc의 폴더 선택 창에서 저장할 폴더를 선택하면 새 작업 공간이 현재 MCP 연결에 연결됩니다. 기존 작업 공간은 앱에서 열어 사용할 수 있습니다.
2. 에이전트에게 “APIDoc에 주문 컬렉션을 만들어 줘”라고 요청합니다. 같은 이름의 컬렉션이 있으면 해당 컬렉션을 사용합니다.
3. “APIDoc에 저장된 API 목록을 조회해 줘”라고 요청해 연결을 확인합니다. 에이전트는 `list_apis`로 API와 환경·입력 세트의 이름을 조회할 수 있습니다.

#### API 명세 등록

1. 에이전트에서 대상 프로젝트를 열고 “이 프로젝트의 주문 API를 분석해서 APIDoc의 주문 컬렉션에 등록 미리보기로 보내 줘”라고 요청합니다. APIDoc의 **MCP → 미리보기 열기**에서 신규·변경·동일·충돌 상태와 소스 위치를 확인할 수 있습니다.
2. 에이전트 대화에서 “`POST /orders`는 추가하고, `GET /v2/orders/{id}`는 기존 `GET /orders/{id}`를 업데이트해 줘”처럼 각 API의 처리 방향을 지정합니다. 에이전트가 등록 요청을 APIDoc에 보냅니다.
3. APIDoc의 미리보기에서 등록 대기 목록과 업데이트 대상을 확인한 뒤 **선택 항목 등록**을 누릅니다. 요청 내용을 바꾸려면 **요청 거절**을 누르고 에이전트에 새 미리보기를 요청합니다.

새로 등록한 API의 필수 Path·Query·JSON 본문 필드는 타입에 맞는 샘플값으로 채워집니다. 실행할 때는 입력 세트에서 실제 요청에 사용할 값으로 바꿀 수 있습니다.

대상 API에 미저장 편집이 있으면 저장하거나 취소한 뒤 승인합니다. 미리보기 이후 파일이 바뀌면 최신 파일을 기준으로 미리보기를 다시 생성합니다. **MCP → 테스트 요청**에서 사용할 개발 환경과 허용 주소를 지정하면 에이전트가 저장된 API를 테스트할 수 있습니다.

MCP 주소와 토큰은 PC별로 보관되고 앱을 다시 열어도 재사용됩니다. 작업 공간을 전환하면 에이전트가 접근할 수 있는 범위가 새 작업 공간으로 바뀝니다. 다른 PC에서는 해당 PC의 APIDoc에서 설정을 복사해 사용합니다.

저장된 MCP 포트가 사용 중이면 설정 창에 충돌이 표시됩니다. 해당 포트를 비운 후 **연결 켜기**를 누르면 기존 주소와 토큰으로 다시 연결됩니다. 연결 상태와 검증 범위는 [MCP 진행 현황](../doc/progress/12-mcp.md)을 참고하세요.

### 저장 실패와 복구

- 저장 응답을 확인할 수 없으면 **저장** 버튼으로 기존 작업 상태를 확인합니다. 파일이 이미 저장됐을 수 있으므로 결과를 확인한 뒤 다음 편집을 저장합니다.
- 폴더를 열 때 미완료 저장 복구 창이 표시되면 **저장 완료**, **저장 전으로 되돌리기**, **취소** 중 하나를 선택합니다. 외부 변경 때문에 복구가 중단되면 파일과 복구 기록을 보존하고 상태를 확인합니다.
- 개인 DB의 미지원 버전 오류가 발생하면 기존 사용자 데이터 폴더를 보존하고 해당 DB 버전을 지원하는 앱으로 확인합니다. 개인 DB 복구 절차는 [개인 저장소 설계](../doc/personal-storage-design.md#복구-단계와-중단-처리)를 참고하세요.

### PC 앱 자동 검증

전용 테스트 앱을 아래처럼 실행한 뒤 다른 PowerShell에서 검증합니다. 검증은 샘플 값을 수정하고 마지막에 앱을 종료하므로 임시 테스트 프로필을 사용합니다. 두 PowerShell에서 같은 테스트 프로필 경로를 지정해야 중복 실행도 같은 프로필을 사용합니다.

```powershell
# frontend-react에서 패키징 후 실행
Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
$env:APIDOC_TEST_USER_DATA_DIR = Join-Path $env:TEMP 'apidoc-desktop-smoke-profile'
& .\out\APIDOC-win32-x64\APIDOC.exe --user-data-dir=$env:APIDOC_TEST_USER_DATA_DIR --remote-debugging-port=9333 --remote-debugging-address=127.0.0.1 --inspect=127.0.0.1:9334

# 다른 PowerShell의 frontend-react에서 실행
$env:APIDOC_TEST_USER_DATA_DIR = Join-Path $env:TEMP 'apidoc-desktop-smoke-profile'
node electron/scripts/smoke.mjs
```

앱 화면·내장 버전·Renderer 권한 격리·CSP·미저장 종료 취소/확인·숨겨진 작업 공간·편집 폼·중복 실행을 확인합니다. 네이티브 확인창의 선택 응답만 테스트에서 대체하며 실제 Windows 확인창의 표시·포커스·Escape 동작은 별도 화면 검증 대상입니다. 테스트용 디버거 옵션은 일상 실행 명령에는 사용하지 않습니다.

다른 경로에 패키징한 앱을 검증할 때는 `APIDOC_TEST_EXECUTABLE`에 해당 실행 파일의 절대 경로를 지정합니다. 포트를 바꿨다면 `APIDOC_RENDERER_PORT`·`APIDOC_MAIN_PORT`도 실제 디버거 포트에 맞춥니다. 중복 실행 검증은 최소화한 기존 창이 복원되는지까지 확인합니다.

IPC의 고정 메서드·공통 오류·작업 공간 핸들·파일/DB 접근 경계는 [IPC 계약](../doc/ipc-contract.md)을 따릅니다. Electron Preload는 `window.apidocDesktop`을 통해 작업 공간 파일·Git 작업, 개인 저장 이력·편집기 설정 조회, HTTP 실행·취소·응답 저장, API 문서 저장, 종료 확인과 버전 정보를 제공합니다. `src/types/desktop.ts`는 Renderer에 노출되는 `DesktopBridge`를 정의하고, `src/types/desktopData.ts`는 Electron과 Renderer가 공유하는 요청·응답 및 데이터 계약을 정의합니다. `npm.cmd run desktop:test`로 배포/개발 URL, 다른 창·iframe·분리된 프레임, 잘못된 종료 상태의 거부를 검사합니다.

### 내장 SQLite 호환성 검증

`frontend-react`에서 실행합니다. 패키징 검증은 먼저 최신 코드를 패키징해야 합니다.

```powershell
npm.cmd run desktop:sqlite-test
npm.cmd run desktop:package
npm.cmd run desktop:sqlite-test:packaged
```

다른 경로의 패키징 앱은 `APIDOC_TEST_EXECUTABLE`에 실행 파일의 절대 경로를 지정합니다. 검증마다 `%TEMP%/apidoc-sqlite-proof-*`에 별도 프로필과 DB를 만들고 두 앱 프로세스를 순서대로 실행합니다. DB 전용 Worker에서 Unicode·JSON 값, 바인딩, WAL, 커밋·제약 오류 후 롤백, 무결성, 재실행 후 데이터 보존과 읽기 전용 쓰기 거부를 확인합니다. 임시 경로는 결과와 함께 출력하며 파일은 확인용으로 남깁니다.

패키징 검증은 로컬 Main 디버거를 통해 ASAR 안의 검사 모듈을 실행합니다. 일반 앱의 Main·Preload는 검사 모듈을 불러오지 않으며 DB API를 화면에 노출하지 않습니다. 현재 검증 기준은 Electron `45.4.1`·내장 Node `24.22.3`·SQLite `3.54.1`입니다. 이 호환성 검사는 개인 데이터 테이블을 검사하지 않으며, 해당 구현은 아래 명령으로 별도 검증합니다.

### 개인 데이터 저장소 검증

`frontend-react`에서 프로젝트 기준 Node.js 24로 실행합니다.

```sh
npm run desktop:build
node --test electron/tests/personal-database-maintenance.test.mjs electron/tests/personal-data.test.mjs electron/tests/personal-database.test.mjs electron/tests/ipc-security.test.mjs
```

임시 SQLite DB와 실제 Worker를 사용해 스키마·기존 DB 보존·개인 DTO 검증·설정/초안의 revision 충돌·폴더/공간/세션 분리·이력 중복 방지/페이지 조회/보관·시계 역행·Worker 종료 오류를 확인합니다. 초안 합계 128 MiB 경계는 실제 DB에 적재해 검사하고, 이력 전역 512 MiB 정리는 메타데이터 계산으로 검사합니다. 테스트가 만든 임시 DB는 종료 시 정리합니다.

유지보수 테스트는 WAL 백업·해시/무결성 검증·변조/공간 부족 거부·자동 백업 보관·순차 migration 롤백을 확인합니다. 복구 네 단계와 migration COMMIT 전/후에 자식 프로세스를 강제 종료해 원본·후보 보존과 명시적 원본 복귀도 검사합니다. Windows 파일 점유는 모의 오류 검사이며 실제 Windows 검증을 대신하지 않습니다. 배포 DB는 v1이고 테스트의 v2·v3는 엔진 검증용 fixture입니다.

이 명령은 개발 Node.js에서 실행되며 Electron 패키징·설치본 검증을 대신하지 않습니다. macOS 개발 Electron Main·Worker에서 별도 저장·재열기·백업·원본 보존 복구·손상 DB 복구를 검증한 범위와 Windows 검증 상태는 [진행 현황](../doc/progress/02-desktop-workspace.md#0207-sqlite-개인-설정저장-이력)을 따릅니다.

개인 설정과 저장 이력은 앱에 연결되어 있습니다. 개인 DB 백업·복구 서비스는 Main 내부 전용입니다. 복구 표식이 남아 있으면 정상 열기를 차단하며 표식을 자동 삭제하거나 백업으로 자동 교체하지 않습니다. Windows 파일 점유·설치·업데이트 검증은 후속 작업입니다.

## PC 앱과 저장 방향

- 기존 React UI를 Electron 독립 창에 연결하고 파일·네트워크·DB 처리는 제한된 Preload/IPC를 통해 앱 내부에서 수행합니다.
- API 명세·문서·입력 세트·공유 환경은 작업 폴더의 JSON 파일에 저장하여 외부 Git 도구로 공유합니다.
- 개인 설정·최근 작업 공간·저장 이력은 앱 사용자 데이터 폴더의 SQLite에 내장 `node:sqlite`로 보관합니다. 미저장 편집과 API 요청용 인증 비밀값·선택한 업로드 파일은 현재 앱 세션에서 관리합니다.
- 개발 환경은 위 Node 24 버전을 사용합니다. Electron 내장 Node는 개발 PC의 Node와 별개이며, 앱에서 사용하는 Node API는 선택한 Electron 안정판에서 검증합니다.
- 상세 저장 기준은 [PC 앱 설계](../doc/desktop-design.md)와 [저장 설계](../doc/storage-design.md)를 따릅니다.

## Windows 릴리스 확인 기준

- 빌드와 이전 사용자 데이터 호환성 검사(`npm run desktop:compat-test`)를 통과한 뒤 Windows x64 패키지를 생성합니다.
- 실제 Windows에서 설치·실행·업데이트·제거를 검증합니다. 업데이트 후 공유 파일과 개인 설정·이력이 유지되는지 확인합니다.
- Windows 설치본에서 작업 폴더 열기·저장·재실행 복원, API 호출, 문서 출력, 외부 Git 공유 및 저장 실패·복구 흐름을 확인합니다. 현재 실행 폴더 패키징은 검증됐으며 설치본 검증은 남아 있습니다. [설치 및 배포 진행 현황](../doc/progress/10-release.md)

## 저장 포맷 검증

`frontend-react`에서 `npm ci`로 기존 개발 의존성을 설치한 뒤, **프로젝트 루트**에서 실행합니다.

```powershell
node doc/validate-storage.mjs
```

현재 위치가 `frontend-react`라면 `node ../doc/validate-storage.mjs`로 실행할 수 있습니다.

[v1 JSON 스키마](../doc/storage-v1.schema.json)와 [샘플](../doc/storage-v1.samples.json)을 사용해 필수 항목·타입, 파일명·ID·참조 관계, 중첩 필드 구조, 모든 입력 세트의 리터럴 값을 확인합니다. 정상 7건과 오류 검출 48건이 기대한 결과를 만족하면 `Storage v1: 55 samples passed (7 valid, 48 invalid)`를 출력하며, 검증 실패 시 종료 코드는 0이 아닙니다.

검증 도구는 입력 데이터를 수정하거나 실제 작업 폴더에 파일을 쓰지 않습니다. 실제 저장·복구·React 모델 변환·변수 주입·HTTP 실행 검증은 별도 단계입니다. 상세 규칙과 검증 범위는 [저장 설계](../doc/storage-design.md)를 확인합니다.

## shadcn 스타일 리셋

`frontend-react` 폴더에서 다음 명령을 실행합니다. 현재 프리셋은 `b1sAmVzcG`이며 Radix 기반의 `radix-nova` 스타일을 사용합니다.

```powershell
npx shadcn@latest init --preset b1sAmVzcG --base radix --template vite --pointer --force --reinstall
```

- `--preset`: 적용할 프리셋 ID. 다른 스타일로 바꾸려면 이 값을 변경합니다.
- `--base radix --template vite`: 현재 프로젝트의 UI 기반과 프레임워크를 지정합니다.
- `--pointer`: 버튼에 포인터 커서를 적용합니다.
- `--force`: 기존 shadcn 설정을 덮어씁니다.
- `--reinstall`: 이미 추가한 공통 UI 컴포넌트를 새 프리셋으로 재생성합니다.

테마와 폰트도 해당 프리셋으로 맞추려면 이어서 실행합니다.

```powershell
npx shadcn@latest apply b1sAmVzcG --only theme,font --yes
```

리셋 후 `npm run lint`와 `npm run build`로 확인합니다. 생성된 컴포넌트의 미사용 variant export가 `react-refresh/only-export-components` 규칙에 걸리면 해당 export만 정리합니다. 작업 화면의 구조 CSS와 기본 다크 모드 설정은 별도로 유지됩니다.

## 폴더 구조

페이지는 화면과 세션 상태를 조립하고, 기능별 UI와 동작은 `features/`에 둡니다. 아래 트리는 현재 구조의 주요 위치를 보여 줍니다.

```text
frontend-react/
├── README.md
├── electron/                       # 앱 수명 주기·제한된 연결·실행 검증
│   ├── main.cts                    # 창·종료·메뉴·내장 UI 프로토콜
│   ├── preload.cts                 # Renderer에 허용된 IPC 메서드를 노출하는 contextBridge
│   ├── dev.mjs                     # Vite와 개발 앱 실행·정리
│   ├── smoke.mjs                   # 데스크톱 앱 통합 검증
│   └── workspace-smoke.mjs         # CDP 기반 워크스페이스 화면 회귀 검증
├── forge.config.cjs                # Windows 실행 폴더 패키징
├── tsconfig.electron.json          # Main·Preload 타입 검사·컴파일
├── public/                         # 경로 그대로 제공할 정적 파일
└── src/
    ├── main.tsx                    # React 마운트와 전역 스타일 진입점
    ├── app/
    │   ├── App.tsx                 # 앱 전체 조합
    │   └── router.tsx              # 경로와 페이지 연결
    ├── pages/
    │   └── workspace/
    │       ├── WorkspacePage.tsx   # 작업 공간 생성·열기·전환
    │       ├── WorkspaceSession.tsx # 세션 상태와 트리·탭·편집 화면 조합
    │       ├── components/         # 세션 전용 헤더·토스트·확인창
    │       └── hooks/              # 세션 전용 관리·편집 동작
    ├── features/
    │   ├── workspace/              # 작업 폴더·열린 탭·저장 및 외부 변경
    │   │   ├── components/         # 작업 공간 선택·탭·파일 변경 UI
    │   │   ├── fixtures/           # 내장 샘플 작업 공간
    │   │   ├── persistence/        # 파일 저장·외부 변경·Git 반영
    │   │   ├── tabs/               # 열린 탭 관리·복원·편집기 설정 저장
    │   │   └── storageModel.ts     # 공유 파일과 화면 모델 변환
    │   ├── collections/            # 컬렉션·폴더·API 목록 관리
    │   ├── api-editor/             # URL·params·headers·body 편집
    │   ├── request-runner/         # 실행·취소·응답 결과 표시
    │   ├── environments/           # 환경·변수·대상 API 인증 설정
    │   ├── payload-presets/        # API별 입력 세트 관리
    │   ├── documentation/          # 명세·예시·문서 미리보기
    │   └── history/                # API 저장 이력 조회·복원
    ├── components/
    │   └── ui/                     # shadcn/ui 기본 컴포넌트
    ├── lib/
    │   ├── xlsx/                   # Excel 처리 모듈과 의존 코드
    │   └── utils.ts                # shadcn/ui 클래스 조합 등 공통 기반
    ├── hooks/                      # 앱 종료 보호 등 공통 React 훅
    ├── types/                      # desktop.ts 브리지와 desktopData.ts IPC 계약
    ├── utils/                      # 특정 기능에 속하지 않는 순수 함수
    └── styles/
        ├── globals.css             # 전역 스타일·디자인 토큰·테마
        └── workspace.css           # 워크스페이스 화면 스타일
```

### 기능 폴더 내부

예를 들어 API 편집 기능은 다음처럼 구성할 수 있습니다. 모든 기능에 같은 하위 폴더를 일괄 생성하지 않습니다.

```text
features/api-editor/
├── components/
│   ├── RequestEditor.tsx
│   └── ApiEditDialog.tsx
├── services/
│   └── apiDocumentService.ts
├── fixtures/
│   └── sampleRequests.ts
├── types.ts
└── utils.ts
```

- `components/`: 기능의 UI와 필드 상호작용.
- `services/`: 해당 기능의 저장·실행 요청과 결과 처리.
- `fixtures/`: UI 확인용 샘플 데이터.
- `types.ts`, `constants.ts`, `utils.ts`: 기능 내부의 타입·상수·순수 변환.
- `hooks/`, `store/`, `schemas/`: 재사용 로직·공유 상태·검증 정의가 실제로 필요할 때 추가.
- 테스트 파일은 검증 대상 가까이에 `*.test.ts` 또는 `*.test.tsx`로 배치.

## 코드 배치와 의존 관계

| 위치 | 책임 |
| --- | --- |
| `app/` | 앱 초기화·Provider·라우팅 조합 |
| `pages/` | 기능 모듈을 조합하는 화면과 화면 전용 배치 |
| `features/` | 기능별 UI·상태·서비스·변환 로직 |
| `components/` | 여러 기능에서 재사용하는 UI |
| `lib/` | 공통 IPC 호출 등 외부 기능 연결과 라이브러리 설정. 파일·SQL 직접 접근은 앱 내부 계층 담당 |
| `types/`, `utils/` | 여러 기능이 공통으로 쓰는 도메인 정의·순수 함수 |

- 기본 의존 방향은 `app/pages → features → 공통 코드`입니다. 공통 UI와 기반 코드는 특정 기능이나 페이지를 가져오지 않습니다.
- 기능 사이의 조합은 페이지에서 수행하고, 반복되는 도메인 타입과 동작은 실제 재사용 필요를 확인한 뒤 공통 위치로 옮깁니다.
- 외부 기능 내부의 컴포넌트·스토어를 직접 연결하여 순환 의존을 만들지 않습니다. 필요한 입력과 콜백을 명시합니다.
- 같은 경로의 역할을 중복하는 `common`, `helpers`, `modules` 폴더를 추가하기보다 위 책임에 맞춰 배치합니다.
- 파일이 적을 때는 `types.ts`, `utils.ts`처럼 단순하게 시작하고, 책임이 커졌을 때 분리합니다.

## 컴포넌트와 UI 규칙

- API 편집기·응답 뷰어·테이블 등 업무 의미가 있는 UI는 기능별 `components/`에 배치합니다.
- `components/ui/`는 기본 UI를, 기능별 `components/`는 업무 동작을 담당합니다. 한 기능에서만 쓰는 컴포넌트는 그 기능 가까이에 둡니다.
- 페이지는 화면 배치와 기능 조합에 집중하고, 복잡한 폼과 등록·수정·설정 다이얼로그는 의미 있는 컴포넌트로 분리합니다.
- 색상·간격·테마는 `styles/globals.css`의 디자인 토큰과 공통 스타일을 사용합니다.
- 입력·아이콘 버튼에 접근 가능한 이름을 제공하고, 다이얼로그 포커스와 키보드 조작을 확인합니다.
- 로딩·빈 데이터·오류·미저장 상태를 구분합니다.
- 화면의 날짜·시간은 `src/utils/dateTime.ts`의 `formatDateTime`을 사용해 로컬 시간 기준 `YYYY-MM-DD HH:mm:ss`로 표시합니다. 저장·통신에는 ISO 원문을 유지합니다.

### 공통 보기 탭

`src/components/ViewTabs.tsx`는 shadcn/ui Tabs를 조합한 공통 보기 탭입니다. `variant="line"`은 기본 foreground 색상의 밑줄형, `variant="button"`은 primary 배경의 버튼형입니다. 본문 편집 방식은 버튼형, 요청·응답 결과 보기는 밑줄형을 사용합니다.

- `items`: 각 탭의 고유 `value`와 표시할 `label` 목록.
- `label`: 탭 목록의 접근 가능한 이름.
- `value`·`onValueChange`: 변환 검증 등 선택을 직접 제어할 때 사용. 단순 초기 선택은 `defaultValue`로 지정.
- `toolbar`: 탭 오른쪽에 배치할 선택창·작업 버튼.
- `children`: 같은 `value`를 가진 공통 `TabsContent`로 본문 구성.

## 상태와 데이터 처리 규칙

- 컴포넌트 내부 상태는 `useState` 또는 `useReducer`로 관리하고, 여러 컴포넌트가 함께 쓰는 경우 가장 가까운 공통 부모로 올립니다.
- 전역 상태는 여러 기능에서 공유할 필요가 있는 경우에 사용합니다. 계산 가능한 값이나 동일 데이터를 여러 스토어에 중복 보관하지 않습니다.
- 입력 이벤트로 상태를 갱신하고, `useEffect`는 외부 시스템 구독·동기화·해제 등 필요한 동작에 사용합니다. 화면에 표시할 파생값은 가능한 한 렌더링에서 계산합니다.
- 사용자 입력 원본과 실행용으로 변환한 요청을 구분합니다. 환경 치환이나 실행 중 변경이 저장된 API·payload 세트를 의도치 않게 수정하지 않도록 합니다.
- 서비스는 결과를 반환하고, 화면 상태 갱신은 컴포넌트나 상태 관리 코드에서 처리합니다. mutable 서비스 객체의 속성 변경에 화면 갱신을 의존하지 않습니다.
- 타입은 함수·props·서비스 경계에서 명확하게 정의합니다. 외부의 미검증 데이터는 `unknown`으로 받고 확인한 뒤 사용합니다.
- API 실행 상태는 요청별로 관리하고, 타임아웃·취소·통신 오류와 실제 HTTP 응답을 구분합니다.

## 명명 규칙

| 대상 | 규칙 | 예시 |
| --- | --- | --- |
| 폴더 | 소문자 kebab-case | `api-editor`, `payload-presets` |
| 직접 작성한 React 컴포넌트 파일 | PascalCase.tsx | `RequestEditor.tsx` |
| Hook | useCamelCase.ts | `useRequestExecution.ts` |
| 서비스·유틸 파일 | camelCase.ts | `apiDocumentService.ts` |
| 타입 | PascalCase | `ApiDefinition`, `PayloadPreset` |
| 변수·함수·props | camelCase | `selectedApiId`, `runRequest` |
| 상수 | UPPER_SNAKE_CASE | `HTTP_METHODS` |
| shadcn/ui가 추가하는 파일 | 생성 규칙 유지 | `button.tsx`, `dialog.tsx` |

## 공식 참고 문서

- [React 상태 구조](https://react.dev/learn/choosing-the-state-structure): 상태 중복과 파생값 관리 기준.
- [Vite 가이드](https://vite.dev/guide/): 개발 환경과 정적 파일 빌드.
- [shadcn/ui Vite 구성](https://ui.shadcn.com/docs/installation/vite): UI 초기 설정과 경로 구성.
