# 05. REST API 호출

[전체 진행 현황](../progress.md) · [개발 기획](../plan.md)

## 05.01 앱 내부 HTTP 실행

상태: **완료**

- 현재: 작업 폴더의 실행 버튼에서 현재 편집·환경·세트·Auth로 HTTP(S) 한 건 전송. Main에서 요청을 검증하고 4xx·5xx도 서버 응답으로 표시. 요청·응답을 저장하지 않으며 미리보기에서는 비밀값을 가림.
- 검증: [로컬 서버 테스트](../../frontend-react/electron/tests/http-execution.test.mjs)에서 일곱 메서드, GET·HEAD 본문 제외, UTF-8 응답과 오류 상태, 리다이렉트 비추적 확인. macOS 개발 Electron에서 미저장 URL, 선택 세트, 메모리 인증값의 실제 적용과 422 원문 표시 확인.

## 05.02 요청 직렬화·파일 전송

상태: **완료**

- 현재: Query, JSON·텍스트·URL 인코딩 폼·Multipart를 전송. Multipart는 사용자가 선택한 파일의 바이트만 받아 Main에서 경계값과 Content-Type을 생성. 결과 화면은 실제 전송 본문 크기·자동 Content-Type을 표시하며 비밀값과 파일 내용은 가림.
- 검증: [로컬 서버 테스트](../../frontend-react/electron/tests/http-execution.test.mjs)로 UTF-8 바이트·중복 키·필드 순서·한글 파일명·바이너리 바이트·8 MiB 상한을 확인. macOS 개발 Electron에서 선택 파일을 전송하고 수신 바이트, Content-Type 및 파일 이름·크기 표시를 대조.

## 05.03 응답 뷰어

상태: **완료**

- 현재: Headers 탭의 Key·값 표에 응답 요약과 요청 URL, 요청·응답 헤더를 표시하며 중복 헤더는 별도 행으로 유지. Response 탭은 JSON·텍스트·바이너리를 구분하고 8 MiB 수신 상한과 측정 기준을 안내.
- 검증: [로컬 HTTP 테스트](../../frontend-react/electron/tests/http-execution.test.mjs)에서 응답 분류, 빈 본문, 중복 헤더, 시간·크기 및 정확히 8 MiB 수신과 1바이트 초과 거부를 확인. [macOS 개발 Electron 검증](../../frontend-react/electron/scripts/workspace-smoke.mjs)에서 실제 서버의 텍스트 오류 응답, JSON 들여쓰기와 큰 정수 보존, 바이너리 유형과 크기 표시를 확인.
- 검증: macOS 개발 Electron의 샘플 요청에서 Headers 표의 실행 전 안내, 실행 후 상태·시간·크기와 요청 URL·응답 헤더 표시를 확인.

## 05.04 응답 파일 저장

상태: **완료**

- 현재: 응답 뷰어에서 네이티브 저장 위치를 선택하고 바이너리 수신 원본을 저장. 서버 파일명은 안전한 기본 파일명으로 정리하며 기존 파일 교체는 사용자 확인을 받음. Main 메모리에서 최근 8개 바이너리 응답을 재저장할 수 있음.
- 검증: [파일 테스트](../../frontend-react/electron/tests/http-response-file.test.mjs)에서 이름 정리, 바이트 일치, 덮어쓰기 취소·승인, 저장 대상 변경 시 거부를 확인. [macOS 개발 Electron 검증](../../frontend-react/electron/scripts/workspace-smoke.mjs)에서 네이티브 창의 선택 응답을 대체하고 실제 HTTP·버튼·IPC·디스크 저장 경로를 검증.

## 05.05 실행 제어·실패 처리

상태: **완료**

- 현재: 실행 중 취소 버튼으로 해당 요청의 통신을 중단한다. 창당 한 건을 허용하며 취소·30초 타임아웃·네트워크 오류·동시 실행 충돌을 구분한다. 4xx·5xx도 서버 응답으로 표시하며 자동 재시도는 없다.
- 검증: 로컬 서버에서 연결 단절과 타임아웃을 구분했다. 타임아웃은 테스트 시계를 사용했다. 작업 공간 서비스 테스트에서 중복 실행과 다른 연결·실행 ID의 취소를 거부했다. macOS 개발 Electron에서 실제 응답 본문 수신 중 취소, 서버 연결 종료, 같은 탭의 재실행과 422 응답 표시를 확인했다.

## 05.06 리다이렉트·TLS·쿠키 정책

상태: **완료**

- 현재: 3xx 상태와 Location 헤더를 표시한다. 자동 추적은 끄고 HTTPS 인증서는 항상 검증한다. 수동 Cookie를 전송하고 Set-Cookie를 표시하며 쿠키 자동 저장·재전송은 지원하지 않는다.
- 검증: [로컬 HTTP 테스트](../../frontend-react/electron/tests/http-execution.test.mjs)에서 동일 출처와 교차 출처 리다이렉트 비추적, 수동 Cookie 전송, Set-Cookie 반환과 후속 요청의 자동 쿠키 전송 방지를 확인했다. 임시 자체 서명 인증서를 사용한 로컬 HTTPS 검증에서는 서버가 HTTP 요청을 받기 전에 연결이 거부됐다.
