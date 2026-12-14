# 할일 목록

GitHub Pages(화면) + Firebase(데이터·로그인·푸시) + Apps Script(1분마다 알림·작업 담당)로 만든 개인 할일 앱입니다.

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
1. Firestore → 규칙 탭에 `firestore.rules` 내용 붙여넣고 게시
2. Apps Script 새 프로젝트에 `apps-script/Code.gs` 붙여넣기, 프로젝트 설정에서 `appsscript.json` 표시 후 `apps-script/appsscript.json` 붙여넣기
3. `setup` 실행 → 권한 허용 (1분 트리거가 만들어짐)
4. 앱에서 로그인 → 설정 → 이 기기에서 푸시 받기 (아이폰은 홈 화면에 추가한 앱에서)
