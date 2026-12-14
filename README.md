# 할일 목록

GitHub Pages(화면) + Firebase(데이터·로그인·푸시) + Apps Script(작업 담당: 웹앱으로 즉시 처리 + 1분 트리거로 정시 알림)로 만든 개인 할일 앱입니다.

- 앱 주소: https://skullmk2.github.io/todo/
- Firebase 프로젝트: `todo-6caa4`

## 파일
| 경로 | 내용 |
|---|---|
| `index.html`, `app.js` | 앱 화면 |
| `fb.bundle.js` | Firebase 연결 (빌드 결과물, `source/src/fb.js` 에서 만듦) |
| `firebase-messaging-sw.js` | 푸시 받기 + 오프라인 열기 (빌드 결과물, `source/src/sw.js`) |
| `apps-script/` | Apps Script 작업 담당 코드 (`Code.gs`, `appsscript.json`) |
| `firestore.rules` | Firestore 보안 규칙 (콘솔에 붙여넣기) |
| `source/` | 빌드용 원본 (`npm i && npm run build`) |

## 처음 설정
1. Firestore 데이터베이스 만들기 → 규칙 탭에 `firestore.rules` 내용 붙여넣고 게시
2. Apps Script 프로젝트에 `apps-script/Code.gs` 붙여넣기, 프로젝트 설정에서 `appsscript.json` 표시 후 `apps-script/appsscript.json` 붙여넣기
3. `setup` 실행 → 권한 허용 (1분 트리거 + 쓸 수 있는 계정 목록 `config/access`)
4. 배포 → 새 배포 → 웹앱 (실행: 나 / 액세스: 모든 사용자) → 웹앱 URL 복사
5. 앱에서 로그인 → 설정 → 작업 담당에 웹앱 URL 붙여넣기 → 이 기기에서 푸시 받기 (아이폰은 홈 화면에 추가한 앱에서)

## 구조
- 데이터는 사람별로 `users/{uid}/...` 에 저장
- 쓸 수 있는 계정: Apps Script 주인 계정 + 스크립트 속성 `ALLOWED_EXTRA`(쉼표 구분) → 바꾼 뒤 `setup` 다시 실행
- 알림: 앱이 알림 시각을 웹앱에 알려주면 스크립트 속성에 메모 → 1분 트리거는 메모와 시계만 비교 (Firestore 접속 없음), 1시간마다 전체 맞추기
- 알림 종류: 미리 알림(항목별) / 정시 / 다시 알림(설정) / 기한 자동 알림(카테고리별, 설정한 시각)
- 항목 필드: `alertAt`(정시), `pre`(미리 알림 분), `sendQ`(보낼 시각들), `nextAt`(가장 가까운 것, 작업 담당이 조회)
- 시리·단축어: 설정에서 만든 키 + 웹앱 주소로 POST `{key, text}` → `{ok, msg}`
- 백업: 일주일에 한 번 드라이브 '할일 백업' 폴더에 구글 시트 (사람마다 최근 8개)
- Apps Script 코드를 바꾸면: 배포 → 배포 관리 → 연필 → 버전: 새 버전 → 배포
