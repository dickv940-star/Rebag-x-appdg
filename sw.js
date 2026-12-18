const CACHE_NAME="rebag-shell-v40";
const APP_SHELL=["./","./index.html","./styles.css","./app.js","./manifest.json","./logo-192x192.png","./logo-512x512.png"];
const NETWORK_FIRST=new Set(["./","./index.html","./styles.css","./app.js","./manifest.json"]);
self.addEventListener("install",event=>{
  event.waitUntil(caches.open(CACHE_NAME).then(cache=>cache.addAll(APP_SHELL)));
  self.skipWaiting();
});
self.addEventListener("activate",event=>{
  event.waitUntil(caches.keys().then(keys=>Promise.all(keys.filter(key=>key!==CACHE_NAME).map(key=>caches.delete(key)))));
  self.clients.claim();
});
self.addEventListener("fetch",event=>{
  const req=event.request;
  if(req.method!=="GET"||new URL(req.url).origin!==self.location.origin)return;
  const url=new URL(req.url);
  const key=url.pathname.endsWith("/")?"./":url.pathname.split("/").pop()==="index.html"?"./index.html":"./"+url.pathname.split("/").pop();
  if(NETWORK_FIRST.has(key)){
    event.respondWith(fetch(req).then(response=>{
      if(response.ok){const copy=response.clone();caches.open(CACHE_NAME).then(cache=>cache.put(key,copy));}
      return response;
    }).catch(()=>caches.match(key).then(cached=>cached||caches.match("./index.html"))));
    return;
  }
  event.respondWith(caches.match(req).then(cached=>cached||fetch(req).then(response=>{
    if(response.ok){const copy=response.clone();caches.open(CACHE_NAME).then(cache=>cache.put(req,copy));}
    return response;
  })));
});