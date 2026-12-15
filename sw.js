/**
 * 얼마집 서비스워커.
 *
 * 전략: 같은 출처(GitHub Pages)의 GET 요청은 모두 network-first.
 *  - 온라인: 항상 최신 파일을 받아 캐시에 갱신한다(오래된 코드/데이터를 보여주지 않는다).
 *  - 오프라인/실패: 마지막으로 성공한 캐시로 응답한다(지하철 등에서도 지도 데이터 확인).
 * 카카오 SDK·타일처럼 다른 출처 리소스는 건드리지 않는다.
 */
const CACHE_VERSION = 'howmuch-home-v2';

const PRECACHE_URLS = [
    './',
    './index.html',
    './style.css',
    './pure.js',
    './app.js',
    './site.webmanifest',
    './images/favicon-32x32.png',
    './images/icon-192x192.png',
    './images/icon-512x512.png',
];

self.addEventListener('install', event => {
    event.waitUntil(
        caches.open(CACHE_VERSION)
            .then(cache => cache.addAll(PRECACHE_URLS))
            .then(() => self.skipWaiting())
            .catch(() => self.skipWaiting())
    );
});

self.addEventListener('activate', event => {
    event.waitUntil(
        caches.keys()
            .then(keys => Promise.all(keys.filter(key => key !== CACHE_VERSION).map(key => caches.delete(key))))
            .then(() => self.clients.claim())
    );
});

self.addEventListener('fetch', event => {
    const request = event.request;
    if (request.method !== 'GET') return;

    const url = new URL(request.url);
    if (url.origin !== self.location.origin) return;   // 카카오맵 SDK/타일 등 외부 리소스는 그대로 통과

    event.respondWith(networkFirst(request));
});

async function networkFirst(request) {
    const cache = await caches.open(CACHE_VERSION);
    try {
        // 'reload'는 브라우저 HTTP 캐시(GitHub Pages는 max-age=600)를 건너뛰고 서버에 다시 물어본다.
        // 배포 직후에도 다음 접속에서 새 코드를 받게 하려면 이 옵션이 필요하다.
        const response = await fetch(request, { cache: 'reload' });
        if (response && response.ok) {
            cache.put(request, response.clone());
        }
        return response;
    } catch (error) {
        const cached = await cache.match(request, { ignoreSearch: true });
        if (cached) return cached;
        throw error;
    }
}
