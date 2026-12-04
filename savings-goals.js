/* ================================================================================
   Savings goals card — shared by the student dashboard (student.html) and the
   Bank page (bank.html). Each page only needs an empty
   <div class="card" id="goalsCard"></div> where the card should go; this file
   fills it in and handles every button on it. The goal data itself (adding,
   removing, progress) lives in "Savings goals" in data-money.js.

   Load order: after the data-*.js files, before the page's own script. The
   page's own script must define `CURRENT` (the signed-in user) and `render()`
   (redraws the page) — both student.js and bank.js already do — and call
   renderGoals(me) from its render().
================================================================================ */

const GOAL_CELEBRATIONS = new Map();
let GOAL_ACTION_PENDING = false;

// Fills in the card's fixed parts once. Runs as soon as this file loads
// (defer scripts run after the page is parsed), so the card never shows up
// empty while the page's data is still loading.
function buildGoalsCard() {
  const card = document.getElementById("goalsCard");
  if (!card || document.getElementById("goalList")) return;
  // On the Bank page the Savings account is right there on the same page;
  // everywhere else, link to it.
  const savingsRef = document.getElementById("acctCard")
    ? "your Savings account (above)"
    : `your <a href="bank.html">Savings account</a>`;
  card.innerHTML = `
    <div class="flex-between">
      <h2 id="hGoals">${icon("target", 18)} My savings goals</h2>
      <button class="btn small gold" type="button" id="addGoalBtn" aria-controls="goalForm" aria-expanded="false">Add a goal</button>
    </div>
    <p class="muted-small" style="margin-top:0;">Money in ${savingsRef} counts towards your goals. Your top goal fills up first.<span id="goalsClosedNote" class="hidden"> Your Savings Account is closed right now, so your goals can't fill up until you open it again on the Bank page.</span></p>
    <div id="goalList" tabindex="-1"></div>
    <p class="muted-small hidden" id="noGoals">No goals yet. What are you saving up for? A new bike, a phone, a house deposit…</p>
    <form id="goalForm" class="hidden">
      <div class="grid grid-2">
        <div>
          <label for="goalName">What are you saving for?</label>
          <input id="goalName" maxlength="40" placeholder="e.g. New bike" required>
        </div>
        <div>
          <label for="goalTarget">How much does it cost?</label>
          <input id="goalTarget" type="number" min="0.01" max="${MAX_SAVINGS_GOAL_AMOUNT}" step="0.01" placeholder="e.g. 120" required>
        </div>
      </div>
      <button class="btn" type="submit" id="goalSaveBtn">Save goal</button>
      <button class="btn secondary small" type="button" id="goalCancelBtn">Cancel</button>
      <div id="goalMsg" role="status"></div>
    </form>
  `;
  card.querySelector("#addGoalBtn").addEventListener("click", () => toggleGoalForm(true));
  card.querySelector("#goalCancelBtn").addEventListener("click", () => toggleGoalForm(false));
  card.querySelector("#goalForm").addEventListener("submit", submitGoal);
  card.querySelector("#goalList").addEventListener("click", e => {
    const button = e.target.closest("button[data-goal-action]");
    if (!button || GOAL_ACTION_PENDING) return;
    button.focus({ preventScroll: true });
    const row = button.closest("[data-goal-id]");
    if (button.dataset.goalAction === "move") moveGoalUpClick(row.dataset.goalId);
    else removeGoalClick(row.dataset.goalId, row.querySelector(".goal-name").textContent);
  });
}
buildGoalsCard();

// Progress comes straight from the Savings balance on the user doc the
// page's render() already read — no extra reads.
function renderGoals(me) {
  buildGoalsCard();
  const list = document.getElementById("goalList");
  if (!list || !me) return;
  const goals = savingsGoalProgress(me);
  const closedNote = document.getElementById("goalsClosedNote");
  if (closedNote) closedNote.classList.toggle("hidden", !acctDefaultClosed(me, "savings"));
  document.getElementById("noGoals").classList.toggle("hidden", goals.length > 0);
  document.getElementById("addGoalBtn").classList.toggle("hidden", goals.length >= MAX_SAVINGS_GOALS);
  const signature = JSON.stringify(goals);
  if (list.dataset.goalSignature !== signature) {
    list.dataset.goalSignature = signature;
    const focused = list.contains(document.activeElement) ? document.activeElement : null;
    const activeRow = focused?.closest("[data-goal-id]");
    const activeIndex = activeRow ? [...list.children].indexOf(activeRow) : -1;
    list.innerHTML = goals.map((g, i) => `
    <div class="goal-row${g.reached ? " reached" : ""}" data-goal-id="${escapeHtml(g.id)}">
      <div class="goal-head">
        <strong class="goal-name">${escapeHtml(g.name)}</strong>
        ${g.reached ? `<span class="badge mint">${icon("target", 12)} Reached!</span>` : ""}
        <span class="goal-amounts">${fmtMoney(g.saved)} of ${fmtMoney(g.target)}</span>
      </div>
      <div class="rpt-bar-track goal-track" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${g.pct}" aria-label="${escapeHtml(g.name)}: ${g.pct}% saved">
        <div class="rpt-bar-fill ${g.reached ? "mint" : "gold"}" style="width:${g.pct}%"></div>
      </div>
      <div class="goal-foot">
        <span class="muted-small">${g.reached
          ? "You've saved enough! Withdraw it from Savings to buy it, or keep it growing."
          : `${fmtMoney(g.target - g.saved)} to go`}</span>
        <span class="goal-actions">
          ${i > 0 ? `<button type="button" class="link-btn" aria-label="Move ${escapeHtml(g.name)} up" data-goal-action="move">Move up</button>` : ""}
          <button type="button" class="link-btn" aria-label="Remove ${escapeHtml(g.name)}" data-goal-action="remove">Remove</button>
        </span>
      </div>
    </div>
    `).join("");
    if (activeRow) {
      const rows = [...list.children];
      const matching = rows.find(row => row.dataset.goalId === activeRow.dataset.goalId);
      const row = matching || rows[Math.min(activeIndex, rows.length - 1)];
      const action = focused.dataset.goalAction;
      const button = [...(row?.querySelectorAll("[data-goal-action]") || [])].find(control => control.dataset.goalAction === action);
      const fallback = row?.querySelector("button") || document.getElementById("addGoalBtn");
      (button || fallback).focus({ preventScroll: true });
    }
  }
  celebrateNewlyReachedGoals(me.username, goals);
}

// A little "well done" the first time each goal is reached (remembered per
// device, and shared by both pages, so it isn't repeated on every refresh).
function celebrateNewlyReachedGoals(username, goals) {
  if (!username) return;
  const key = "t29_goals_reached_" + username;
  let stored = "", saved;
  try { stored = localStorage.getItem(key) || ""; saved = JSON.parse(stored); } catch { /* Retain the in-page copy. */ }
  const active = new Set(goals.map(g => g.id));
  const seen = new Set([...(GOAL_CELEBRATIONS.get(key) || []), ...(Array.isArray(saved) ? saved : [])].filter(id => active.has(id)));
  goals.filter(g => g.reached && !seen.has(g.id)).forEach(g => {
    seen.add(g.id);
    t29Toast(`Goal reached: ${g.name}! You've saved ${fmtMoney(g.target)}.`, { type: "success", duration: 6000 });
  });
  GOAL_CELEBRATIONS.set(key, seen);
  const next = JSON.stringify([...seen]);
  if (next !== stored) {
    try { localStorage.setItem(key, next); } catch { /* The in-page copy still works. */ }
  }
}

function toggleGoalForm(show) {
  const add = document.getElementById("addGoalBtn");
  document.getElementById("goalForm").classList.toggle("hidden", !show);
  document.getElementById("goalMsg").textContent = "";
  add.setAttribute("aria-expanded", String(show));
  const focus = show ? document.getElementById("goalName")
    : add.classList.contains("hidden") ? document.getElementById("goalList") : add;
  focus.focus();
}

async function submitGoal(e) {
  e.preventDefault();
  if (GOAL_ACTION_PENDING || !CURRENT?.username) return;
  GOAL_ACTION_PENDING = true;
  const btn = document.getElementById("goalSaveBtn");
  const cancel = document.getElementById("goalCancelBtn");
  const msg = document.getElementById("goalMsg");
  btn.disabled = true;
  cancel.disabled = true;
  msg.className = "muted-small";
  msg.textContent = "Saving…";
  try {
    const res = await addSavingsGoal(CURRENT.username, document.getElementById("goalName").value, document.getElementById("goalTarget").value);
    if (!res.ok) throw new Error(res.error);
    document.getElementById("goalForm").reset();
    await renderSavedGoals();
    toggleGoalForm(false);
  } catch (error) {
    msg.className = "error-msg";
    msg.textContent = error.message || "Couldn't save your goal. Please try again.";
    btn.disabled = false;
    btn.focus({ preventScroll: true });
  } finally {
    GOAL_ACTION_PENDING = false;
    btn.disabled = false;
    cancel.disabled = false;
  }
}

async function renderSavedGoals() {
  try { await render(); }
  catch { t29Toast("Your goal was saved. Reload to see the latest changes.", { type: "info" }); }
}

async function changeGoal(action) {
  if (GOAL_ACTION_PENDING || !CURRENT?.username) return;
  GOAL_ACTION_PENDING = true;
  try {
    const res = await action(CURRENT.username);
    if (!res) return;
    if (!res.ok) throw new Error(res.error);
    await renderSavedGoals();
  } catch (error) {
    t29Toast(error.message || "Couldn't save your goal. Please try again.", { type: "error" });
  } finally {
    GOAL_ACTION_PENDING = false;
  }
}

function removeGoalClick(goalId, name) {
  return changeGoal(async username => {
    if (!await t29Confirm(`Remove your goal "${name}"? Your savings stay exactly where they are.`)) return;
    return removeSavingsGoal(username, goalId);
  });
}

function moveGoalUpClick(goalId) {
  return changeGoal(username => moveSavingsGoalUp(username, goalId));
}
