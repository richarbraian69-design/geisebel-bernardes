/* Service worker do painel.
   Regras:
   - /api/ nunca entra em cache (dado de paciente e numero do dia precisam ser atuais)
   - navegacao: rede primeiro, cache so como reserva
   - estatico do proprio site: rede primeiro, cache so offline            */

const VERSION = 'metas-v13';
const SHELL   = VERSION + '-shell';
const RUNTIME = VERSION + '-runtime';

const PRECACHE = [
  '/index.html',
  '/login.html',
  '/app.js?v=13',
  '/estilo.css?v=13',
  '/manifest.webmanifest',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/icon-maskable-512.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(SHELL)
      .then((c) => c.addAll(PRECACHE))
      .then(() => self.skipWaiting())
      .catch(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys.filter((k) => k !== SHELL && k !== RUNTIME).map((k) => caches.delete(k))
      ))
      .then(() => self.clients.claim())
  );
});

const ehFonte = (url) =>
  url.hostname === 'fonts.googleapis.com' || url.hostname === 'fonts.gstatic.com';

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  let url;
  try { url = new URL(req.url); } catch (e) { return; }

  // Fontes do Google: cache primeiro, para abrir certo sem rede.
  if (ehFonte(url)) {
    event.respondWith(
      caches.match(req).then((hit) => hit || fetch(req).then((res) => {
        const copia = res.clone();
        caches.open(RUNTIME).then((c) => c.put(req, copia)).catch(() => {});
        return res;
      }).catch(() => hit))
    );
    return;
  }

  if (url.origin !== self.location.origin) return;

  // API: sempre rede. Nada de numero velho e nada de dado de paciente no cache.
  if (url.pathname.startsWith('/api/')) return;

  // Navegacao: rede primeiro; offline cai para a casca guardada.
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req).catch(() =>
        caches.match('/index.html').then((hit) => hit || caches.match('/login.html'))
      )
    );
    return;
  }

  // Estatico: rede primeiro, cache so sem internet. Cache primeiro servia o
  // script antigo junto com a pagina nova logo depois de cada publicacao.
  event.respondWith(
    fetch(req).then((res) => {
      if (res && res.status === 200 && res.type === 'basic') {
        const copia = res.clone();
        caches.open(RUNTIME).then((c) => c.put(req, copia)).catch(() => {});
      }
      return res;
    }).catch(() => caches.match(req))
  );
});
