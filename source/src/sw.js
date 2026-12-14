/* 푸시 받기 + 오프라인에서도 앱 열기 */
import { initializeApp } from 'firebase/app';
import { getMessaging, onBackgroundMessage } from 'firebase/messaging/sw';
import { firebaseConfig } from './config.js';

const CACHE = 'todo-shell-v2';
const SHELL = ['./', './index.html', './app.js', './fb.bundle.js', './vendor/Sortable.min.js', './manifest.webmanifest', './icons/icon-192.png', './icons/icon-512.png', './icons/apple-touch-icon.png'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).catch(() => {}).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
// 같은 사이트 파일: 네트워크 먼저, 안 되면 저장해 둔 것
self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  e.respondWith(fetch(req).then(res => {
    if (res.ok) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(req, copy)); }
    return res;
  }).catch(() => caches.match(req, { ignoreSearch: true }).then(r => r || caches.match('./index.html'))));
});

// 알림을 누르면: 앱 창이 있으면 그 창에서 항목을 열고, 없으면 항목 주소로 새로 열기
// (Firebase SDK 보다 먼저 등록해서 우리가 처리)
self.addEventListener('notificationclick', e => {
  e.notification.close();
  e.stopImmediatePropagation();
  const d = e.notification.data || {};
  const link = d.link || (d.FCM_MSG && d.FCM_MSG.fcmOptions && d.FCM_MSG.fcmOptions.link) || './';
  const m = String(link).match(/#item=([^&]+)/);
  const id = m ? decodeURIComponent(m[1]) : '';
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => {
    for (const c of list) {
      if ('focus' in c) {
        return c.focus().then(w => { (w || c).postMessage({ type: 'open-item', id }); });
      }
    }
    return self.clients.openWindow(link);
  }));
});

const app = initializeApp(firebaseConfig);
const messaging = getMessaging(app);
// notification 이 담긴 메시지는 SDK 가 알림을 띄움. data 만 온 경우를 위해 직접 표시
onBackgroundMessage(messaging, payload => {
  if (payload.notification) return;
  const d = payload.data || {};
  if (!d.title) return;
  return self.registration.showNotification(d.title, { body: d.body || '', icon: './icons/icon-192.png', tag: d.tag || undefined, data: { link: d.link || './' } });
});
