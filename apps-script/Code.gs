/**
 * 할일 앱 — 작업 담당 (Apps Script)
 *
 * 두 가지 방식으로 일해요.
 *  ● 웹앱(doPost): 앱이 무언가를 맡기면 그 자리에서 바로 처리
 *      사진 드라이브로 옮기기, 링크 미리보기, 텔레그램 연결, 테스트 발송, 캘린더 등록,
 *      그리고 "이 시각에 알림 있음" 메모
 *  ● 1분 트리거(tick): 메모장(스크립트 속성)과 시계만 비교하고 바로 끝남
 *      알림·기한 자동 알림·요약 시각이 됐을 때만 Firestore를 열어서 보냄
 *      1시간에 한 번은 Firestore 전체를 훑어 메모장을 맞추고, 남은 작업을 처리
 *      하루 한 번 30일 지난 휴지통 비우기, 일주일에 한 번 구글 시트로 백업
 *  ● 시리·단축어: 단축어 키로 항목 추가 (doPost 에 key + text)
 *
 * 쓸 수 있는 계정: 이 스크립트 주인 계정 + 스크립트 속성 ALLOWED_EXTRA (쉼표로 구분한 이메일)
 *   → 바꾼 뒤 setup 을 다시 실행하면 Firestore 규칙이 쓰는 목록(config/access)도 같이 바뀌어요.
 *
 * 처음 한 번: setup 실행 → 배포 → 새 배포 → 웹앱 (실행: 나 / 액세스: 모든 사용자)
 * 코드를 바꾼 뒤: 배포 → 배포 관리 → 연필 → 버전: 새 버전 → 배포
 */

const PROJECT = 'todo-6caa4';
const API_KEY = 'AIzaSyCOVwS_R9qc5tVRbb-lbnz0adJVawQzfIk';   // Firebase 웹 설정의 apiKey (공개값)
const APP_URL = 'https://skullmk2.github.io/todo/';
const TZ = 'Asia/Seoul';
const DOCS = 'projects/' + PROJECT + '/databases/(default)/documents';
const FS = 'https://firestore.googleapis.com/v1/';
const CAL_NAME = '할일';
const PHOTO_FOLDER = '할일 사진';
const TRASH_DAYS = 30;
const SYNC_EVERY = 60 * 60 * 1000;     // 1시간마다 전체 맞추기
const PURGE_HOUR = 4;                  // 휴지통 비우기는 새벽 4시 이후 하루 한 번
const BACKUP_DAYS = 7;                 // 백업 주기
const BACKUP_KEEP = 8;                 // 사람마다 최근 몇 개 남길지
const BACKUP_FOLDER = '할일 백업';
const DEFAULT_SETTINGS = { alPush: true, alTg: false, mailEnabled: false, mailHour: 7, chPush: true, chMail: false, chTg: false,
  mailDue: true, mailSoon: true, mailStar: true, mailShop: false, mailShopCat: '살거', calEnabled: false,
  autoHour: 9, nagEvery: 30, nagMax: 1 };
const DEFAULT_CATS = ['할거', '볼거', '살거'];
/** 카테고리별 칸·자동 알림 기본값 (앱의 catCfgOf 와 같게) */
function catCfgOf_(cfg, name) {
  const d = { price: name === '살거', due: true, subs: true, photo: true, auto: name !== '볼거' };
  return Object.assign(d, (cfg || {})[name] || {});
}

/* ===== 지금 처리 중인 사용자 ===== */

let UID = '';
function U_(path) { return 'users/' + UID + (path ? '/' + path : ''); }
function asUser_(uid, fn) {
  const prev = UID;
  UID = uid;
  try { return fn(); } finally { UID = prev; }
}

/* ===== 메모장 (스크립트 속성) =====
 * 'U:<uid>' → { email, next(다음 알림 ms, 0=없음), sumH(요약 시각, -1=끔), sumLast(마지막 요약 날짜),
 *              autoH(기한 자동 알림 시각, -1=끔), autoLast(마지막 자동 알림 날짜), kh(단축어 키 지문) }
 * 'K:<단축어 키 지문>' → uid
 */

function props_() { return PropertiesService.getScriptProperties(); }
function getUser_(uid) {
  const v = props_().getProperty('U:' + uid);
  return v ? JSON.parse(v) : null;
}
function saveUser_(uid, patch) {
  const u = Object.assign({ email: '', next: 0, sumH: -1, sumLast: '', autoH: -1, autoLast: '', kh: '' }, getUser_(uid) || {}, patch);
  props_().setProperty('U:' + uid, JSON.stringify(u));
  return u;
}
function today_(now) { return Utilities.formatDate(new Date(now || Date.now()), TZ, 'yyyy-MM-dd'); }
function hour_(now) { return Number(Utilities.formatDate(new Date(now || Date.now()), TZ, 'H')); }

/** 쓸 수 있는 계정 목록 (소문자) */
function allowed_() {
  const owner = String(Session.getEffectiveUser().getEmail() || '').toLowerCase();
  const extra = String(props_().getProperty('ALLOWED_EXTRA') || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
  return [owner].concat(extra).filter((v, i, a) => v && a.indexOf(v) === i);
}

/* ===== 설치 ===== */

function setup() {
  ScriptApp.getProjectTriggers().forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('tick').timeBased().everyMinutes(1).create();
  Logger.log('1분 트리거 등록');
  CalendarApp.getDefaultCalendar(); DriveApp.getRootFolder(); MailApp.getRemainingDailyQuota();
  const res = fs_('get', FS + DOCS + '/users?pageSize=50');
  if (res === null) {
    Logger.log('⚠ Firestore 데이터베이스를 찾지 못했어요. Firebase 콘솔에서 Firestore를 만들었는지 확인해 주세요.');
    return;
  }
  const list = allowed_();
  fs_('patch', FS + DOCS + '/config/access?updateMask.fieldPaths=emails', { fields: toFields_({ emails: list }) });
  Logger.log('Firestore 연결 확인 (쓸 수 있는 계정 ' + list.length + '개)');
  const n = fullSync_(Date.now());
  Logger.log(n ? '사용자 ' + n + '명 메모장 맞춤' : '아직 앱에 로그인한 적이 없어요 (로그인하면 자동으로 연결돼요)');
  if (Session.getScriptTimeZone() !== TZ) Logger.log('⚠ 프로젝트 설정에서 시간대를 서울로 바꿔 주세요');
  Logger.log('준비 완료 — 이제 배포 → 새 배포 → 웹앱으로 배포하고, 나온 주소를 앱 설정에 붙여넣어 주세요');
}

/* ===== 1분 트리거 ===== */

function tick() {
  const now = Date.now();
  const all = props_().getProperties();
  const hour = hour_(now), today = today_(now);
  const due = [];
  Object.keys(all).forEach(k => {
    if (k.indexOf('U:') !== 0) return;
    let u; try { u = JSON.parse(all[k]); } catch (e) { return; }
    const alert = u.next > 0 && u.next <= now;
    const sum = u.sumH === hour && u.sumLast !== today;
    const auto = u.autoH === hour && u.autoLast !== today;
    if (alert || sum || auto) due.push({ uid: k.slice(2), alert: alert, sum: sum, auto: auto });
  });
  const needSync = now - Number(all.LAST_SYNC || 0) >= SYNC_EVERY;
  const needPurge = all.LAST_PURGE !== today && hour >= PURGE_HOUR;
  const needBackup = now - Number(all.LAST_BACKUP || 0) >= BACKUP_DAYS * 86400000 && hour >= PURGE_HOUR + 1;
  if (!due.length && !needSync && !needPurge && !needBackup) return;        // 대부분은 여기서 바로 끝나요

  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) return;                           // 웹앱이 일하는 중이면 다음 분에
  try {
    due.forEach(d => asUser_(d.uid, () => {
      if (d.auto) safe_('기한 알림', () => processAuto_(now));
      if (d.alert) safe_('알림', () => processAlerts_(now));
      if (d.sum) safe_('요약', () => maybeSummary_(now));
    }));
    if (needSync) safe_('맞추기', () => fullSync_(now));
    if (needPurge) safe_('휴지통', () => purgeAll_(now));
    if (needBackup) safe_('백업', () => backupAll_(now));
  } finally {
    lock.releaseLock();
  }
}

function safe_(name, fn) {
  try { return fn(); } catch (e) { console.error(name + ' 실패: ' + (e && e.stack || e)); }
}

/** 모든 사용자: 다음 알림·요약 시각 다시 읽고, 남은 작업 처리 */
function fullSync_(now) {
  props_().setProperty('LAST_SYNC', String(now));
  const users = listUsers_();
  users.forEach(u => asUser_(u.uid, () => {
    saveUser_(UID, { email: u.email });
    safe_('다음 알림', refreshNext_);
    safe_('요약 시각', refreshSummary_);
    safe_('단축어 키', () => { const sc = getDoc_('meta/shortcut'); if (sc && sc.key) setShortcutKey_(sc.key); });
    safe_('남은 작업', processJobs_);
  }));
  return users.length;
}
function listUsers_() {
  const ok = allowed_();
  const res = fs_('get', FS + DOCS + '/users?pageSize=100');
  return ((res && res.documents) || []).map(docToObj_)
    .map(d => ({ uid: d._id, email: String(d.email || '').toLowerCase() }))
    .filter(u => ok.indexOf(u.email) >= 0);
}

/* ===== 웹앱 ===== */

function doGet() {
  return ContentService.createTextOutput('할일 작업 담당이 동작 중이에요.');
}

function doPost(e) {
  let out;
  try {
    const req = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    if (!req.idToken && req.key) {
      out = shortcutAdd_(req);
      return ContentService.createTextOutput(JSON.stringify(out)).setMimeType(ContentService.MimeType.JSON);
    }
    const who = verify_(req.idToken);
    const lock = LockService.getScriptLock();
    lock.waitLock(25000);
    try {
      out = asUser_(who.uid, () => handle_(who, req));
    } finally {
      lock.releaseLock();
    }
  } catch (err) {
    out = { ok: false, error: String((err && err.message) || err) };
  }
  return ContentService.createTextOutput(JSON.stringify(out)).setMimeType(ContentService.MimeType.JSON);
}

/**
 * req: { idToken, at: [알림 ms...], settings: 설정 바뀜, resync: 다음 알림 다시 계산 }
 * 어떤 요청이든 쌓인 작업은 바로 처리해요.
 */
function handle_(who, req) {
  const now = Date.now();
  const first = !getUser_(who.uid);
  let u = saveUser_(who.uid, { email: who.email });
  let next = u.next || 0;
  (req.at || []).forEach(t => { t = Number(t); if (t > 0 && (!next || t < next)) next = t; });
  if (next !== u.next) saveUser_(who.uid, { next: next });
  if (req.shortcutKey) setShortcutKey_(req.shortcutKey);
  if (first || req.resync) refreshNext_();
  if (first || req.settings) refreshSummary_();
  u = getUser_(who.uid);
  if (u.next > 0 && u.next <= now) safe_('알림', () => processAlerts_(now));
  const jobs = processJobs_();
  return { ok: true, jobs: jobs, next: getUser_(who.uid).next || 0 };
}

/** Firebase 로그인 토큰 확인 → { uid, email } */
function verify_(tok) {
  if (!tok) throw new Error('로그인 정보가 없어요');
  const key = 'tok:' + Utilities.base64Encode(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, tok));
  const c = CacheService.getScriptCache();
  const hit = c.get(key);
  if (hit) return JSON.parse(hit);
  const res = UrlFetchApp.fetch('https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=' + API_KEY, {
    method: 'post', contentType: 'application/json', payload: JSON.stringify({ idToken: tok }), muteHttpExceptions: true
  });
  if (res.getResponseCode() !== 200) throw new Error('로그인이 만료됐어요. 앱을 새로고침해 주세요');
  const user = (JSON.parse(res.getContentText()).users || [])[0];
  if (!user) throw new Error('로그인 정보를 확인하지 못했어요');
  const email = String(user.email || '').toLowerCase();
  if (allowed_().indexOf(email) < 0) throw new Error('이 계정은 쓸 수 없어요');
  const who = { uid: user.localId, email: email };
  c.put(key, JSON.stringify(who), 1800);
  return who;
}

/* ===== Firestore REST ===== */

function headers_() {
  return { Authorization: 'Bearer ' + ScriptApp.getOAuthToken(), 'x-goog-user-project': PROJECT };
}

function fs_(method, url, body) {
  const opt = { method: method, headers: headers_(), muteHttpExceptions: true, contentType: 'application/json' };
  if (body !== undefined) opt.payload = JSON.stringify(body);
  const res = UrlFetchApp.fetch(url, opt);
  const code = res.getResponseCode();
  const text = res.getContentText();
  if (code === 404 && method === 'get') return null;
  if (code >= 400) throw new Error('Firestore ' + code + ': ' + text.slice(0, 300));
  return text ? JSON.parse(text) : {};
}

function toFs_(v) {
  if (v === null || v === undefined) return { nullValue: null };
  if (typeof v === 'boolean') return { booleanValue: v };
  if (typeof v === 'number') return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  if (typeof v === 'string') return { stringValue: v };
  if (Array.isArray(v)) return { arrayValue: { values: v.map(toFs_) } };
  if (v instanceof Date) return { timestampValue: v.toISOString() };
  return { mapValue: { fields: toFields_(v) } };
}
function toFields_(o) { const f = {}; Object.keys(o).forEach(k => { if (o[k] !== undefined) f[k] = toFs_(o[k]); }); return f; }
function fromFs_(v) {
  if (!v) return null;
  if ('nullValue' in v) return null;
  if ('booleanValue' in v) return v.booleanValue;
  if ('integerValue' in v) return Number(v.integerValue);
  if ('doubleValue' in v) return Number(v.doubleValue);
  if ('stringValue' in v) return v.stringValue;
  if ('timestampValue' in v) return new Date(v.timestampValue).getTime();
  if ('arrayValue' in v) return (v.arrayValue.values || []).map(fromFs_);
  if ('mapValue' in v) return fromFields_(v.mapValue.fields || {});
  return null;
}
function fromFields_(f) { const o = {}; Object.keys(f || {}).forEach(k => { o[k] = fromFs_(f[k]); }); return o; }
function docToObj_(d) {
  const o = fromFields_(d.fields);
  o._id = d.name.split('/').pop();          // 문서 ID
  if (o.id === undefined) o.id = o._id;      // 항목은 문서 ID = 항목 ID (작업의 id 필드는 그대로 둠)
  return o;
}

/* 아래 함수들의 path 는 지금 사용자(UID) 기준 */
function getDoc_(path) {
  const d = fs_('get', FS + DOCS + '/' + U_(path));
  return d ? docToObj_(d) : null;
}
/** 일부 필드만 고치기 (문서가 없으면 만들어짐) */
function patch_(path, obj) {
  const mask = Object.keys(obj).map(k => 'updateMask.fieldPaths=' + encodeURIComponent(k)).join('&');
  return fs_('patch', FS + DOCS + '/' + U_(path) + '?' + mask, { fields: toFields_(obj) });
}
function del_(path) {
  try { fs_('delete', FS + DOCS + '/' + U_(path)); } catch (e) { console.warn('삭제 실패 ' + path + ': ' + e); }
}
/** 컬렉션 조회. where: [field, op, value] 배열들, orderBy: field. sub: 사용자 아래 하위 경로 (예: uploads/p1) */
function query_(collection, opts, sub) {
  opts = opts || {};
  const q = { from: [{ collectionId: collection }] };
  const filters = (opts.where || []).map(w => ({ fieldFilter: { field: { fieldPath: w[0] }, op: w[1], value: toFs_(w[2]) } }));
  if (filters.length === 1) q.where = filters[0];
  else if (filters.length > 1) q.where = { compositeFilter: { op: 'AND', filters: filters } };
  if (opts.orderBy) q.orderBy = [{ field: { fieldPath: opts.orderBy }, direction: opts.desc ? 'DESCENDING' : 'ASCENDING' }];
  if (opts.limit) q.limit = opts.limit;
  const res = fs_('post', FS + DOCS + '/' + U_(sub) + ':runQuery', { structuredQuery: q });
  return (res || []).filter(r => r.document).map(r => docToObj_(r.document));
}

/* ===== 설정 ===== */

function settings_() {
  const st = getDoc_('meta/state') || {};
  const s = Object.assign({}, DEFAULT_SETTINGS, st.settings || {});
  s._lastSummary = st.lastSummary || '';
  s._lastAuto = st.lastAuto || '';
  s._cats = (st.cats && st.cats.length) ? st.cats : DEFAULT_CATS;
  s._catCfg = st.catCfg || {};
  return s;
}
function userEmail_() {
  const u = getUser_(UID);
  return (u && u.email) || Session.getEffectiveUser().getEmail();
}

/* ===== 1) 시간 알림 ===== */

/** 가장 이른 보낼 시각을 메모장에 적기 */
function refreshNext_() {
  const l = query_('items', { where: [['nextAt', 'GREATER_THAN_OR_EQUAL', 0]], orderBy: 'nextAt', limit: 1 });
  saveUser_(UID, { next: l.length ? Number(l[0].nextAt) : 0 });
}

function hm_(ms) { return Utilities.formatDate(new Date(ms), TZ, 'HH:mm'); }
function preLabel_(min) {
  return min % 1440 === 0 ? (min / 1440) + '일' : min % 60 === 0 ? (min / 60) + '시간' : min + '분';
}
/** 다시 알림 시각들 (기준 시각 뒤로 간격마다) */
function nagTimes_(s, base, now) {
  const every = Number(s.nagEvery) || 0, max = Number(s.nagMax) || 0;
  const out = [];
  for (let k = 1; every > 0 && k <= max; k++) { const t = base + k * every * 60000; if (t > now) out.push(t); }
  return out;
}
function itemLink_(id) { return APP_URL + '#item=' + encodeURIComponent(id); }
function notifyItem_(s, it, title, body) {
  if (s.alPush) safe_('푸시', () => sendPush_(title, body, it.id, itemLink_(it.id)));
  if (s.alTg) safe_('텔레그램', () => tgSend_('<b>' + esc_(title) + '</b>\n' + esc_(body) + '\n<a href="' + itemLink_(it.id) + '">열기</a>'));
}

/** 보낼 시각이 된 항목들: 미리 알림 / 정시 알림 / 다시 알림 */
function processAlerts_(now) {
  const due = query_('items', { where: [['nextAt', 'LESS_THAN_OR_EQUAL', now]], orderBy: 'nextAt', limit: 30 });
  if (due.length) {
    const s = settings_();
    due.forEach(it => {
      const q = (it.sendQ || []).map(Number).filter(t => t > 0).sort((a, b) => a - b);
      if (!q.length && it.nextAt) q.push(Number(it.nextAt));
      if (it.done || it.deletedAt || it.archived) {
        patch_('items/' + it.id, { sendQ: [], nextAt: null, alertAt: null, autoAt: null });
        return;
      }
      const past = q.filter(t => t <= now + 1000);
      let rest = q.filter(t => t > now + 1000);
      const t = past.length ? past[past.length - 1] : now;    // 밀린 게 여러 개면 가장 최근 것만
      const main = Number(it.alertAt) || 0;
      const base = main || Number(it.autoAt) || 0;
      const parts = [it.cat];
      if (it.memo) parts.push(String(it.memo).slice(0, 80));
      if (main && t < main - 30000) {
        // 미리 알림
        const before = Math.round((main - t) / 60000);
        notifyItem_(s, it, '⏰ ' + preLabel_(before) + ' 뒤: ' + it.text, [hm_(main)].concat(parts).filter(Boolean).join(' · '));
      } else if (main && t <= main + 30000) {
        // 정시 알림 → 다시 알림 예약
        const p2 = parts.slice(); if (it.due) p2.splice(1, 0, dueLabel_(it.due));
        notifyItem_(s, it, '🔔 ' + it.text, p2.filter(Boolean).join(' · '));
        rest = rest.concat(nagTimes_(s, main, now)).filter((x, i, a) => a.indexOf(x) === i).sort((a, b) => a - b);
      } else {
        // 다시 알림 (아직 완료 안 함)
        const what = main ? hm_(main) + ' 알림' : '오늘 기한';
        notifyItem_(s, it, '🔁 아직 안 했어요: ' + it.text, [what].concat(parts).filter(Boolean).join(' · '));
      }
      const f = { sendQ: rest, nextAt: rest.length ? rest[0] : null, alertedAt: now };
      if (!rest.length) { f.alertAt = null; f.autoAt = null; }
      patch_('items/' + it.id, f);
    });
  }
  refreshNext_();
}

/** 기한 자동 알림: 알림 시각 없이 기한만 있는 오늘 항목 (카테고리 설정에서 켠 것만) */
function processAuto_(now) {
  const today = today_(now);
  const s = settings_();
  const anyAuto = s._cats.some(c => catCfgOf_(s._catCfg, c).auto);
  saveUser_(UID, { autoH: anyAuto ? Number(s.autoHour) : -1, autoLast: s._lastAuto || '' });
  if (!anyAuto || hour_(now) !== Number(s.autoHour) || s._lastAuto === today) return;
  patch_('meta/state', { lastAuto: today });            // 먼저 표시해서 두 번 안 보내게
  saveUser_(UID, { autoLast: today });
  const list = query_('items', { where: [['due', 'EQUAL', today]] })
    .filter(i => !i.done && !i.deletedAt && !i.archived && !i.alertAt && catCfgOf_(s._catCfg, i.cat).auto);
  list.forEach(it => {
    notifyItem_(s, it, '📅 오늘 기한: ' + it.text, [it.cat, it.memo ? String(it.memo).slice(0, 80) : ''].filter(Boolean).join(' · '));
    const q = nagTimes_(s, now, now);
    if (q.length) patch_('items/' + it.id, { autoAt: now, sendQ: q, nextAt: q[0] });
  });
  if (list.length) refreshNext_();
}

/* ===== 푸시 (FCM) ===== */

function sendPush_(title, body, tag, link) {
  const p = getDoc_('meta/push');
  const tokens = (p && p.tokens) || [];
  if (!tokens.length) return 0;
  let sent = 0;
  const alive = [];
  tokens.forEach(t => {
    const res = UrlFetchApp.fetch('https://fcm.googleapis.com/v1/projects/' + PROJECT + '/messages:send', {
      method: 'post', contentType: 'application/json', headers: headers_(), muteHttpExceptions: true,
      payload: JSON.stringify({ message: {
        token: t.t,
        notification: { title: title, body: body },
        webpush: {
          notification: { icon: APP_URL + 'icons/icon-192.png', tag: tag || undefined },
          fcm_options: { link: link || APP_URL }
        }
      } })
    });
    const code = res.getResponseCode();
    if (code === 200) { sent++; alive.push(t); return; }
    const txt = res.getContentText();
    if (code === 404 || /UNREGISTERED|registration-token-not-registered|INVALID_ARGUMENT/.test(txt)) {
      console.warn('끊긴 푸시 기기 정리: ' + (t.device || '') + ' ' + txt.slice(0, 120));
      return;
    }
    console.warn('푸시 실패 ' + code + ': ' + txt.slice(0, 200));
    alive.push(t);
  });
  if (alive.length !== tokens.length) patch_('meta/push', { tokens: alive });
  return sent;
}

/* ===== 텔레그램 ===== */

function tgApi_(token, method, payload) {
  const res = UrlFetchApp.fetch('https://api.telegram.org/bot' + token + '/' + method, { method: 'post', payload: payload || {}, muteHttpExceptions: true });
  let body = {};
  try { body = JSON.parse(res.getContentText()); } catch (e) {}
  if (!body.ok) throw new Error(body.description || ('HTTP ' + res.getResponseCode()));
  return body.result;
}
function tgSend_(html) {
  const t = getDoc_('meta/telegram');
  if (!t || t.status !== 'ok' || !t.token || !t.chat) return false;
  tgApi_(t.token, 'sendMessage', { chat_id: t.chat, text: html, parse_mode: 'HTML', disable_web_page_preview: 'true' });
  return true;
}
function tgConnect_() {
  const t = getDoc_('meta/telegram');
  if (!t || !t.token) return;
  try {
    tgApi_(t.token, 'getMe');
    const updates = tgApi_(t.token, 'getUpdates') || [];
    let chat = '';
    updates.forEach(u => { const m = u.message || u.edited_message; if (m && m.chat) chat = String(m.chat.id); });
    if (!chat) throw new Error('봇에게 아무 메시지(예: 안녕)를 먼저 보낸 뒤 다시 연결해 주세요');
    patch_('meta/telegram', { chat: chat, status: 'ok', error: '' });
    tgApi_(t.token, 'sendMessage', { chat_id: chat, text: '✅ 할일 목록과 연결됐어요.' });
  } catch (e) {
    const msg = /Unauthorized/.test(String(e)) ? '토큰이 맞지 않아요' : String(e.message || e);
    patch_('meta/telegram', { status: 'error', error: msg });
  }
}

/* ===== 2) 앱이 맡긴 일 ===== */

function processJobs_() {
  const jobs = query_('jobs', { orderBy: 'at', limit: 25 });
  if (!jobs.length) return 0;
  const s = settings_();
  const started = Date.now();
  let done = 0;
  jobs.forEach(j => {
    if (Date.now() - started > 40000) return;            // 한 번에 너무 오래 걸리면 다음 번에
    try {
      runJob_(j, s);
      del_('jobs/' + j._id);
      done++;
    } catch (e) {
      const tries = (j.tries || 0) + 1;
      console.error('작업 실패 (' + j.type + ', ' + tries + '번째): ' + (e && e.stack || e));
      if (tries >= 3) del_('jobs/' + j._id); else patch_('jobs/' + j._id, { tries: tries });
    }
  });
  return done;
}

function runJob_(j, s) {
  switch (j.type) {
    case 'cal': { const it = getDoc_('items/' + j.id); if (it) syncCal_(it, s); break; }
    case 'calAll': {
      query_('items', { where: [['deletedAt', 'EQUAL', 0]] }).forEach(it => {
        if (!it.due || it.archived) return;
        if (it.done && !it.eventId) return;
        syncCal_(it, s);
      });
      break;
    }
    case 'preview': {
      const it = getDoc_('items/' + j.id); if (!it) break;
      const m = (String(it.text) + ' ' + String(it.memo || '')).match(/https?:\/\/[^\s<>"']+/);
      patch_('items/' + j.id, { preview: m ? preview_(m[0]) : null });
      break;
    }
    case 'upload': moveUpload_(j.pid); break;
    case 'trashPhoto': {
      if (j.driveId) trashFile_(j.driveId);
      else if (j.pid) deleteUpload_(j.pid);
      break;
    }
    case 'purge': {
      (j.driveIds || []).forEach(trashFile_);
      (j.pending || []).forEach(deleteUpload_);
      if (j.eventId) removeEvent_(j.eventId);
      break;
    }
    case 'tgConnect': tgConnect_(); break;
    case 'backup': backupUser_(Date.now()); break;
    case 'test': {
      const c = j.channels || {};
      const title = '🔔 테스트 알림';
      const body = '할일 목록 알림이 잘 와요 (' + Utilities.formatDate(new Date(), TZ, 'HH:mm') + ')';
      if (c.push) sendPush_(title, body, 'test');
      if (c.tg) tgSend_('<b>' + title + '</b>\n' + body);
      if (c.mail) MailApp.sendEmail({ to: userEmail_(), subject: '[할일] 테스트', htmlBody: '<p>' + body + '</p>', name: '할일 목록' });
      break;
    }
    default: console.warn('모르는 작업: ' + j.type);
  }
}

/* ===== 사진: 조각 모아서 드라이브에 저장 ===== */

function photoFolder_() {
  const p = props_();
  const id = p.getProperty('PHOTO_FOLDER');
  if (id) { try { return DriveApp.getFolderById(id); } catch (e) {} }
  const it = DriveApp.getFoldersByName(PHOTO_FOLDER);
  const f = it.hasNext() ? it.next() : DriveApp.createFolder(PHOTO_FOLDER);
  p.setProperty('PHOTO_FOLDER', f.getId());
  return f;
}
function moveUpload_(pid) {
  const up = getDoc_('uploads/' + pid);
  if (!up) return;
  const chunks = query_('chunks', { orderBy: 'i' }, 'uploads/' + pid);
  if (chunks.length < (up.n || 1)) throw new Error('사진 조각이 아직 다 안 올라왔어요 (' + chunks.length + '/' + up.n + ')');
  const b64 = chunks.map(c => c.d).join('');
  const ext = /png/.test(up.mime) ? 'png' : /heic/.test(up.mime) ? 'heic' : 'jpg';
  const name = Utilities.formatDate(new Date(up.at || Date.now()), TZ, 'yyyyMMdd_HHmmss') + '_' + pid + '.' + ext;
  const file = photoFolder_().createFile(Utilities.newBlob(Utilities.base64Decode(b64), up.mime, name));
  const it = getDoc_('items/' + up.itemId);
  const photos = (it && it.photos) || [];
  if (!photos.some(p => p.id === pid)) {
    file.setTrashed(true);       // 그사이 사진이나 항목을 지움
  } else {
    patch_('items/' + up.itemId, { photos: photos.map(p => p.id === pid ? Object.assign({}, p, { status: 'ok', driveId: file.getId() }) : p) });
  }
  deleteUpload_(pid);
}
function deleteUpload_(pid) {
  query_('chunks', {}, 'uploads/' + pid).forEach(c => del_('uploads/' + pid + '/chunks/' + c._id));
  del_('uploads/' + pid);
}
function trashFile_(id) { try { DriveApp.getFileById(id).setTrashed(true); } catch (e) {} }

/* ===== 구글 캘린더 ===== */

function cal_() {
  const p = props_();
  const id = p.getProperty('CAL_ID');
  if (id) { const c = CalendarApp.getCalendarById(id); if (c) return c; }
  const found = CalendarApp.getCalendarsByName(CAL_NAME);
  const cal = found.length ? found[0] : CalendarApp.createCalendar(CAL_NAME);
  p.setProperty('CAL_ID', cal.getId());
  return cal;
}
function syncCal_(it, s) {
  const want = s.calEnabled && it.due && !it.deletedAt;
  if (!want) {
    if (it.eventId) { removeEvent_(it.eventId); patch_('items/' + it.id, { eventId: '' }); }
    return;
  }
  const cal = cal_();
  const title = (it.done ? '✔ ' : '') + '[' + it.cat + '] ' + it.text;
  const date = Utilities.parseDate(it.due, Session.getScriptTimeZone(), 'yyyy-MM-dd');
  let ev = it.eventId ? cal.getEventById(it.eventId) : null;
  if (!ev) {
    ev = cal.createAllDayEvent(title, date, { description: String(it.memo || '') });
    patch_('items/' + it.id, { eventId: ev.getId() });
  } else {
    ev.setTitle(title); ev.setAllDayDate(date); ev.setDescription(String(it.memo || ''));
  }
}
function removeEvent_(evId) {
  try { const ev = cal_().getEventById(evId); if (ev) ev.deleteEvent(); } catch (e) { console.warn('일정 삭제 실패: ' + e); }
}

/* ===== 3) 매일 요약 ===== */

/** 요약 시각을 메모장에 적기 */
function refreshSummary_() {
  const s = settings_();
  const anyAuto = s._cats.some(c => catCfgOf_(s._catCfg, c).auto);
  saveUser_(UID, { sumH: s.mailEnabled ? Number(s.mailHour) : -1, sumLast: s._lastSummary || '',
    autoH: anyAuto ? Number(s.autoHour) : -1, autoLast: s._lastAuto || '' });
}

function maybeSummary_(now) {
  const today = today_(now);
  const s = settings_();
  // 설정이 바뀌었을 수 있으니 Firestore 기준으로 다시 확인
  saveUser_(UID, { sumH: s.mailEnabled ? Number(s.mailHour) : -1, sumLast: s._lastSummary || '' });
  if (!s.mailEnabled || hour_(now) !== Number(s.mailHour) || s._lastSummary === today) return;
  patch_('meta/state', { lastSummary: today });        // 먼저 표시해서 두 번 안 보내게
  saveUser_(UID, { sumLast: today });
  const items = query_('items', { where: [['done', 'EQUAL', false]] }).filter(i => !i.archived && !i.deletedAt);
  const sum = buildSummary_(s, items, today);
  if (!sum) return;
  if (s.chPush) safe_('요약 푸시', () => sendPush_(sum.subject, sum.pushBody, 'summary'));
  if (s.chTg) safe_('요약 텔레그램', () => tgSend_(sum.tg));
  if (s.chMail) safe_('요약 메일', () => MailApp.sendEmail({ to: userEmail_(), subject: sum.subject, htmlBody: sum.html, name: '할일 목록' }));
}

function addDays_(ymd, n) {
  const p = ymd.split('-').map(Number);
  return Utilities.formatDate(new Date(Date.UTC(p[0], p[1] - 1, p[2] + n)), 'UTC', 'yyyy-MM-dd');
}
function dueLabel_(due) {
  const today = today_();
  const md = due.slice(5).replace('-', '/');
  return due < today ? md + ' 지남' : due === today ? '오늘' : due === addDays_(today, 1) ? '내일' : md;
}
function esc_(s) { return String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }
function won_(n) { return String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ',') + '원'; }
function num_(v) { return v === '' || v === null || v === undefined ? null : Number(v); }

function buildSummary_(s, items, today) {
  const soonEnd = addDays_(today, 3);
  const sections = [];
  const byDue = (a, b) => (a.due || '9999').localeCompare(b.due || '9999');
  if (s.mailDue) { const l = items.filter(i => i.due && i.due <= today).sort(byDue); if (l.length) sections.push({ title: '⏰ 오늘 · 지난 기한', items: l }); }
  if (s.mailSoon) { const l = items.filter(i => i.due && i.due > today && i.due <= soonEnd).sort(byDue); if (l.length) sections.push({ title: '📅 3일 안 기한', items: l }); }
  if (s.mailStar) {
    const shown = {}; sections.forEach(sec => sec.items.forEach(i => { shown[i.id] = true; }));
    const l = items.filter(i => i.star && !shown[i.id]).sort(byDue); if (l.length) sections.push({ title: '★ 중요', items: l });
  }
  let shop = null;
  if (s.mailShop) {
    const l = items.filter(i => i.cat === s.mailShopCat).sort((a, b) => (a.order || 0) - (b.order || 0));
    if (l.length) {
      let total = 0;
      const rows = l.map(i => {
        const q = num_(i.qty) === null ? 1 : num_(i.qty);
        const sum = num_(i.price) === null ? 0 : num_(i.price) * q;
        total += sum;
        return { text: i.text, qty: num_(i.qty) === null ? '' : q, sum: sum };
      });
      shop = { cat: s.mailShopCat, rows: rows, total: total };
    }
  }
  if (!sections.length && !shop) return null;
  const count = sections.reduce((n, sec) => n + sec.items.length, 0);
  const md = today.slice(5).replace('-', '/');
  const subject = '[할일] ' + md + ' ' + (count ? '챙길 항목 ' + count + '개' : '장보기 목록');

  const first = [];
  sections.forEach(sec => sec.items.forEach(i => { if (first.length < 4) first.push(i.text); }));
  if (!first.length && shop) shop.rows.slice(0, 4).forEach(r => first.push(r.text));
  const pushBody = first.join(', ') + (count > first.length ? ' 외 ' + (count - first.length) + '개' : '');

  const line = i => {
    let t = '<b>' + esc_(i.text) + '</b> <span style="color:#888">· ' + esc_(i.cat) + '</span>';
    if (i.due) t += ' <span style="color:' + (i.due < today ? '#c0392b' : i.due === today ? '#2f6b4f' : '#555') + '">[' + dueLabel_(i.due) + ']</span>';
    if (i.memo) t += '<br><span style="color:#888;font-size:13px">' + esc_(i.memo) + '</span>';
    return '<li style="margin:4px 0">' + t + '</li>';
  };
  let html = '<div style="font-family:-apple-system,\'Apple SD Gothic Neo\',\'Malgun Gothic\',sans-serif;font-size:15px;color:#222;max-width:520px">'
    + sections.map(sec => '<h3 style="font-size:15px;margin:18px 0 6px">' + sec.title + ' (' + sec.items.length + ')</h3><ul style="padding-left:18px;margin:0">' + sec.items.map(line).join('') + '</ul>').join('');
  if (shop) {
    html += '<h3 style="font-size:15px;margin:18px 0 6px">🛒 ' + esc_(shop.cat) + ' (' + shop.rows.length + '개)</h3><ul style="padding-left:18px;margin:0">'
      + shop.rows.map(r => '<li style="margin:4px 0">' + esc_(r.text) + (r.qty !== '' ? ' ×' + r.qty : '') + (r.sum ? ' <span style="color:#888">' + won_(r.sum) + '</span>' : '') + '</li>').join('')
      + '</ul>' + (shop.total ? '<p style="margin:6px 0 0;color:#555">예상 합계 <b>' + won_(shop.total) + '</b></p>' : '');
  }
  html += '<p style="margin-top:22px"><a href="' + APP_URL + '" style="color:#2f6b4f">할일 목록 열기 →</a></p></div>';

  let tg = '<b>' + esc_(subject) + '</b>';
  sections.forEach(sec => {
    tg += '\n\n<b>' + sec.title + '</b>\n' + sec.items.map(i => '• ' + esc_(i.text) + ' <i>(' + esc_(i.cat) + (i.due ? ', ' + dueLabel_(i.due) : '') + ')</i>').join('\n');
  });
  if (shop) {
    tg += '\n\n<b>🛒 ' + esc_(shop.cat) + '</b>\n' + shop.rows.map(r => '• ' + esc_(r.text) + (r.qty !== '' ? ' ×' + r.qty : '') + (r.sum ? ' ' + won_(r.sum) : '')).join('\n');
    if (shop.total) tg += '\n예상 합계 <b>' + won_(shop.total) + '</b>';
  }
  tg += '\n\n<a href="' + APP_URL + '">할일 목록 열기</a>';
  return { subject: subject, html: html, tg: tg, pushBody: pushBody };
}

/* ===== 4) 30일 지난 휴지통 비우기 (하루 한 번) ===== */

function purgeAll_(now) {
  props_().setProperty('LAST_PURGE', today_(now));
  const limit = now - TRASH_DAYS * 86400000;
  Object.keys(props_().getProperties()).filter(k => k.indexOf('U:') === 0).forEach(k => asUser_(k.slice(2), () => {
    query_('items', { where: [['deletedAt', 'GREATER_THAN', 0], ['deletedAt', 'LESS_THAN', limit]] }).forEach(it => {
      (it.photos || []).forEach(ph => { if (ph.driveId) trashFile_(ph.driveId); else if (ph.id) deleteUpload_(ph.id); });
      if (it.eventId) removeEvent_(it.eventId);
      del_('items/' + it.id);
    });
  }));
}

/* ===== 링크 미리보기 ===== */

function decode_(s) {
  return String(s).replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;|&#x27;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n))).trim();
}
function preview_(url) {
  try {
    if (/^https?:\/\/([\w-]+\.)?(youtube\.com|youtu\.be)\//.test(url)) {
      const r = UrlFetchApp.fetch('https://www.youtube.com/oembed?format=json&url=' + encodeURIComponent(url), { muteHttpExceptions: true });
      if (r.getResponseCode() === 200) {
        const j = JSON.parse(r.getContentText());
        return { u: url, t: String(j.title || '').slice(0, 200), img: j.thumbnail_url || '', site: 'YouTube' + (j.author_name ? ' · ' + j.author_name : '') };
      }
    }
    const r = UrlFetchApp.fetch(url, { muteHttpExceptions: true, followRedirects: true,
      headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36', 'Accept-Language': 'ko,en;q=0.8' } });
    if (r.getResponseCode() >= 400) return null;
    let html = r.getContentText();
    const cs = (html.slice(0, 3000).match(/charset=["']?([\w-]+)/i) || [])[1];
    if (cs && /euc-kr|ks_c_5601|cp949/i.test(cs)) html = r.getContentText('EUC-KR');
    html = html.slice(0, 300000);
    const meta = p => {
      const tag = html.match(new RegExp('<meta[^>]+(?:property|name)=["\']' + p + '["\'][^>]*>', 'i'));
      if (!tag) return '';
      const c = tag[0].match(/content=["']([^"']*)["']/i);
      return c ? decode_(c[1]) : '';
    };
    let t = meta('og:title') || meta('twitter:title');
    if (!t) { const tt = html.match(/<title[^>]*>([^<]*)<\/title>/i); t = tt ? decode_(tt[1]) : ''; }
    let img = meta('og:image') || meta('twitter:image');
    if (img && img.indexOf('//') === 0) img = 'https:' + img;
    else if (img && img.charAt(0) === '/') { const o = url.match(/^https?:\/\/[^\/]+/); img = o ? o[0] + img : ''; }
    const host = (url.match(/^https?:\/\/([^\/]+)/) || [])[1] || '';
    const site = (meta('og:site_name') || host).replace(/^www\./, '');
    if (!t && !img) return null;
    return { u: url, t: t.slice(0, 200), img: img || '', site: site };
  } catch (e) {
    console.warn('미리보기 실패: ' + e);
    return null;
  }
}

/* ===== 시리·단축어로 추가 ===== */

function keyHash_(key) {
  return Utilities.base64EncodeWebSafe(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, 'todo-shortcut:' + key)).slice(0, 32);
}
/** 지금 사용자의 단축어 키 등록 (예전 키는 지움) */
function setShortcutKey_(key) {
  const kh = keyHash_(key);
  const u = getUser_(UID) || {};
  if (u.kh && u.kh !== kh) props_().deleteProperty('K:' + u.kh);
  props_().setProperty('K:' + kh, UID);
  saveUser_(UID, { kh: kh });
}
/** req: { key, text } → { ok, msg } (단축어가 msg 를 읽어줌) */
function shortcutAdd_(req) {
  const uid = props_().getProperty('K:' + keyHash_(String(req.key)));
  if (!uid) return { ok: false, msg: '단축어 키가 맞지 않아요. 앱 설정에서 키를 다시 확인해 주세요.' };
  const text = String(req.text || '').trim();
  if (!text) return { ok: false, msg: '추가할 내용을 못 들었어요.' };
  const lock = LockService.getScriptLock();
  lock.waitLock(25000);
  try {
    return asUser_(uid, () => addQuick_(text));
  } finally {
    lock.releaseLock();
  }
}

/** 말 맨 앞이나 맨 뒤가 카테고리 이름이면 그 카테고리 (띄어쓰기, "에/로" 무시) */
function pickCat_(raw, cats) {
  const n = x => String(x).replace(/\s+/g, '').replace(/(에다가|에다|에|으로|로)$/, '');
  const words = raw.trim().split(/\s+/);
  for (let k = Math.min(2, words.length - 1); k >= 1; k--) {
    const head = n(words.slice(0, k).join('')), tail = n(words.slice(-k).join(''));
    for (let c = 0; c < cats.length; c++) {
      const cn = n(cats[c]);
      if (head === cn) return { cat: cats[c], text: words.slice(k).join(' ') };
      if (tail === cn) return { cat: cats[c], text: words.slice(0, -k).join(' ') };
    }
  }
  return { cat: '', text: raw.trim() };
}

function addQuick_(raw) {
  const s = settings_();
  const cats = s._cats;
  const pc = pickCat_(raw, cats);
  const cat = pc.cat || (cats.indexOf('할거') >= 0 ? '할거' : cats[0]);
  const p = parseQuick_(pc.text);
  const now = Date.now();
  let due = p.due || '', alertAt = null;
  if (p.time) {
    due = p.due || today_(now);
    alertAt = atTime_(due, p.time);
    if (!p.due && alertAt <= now) { due = addDays_(due, 1); alertAt = atTime_(due, p.time); }
    if (alertAt <= now) alertAt = null;
  }
  if (p.repeat && !due) due = today_(now);
  const id = 'i' + now.toString(36) + Math.random().toString(36).slice(2, 8);
  const it = { cat: cat, text: p.text, memo: '', done: false, created: now, doneAt: 0, due: due, alertAt: alertAt,
    star: !!p.star, order: now, qty: p.qty !== undefined ? p.qty : '', price: p.price !== undefined ? p.price : '',
    repeat: p.repeat || '', archived: false, subs: [], photos: [], eventId: '', actual: '', preview: null, deletedAt: 0,
    pre: [], sendQ: alertAt ? [alertAt] : [], nextAt: alertAt, autoAt: null, by: 'shortcut' };
  patch_('items/' + id, it);
  if (alertAt) {
    const u = getUser_(UID) || {};
    if (!u.next || alertAt < u.next) saveUser_(UID, { next: alertAt });
  }
  const url = (p.text.match(/https?:\/\/[^\s<>"']+/) || [])[0];
  if (url) safe_('미리보기', () => patch_('items/' + id, { preview: preview_(url) }));
  if (s.calEnabled && due && catCfgOf_(s._catCfg, cat).due) safe_('캘린더', () => syncCal_(Object.assign({ id: id }, it), s));
  let msg = cat + '에 ' + p.text + ' 추가했어요';
  if (alertAt) msg += '. ' + dueLabel_(due) + ' ' + hm_(alertAt) + '에 알려드릴게요';
  else if (due) msg += '. 기한은 ' + dueLabel_(due);
  return { ok: true, msg: msg, cat: cat, text: p.text, due: due, alertAt: alertAt };
}

/* 앱의 빠른 입력 해석과 같은 규칙 (스크립트 시간대 = 서울) */
const UNITS_ = '개|봉지|봉|병|팩|박스|상자|캔|장|권|켤레|묶음|롤|통|인분|마리|송이|판|단|포기|알|줄|벌|대|잔|봉투|kg|g|L|ml';
const WD_ = ['일', '월', '화', '수', '목', '금', '토'];
function pad2_(n) { return String(n).padStart(2, '0'); }
function ymdLocal_(d) { return d.getFullYear() + '-' + pad2_(d.getMonth() + 1) + '-' + pad2_(d.getDate()); }
function parseYmd_(s) { const p = s.split('-').map(Number); return new Date(p[0], p[1] - 1, p[2]); }
function atTime_(dateStr, time) { const hm = time.split(':').map(Number); const d = parseYmd_(dateStr); d.setHours(hm[0], hm[1], 0, 0); return d.getTime(); }
function parseQuick_(raw) {
  let s = ' ' + raw + ' ';
  const r = {};
  const cut = re => { const m = s.match(re); if (m) s = s.replace(m[0], ' '); return m; };
  const t = today_(), now = parseYmd_(t);
  let m;
  if ((m = cut(/\s(매일|매주|매월|매달|매년)(?=\s)/))) r.repeat = { 매일: 'daily', 매주: 'weekly', 매월: 'monthly', 매달: 'monthly', 매년: 'yearly' }[m[1]];
  if ((m = cut(/\s(!+|중요)(?=\s)/)) || (m = cut(/!(?=\s)/))) r.star = true;
  if ((m = cut(/\s(오전|오후|아침|낮|저녁|밤|새벽)?\s*(\d{1,2})\s*시\s*(?:(\d{1,2})\s*분|(반))?(?=\s)/))) {
    let h = Number(m[2]); const mi = m[4] ? 30 : Number(m[3] || 0); const mer = m[1] || '';
    if (/오후|저녁|밤/.test(mer) && h < 12) h += 12;
    else if (/오전|아침|새벽/.test(mer) && h === 12) h = 0;
    else if ((!mer || mer === '낮') && h >= 1 && h <= 6) h += 12;
    if (h < 24 && mi < 60) r.time = pad2_(h) + ':' + pad2_(mi);
  } else if ((m = cut(/\s(\d{1,2}):(\d{2})(?=\s)/))) {
    const h = Number(m[1]), mi = Number(m[2]);
    if (h < 24 && mi < 60) r.time = pad2_(h) + ':' + pad2_(mi);
  }
  if ((m = cut(/\s(오늘|내일|모레|글피)(?=\s)/))) r.due = addDays_(t, { 오늘: 0, 내일: 1, 모레: 2, 글피: 3 }[m[1]]);
  else if ((m = cut(/\s(\d+)\s*일\s*(후|뒤)(?=\s)/))) r.due = addDays_(t, Number(m[1]));
  else if ((m = cut(/\s(이번\s*주|다음\s*주|담주)?\s*([일월화수목금토])요일(?=\s)/))) {
    const want = WD_.indexOf(m[2]);
    if (m[1] && /다음|담/.test(m[1])) {
      const mon = addDays_(t, -((now.getDay() + 6) % 7) + 7);
      r.due = addDays_(mon, (want + 6) % 7);
    } else {
      r.due = addDays_(t, (want - now.getDay() + 7) % 7);
    }
  } else if ((m = cut(/\s(\d{1,2})\s*[\/.]\s*(\d{1,2})(?=\s)/)) || (m = cut(/\s(\d{1,2})\s*월\s*(\d{1,2})\s*일(?=\s)/))) {
    let d = new Date(now.getFullYear(), Number(m[1]) - 1, Number(m[2]));
    if (ymdLocal_(d) < t) d = new Date(now.getFullYear() + 1, Number(m[1]) - 1, Number(m[2]));
    r.due = ymdLocal_(d);
  } else if ((m = cut(/\s(\d{1,2})\s*일(?=\s)/))) {
    let d = new Date(now.getFullYear(), now.getMonth(), Number(m[1]));
    if (ymdLocal_(d) < t) d = new Date(now.getFullYear(), now.getMonth() + 1, Number(m[1]));
    r.due = ymdLocal_(d);
  }
  if ((m = cut(/\s(\d+(?:\.\d+)?)\s*만\s*원?(?=\s)/))) r.price = Math.round(Number(m[1]) * 10000);
  else if ((m = cut(/\s(\d+(?:\.\d+)?)\s*천\s*원?(?=\s)/))) r.price = Math.round(Number(m[1]) * 1000);
  else if ((m = cut(/\s(\d[\d,]*)\s*원(?=\s)/))) r.price = Number(m[1].replace(/,/g, ''));
  if ((m = cut(/\s[x×*]\s*(\d+)(?=\s)/i)) || (m = cut(new RegExp('\\s(\\d+)\\s*(' + UNITS_ + ')(?=\\s)')))) r.qty = Number(m[1]);
  r.text = s.replace(/\s+/g, ' ').trim();
  if (!r.text) return { text: raw.trim() };
  return r;
}

/* ===== 자동 백업 (구글 시트) ===== */

function backupAll_(now) {
  props_().setProperty('LAST_BACKUP', String(now));
  listUsers_().forEach(u => asUser_(u.uid, () => safe_('백업', () => backupUser_(now))));
}
function backupFolder_() {
  const p = props_();
  const id = p.getProperty('BACKUP_FOLDER');
  if (id) { try { return DriveApp.getFolderById(id); } catch (e) {} }
  const it = DriveApp.getFoldersByName(BACKUP_FOLDER);
  const f = it.hasNext() ? it.next() : DriveApp.createFolder(BACKUP_FOLDER);
  p.setProperty('BACKUP_FOLDER', f.getId());
  return f;
}
function cell_(v) {
  if (v === null || v === undefined) return '';
  if (typeof v === 'string' && /^[=+\-@]/.test(v)) return "'" + v;   // 수식으로 바뀌지 않게
  return v;
}
function when_(ms) { return ms ? Utilities.formatDate(new Date(Number(ms)), TZ, 'yyyy-MM-dd HH:mm') : ''; }
function backupUser_(now) {
  const u = getUser_(UID) || {};
  const st = getDoc_('meta/state') || {};
  const cats = (st.cats && st.cats.length) ? st.cats : DEFAULT_CATS;
  const items = query_('items', {});
  items.sort((a, b) => (cats.indexOf(a.cat) - cats.indexOf(b.cat)) || ((a.order || 0) - (b.order || 0)));
  const who = String(u.email || 'me').split('@')[0];
  const prefix = '할일 백업 ' + who + ' ';
  const ss = SpreadsheetApp.create(prefix + Utilities.formatDate(new Date(now), TZ, 'yyyy-MM-dd HH:mm'));
  const sh = ss.getSheets()[0];
  sh.setName('항목');
  const head = ['카테고리', '내용', '메모', '완료', '기한', '알림 시각', '중요', '수량', '가격', '반복', '체크리스트', '사진(드라이브)', '만든 날', '완료한 날', '휴지통', 'ID', '원본'];
  const rows = items.map(i => {
    const raw = Object.assign({}, i); delete raw._id;
    return [i.cat, i.text, i.memo, i.done ? '완료' : '', i.due, when_(i.alertAt), i.star ? '★' : '', i.qty, i.price, i.repeat,
      (i.subs || []).map(x => (x.d ? '☑ ' : '☐ ') + x.t).join('\n'),
      (i.photos || []).filter(p => p.driveId).map(p => 'https://drive.google.com/file/d/' + p.driveId + '/view').join('\n'),
      when_(i.created), when_(i.doneAt), i.deletedAt ? when_(i.deletedAt) : '', i.id, JSON.stringify(raw)].map(cell_);
  });
  sh.getRange(1, 1, rows.length + 1, head.length).setValues([head].concat(rows));
  sh.setFrozenRows(1);
  const sh2 = ss.insertSheet('카테고리·설정');
  const cfgRows = [['카테고리', '설정(원본)']].concat(cats.map((c, k) => [cell_(c), k === 0 ? JSON.stringify({ cats: cats, catCfg: st.catCfg || {}, settings: st.settings || {} }) : '']));
  sh2.getRange(1, 1, cfgRows.length, 2).setValues(cfgRows);
  const folder = backupFolder_();
  DriveApp.getFileById(ss.getId()).moveTo(folder);
  patch_('meta/state', { backup: { at: now, url: ss.getUrl(), n: items.length } });
  // 오래된 백업 정리 (사람마다 최근 BACKUP_KEEP 개)
  const files = [];
  const fit = folder.getFiles();
  while (fit.hasNext()) { const f = fit.next(); if (f.getName().indexOf(prefix) === 0) files.push(f); }
  files.sort((a, b) => b.getDateCreated().getTime() - a.getDateCreated().getTime());
  files.slice(BACKUP_KEEP).forEach(f => { try { f.setTrashed(true); } catch (e) {} });
  return ss.getUrl();
}
