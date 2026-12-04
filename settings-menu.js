/* ===================== 29 World™ — Settings menu (always loaded) =====================
   Builds and drives the gear-icon "Settings" popover (Sidebar navigation
   switch, Change password). This file is small and is the ONE settings-
   related file every page with a #settingsBtn loads unconditionally — it
   has to be, since it's what lets someone turn a feature on in the first
   place.

   The actual feature code lives in:
     - sidebar-nav.js  / sidebar-nav.css   (side-panel layout + drawer)

   That bundle is only fetched when the feature is already on for this
   visitor (via the loader in each page's <head>) or the instant someone
   flips its switch here (see smLoadFeature below) — never "just in case".
   That's what keeps a phone that has never touched the setting from
   downloading the bundle.

   Whether the Sidebar navigation row shows up at all is controlled by
   `window.T29_HAS_SIDEBAR`, set inline in <head> only on pages that offer
   it (mirrors the old `typeof sbIsOn === "function"` guard, but doesn't
   require sidebar-nav.js to already be loaded to make that decision).
================================================================================ */

var SB_STORAGE_KEY = "t29-sidebar-nav";
var DM_STORAGE_KEY = "t29-dark-mode";

function smReadFlag(key) {
  try {
    return localStorage.getItem(key) === "1";
  } catch (e) {
    return false;
  }
}

function smHasSidebar() {
  return window.T29_HAS_SIDEBAR === true;
}

// Dark mode is plain CSS baked into style.css (loaded on every page
// already) — unlike the sidebar feature there's no separate bundle to
// fetch, so switching it on/off is just a class + a stored flag.
function dmSetOn(on) {
  document.documentElement.classList.toggle("dark-mode", !!on);
  try { localStorage.setItem(DM_STORAGE_KEY, on ? "1" : "0"); } catch (e) {}
}

const SM_BUNDLES = {
  sb: { css: "sidebar-nav.css?v=b6fec886", js: "sidebar-nav.js?v=f0326b19", setter: "sbSetOn" }
};

// Loads a feature's CSS+JS the first time it's needed (idempotent — safe to
// call even if the page's <head> loader already injected it, or if it's
// requested twice in a row before the first request finishes).
async function smLoadFeature(name) {
  const bundle = SM_BUNDLES[name];
  async function asset(tag, attr, url) {
    let element = document.querySelector(`${tag}[${attr}="${url}"]`);
    if (tag === "link" ? element?.sheet : typeof window[bundle.setter] === "function") return;
    if (!element) {
      element = document.createElement(tag);
      if (tag === "link") element.rel = "stylesheet";
      element.setAttribute(attr, url);
    }
    await new Promise((resolve, reject) => {
      element.addEventListener("load", resolve, { once: true });
      element.addEventListener("error", () => {
        element.remove();
        reject(new Error("The navigation files could not be loaded. Please try again."));
      }, { once: true });
      if (!element.isConnected) document.head.appendChild(element);
    });
  }
  await asset("link", "href", bundle.css);
  await asset("script", "src", bundle.js);
}

// The sidebar is on by default on phones/small tablets until someone
// switches it off (see sbIsOn() in sidebar-nav.js and the loader in each
// page's <head>) — so "is it on" isn't just "is the flag 1" for it.
function smIsTeacher() {
  try { return window.T29_TEACHER_PAGE === true || localStorage.getItem("t29-role") === "teacher"; }
  catch (e) { return window.T29_TEACHER_PAGE === true; }
}
function smSidebarIsOn() {
  try {
    const flag = localStorage.getItem(SB_STORAGE_KEY);
    if (flag !== null) return flag === "1";
  } catch (e) {
    return document.documentElement.classList.contains("sidebar-nav");
  }
  return smIsTeacher() || (!!window.matchMedia && window.matchMedia("(max-width: 900px)").matches);
}

function smWireToggle(cb, name, storageKey) {
  if (!cb) return;
  cb.checked = name === "sb" ? document.documentElement.classList.contains("sidebar-nav") : smReadFlag(storageKey);
  cb.addEventListener("change", async () => {
    const on = cb.checked;
    cb.disabled = true;
    try {
      await smLoadFeature(name);
      window[SM_BUNDLES[name].setter](on);
      const pop = document.getElementById("t29SettingsPopover"), gear = document.getElementById("settingsBtn");
      if (pop && gear && !pop.classList.contains("hidden")) smPositionPopover(pop, gear);
    } catch (err) {
      cb.checked = document.documentElement.classList.contains("sidebar-nav");
      if (typeof t29Toast === "function") t29Toast(err.message, { type: "error" });
    } finally {
      cb.disabled = false;
    }
  });
}

function smKeysDesc() {
  const off = typeof t29ShortcutsOn === "function" && !t29ShortcutsOn();
  return off ? "See every key. Shortcuts are switched off right now."
    : 'See every key, or press <kbd class="t29-kbd">?</kbd> or <kbd class="t29-kbd">/</kbd> any time.';
}

function smInjectCss() {
  if (document.getElementById("t29SettingsMenuCss")) return;
  const st = document.createElement("style");
  st.id = "t29SettingsMenuCss";
  st.textContent = `
.sm-divider{height:1px;background:var(--line);margin:14px 0;} /* same rhythm as style.css's adjacent-row rule */
#t29DeviceAlertsHost:empty{display:none;}
.sm-divider:has(+ #t29DeviceAlertsHost:empty){display:none;}
/* Spotlight: draws the eye to the one switch a prompt is asking for */
.settings-popover-row.sm-spot{border-radius:12px;outline:3px solid var(--gold);outline-offset:6px;animation:smSpotRing .9s ease-in-out 3;}
.sm-spot .lg-switch-track{animation:smSpotTrack .9s ease-in-out 3;}
.sm-spot-tag{display:block;width:fit-content;margin:5px 0 1px;padding:1px 8px;border-radius:var(--sw-s,12px 1px 12px 1px / 9px 1px 9px 1px);background:var(--gold);color:var(--navy-900);font-size:.68rem;font-weight:800;letter-spacing:.04em;vertical-align:middle;white-space:nowrap;}
@keyframes smSpotRing{0%,100%{outline-color:var(--gold);outline-offset:6px;}50%{outline-color:transparent;outline-offset:11px;}}
@keyframes smSpotTrack{0%,100%{box-shadow:0 0 0 0 rgba(240,180,41,.0);}50%{box-shadow:0 0 0 6px rgba(240,180,41,.55);}}
@media (prefers-reduced-motion:reduce){.settings-popover-row.sm-spot,.sm-spot .lg-switch-track{animation:none;}}`;
  document.head.appendChild(st);
}

function smBuildPopover() {
  if (document.getElementById("t29SettingsPopover")) return document.getElementById("t29SettingsPopover");

  const pop = document.createElement("div");
  pop.id = "t29SettingsPopover";
  pop.className = "settings-popover hidden";
  pop.setAttribute("role", "dialog");
  pop.setAttribute("aria-label", "Display settings");

  // Each setting is its own block; they're joined with a divider so every
  // row is visually separated (blocks that don't apply here are skipped).
  const rows = [
    `<div class="settings-popover-row">
      <div class="settings-popover-text">
        <div class="settings-popover-title">Dark mode</div>
        <div class="settings-popover-desc">Switch to a dark theme. Easier on the eyes in low light.</div>
      </div>
      <label class="lg-switch">
        <input type="checkbox" id="t29DarkModeToggle" aria-label="Dark mode">
        <span class="lg-switch-track"><span class="lg-switch-thumb"></span></span>
      </label>
    </div>`,
    smHasSidebar() ? `<div class="settings-popover-row">
      <div class="settings-popover-text">
        <div class="settings-popover-title">Sidebar navigation</div>
        <div class="settings-popover-desc">Show the menu as a side panel instead of the top bar. A slide-out menu on phones (${smIsTeacher() ? "on by default for teachers too" : "on by default there"}).</div>
      </div>
      <label class="lg-switch">
        <input type="checkbox" id="t29SidebarNavToggle" aria-label="Sidebar navigation">
        <span class="lg-switch-track"><span class="lg-switch-thumb"></span></span>
      </label>
    </div>` : "",
    // Notifications get their own section. Filled in by notifications.js
    // (students only — it stays empty for teachers, and its divider hides).
    `<div id="t29DeviceAlertsHost" data-style="row"></div>`,
    typeof t29ShowShortcuts === "function" && typeof t29HasKeyboard === "function" && t29HasKeyboard() ? `<div class="settings-popover-row" id="t29KeysRow" role="button" tabindex="0" style="cursor:pointer;">
      <div class="settings-popover-text">
        <div class="settings-popover-title">Keyboard shortcuts</div>
        <div class="settings-popover-desc" id="t29KeysDesc">${smKeysDesc()}</div>
      </div>
      <span aria-hidden="true" style="color:var(--muted);font-size:1.1rem;">›</span>
    </div>` : "",
    typeof t29ShowShortcuts === "function" && typeof t29HasKeyboard === "function" && t29HasKeyboard() ? `<div class="settings-popover-row">
      <div class="settings-popover-text">
        <div class="settings-popover-title">Use keyboard shortcuts</div>
        <div class="settings-popover-desc">Turn off if keys like S, D or the arrow keys get in your way.</div>
      </div>
      <label class="lg-switch">
        <input type="checkbox" id="t29KeysToggle" aria-label="Use keyboard shortcuts">
        <span class="lg-switch-track"><span class="lg-switch-thumb"></span></span>
      </label>
    </div>` : "",
    typeof t29TourForThisPage === "function" && t29TourForThisPage() ? `<div class="settings-popover-row" id="t29TourRow" role="button" tabindex="0" style="cursor:pointer;">
      <div class="settings-popover-text">
        <div class="settings-popover-title">Show me around</div>
        <div class="settings-popover-desc">A one-minute tour of this page.</div>
      </div>
      <span aria-hidden="true" style="color:var(--muted);font-size:1.1rem;">›</span>
    </div>` : "",
    `<div class="settings-popover-row" id="t29ChangePasswordRow" role="button" tabindex="0" style="cursor:pointer;">
      <div class="settings-popover-text">
        <div class="settings-popover-title">Change password</div>
        <div class="settings-popover-desc">You'll stay signed in here. Any other device you're logged in on will need to sign back in.</div>
      </div>
      <span aria-hidden="true" style="color:var(--muted);font-size:1.1rem;">›</span>
    </div>`
  ].filter(Boolean);

  smInjectCss();
  pop.innerHTML = `
    <div class="settings-popover-heading">${typeof icon === "function" ? icon("settings", 15) : ""}<span>Settings</span></div>
    ${rows.join('<div class="sm-divider" role="separator"></div>')}
    <div style="border-top:1px solid var(--line);margin-top:8px;padding-top:8px;">
      <a href="https://buymeacoffee.com/29world" target="_blank" rel="noopener" id="t29SupportCreatorRow" style="display:flex;align-items:center;justify-content:center;gap:6px;padding:6px 12px;border-radius:var(--r-2);background:linear-gradient(135deg,var(--gold),var(--gold-dark));color:var(--navy-900);font-weight:800;font-size:var(--fs-sm);text-decoration:none;">☕ Support the Creator</a>
    </div>
  `;

  document.body.appendChild(pop);

  // These rows have button semantics but are not native buttons.
  pop.addEventListener("keydown", e => {
    if (e.key === "Escape") { e.stopPropagation(); smClosePopover(true); return; }
    if (!e.target.matches('.settings-popover-row[role="button"]')) return;
    if (e.key !== "Enter" && e.key !== " ") return;
    e.preventDefault();
    if (!e.repeat) e.target.click();
  });

  // Per-device alerts (students only — renders nothing for teachers). The
  // control lives in notifications.js, which loads on every page.
  if (typeof notifDeviceControl === "function") notifDeviceControl(pop.querySelector("#t29DeviceAlertsHost"));

  const dmToggle = pop.querySelector("#t29DarkModeToggle");
  if (dmToggle) {
    dmToggle.checked = smReadFlag(DM_STORAGE_KEY);
    dmToggle.addEventListener("change", () => dmSetOn(dmToggle.checked));
  }

  if (smHasSidebar()) smWireToggle(pop.querySelector("#t29SidebarNavToggle"), "sb", SB_STORAGE_KEY);

  // tour.js is only loaded on pages that have a tour (the two dashboards).
  const tourRow = pop.querySelector("#t29TourRow");
  if (tourRow) {
    tourRow.addEventListener("click", () => {
      smClosePopover(true);
      t29StartTour();
    });
  }

  const keysRow = pop.querySelector("#t29KeysRow");
  if (keysRow) {
    keysRow.addEventListener("click", () => {
      smClosePopover();
      t29ShowShortcuts();
    });
  }

  const keysToggle = pop.querySelector("#t29KeysToggle");
  if (keysToggle) {
    keysToggle.checked = typeof t29ShortcutsOn === "function" ? t29ShortcutsOn() : true;
    keysToggle.addEventListener("change", () => {
      if (typeof t29SetShortcuts === "function") t29SetShortcuts(keysToggle.checked);
      const d = pop.querySelector("#t29KeysDesc");
      if (d) d.innerHTML = smKeysDesc();
      if (typeof t29Toast === "function") t29Toast(keysToggle.checked ? "Keyboard shortcuts on" : "Keyboard shortcuts off", { duration: 1600 });
    });
  }

  // openPasswordModal() lives in data-core.js (loaded on every page) — the
  // typeof guard is defensive only, in case some future page ever loads
  // this file without the data-*.js files.
  const pwRow = pop.querySelector("#t29ChangePasswordRow");
  if (pwRow) {
    if (typeof openPasswordModal === "function") {
      pwRow.addEventListener("click", () => {
        smClosePopover();
        openPasswordModal();
      });
    } else {
      pwRow.style.display = "none";
    }
  }

  return pop;
}

function smPositionPopover(pop, btn) {
  let rect = btn.getBoundingClientRect();
  // Button not on screen (e.g. tucked in a closed menu): anchor to the top-right corner instead.
  if (!rect.width && !rect.height) rect = { right: window.innerWidth - 10, bottom: 56, top: 56, left: window.innerWidth - 10 };
  const margin = 10;
  pop.classList.remove("hidden");
  const popRect = pop.getBoundingClientRect();

  let left = rect.right - popRect.width;
  left = Math.max(margin, Math.min(left, window.innerWidth - popRect.width - margin));
  let top = rect.bottom + 8;
  if (top + popRect.height > window.innerHeight - margin) {
    top = Math.max(margin, rect.top - popRect.height - 8);
  }

  pop.style.left = `${left}px`;
  pop.style.top = `${top}px`;
}

function smClosePopover(restoreFocus = false) {
  const pop = document.getElementById("t29SettingsPopover");
  const btn = document.getElementById("settingsBtn");
  if (pop) pop.classList.add("hidden");
  if (btn) {
    btn.setAttribute("aria-expanded", "false");
    if (restoreFocus && !btn.closest("[inert]") && btn.getClientRects().length) btn.focus({ preventScroll: true });
  }
  smClearSpotlight();
}

// Flashes the row for one switch so people can see what to flip: it pulses at once, then
// stays ringed until the switch is used or the popover closes.
function smClearSpotlight() {
  document.querySelectorAll("#t29SettingsPopover .sm-spot").forEach(el => el.classList.remove("sm-spot"));
  document.querySelectorAll("#t29SettingsPopover .sm-spot-tag").forEach(el => el.remove());
}
function smSpotlight(inputId) {
  const pop = document.getElementById("t29SettingsPopover");
  const input = pop && pop.querySelector("#" + inputId);
  const row = input && input.closest(".settings-popover-row");
  if (!row) return;
  smClearSpotlight();
  row.classList.add("sm-spot");
  const title = row.querySelector(".settings-popover-title");
  if (title) title.insertAdjacentHTML("beforeend", '<span class="sm-spot-tag">Turn this on</span>');
  input.addEventListener("change", smClearSpotlight, { once: true });
}

// Public: open Settings from anywhere (e.g. the "top bar feeling cramped" prompt).
// Call it AFTER the triggering click finishes (setTimeout 0), otherwise that same
// click bubbles to the outside-click handler below and shuts the popover again.
function t29OpenSettings(opts) {
  const btn = document.getElementById("settingsBtn");
  if (!btn) return false;
  const pop = document.getElementById("t29SettingsPopover");
  if (!pop || pop.classList.contains("hidden")) smOpenPopover(btn);
  window._t29SettingsOpenedAt = Date.now();
  if (opts && opts.spotlight === "sidebar") smSpotlight("t29SidebarNavToggle");
  return true;
}
window.t29OpenSettings = t29OpenSettings;

function smOpenPopover(btn) {
  if (typeof notifClose === "function") notifClose();
  const pop = smBuildPopover();
  // The switches can be stale if something else changed the setting since
  // this popover was built (e.g. the D shortcut for dark mode).
  const dm = pop.querySelector("#t29DarkModeToggle");
  if (dm) dm.checked = document.documentElement.classList.contains("dark-mode");
  const sbCb = pop.querySelector("#t29SidebarNavToggle");
  if (sbCb) sbCb.checked = document.documentElement.classList.contains("sidebar-nav");
  // Browser notification permission can change outside the page.
  if (typeof notifDeviceRepaintAll === "function") notifDeviceRepaintAll();
  smPositionPopover(pop, btn);
  btn.setAttribute("aria-expanded", "true");
  dm?.focus({ preventScroll: true });
}

function smInit() {
  const btn = document.getElementById("settingsBtn");
  if (!btn) return;
  btn.setAttribute("aria-haspopup", "dialog");
  btn.setAttribute("aria-controls", "t29SettingsPopover");
  btn.setAttribute("aria-expanded", "false");

  btn.addEventListener("click", e => {
    e.stopPropagation();
    const pop = document.getElementById("t29SettingsPopover");
    const isOpen = pop && !pop.classList.contains("hidden");
    if (isOpen) {
      smClosePopover(true);
    } else {
      smOpenPopover(btn);
    }
  });

  document.addEventListener("click", e => {
    const pop = document.getElementById("t29SettingsPopover");
    if (!pop || pop.classList.contains("hidden")) return;
    if (pop.contains(e.target) || e.target === btn || btn.contains(e.target)) return;
    // A click on something that was removed mid-click (a dismissed prompt) isn't "outside".
    if (!document.contains(e.target)) return;
    // Just opened from a prompt: ignore clicks still landing from that same tap.
    if (Date.now() - (window._t29SettingsOpenedAt || 0) < 350) return;
    smClosePopover();
  });

  document.addEventListener("keydown", e => {
    if (e.key === "Escape") smClosePopover();
  });

  window.addEventListener("resize", () => {
    const pop = document.getElementById("t29SettingsPopover");
    if (pop && !pop.classList.contains("hidden")) smPositionPopover(pop, btn);
  });

  // Keep in sync if a feature is switched on/off in another tab — loading
  // its bundle first if this tab never has.
  function syncSidebar() {
    if (!smHasSidebar()) return;
    if (typeof sbApply === "function") sbApply(smSidebarIsOn());
    else if (smSidebarIsOn()) smLoadFeature("sb").then(() => sbApply(smSidebarIsOn())).catch(() => {});
  }
  const mobile = window.matchMedia("(max-width: 900px)");
  if (mobile.addEventListener) mobile.addEventListener("change", syncSidebar);
  else mobile.addListener(syncSidebar);
  window.addEventListener("storage", e => {
    if (e.key === SB_STORAGE_KEY || e.key === null) syncSidebar();
    if (e.key === DM_STORAGE_KEY || e.key === null) {
      const dark = smReadFlag(DM_STORAGE_KEY);
      document.documentElement.classList.toggle("dark-mode", dark);
      const dmToggle = document.getElementById("t29DarkModeToggle");
      if (dmToggle) dmToggle.checked = dark;
    }
  });
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", smInit);
} else {
  smInit();
}
