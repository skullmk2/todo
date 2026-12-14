let cats = ['할거', '볼거', '살거'];
const CACHE_KEY = 'todo_ui_v1';
const DEFAULT_CATS = ['할거', '볼거', '살거'];
const REPEAT_LABEL = { daily: '매일', weekly: '매주', monthly: '매월', yearly: '매년' };
let items = [];
let settings = null, myEmail = '';
let cur = '할거';
let showDone = false;
let editingId = null;
let expScope = 'cur';
let sortMode = 'manual';
const ALL = '__all__';        // 전체 탭
let allView = 'cat';          // 전체 탭 보기: cat(카테고리별) | due(기한순)
let addCat = '';              // 전체 탭에서 추가할 카테고리
let collapsed = {};           // 전체 탭에서 접은 카테고리
const expanded = {};          // 체크리스트 펼친 항목
let loaded = false;           // Firestore 첫 데이터 받았는지
let tgState = null, pushState = null, workerState = { url: '', ok: null, error: '' };
let catCfg = {};              // 카테고리별 칸·자동 알림 설정
let scState = null, backupState = null;
let openOnLoad = '';          // 푸시를 눌러 열었을 때 바로 열 항목
const PRE_OPTS = [[5, '5분'], [10, '10분'], [30, '30분'], [60, '1시간'], [180, '3시간'], [1440, '1일']];
const CAT_FIELDS = [['due', '기한·알림·반복'], ['price', '가격·수량'], ['subs', '체크리스트'], ['photo', '사진'], ['auto', '📅 자동 알림']];
/** 카테고리별 설정 (작업 담당의 catCfgOf_ 와 같은 기본값) */
function catCfgOf(name) {
  const d = { price: name === '살거', due: true, subs: true, photo: true, auto: name !== '볼거' };
  return Object.assign(d, catCfg[name] || {});
}

/* ---------- 유틸 ---------- */
const $ = id => document.getElementById(id);
function esc(s) { return String(s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }
function linkify(s) {
  return esc(s).replace(/https?:\/\/[^\s<]+/g, u => `<a href="${u}" target="_blank" rel="noopener" onclick="event.stopPropagation()">${u.length > 40 ? u.slice(0, 40) + '…' : u}</a>`);
}
function uid() { return 'i' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8); }
function toast(msg) { const t = $('toast'); t.textContent = msg; t.classList.add('show'); clearTimeout(t._h); t._h = setTimeout(() => t.classList.remove('show'), 2200); }
function won(n) { return Math.round(n).toLocaleString('ko-KR') + '원'; }
function num(v) { return v === '' || v === null || v === undefined || isNaN(Number(v)) ? '' : Number(v); }
function has(v) { return v !== '' && v !== undefined && v !== null; }
function lineTotal(i) { return !has(i.price) ? 0 : i.price * (has(i.qty) ? i.qty : 1); }
function clone(o) { return JSON.parse(JSON.stringify(o)); }
function norm(i) {
  i.subs = i.subs || []; i.photos = (i.photos || []).filter(p => p && typeof p === 'object');
  if (i.actual === undefined) i.actual = ''; i.preview = i.preview || null; i.deletedAt = i.deletedAt || 0;
  if (!i.alertAt) i.alertAt = null; if (i.qty === undefined) i.qty = ''; if (i.price === undefined) i.price = '';
  i.pre = Array.isArray(i.pre) ? i.pre : [];
  return i;
}
/* 알림 시각 (ms) ↔ 화면 */
function pad2(n) { return String(n).padStart(2, '0'); }
function hhmm(ms) { const d = new Date(ms); return pad2(d.getHours()) + ':' + pad2(d.getMinutes()); }
function toLocalInput(ms) { if (!ms) return ''; const d = new Date(ms); return ymd(d) + 'T' + hhmm(ms); }
function fromLocalInput(v) { if (!v) return null; const t = new Date(v).getTime(); return isNaN(t) ? null : t; }
function alertLabel(ms) {
  const d = ymd(new Date(ms)), diff = diffDays(d);
  const day = diff === 0 ? '오늘' : diff === 1 ? '내일' : diff === -1 ? '어제' : md(d);
  return `${day} ${hhmm(ms)}`;
}
function atTime(dateStr, time) { const [h, m] = time.split(':').map(Number); const d = parseYmd(dateStr); d.setHours(h, m, 0, 0); return d.getTime(); }
function alive(i) { return !i.deletedAt; }
function firstUrl(i) { const m = (i.text + ' ' + (i.memo || '')).match(/https?:\/\/[^\s<>"']+/); return m ? m[0] : ''; }

/* 날짜 (기기 시간 기준, yyyy-MM-dd 문자열) */
function ymd(d) { return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }
function today() { return ymd(new Date()); }
function parseYmd(s) { const p = s.split('-').map(Number); return new Date(p[0], p[1] - 1, p[2]); }
function addDays(s, n) { const d = parseYmd(s); d.setDate(d.getDate() + n); return ymd(d); }
function diffDays(s) { return Math.round((parseYmd(s) - parseYmd(today())) / 86400000); }
function md(s) { const p = s.split('-'); return Number(p[1]) + '/' + Number(p[2]); }
const WD = ['일', '월', '화', '수', '목', '금', '토'];
function dueLabel(due) {
  const d = diffDays(due);
  if (d === 0) return '오늘'; if (d === 1) return '내일'; if (d === 2) return '모레';
  return `${md(due)}(${WD[parseYmd(due).getDay()]})`;
}
function dueChip(due) {
  if (!due) return '';
  const d = diffDays(due);
  if (d < 0) return `<span class="chip over">${md(due)} 지남</span>`;
  if (d === 0) return `<span class="chip today">오늘</span>`;
  if (d === 1) return `<span class="chip">내일</span>`;
  if (d <= 7) return `<span class="chip">D-${d}</span>`;
  return `<span class="chip">${md(due)}</span>`;
}
function stepDate(s, rep) {
  const d = parseYmd(s);
  if (rep === 'daily') d.setDate(d.getDate() + 1);
  else if (rep === 'weekly') d.setDate(d.getDate() + 7);
  else if (rep === 'monthly') { const day = d.getDate(); d.setDate(1); d.setMonth(d.getMonth() + 1); d.setDate(Math.min(day, new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate())); }
  else if (rep === 'yearly') d.setFullYear(d.getFullYear() + 1);
  return ymd(d);
}
function nextDue(it) {
  let n = stepDate(it.due || today(), it.repeat);
  let guard = 0;
  while (n <= today() && guard++ < 1000) n = stepDate(n, it.repeat);
  return n;
}

/* ---------- 빠른 입력 해석 ---------- */
const UNITS = '개|봉지|봉|병|팩|박스|상자|캔|장|권|켤레|묶음|롤|통|인분|마리|송이|판|단|포기|알|줄|벌|대|잔|봉투|kg|g|L|ml';
function parseQuick(raw, ignore) {
  ignore = ignore || {};
  let s = ' ' + raw + ' ';
  const r = {};
  const cut = re => { const m = s.match(re); if (m) s = s.replace(m[0], ' '); return m; };
  const t = today(), now = parseYmd(t);
  let m;
  // 반복
  if ((m = cut(/\s(매일|매주|매월|매달|매년)(?=\s)/))) r.repeat = { 매일: 'daily', 매주: 'weekly', 매월: 'monthly', 매달: 'monthly', 매년: 'yearly' }[m[1]];
  // 중요
  if ((m = cut(/\s(!+|중요)(?=\s)/)) || (m = cut(/!(?=\s)/))) r.star = true;
  // 시각 (알림): 3시, 오후 3시 30분, 3시 반, 15:30
  if ((m = cut(/\s(오전|오후|아침|낮|저녁|밤|새벽)?\s*(\d{1,2})\s*시\s*(?:(\d{1,2})\s*분|(반))?(?=\s)/))) {
    let h = Number(m[2]); const mi = m[4] ? 30 : Number(m[3] || 0); const mer = m[1] || '';
    if (/오후|저녁|밤/.test(mer) && h < 12) h += 12;
    else if (/오전|아침|새벽/.test(mer) && h === 12) h = 0;
    else if ((!mer || mer === '낮') && h >= 1 && h <= 6) h += 12;   // 시간대 없이 1~6시는 오후로
    if (h < 24 && mi < 60) r.time = pad2(h) + ':' + pad2(mi);
  } else if ((m = cut(/\s(\d{1,2}):(\d{2})(?=\s)/))) {
    const h = Number(m[1]), mi = Number(m[2]);
    if (h < 24 && mi < 60) r.time = pad2(h) + ':' + pad2(mi);
  }
  // 날짜
  if ((m = cut(/\s(오늘|내일|모레|글피)(?=\s)/))) r.due = addDays(t, { 오늘: 0, 내일: 1, 모레: 2, 글피: 3 }[m[1]]);
  else if ((m = cut(/\s(\d+)\s*일\s*(후|뒤)(?=\s)/))) r.due = addDays(t, Number(m[1]));
  else if ((m = cut(/\s(이번\s*주|다음\s*주|담주)?\s*([일월화수목금토])요일(?=\s)/))) {
    const want = WD.indexOf(m[2]);
    if (m[1] && /다음|담/.test(m[1])) {
      const mon = addDays(t, -((now.getDay() + 6) % 7) + 7);       // 다음 주 월요일
      r.due = addDays(mon, (want + 6) % 7);
    } else {
      r.due = addDays(t, (want - now.getDay() + 7) % 7);           // 오늘 포함 가장 가까운 그 요일
    }
  } else if ((m = cut(/\s(\d{1,2})\s*[\/.]\s*(\d{1,2})(?=\s)/)) || (m = cut(/\s(\d{1,2})\s*월\s*(\d{1,2})\s*일(?=\s)/))) {
    let d = new Date(now.getFullYear(), Number(m[1]) - 1, Number(m[2]));
    if (ymd(d) < t) d = new Date(now.getFullYear() + 1, Number(m[1]) - 1, Number(m[2]));
    r.due = ymd(d);
  } else if ((m = cut(/\s(\d{1,2})\s*일(?=\s)/))) {
    let d = new Date(now.getFullYear(), now.getMonth(), Number(m[1]));
    if (ymd(d) < t) d = new Date(now.getFullYear(), now.getMonth() + 1, Number(m[1]));
    r.due = ymd(d);
  }
  // 가격
  if ((m = cut(/\s(\d+(?:\.\d+)?)\s*만\s*원?(?=\s)/))) r.price = Math.round(Number(m[1]) * 10000);
  else if ((m = cut(/\s(\d+(?:\.\d+)?)\s*천\s*원?(?=\s)/))) r.price = Math.round(Number(m[1]) * 1000);
  else if ((m = cut(/\s(\d[\d,]*)\s*원(?=\s)/))) r.price = Number(m[1].replace(/,/g, ''));
  // 수량
  if ((m = cut(/\s[x×*]\s*(\d+)(?=\s)/i)) || (m = cut(new RegExp('\\s(\\d+)\\s*(' + UNITS + ')(?=\\s)')))) r.qty = Number(m[1]);

  r.text = s.replace(/\s+/g, ' ').trim();
  if (!r.text) { return { text: raw.trim() }; }
  Object.keys(ignore).forEach(k => { if (ignore[k]) delete r[k]; });
  if (ignore._any) return { text: raw.trim() };
  // 무시한 항목이 있으면 그 부분은 글자로 남겨야 하므로 다시 해석
  if (Object.keys(ignore).some(k => ignore[k])) return reparseKeeping(raw, ignore);
  return r;
}
/** 무시한 항목은 원문에 남기고 나머지만 해석 */
function reparseKeeping(raw, ignore) {
  const full = parseQuick(raw);
  const r = { text: raw.trim() };
  ['repeat', 'star', 'time', 'due', 'price', 'qty'].forEach(k => { if (!ignore[k] && full[k] !== undefined) r[k] = full[k]; });
  // 원문에서 적용한 항목에 해당하는 글자만 지우기 위해 한 번 더 해석: 무시하지 않은 것만 잘라낸 결과를 계산
  let s = ' ' + raw + ' ';
  const pats = {
    repeat: /\s(매일|매주|매월|매달|매년)(?=\s)/, star: /\s(!+|중요)(?=\s)|!(?=\s)/,
    time: /\s(오전|오후|아침|낮|저녁|밤|새벽)?\s*\d{1,2}\s*시\s*(?:\d{1,2}\s*분|반)?(?=\s)|\s\d{1,2}:\d{2}(?=\s)/,
    due: /\s(오늘|내일|모레|글피)(?=\s)|\s\d+\s*일\s*(후|뒤)(?=\s)|\s(이번\s*주|다음\s*주|담주)?\s*[일월화수목금토]요일(?=\s)|\s\d{1,2}\s*[\/.]\s*\d{1,2}(?=\s)|\s\d{1,2}\s*월\s*\d{1,2}\s*일(?=\s)|\s\d{1,2}\s*일(?=\s)/,
    price: /\s\d+(?:\.\d+)?\s*[만천]\s*원?(?=\s)|\s\d[\d,]*\s*원(?=\s)/,
    qty: new RegExp('\\s[x×*]\\s*\\d+(?=\\s)|\\s\\d+\\s*(' + UNITS + ')(?=\\s)', 'i')
  };
  ['repeat', 'star', 'time', 'due', 'price', 'qty'].forEach(k => { if (r[k] !== undefined) s = s.replace(pats[k], ' '); });
  r.text = s.replace(/\s+/g, ' ').trim() || raw.trim();
  return r;
}
function parsedChips(p) {
  const c = [];
  if (p.due) c.push(['due', '📅 ' + dueLabel(p.due)]);
  if (p.time) c.push(['time', '🔔 ' + alertLabel(quickAlert(p).alertAt)]);
  if (p.repeat) c.push(['repeat', '↻ ' + REPEAT_LABEL[p.repeat]]);
  if (p.qty !== undefined) c.push(['qty', '×' + p.qty]);
  if (p.price !== undefined) c.push(['price', won(p.price)]);
  if (p.star) c.push(['star', '★ 중요']);
  return c;
}
/** 해석 결과의 시각 → 알림 시각·기한. 기한 없이 지난 시각이면 내일로 */
function quickAlert(p) {
  if (!p.time) return { alertAt: null, due: p.due || '' };
  let due = p.due || today();
  let at = atTime(due, p.time);
  if (!p.due && at <= Date.now()) { due = addDays(due, 1); at = atTime(due, p.time); }
  return { alertAt: at, due };
}
let quickIgnore = {};
function onQuickInput() {
  if (!$('newText').value.trim()) quickIgnore = {};
  const p = parseQuick($('newText').value, quickIgnore);
  const chips = parsedChips(p);
  $('parsed').classList.toggle('show', chips.length > 0);
  $('parsed').innerHTML = chips.map(([k, l]) => `<span class="pchip">${esc(l)}<button type="button" onclick="quickIgnore['${k}']=true;onQuickInput()" aria-label="이 해석 빼기">✕</button></span>`).join('')
    + (chips.length ? `<span class="pchip" style="background:none;color:var(--sub)">→ ${esc(p.text)}</span>` : '');
}
function onQuickPaste(e) {
  const text = (e.clipboardData || window.clipboardData).getData('text');
  if (text && /\n/.test(text.trim())) { e.preventDefault(); openMulti(text); }
}

/* ---------- 화면 설정 저장 (데이터는 Firestore 가 기기에 보관) ---------- */
function saveCache() { try { localStorage.setItem(CACHE_KEY, JSON.stringify({ cur, sortMode, allView, addCat, collapsed })); } catch (e) {} }
function loadCache() {
  try {
    const c = JSON.parse(localStorage.getItem(CACHE_KEY));
    if (c) { sortMode = c.sortMode || sortMode; addCat = c.addCat || ''; collapsed = c.collapsed || {}; }
  } catch (e) {}
  cur = ALL; allView = 'due';     // 앱을 열면 항상 전체(기한순)
}

/* ---------- Firebase ---------- */
let pendingWrites = false, ver = 0;
function setSync() {
  $('sync').textContent = !navigator.onLine ? (pendingWrites ? '오프라인 · 연결되면 저장' : '오프라인') : pendingWrites ? '저장 중…' : '';
}
window.addEventListener('online', setSync);
window.addEventListener('offline', () => { setSync(); toast('인터넷이 끊겼어요 · 연결되면 자동으로 저장해요'); });
function errMsg(e) { return String(e && e.message || e); }
function friendlyErr(e) {
  const c = String(e && e.code || '');
  if (c.includes('permission-denied')) return '권한이 없어요 (보안 규칙을 확인해 주세요)';
  if (c.includes('unavailable')) return '서버에 연결할 수 없어요';
  return errMsg(e);
}
/** 데이터 변경: Firestore 가 기기에 먼저 저장하고, 인터넷이 되면 알아서 올림 */
function mutate(fn, ...args) {
  ver++;
  let p;
  try { p = Promise.resolve(FB.api[fn](...args)); } catch (e) { p = Promise.reject(e); }
  p.catch(e => { console.error(fn, e); toast('저장 실패: ' + friendlyErr(e)); });
  return p;
}
const call = mutate;
function reload() {}

/* ---------- 되돌리기 바 ---------- */
let undoState = null;
function setUndo(msg, undoFn, amountItemId) {
  undoState = { undoFn, amountItemId };
  $('undoMsg').textContent = msg;
  const it = amountItemId && items.find(i => i.id === amountItemId);
  $('undoAmt').style.display = it ? '' : 'none';
  if (it) $('undoAmtIn').value = has(it.actual) ? it.actual : lineTotal(it);
  $('undo').classList.add('show'); document.body.classList.add('hasUndo');
}
function clearUndo() { undoState = null; $('undo').classList.remove('show'); document.body.classList.remove('hasUndo'); }
function doUndo() { if (!undoState) return; const f = undoState.undoFn; clearUndo(); f(); saveCache(); render(); toast('되돌렸어요'); }
function onUndoAmount() {
  if (!undoState || !undoState.amountItemId) return;
  const it = items.find(i => i.id === undoState.amountItemId); if (!it) return;
  it.actual = num($('undoAmtIn').value);
  saveCache();
  mutate('updateItem', it.id, { actual: it.actual }).then(() => toast('금액을 저장했어요')).catch(() => {});
}

/* ---------- 정렬 ---------- */
function cmp(a, b) {
  if (a.star !== b.star) return a.star ? -1 : 1;
  if (sortMode === 'due') {
    const da = a.due || '9999-99-99', db = b.due || '9999-99-99';
    if (da !== db) return da < db ? -1 : 1;
  }
  return (a.order - b.order) || (a.created - b.created);
}
function visible(i) { return !i.archived && !i.deletedAt; }

/* ---------- 화면 ---------- */
function render() {
  const q = $('q').value.trim().toLowerCase();
  const searching = $('searchWrap').classList.contains('show') && q;
  $('main').style.display = searching ? 'none' : '';
  $('results').style.display = searching ? '' : 'none';
  if (searching) { renderResults(q); return; }

  if (cur !== ALL && cats.indexOf(cur) < 0) cur = cats[0];
  if (cats.indexOf(addCat) < 0) addCat = cats[0];
  const openAll = items.filter(i => !i.done && visible(i)).length;
  $('tabs').innerHTML = `<button class="tab ${cur === ALL ? 'on' : ''}" onclick="setTabAll()">전체<span class="n">${openAll || ''}</span></button>`
    + cats.map((c, idx) => {
    const n = items.filter(i => i.cat === c && !i.done && visible(i)).length;
    return `<button class="tab ${c === cur ? 'on' : ''}" onclick="setTab(${idx})">${esc(c)}<span class="n">${n || ''}</span></button>`;
  }).join('');
  const on = document.querySelector('.tab.on'); if (on && on.scrollIntoView) on.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  const sel = $('addCatSel');
  sel.style.display = cur === ALL ? '' : 'none';
  if (cur === ALL) { sel.innerHTML = cats.map(c => `<option value="${esc(c)}">${esc(c)}에 추가</option>`).join(''); sel.value = addCat; }
  const tc = catCfgOf(addTarget());
  $('newQty').style.display = tc.price ? '' : 'none'; $('newPrice').style.display = tc.price ? '' : 'none';
  $('newDue').style.display = tc.due ? '' : 'none';
  if (cur === ALL) { renderAll(); return; }
  $('allWrap').innerHTML = '';

  const inCat = items.filter(i => i.cat === cur && visible(i));
  const todo = inCat.filter(i => !i.done).sort(cmp);
  const done = inCat.filter(i => i.done).sort((a, b) => b.doneAt - a.doneAt);

  const priced = todo.filter(i => has(i.price));
  $('total').innerHTML = priced.length ? `예상 합계 <b>${won(todo.reduce((s, i) => s + lineTotal(i), 0))}</b>` : '';
  $('sortSeg').innerHTML = [['manual', '직접 순서'], ['due', '기한순']].map(([k, l]) =>
    `<button class="${sortMode === k ? 'on' : ''}" onclick="setSort('${k}')">${l}</button>`).join('');

  $('list').style.display = todo.length ? '' : 'none';
  $('list').innerHTML = todo.map(i => itemHtml(i, { handle: sortMode === 'manual' && window.Sortable })).join('');
  setupSortable();

  let html = '';
  if (!todo.length) html += loaded ? `<div class="empty">${esc(cur)} 항목이 없어요</div>` : `<div class="loading">불러오는 중…</div>`;
  if (done.length) {
    html += `<div class="doneHead">
      <button class="link" onclick="toggleDone()">${showDone ? '▾' : '▸'} 완료 ${done.length}개</button>
      ${showDone ? `<button class="link" onclick="onArchiveDone()">기록으로 옮기기</button>` : ''}
    </div>`;
    if (showDone) html += `<ul class="list">${done.map(i => itemHtml(i, {})).join('')}</ul>`;
  }
  $('doneWrap').innerHTML = html;
  $('newText').placeholder = `${cur}에 추가`;
  renderSugg();
}

/* 전체 탭 */
function renderAll() {
  const open = items.filter(i => !i.done && visible(i));
  const done = items.filter(i => i.done && visible(i)).sort((a, b) => b.doneAt - a.doneAt);
  const priced = open.filter(i => has(i.price));
  $('total').innerHTML = priced.length ? `예상 합계 <b>${won(open.reduce((s, i) => s + lineTotal(i), 0))}</b>` : '';
  $('sortSeg').innerHTML = [['cat', '카테고리별'], ['due', '기한순']].map(([k, l]) =>
    `<button class="${allView === k ? 'on' : ''}" onclick="setAllView('${k}')">${l}</button>`).join('');
  $('list').style.display = 'none'; $('list').innerHTML = '';
  if (sortable) { sortable.destroy(); sortable = null; }

  let html = '';
  if (!open.length) html = `<div class="empty">남은 항목이 없어요</div>`;
  else if (allView === 'cat') {
    cats.forEach((c, idx) => {
      const list = open.filter(i => i.cat === c).sort(cmpManual);
      if (!list.length) return;
      const cl = !!collapsed[c];
      html += `<button class="grpHead" onclick="toggleGroup(${idx})"><span class="arw">${cl ? '▸' : '▾'}</span>${esc(c)} <span class="n">${list.length}</span></button>`;
      if (!cl) html += `<ul class="list">${list.map(i => itemHtml(i, {})).join('')}</ul>`;
    });
  } else {
    const t = today(), tm = addDays(t, 1), d = parseYmd(t);
    const weekEnd = addDays(t, (7 - d.getDay()) % 7);   // 이번 주 일요일
    const buckets = [
      ['지난 기한', i => i.due && i.due < t, 'over'], ['오늘', i => i.due === t], ['내일', i => i.due === tm],
      ['이번 주', i => i.due > tm && i.due <= weekEnd], ['나중에', i => i.due > weekEnd && i.due > tm], ['기한 없음', i => !i.due]
    ];
    const byDue = (a, b) => (a.due || '9999') < (b.due || '9999') ? -1 : (a.due || '9999') > (b.due || '9999') ? 1 : cmpManual(a, b);
    buckets.forEach(([label, f, cls]) => {
      const list = open.filter(f).sort(byDue);
      if (!list.length) return;
      html += `<div class="grpHead ${cls || ''}" style="cursor:default">${label} <span class="n">${list.length}</span></div>`
        + `<ul class="list">${list.map(i => itemHtml(i, { catTag: true })).join('')}</ul>`;
    });
  }
  $('allWrap').innerHTML = html;

  let dh = '';
  if (done.length) {
    dh += `<div class="doneHead">
      <button class="link" onclick="toggleDone()">${showDone ? '▾' : '▸'} 완료 ${done.length}개</button>
      ${showDone ? `<button class="link" onclick="onArchiveDone()">기록으로 옮기기</button>` : ''}
    </div>`;
    if (showDone) dh += `<ul class="list">${done.map(i => itemHtml(i, { catTag: true })).join('')}</ul>`;
  }
  $('doneWrap').innerHTML = dh;
  $('newText').placeholder = `${addCat}에 추가`;
  renderSugg();
}
function cmpManual(a, b) { if (a.star !== b.star) return a.star ? -1 : 1; return (a.order - b.order) || (a.created - b.created); }
function setTabAll() { cur = ALL; saveCache(); render(); }
function setAllView(k) { allView = k; saveCache(); render(); }
function toggleGroup(idx) { const c = cats[idx]; collapsed[c] = !collapsed[c]; saveCache(); render(); }
function addTarget() { return cur === ALL ? addCat : cur; }

function itemHtml(i, o) {
  const id = esc(i.id);
  const chips = [];
  if (o.catTag) chips.push(`<span class="chip">${esc(i.cat)}</span>`);
  if (!i.done) chips.push(dueChip(i.due));
  else if (i.due) chips.push(`<span class="chip">${md(i.due)}</span>`);
  if (i.alertAt && !i.done) chips.push(`<span class="chip alert">🔔 ${alertLabel(i.alertAt)}${i.pre.length ? ' · ' + preText(i.pre) : ''}</span>`);
  if (i.repeat) chips.push(`<span class="chip">↻ ${REPEAT_LABEL[i.repeat]}</span>`);
  if (has(i.qty)) chips.push(`<span class="chip">×${i.qty}</span>`);
  if (i.done && has(i.actual)) chips.push(`<span class="chip">지출 ${won(i.actual)}</span>`);
  else if (has(i.price)) chips.push(`<span class="chip">${won(lineTotal(i))}</span>`);
  if (i.subs.length) {
    const dn = i.subs.filter(s => s.d).length;
    chips.push(`<button class="chip" onclick="event.stopPropagation();toggleExpand('${id}')">☑ ${dn}/${i.subs.length} ${expanded[i.id] ? '▴' : '▾'}</button>`);
  }
  if (i.photos.length) chips.push(`<span class="chip">📷 ${i.photos.length}</span>`);
  const meta = chips.filter(Boolean).join('');
  const subs = i.subs.length && expanded[i.id] ? `<div class="subs" onclick="event.stopPropagation()">${i.subs.map((s, k) =>
    `<div class="sub ${s.d ? 'd' : ''}"><button class="schk" onclick="onToggleSub('${id}',${k})" aria-label="체크"></button><span>${esc(s.t)}</span></div>`).join('')}</div>` : '';
  return `<li class="item ${i.done ? 'done' : ''}" data-id="${id}">
    ${o.handle ? `<span class="handle" aria-label="끌어서 순서 바꾸기"><svg viewBox="0 0 24 24"><circle cx="9" cy="6" r="1"/><circle cx="15" cy="6" r="1"/><circle cx="9" cy="12" r="1"/><circle cx="15" cy="12" r="1"/><circle cx="9" cy="18" r="1"/><circle cx="15" cy="18" r="1"/></svg></span>` : ''}
    <button class="chk" onclick="onToggle('${id}')" aria-label="완료"></button>
    <div class="body" onclick="openEdit('${id}')">
      <div class="t">${linkify(i.text)}</div>
      ${meta ? `<div class="meta">${meta}</div>` : ''}
      ${i.memo ? `<div class="m">${linkify(i.memo)}</div>` : ''}
      ${i.preview ? `<a class="pv" href="${esc(i.preview.u)}" target="_blank" rel="noopener" onclick="event.stopPropagation()">
        ${i.preview.img ? `<img src="${esc(i.preview.img)}" alt="" referrerpolicy="no-referrer" onerror="this.remove()">` : ''}
        <div style="min-width:0"><div class="pt">${esc(i.preview.t || i.preview.u)}</div><div class="ps">${esc(i.preview.site || '')}</div></div></a>` : ''}
      ${subs}
    </div>
    ${i.done ? '' : `<button class="starBtn ${i.star ? 'on' : ''}" onclick="onStar('${id}')" aria-label="중요"><svg viewBox="0 0 24 24"><path d="m12 3 2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1-4.4-4.3 6.1-.9z"/></svg></button>`}
  </li>`;
}
function toggleExpand(id) { expanded[id] = !expanded[id]; render(); }

let sortable = null;
function setupSortable() {
  if (sortable) { sortable.destroy(); sortable = null; }
  if (!window.Sortable || sortMode !== 'manual' || cur === ALL) return;
  sortable = Sortable.create($('list'), {
    handle: '.handle', animation: 150, ghostClass: 'sortable-ghost',
    onEnd: () => {
      const ids = [...$('list').querySelectorAll('.item')].map(li => li.dataset.id);
      ids.forEach((id, idx) => { const it = items.find(i => i.id === id); if (it) it.order = idx; });
      saveCache(); render();
      mutate('reorderItems', ids).catch(() => {});
    }
  });
}

function renderResults(q) {
  const hit = items.filter(i => visible(i) && (i.text.toLowerCase().includes(q) || (i.memo || '').toLowerCase().includes(q)
    || i.subs.some(s => s.t.toLowerCase().includes(q))));
  const todo = hit.filter(i => !i.done).sort(cmp), done = hit.filter(i => i.done);
  let html = `<div class="secTitle">검색 결과 ${hit.length}개</div>`;
  if (todo.length) html += `<ul class="list">${todo.map(i => itemHtml(i, { catTag: true })).join('')}</ul>`;
  if (done.length) html += `<div class="secTitle">완료</div><ul class="list">${done.map(i => itemHtml(i, { catTag: true })).join('')}</ul>`;
  if (!hit.length) html += `<div class="empty">찾는 항목이 없어요</div>`;
  $('results').innerHTML = html;
}

function setTab(idx) { cur = cats[idx]; saveCache(); render(); }
function setSort(k) { sortMode = k; saveCache(); render(); }
function toggleDone() { showDone = !showDone; render(); }
function toggleMore() { $('more').classList.toggle('show'); $('moreBtn').textContent = $('more').classList.contains('show') ? '상세 ▴' : '상세 ▾'; }
function toggleSearch() {
  const w = $('searchWrap'); w.classList.toggle('show'); $('searchBtn').classList.toggle('on', w.classList.contains('show'));
  if (w.classList.contains('show')) $('q').focus(); else $('q').value = '';
  render();
}

/* ---------- 항목 동작 ---------- */
function sendable(it) {
  const { done, created, doneAt, archived, photos, actual, preview, deletedAt, ...send } = it;
  return send;
}
/** 링크가 있고 미리보기가 없거나 바뀌었으면 작업 담당에게 맡김 (곧바로 붙음) */
function maybePreview(it) {
  const u = firstUrl(it);
  if (!u) { if (it.preview) mutate('updateItem', it.id, { preview: null }).catch(() => {}); return; }
  if (it.preview && it.preview.u === u) return;
  mutate('fetchPreview', it.id).catch(() => {});
}
function nextOrder(cat) { return items.filter(i => i.cat === cat).reduce((m, i) => Math.max(m, i.order || 0), 0) + 1; }

function onAdd(e) {
  e.preventDefault();
  const raw = $('newText').value.trim();
  if (!raw) return;
  const p = parseQuick(raw, quickIgnore);
  const cat = addTarget();
  const it = norm({
    id: uid(), cat, text: p.text, memo: $('newMemo').value.trim(), done: false, created: Date.now(), doneAt: 0,
    due: $('newDue').value || p.due || '', star: $('newStar').classList.contains('on') || !!p.star, order: nextOrder(cat),
    qty: has(num($('newQty').value)) ? num($('newQty').value) : (p.qty !== undefined ? p.qty : ''),
    price: has(num($('newPrice').value)) ? num($('newPrice').value) : (p.price !== undefined ? p.price : ''),
    repeat: $('newRepeat').value || p.repeat || '', archived: false
  });
  if (p.time) { const qa = quickAlert(Object.assign({}, p, { due: it.due || p.due })); it.alertAt = qa.alertAt; if (!it.due) it.due = qa.due; }
  if (it.repeat && !it.due) it.due = today();
  items.push(it); saveCache(); render();
  ['newText', 'newMemo', 'newDue', 'newQty', 'newPrice'].forEach(id => $(id).value = '');
  $('newRepeat').value = ''; $('newStar').classList.remove('on');
  quickIgnore = {}; onQuickInput();
  $('newText').focus();
  mutate('addItem', sendable(it)).catch(() => {});
  maybePreview(it);
}

function onToggle(id) {
  const it = items.find(i => i.id === id); if (!it) return;
  const before = clone(it);
  it.done = !it.done; it.doneAt = it.done ? Date.now() : 0;
  if (it.done) {
    const fields = { done: true };
    if (has(it.price)) { it.actual = lineTotal(it); fields.actual = it.actual; }
    if (it.repeat) {
      // 반복: 다음 회차를 새 항목으로 만들고, 완료한 항목은 반복을 끈다
      const nd = nextDue(it);
      const shift = it.alertAt ? Math.round((parseYmd(nd) - parseYmd(it.due || today())) / 86400000) : 0;
      const nAlert = it.alertAt ? atTime(nd, hhmm(it.alertAt)) : null;
      const next = norm({ ...clone(it), id: uid(), done: false, doneAt: 0, created: Date.now(), due: nd, archived: false,
        actual: '', photos: [], preview: it.preview, alertAt: shift >= 0 ? nAlert : null, subs: it.subs.map(s => ({ t: s.t, d: false })) });
      it.repeat = ''; fields.repeat = '';
      items.push(next);
      mutate('updateItem', id, fields).catch(() => {});
      mutate('addItem', sendable(next)).catch(() => {});
      setUndo(`'${it.text}' 완료 · 다음 ${md(next.due)}`, () => {
        items = items.filter(i => i.id !== next.id);
        Object.assign(it, before);
        mutate('purgeItem', next.id).catch(() => {});
        mutate('updateItem', id, { done: false, repeat: before.repeat }).catch(() => {});
      }, has(it.price) ? id : null);
    } else {
      mutate('updateItem', id, fields).catch(() => {});
      setUndo(`'${it.text}' 완료`, () => {
        Object.assign(it, before);
        mutate('updateItem', id, { done: false }).catch(() => {});
      }, has(it.price) ? id : null);
    }
  } else {
    it.actual = '';
    mutate('updateItem', id, { done: false }).catch(() => {});
    setUndo(`'${it.text}' 완료 취소`, () => {
      Object.assign(it, before);
      mutate('updateItem', id, { done: true, doneAt: before.doneAt, actual: before.actual }).catch(() => {});
    });
  }
  saveCache(); render();
}

function onStar(id) {
  const it = items.find(i => i.id === id); if (!it) return;
  it.star = !it.star; saveCache(); render();
  mutate('updateItem', id, { star: it.star }).catch(() => {});
}

function onToggleSub(id, k) {
  const it = items.find(i => i.id === id); if (!it || !it.subs[k]) return;
  it.subs[k].d = !it.subs[k].d;
  saveCache(); render();
  mutate('updateItem', id, { subs: it.subs }).catch(() => {});
}

function onArchiveDone() {
  const list = items.filter(i => (cur === ALL || i.cat === cur) && i.done && !i.archived);
  if (!list.length) return;
  list.forEach(i => i.archived = true);
  const ids = list.map(i => i.id);
  saveCache(); render();
  [...new Set(list.map(i => i.cat))].forEach(c => mutate('archiveDone', c).catch(() => {}));
  setUndo(`${ids.length}개를 기록으로 옮겼어요`, () => {
    items.forEach(i => { if (ids.indexOf(i.id) >= 0) i.archived = false; });
    mutate('updateItems', ids, { archived: false }).catch(() => {});
  });
}

/* ---------- 미루기 (길게 누르기 · 왼쪽으로 밀기 · 우클릭) ---------- */
let snzId = null, suppressClick = false;
function snoozeOptions() {
  const t = today(), d = parseYmd(t), dow = d.getDay();
  const sat = addDays(t, dow === 6 ? 7 : (6 - dow + 7) % 7 || 7);       // 다가오는 토요일 (오늘이 토면 다음 주)
  const nextMon = addDays(t, ((8 - dow) % 7) || 7);
  return [['오늘', t], ['내일', addDays(t, 1)], ['이번 주말', sat], ['다음 주 월요일', nextMon], ['1주 뒤', addDays(t, 7)], ['기한 없애기', '']];
}
function openSnooze(id) {
  const it = items.find(i => i.id === id); if (!it) return;
  snzId = id;
  $('snzTitle').textContent = `'${it.text}' 미루기`;
  $('snzOpts').innerHTML = snoozeOptions().map(([l, v]) =>
    `<button onclick="applySnooze('${v}')">${l}<small>${v ? `${md(v)}(${WD[parseYmd(v).getDay()]})` : (it.due ? '지금: ' + md(it.due) : '지금도 없음')}</small></button>`).join('');
  $('snzDate').value = it.due || '';
  $('snzDim').classList.add('show');
}
function applySnooze(v) {
  const it = items.find(i => i.id === snzId); if (!it) return;
  const prev = it.due || '', prevAlert = it.alertAt || null;
  it.due = v || '';
  const f = { due: it.due };
  if (prevAlert && v) {
    const na = atTime(v, hhmm(prevAlert));
    it.alertAt = na > Date.now() ? na : null; f.alertAt = it.alertAt;
  }
  saveCache(); render(); closeModal('snzDim');
  mutate('updateItem', it.id, f).catch(() => {});
  setUndo(v ? `'${it.text}' → ${dueLabel(v)}${f.alertAt ? ' ' + hhmm(f.alertAt) : ''}` : `'${it.text}' 기한 없앰`, () => {
    it.due = prev; it.alertAt = prevAlert; mutate('updateItem', it.id, { due: prev, alertAt: prevAlert }).catch(() => {});
  });
}
(function setupGestures() {
  let timer = null, sx = 0, sy = 0, li = null, moved = false, armed = false;
  const swallowNextClick = () => { suppressClick = true; setTimeout(() => { suppressClick = false; }, 450); };
  const itemOf = e => { const b = e.target.closest && e.target.closest('.item .body'); return b ? b.closest('.item') : null; };
  document.addEventListener('pointerdown', e => {
    if (e.button !== 0) return;
    li = itemOf(e); if (!li || li.classList.contains('done')) { li = null; return; }
    sx = e.clientX; sy = e.clientY; moved = false;
    timer = setTimeout(() => {
      if (!li || moved) return;
      armed = true; li.classList.remove('pressing');
      if (navigator.vibrate) navigator.vibrate(15);
      openSnooze(li.dataset.id); li = null;
    }, 550);
    li.classList.add('pressing');
  });
  document.addEventListener('pointermove', e => {
    if (!li) return;
    const dx = e.clientX - sx, dy = e.clientY - sy;
    if (Math.abs(dx) > 8 || Math.abs(dy) > 8) { moved = true; clearTimeout(timer); li.classList.remove('pressing'); }
    if (dx < 0 && Math.abs(dy) < 30) { li.classList.add('swiping'); li.style.transform = `translateX(${Math.max(dx, -90)}px)`; }
  });
  const end = e => {
    clearTimeout(timer);
    if (armed) { armed = false; swallowNextClick(); }
    if (!li) return;
    const dx = e.clientX - sx, dy = e.clientY - sy, el = li;
    el.classList.remove('pressing', 'swiping'); el.style.transform = '';
    if (dx < -70 && Math.abs(dy) < 40) { swallowNextClick(); openSnooze(el.dataset.id); }
    li = null;
  };
  document.addEventListener('pointerup', end);
  document.addEventListener('pointercancel', e => { clearTimeout(timer); if (li) { li.classList.remove('pressing', 'swiping'); li.style.transform = ''; } li = null; });
  document.addEventListener('contextmenu', e => {
    const el = itemOf(e); if (!el || el.classList.contains('done')) return;
    e.preventDefault();
    if (!($('snzDim').classList.contains('show') && snzId === el.dataset.id)) openSnooze(el.dataset.id);
  });
  document.addEventListener('click', e => { if (suppressClick) { suppressClick = false; e.stopPropagation(); e.preventDefault(); } }, true);
})();

/* ---------- 자주 쓰는 항목 ---------- */
function keyOf(t) { return String(t).trim().toLowerCase().replace(/\s+/g, ' '); }
function suggestions(cat) {
  const openKeys = new Set(items.filter(i => i.cat === cat && !i.done && visible(i)).map(i => keyOf(i.text)));
  const m = {};
  items.filter(i => i.cat === cat && alive(i)).forEach(i => {
    const k = keyOf(i.text); if (!k || /https?:\/\//.test(k)) return;
    const e = m[k] || (m[k] = { text: i.text, n: 0, last: null });
    e.n++;
    const ts = i.doneAt || i.created;
    if (!e.last || ts > (e.last.doneAt || e.last.created)) e.last = i;
  });
  return Object.values(m).filter(e => e.n >= 2 && !openKeys.has(keyOf(e.text)))
    .sort((a, b) => b.n - a.n || (b.last.doneAt || b.last.created) - (a.last.doneAt || a.last.created)).slice(0, 10);
}
function lastUnitPrice(i) {
  if (has(i.price)) return i.price;
  if (has(i.actual) && i.actual > 0) return has(i.qty) && i.qty > 0 ? Math.round(i.actual / i.qty) : i.actual;
  return '';
}
function renderSugg() {
  const cat = addTarget();
  const list = $('searchWrap').classList.contains('show') ? [] : suggestions(cat);
  $('sugg').classList.toggle('show', list.length > 0);
  $('sugg').innerHTML = list.length ? `<span class="lbl">자주</span>` + list.map((e, k) => {
    const p = lastUnitPrice(e.last);
    return `<button onclick="addSuggestion(${k})">＋ ${esc(e.text)}${has(e.last.qty) ? ` ×${e.last.qty}` : ''}${has(p) ? `<small>${won(p)}</small>` : ''}</button>`;
  }).join('') : '';
  renderSugg.cache = list;
}
function addSuggestion(k) {
  const e = (renderSugg.cache || [])[k]; if (!e) return;
  const cat = addTarget(), l = e.last;
  const it = norm({ id: uid(), cat, text: e.text, memo: l.memo || '', done: false, created: Date.now(), doneAt: 0, due: '', star: false,
    order: nextOrder(cat), qty: has(l.qty) ? l.qty : '', price: lastUnitPrice(l), repeat: '', archived: false });
  items.push(it); saveCache(); render();
  mutate('addItem', sendable(it)).catch(() => {});
  setUndo(`'${it.text}' 추가함`, () => { items = items.filter(i => i.id !== it.id); mutate('purgeItem', it.id).catch(() => {}); });
}

/* ---------- 여러 개 추가 ---------- */
let mCat = '';
function openMulti(text) {
  mCat = addTarget(); $('mText').value = text || '';
  $('mCat').innerHTML = '';
  renderMultiCats(); renderMultiPreview();
  $('multiDim').classList.add('show');
  setTimeout(() => $('mText').focus(), 50);
}
function renderMultiCats() {
  $('mCat').innerHTML = cats.map((c, idx) => `<button class="btn ${c === mCat ? 'on' : ''}" onclick="mCat=cats[${idx}];renderMultiCats()">${esc(c)}</button>`).join('');
}
function multiLines() {
  return $('mText').value.split(/\r?\n/).map(l => l.replace(/^\s*(?:[-*•·▪◦□☐]|\d+[.)])\s*/, '').trim()).filter(Boolean);
}
function renderMultiPreview() {
  const lines = multiLines();
  $('mAddBtn').textContent = lines.length ? `${lines.length}개 추가` : '추가';
  $('mPreview').innerHTML = lines.slice(0, 6).map(l => {
    const p = parseQuick(l);
    const c = parsedChips(p).map(x => x[1]).join(' · ');
    return `• ${esc(p.text)}${c ? ` <span style="color:var(--accent)">${esc(c)}</span>` : ''}`;
  }).join('<br>') + (lines.length > 6 ? `<br>… 외 ${lines.length - 6}개` : '');
}
function onAddMulti() {
  const lines = multiLines(); if (!lines.length) return;
  let order = nextOrder(mCat);
  const list = lines.map(l => {
    const p = parseQuick(l);
    const it = norm({ id: uid(), cat: mCat, text: p.text, memo: '', done: false, created: Date.now(), doneAt: 0, due: p.due || '',
      star: !!p.star, order: order++, qty: p.qty !== undefined ? p.qty : '', price: p.price !== undefined ? p.price : '',
      repeat: p.repeat || '', archived: false });
    if (p.time) { const qa = quickAlert(p); it.alertAt = qa.alertAt; it.due = qa.due; }
    if (it.repeat && !it.due) it.due = today();
    return it;
  });
  items.push(...list); if (cur !== ALL) cur = mCat; else addCat = mCat;
  saveCache(); render(); closeModal('multiDim');
  mutate('addItems', list.map(sendable)).catch(() => {});
  list.forEach(maybePreview);
  const ids = list.map(i => i.id);
  setUndo(`${list.length}개 추가했어요`, () => {
    items = items.filter(i => ids.indexOf(i.id) < 0);
    ids.forEach(id => mutate('purgeItem', id).catch(() => {}));
  });
}

/* ---------- 수정 ---------- */
let eCat = '', eSubs = [], ePre = [];
function preText(pre) { return pre.slice().sort((a, b) => b - a).map(m => (PRE_OPTS.find(o => o[0] === m) || [0, m + '분'])[1]).join('·') + ' 전'; }
function renderEPre() {
  const on = !!$('eAlert').value;
  $('ePreWrap').style.display = on ? '' : 'none';
  $('ePre').innerHTML = PRE_OPTS.map(([m, l]) => `<button type="button" class="${ePre.indexOf(m) >= 0 ? 'on' : ''}" onclick="togglePre(${m})">${l} 전</button>`).join('');
}
function togglePre(m) { const k = ePre.indexOf(m); if (k >= 0) ePre.splice(k, 1); else ePre.push(m); renderEPre(); }
/** 카테고리 설정에 따라 수정 화면 칸 보이기 */
function applyEditFields() {
  const c = catCfgOf(eCat), it = items.find(i => i.id === editingId) || {};
  const show = (id, v) => { $(id).style.display = v ? '' : 'none'; };
  // 이미 값이 들어 있는 칸은 꺼져 있어도 보여줌 (값을 잃지 않게)
  show('eDueWrap', c.due || !!it.due); show('eRepeatWrap', c.due || !!it.repeat); show('eAlertWrap', c.due || !!it.alertAt);
  show('eQtyWrap', c.price || has(it.qty)); show('ePriceWrap', c.price || has(it.price));
  show('eSubsWrap', c.subs || (it.subs || []).length > 0); show('ePhotoWrap', c.photo || (it.photos || []).length > 0);
}
function openEdit(id) {
  const it = items.find(i => i.id === id); if (!it) return;
  editingId = id; eCat = it.cat; eSubs = clone(it.subs);
  $('eText').value = it.text; $('eMemo').value = it.memo || '';
  $('eDue').value = it.due || ''; $('eRepeat').value = it.repeat || '';
  $('eQty').value = has(it.qty) ? it.qty : '';
  $('ePrice').value = has(it.price) ? it.price : '';
  $('eActualWrap').style.display = it.done ? '' : 'none';
  $('eActual').value = has(it.actual) ? it.actual : '';
  $('eStar').checked = !!it.star;
  $('eAlert').value = toLocalInput(it.alertAt);
  ePre = (it.pre || []).slice();
  $('eSubNew').value = '';
  renderECat(); renderESubs(); renderEPhotos(); renderEPre();
  $('editDim').classList.add('show');
}
function renderECat() {
  $('eCat').innerHTML = cats.map((c, idx) => `<button class="btn ${c === eCat ? 'on' : ''}" onclick="eCat=cats[${idx}];renderECat()">${esc(c)}</button>`).join('');
  applyEditFields();
}
function renderESubs() {
  $('eSubs').innerHTML = eSubs.map((s, k) => `<div class="esub">
    <input type="checkbox" ${s.d ? 'checked' : ''} onchange="eSubs[${k}].d=this.checked">
    <input type="text" value="${esc(s.t)}" onchange="eSubs[${k}].t=this.value">
    <button class="xbtn" onclick="eSubs.splice(${k},1);renderESubs()" aria-label="빼기">✕</button></div>`).join('');
}
function onAddSub(e) {
  e.preventDefault();
  const t = $('eSubNew').value.trim(); if (!t) return;
  eSubs.push({ t, d: false }); $('eSubNew').value = ''; renderESubs(); $('eSubNew').focus();
}
function onSaveEdit() {
  const it = items.find(i => i.id === editingId); if (!it) return;
  const text = $('eText').value.trim(); if (!text) { toast('내용을 입력해 주세요'); return; }
  const fields = {
    text, memo: $('eMemo').value.trim(), cat: eCat, due: $('eDue').value || '', repeat: $('eRepeat').value,
    qty: num($('eQty').value), price: num($('ePrice').value), star: $('eStar').checked,
    subs: eSubs.filter(s => s.t.trim()).map(s => ({ t: s.t.trim(), d: !!s.d }))
  };
  if (it.done) fields.actual = num($('eActual').value);
  const na = fromLocalInput($('eAlert').value);
  if (na !== (it.alertAt || null)) {
    if (na && na <= Date.now()) { toast('알림 시각이 이미 지났어요'); return; }
    fields.alertAt = na;
    if (na && !fields.due) fields.due = ymd(new Date(na));
  }
  const np = na ? ePre.slice().sort((a, b) => b - a) : [];
  if (JSON.stringify(np) !== JSON.stringify((it.pre || []).slice().sort((a, b) => b - a))) fields.pre = np;
  if (fields.repeat && !fields.due) fields.due = today();
  const prev = {}; Object.keys(fields).forEach(k => { prev[k] = clone(it[k] === undefined ? (k === 'alertAt' ? null : k === 'pre' ? [] : '') : it[k]); });
  Object.assign(it, fields); saveCache(); render(); closeModal('editDim');
  const id = editingId;
  mutate('updateItem', id, fields).catch(() => {});
  maybePreview(it);
  setUndo(`'${text}' 수정함`, () => {
    const x = items.find(i => i.id === id); if (!x) return;
    Object.assign(x, prev);
    mutate('updateItem', id, prev).catch(() => {});
  });
}
function onDelete() {
  const id = editingId;
  const it = items.find(i => i.id === id); if (!it) return;
  it.deletedAt = Date.now(); saveCache(); render(); closeModal('editDim');
  if ($('recDim').classList.contains('show')) renderRec();
  mutate('deleteItem', id).catch(() => {});
  setUndo(`'${it.text}' 휴지통으로 옮김`, () => {
    it.deletedAt = 0;
    mutate('restoreDeleted', id).catch(() => {});
  });
}
function closeModal(id) { $(id).classList.remove('show'); }

/* ---------- 사진 (원본은 작업 담당이 구글 드라이브로 옮김) ---------- */
const uploading = {};   // 올리는 중인 사진 (아직 Firestore 에 안 들어간 것)
function renderEPhotos() {
  const it = items.find(i => i.id === editingId); if (!it) return;
  const list = it.photos.concat(uploading[it.id] || []);
  $('ePhotos').innerHTML = list.map(p => {
    const badge = p.status === 'uploading' ? '올리는 중' : p.status === 'pending' ? '드라이브로 옮기는 중' : '';
    return `<div class="thumb" onclick="viewPhoto('${esc(p.id)}')">${p.thumb ? `<img src="${p.thumb}" alt="">` : '사진'}
      ${badge ? `<span class="badge">${badge}</span>` : ''}
      ${p.status === 'uploading' ? '' : `<button class="x" onclick="event.stopPropagation();onDeletePhoto('${esc(p.id)}')" aria-label="사진 삭제">✕</button>`}</div>`;
  }).join('') + `<button class="thumb addp" onclick="$('photoInput').click()" aria-label="사진 추가">＋</button>`;
}
function viewPhoto(pid) {
  const it = items.find(i => i.id === editingId); if (!it) return;
  const p = it.photos.concat(uploading[it.id] || []).find(x => x.id === pid); if (!p) return;
  if (p.driveId) { window.open(`https://drive.google.com/file/d/${p.driveId}/view`, '_blank'); return; }
  if (p.thumb) { $('viewImg').src = p.thumb; $('viewDim').classList.add('show'); toast('드라이브로 옮겨지면 원본을 볼 수 있어요'); }
}
function shrink(file, max, q) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const k = Math.min(1, max / Math.max(img.width, img.height));
      const c = document.createElement('canvas');
      c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(img.src);
      resolve(c.toDataURL('image/jpeg', q));
    };
    img.onerror = reject;
    img.src = URL.createObjectURL(file);
  });
}
function readAsDataUrl(file) {
  return new Promise((resolve, reject) => { const r = new FileReader(); r.onload = () => resolve(r.result); r.onerror = reject; r.readAsDataURL(file); });
}
async function onPickPhotos(input) {
  const it = items.find(i => i.id === editingId); if (!it) return;
  const files = [...input.files]; input.value = '';
  for (const f of files) {
    let thumb = '', data;
    try { thumb = await shrink(f, 360, 0.72); } catch (e) {}
    try {
      // 원본 그대로 (20MB 넘는 아주 큰 사진만 줄임)
      data = f.size > 20 * 1024 * 1024 ? await shrink(f, 4096, 0.92) : await readAsDataUrl(f);
    } catch (e) { toast('사진을 읽지 못했어요'); continue; }
    const tmp = { id: 'tmp' + uid(), thumb, status: 'uploading' };
    (uploading[it.id] = uploading[it.id] || []).push(tmp); renderEPhotos();
    try {
      await FB.api.uploadPhoto(it.id, data, thumb);
    } catch (e) { toast('사진 올리기 실패: ' + friendlyErr(e)); }
    uploading[it.id] = (uploading[it.id] || []).filter(x => x !== tmp);
    if ($('editDim').classList.contains('show')) renderEPhotos();
  }
}
function onDeletePhoto(pid) {
  const it = items.find(i => i.id === editingId); if (!it) return;
  if (!confirm('이 사진을 지울까요? (드라이브 휴지통으로 가요)')) return;
  it.photos = it.photos.filter(p => p.id !== pid);
  render(); renderEPhotos();
  mutate('deletePhoto', it.id, pid).catch(() => {});
}

/* ---------- 카테고리 관리 ---------- */
function openCats() { renderCatList(); $('newCat').value = ''; $('catDim').classList.add('show'); }
function renderCatList() {
  $('catList').innerHTML = cats.map((c, idx) => {
    const n = items.filter(i => i.cat === c && alive(i)).length;
    return `<div class="catRow">
      <input value="${esc(c)}" onchange="onRenameCat(${idx}, this)">
      <span class="cnt">${n}개</span>
      <button class="btn" onclick="onMoveCat(${idx}, -1)" ${idx === 0 ? 'disabled' : ''}>↑</button>
      <button class="btn" onclick="onMoveCat(${idx}, 1)" ${idx === cats.length - 1 ? 'disabled' : ''}>↓</button>
      <button class="btn danger" onclick="onDeleteCat(${idx})">삭제</button>
    </div>
    <div class="catopts">${CAT_FIELDS.map(([k, l]) => `<button type="button" class="${catCfgOf(c)[k] ? 'on' : ''}" onclick="onCatOpt(${idx}, '${k}')">${l}</button>`).join('')}</div>`;
  }).join('');
}
function onCatOpt(idx, k) {
  const name = cats[idx];
  const next = Object.assign({}, catCfg);
  next[name] = Object.assign(catCfgOf(name), { [k]: !catCfgOf(name)[k] });
  catCfg = next;
  renderCatList(); render();
  mutate('saveCatCfg', catCfg).catch(() => {});
}
function onAddCat(e) {
  e.preventDefault();
  const name = $('newCat').value.trim();
  if (!name) return;
  if (cats.indexOf(name) >= 0) { toast('이미 있는 카테고리예요'); return; }
  cats.push(name); cur = name; $('newCat').value = '';
  saveCache(); render(); renderCatList();
  mutate('addCategory', name).catch(() => {});
}
function onRenameCat(idx, input) {
  const oldName = cats[idx], name = input.value.trim();
  if (!name || name === oldName) { input.value = oldName; return; }
  if (cats.indexOf(name) >= 0) { toast('이미 있는 카테고리예요'); input.value = oldName; return; }
  cats[idx] = name;
  items.forEach(i => { if (i.cat === oldName) i.cat = name; });
  if (cur === oldName) cur = name;
  if (settings && settings.mailShopCat === oldName) settings.mailShopCat = name;
  if (catCfg[oldName]) { catCfg[name] = catCfg[oldName]; delete catCfg[oldName]; }
  saveCache(); render(); renderCatList(); toast('이름을 바꿨어요');
  mutate('renameCategory', oldName, name).catch(() => {});
}
function onMoveCat(idx, d) {
  const j = idx + d; if (j < 0 || j >= cats.length) return;
  [cats[idx], cats[j]] = [cats[j], cats[idx]];
  saveCache(); render(); renderCatList();
  mutate('reorderCategories', cats.slice()).catch(() => {});
}
function onDeleteCat(idx) {
  if (cats.length <= 1) { toast('카테고리는 최소 1개 있어야 해요'); return; }
  const name = cats[idx];
  const n = items.filter(i => i.cat === name && alive(i)).length;
  if (!confirm(n ? `'${name}' 카테고리를 삭제할까요?\n안에 있던 항목 ${n}개는 휴지통으로 가요 (30일 보관).` : `'${name}'를 삭제할까요?`)) return;
  cats.splice(idx, 1);
  const now = Date.now();
  items.forEach(i => { if (i.cat === name && alive(i)) i.deletedAt = now; });
  saveCache(); render(); renderCatList();
  mutate('deleteCategory', name).catch(() => {});
}

/* ---------- 기록 · 통계 · 지출 ---------- */
let recTab = 'done', histCat = '', spendMonth = null;
function openRec(tab) { recTab = tab; histCat = ''; spendMonth = null; renderRec(); $('recDim').classList.add('show'); }
function renderRec() {
  const nTrash = items.filter(i => i.deletedAt).length;
  $('recTabs').innerHTML = [['done', '완료 기록'], ['stats', '통계'], ['spend', '지출'], ['trash', '휴지통' + (nTrash ? ' ' + nTrash : '')]].map(([k, l]) =>
    `<button class="btn ${k === recTab ? 'on' : ''}" onclick="recTab='${k}';renderRec()">${l}</button>`).join('');
  if (recTab === 'done') renderHist(); else if (recTab === 'stats') renderStats(); else if (recTab === 'spend') renderSpend(); else renderTrash();
}
function doneDate(i) { return ymd(new Date(i.doneAt || i.created)); }
function renderHist() {
  let html = `<div class="seg" style="margin-top:10px">` + [['', '전체'], ...cats.map(c => [c, c])].map(([k, l], idx) =>
    `<button class="btn sm ${k === histCat ? 'on' : ''}" onclick="histCat=${idx === 0 ? "''" : `cats[${idx - 1}]`};renderRec()">${esc(l)}</button>`).join('') + `</div>`;
  const list = items.filter(i => i.done && alive(i) && (!histCat || i.cat === histCat)).sort((a, b) => b.doneAt - a.doneAt).slice(0, 300);
  if (!list.length) { $('recBody').innerHTML = html + `<div class="empty">완료한 항목이 없어요</div>`; return; }
  html += '<div class="hist">';
  let lastDay = '';
  list.forEach(i => {
    const key = doneDate(i);
    if (key !== lastDay) {
      lastDay = key;
      const d = parseYmd(key);
      html += `<div class="day">${key === today() ? '오늘' : `${d.getMonth() + 1}월 ${d.getDate()}일 (${WD[d.getDay()]})`}</div>`;
    }
    html += `<div class="row"><div class="tx">${esc(i.text)}<small>${esc(i.cat)}</small></div>
      ${has(i.actual) ? `<span class="amt">${won(i.actual)}</span>` : ''}
      <button class="btn sm" onclick="onRestore('${esc(i.id)}')">되돌리기</button></div>`;
  });
  $('recBody').innerHTML = html + '</div>';
}
function onRestore(id) {
  const it = items.find(i => i.id === id); if (!it) return;
  const before = clone(it);
  it.done = false; it.doneAt = 0; it.archived = false; it.actual = '';
  saveCache(); render(); renderRec(); toast('목록으로 되돌렸어요');
  mutate('updateItem', id, { done: false, archived: false }).catch(() => {});
  setUndo(`'${it.text}' 목록으로 되돌림`, () => {
    Object.assign(it, before);
    mutate('updateItem', id, { done: true, doneAt: before.doneAt, archived: before.archived, actual: before.actual }).catch(() => {});
  });
}
function renderTrash() {
  const list = items.filter(i => i.deletedAt).sort((a, b) => b.deletedAt - a.deletedAt);
  if (!list.length) { $('recBody').innerHTML = `<div class="empty">휴지통이 비어 있어요</div>`; return; }
  const now = Date.now();
  $('recBody').innerHTML = `<div class="doneHead" style="margin-top:10px"><span class="hint" style="margin:0">지운 항목은 30일 동안 보관돼요</span>
      <button class="link" style="color:var(--danger)" onclick="onEmptyTrash()">휴지통 비우기</button></div>
    <div class="hist trash">` + list.map(i => {
      const left = Math.max(0, 30 - Math.floor((now - i.deletedAt) / 86400000));
      return `<div class="row"><div class="tx">${esc(i.text)}<small>${esc(i.cat)} · ${left}일 뒤 영구 삭제</small></div>
        <button class="btn sm" onclick="onRestoreDeleted('${esc(i.id)}')">복원</button>
        <button class="btn sm danger" onclick="onPurge('${esc(i.id)}')">삭제</button></div>`;
    }).join('') + `</div>`;
}
function onRestoreDeleted(id) {
  const it = items.find(i => i.id === id); if (!it) return;
  it.deletedAt = 0;
  if (cats.indexOf(it.cat) < 0) it.cat = cats[0];
  saveCache(); render(); renderRec(); toast(`'${it.text}' 복원했어요`);
  mutate('restoreDeleted', id, it.cat).catch(() => {});
}
function onPurge(id) {
  const it = items.find(i => i.id === id); if (!it) return;
  if (!confirm(`'${it.text}'를 영구 삭제할까요? 되돌릴 수 없어요.`)) return;
  items = items.filter(i => i.id !== id); saveCache(); renderRec();
  mutate('purgeItem', id).catch(() => {});
}
function onEmptyTrash() {
  const n = items.filter(i => i.deletedAt).length;
  if (!n || !confirm(`휴지통의 ${n}개를 모두 영구 삭제할까요? 되돌릴 수 없어요.`)) return;
  items = items.filter(i => !i.deletedAt); saveCache(); renderRec();
  mutate('emptyTrash').catch(() => {});
}
function weekStart(s) { const d = parseYmd(s); return addDays(s, -((d.getDay() + 6) % 7)); }
function renderStats() {
  const done = items.filter(i => i.done && alive(i));
  const t = today(), ws = weekStart(t), ms = t.slice(0, 8) + '01';
  const cnt = f => done.filter(i => f(doneDate(i))).length;
  let html = `<div class="cards">
    <div class="card"><div class="k">오늘</div><div class="v">${cnt(d => d === t)}</div></div>
    <div class="card"><div class="k">이번 주</div><div class="v">${cnt(d => d >= ws)}</div></div>
    <div class="card"><div class="k">이번 달</div><div class="v">${cnt(d => d >= ms)}</div></div></div>`;
  // 최근 8주
  const weeks = [];
  for (let k = 7; k >= 0; k--) { const s = addDays(ws, -7 * k); weeks.push({ s, e: addDays(s, 7) }); }
  weeks.forEach(w => { w.n = cnt(d => d >= w.s && d < w.e); });
  const mx = Math.max(1, ...weeks.map(w => w.n));
  html += `<h3>최근 8주 완료</h3><div class="vbars">` + weeks.map((w, k) =>
    `<div class="vbar"><span class="n">${w.n || ''}</span><div class="b" style="height:${Math.round(w.n / mx * 80)}%"></div><span class="l">${k === 7 ? '이번주' : md(w.s)}</span></div>`).join('') + `</div>`;
  // 카테고리별 (이번 달)
  const byCat = cats.map(c => ({ c, n: done.filter(i => i.cat === c && doneDate(i) >= ms).length }));
  const mc = Math.max(1, ...byCat.map(x => x.n));
  html += `<h3>이번 달 카테고리별</h3>` + byCat.map(x =>
    `<div class="hbar"><span class="name">${esc(x.c)}</span><div class="track"><div class="fill" style="width:${x.n / mc * 100}%"></div></div><span class="val">${x.n}개</span></div>`).join('');
  const open = items.filter(i => !i.done && visible(i));
  const over = open.filter(i => i.due && i.due < t).length;
  html += `<p class="hint" style="margin-top:14px">남은 항목 ${open.length}개${over ? ` · 기한 지난 항목 <b style="color:var(--danger)">${over}개</b>` : ''}</p>`;
  $('recBody').innerHTML = html;
}
function monthKey(s) { return s.slice(0, 7); }
function shiftMonth(key, n) { const [y, m] = key.split('-').map(Number); const d = new Date(y, m - 1 + n, 1); return ymd(d).slice(0, 7); }
function renderSpend() {
  if (!spendMonth) spendMonth = today().slice(0, 7);
  const spent = items.filter(i => i.done && alive(i) && has(i.actual) && i.actual > 0);
  const inMonth = spent.filter(i => monthKey(doneDate(i)) === spendMonth).sort((a, b) => b.doneAt - a.doneAt);
  const total = inMonth.reduce((s, i) => s + i.actual, 0);
  const [y, m] = spendMonth.split('-').map(Number);
  let html = `<div class="monthNav"><button class="btn sm" onclick="spendMonth=shiftMonth(spendMonth,-1);renderRec()">‹</button>
    <b>${y}년 ${m}월</b><button class="btn sm" onclick="spendMonth=shiftMonth(spendMonth,1);renderRec()" ${spendMonth >= today().slice(0, 7) ? 'disabled' : ''}>›</button></div>
    <div class="big">${won(total)}</div><div class="hint" style="margin:0">완료할 때 기록한 실제 금액 합계 · ${inMonth.length}건</div>`;
  // 최근 6개월
  const months = []; for (let k = 5; k >= 0; k--) months.push(shiftMonth(spendMonth, -k));
  const sums = months.map(mk => spent.filter(i => monthKey(doneDate(i)) === mk).reduce((s, i) => s + i.actual, 0));
  const mx = Math.max(1, ...sums);
  html += `<h3>최근 6개월</h3><div class="vbars">` + months.map((mk, k) =>
    `<div class="vbar"><span class="n">${sums[k] ? Math.round(sums[k] / 1000).toLocaleString('ko-KR') + 'k' : ''}</span><div class="b" style="height:${Math.round(sums[k] / mx * 80)}%;${mk === spendMonth ? '' : 'opacity:.45'}"></div><span class="l">${Number(mk.slice(5))}월</span></div>`).join('') + `</div>`;
  // 카테고리별
  const byCat = cats.map(c => ({ c, s: inMonth.filter(i => i.cat === c).reduce((a, i) => a + i.actual, 0) })).filter(x => x.s > 0);
  if (byCat.length) {
    const mc = Math.max(...byCat.map(x => x.s));
    html += `<h3>카테고리별</h3>` + byCat.map(x =>
      `<div class="hbar"><span class="name">${esc(x.c)}</span><div class="track"><div class="fill" style="width:${x.s / mc * 100}%"></div></div><span class="val">${won(x.s)}</span></div>`).join('');
  }
  html += `<h3>내역</h3>` + (inMonth.length ? '<div class="hist">' + inMonth.map(i => {
    const d = parseYmd(doneDate(i));
    return `<div class="row"><div class="tx">${esc(i.text)}<small>${d.getMonth() + 1}/${d.getDate()} · ${esc(i.cat)}</small></div><span class="amt">${won(i.actual)}</span></div>`;
  }).join('') + '</div>' : `<div class="empty">이 달에 기록된 지출이 없어요</div>`);
  $('recBody').innerHTML = html;
}

/* ---------- 설정 ---------- */
const DEFAULT_SETTINGS = { alPush: true, alTg: false, mailEnabled: false, mailHour: 7, chPush: true, chMail: false, chTg: false,
  mailDue: true, mailSoon: true, mailStar: true, mailShop: false, mailShopCat: '살거', calEnabled: false,
  autoHour: 9, nagEvery: 30, nagMax: 1 };
function hourLabel(h) { return (h < 12 ? '오전 ' : '오후 ') + (h % 12 === 0 ? 12 : h % 12) + '시'; }
function curSettings() { return Object.assign({}, DEFAULT_SETTINGS, settings || {}); }
function openSettings() {
  const s = curSettings();
  $('sHour').innerHTML = Array.from({ length: 24 }, (_, h) => `<option value="${h}">${hourLabel(h)}</option>`).join('');
  $('sAutoHour').innerHTML = $('sHour').innerHTML;
  $('sAutoHour').value = s.autoHour; $('sNagEvery').value = s.nagEvery; $('sNagMax').value = s.nagMax;
  $('sShopCat').innerHTML = cats.map(c => `<option value="${esc(c)}">${esc(c)}</option>`).join('');
  $('sAlPush').checked = s.alPush; $('sAlTg').checked = s.alTg;
  $('sEnabled').checked = s.mailEnabled; $('sHour').value = s.mailHour;
  $('sChPush').checked = s.chPush; $('sChMail').checked = s.chMail; $('sChTg').checked = s.chTg;
  $('sDue').checked = s.mailDue; $('sSoon').checked = s.mailSoon; $('sStar').checked = s.mailStar; $('sShop').checked = s.mailShop;
  $('sShopCat').value = cats.indexOf(s.mailShopCat) >= 0 ? s.mailShopCat : cats[0];
  $('sCal').checked = s.calEnabled;
  $('sEmail').textContent = myEmail || '';
  syncSetUI(); renderPushBox(); renderWorkerBox(); renderScBox(); renderBkBox();
  $('setDim').classList.add('show');
}
function syncSetUI() {
  $('sBox').classList.toggle('off', !$('sEnabled').checked);
  $('sNagMax').style.display = $('sNagEvery').value === '0' ? 'none' : '';
  $('sShopWrap').style.display = $('sShop').checked ? '' : 'none';
  renderTgBox();
}
function renderTgBox() {
  const t = tgState, box = $('tgBox');
  const form = `<p class="hint" style="margin:0 0 8px">① 텔레그램에서 <b>@BotFather</b> → <b>/newbot</b> → 봇 이름 2번 입력 → 받은 <b>토큰</b> 복사<br>
       ② 방금 만든 봇을 열고 <b>시작</b> 또는 아무 메시지(예: 안녕) 보내기<br>③ 아래에 토큰을 붙여넣고 <b>연결</b></p>
       <div class="inline"><input id="tgToken" placeholder="123456789:ABC..." autocomplete="off" style="border:1px solid var(--line);background:var(--bg);color:var(--text);border-radius:8px;padding:8px 9px;font-size:14px;font-family:inherit">
       <button class="btn sm primary" id="tgBtn" onclick="onTgConnect()">연결</button></div>`;
  if (!t) { box.innerHTML = form; return; }
  if (t.status === 'ok') { box.innerHTML = `<p class="hint" style="margin:0"><span class="ok">✓ 텔레그램 연결됨</span> <button class="link" onclick="onTgDisconnect()">연결 해제</button></p>`; return; }
  if (t.status === 'pending') { box.innerHTML = `<p class="hint" style="margin:0">⏳ 연결 확인 중이에요. 곧 텔레그램으로 확인 메시지가 와요. <button class="link" onclick="onTgDisconnect()">취소</button></p>`; return; }
  box.innerHTML = `<p class="hint" style="margin:0 0 6px;color:var(--danger)">연결 실패: ${esc(t.error || '알 수 없는 오류')}</p>` + form;
}
async function renderPushBox() {
  const box = $('pushBox'); if (!box) return;
  const n = (pushState && pushState.tokens || []).length;
  const devices = n ? `<br>푸시 받는 기기 ${n}대: ${esc((pushState.tokens || []).map(t => t.device || '기기').join(', '))}` : '';
  let st = { state: 'unsupported' };
  try { st = await FB.pushStatus(); } catch (e) {}
  if (st.state === 'needHome') { box.innerHTML = `아이폰은 <b>공유 → 홈 화면에 추가</b>한 앱에서 열어야 푸시를 켤 수 있어요.${devices}`; return; }
  if (st.state === 'unsupported') { box.innerHTML = `이 브라우저는 푸시를 지원하지 않아요.${devices}`; return; }
  if (st.state === 'denied') { box.innerHTML = `알림이 차단돼 있어요. 기기 설정에서 이 앱(또는 사이트)의 알림을 허용해 주세요.${devices}`; return; }
  if (st.state === 'granted' && FB.hasPushHere()) {
    box.innerHTML = `<span class="ok">✓ 이 기기에서 푸시를 받고 있어요</span> <button class="link" onclick="onPushOff()">끄기</button>${devices}`; return;
  }
  box.innerHTML = `<button class="btn sm primary" id="pushBtn" onclick="onPushOn()">이 기기에서 푸시 받기</button>${devices}`;
}
async function onPushOn() {
  const b = $('pushBtn'); if (b) b.disabled = true;
  try {
    const r = await FB.enablePush();
    toast(r.state === 'granted' ? '이 기기에서 푸시를 받아요' : r.state === 'denied' ? '알림이 거부됐어요' : '푸시를 켤 수 없어요');
  } catch (e) { toast('푸시 켜기 실패: ' + friendlyErr(e)); }
  renderPushBox();
}
async function onPushOff() {
  try { await FB.disablePushHere(); toast('이 기기 푸시를 껐어요'); } catch (e) { toast('실패: ' + friendlyErr(e)); }
  renderPushBox();
}
function onTgConnect() {
  const token = $('tgToken').value.trim(); if (!token) { toast('토큰을 붙여넣어 주세요'); return; }
  if (!/^\d+:[\w-]+$/.test(token)) { toast('토큰 형식이 아니에요. BotFather가 준 토큰 전체를 붙여넣어 주세요'); return; }
  mutate('tgConnect', token).then(() => toast('연결을 확인하고 있어요')).catch(() => {});
}
function onTgDisconnect() {
  if (!confirm('텔레그램 연결을 해제할까요?')) return;
  mutate('tgDisconnect').catch(() => {});
}
function readSetUI() {
  return { alPush: $('sAlPush').checked, alTg: $('sAlTg').checked,
    mailEnabled: $('sEnabled').checked, mailHour: Number($('sHour').value), chPush: $('sChPush').checked, chMail: $('sChMail').checked, chTg: $('sChTg').checked,
    mailDue: $('sDue').checked, mailSoon: $('sSoon').checked, mailStar: $('sStar').checked, mailShop: $('sShop').checked,
    mailShopCat: $('sShopCat').value, calEnabled: $('sCal').checked,
    autoHour: Number($('sAutoHour').value), nagEvery: Number($('sNagEvery').value), nagMax: Number($('sNagMax').value) };
}
function onSaveSettings() {
  const s = readSetUI();
  if (s.mailEnabled && !(s.mailDue || s.mailSoon || s.mailStar || s.mailShop)) { toast('요약에 넣을 내용을 하나 이상 골라 주세요'); return; }
  if (s.mailEnabled && !(s.chMail || s.chTg || s.chPush)) { toast('요약 받을 곳을 하나 이상 골라 주세요'); return; }
  if ((s.alTg || (s.mailEnabled && s.chTg)) && !(tgState && tgState.status === 'ok')) toast('텔레그램을 연결해야 텔레그램으로 받을 수 있어요');
  const turningCalOn = s.calEnabled && !curSettings().calEnabled;
  settings = s;
  mutate('saveSettings', s).catch(() => {});
  closeModal('setDim');
  let msg = s.mailEnabled ? `저장했어요 · 매일 ${hourLabel(s.mailHour)}에 요약을 보내요` : '저장했어요';
  if (turningCalOn) msg += ' · 캘린더에 넣고 있어요';
  toast(msg);
}
function onTestMail() {
  const s = readSetUI();
  const channels = { push: s.alPush || (s.mailEnabled && s.chPush), tg: s.alTg || (s.mailEnabled && s.chTg), mail: s.mailEnabled && s.chMail };
  if (!channels.push && !channels.tg && !channels.mail) { toast('받을 곳을 하나 이상 골라 주세요'); return; }
  mutate('sendTest', channels).then(() => toast('테스트 알림을 보내요')).catch(() => {});
}
function copyText(t) {
  (navigator.clipboard ? navigator.clipboard.writeText(t) : Promise.reject()).then(() => toast('복사했어요')).catch(() => { prompt('아래를 길게 눌러 복사하세요', t); });
}
function renderScBox() {
  const box = $('scBox'); if (!box) return;
  if (!workerState.url) { box.innerHTML = `<p class="hint" style="margin:0">아래 작업 담당 주소를 먼저 넣어 주세요.</p>`; return; }
  if (!scState || !scState.key) {
    box.innerHTML = `<p class="hint" style="margin:0 0 8px">"시리야, 할일 추가" → "살거 우유", "병원 예약 내일 오후 3시"처럼 말로 추가해요. 카테고리 이름을 앞이나 뒤에 말하면 그 카테고리, 없으면 할거에 들어가요.</p>
      <button class="btn sm primary" onclick="onMakeScKey()">단축어 키 만들기</button>`;
    return;
  }
  box.innerHTML = `<div class="kv"><span class="hint" style="margin:0;width:52px">주소</span><code>${esc(workerState.url)}</code><button class="btn sm" onclick="copyText(workerState.url)">복사</button></div>
    <div class="kv"><span class="hint" style="margin:0;width:52px">키</span><code>${esc(scState.key)}</code><button class="btn sm" onclick="copyText(scState.key)">복사</button></div>
    <details style="margin-top:6px"><summary class="hint" style="margin:0;cursor:pointer">아이폰 단축어 만드는 법</summary>
    <ol class="steps">
      <li><b>단축어</b> 앱 → 오른쪽 위 <b>＋</b> → 맨 위 이름을 <b>할일 추가</b>로 (시리에게 이 이름으로 말해요)</li>
      <li>동작 검색에 <b>받아쓰기</b> → <b>텍스트 받아쓰기</b> 추가</li>
      <li>동작 검색에 <b>URL</b> → <b>URL 콘텐츠 가져오기</b> 추가 → URL 자리에 위 <b>주소</b> 붙여넣기</li>
      <li>그 동작의 <b>＞</b>(펼치기) → 방법 <b>POST</b> → 요청 본문 <b>JSON</b> → 필드 2개 추가 (둘 다 텍스트)
        <br>· 키 <b>key</b> / 값: 위 <b>키</b> 붙여넣기<br>· 키 <b>text</b> / 값: <b>받아쓴 텍스트</b> (변수 고르기)</li>
      <li>동작 검색에 <b>사전</b> → <b>사전 값 가져오기</b> 추가 → 키에 <b>msg</b></li>
      <li>동작 검색에 <b>결과 표시</b> 추가 (시리가 "우유 추가했어요"라고 읽어줘요)</li>
      <li>완료 → "시리야, 할일 추가" 라고 말해 보세요</li>
    </ol></details>
    <p class="hint" style="margin:6px 0 0">키가 남에게 알려졌으면 <button class="link" onclick="onMakeScKey(true)">키 다시 만들기</button> (예전 키는 바로 안 돼요. 단축어의 key 값도 바꿔 주세요)</p>`;
}
async function onMakeScKey(again) {
  if (again && !confirm('키를 다시 만들까요? 지금 단축어는 key 값을 바꾸기 전까지 안 돼요.')) return;
  try { await FB.api.makeShortcutKey(); toast('단축어 키를 만들었어요'); } catch (e) { toast('실패: ' + friendlyErr(e)); }
}
function renderBkBox() {
  const box = $('bkBox'); if (!box) return;
  const b = backupState;
  const last = b && b.at ? `마지막 백업 ${md(ymd(new Date(b.at)))} ${hhmm(b.at)} · ${b.n || 0}개 · <a href="${esc(b.url)}" target="_blank" rel="noopener">열기</a>` : '아직 백업 없음';
  box.innerHTML = `<p class="hint" style="margin:0 0 6px">일주일에 한 번 구글 드라이브 '할일 백업' 폴더에 구글 시트로 저장해요 (최근 8개 보관, 휴지통 항목 포함).</p>
    <p class="hint" style="margin:0">${last} · <button class="link" onclick="onBackupNow()" ${workerState.url ? '' : 'disabled'}>지금 백업</button></p>`;
}
function onBackupNow() { mutate('backupNow').then(() => toast('백업하고 있어요')).catch(() => {}); }
function renderWorkerBox() {
  const box = $('workerBox'); if (!box) return;
  const w = workerState;
  const form = (val) => `<div class="inline"><input id="workerUrl" placeholder="https://script.google.com/macros/s/.../exec" value="${esc(val || '')}" autocomplete="off" style="border:1px solid var(--line);background:var(--bg);color:var(--text);border-radius:8px;padding:8px 9px;font-size:14px;font-family:inherit;min-width:0;flex:1">
       <button class="btn sm primary" onclick="onWorkerSave()">저장</button></div>`;
  if (!w.url) {
    box.innerHTML = `<p class="hint" style="margin:0 0 8px;color:var(--danger)">아직 연결 안 됨 — 알림·사진·미리보기가 동작하려면 필요해요.</p>
      <p class="hint" style="margin:0 0 8px">Apps Script에서 <b>배포 → 새 배포 → 웹앱</b>으로 배포한 뒤 나온 <b>웹앱 URL</b>을 붙여넣어 주세요.</p>` + form('');
    return;
  }
  const st = w.ok === true ? '<span class="ok">✓ 연결됨</span>'
    : w.ok === false ? `<span style="color:var(--danger)">연결 실패: ${esc(w.error || '')}</span>`
    : '확인 중…';
  box.innerHTML = `<p class="hint" style="margin:0 0 8px">${st} <button class="link" onclick="onWorkerPing()">다시 확인</button> · <button class="link" onclick="this.closest('#workerBox').querySelector('.inline').style.display='flex'">주소 바꾸기</button></p>`
    + form(w.url).replace('class="inline"', 'class="inline" style="display:none"');
}
function onWorkerSave() {
  const url = $('workerUrl').value.trim();
  if (!/^https:\/\/script\.google\.com\/(a\/[^\/]+\/)?macros\/s\/[\w-]+\/exec$/.test(url)) { toast('웹앱 URL 형식이 아니에요. …/exec 로 끝나는 주소 전체를 붙여넣어 주세요'); return; }
  workerState = Object.assign({}, workerState, { url, ok: null, error: '' });
  renderWorkerBox();
  mutate('saveWorkerUrl', url).then(() => toast('저장했어요 · 연결을 확인해요')).catch(() => {});
}
function onWorkerPing() {
  workerState = Object.assign({}, workerState, { ok: null });
  renderWorkerBox();
  mutate('pingWorker').catch(() => {});
}
function onLogout() {
  if (!confirm('로그아웃할까요? 다시 쓰려면 이메일과 비밀번호를 넣어야 해요.')) return;
  closeModal('setDim'); FB.logout();
}

/* ---------- 내보내기 ---------- */
function openExport() { expScope = cur === ALL ? 'all' : 'cur'; renderScope(); buildExport(); $('expDim').classList.add('show'); }
function renderScope() {
  const opts = cur === ALL ? [['all', '전체']] : [['cur', `${cur}만`], ['all', '전체']];
  $('expScope').innerHTML = opts.map(([k, l]) => `<button class="btn ${k === expScope ? 'on' : ''}" onclick="expScope='${k}';renderScope();buildExport()">${esc(l)}</button>`).join('');
}
function buildExport() {
  const withMemo = $('expMemo').checked, withDue = $('expDue').checked, withPrice = $('expPrice').checked, withSubs = $('expSubs').checked;
  const scope = expScope === 'all' ? cats : [cur];
  const blocks = scope.map(c => {
    const list = items.filter(i => i.cat === c && !i.done && visible(i)).sort(cmp);
    if (!list.length) return '';
    const lines = [];
    list.forEach(i => {
      let s = `- ${i.star ? '★' : ''}${i.text}`;
      if (withPrice && has(i.qty)) s += ` ×${i.qty}`;
      const extra = [];
      if (withDue && i.due) extra.push(`~${md(i.due)}`);
      if (withPrice && has(i.price)) extra.push(won(lineTotal(i)));
      if (withMemo && i.memo) extra.push(i.memo.replace(/\n/g, ' '));
      if (extra.length) s += ` (${extra.join(', ')})`;
      lines.push(s);
      if (withSubs) i.subs.filter(x => !x.d).forEach(x => lines.push(`   · ${x.t}`));
    });
    const total = list.reduce((s, i) => s + lineTotal(i), 0);
    if (withPrice && total) lines.push(`합계 ${won(total)}`);
    return `[${c}]\n` + lines.join('\n');
  }).filter(Boolean);
  $('expText').value = blocks.length ? blocks.join('\n\n') : '보낼 항목이 없어요';
}
function isIOS() { return /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1); }
function onSms() {
  $('smsBtn').href = (isIOS() ? 'sms:&body=' : 'sms:?body=') + encodeURIComponent($('expText').value);
  return true;
}
async function onShare() {
  const text = $('expText').value;
  if (navigator.share) {
    try { await navigator.share({ text }); return; } catch (e) { if (e && e.name === 'AbortError') return; }
  }
  onCopy(); toast('공유를 지원하지 않아 복사했어요');
}
function onCopy() {
  const ta = $('expText');
  const fallback = () => { ta.focus(); ta.select(); try { document.execCommand('copy'); toast('복사했어요'); } catch (e) { toast('직접 선택해서 복사해 주세요'); } };
  if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(ta.value).then(() => toast('복사했어요')).catch(fallback);
  else fallback();
}

/* ---------- 로그인 ---------- */
function showLogin(show) {
  $('loginDim').classList.toggle('show', show);
  if (show) setTimeout(() => $('lgEmail').focus(), 50);
}
function onLogin(e) {
  e.preventDefault();
  $('lgErr').textContent = ''; $('lgBtn').disabled = true;
  FB.login($('lgEmail').value.trim(), $('lgPw').value).catch(err => {
    const c = String(err && err.code || '');
    $('lgErr').textContent = /invalid-credential|wrong-password|user-not-found|invalid-email/.test(c) ? '이메일 또는 비밀번호가 맞지 않아요'
      : /too-many-requests/.test(c) ? '시도가 너무 많아요. 잠시 후 다시 해 주세요'
      : /network/.test(c) ? '인터넷 연결을 확인해 주세요' : '로그인 실패: ' + errMsg(err);
  }).finally(() => { $('lgBtn').disabled = false; });
}
function onResetPw() {
  const email = $('lgEmail').value.trim();
  if (!email) { $('lgErr').textContent = '이메일을 먼저 입력해 주세요'; return; }
  FB.resetPassword(email).then(() => toast('재설정 메일을 보냈어요')).catch(err => { $('lgErr').textContent = '보내지 못했어요: ' + errMsg(err); });
}

/* ---------- 시작 ---------- */
function refreshOpenModals() {
  if ($('editDim').classList.contains('show')) renderEPhotos();
  if ($('recDim').classList.contains('show')) renderRec();
}
function boot() {
  FB.onAuth(user => {
    if (!user) { FB.stopListening(); items = []; loaded = false; render(); showLogin(true); return; }
    showLogin(false);
    myEmail = user.email || '';
    FB.ensureState({ cats: DEFAULT_CATS, settings: DEFAULT_SETTINGS }).catch(() => {});
    FB.startListening({
      onItems(list, meta) {
        items = list.map(norm); loaded = true; pendingWrites = meta.pending;
        setSync(); render(); refreshOpenModals();
        if (openOnLoad) openItemFromPush(openOnLoad);
      },
      onState(st) {
        if (!st) return;
        if (st.cats && st.cats.length) cats = st.cats;
        catCfg = st.catCfg || {};
        backupState = st.backup || null;
        if ($('setDim').classList.contains('show')) renderBkBox();
        if ($('catDim').classList.contains('show')) renderCatList();
        settings = Object.assign({}, DEFAULT_SETTINGS, st.settings || {});
        render();
      },
      onTelegram(t) { tgState = t; if ($('setDim').classList.contains('show')) renderTgBox(); },
      onPush(p) { pushState = p; if ($('setDim').classList.contains('show')) renderPushBox(); },
      onShortcut(sc) { scState = sc; if ($('setDim').classList.contains('show')) renderScBox(); },
      onWorker(w) {
        const wasBad = workerState.ok === false;
        workerState = w;
        if ($('setDim').classList.contains('show')) { renderWorkerBox(); renderScBox(); renderBkBox(); }
        if (w.ok === false && !wasBad) toast('작업 담당 연결 실패: ' + w.error);
      },
      onError(e) { toast('불러오기 실패: ' + friendlyErr(e)); }
    });
    FB.onForegroundPush(payload => {
      const n = payload.notification || payload.data || {};
      toast('🔔 ' + (n.title || '알림') + (n.body ? ' · ' + n.body : ''));
    });
  });
}
/* ---------- 푸시를 눌러 열었을 때 그 항목 바로 열기 ---------- */
function openItemFromPush(id) {
  const it = items.find(i => i.id === id);
  if (!it) { openOnLoad = id; return; }       // 아직 목록을 못 받았으면 받은 뒤에
  openOnLoad = '';
  ['setDim', 'catDim', 'recDim', 'snzDim', 'expDim'].forEach(d => { if ($(d)) closeModal(d); });
  if (it.deletedAt) { toast('휴지통에 있는 항목이에요'); return; }
  openEdit(id);
}
function readHash() {
  const m = location.hash.match(/^#item=([^&]+)/);
  if (!m) return;
  history.replaceState(null, '', location.pathname + location.search);
  openItemFromPush(decodeURIComponent(m[1]));
}
window.addEventListener('hashchange', readHash);
if (navigator.serviceWorker) navigator.serviceWorker.addEventListener('message', e => { if (e.data && e.data.type === 'open-item') openItemFromPush(e.data.id); });

loadCache();
render();
setSync();
readHash();
if (window.FB) boot(); else window.addEventListener('fb-ready', boot, { once: true });
