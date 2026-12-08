/*
 * 套磁助手 · 离线缓存（Service Worker）
 *
 * 作用只有一个：把页面自己的文件存一份在手机 / 电脑上，这样装成应用以后没有网络也能打开、
 * 也能查看和修改已有的记录（更新 Gmail 邮件仍然需要联网）。
 *
 * - 只管本站自己的文件。Google 的登录脚本和 Gmail 接口不经过这里，也不会被缓存。
 * - 你的数据在 localStorage 里，和这里无关；清掉这份缓存不会丢数据。
 * - 策略是“先联网、后缓存”：有网时总是拿最新的文件，顺手更新缓存；没网或网络太慢时用上次存的。
 *   所以更新代码后不用改版本号，刷新一次就是新的。新增了文件时，记得加到下面的 SHELL 里。
 */
'use strict';

const CACHE = 'taoci-shell-v1';
const SHELL = [
  './',
  'config.js',
  'css/style.css',
  'data/universities.js',
  'js/store.js',
  'js/gmail.js',
  'js/translate.js',
  'js/abroad.js',
  'js/templates.js',
  'js/export.js',
  'js/sample.js',
  'js/app.js',
  'manifest.webmanifest',
  'icons/icon-192.png',
  'icons/icon-512.png',
];

/** 网络多久没有响应就先用缓存（毫秒）。信号很差的时候，等太久不如先打开。 */
const SLOW = 3500;

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.addAll(SHELL.map((url) => new Request(url, { cache: 'reload' }))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((key) => key.startsWith('taoci-shell-') && key !== CACHE).map((key) => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  if (new URL(req.url).origin !== self.location.origin) return;

  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE);
      // 打开页面时地址可能带着别的写法（比如 index.html），找不到就用首页那一份
      const cached = (await cache.match(req, { ignoreSearch: true })) || (req.mode === 'navigate' ? await cache.match('./') : undefined);

      // no-cache：让浏览器向服务器确认文件有没有变，避免拿到浏览器自己缓存的旧文件
      const network = fetch(req.mode === 'navigate' ? req : new Request(req, { cache: 'no-cache' })).then((res) => {
        if (res && res.ok) cache.put(req, res.clone()).catch(() => {});
        return res;
      });
      event.waitUntil(network.catch(() => {})); // 即使先用了缓存，也等后台把新文件存好

      if (!cached) return network;
      const slow = new Promise((resolve) => setTimeout(() => resolve(cached), SLOW));
      return Promise.race([network.catch(() => cached), slow]);
    })()
  );
});
