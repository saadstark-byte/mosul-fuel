// Downloads every app file into the phone's cache (with progress), and checks for updates when online.
//
// Updates are all-or-nothing: new files are first collected in a separate "next" cache and checked
// against their fingerprints. Only when every one has arrived are they moved into the live cache,
// which needs no internet. A dropped connection or a Wi-Fi login page can never break the app.
"use strict";

const Offline = {
  CACHE: "mfuel-data",
  NEXT: "mfuel-next",

  async register() {
    if (!("serviceWorker" in navigator)) return false;
    try {
      await navigator.serviceWorker.register("sw.js");
      await navigator.serviceWorker.ready;
      return true;
    } catch (e) {
      console.warn("Service worker failed", e);
      return false;
    }
  },

  async installed() {
    if (!("caches" in window)) return null;
    const cache = await caches.open(this.CACHE);
    const res = await cache.match("files.json");
    return res ? res.json() : null;
  },

  // Reads a response, giving up when nothing arrives for `stall` ms (weak signal), not on total time.
  async _download(url, stall, onBytes) {
    const ctl = new AbortController();
    let timer;
    const alive = () => { clearTimeout(timer); timer = setTimeout(() => ctl.abort(), stall); };
    alive();
    try {
      const res = await fetch(url, { cache: "no-store", signal: ctl.signal });
      if (!res.ok) throw new Error(`${url}: ${res.status}`);
      const type = res.headers.get("Content-Type") || "application/octet-stream";
      const chunks = [];
      if (res.body?.getReader) {
        const reader = res.body.getReader();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          alive();
          chunks.push(value);
          onBytes?.(value.length);
        }
      } else {
        const buf = await res.arrayBuffer();
        chunks.push(buf);
        onBytes?.(buf.byteLength);
      }
      return new Blob(chunks, { type });
    } finally {
      clearTimeout(timer);
    }
  },

  async _hash(blob) {
    const d = await crypto.subtle.digest("SHA-256", await blob.arrayBuffer());
    return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 12);
  },

  async latest() {
    const blob = await this._download(`files.json?fresh=${Date.now()}`, 10000);
    const m = JSON.parse(await blob.text());
    if (!m.version || !Array.isArray(m.files) || !m.files.length) throw new Error("bad files.json");
    return m;
  },

  // Moves a completely downloaded update into the live cache. Safe to repeat if it was interrupted.
  // (sw.js has the same steps, so a half-finished move is completed before the app next opens.)
  async commit() {
    if (!(await caches.has(this.NEXT))) return false;
    const next = await caches.open(this.NEXT);
    const manifest = await next.match("files.json"); // written last: its presence means "complete"
    if (!manifest) return false;
    const live = await caches.open(this.CACHE);
    const m = await manifest.clone().json();
    for (const req of await next.keys()) {
      if (!req.url.endsWith("/files.json")) await live.put(req, await next.match(req));
    }
    await live.put("files.json", manifest);
    const keep = new Set(m.files.map((f) => new URL(f.path, location.href).href));
    keep.add(new URL("files.json", location.href).href);
    for (const req of await live.keys()) if (!keep.has(req.url)) await live.delete(req);
    await caches.delete(this.NEXT);
    return true;
  },

  // Brings the phone up to date. onProgress(doneBytes, totalBytes). Returns {version, changed, …}.
  async sync(onProgress) {
    await this.commit(); // finish an earlier update if it was cut off at the last step
    const live = await caches.open(this.CACHE);
    const latest = await this.latest();
    const old = await this.installed();
    const oldHash = new Map((old?.files || []).map((f) => [f.path, f.hash]));
    const todo = [];
    for (const f of latest.files) {
      if (!(oldHash.get(f.path) === f.hash && (await live.match(f.path)))) todo.push(f);
    }
    const result = { version: latest.version, changed: todo.length > 0, wasInstalled: !!old, codeChanged: todo.some((f) => /\.(js|css|html)$/.test(f.path)) };
    if (!todo.length) {
      if (old?.version !== latest.version) await live.put("files.json", new Response(JSON.stringify(latest), { headers: { "Content-Type": "application/json" } }));
      return result;
    }

    const next = await caches.open(this.NEXT);
    const total = todo.reduce((a, f) => a + f.size, 0);
    let done = 0;
    const queue = [];
    for (const f of todo) { // carry on where an interrupted download stopped
      const have = await next.match(f.path);
      if (have?.headers.get("X-Hash") === f.hash) done += f.size; else queue.push(f);
    }
    onProgress?.(done, total);
    let failed = false; // one failed file stops the others, so progress can't be reported afterwards
    const report = (n) => { if (!failed) onProgress?.(Math.min(total, n), total); };
    const worker = async () => {
      while (queue.length && !failed) {
        const f = queue.shift();
        let got = 0;
        const blob = await this._download(`${encodeURI(f.path)}?fresh=${f.hash}`, 20000, (n) => { got += n; report(done + got); });
        if ((await this._hash(blob)) !== f.hash) throw new Error(`${f.path}: wrong content`);
        await next.put(f.path, new Response(blob, { headers: { "Content-Type": blob.type, "X-Hash": f.hash } }));
        done += f.size;
        report(done);
      }
    };
    try { await Promise.all([worker(), worker(), worker(), worker()]); } catch (e) { failed = true; throw e; }
    await next.put("files.json", new Response(JSON.stringify(latest), { headers: { "Content-Type": "application/json" } }));
    await this.commit();
    try { await navigator.storage?.persist?.(); } catch {}
    return result;
  },
};
