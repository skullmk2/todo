/*
 * 할일 앱 ↔ Firebase 연결층
 * - 화면 코드(index.html 안 일반 스크립트)는 window.FB 로만 Firebase 를 씀
 * - 데이터는 사람별 칸에: users/{uid}/ 아래 items(항목), meta/state(카테고리·설정), meta/push(푸시 토큰), meta/telegram,
 *   jobs(작업 담당에게 맡기는 일), uploads(사진 원본 조각)
 * - 공용: config/app (작업 담당 웹앱 주소), config/access (쓸 수 있는 계정, Apps Script 가 씀)
 * - 작업을 맡기거나 알림 시각을 넣으면 작업 담당 웹앱에 바로 알려서 즉시 처리
 */
import { initializeApp } from 'firebase/app';
import { getAuth, onAuthStateChanged, signInWithEmailAndPassword, signOut, sendPasswordResetEmail } from 'firebase/auth';
import {
  initializeFirestore, persistentLocalCache, persistentMultipleTabManager,
  collection, doc, onSnapshot, setDoc, updateDoc, deleteDoc, addDoc, writeBatch, getDoc, deleteField
} from 'firebase/firestore';
import { getMessaging, getToken, onMessage, isSupported } from 'firebase/messaging';
import { firebaseConfig, VAPID_KEY } from './config.js';

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
let db;
try {
  db = initializeFirestore(app, { localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }) });
} catch (e) {
  db = initializeFirestore(app, {});
}

let uid = '';
const userRef = () => doc(db, 'users', uid);
const itemsCol = () => collection(db, 'users', uid, 'items');
const itemRef = id => doc(db, 'users', uid, 'items', id);
const stateRef = () => doc(db, 'users', uid, 'meta', 'state');
const pushRef = () => doc(db, 'users', uid, 'meta', 'push');
const tgRef = () => doc(db, 'users', uid, 'meta', 'telegram');
const jobsCol = () => collection(db, 'users', uid, 'jobs');
const uploadRef = (pid, ...rest) => doc(db, 'users', uid, 'uploads', pid, ...rest);
const appCfgRef = () => doc(db, 'config', 'app');
const shortcutRef = () => doc(db, 'users', uid, 'meta', 'shortcut');

/* 화면이 들고 있는 최신 상태 (영구 삭제 시 사진·일정 정보 찾을 때 씀) */
const cache = { items: new Map(), state: null };
let unsubs = [];

const ITEM_DEFAULTS = {
  cat: '', text: '', memo: '', done: false, created: 0, doneAt: 0, due: '', alertAt: null, star: false, order: 0,
  qty: '', price: '', repeat: '', archived: false, subs: [], photos: [], eventId: '', actual: '', preview: null, deletedAt: 0,
  pre: [], sendQ: [], nextAt: null
};

/**
 * 알림 보낼 시각 목록 계산
 *  alertAt: 사용자가 정한 알림 시각, pre: 미리 알림(분 전) 목록
 *  → sendQ: 앞으로 보낼 시각들(오름차순), nextAt: 가장 가까운 것 (작업 담당이 이걸로 찾음)
 */
function sched(alertAt, pre) {
  if (!alertAt) return { sendQ: [], nextAt: null };
  const now = Date.now();
  const q = (pre || []).map(m => alertAt - m * 60000).concat([alertAt])
    .filter((t, i, a) => t > now && a.indexOf(t) === i).sort((a, b) => a - b);
  return { sendQ: q, nextAt: q.length ? q[0] : null };
}
/** 알림 관련 필드가 바뀌면 보낼 시각도 다시 계산해서 fields 에 넣음 */
function withSched(id, fields) {
  if (!('alertAt' in fields) && !('pre' in fields)) return fields;
  const base = cache.items.get(id) || {};
  const at = 'alertAt' in fields ? fields.alertAt : base.alertAt;
  const pre = 'pre' in fields ? fields.pre : base.pre;
  return Object.assign(fields, sched(at, pre), { autoAt: null });
}
const CAL_FIELDS = ['cat', 'text', 'memo', 'done', 'due', 'deletedAt'];

function clean(o) {
  const out = {};
  Object.keys(o).forEach(k => { if (o[k] !== undefined) out[k] = o[k]; });
  return out;
}
function job(type, payload) {
  const p = addDoc(jobsCol(), Object.assign({ type, at: Date.now() }, payload || {}));
  p.then(() => notify({}), () => {});
  return p;
}
/** 저장이 서버에 반영된 뒤 알림 시각을 작업 담당에게 알려줌 */
function withAlerts(p, list) {
  const ats = list.map(x => x && x.nextAt).filter(t => typeof t === 'number' && t > 0);
  if (ats.length) p.then(() => notify({ at: ats }), () => {});
  return p;
}

/* ---------- 작업 담당(Apps Script 웹앱)에 바로 알리기 ---------- */
let workerUrl = '';
let pend = null, pendTimer = null, needRetry = false, onWorker = null;
const workerState = { url: '', ok: null, error: '', at: 0 };
function emitWorker() { if (onWorker) onWorker(Object.assign({}, workerState)); }
function notify(req) {
  if (!pend) pend = { at: [], settings: false, resync: false };
  if (req.at) pend.at = pend.at.concat(req.at);
  if (req.settings) pend.settings = true;
  if (req.resync) pend.resync = true;
  if (req.shortcutKey !== undefined) pend.shortcutKey = req.shortcutKey;
  clearTimeout(pendTimer);
  pendTimer = setTimeout(flush, 400);
}
async function flush() {
  if (!pend) return;
  if (!workerUrl || !auth.currentUser) { needRetry = true; return; }
  const req = pend; pend = null;
  try {
    const idToken = await auth.currentUser.getIdToken();
    // text/plain 으로 보내야 브라우저가 사전 확인(CORS preflight) 없이 바로 보냄
    const res = await fetch(workerUrl, { method: 'POST', body: JSON.stringify(Object.assign({ idToken }, req)), headers: { 'Content-Type': 'text/plain;charset=utf-8' } });
    const out = await res.json();
    if (!out.ok) throw new Error(out.error || '작업 담당 오류');
    needRetry = false;
    Object.assign(workerState, { ok: true, error: '', at: Date.now() });
  } catch (e) {
    // 다시 보낼 때 빠지지 않게 되돌려 둠
    pend = pend ? Object.assign({}, req, pend, { at: req.at.concat(pend.at), settings: req.settings || pend.settings, resync: req.resync || pend.resync }) : req;
    needRetry = true;
    Object.assign(workerState, { ok: false, error: String((e && e.message) || e), at: Date.now() });
  }
  emitWorker();
}
function retryNotify() { if (needRetry || pend) { notify({ resync: true }); } }
window.addEventListener('online', retryNotify);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') retryNotify(); });

/** 캘린더를 켰거나 이미 일정이 있는 항목만 캘린더 작업을 맡김 */
function calJob(id) {
  const on = cache.state && cache.state.settings && cache.state.settings.calEnabled;
  const it = cache.items.get(id);
  if (!on && !(it && it.eventId)) return Promise.resolve();
  return job('cal', { id });
}

/* ---------- 로그인 ---------- */
function onAuth(cb) { return onAuthStateChanged(auth, u => { uid = u ? u.uid : ''; cb(u); }); }
function login(email, pw) { return signInWithEmailAndPassword(auth, email, pw); }
function logout() { stopListening(); return signOut(auth); }
function resetPassword(email) { return sendPasswordResetEmail(auth, email); }

/* ---------- 실시간 동기화 ---------- */
function startListening(h) {
  stopListening();
  let migrated = false;
  unsubs.push(onSnapshot(itemsCol(), { includeMetadataChanges: true }, snap => {
    cache.items.clear();
    const list = [];
    snap.forEach(d => {
      const it = Object.assign({}, ITEM_DEFAULTS, d.data(), { id: d.id });
      cache.items.set(d.id, it);
      list.push(it);
    });
    h.onItems(list, { pending: snap.metadata.hasPendingWrites, fromCache: snap.metadata.fromCache });
    // 예전 버전에서 넣은 알림(보낼 시각 목록이 없는 것)은 한 번 다시 계산
    if (!migrated && !snap.metadata.fromCache) {
      migrated = true;
      list.filter(i => i.alertAt > Date.now() && !(i.sendQ && i.sendQ.length)).forEach(i => api.updateItem(i.id, { alertAt: i.alertAt }));
    }
  }, e => h.onError && h.onError(e)));
  unsubs.push(onSnapshot(stateRef(), snap => {
    const s = snap.exists() ? snap.data() : null;
    cache.state = s;
    h.onState(s);
  }, e => h.onError && h.onError(e)));
  unsubs.push(onSnapshot(tgRef(), snap => { h.onTelegram && h.onTelegram(snap.exists() ? snap.data() : null); }, () => {}));
  unsubs.push(onSnapshot(pushRef(), snap => { h.onPush && h.onPush(snap.exists() ? snap.data() : null); }, () => {}));
  onWorker = h.onWorker || null;
  unsubs.push(onSnapshot(shortcutRef(), snap => { h.onShortcut && h.onShortcut(snap.exists() ? snap.data() : null); }, () => {}));
  unsubs.push(onSnapshot(appCfgRef(), snap => {
    const url = (snap.exists() && snap.data().workerUrl) || '';
    const changed = url !== workerUrl;
    workerUrl = url; workerState.url = url;
    if (!url) { workerState.ok = null; workerState.error = ''; }
    emitWorker();
    if (url && changed) notify({ resync: true, settings: true });   // 주소가 생기거나 바뀌면 바로 인사 + 밀린 일 처리
  }, () => {}));
}
function stopListening() { unsubs.forEach(u => { try { u(); } catch (e) {} }); unsubs = []; workerUrl = ''; pend = null; }

/* ---------- 상태(카테고리·설정) ---------- */
function saveState(patch) { return setDoc(stateRef(), patch, { merge: true }); }

/* ---------- 항목 ---------- */
function newItemData(it) {
  const d = Object.assign({}, ITEM_DEFAULTS, clean(it));
  delete d.id;
  d.created = it.created || Date.now();
  Object.assign(d, sched(d.alertAt, d.pre), { autoAt: null });
  return d;
}

const api = {
  addItem(it) {
    const d = newItemData(it);
    const p = withAlerts(setDoc(itemRef(it.id), d), [d]);
    if (it.due) calJob(it.id);
    return p;
  },
  addItems(list) {
    const b = writeBatch(db);
    const ds = list.map(it => newItemData(it));
    list.forEach((it, k) => b.set(itemRef(it.id), ds[k]));
    const p = withAlerts(b.commit(), ds);
    list.filter(it => it.due).forEach(it => calJob(it.id));
    return p;
  },
  updateItem(id, fields) {
    const f = clean(Object.assign({}, fields));
    if (f.done === true && !f.doneAt) f.doneAt = Date.now();
    if (f.done === false) { f.doneAt = 0; if (f.actual === undefined) f.actual = ''; }
    delete f.id;
    withSched(id, f);
    const p = withAlerts(updateDoc(itemRef(id), f), [f]);
    if (Object.keys(f).some(k => CAL_FIELDS.indexOf(k) >= 0)) calJob(id);
    return p;
  },
  updateItems(ids, fields) {
    const b = writeBatch(db);
    const fs = ids.map(id => withSched(id, clean(Object.assign({}, fields))));
    ids.forEach((id, k) => b.update(itemRef(id), fs[k]));
    return withAlerts(b.commit(), fs);
  },
  /** 삭제 = 휴지통 (30일 뒤 작업 담당이 영구 삭제) */
  deleteItem(id) {
    const p = updateDoc(itemRef(id), { deletedAt: Date.now() });
    calJob(id);
    return p;
  },
  restoreDeleted(id, cat) {
    const f = { deletedAt: 0 };
    if (cat) f.cat = cat;
    const p = withAlerts(updateDoc(itemRef(id), f), [cache.items.get(id)]);
    calJob(id);
    return p;
  },
  restoreItem(it) {
    const d = newItemData(it);
    d.done = !!it.done; d.doneAt = it.doneAt || 0; d.archived = !!it.archived; d.deletedAt = 0;
    d.photos = it.photos || []; d.actual = it.actual === undefined ? '' : it.actual; d.preview = it.preview || null;
    d.eventId = it.eventId || '';
    Object.assign(d, sched(d.alertAt, d.pre));
    const p = withAlerts(setDoc(itemRef(it.id), d), [d]);
    calJob(it.id);
    return p;
  },
  /** 영구 삭제: 드라이브 사진·캘린더 일정 정리는 작업 담당에게 */
  purgeItem(id) {
    const it = cache.items.get(id);
    if (it) {
      const driveIds = (it.photos || []).map(p => p.driveId).filter(Boolean);
      const pending = (it.photos || []).filter(p => !p.driveId).map(p => p.id);
      if (driveIds.length || pending.length || it.eventId) job('purge', { driveIds, pending, eventId: it.eventId || '' });
    }
    return deleteDoc(itemRef(id));
  },
  emptyTrash() {
    const ids = [...cache.items.values()].filter(i => i.deletedAt).map(i => i.id);
    return Promise.all(ids.map(id => api.purgeItem(id)));
  },
  reorderItems(ids) {
    const b = writeBatch(db);
    ids.forEach((id, i) => b.update(itemRef(id), { order: i }));
    return b.commit();
  },
  archiveDone(cat) {
    const b = writeBatch(db);
    [...cache.items.values()].filter(i => i.cat === cat && i.done && !i.archived && !i.deletedAt)
      .forEach(i => b.update(itemRef(i.id), { archived: true }));
    return b.commit();
  },

  /* --- 카테고리 --- */
  addCategory(name) {
    const cats = ((cache.state && cache.state.cats) || []).slice();
    if (cats.indexOf(name) < 0) cats.push(name);
    return saveState({ cats });
  },
  renameCategory(oldName, newName) {
    const st = cache.state || {};
    const cats = (st.cats || []).map(c => c === oldName ? newName : c);
    const patch = { cats };
    if (st.catCfg && st.catCfg[oldName]) {
      const cfg = Object.assign({}, st.catCfg); cfg[newName] = cfg[oldName]; delete cfg[oldName]; patch.catCfg = cfg;
    }
    if (st.settings && st.settings.mailShopCat === oldName) patch.settings = Object.assign({}, st.settings, { mailShopCat: newName });
    const b = writeBatch(db);
    const changed = [...cache.items.values()].filter(i => i.cat === oldName);
    changed.forEach(i => b.update(itemRef(i.id), { cat: newName }));
    b.set(stateRef(), patch, { merge: true });
    const p = b.commit();
    changed.filter(i => i.eventId).forEach(i => calJob(i.id));
    return p;
  },
  /** 카테고리 삭제: 안의 항목은 휴지통으로 */
  deleteCategory(name) {
    const cats = ((cache.state && cache.state.cats) || []).filter(c => c !== name);
    const b = writeBatch(db);
    const now = Date.now();
    const moved = [...cache.items.values()].filter(i => i.cat === name && !i.deletedAt);
    moved.forEach(i => b.update(itemRef(i.id), { deletedAt: now }));
    const st = cache.state || {};
    const patch = { cats };
    if (st.catCfg && st.catCfg[name]) { const cfg = Object.assign({}, st.catCfg); delete cfg[name]; patch.catCfg = cfg; }
    b.set(stateRef(), patch, { merge: true });
    const p = b.commit();
    moved.filter(i => i.eventId).forEach(i => calJob(i.id));
    return p;
  },
  reorderCategories(order) { return saveState({ cats: order }); },
  /** 카테고리별 칸·자동 알림 설정 (통째로 저장) */
  saveCatCfg(cfg) {
    return updateDoc(stateRef(), { catCfg: cfg }).then(() => notify({ settings: true }));
  },

  /* --- 설정 --- */
  saveSettings(s) {
    const before = (cache.state && cache.state.settings) || {};
    const p = saveState({ settings: s });
    p.then(() => notify({ settings: true }), () => {});
    if (s.calEnabled && !before.calEnabled) job('calAll');
    return p.then(() => s);
  },
  saveWorkerUrl(url) { return setDoc(appCfgRef(), { workerUrl: url, at: Date.now() }, { merge: true }); },
  pingWorker() { notify({ resync: true }); return Promise.resolve(); },
  /** 시리·단축어용 키 새로 만들기 (예전 키는 더 이상 안 됨) */
  async makeShortcutKey() {
    const a = new Uint8Array(24); crypto.getRandomValues(a);
    const abc = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
    const key = Array.from(a, x => abc[x % abc.length]).join('');
    await setDoc(shortcutRef(), { key, at: Date.now() });
    notify({ shortcutKey: key });
    return key;
  },
  backupNow() { return job('backup'); },
  sendTest(channels) { return job('test', { channels }); },

  /* --- 텔레그램 (토큰 저장 → 작업 담당이 1분 안에 연결 확인) --- */
  tgConnect(token) {
    return setDoc(tgRef(), { token, chat: '', status: 'pending', error: '', at: Date.now() }).then(() => job('tgConnect'));
  },
  tgDisconnect() { return deleteDoc(tgRef()); },

  /* --- 링크 미리보기 --- */
  fetchPreview(id) { return job('preview', { id }); },

  /* --- 사진: 원본을 조각내 올려두면 작업 담당이 드라이브로 옮김 --- */
  async uploadPhoto(itemId, dataUrl, thumb) {
    const m = /^data:([^;]+);base64,(.+)$/.exec(dataUrl);
    if (!m) throw new Error('사진 형식이 올바르지 않아요');
    const pid = 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
    const CHUNK = 900000;
    const data = m[2];
    const n = Math.ceil(data.length / CHUNK);
    for (let i = 0; i < n; i++) {
      // 각 조각은 따로 저장 (문서 하나 1MB 제한)
      await setDoc(uploadRef(pid, 'chunks', String(i).padStart(3, '0')), { i, d: data.slice(i * CHUNK, (i + 1) * CHUNK) });
    }
    await setDoc(uploadRef(pid), { itemId, mime: m[1], n, at: Date.now() });
    const it = cache.items.get(itemId);
    const photos = ((it && it.photos) || []).concat([{ id: pid, thumb, status: 'pending', driveId: '' }]);
    await updateDoc(itemRef(itemId), { photos });
    await job('upload', { pid });
    return pid;
  },
  deletePhoto(itemId, pid) {
    const it = cache.items.get(itemId);
    const ph = it && (it.photos || []).find(p => p.id === pid);
    const photos = ((it && it.photos) || []).filter(p => p.id !== pid);
    const p = updateDoc(itemRef(itemId), { photos });
    job('trashPhoto', { pid, driveId: (ph && ph.driveId) || '' });
    return p;
  }
};

/* ---------- 처음 쓰는 경우 기본값 만들기 ---------- */
async function ensureState(defaults) {
  const email = (auth.currentUser && auth.currentUser.email) || '';
  await setDoc(userRef(), { email, at: Date.now() }, { merge: true }).catch(() => {});
  const s = await getDoc(stateRef()).catch(() => null);
  if (!s || !s.exists()) await setDoc(stateRef(), defaults, { merge: true });
  notify({ resync: true, settings: true });
}

/* ---------- 푸시 ---------- */
let swReg = null;
async function registerSW() {
  if (!('serviceWorker' in navigator)) return null;
  try { swReg = await navigator.serviceWorker.register('./firebase-messaging-sw.js', { scope: './' }); } catch (e) { swReg = null; }
  return swReg;
}
function isStandalone() {
  return window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
}
function isIOS() { return /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1); }
async function pushStatus() {
  const supported = await isSupported().catch(() => false);
  if (!supported || !('Notification' in window)) {
    return { state: isIOS() && !isStandalone() ? 'needHome' : 'unsupported' };
  }
  return { state: Notification.permission }; // default | granted | denied
}
let pushDoc = null;
async function enablePush() {
  const st = await pushStatus();
  if (st.state === 'needHome' || st.state === 'unsupported') return st;
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') return { state: perm };
  const reg = swReg || await registerSW();
  const messaging = getMessaging(app);
  const token = await getToken(messaging, { vapidKey: VAPID_KEY, serviceWorkerRegistration: reg });
  const cur = await getDoc(pushRef()).catch(() => null);
  const tokens = (cur && cur.exists() && cur.data().tokens) || [];
  const ua = navigator.userAgent;
  const device = /iPhone|iPad/.test(ua) ? '아이폰' : /Android/.test(ua) ? '안드로이드' : /Mac/.test(ua) ? '맥' : /Windows/.test(ua) ? 'PC' : '기기';
  const next = tokens.filter(t => t.t !== token).concat([{ t: token, device, at: Date.now() }]);
  await setDoc(pushRef(), { tokens: next }, { merge: true });
  localStorage.setItem('todo_push_token', token);
  return { state: 'granted', token };
}
async function disablePushHere() {
  const token = localStorage.getItem('todo_push_token');
  if (!token) return;
  const cur = await getDoc(pushRef()).catch(() => null);
  const tokens = (cur && cur.exists() && cur.data().tokens) || [];
  await setDoc(pushRef(), { tokens: tokens.filter(t => t.t !== token) }, { merge: true });
  localStorage.removeItem('todo_push_token');
}
function hasPushHere() { return !!localStorage.getItem('todo_push_token'); }
async function onForegroundPush(cb) {
  if (!(await isSupported().catch(() => false))) return;
  try { onMessage(getMessaging(app), cb); } catch (e) {}
}

registerSW();

window.FB = {
  onAuth, login, logout, resetPassword, startListening, stopListening, ensureState, saveState, api,
  pushStatus, enablePush, disablePushHere, hasPushHere, onForegroundPush, isStandalone, isIOS,
  currentEmail: () => (auth.currentUser && auth.currentUser.email) || '',
  workerStatus: () => Object.assign({}, workerState)
};
window.dispatchEvent(new Event('fb-ready'));
