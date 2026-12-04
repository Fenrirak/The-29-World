/* 29 World™ — offline support.
   Registers the service worker (notif-sw.js) on every page so the app shell is saved
   for fast, flaky-Wi-Fi-friendly loading, and shows a small banner while the device has
   no connection. Money actions need the internet, so the banner says changes can't save. */
(function () {
  "use strict";

  if ("serviceWorker" in navigator && window.isSecureContext) {
    let registration = null;
    let registrationFailed = false;
    const register = () => {
      if (registration) return;
      registrationFailed = false;
      registration = navigator.serviceWorker.register("notif-sw.js?v=e8f45140")
        .catch(() => { registrationFailed = true; })
        .finally(() => { registration = null; });
    };
    window.addEventListener("online", () => { if (registrationFailed) register(); });
    const onHomepage = document.body?.id === "home";
    let registrationTimer;
    const afterLoad = () => {
      // Give a first-time visitor a moment to open Log in before precaching begins.
      if (onHomepage && !navigator.serviceWorker.controller) {
        clearTimeout(registrationTimer);
        registrationTimer = setTimeout(register, 1500);
      } else {
        register();
      }
    };
    if (onHomepage) {
      window.addEventListener("pagehide", () => clearTimeout(registrationTimer));
      window.addEventListener("pageshow", e => { if (e.persisted && !navigator.serviceWorker.controller) afterLoad(); });
    }
    if (document.readyState === "complete") afterLoad();
    else window.addEventListener("load", afterLoad, { once: true });
  }

  var bar = null, hideTimer = null;
  function ensureBar() {
    if (bar) return bar;
    bar = document.createElement("div");
    bar.id = "t29OfflineBar";
    bar.setAttribute("role", "status");
    bar.setAttribute("aria-live", "polite");
    bar.style.cssText = "position:fixed;left:50%;transform:translateX(-50%);bottom:calc(14px + env(safe-area-inset-bottom,0px));" +
      "z-index:99999;max-width:min(92vw,460px);padding:10px 16px;border-radius:12px;font:600 14px/1.35 system-ui,-apple-system,'Segoe UI',sans-serif;" +
      "text-align:center;box-shadow:var(--shadow-pop);color:var(--on-fill);background:var(--navy-900);border:1px solid var(--line);display:none;";
    document.body.appendChild(bar);
    return bar;
  }
  function show(text, bg) {
    var b = ensureBar();
    clearTimeout(hideTimer);
    b.textContent = text;
    b.style.background = bg;
    b.style.display = "block";
  }
  function goOffline() {
    document.documentElement.classList.add("t29-offline");
    show("You're offline. Changes can't be saved until you're back online.", "var(--coral-fill-dark)");
  }
  function goOnline() {
    document.documentElement.classList.remove("t29-offline");
    if (!bar || bar.style.display === "none") return;
    show("Back online.", "var(--mint-fill-dark)");
    hideTimer = setTimeout(function () { bar.style.display = "none"; }, 2500);
  }
  function init() {
    window.addEventListener("offline", goOffline);
    window.addEventListener("online", goOnline);
    if (navigator.onLine === false) goOffline();
  }
  if (document.body) init(); else document.addEventListener("DOMContentLoaded", init);
})();
