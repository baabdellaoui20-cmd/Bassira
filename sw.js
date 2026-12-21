// Service worker : garde l'interface de l'application en cache pour qu'elle s'ouvre meme sans reseau.
// Les donnees (Firebase) et la carte viennent toujours du reseau.
const CACHE = 'bassira-v4';
const FICHIERS = ['./', './index.html', './manifest.json', './icon-192.png', './icon-512.png'];
self.addEventListener('install', e => e.waitUntil(caches.open(CACHE).then(c => c.addAll(FICHIERS))));
self.addEventListener('activate', e => e.waitUntil(
  caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k))))));
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (url.origin !== location.origin) return;            // carte, Firebase : reseau direct
  e.respondWith(fetch(e.request).catch(() => caches.match(e.request)));
});
