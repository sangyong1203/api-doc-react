# 03. API 등록·편집·삭제

[전체 진행 현황](../progress.md) · [개발 기획](../plan.md)

## 03.01 컬렉션·폴더 CRUD 및 트리

상태: **완료**

- 현재: 기존 트리·관리 다이얼로그에서 추가·이름 변경·폴더 이동·순서 변경·삭제를 작업 폴더에 저장. 하위 API 삭제는 트리와 같은 저장 작업에서 처리하며 삭제 확인창에 하위 범위와 미저장 탭을 표시.
- 검증: 실제 파일을 다시 열어 변경된 트리와 하위 API 파일 삭제 확인. 저장 작업 중복 요청과 상태 조회, 저장·복구·Preload 회귀 검사 통과.
- 검증: macOS 개발 Electron의 [화면 검증](../../frontend-react/electron/scripts/workspace-smoke.mjs)에서 컬렉션 추가·순서 변경, 폴더 추가·이름 변경·이동, 미저장 탭 경고·삭제 취소·하위 API 삭제와 탭 닫기를 확인. 임시 프로필과 작업 폴더를 사용했으며 네이티브 폴더 선택 응답은 대체함.

## 03.02 API CRUD·복제·검색

상태: **완료**

- 현재: 폴더 작업 공간에서 API 추가·기본 정보 수정·이동·복제·삭제를 파일에 저장. 수정·이동 시 API ID 유지, 복제 시 저장된 정의와 입력 세트를 새 API ID로 복사. 이름·메서드·주소 검색 지원.
- 검증: macOS 개발 Electron의 [화면 검증](../../frontend-react/electron/scripts/workspace-smoke.mjs)에서 API CRUD·이동·검색·복제와 재열기, 같은 주소의 다른 메서드 등록을 확인. 임시 프로필과 작업 폴더를 사용했으며 네이티브 폴더 선택 응답은 대체함.

## 03.03 요청 편집기

상태: **완료**

- 현재: 요청 편집기의 메서드·URL·Path·Query·Headers를 API 파일에 저장. 요청 헤더 정의는 ID·이름만 저장하고 값·사용 여부는 입력 세트에서 관리.
- 검증: macOS 개발 Electron의 [화면 회귀 검사](../../frontend-react/electron/scripts/workspace-smoke.mjs)에서 편집·저장 후 실제 JSON과 화면 재실행·폴더 재열기 결과를 대조. 같은 이름의 Query·Header 행이 각각 남고 순서·활성 여부·비활성 행의 값이 유지됨을 확인. 네이티브 폴더 선택 응답은 대체함.
- 검증: 요청 헤더 단순화 후 macOS 개발 Electron에서 JSON·SQLite 저장 이력과 폴더 재열기 결과를 대조. 기존 v1 SQLite 테스트 데이터의 이력 변환과 공유 파일 호환성을 확인.

## 03.04 본문 형식 편집

상태: **완료**

- 현재: 없음·JSON·텍스트·URL 인코딩 폼·Multipart 편집 및 파일 저장. 본문 형식과 필드 구조는 API 공통, 값과 활성 여부는 세트별로 보관. GET·HEAD에서 본문 값을 저장할 수 있고 실행 시 본문은 제외.
- 검증: macOS 개발 Electron의 [화면 회귀 검사](../../frontend-react/electron/scripts/workspace-smoke.mjs)에서 다섯 형식 저장·재열기, GET·HEAD 편집값 보존, 텍스트 원문, 폼 중복 키와 활성 여부, Multipart 파일 실체·파일명 제외 확인. 구형 JSON·Multipart 파일은 기존 회귀 사례로 검증. 실제 HTTP 전송은 05 단계에서 검증.

## 03.05

상태: **완료**

- 현재: 미저장 탭 닫기와 앱 종료 확인, 작업 공간 전환 시 편집 유지, API·폴더·컬렉션 삭제 범위 및 미저장 경고 제공.
- 검증: macOS 개발 Electron의 [화면 회귀 검사](../../frontend-react/electron/scripts/workspace-smoke.mjs)에서 탭 닫기·종료 취소와 작업 공간 전환 후 입력 유지, 탭 닫기 확정 후 파일 보존을 확인. API·폴더·컬렉션 삭제 취소는 편집·파일을 보존했고, 삭제 확정 시 대상과 하위 API 파일·탭만 정리됨을 확인. 네이티브 종료창과 폴더 선택 응답은 대체함.
