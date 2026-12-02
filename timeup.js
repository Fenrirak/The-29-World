// This page is intentionally the one place that calls requireLogin with
// { skipTimeLimit: true } — it needs to load even though the student IS
// currently over their limit, and it must never itself start the time
// tracker (sitting on the lockout screen shouldn't burn any of tomorrow's
// allowance). It re-checks the limit status itself, purely to decide
// whether to bounce the student back in (e.g. the day rolled over while
// this tab was left open) — again using only the doc it already fetched,
// no extra read.
let CURRENT;

async function init() {
  const u = await requireLogin({ skipTimeLimit: true });
  if (!u) return;
  if (u.role !== "student") { window.location.href = "teacher-home.html"; return; }
  CURRENT = u;

  paintIconSlots();
  document.getElementById("clockIcon").innerHTML = icon("history", 40);
  document.getElementById("whoami").textContent = u.name;

  if (!timeLimitStatus(u).reached) {
    // Limit no longer applies (teacher removed it, or a new day started) —
    // send them straight back in instead of leaving them stuck here.
    window.location.replace("student.html");
    return;
  }

  renderExemptionBox(u);
  t29PageReady();

  // In case the student just leaves this tab open, notice when the teacher lifts the limit or
  // answers a pending request. Both arrive as a change to this student's own document, so a live
  // listener picks them up at once and costs nothing while nothing changes (it used to re-read
  // the document every 15 seconds). The day rolling over is a clock event, not a data change, so
  // that is re-checked against the document we already hold, once a minute, with no read at all.
  let latest = u;
  const recheck = () => {
    if (timeLimitStatus(latest).reached) return true;
    window.location.replace("student.html");
    return false;
  };
  const applyUpdate = fresh => {
    if (!fresh) return;
    latest = fresh;
    if (recheck()) renderExemptionBox(latest);
  };
  setInterval(recheck, 60000);
  window.addEventListener("pageshow", recheck);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) recheck(); });

  let fallbackTimer = null;
  t29WatchDoc("users", CURRENT.username, (fresh, info) => {
    if (info && info.error) {
      if (!fallbackTimer) {
        fallbackTimer = setInterval(() => {
          getUser(CURRENT.username).then(applyUpdate).catch(() => {});
        }, 15000);
      }
      return;
    }
    applyUpdate(fresh);
  });
}

function renderExemptionBox(u) {
  const limitMin = u.dailyLimitMinutes;
  document.getElementById("explainText").textContent =
    `Your teacher has set a daily limit of ${limitMin} minute${limitMin === 1 ? "" : "s"} on 29 World™, and you've used it all up for today.`;
  document.getElementById("resetNote").textContent = "Your time resets at midnight. Come back tomorrow.";

  const box = document.getElementById("exemptionBox");
  const state = timeExemptionState(u);
  if (state === "pending") {
    box.innerHTML = `<p class="muted-small">Your request for more time has been sent. Waiting on your teacher.</p>`;
  } else if (state === "declined") {
    box.innerHTML = `<p class="muted-small">Your teacher declined your request for more time today. You can ask again tomorrow.</p>`;
  } else {
    box.innerHTML = `
      <p class="muted-small">Need a bit more time today? You can ask your teacher.</p>
      <button class="btn small gold" onclick="sendExemptionRequest()" id="exemptionBtn">${icon("send", 13)} Request more time</button>
      <div id="exemptionMsg"></div>
    `;
  }
}

async function sendExemptionRequest() {
  const btn = document.getElementById("exemptionBtn");
  if (btn) btn.disabled = true;
  try {
    const res = await requestTimeExemption(CURRENT.username);
    if (!res.ok) throw new Error(res.error || "Couldn’t send the request. Please try again.");
    // A successful request is pending even if the following read is offline.
    if (btn?.isConnected) document.getElementById("exemptionBox").textContent = "Your request for more time has been sent. Waiting on your teacher.";
  } catch (err) {
    const msg = document.getElementById("exemptionMsg");
    if (msg) {
      msg.className = "error-msg";
      msg.setAttribute("role", "alert");
      msg.textContent = err?.message || "Couldn’t send the request. Check your connection and try again.";
    }
    if (btn) btn.disabled = false;
  }
}

document.addEventListener("DOMContentLoaded", init);

