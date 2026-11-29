# 05. REST API 호출

[전체 진행 현황](../progress.md) · [개발 기획](../plan.md)

## 05.01 앱 내부 HTTP 실행

상태: **완료**

- 현재: 작업 폴더의 실행 버튼에서 현재 편집·환경·세트·Auth로 HTTP(S) 한 건 전송. Main에서 요청을 검증하고 4xx·5xx도 서버 응답으로 표시. 요청·응답을 저장하지 않으며 미리보기에서는 비밀값을 가림.
- 검증: [로컬 서버 테스트](../../frontend-react/electron/http-execution.test.mjs)에서 일곱 메서드, GET·HEAD 본문 제외, UTF-8 응답과 오류 상태, 리다이렉트 비추적 확인. macOS 개발 Electron에서 미저장 URL, 선택 세트, 메모리 인증값의 실제 적용과 422 원문 표시 확인.

## 05.02 요청 직렬화·파일 전송

상태: **완료**

- 현재: Query, JSON·텍스트·URL 인코딩 폼·Multipart를 전송. Multipart는 사용자가 선택한 파일의 바이트만 받아 Main에서 경계값과 Content-Type을 생성. 결과 화면은 실제 전송 본문 크기·자동 Content-Type을 표시하며 비밀값과 파일 내용은 가림.
- 검증: [로컬 서버 테스트](../../frontend-react/electron/http-execution.test.mjs)로 UTF-8 바이트·중복 키·필드 순서·한글 파일명·바이너리 바이트·8 MiB 상한을 확인. macOS 개발 Electron에서 선택 파일을 전송하고 수신 바이트, Content-Type 및 파일 이름·크기 표시를 대조.

## 05.03 응답 뷰어

상태: **완료**

- 현재: 응답 상태·헤더·본문·경과 시간·본문 바이트를 표시. JSON·텍스트·바이너리를 구분하고 8 MiB 수신 상한과 측정 기준을 안내.
- 검증: [로컬 HTTP 테스트](../../frontend-react/electron/http-execution.test.mjs)에서 응답 분류, 빈 본문, 중복 헤더, 시간·크기 및 정확히 8 MiB 수신과 1바이트 초과 거부를 확인. [macOS 개발 Electron 검증](../../frontend-react/electron/workspace-smoke.mjs)에서 실제 서버의 텍스트 오류 응답, JSON 들여쓰기와 큰 정수 보존, 바이너리 유형과 크기 표시를 확인.

## 05.04 응답 파일 저장

상태: **완료**

- 현재: 응답 뷰어에서 네이티브 저장 위치를 선택하고 바이너리 수신 원본을 저장. 서버 파일명은 안전한 기본 파일명으로 정리하며 기존 파일 교체는 사용자 확인을 받음. Main 메모리에서 최근 8개 바이너리 응답을 재저장할 수 있음.
- 검증: [파일 테스트](../../frontend-react/electron/http-response-file.test.mjs)에서 이름 정리, 바이트 일치, 덮어쓰기 취소·승인, 저장 대상 변경 시 거부를 확인. [macOS 개발 Electron 검증](../../frontend-react/electron/workspace-smoke.mjs)에서 네이티브 창의 선택 응답을 대체하고 실제 HTTP·버튼·IPC·디스크 저장 경로를 검증.

## 05.05 실행 제어·실패 처리

상태: **미착수**

사용자 취소와 실행 제어는 후속.

## 05.06 리다이렉트·TLS·쿠키 정책

상태: **결정 필요**

기본 실행은 TLS 인증서를 검증하고 리다이렉트·쿠키 자동 저장을 사용하지 않음. 지원 범위와 선택 정책은 해당 작업에서 결정.
