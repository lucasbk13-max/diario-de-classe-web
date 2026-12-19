/* Guarda os arquivos do Diário para abrir sem internet.
   A cada versão nova o nome do cache muda e o navegador baixa tudo de novo. */
const VERSAO = 'diario-1.12-mxtsen3d';
const ARQUIVOS = ["./","android.css","app.js","fonts.css","icone-180.png","icone-192.png","icone-512.png","index.html","lib/jspdf.umd.min.js","lib/nunito-latin-400-normal.woff2","lib/nunito-latin-600-normal.woff2","lib/nunito-latin-700-normal.woff2","lib/nunito-latin-800-normal.woff2","lib/patrick-hand-latin-400-normal.woff2","lib/xlsx.full.min.js","manifest.webmanifest","plataforma-android.js","plataforma-web.js","style.css","web.css"];
self.addEventListener('install', e => {
  e.waitUntil(caches.open(VERSAO).then(c => c.addAll(ARQUIVOS)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== VERSAO).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
// Primeiro tenta a internet (para pegar a versão nova); sem internet, usa o que está guardado.
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(fetch(e.request).then(r => {
    if (r.ok) { const copia = r.clone(); caches.open(VERSAO).then(c => c.put(e.request, copia)); }
    return r;
  }).catch(() => caches.match(e.request, { ignoreSearch: true }).then(r => r || caches.match('index.html'))));
});
