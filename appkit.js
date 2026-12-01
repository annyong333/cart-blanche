/* appkit: lets a page written for Claude artifacts run on its own site.
   It provides window.claude.use('db' | 'sample') backed by this site's /api,
   plus a one-time passcode (or a #key=... setup link) so only you can open it.
   Load it as the FIRST script on the page, before the app's own code. */
(function () {
  "use strict";
  var TOKEN_KEY = "appkit-token";
  var POLL_MS = 30000;

  /* ---------- passcode ---------- */
  function lsGet(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
  function lsSet(k, v) { try { localStorage.setItem(k, v); } catch (e) {} }
  function lsDel(k) { try { localStorage.removeItem(k); } catch (e) {} }

  var m = location.hash.match(/(?:^#|&)key=([^&]+)/);
  if (m) {
    lsSet(TOKEN_KEY, decodeURIComponent(m[1]));
    // In a home-screen app, tidy the address. In a normal Safari tab, leave it so
    // "Add to Home Screen" saves the link with the key and the icon opens signed in.
    if (navigator.standalone || matchMedia("(display-mode: standalone)").matches) {
      history.replaceState(null, "", location.pathname + location.search);
    }
  }
  var token = lsGet(TOKEN_KEY);

  var unlockWaiters = [];
  function whenUnlocked() {
    return token ? Promise.resolve() : new Promise(function (ok) { unlockWaiters.push(ok); showLock(); });
  }

  function showLock(wrong) {
    if (document.getElementById("appkit-lock")) { if (wrong) setLockMsg("That passcode didn't work."); return; }
    if (!document.body) { document.addEventListener("DOMContentLoaded", function () { showLock(wrong); }); return; }
    var d = document.createElement("div");
    d.id = "appkit-lock";
    d.innerHTML =
      '<style>#appkit-lock{position:fixed;inset:0;z-index:2147483646;background:#111;color:#f4f1ec;display:flex;align-items:center;justify-content:center;padding:24px;font:16px -apple-system,BlinkMacSystemFont,system-ui,sans-serif}' +
      '#appkit-lock form{width:100%;max-width:340px;display:flex;flex-direction:column;gap:12px}#appkit-lock h2{margin:0;font-size:22px}#appkit-lock p{margin:0;color:#b9b4ac;font-size:14px;line-height:1.4}' +
      '#appkit-lock input{font:inherit;padding:12px 14px;border-radius:12px;border:1px solid #444;background:#1c1c1c;color:inherit}#appkit-lock button{font:inherit;font-weight:600;padding:12px;border-radius:12px;border:0;background:#f4f1ec;color:#111}' +
      '#appkit-lock .msg{color:#ff8a7a;min-height:1.2em}</style>' +
      '<form><h2>Enter your passcode</h2><p>You only need to do this once on this device.</p>' +
      '<input type="password" autocomplete="current-password" autocapitalize="off" spellcheck="false" aria-label="Passcode" required>' +
      '<button type="submit">Unlock</button><p class="msg" role="status"></p></form>';
    document.body.appendChild(d);
    if (wrong) setLockMsg("That passcode didn't work.");
    d.querySelector("form").addEventListener("submit", function (e) {
      e.preventDefault();
      var v = d.querySelector("input").value.trim();
      if (!v) return;
      setLockMsg("Checking…");
      fetch("/api/db?since=-1", { headers: { "x-app-token": v } }).then(function (r) {
        if (r.status === 401) { setLockMsg("That passcode didn't work."); return; }
        if (!r.ok) { setLockMsg("Couldn't reach the server. Try again."); return; }
        token = v; lsSet(TOKEN_KEY, v); d.remove();
        var w = unlockWaiters; unlockWaiters = []; w.forEach(function (f) { f(); });
      }).catch(function () { setLockMsg("Couldn't reach the server. Try again."); });
    });
  }
  function setLockMsg(t) { var e = document.querySelector("#appkit-lock .msg"); if (e) e.textContent = t; }

  function api(path, opts) {
    return whenUnlocked().then(function () {
      opts = opts || {};
      var headers = { "x-app-token": token };
      if (opts.body) headers["content-type"] = "application/json";
      return fetch(path, { method: opts.method || "GET", headers: headers, body: opts.body ? JSON.stringify(opts.body) : undefined });
    }).then(function (r) {
      if (r.status === 401) { token = null; lsDel(TOKEN_KEY); showLock(true); return api(path, opts); }
      if (!r.ok) { var e = new Error("http " + r.status); e.code = r.status === 413 ? "too_large" : "unavailable"; throw e; }
      return r.json();
    }, function (err) {
      if (err && err.code) throw err;
      var e = new Error("offline"); e.code = "offline"; throw e;
    });
  }

  /* ---------- small notice banner ---------- */
  function notice(text) {
    if (!document.body) return;
    var n = document.getElementById("appkit-notice");
    if (!n) {
      n = document.createElement("div"); n.id = "appkit-notice"; n.setAttribute("role", "status");
      n.style.cssText = "position:fixed;left:50%;top:calc(12px + env(safe-area-inset-top,0px));transform:translateX(-50%);z-index:2147483645;background:#f4f1ec;color:#111;padding:10px 14px;border-radius:12px;font:600 14px -apple-system,system-ui,sans-serif;box-shadow:0 4px 14px rgba(0,0,0,.35);max-width:calc(100% - 32px)";
      document.body.appendChild(n);
    }
    n.textContent = text; n.hidden = false;
    clearTimeout(notice.t); notice.t = setTimeout(function () { n.hidden = true; }, 6000);
  }

  /* ---------- db: a Firestore-shaped store over /api/db ---------- */
  var store = { rev: -1, cols: {}, loaded: false };
  var listeners = [];
  var loading = null;
  var clone = function (v) { return v === undefined ? undefined : JSON.parse(JSON.stringify(v)); };

  function splitDoc(path) {
    var parts = String(path).split("/");
    if (parts.length < 2 || parts.length % 2) throw new Error("A document path needs collection/doc: " + path);
    return { col: parts.slice(0, -1).join("/"), id: parts[parts.length - 1] };
  }

  function load() {
    if (loading) return loading;
    loading = api("/api/db" + (store.loaded ? "?since=" + store.rev : "")).then(function (d) {
      loading = null;
      if (d.same) return;
      store.rev = d.rev; store.cols = d.cols || {}; store.loaded = true;
      listeners.forEach(fire);
    }, function (e) {
      loading = null;
      listeners.forEach(function (l) { if (l.err && !store.loaded) l.err(e); });
      throw e;
    });
    return loading;
  }

  function matches(data, filters) {
    return filters.every(function (f) {
      var v = data == null ? undefined : data[f[0]], x = f[2];
      switch (f[1]) {
        case "==": return v === x; case "!=": return v !== x;
        case "<": return v < x; case "<=": return v <= x; case ">": return v > x; case ">=": return v >= x;
        case "in": return Array.isArray(x) && x.indexOf(v) >= 0;
        case "array-contains": return Array.isArray(v) && v.indexOf(x) >= 0;
        default: return false;
      }
    });
  }

  var META = { fromCache: false, hasPendingWrites: false };
  function docSnap(col, id) {
    var c = store.cols[col] || {}, has = Object.prototype.hasOwnProperty.call(c, id);
    return { id: id, exists: has, metadata: META, data: function () { return has ? clone(c[id]) : undefined; }, get: function (f) { return has ? clone(c[id][f]) : undefined; } };
  }
  function querySnap(col, filters) {
    var c = store.cols[col] || {};
    var docs = Object.keys(c).filter(function (id) { return matches(c[id], filters); }).map(function (id) { return docSnap(col, id); });
    return { docs: docs, size: docs.length, empty: !docs.length, metadata: META, forEach: function (f) { docs.forEach(f); } };
  }
  function fire(l) {
    try { l.cb(l.kind === "doc" ? docSnap(l.col, l.id) : querySnap(l.col, l.filters)); } catch (e) { console.error(e); }
  }
  function listen(l) {
    listeners.push(l);
    if (store.loaded) setTimeout(function () { if (listeners.indexOf(l) >= 0) fire(l); }, 0);
    else load().catch(function () {});
    return function () { var i = listeners.indexOf(l); if (i >= 0) listeners.splice(i, 1); };
  }

  function write(op, col, id, data) {
    store.cols[col] = store.cols[col] || {};
    if (op === "set") store.cols[col][id] = clone(data); else delete store.cols[col][id];
    listeners.forEach(function (l) { if (l.col === col) fire(l); });
    return api("/api/db", { method: "POST", body: { op: op, col: col, id: id, data: op === "set" ? data : undefined } }).then(function (r) {
      if (r.rev === store.rev + 1) store.rev = r.rev; else load().catch(function () {});
    }, function (e) {
      load().catch(function () {}); // put the screen back to what the server really has
      throw e;
    });
  }

  function docRef(col, id) {
    return {
      id: id, path: col + "/" + id,
      set: function (data) { return write("set", col, id, data); },
      update: function (patch) { var cur = (store.cols[col] || {})[id] || {}; return write("set", col, id, Object.assign(clone(cur), patch)); },
      delete: function () { return write("delete", col, id); },
      get: function () { return (store.loaded ? Promise.resolve() : load()).then(function () { return docSnap(col, id); }); },
      onSnapshot: function (cb, err) { return listen({ kind: "doc", col: col, id: id, cb: cb, err: err }); },
      collection: function (sub) { return colRef(col + "/" + id + "/" + sub); },
    };
  }
  function colRef(col, filters) {
    filters = filters || [];
    return {
      id: col.split("/").pop(), path: col,
      doc: function (id) { return docRef(col, id || (Date.now().toString(36) + Math.random().toString(36).slice(2, 10))); },
      add: function (data) { var r = this.doc(); return r.set(data).then(function () { return r; }); },
      where: function (f, op, v) { return colRef(col, filters.concat([[f, op, v]])); },
      get: function () { return (store.loaded ? Promise.resolve() : load()).then(function () { return querySnap(col, filters); }); },
      onSnapshot: function (cb, err) { return listen({ kind: "col", col: col, filters: filters, cb: cb, err: err }); },
    };
  }
  var db = {
    collection: function (c) { return colRef(c); },
    doc: function (p) { var s = splitDoc(p); return docRef(s.col, s.id); },
  };

  function refresh() { if (store.loaded && document.visibilityState === "visible") load().catch(function () {}); }
  document.addEventListener("visibilitychange", refresh);
  addEventListener("focus", refresh);
  setInterval(refresh, POLL_MS);

  /* ---------- sample: AI requests run by Claude on your PC ---------- */
  function toBase64Jpeg(blob) {
    var MAX = 1600;
    var bmp = window.createImageBitmap ? createImageBitmap(blob) : Promise.reject();
    return bmp.then(function (img) {
      var s = Math.min(1, MAX / Math.max(img.width, img.height));
      var c = document.createElement("canvas");
      c.width = Math.max(1, Math.round(img.width * s)); c.height = Math.max(1, Math.round(img.height * s));
      c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
      return c.toDataURL("image/jpeg", 0.82).split(",")[1];
    }, function () {
      return new Promise(function (ok, no) { var r = new FileReader(); r.onload = function () { ok(String(r.result).split(",")[1]); }; r.onerror = no; r.readAsDataURL(blob); });
    });
  }
  function sleep(ms, signal) {
    return new Promise(function (ok, no) {
      var t = setTimeout(ok, ms);
      if (signal) signal.addEventListener("abort", function () { clearTimeout(t); var e = new Error("cancelled"); e.code = "cancelled"; no(e); }, { once: true });
    });
  }
  var PICKUP_MS = 4 * 60 * 1000, RUN_MS = 10 * 60 * 1000;
  function json(prompt, opts) {
    opts = opts || {};
    var signal = opts.signal;
    var fail = function (code, msg) { var e = new Error(msg || code); e.code = code; throw e; };
    return Promise.all((opts.images || []).map(toBase64Jpeg)).then(function (images) {
      return api("/api/jobs", { method: "POST", body: { prompt: String(prompt), images: images, opts: { modelTier: opts.modelTier || null } } });
    }).then(function (r) {
      var id = r.id, t0 = Date.now(), started = null, warned = false;
      var cancel = function () { api("/api/jobs", { method: "POST", body: { cancel: id } }).catch(function () {}); };
      if (signal) signal.addEventListener("abort", cancel, { once: true });
      function poll() {
        return sleep(3000, signal).then(function () { return api("/api/jobs?id=" + id); }).then(function (j) {
          if (j.status === "done") return j.result;
          if (j.status === "failed") fail("failed", j.error);
          if (j.status === "cancelled") fail("cancelled");
          if (j.status === "running" && !started) started = Date.now();
          if (!started && !warned && Date.now() - t0 > 45000) { warned = true; notice("Waiting for your PC to pick this up…"); }
          if (!started && Date.now() - t0 > PICKUP_MS) { cancel(); notice("Your PC seems to be off or asleep, so Claude can't do this right now."); fail("pc_offline"); }
          if (started && Date.now() - started > RUN_MS) { cancel(); fail("timeout"); }
          return poll();
        });
      }
      return poll();
    });
  }
  var sample = {
    json: json,
    limits: function () { return Promise.resolve({ images: { maxCount: 3 } }); },
  };

  window.claude = window.claude || {};
  window.claude.use = function (name) {
    if (name === "db") return Promise.resolve(db);
    if (name === "sample") return Promise.resolve(sample);
    return Promise.resolve(null);
  };
  window.appkit = { db: db, sample: sample, refresh: refresh, notice: notice };

  if (!token) whenUnlocked();
})();
