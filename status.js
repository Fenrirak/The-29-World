/* 29 World™ — status page.
   Checks, from this device, whether each part of the site can be reached, and shows the results.
   Every check is a HEAD request with no cookies and no account or class data, and nothing is stored.
   The service worker (notif-sw.js) only handles GET requests, so HEAD checks always go to the network
   and a result is never a saved copy. */
(() => {
  "use strict";

  /* The page's questions quote the first two figures (3 and 10 seconds). Change them together. */
  const SLOW_MS = 3000;       // answered, but only after this long = "Slow"
  const TIMEOUT_MS = 10000;   // no answer by then = "Can't reach"
  const REFRESH_MS = 60000;   // automatic re-check while the page is open and visible
  const HISTORY_MAX = 20;     // checks kept for the small trend bars (this visit only)

  /* One entry per row in status.html (matched by data-service). A service is "Reachable" only when every
     address in it answers. The other addresses are the ones the site's sign-in and saving
     check use (see firebase-init.js). They are opaque no-cors checks: any answer counts as reachable. */
  const SERVICES = [
    { id: "website", hosts: [{ label: location.host || "this website", url: "/", same: true, content: /^text\/html$/i }] },
    { id: "signin", hosts: [
      { label: "identitytoolkit.googleapis.com", url: "https://identitytoolkit.googleapis.com/" },
      { label: "securetoken.googleapis.com", url: "https://securetoken.googleapis.com/" }] },
    { id: "data", hosts: [
      { label: "firestore.googleapis.com", url: "https://firestore.googleapis.com/" },
      { label: "australia-southeast1-world-e0c82.cloudfunctions.net", url: "https://australia-southeast1-world-e0c82.cloudfunctions.net/" }] },
    { id: "files", hosts: [{ label: "www.gstatic.com", url: "https://www.gstatic.com/firebasejs/13.1.0/firebase-app.js", cors: true,
      content: /^(text\/javascript|application\/(javascript|x-javascript))$/i }] }
  ];

  const $ = id => document.getElementById(id);
  const summary = $("statusSummary");
  if (!summary) return;
  const summaryIcon = $("statusSummaryIcon");
  const headline = $("statusHeadline");
  const sub = $("statusSub");
  const actions = $("statusActions");
  const refreshBtn = $("statusRefresh");
  const refreshLabel = $("statusRefreshLabel");
  const checkedEl = $("statusChecked");

  /* Icons in the same filled style as icons.js: 24px grid, drawn in currentColor. */
  const svg = body => '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true" focusable="false">' + body + "</svg>";
  const ICON = {
    check: svg('<path fill="currentColor" fill-rule="evenodd" d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20ZM7 12.6l1.7-1.7 2.1 2.1 4.6-4.9 1.7 1.6-6.3 6.7Z"/>'),
    clock: svg('<path fill="currentColor" fill-rule="evenodd" d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20ZM11 6.5h2v5l3.6 2.4-1.1 1.7-4.5-3Z"/>'),
    cross: svg('<path fill="currentColor" fill-rule="evenodd" d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20ZM8.7 7.3 12 10.6l3.3-3.3 1.4 1.4-3.3 3.3 3.3 3.3-1.4 1.4-3.3-3.3-3.3 3.3-1.4-1.4 3.3-3.3-3.3-3.3Z"/>'),
    dash: svg('<path fill="currentColor" fill-rule="evenodd" d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20ZM7 11h10v2H7Z"/>')
  };

  /* Row badges reuse the site's .badge colours. */
  const BADGE = {
    checking: { tone: "navy", icon: "clock", label: "Checking…" },
    ok: { tone: "mint", icon: "check", label: "Reachable" },
    slow: { tone: "gold", icon: "clock", label: "Slow" },
    down: { tone: "coral", icon: "cross", label: "Can’t reach" },
    offline: { tone: "navy", icon: "dash", label: "Not checked" }
  };
  const SUMMARY_ICON = {
    checking: '<span class="status-spinner"></span>',
    ok: ICON.check, slow: ICON.clock, issue: ICON.cross, down: ICON.cross, offline: ICON.dash
  };

  const services = SERVICES.map(s => {
    const li = document.querySelector('[data-service="' + s.id + '"]');
    if (!li) return null;
    const nameEl = li.querySelector(".status-name");
    return Object.assign({}, s, {
      li,
      name: nameEl ? nameEl.textContent.trim() : s.id,
      badge: li.querySelector("[data-badge]"),
      ms: li.querySelector("[data-ms]"),
      detail: li.querySelector("[data-detail]"),
      trend: li.querySelector("[data-trend]"),
      bars: li.querySelector("[data-bars]"),
      trendText: li.querySelector("[data-trend-text]"),
      history: []
    });
  }).filter(Boolean);
  if (!services.length) return;

  const fmtMs = ms => (ms < 1000 ? ms + " ms" : (ms / 1000).toFixed(1) + " s");
  const quoted = list => {
    const names = list.map(s => "“" + s.name + "”");
    if (window.Intl && Intl.ListFormat) return new Intl.ListFormat("en-NZ", { style: "long", type: "conjunction" }).format(names);
    return names.length > 1 ? names.slice(0, -1).join(", ") + " and " + names[names.length - 1] : names[0];
  };

  /* ---- One address ---- */
  async function probe(host, signal) {
    const start = performance.now();
    try {
      const res = await fetch(host.url, {
        method: "HEAD",
        mode: host.same ? "same-origin" : host.cors ? "cors" : "no-cors",
        cache: "no-store",
        credentials: "omit",
        referrerPolicy: "no-referrer",
        signal
      });
      const ms = Math.round(performance.now() - start);
      if ((host.same || host.cors) && !res.ok) return { host, ok: false, ms, reason: "http", status: res.status };
      const contentType = host.content && res.headers.get("content-type")?.split(";")[0].trim();
      if (host.content && !host.content.test(contentType || "")) return { host, ok: false, ms, reason: "content" };
      return { host, ok: true, ms };
    } catch (err) {
      return { host, ok: false, ms: Math.round(performance.now() - start), reason: signal.aborted ? "timeout" : "network" };
    }
  }

  /* ---- One service (all of its addresses at once) ---- */
  async function checkService(svc, signal) {
    const out = await Promise.all(svc.hosts.map(host => probe(host, signal)));
    const failed = out.filter(o => !o.ok);
    return { svc, ok: failed.length === 0, ms: Math.max.apply(null, out.map(o => o.ms)), failed };
  }
  const stateOf = r => (!r.ok ? "down" : r.ms >= SLOW_MS ? "slow" : "ok");

  function describeFailure(r) {
    return r.failed.map(f => {
      const host = f.host.label;
      if (f.reason === "http") return host + " answered with an error (" + f.status + ").";
      if (f.reason === "content") return host + " returned an unexpected file type.";
      if (f.reason === "timeout") return "No answer within " + TIMEOUT_MS / 1000 + " seconds from " + host + ".";
      return "Couldn’t connect to " + host + ".";
    }).join(" ");
  }

  /* ---- Drawing ---- */
  function setBadge(svc, key) {
    const b = BADGE[key];
    svc.li.dataset.state = key;
    svc.badge.className = "badge " + b.tone;
    svc.badge.innerHTML = '<span class="icon" aria-hidden="true">' + ICON[b.icon] + "</span><span>" + b.label + "</span>";
  }

  function renderTrend(svc) {
    const h = svc.history;
    if (h.length < 2) { svc.trend.hidden = true; return; }
    svc.bars.textContent = "";
    const count = { ok: 0, slow: 0, down: 0 };
    h.forEach(s => {
      const bar = document.createElement("span");
      bar.className = "status-bar";
      bar.dataset.s = s;
      svc.bars.appendChild(bar);
      count[s]++;
    });
    const parts = [];
    if (count.ok) parts.push(count.ok + " reachable");
    if (count.slow) parts.push(count.slow + " slow");
    if (count.down) parts.push(count.down + " can’t reach");
    svc.bars.setAttribute("aria-label", "Last " + h.length + " checks on this device: " + parts.join(", "));
    svc.trendText.textContent = "Last " + h.length + " checks";
    svc.trend.hidden = false;
  }

  function setSummary(state, head, text) {
    if (summary.dataset.state !== state) {
      summary.dataset.state = state;
      summaryIcon.innerHTML = SUMMARY_ICON[state];
    }
    if (headline.textContent !== head) headline.textContent = head;
    if (sub.textContent !== text) sub.textContent = text;
  }

  function summarise(states) {
    const down = services.filter(s => states[s.id] === "down");
    const slow = services.filter(s => states[s.id] === "slow");
    if (down.length === services.length) {
      return ["down", "No services can be reached",
        "Check your internet connection. If other websites work, 29 World™ may be having problems, so try again in a few minutes."];
    }
    if (down.length) {
      return ["issue", down.length === 1 ? "One service can’t be reached" : "Some services can’t be reached",
        quoted(down) + " can’t be reached from this device. See what to try below."];
    }
    if (slow.length) {
      return ["slow", slow.length === 1 ? "One service is slow" : "Some services are slow",
        quoted(slow) + (slow.length === 1 ? " is" : " are") + " answering slowly, so pages may be slow to load or save."];
    }
    return ["ok", "All services are reachable", "Every service answered quickly from this device."];
  }

  function showOffline() {
    services.forEach(svc => {
      setBadge(svc, "offline");
      svc.ms.textContent = "";
      svc.detail.hidden = true;
    });
    setSummary("offline", "This device is offline",
      "Reconnect to Wi-Fi or mobile data. Checks start again when you’re back online.");
    checkedEl.textContent = "Not checked while offline.";
  }

  /* ---- Running the checks ---- */
  let running = false;
  let pendingCheck;
  let recheckOnFinish = false;
  let connectionVersion = 0;
  let lastRun = 0;
  let firstDone = false;

  function setBusy(busy) {
    refreshBtn.setAttribute("aria-disabled", busy ? "true" : "false");
    refreshBtn.setAttribute("aria-busy", busy ? "true" : "false");
    refreshLabel.textContent = busy ? "Checking…" : "Check again";
  }

  async function run() {
    if (running) return;
    running = true;
    const version = connectionVersion;
    let timer;
    setBusy(true);
    if (!firstDone) summary.setAttribute("aria-busy", "true");
    try {
      if (navigator.onLine === false) { showOffline(); return; }
      pendingCheck = new AbortController();
      timer = setTimeout(() => pendingCheck.abort(), TIMEOUT_MS);
      const results = await Promise.all(services.map(svc => checkService(svc, pendingCheck.signal)));
      /* If the connection dropped while checking, don't blame the services. */
      if (version !== connectionVersion) return;
      if (navigator.onLine === false) { showOffline(); return; }
      const states = {};
      results.forEach(r => {
        const key = stateOf(r);
        const svc = r.svc;
        states[svc.id] = key;
        setBadge(svc, key);
        svc.ms.textContent = key === "down" ? "–" : fmtMs(r.ms);
        svc.detail.hidden = key !== "down";
        if (key === "down") svc.detail.textContent = describeFailure(r);
        svc.history.push(key);
        if (svc.history.length > HISTORY_MAX) svc.history.shift();
        renderTrend(svc);
      });
      const s = summarise(states);
      setSummary(s[0], s[1], s[2]);
      lastRun = Date.now();
      firstDone = true;
      checkedEl.textContent = "Last checked at " +
        new Date(lastRun).toLocaleTimeString([], { hour: "numeric", minute: "2-digit", second: "2-digit" }) + ".";
    } catch (err) {
      if (version === connectionVersion) setSummary("offline", "The checks couldn’t run", "Reload this page and try again.");
    } finally {
      clearTimeout(timer);
      pendingCheck = null;
      running = false;
      setBusy(false);
      summary.removeAttribute("aria-busy");
      if (recheckOnFinish) {
        recheckOnFinish = false;
        run();
      }
    }
  }

  refreshBtn.addEventListener("click", run);
  window.addEventListener("online", () => {
    connectionVersion++;
    if (running) recheckOnFinish = true;
    else run();
  });
  window.addEventListener("offline", () => {
    connectionVersion++;
    recheckOnFinish = false;
    pendingCheck?.abort();
    showOffline();
  });
  window.addEventListener("pageshow", e => { if (e.persisted) run(); });
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && Date.now() - lastRun >= REFRESH_MS) run();
  });
  setInterval(() => { if (!document.hidden) run(); }, REFRESH_MS);

  $("statusUnavailable").hidden = true;
  summary.closest(".status-main").dataset.ready = "true";
  summary.hidden = false;
  actions.hidden = false;
  run();

  /* ---- Addresses for school IT: copy the list (works without clipboard permission too) ---- */
  const copyBox = $("statusCopy");
  const copyBtn = $("copyHostsBtn");
  const copyMsg = $("copyHostsMsg");
  const hostEls = document.querySelectorAll("#statusHosts code");
  if (copyBox && copyBtn && copyMsg && hostEls.length) {
    const text = Array.from(hostEls, el => el.textContent.trim()).join("\n");
    let messageTimer;
    const say = t => {
      copyMsg.textContent = t;
      clearTimeout(messageTimer);
      messageTimer = setTimeout(() => { copyMsg.textContent = ""; }, 3500);
    };
    const legacy = () => {
      const focused = document.activeElement;
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.setAttribute("readonly", "");
      ta.style.cssText = "position:fixed;top:0;left:0;opacity:0;";
      document.body.appendChild(ta);
      ta.select();
      ta.setSelectionRange(0, text.length);
      let ok = false;
      try { ok = document.execCommand("copy"); } catch (_) { /* fall through */ }
      document.body.removeChild(ta);
      focused?.focus?.();
      return ok;
    };
    const done = ok => say(ok ? "Addresses copied." : "Couldn’t copy them. Select the list and copy it by hand.");
    copyBtn.addEventListener("click", () => {
      if (typeof navigator.clipboard?.writeText === "function" && window.isSecureContext) {
        navigator.clipboard.writeText(text).then(() => done(true), () => done(legacy()));
      } else {
        done(legacy());
      }
    });
    copyBox.hidden = false;
  }
})();
