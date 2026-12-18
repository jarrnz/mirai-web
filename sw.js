// Keeps the app itself available offline. It never stores relay traffic or conversations.
const cache='mirai-0.4.0-f8b252acafae'
const files=['./','index.html','style.css','app.js','core.js','audio.js','live.js','direct.js','lock.js','worklet.js','engine.js','manifest.webmanifest','icon-180.png','icon-192.png','icon-512.png']
addEventListener('install',e=>{e.waitUntil(caches.open(cache).then(c=>c.addAll(files.map(f=>new Request(f,{cache:'reload'})))).then(()=>skipWaiting()))})
addEventListener('activate',e=>{e.waitUntil(caches.keys().then(keys=>Promise.all(keys.filter(k=>k.startsWith('mirai-')&&k!==cache).map(k=>caches.delete(k)))).then(()=>clients.claim()))})
addEventListener('fetch',e=>{
  const url=new URL(e.request.url)
  if(e.request.method!=='GET'||url.origin!==location.origin||!url.href.startsWith(registration.scope))return
  e.respondWith(caches.match(e.request,{ignoreSearch:true,cacheName:cache}).then(hit=>hit??fetch(e.request)))
})
