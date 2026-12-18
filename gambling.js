/* ===================== Performance tiers ===================== */
// Sets <html data-perf="high|mid|low">. CSS reads it to strip effects;
// JS reads PERF.tier / PERF.delayScale to cut timers and spin length.
// Setting: a 4-stop slider (saved in localStorage): Auto | Low | Medium | High. Manual
// choices are fixed. Auto = OS reduced-motion / data-saver > hardware
// hints > ~500ms frame-rate probe > a live monitor that can only downgrade.
const PERF = {
  tier: "high",
  delayScale: 1,
  KEY: "t29-perf-mode", // "auto" | "low" | "mid" | "high"
  OLD_KEY: "t29-reduce-effects", // legacy checkbox: "1" = low, "0" = high
  ORDER: ["high", "mid", "low"],
  SCALE: { high: 1, mid: 0.75, low: 0.5 },
  set(t) {
    if (this.tier === t && document.documentElement.dataset.perf === t) return;
    this.tier = t;
    this.delayScale = this.SCALE[t];
    document.documentElement.dataset.perf = t;
    this.updateUI();
  },
  MODES: ["auto", "low", "mid", "high"], // slider stops, left to right
  NAMES: { auto: "Auto", low: "Low", mid: "Medium", high: "High" },
  HINTS: {
    low: "Simplest animations, fastest dealing.",
    mid: "Lighter animations, quicker dealing.",
    high: "Full animations and effects."
  },
  // Syncs the slider (thumb, fill, labels, hint) with the current setting.
  updateUI() {
    const root = document.getElementById("perfControl");
    if (!root) return;
    const m = this.mode(), i = this.MODES.indexOf(m);
    const tier = this.tier || "high", det = this.MODES.indexOf(tier);
    const name = this.NAMES[m] + (m === "auto" ? " · " + this.NAMES[tier] : "");
    root.dataset.mode = m;
    root.style.setProperty("--p", i / 3);
    root.style.setProperty("--d", det / 3);
    document.getElementById("perfHint").textContent = m === "auto"
      ? "Picks for your device. Now " + this.NAMES[tier] + "."
      : this.HINTS[m];
    const sl = document.getElementById("perfSlider");
    sl.value = i;
    sl.setAttribute("aria-valuetext", name);
    root.querySelectorAll(".perf-labels button").forEach((b, k) => {
      b.classList.toggle("active", k === i);
      b.classList.toggle("detected", m === "auto" && k === det);
    });
    root.querySelectorAll(".perf-stops i").forEach((s, k) => s.classList.toggle("on", k <= i));
  },
  choose(m) {
    if (this.stored() === m) return this.updateUI();
    this.save(m);
    if (m === "auto") { this.tier = null; this.init(); } // re-detect from scratch
    else this.set(m);
    this.updateUI();
  },
  downgrade() {
    const i = this.ORDER.indexOf(this.tier);
    if (i < this.ORDER.length - 1) this.set(this.ORDER[i + 1]);
  },
  stored() { try { return localStorage.getItem(this.KEY); } catch (e) { return null; } },
  mode() {
    const s = this.stored();
    if (["auto", "low", "mid", "high"].includes(s)) return s;
    try { // migrate the old "Reduce effects" checkbox
      const old = localStorage.getItem(this.OLD_KEY);
      if (old === "1") return "low";
      if (old === "0") return "high";
    } catch (e) {}
    return "auto";
  },
  save(v) { try { localStorage.setItem(this.KEY, v); } catch (e) {} },
  init() {
    const m = this.mode();
    if (m !== "auto") return this.set(m); // manual choice: no auto-adjusting
    const mq = window.matchMedia && matchMedia("(prefers-reduced-motion: reduce)");
    const saveData = navigator.connection && navigator.connection.saveData;
    if ((mq && mq.matches) || saveData) return this.set("low");
    const cores = navigator.hardwareConcurrency || 4;
    const mem = navigator.deviceMemory || 4;
    this.set(cores <= 2 || mem <= 2 ? "mid" : "high");
    this.probe();
  },
  // Measure real frame times for ~500ms, then keep watching: two
  // consecutive slow seconds (<40fps) drop one tier. Never upgrades.
  probe() {
    const id = this._pid = (this._pid || 0) + 1; // newer probe cancels older
    let last = 0, n = 0, sum = 0, probing = true, frames = 0, winStart = 0, slow = 0;
    const tick = (t) => {
      if (id !== this._pid || this.tier === "low" || this.mode() !== "auto") return; // done, or user took over
      if (document.hidden) { last = 0; winStart = 0; return requestAnimationFrame(tick); }
      if (last) {
        const dt = t - last;
        if (probing) {
          if (++n > 3) sum += dt; // ignore warm-up frames
          if (t - winStart > 500 && n > 8) {
            probing = false;
            const avg = sum / (n - 3);
            if (avg > 28) this.set("low"); else if (avg > 20) this.downgrade();
            winStart = t; frames = 0;
          }
        } else {
          frames++;
          if (t - winStart >= 1000) {
            slow = frames < 40 ? slow + 1 : 0;
            if (slow >= 2) { this.downgrade(); slow = 0; }
            winStart = t; frames = 0;
          }
        }
      }
      if (!winStart) winStart = t;
      last = t;
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  },
  wireToggle() {
    const sl = document.getElementById("perfSlider");
    if (!sl) return;
    this.updateUI();
    sl.addEventListener("input", () => this.choose(this.MODES[+sl.value]));
    document.querySelectorAll("#perfControl .perf-labels button").forEach((b, k) =>
      b.addEventListener("click", () => this.choose(this.MODES[k])));
  }
};
PERF.init();
if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", () => PERF.wireToggle());
else PERF.wireToggle();
// Pause CSS animations while the tab is hidden.
document.addEventListener("visibilitychange", () => document.documentElement.classList.toggle("tab-hidden", document.hidden));
const bjDelay = (ms) => Math.round(ms * PERF.delayScale);

let CURRENT, IS_TEACHER, CLS, MODE = "roulette";
let USER_PICKED_MODE = false;  // true once the user taps a tab, so init() never yanks them back
let BJ_DEAL_SEQ = 0;           // identifies the latest bjDeal() call so a stale one can't reset a newer deal's state
let BJ_DEAL_PENDING = false;
let BJ_DEAL_ID = null;         // id of the last deal request. Kept while its reply is unconfirmed so a retry returns that same round as a normal deal   // true from Deal click until the server round is stored locally

/* ===================== Roulette state/logic ===================== */
let selection = [];
// Remembers the last bet type/selection so it can be re-applied after a
// spin (so the picker doesn't reset every bet). Plain in-memory JS state,
// so it naturally resets to "nothing selected" on page reload/navigation.
let lastBetType = null;
let lastSelection = [];

// European roulette wheel pocket order (clockwise) and colours, used to
// build the spinning-wheel animation shown while a bet is resolving.
const WHEEL_ORDER = [0,32,15,19,4,21,2,25,17,34,6,27,13,36,11,30,8,23,10,5,24,16,33,1,20,14,31,9,22,18,29,7,28,12,35,3,26];
const WHEEL_RED = new Set([1,3,5,7,9,12,14,16,18,19,21,23,25,27,30,32,34,36]);
function wheelPocketColor(n) {
  if (n === 0) return "var(--mint-dark)";
  return WHEEL_RED.has(n) ? "var(--coral-fill)" : "var(--navy-900)";
}
function wheelGradient() {
  const seg = 360 / WHEEL_ORDER.length;
  const stops = WHEEL_ORDER.map((n, i) => `${wheelPocketColor(n)} ${(i * seg).toFixed(3)}deg ${((i + 1) * seg).toFixed(3)}deg`);
  return `conic-gradient(${stops.join(",")})`;
}

// Shows an animated roulette wheel that spins for ~15 seconds and settles
// on `number` (already determined server-side by placeRouletteBet), then
// resolves once the reveal has been shown briefly.
function showRouletteAnimation(number) {
  return new Promise(resolve => {
    const seg = 360 / WHEEL_ORDER.length;
    const idx = WHEEL_ORDER.indexOf(number);
    const pocketAngle = idx * seg + seg / 2;

    // The numbers sit on a ring whose radius depends on how big the wheel actually is on this screen,
    // so they're positioned (and the tiles sized) from the measured stage once it's in the page — see
    // layoutNumbers() below — instead of guessing from the window width, which put the wheel off-centre
    // on phones.
    let numbersHtml = "";
    WHEEL_ORDER.forEach((n, i) => {
      const angle = i * seg + seg / 2;
      numbersHtml += `<div class="wheel-number" data-angle="${angle}" style="background:${wheelPocketColor(n)};">${n}</div>`;
    });

    const overlay = document.createElement("div");
    overlay.className = "anw-modal-overlay";
    overlay.id = "wheelOverlay";
    overlay.innerHTML = `
      <div class="anw-modal-card" style="text-align:center;max-width:500px;">
        <h2 style="display:flex;align-items:center;justify-content:center;gap:9px;">${icon("roulette", 24)} Spinning the wheel...</h2>
        <div class="wheel-stage">
          <div class="wheel-rim">
            <div class="wheel-disc" id="wheelDisc" style="background:${wheelGradient()};">
              ${numbersHtml}
            </div>
          </div>
          <div class="wheel-ball-track" id="wheelBallTrack"><div class="wheel-ball"></div></div>
          <div class="wheel-hub"></div>
        </div>
        <p class="muted-small" id="wheelStatus">No peeking. The ball is rolling...</p>
      </div>
    `;
    document.body.appendChild(overlay);

    const stage = overlay.querySelector(".wheel-stage");
    const layoutNumbers = () => {
      const size = stage.clientWidth || 300;
      const radius = 165 * size / 392;
      const tile = size >= 380 ? 34 : Math.max(20, Math.round(size * 0.0714));
      overlay.querySelectorAll(".wheel-number").forEach(el => {
        const a = Number(el.dataset.angle);
        el.style.transform = `rotate(${a}deg) translate(0,${(-radius).toFixed(1)}px) rotate(${-a}deg)`;
        el.style.width = el.style.height = tile + "px";
        el.style.margin = (-tile / 2) + "px";
        el.style.fontSize = Math.round(tile * 0.385) + "px";
      });
    };
    layoutNumbers();
    window.addEventListener("resize", layoutNumbers);

    const disc = document.getElementById("wheelDisc");
    const ballTrack = document.getElementById("wheelBallTrack");
    // Force a reflow so the browser registers the starting transform
    // before we change it, or the transition won't animate.
    void disc.offsetWidth;

    const wheelSpins = 6;
    const ballSpins = 10;
    // The disc rotates so the winning pocket ends up at angle 0 (under the
    // fixed pointer at the top) — pocketAngle cancels out, so it always
    // lands there regardless of which number won.
    const finalWheelRotation = wheelSpins * 360 - pocketAngle;
    // The ball needs to end up at that SAME screen position (angle 0, the
    // pointer) so it visually drops into the now-topmost winning pocket.
    // It must NOT be offset by pocketAngle, or it lands somewhere else.
    const finalBallRotation = -(ballSpins * 360);

    const spinMs = { high: 15000, mid: 10000, low: 6000 }[PERF.tier];
    if (spinMs !== 15000) disc.style.transitionDuration = ballTrack.style.transitionDuration = spinMs + "ms";
    disc.style.transform = `rotate(${finalWheelRotation}deg)`;
    ballTrack.style.transform = `rotate(${finalBallRotation}deg)`;

    setTimeout(() => {
      const status = document.getElementById("wheelStatus");
      if (status) status.textContent = `Landed on ${number}!`;
      setTimeout(() => {
        window.removeEventListener("resize", layoutNumbers);
        overlay.remove();
        resolve();
      }, 1300);
    }, spinMs);
  });
}

function neededCount(type) {
  return { straightUp: 1, split: 2, street: 3, corner: 4, sixLine: 6, oddEven: 0 }[type];
}

function renderPicker() {
  const type = document.getElementById("betType").value;
  // Re-apply the previous bet's selection only if the bet type is the same
  // as last time — otherwise start fresh (old picks wouldn't make sense
  // under a different bet type).
  selection = (type === lastBetType) ? [...lastSelection] : [];
  const area = document.getElementById("pickerArea");

  if (type === "oddEven") {
    area.innerHTML = `
      <div class="row-flex" style="gap:10px;">
        <button class="btn secondary" onclick="pickOddEven('odd')" id="pickOdd">Odd</button>
        <button class="btn secondary" onclick="pickOddEven('even')" id="pickEven">Even</button>
      </div>
    `;
    if (selection[0] === "odd" || selection[0] === "even") {
      document.getElementById(selection[0] === "odd" ? "pickOdd" : "pickEven").classList.add("gold");
    }
    return;
  }

  const need = neededCount(type);
  const layoutNote = type === "straightUp"
    ? "Tap 0, or any number 1-36."
    : "Numbers are laid out in a horizontal table, just like a real roulette table. Pick cells that are actually next to each other (above/below in the same column, or left/right) for a valid bet.";
  area.innerHTML = `
    <p class="muted-small">Pick ${need} number${need === 1 ? "" : "s"}. ${layoutNote} Selected: <span id="pickCount">0</span>/${need}</p>
    <div class="number-table-wrap">
      ${type === "straightUp" ? `<button type="button" class="number-zero" id="num-0">0</button>` : ""}
      <div id="numberGrid" class="number-grid"></div>
    </div>
  `;
  if (type === "straightUp") {
    document.getElementById("num-0").onclick = () => toggleNumber(0, need);
  }
  const grid = document.getElementById("numberGrid");
  for (let n = 1; n <= 36; n++) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "number-cell" + (n % 2 === 0 ? " even-cell" : " odd-cell");
    btn.textContent = n;
    btn.onclick = () => toggleNumber(n, need);
    btn.id = "num-" + n;
    grid.appendChild(btn);
  }

  // Re-mark any restored selection in the freshly-built grid.
  selection.forEach(n2 => {
    const el = document.getElementById("num-" + n2);
    if (el) el.classList.add("selected");
  });
  const countEl = document.getElementById("pickCount");
  if (countEl) countEl.textContent = selection.length;
  lastBetType = type;
  lastSelection = [...selection];
}

function pickOddEven(which) {
  selection = [which];
  document.getElementById("pickOdd").classList.toggle("gold", which === "odd");
  document.getElementById("pickEven").classList.toggle("gold", which === "even");
  lastBetType = "oddEven";
  lastSelection = [...selection];
}

function toggleNumber(n, need) {
  const idx = selection.indexOf(n);
  if (idx >= 0) {
    selection.splice(idx, 1);
  } else {
    if (selection.length >= need) selection.shift(); // drop oldest pick once full
    selection.push(n);
  }
  document.querySelectorAll(".number-cell, .number-zero").forEach(el => el.classList.remove("selected"));
  selection.forEach(n2 => {
    const el = document.getElementById("num-" + n2);
    if (el) el.classList.add("selected");
  });
  const countEl = document.getElementById("pickCount");
  if (countEl) countEl.textContent = selection.length;
  lastBetType = document.getElementById("betType").value;
  lastSelection = [...selection];
}

/* ===================== Quick-bet chips + "Repeat bet" ===================== */
// Edit this list to change the quick-select amounts shown under both bet boxes.
const QUICK_BETS = [10, 20, 50, 100];
// Per-game wiring: the amount <input>, the chip row, the repeat button, and where that game's min/max bet live.
const BET_GAMES = {
  roulette:  { input: "betAmount",   chips: "betChips",   repeat: "repeatBetBtn",   limits: () => CLS && CLS.gambling },
  blackjack: { input: "bjBetAmount", chips: "bjBetChips", repeat: "bjRepeatBetBtn", limits: () => CLS && CLS.blackjack }
};
// The last bet the server actually accepted, per game. In memory only, so (like the number picker) it resets on page reload.
const LAST_BET = { roulette: null, blackjack: null };

function mountBetChips() {
  Object.keys(BET_GAMES).forEach(game => {
    const box = document.getElementById(BET_GAMES[game].chips);
    if (!box || box.children.length) return;
    box.innerHTML = QUICK_BETS.map(a => `<button type="button" class="bet-chip" data-amt="${a}" aria-pressed="false">$${a}</button>`).join("");
  });
}

// Highlights the chip matching the typed amount, and greys out chips outside the teacher's min/max bet.
function syncBetChips(game) {
  const cfg = BET_GAMES[game];
  const box = document.getElementById(cfg.chips), inp = document.getElementById(cfg.input);
  if (!box || !inp) return;
  const val = inp.value.trim() === "" ? NaN : Number(inp.value);
  const lim = cfg.limits() || {};
  const min = Number(lim.minBet), max = Number(lim.maxBet);
  box.querySelectorAll(".bet-chip").forEach(c => {
    const amt = Number(c.dataset.amt);
    c.disabled = (min > 0 && amt < min) || (max > 0 && amt > max);
    c.title = c.disabled ? "Outside the allowed bet range" : "";
    const on = amt === val;
    c.classList.toggle("active", on);
    c.setAttribute("aria-pressed", on ? "true" : "false");
  });
}

// Keeps the Repeat button's label/enabled state in step: disabled until a bet has been placed, and while one is in flight.
function syncRepeatBtn(game, busy) {
  const btn = document.getElementById(BET_GAMES[game].repeat);
  if (!btn) return;
  const last = LAST_BET[game];
  btn.disabled = !!busy || !last;
  const lab = btn.querySelector(".bet-repeat-label");
  if (lab) lab.textContent = last ? `Repeat bet · ${fmtMoney(last.amount)}` : "Repeat last bet";
  btn.title = last ? "Place the same bet again" : "Place a bet first, then you can repeat it";
}

// Re-applies the last Roulette bet (type, numbers and amount) and spins straight away.
function repeatRouletteBet() {
  const last = LAST_BET.roulette, spinBtn = document.getElementById("spinBtn");
  if (!last || !spinBtn || spinBtn.disabled) return;
  document.getElementById("betType").value = last.type;
  lastBetType = last.type; // renderPicker() restores lastSelection when the type matches
  lastSelection = [...last.selection];
  renderPicker();
  document.getElementById("betAmount").value = last.amount;
  syncBetChips("roulette");
  spin();
}

// Re-deals Blackjack with the last accepted bet amount.
function repeatBlackjackBet() {
  const last = LAST_BET.blackjack, dealBtn = document.getElementById("bjDealBtn");
  if (!last || BJ_DEAL_PENDING || !dealBtn || dealBtn.disabled) return;
  document.getElementById("bjBetAmount").value = last.amount;
  syncBetChips("blackjack");
  bjDeal();
}

document.addEventListener("click", (e) => {
  const chip = e.target.closest && e.target.closest(".bet-chip");
  if (!chip || chip.disabled) return;
  const game = chip.parentElement.dataset.game;
  const cfg = BET_GAMES[game];
  if (!cfg) return;
  const actionBtn = document.getElementById(game === "blackjack" ? "bjDealBtn" : "spinBtn");
  if (!actionBtn || actionBtn.disabled || (game === "blackjack" && BJ_DEAL_PENDING)) return;
  document.getElementById(cfg.input).value = chip.dataset.amt;
  syncBetChips(game);
  if (game === "blackjack") bjDeal();
  else spin();
});
document.addEventListener("input", (e) => {
  const game = e.target && Object.keys(BET_GAMES).find(g => BET_GAMES[g].input === e.target.id);
  if (game) syncBetChips(game);
});

/* ===================== Gambling account (shared buy-in/cash-out) ===================== */

function renderGamblingAccountCard(view) {
  const balanceEl = document.getElementById("gAcctBalance");
  const cashOutBtn = document.getElementById("gAcctCashOutBtn");
  const buyInForm = document.getElementById("gAcctBuyInForm");
  const buyInBtn = document.getElementById("gAcctBuyInBtn");
  const buyInAmountInput = document.getElementById("gAcctBuyInAmount");
  const lockedMsg = document.getElementById("gAcctLockedMsg");
  const divider = document.getElementById("gAcctDivider");
  const disabledBanner = document.getElementById("acctDisabledBanner");

  if (!view) return; // couldn't load (offline etc.) — leave whatever was last shown

  disabledBanner.classList.toggle("hidden", view.gamblingEnabled === true);

  balanceEl.textContent = fmtMoney(view.balance);
  cashOutBtn.disabled = !(view.balance > 0);

  /* ---- Daily buy-in progress ---- */
  const buyInBar = document.getElementById("gAcctBuyInBar");
  const buyInFig = document.getElementById("gAcctBuyInFig");
  const buyInNote = document.getElementById("gAcctBuyInNote");
  const buyInBlock = document.getElementById("gAcctBuyInBlock");
  if (view.dailyBuyInLimit) {
    const pct = Math.min(100, Math.round((view.boughtInToday / view.dailyBuyInLimit) * 100));
    buyInBar.style.width = pct + "%";
    buyInBar.className = pct >= 100 ? "coral" : "";
    buyInFig.textContent = `${fmtMoney(view.boughtInToday)} / ${fmtMoney(view.dailyBuyInLimit)}`;
    buyInBlock.classList.toggle("over", pct >= 100);
    buyInNote.textContent = view.remainingBuyIn > 0
      ? `${fmtMoney(view.remainingBuyIn)} left to buy in today.`
      : "You've reached today's buy-in limit. You can still play with what's in your account.";
  } else {
    buyInBar.style.width = "0%";
    buyInBar.className = "";
    buyInFig.textContent = fmtMoney(view.boughtInToday) + " today";
    buyInBlock.classList.remove("over");
    buyInNote.textContent = "No daily buy-in limit set.";
  }

  /* ---- Daily winning limit progress ---- */
  const winBlock = document.getElementById("gAcctWinBlock");
  const winBar = document.getElementById("gAcctWinBar");
  const winFig = document.getElementById("gAcctWinFig");
  const winNote = document.getElementById("gAcctWinNote");
  if (view.dailyWinLimit) {
    winBlock.classList.remove("hidden");
    const pct = Math.min(100, Math.max(0, Math.round((view.netToday / view.dailyWinLimit) * 100)));
    winBar.style.width = pct + "%";
    winBar.className = pct >= 100 ? "coral" : "mint";
    winFig.textContent = `${fmtMoney(view.netToday)} / ${fmtMoney(view.dailyWinLimit)}`;
    winBlock.classList.toggle("over", pct >= 100);
    winNote.textContent = view.winLimitHit ? "Limit reached." : "Net profit for the day.";
  } else {
    winBlock.classList.add("hidden");
  }

  /* ---- Locked / disabled states for the buy-in form ---- */
  // Cash Out is deliberately never hidden here — students should always
  // be able to get their chips back, even when locked or paused.
  if (view.winLimitHit) {
    buyInForm.classList.add("hidden");
    divider.classList.add("hidden");
    lockedMsg.classList.remove("hidden");
    lockedMsg.innerHTML = `<div class="success-msg">${escapeHtml(view.winLimitMessage || "You've hit today's winning limit. Come back tomorrow.")}</div>`;
  } else if (view.gamblingEnabled !== true) {
    buyInForm.classList.add("hidden");
    divider.classList.add("hidden");
    lockedMsg.classList.add("hidden");
  } else {
    lockedMsg.classList.add("hidden");
    buyInForm.classList.remove("hidden");
    divider.classList.remove("hidden");
    const overCap = view.dailyBuyInLimit !== null && view.remainingBuyIn <= 0;
    buyInBtn.disabled = overCap;
    buyInAmountInput.disabled = overCap;
  }
}

// The Account-tab card is hidden while Roulette/Blackjack is showing, and switchMode("account") re-reads it before it
// can be seen again - so refreshing it in the background while hidden only wastes reads (user + class doc each time).
// Checks the real DOM state, not MODE: accountSection is visible from first paint, before init() calls switchMode().
function refreshGamblingAccountCardIfVisible() {
  const sec = document.getElementById("accountSection");
  if (sec && sec.classList.contains("hidden")) return Promise.resolve();
  return refreshGamblingAccountCard();
}

let gamblingAccountRefreshSequence = 0;
// The write count (see _anwOnWriteSettled in data-core.js) as it stood when the card was last read and painted, so
// init() can skip a repeat read when nothing has been written since. null = not painted yet.
let gamblingAccountCardWriteSeq = null;
async function refreshGamblingAccountCard() {
  const sequence = ++gamblingAccountRefreshSequence;
  const writesBefore = window._t29WriteSeq || 0; // taken before the read, so a write landing mid-read still counts as a change
  // Defensive by design, not just at the render() call site: this now adds
  // a real network round-trip (a fresh user-doc read) into render() and
  // every Blackjack action, none of which used to touch the network for
  // this. A slow/failed fetch here (bad wifi, a transient Firestore hiccup)
  // must never take the rest of the page down with it — see
  // t29FirstPaint/safeBgJob above for the same pattern elsewhere in this
  // file. Worst case on failure: the account card just shows whatever it
  // last showed, instead of the whole tab failing to render.
  try {
    const view = await getGamblingAccountView(CURRENT.username, CURRENT.classCode);
    if (sequence === gamblingAccountRefreshSequence) { renderGamblingAccountCard(view); gamblingAccountCardWriteSeq = writesBefore; }
  } catch (e) {
    console.warn("Gambling account card failed to refresh:", e);
  }
}

// After a buy-in or cash-out, the class doc's cached read is dropped
// automatically (see installReadCache in data-core.js), so this re-fetch always
// picks up the entry that write just logged. Kept separate from
// refreshGamblingAccountCard() (which only reads the lightweight balance/
// limits view, not the txns array) so a buy-in/cash-out doesn't pay for a
// full render() just to update this one list.
async function refreshGamblingAccountRecent() {
  try {
    const cls = await getClassCached(CURRENT.classCode);
    CLS = cls;
    renderGamblingAccountRecent(cls);
  } catch (e) {
    console.warn("Gambling recent-activity list failed to refresh:", e);
  }
}

async function gaBuyIn() {
  const amount = document.getElementById("gAcctBuyInAmount").value;
  const box = document.getElementById("gAcctMsg");
  const btn = document.getElementById("gAcctBuyInBtn");
  box.innerHTML = "";
  btn.disabled = true;
  try {
    const res = await buyIntoGamblingAccount(CURRENT.username, CURRENT.classCode, amount);
    if (!res.ok) {
      box.innerHTML = `<div class="error-msg">${res.error}</div>`;
      return;
    }
    document.getElementById("gAcctBuyInAmount").value = "";
    box.innerHTML = `<div class="success-msg">Bought in ${fmtMoney(Number(amount))}.</div>`;
    // Not awaited: the message above is already showing, and the button shouldn't stay disabled waiting on reads.
    refreshGamblingAccountCard();
    refreshGamblingAccountRecent();
  } catch (e) {
    box.innerHTML = `<div class="error-msg">Something went wrong. Please try again.</div>`;
  } finally {
    btn.disabled = false;
  }
}

async function gaCashOut() {
  const box = document.getElementById("gAcctMsg");
  const btn = document.getElementById("gAcctCashOutBtn");
  const amountInput = document.getElementById("gAcctCashOutAmount");
  // "00" is a shorthand for "cash out everything" — treat it the same as
  // leaving the field blank, which cashOutGamblingAccount already reads
  // as "no specific amount, cash out the full balance".
  const rawAmount = amountInput ? amountInput.value.trim() : "";
  const cashOutAll = rawAmount === "" || rawAmount === "00";
  box.innerHTML = "";
  btn.disabled = true;
  try {
    const res = cashOutAll
      ? await cashOutGamblingAccount(CURRENT.username, CURRENT.classCode)
      : await cashOutGamblingAccount(CURRENT.username, CURRENT.classCode, rawAmount);
    if (!res.ok) {
      box.innerHTML = `<div class="error-msg">${res.error}</div>`;
      return;
    }
    if (amountInput) amountInput.value = "";
    box.innerHTML = `<div class="success-msg">Cashed out ${fmtMoney(res.amount)} to your cash balance.</div>`;
    // Not awaited: the message above is already showing, and the button shouldn't stay disabled waiting on reads.
    refreshGamblingAccountCard();
    refreshGamblingAccountRecent();
  } catch (e) {
    box.innerHTML = `<div class="error-msg">Something went wrong. Please try again.</div>`;
  } finally {
    btn.disabled = false;
  }
}

// Adds an entry the server just saved to this page's copy of the class ledger, so the recent-bets lists update without
// reading the class document again. The lists only show this student's own entries, which this page has just made.
function addLocalLedgerEntry(entry) {
  if (!entry || !CLS) return false;
  CLS.txns = [entry].concat((CLS.txns || []).filter(t => t.id !== entry.id));
  renderRecentRoulette(CLS);
  renderRecentBlackjack(CLS);
  renderGamblingAccountRecent(CLS);
  return true;
}

async function spin() {
  const type = document.getElementById("betType").value;
  const amount = document.getElementById("betAmount").value;
  const box = document.getElementById("betMsg");
  const spinBtn = document.getElementById("spinBtn");
  if (spinBtn.disabled) return;
  const picks = [...selection];
  box.innerHTML = "";
  spinBtn.disabled = true;
  spinBtn.textContent = "Spinning...";
  syncRepeatBtn("roulette", true);
  let chipsMoved = true; // false when the bet is refused, so no chips moved
  let chipBalance; // the chip balance the server returned with the result
  anwChipsRoundStart(); // the chip balance on screen holds until this round is over

  // Wrapped so ANY unexpected error (network hiccup, animation glitch,
  // etc.) still leaves the Spin button clickable again, instead of stuck
  // on "Spinning..." forever — the one thing that would look like the
  // page had crashed.
  try {
    const res = await placeRouletteBet(CURRENT.username, CURRENT.classCode, type, amount, picks);
    if (!res.ok) {
      chipsMoved = false;
      box.innerHTML = `<div class="error-msg">${res.error}</div>`;
      return;
    }
    LAST_BET.roulette = { type, amount: Number(amount), selection: picks };
    chipBalance = res.chips;

    try { await showRouletteAnimation(res.spin); }
    catch (e) {
      document.getElementById("wheelOverlay")?.remove();
      console.warn("The result was recorded, but its animation failed", e);
    }
    // The server sent back the saved entry, so the lists update from it. Only if it is missing (it never should be)
    // does the page fall back to a full re-read.
    if (!addLocalLedgerEntry(res.entry)) await render().catch(e => console.warn("render after spin failed:", e));

    box.innerHTML = res.win
      ? `<div class="success-msg">Ball landed on ${res.spin}. You WON ${fmtMoney(res.netChange)}!</div>`
      : `<div class="error-msg">Ball landed on ${res.spin}. You lost ${fmtMoney(Math.abs(res.netChange))}.</div>`;
    if (res.hitWinLimit && res.winLimitMessage) {
      box.innerHTML += `<div class="success-msg" style="margin-top:8px;">${escapeHtml(res.winLimitMessage)}</div>`;
    }
    // The chip balance already changed server-side the instant
    // placeRouletteBet() resolved, well before the wheel finished
    // spinning — the floating widget deliberately doesn't auto-refresh
    // on that write (see _anwOnWriteSettled/_anwShowsChips in data-core.js) so
    // it can't spoil the result early. Now that the animation and result
    // message are both showing, it's safe to bring the widget up to date.
    // (That update is made once, in the finally below, as the round ends.)
    document.getElementById("betAmount").value = "";
  } catch (e) {
    document.getElementById("wheelOverlay")?.remove();
    box.innerHTML = `<div class="error-msg">Something went wrong placing that bet. Please try again.</div>`;
  } finally {
    anwChipsRoundEnd(chipsMoved, chipBalance); // the round's single chip-balance update, from the server's reply
    spinBtn.disabled = false;
    spinBtn.innerHTML = "Spin the wheel";
    syncRepeatBtn("roulette");
    syncBetChips("roulette");
  }
}

function renderRecentRoulette(cls) {
  const mine = cls.txns.filter(t => t.type === "gambling" && t.from === CURRENT.username && !t.note.startsWith("Blackjack")).slice(0, 15);
  const box = document.getElementById("recentBets");
  document.getElementById("noBets").classList.toggle("hidden", mine.length > 0);
  box.innerHTML = "";
  mine.forEach(t => {
    const won = t.note.includes("WON");
    const row = document.createElement("div");
    row.className = "auto-row";
    row.innerHTML = `
      <div class="auto-details">${escapeHtml(t.note)} <div class="muted-small">${escapeHtml(txnDisplayDate(t))}</div></div>
      <div class="${won ? 'ticker-up' : 'ticker-down'}" style="font-weight:900;">${won ? "+" : "-"}${fmtMoney(t.amount)}</div>
    `;
    box.appendChild(row);
  });
}

// Combined "My gambling activity" list on the Account tab. Unlike
// renderRecentRoulette/renderRecentBlackjack (which each only show that
// one game's bets), this shows a student's gambling bets from BOTH games
// together with their buy-ins and cash-outs, in one chronological feed —
// so it doubles as the one place a student's full gambling picture lives
// now that plain bets ("gambling") are left out of the main Account
// activity feed on student.html. Purely a display filter over the same
// cls.txns array everything else here already reads — nothing is
// recomputed or double-counted.
function renderGamblingAccountRecent(cls) {
  const box = document.getElementById("gAcctRecentTxns");
  const noBox = document.getElementById("gAcctNoRecentTxns");
  if (!box || !noBox) return;
  const mine = (cls.txns || [])
    .filter(t => (t.type === "gambling" || t.type === "gambling-buyin" || t.type === "gambling-cashout") && txnBelongsTo(t, CURRENT.username))
    .slice(0, 30);
  noBox.classList.toggle("hidden", mine.length > 0);
  box.innerHTML = "";
  mine.forEach(t => {
    let won, ic;
    if (t.type === "gambling-buyin") { won = false; ic = "piggy"; }
    else if (t.type === "gambling-cashout") { won = true; ic = "piggy"; }
    else { won = t.note.includes("WON"); ic = t.note.startsWith("Blackjack") ? "cards" : "dice"; }
    const row = document.createElement("div");
    row.className = "auto-row";
    row.innerHTML = `
      <div class="auto-details">${escapeHtml(t.note)} <div class="muted-small">${escapeHtml(txnDisplayDate(t))}</div></div>
      <div class="${won ? 'ticker-up' : 'ticker-down'}" style="font-weight:900;">${won ? "+" : "-"}${fmtMoney(t.amount)}</div>
    `;
    box.appendChild(row);
  });
}

// Class-wide "Class gambling activity" list on the teacher's Account tab —
// the teacher-side counterpart to renderGamblingAccountRecent above.
// Teachers never see individual "gambling" bets on the main dashboard feed
// either (see teacher.js), so this is their only view into actual betting
// activity, alongside every buy-in and cash-out, across the whole class.
// Only fetches student names (for display) when there's actually something
// to show, to avoid extra reads on a class with no gambling activity yet.
const GAMBLING_NAMES = {};
async function renderTeacherGamblingRecent(cls) {
  const box = document.getElementById("teacherGamblingRecentTxns");
  const noBox = document.getElementById("teacherGamblingNoTxns");
  if (!box || !noBox) return;
  const relevant = (cls.txns || [])
    .filter(t => t.type === "gambling" || t.type === "gambling-buyin" || t.type === "gambling-cashout")
    .slice(0, 60);
  noBox.classList.toggle("hidden", relevant.length > 0);
  box.innerHTML = "";
  if (relevant.length === 0) return;
  // Names are remembered for the visit. Only students shown for the first time are read, not the whole class each render.
  const missing = [...new Set(relevant.map(t => t.to || t.from))].filter(u => u && !(u in GAMBLING_NAMES));
  await Promise.all(missing.map(async u => {
    try { const s = await getUser(u); GAMBLING_NAMES[u] = (s && s.name) || u; }
    catch (e) { GAMBLING_NAMES[u] = u; }
  }));
  const nameOf = u => GAMBLING_NAMES[u] || u;
  relevant.forEach(t => {
    const who = nameOf(t.to || t.from);
    let won, ic;
    if (t.type === "gambling-buyin") { won = false; ic = "piggy"; }
    else if (t.type === "gambling-cashout") { won = true; ic = "piggy"; }
    else { won = t.note.includes("WON"); ic = t.note.startsWith("Blackjack") ? "cards" : "dice"; }
    const row = document.createElement("div");
    row.className = "auto-row";
    row.innerHTML = `
      <div class="auto-details"><strong>${escapeHtml(who)}</strong>: ${escapeHtml(t.note)} <div class="muted-small">${escapeHtml(txnDisplayDate(t))}</div></div>
      <div class="${won ? 'ticker-up' : 'ticker-down'}" style="font-weight:900;">${won ? "+" : "-"}${fmtMoney(t.amount)}</div>
    `;
    box.appendChild(row);
  });
}

async function saveGamblingConfig(msgElId) {
  const enabledBox = document.getElementById("gEnabled");
  const saveButtons = ["saveSettingsBtn", "acctSaveSettingsBtn"].map(id => document.getElementById(id));
  if (saveButtons.some(button => button.disabled)) return;
  const settings = {
    enabled: enabledBox.checked,
    minBet: document.getElementById("gMin").value,
    maxBet: document.getElementById("gMax").value,
    dailyBuyInLimit: document.getElementById("gDailyBuyIn").value,
    dailyWinLimit: document.getElementById("gDailyWinLimit").value,
    winLimitMessage: document.getElementById("gWinLimitMessage").value,
    straightUp: document.getElementById("pStraight").value,
    split: document.getElementById("pSplit").value,
    street: document.getElementById("pStreet").value,
    corner: document.getElementById("pCorner").value,
    sixLine: document.getElementById("pSixLine").value,
    oddEven: document.getElementById("pOddEven").value
  };
  const message = document.getElementById(msgElId);
  saveButtons.forEach(button => { button.disabled = true; });
  try {
    if (!settings.enabled && casinoOnFor(await getClass(CURRENT.classCode)) && !await confirmModuleSwitchOff("gambling")) {
      enabledBox.checked = true;
      return;
    }
    await saveGamblingSettings(CURRENT.classCode, settings);
    paintTeacherModuleSwitch("gambling", settings.enabled);
    message.innerHTML = `<div class="success-msg">Saved!</div>`;
    await render();
  } catch (e) {
    message.innerHTML = `<div class="error-msg">Couldn't save gambling settings. Please try again.</div>`;
  } finally {
    saveButtons.forEach(button => { button.disabled = false; });
  }
}

/* ===================== Blackjack state/logic ===================== */
// CURRENT_ROUND holds the true, authoritative round state from the server
// (already fully resolved — bots and dealer are computed in one shot).
// The DISPLAY_* variables are a separate, deliberately "behind" copy used
// purely for the seat-by-seat reveal animation, so the player never sees
// a card, a bot's result, or the dealer's hand before its actual turn in
// table order (1 → 2 → 3 → dealer) comes up.
let CURRENT_ROUND = null;
let BJ_DISMISSED_ROUND_ID = null;
let DISPLAY_BOTS = {};
let DISPLAY_DEALER = { cards: [], revealed: false, total: null };
let DISPLAY_HUMAN_HANDS = null; // null = "just use CURRENT_ROUND.hands" (live, once it's the human's actual turn)
let ACTIVE_SEAT = null;         // 1, 2, 3, "dealer", or null — drives the highlight + "playing..." caption
let SHOW_RESULTS = false;       // withheld until the dealer's hand has finished animating in
let DEAL_TOKEN = 0;             // bumped on every new deal/resume so a stale animation loop can detect it's obsolete and stop

function sleep(ms) { return new Promise(res => setTimeout(res, ms)); }
const BJ_CARD_DELAY = 500; // ms between each card appearing
const BJ_SEAT_PAUSE = 400; // ms pause after a seat finishes, before the next seat's turn starts

// Resets DISPLAY_* to an empty, pre-deal table for the given round and
// renders it immediately. Used both right before bjTableArea is unhidden
// for a new deal (so it's never unhidden showing the *previous* round's
// finished cards while we wait on the network) and at the start of the
// reveal animation itself.
function bjClearTableDisplay(round) {
  _bjAnimatedCardKeys = new Set(); // fresh deal — every card slot is new again
  DISPLAY_BOTS = {};
  DISPLAY_DEALER = { cards: [], revealed: false, total: null };
  DISPLAY_HUMAN_HANDS = [{ cards: [], bet: round.hands[0].bet, doubled: false, isSplitAces: false, status: "playing", total: 0 }];
  ACTIVE_SEAT = null;
  SHOW_RESULTS = false;
  [1, 2, 3].forEach(seat => {
    if (seat !== round.humanSeat) DISPLAY_BOTS[seat] = { name: round.bots[seat].name, hands: [{ cards: [], total: null, bust: false, doubled: false }] };
  });
  renderBlackjackRound(bjBuildDisplayRound());
}

function bjResetDealBtn() {
  const b = document.getElementById("bjDealBtn");
  if (b) { b.disabled = false; b.innerHTML = "Deal"; }
  syncRepeatBtn("blackjack");
}

async function bjDeal() {
  if (BJ_DEAL_PENDING || CURRENT_ROUND) return;
  const dealSeq = ++BJ_DEAL_SEQ;
  const box = document.getElementById("bjBetMsg");
  const btn = document.getElementById("bjDealBtn");

  // The whole flow (server call + reveal animation) is wrapped so that any
  // unexpected error surfaces as a message and resets the table, rather
  // than leaving the Deal button disabled and the table half-drawn forever.
  // Element lookups now happen inside the try too — previously a null
  // element here would throw before the try block even started, leaving
  // the Deal button stuck disabled with no error shown and no way to
  // recover except a full page reload.
  try {
    const amount = document.getElementById("bjBetAmount").value;
    if (box) box.innerHTML = "";
    BJ_DEAL_PENDING = true;
    if (btn) { btn.disabled = true; btn.textContent = "Dealing..."; }
    syncRepeatBtn("blackjack", true);
    anwChipsRoundStart(); // the chip balance on screen holds until this round is over

    if (!BJ_DEAL_ID) BJ_DEAL_ID = uid("deal");
    let res = await startBlackjackRound(CURRENT.username, CURRENT.classCode, amount, BJ_DEAL_ID);
    if (!res.unconfirmed) BJ_DEAL_ID = null; // a thrown error (lost connection) skips this line, so the id is kept for the retry
    // A round this page has already seen finish must never come back as a "saved round". If the server
    // still names it, wait a moment and ask once more before trusting it. A genuinely unfinished round
    // (its stake is held) still resumes below.
    if (res.existingRound && (res.existingRound.phase === "done" || res.existingRound.version.split("/", 1)[0] === BJ_DISMISSED_ROUND_ID)) {
      await sleep(700);
      res = await startBlackjackRound(CURRENT.username, CURRENT.classCode, amount, uid("deal"));
      BJ_DEAL_ID = null;
    }
    if (res.existingRound) {
      bjShowRoundStatic(res.existingRound);
      document.getElementById("bjRoundMsg").innerHTML = '<div class="success-msg">Saved round resumed.</div>';
      anwChipsRoundEnd();
      refreshGamblingAccountCardIfVisible();
      return;
    }
    if (!res.ok) {
      anwChipsRoundEnd(false); // refused: no chips moved
      if (box) box.innerHTML = `<div class="error-msg">${res.error}</div>`;
      return;
    }
    LAST_BET.blackjack = { amount: Number(amount) };
    CURRENT_ROUND = res.round;
    BJ_DEAL_PENDING = false;
    // The button only needs to say "Dealing..." while waiting on the server; the
    // bet form is hidden from here on. Also clear any action buttons left
    // disabled by an earlier round that never finished cleanly.
    bjResetDealBtn();
    bjSetButtonsDisabled(BJ_ACTION_BTN_IDS, false);
    document.getElementById("bjBetForm").classList.add("hidden");
    // Blank the table BEFORE it's unhidden, and before kicking off the
    // account refresh below — bjTableArea's HTML still holds the finished,
    // resolved previous round (bjResetTable only hides the container, it
    // never clears its content). Unhiding first and clearing afterwards
    // leaves a window, while refreshGamblingAccountCard() is in flight,
    // where the browser can paint the table showing last round's final
    // hands before this one's cards are dealt — clearing first closes
    // that window.
    bjClearTableDisplay(CURRENT_ROUND);
    document.getElementById("bjTableArea").classList.remove("hidden");
    document.getElementById("bjNewRoundBtn").classList.add("hidden");
    document.getElementById("bjRoundMsg").innerHTML = "";
    // Not awaited: this only repaints the separate Account-tab balance
    // card (it can't throw — it catches its own errors internally), so
    // there's nothing below for it to protect. Letting it run alongside
    // the deal instead of blocking in front of it means a slow mobile
    // connection no longer delays the very first card of every hand.
    refreshGamblingAccountCardIfVisible();

    const token = ++DEAL_TOKEN;
    await bjAnimateInitialDeal(CURRENT_ROUND, token);
    if (token !== DEAL_TOKEN) return; // a resume/new deal happened while we were animating

    // Insurance (when offered) is a table-wide decision made right after the
    // deal, before ANYONE's turn — including seats before the human — so it
    // must be handled before the seat-by-seat turn sequence starts, not
    // folded into it.
    if (CURRENT_ROUND.phase === "insurance") {
      ACTIVE_SEAT = CURRENT_ROUND.humanSeat;
      renderBlackjackRound(bjBuildDisplayRound());
      document.getElementById("bjInsuranceArea").classList.remove("hidden");
      return; // waits for bjDoInsurance()
    }
    await bjRunTurnSequence(CURRENT_ROUND, 1, token);
  } catch (e) {
    // bjResetTable() below hides #bjTableArea, and #bjRoundMsg lives
    // inside it — writing the error there (as this used to) meant it was
    // shown and then instantly hidden again, so students just saw the
    // Deal button flash and revert with no visible explanation. #bjBetMsg
    // lives inside #bjBetForm, which bjResetTable() un-hides, so it's the
    // one place a message here will actually stay visible.
    console.error("bjDeal failed:", e);
    BJ_DEAL_PENDING = false;
    if (anwChipsRoundActive()) anwChipsRoundEnd(); // an interrupted round still ends with one update
    bjResetDealBtn(); // before the awaited reset below, which does a network render()
    const betMsgBox = document.getElementById("bjBetMsg");
    if (betMsgBox) betMsgBox.innerHTML = `<div class="error-msg">The deal was interrupted. Refresh the page to check your balance and resume any round that was saved.</div>`;
    await bjResetTable(true);
  } finally {
    // Only the newest deal may reset shared state — an older bjDeal() can still be
    // finishing up (waiting on network after its round ended) when New round and
    // a second Deal have already started.
    if (dealSeq === BJ_DEAL_SEQ) { BJ_DEAL_PENDING = false; bjResetDealBtn(); }
  }
}

async function bjDoInsurance(take) {
  const insuranceBtns = document.querySelectorAll("#bjInsuranceArea button");
  insuranceBtns.forEach(b => b.disabled = true);
  try {
    const res = await blackjackInsurance(CURRENT.username, CURRENT.classCode, take, CURRENT_ROUND?.version);
    if (!res.ok) {
      document.getElementById("bjRoundMsg").innerHTML = `<div class="error-msg">${res.error}</div>`;
      return;
    }
    CURRENT_ROUND = res.round;
    document.getElementById("bjInsuranceArea").classList.add("hidden");
    const token = DEAL_TOKEN;
    // Not awaited — same reasoning as bjDeal() above: this only repaints
    // the separate Account-tab card and can't throw, so the reveal below
    // has nothing to wait on.
    refreshGamblingAccountCardIfVisible();

    const dealerHadBlackjack = CURRENT_ROUND.hands[0].status === "push" || CURRENT_ROUND.hands[0].status === "lost-to-dealer-blackjack";
    if (CURRENT_ROUND.phase === "done" && dealerHadBlackjack) {
      // The dealer had Blackjack — real casino rules end the round for the
      // WHOLE table right here, before seat 1 (or anyone) gets a turn. So
      // skip the turn sequence entirely and just reveal the dealer's hand.
      ACTIVE_SEAT = "dealer";
      await bjAnimateDealerTurn(CURRENT_ROUND, token);
      if (token !== DEAL_TOKEN) return;
      ACTIVE_SEAT = null;
      await bjFinalizeRound(CURRENT_ROUND);
      return;
    }

    // Otherwise table play proceeds normally, starting at seat 1 — this also
    // correctly covers the player having their own Blackjack (and the
    // dealer not): that seat is simply skipped with nothing to decide,
    // while every other seat still gets a normal turn.
    await bjRunTurnSequence(CURRENT_ROUND, 1, token);
  } catch (e) {
    if (anwChipsRoundActive()) anwChipsRoundEnd();
    document.getElementById("bjRoundMsg").innerHTML = `<div class="error-msg">Something went wrong resolving insurance. Please refresh the page.</div>`;
  } finally {
    insuranceBtns.forEach(b => b.disabled = false);
  }
}

const BJ_ACTION_BTN_IDS = ["bjHitBtn", "bjStandBtn", "bjDoubleBtn", "bjSplitBtn"];

// Small helper used throughout the Blackjack UI: a null-safe batch
// enable/disable that never throws even if an id is momentarily missing
// from the DOM (e.g. a render happening mid-click). Previously several
// spots here did document.getElementById(id).disabled = ... directly,
// OUTSIDE any try/catch — if that lookup ever came back null the whole
// click handler threw immediately, before it even reached its own
// try/finally, so the buttons it had just set to disabled=true were
// never re-enabled. That's the "occasionally clicking does nothing" bug:
// one bad click silently left the action buttons permanently disabled
// for the rest of the round.
function bjSetButtonsDisabled(ids, disabled) {
  ids.forEach(id => {
    const el = document.getElementById(id);
    if (el) el.disabled = disabled;
  });
}

async function bjDoAction(action) {
  // Wrapped so a failed hit/stand/double/split always leaves the action
  // buttons clickable again instead of stuck disabled — previously any
  // unexpected error here (e.g. a rejected request) left the table
  // permanently unresponsive until a full page reload.
  try {
    bjSetButtonsDisabled(BJ_ACTION_BTN_IDS, true);
    const res = await blackjackAction(CURRENT.username, CURRENT.classCode, action, CURRENT_ROUND?.version);
    const token = DEAL_TOKEN;
    if (!res.ok) {
      document.getElementById("bjRoundMsg").innerHTML = `<div class="error-msg">${res.error}</div>`;
      return;
    }
    CURRENT_ROUND = res.round;
    if (CURRENT_ROUND.phase === "playing") {
      // Still your turn (e.g. another card, or a fresh split hand to play).
      renderBlackjackRound(bjBuildDisplayRound());
      bjUpdateActionButtons();
      bjSetButtonsDisabled(BJ_ACTION_BTN_IDS, false); // clickable again immediately
    } else {
      document.getElementById("bjActionArea")?.classList.add("hidden");
      await bjRunRemainingSeats(CURRENT_ROUND, CURRENT_ROUND.humanSeat + 1, token);
    }
    // Not awaited: it only repaints the Account-tab card and catches its own
    // errors, so a slow read must not keep Hit/Stand disabled.
    refreshGamblingAccountCardIfVisible();
  } catch (e) {
    if (anwChipsRoundActive()) anwChipsRoundEnd();
    document.getElementById("bjRoundMsg").innerHTML = `<div class="error-msg">Something went wrong with that action. Please refresh the page. Any stake taken for it is automatically refunded on failure.</div>`;
  } finally {
    bjSetButtonsDisabled(BJ_ACTION_BTN_IDS, false);
  }
}

// Plays the seat-by-seat reveal animation for every seat AFTER the human
// (their outcomes are already decided server-side — this just shows them
// in the right order), then the dealer, then finally reveals the results.
async function bjRunRemainingSeats(round, fromSeat, token) {
  await bjRunTurnSequence(round, fromSeat, token);
}

// Deliberately does NOT hide the table or reset the bet form — the player
// should still see the finished hands until they choose "New round".
async function bjFinalizeRound(round) {
  SHOW_RESULTS = true;
  renderBlackjackRound(bjBuildDisplayRound());
  document.getElementById("bjNewRoundBtn").classList.remove("hidden");
  let msg = round.netChange === 0 ? '<div class="success-msg">You broke even this round.</div>' : round.netChange > 0
    ? `<div class="success-msg">You WON ${fmtMoney(round.netChange)} this round!</div>`
    : `<div class="error-msg">You lost ${fmtMoney(Math.abs(round.netChange))} this round.</div>`;
  if (round.hitWinLimit && round.winLimitMessage) {
    msg += `<div class="success-msg" style="margin-top:8px;">${escapeHtml(round.winLimitMessage)}</div>`;
  }
  document.getElementById("bjRoundMsg").innerHTML = msg;
  // Same reasoning as spin() in Roulette: the chip balance already
  // settled server-side well before this reveal finished animating, and
  // the floating widget deliberately skipped auto-refreshing on that
  // write so it couldn't spoil the outcome early (see _anwOnWriteSettled/
  // _anwShowsChips in data-core.js). The reveal is fully shown now, so bring
  // it up to date.
  anwChipsRoundEnd(true, round.chipBalance); // the round's single chip-balance update, from the server's reply
  // These two used to run one after another (three network round-trips in
  // total, since renderRecentBlackjack() also re-fetched the same class
  // doc getClassCached() had just returned) — every one of those trips
  // adds up fast on a slow mobile connection, and this runs after every
  // single hand. They're independent, so fire them together instead.
  // renderGamblingAccountRecent() reuses this same already-fetched `cls`
  // too, so the combined Account-tab list picks up this hand immediately
  // instead of waiting for the next full render() (e.g. "New round").
  if (round.entry && addLocalLedgerEntry(round.entry)) {
    await refreshGamblingAccountCardIfVisible();
  } else {
    await Promise.all([
      getClass(CURRENT.classCode)
        .then(cls => { CLS = cls; renderRecentBlackjack(cls); renderGamblingAccountRecent(cls); }),
      refreshGamblingAccountCardIfVisible()
    ]);
  }
}

// full: also re-read everything from the server. Only needed after an error, when the table's state is uncertain.
async function bjResetTable(full) {
  DEAL_TOKEN++; // invalidate any in-flight animation loop
  if (CURRENT_ROUND?.phase === "done") {
    // The revision changes on each move, but a stale read can still return the same hand.
    BJ_DISMISSED_ROUND_ID = CURRENT_ROUND.version.split("/", 1)[0];
  }
  CURRENT_ROUND = null;
  BJ_DEAL_PENDING = false;
  bjResetDealBtn();
  bjSetButtonsDisabled(BJ_ACTION_BTN_IDS, false);
  document.getElementById("bjBetAmount").value = "";
  syncBetChips("blackjack");
  document.getElementById("bjBetForm").classList.remove("hidden");
  document.getElementById("bjTableArea").classList.add("hidden");
  document.getElementById("bjNewRoundBtn").classList.add("hidden");
  if (!full) return; // the server has no round and the page already has the latest lists; the next deal re-checks settings and locks
  try {
    await render();
  } catch (e) {
    // The table itself is already reset above even if the follow-up
    // refresh fails — worst case the student just sees slightly stale
    // balances/limits until their next action or page load.
  }
}

// Tracks which "card slots" (dealer-0, human-1-2, seat3-b0-1, etc.) have
// already been drawn once, so a card only ever plays its fade-in the
// first time it appears — every later re-render of the same hand (which
// happens a lot: once per sleep() step during the reveal, plus whenever
// the player clicks an action) renders that card statically instead of
// restarting its animation. Reset at the start of a fresh deal; see
// bjAnimateInitialDeal and bjShowRoundStatic.
let _bjAnimatedCardKeys = new Set();
// Saved cards appear instantly when a round is restored.
let _bjSuppressCardAnim = false;

function bjSuitSymbol(s) { return { S: "♠", H: "♥", D: "♦", C: "♣" }[s] || s; }
function bjCardHtml(card, faceDown, key) {
  const isNew = !!key && !_bjSuppressCardAnim && !_bjAnimatedCardKeys.has(key);
  if (key) _bjAnimatedCardKeys.add(key);
  const animClass = isNew ? " bj-card-in" : "";
  if (faceDown) return `<div class="bj-card face-down${animClass}"></div>`;
  const red = card.s === "H" || card.s === "D";
  return `<div class="bj-card ${red ? "red" : "black"}${animClass}">${card.r}${bjSuitSymbol(card.s)}</div>`;
}
function bjHandHtml(cards, faceDownCount, keyPrefix) {
  return cards.map((c, i) => bjCardHtml(c, faceDownCount && i >= cards.length - faceDownCount, keyPrefix ? `${keyPrefix}-${i}` : null)).join("");
}
function bjOutcomeLabel(o) {
  return { won: "Won", blackjack: "Blackjack!", push: "Push", lost: "Lost", "lost-to-dealer-blackjack": "Lost" }[o] || "";
}
function bjOutcomeClass(o) {
  if (o === "won" || o === "blackjack") return "won";
  if (o === "push") return "push";
  return "lost";
}
// Small client-side mirror of data-markets.js's bjCardValue, just for deciding
// which action buttons to show — the server independently re-validates
// every action, so this is only ever a UI convenience.
function bjCardValueClient(rank) {
  if (rank === "A") return 11;
  if (rank === "J" || rank === "Q" || rank === "K") return 10;
  return Number(rank);
}

/* ---- Deal / turn animation ---- */

// The two cards a bot was actually DEALT. The server sends every bot's FINAL
// hands (bots are resolved in one shot), so once a bot has split, hands[0] is
// [c1, <card drawn after the split>] and the second dealt card (c2) has moved
// to the front of hands[1]. Reading hands[0].cards[1] shows a card the bot
// hasn't drawn yet, i.e. the table looks already split before its turn.
function bjBotDealtPair(bot) {
  const h = bot.hands;
  return h.length > 1 ? [h[0].cards[0], h[1].cards[0]] : [h[0].cards[0], h[0].cards[1]];
}

// What a bot looks like before its turn: only its dealt pair, no total yet.
function bjBotDealtView(bot) {
  return { name: bot.name, hands: [{ cards: bjBotDealtPair(bot), total: null, bust: false, doubled: false }] };
}

// Deals the very first two cards to everyone in real table order — seat 1,
// seat 2, seat 3, dealer's up-card, then seat 1, 2, 3 again, then the
// dealer's hidden hole card — one card at a time with a short pause, so
// it visually reads exactly like a real dealer working around the table.
async function bjAnimateInitialDeal(round, token) {
  // bjDeal() already blanks the table via bjClearTableDisplay() right
  // before unhiding it, but this is called from other places too (e.g.
  // it's the only reset step reachable if that pre-clear were ever
  // skipped), so it stays idempotent and re-clears here as well.
  bjClearTableDisplay(round);

  // A bot gets its *dealt* pair, not its final hands[0] (see bjBotDealtPair).
  const seatCardOf = (seat, idx) => (seat === round.humanSeat ? round.hands[0].cards[idx] : bjBotDealtPair(round.bots[seat])[idx]);
  const steps = [
    { seat: 1, idx: 0 }, { seat: 2, idx: 0 }, { seat: 3, idx: 0 }, { seat: "dealer", idx: 0 },
    { seat: 1, idx: 1 }, { seat: 2, idx: 1 }, { seat: 3, idx: 1 }, { seat: "dealer", idx: 1, hidden: true }
  ];

  for (const step of steps) {
    if (token !== DEAL_TOKEN) return;
    await sleep(bjDelay(BJ_CARD_DELAY));
    if (token !== DEAL_TOKEN) return;
    if (step.seat === "dealer") {
      DISPLAY_DEALER.cards.push(round.dealer.cards[step.idx] || round.dealer.up);
    } else if (step.seat === round.humanSeat) {
      DISPLAY_HUMAN_HANDS[0].cards.push(seatCardOf(step.seat, step.idx));
    } else {
      DISPLAY_BOTS[step.seat].hands[0].cards.push(seatCardOf(step.seat, step.idx));
    }
    renderBlackjackRound(bjBuildDisplayRound());
  }
}

// Walks seats fromSeat..3 in order. A bot seat auto-plays its (already
// server-decided) turn with a card-by-card reveal; the human seat pauses
// here for real input (hit/stand/double/split — insurance, when offered,
// is always resolved before this function is first called) — the loop is
// resumed later, from humanSeat+1, once the server confirms the human's
// hands are all finished. Once every seat is done, the dealer's turn
// animates and the round is finalized.
async function bjRunTurnSequence(round, fromSeat, token) {
  for (let seat = fromSeat; seat <= 3; seat++) {
    if (token !== DEAL_TOKEN) return;
    // Slight pause before every seat's turn starts — including right
    // after the human's own turn resolves, which previously had no gap
    // at all (bjRunRemainingSeats used to jump straight into the next
    // seat's card reveal the instant the human's action came back).
    await sleep(bjDelay(BJ_SEAT_PAUSE));
    if (token !== DEAL_TOKEN) return;
    if (seat === round.humanSeat) {
      DISPLAY_HUMAN_HANDS = null; // switch to live CURRENT_ROUND.hands from here on
      ACTIVE_SEAT = seat;

      if (round.phase === "playing" && round.hands.some(h => h.status === "playing")) {
        renderBlackjackRound(bjBuildDisplayRound());
        document.getElementById("bjActionArea").classList.remove("hidden");
        bjUpdateActionButtons();
        return; // waits for bjDoAction()
      }
      // Nothing to decide (e.g. an instant natural blackjack with no
      // insurance offered) — show it briefly, then move straight on.
      renderBlackjackRound(bjBuildDisplayRound());
      await sleep(bjDelay(BJ_SEAT_PAUSE));
      continue;
    }
    await bjAnimateBotTurn(round, seat, token);
    if (token !== DEAL_TOKEN) return;
  }
  ACTIVE_SEAT = "dealer";
  await sleep(bjDelay(BJ_SEAT_PAUSE)); // same slight pause before the dealer's turn
  if (token !== DEAL_TOKEN) return;
  await bjAnimateDealerTurn(round, token);
  if (token !== DEAL_TOKEN) return;
  ACTIVE_SEAT = null;
  await bjFinalizeRound(round);
}

// Reveals one bot's final (already-decided) hand(s) card by card — the
// initial two cards are already showing from the deal animation, so this
// only adds anything drawn after that (hits, doubles, or extra hands from
// a split).
async function bjAnimateBotTurn(round, seat, token) {
  ACTIVE_SEAT = seat;
  const finalBot = round.bots[seat];
  if (!DISPLAY_BOTS[seat]) DISPLAY_BOTS[seat] = { name: finalBot.name, hands: [{ cards: [], total: null, bust: false, doubled: false }] };
  renderBlackjackRound(bjBuildDisplayRound());

  // If the bot split, the pair already on the table (c1, c2) has to turn
  // into two separate hands [c1] and [c2] *before* any new cards are
  // revealed. Without this, hand 1 kept showing the old pair and the
  // second hand's cards were appended on top of the wrong cards.
  if (finalBot.hands.length > 1 && DISPLAY_BOTS[seat].hands.length < 2) {
    await sleep(bjDelay(BJ_CARD_DELAY));
    if (token !== DEAL_TOKEN) return;
    _bjAnimatedCardKeys.delete(`seat${seat}-b0-1`); // slot now gets a new card, so let it fade in
    const [c1, c2] = bjBotDealtPair(finalBot);
    DISPLAY_BOTS[seat] = {
      name: finalBot.name,
      hands: [
        { cards: [c1], total: null, bust: false, doubled: false },
        { cards: [c2], total: null, bust: false, doubled: false }
      ]
    };
    renderBlackjackRound(bjBuildDisplayRound());
  }

  const steps = [];
  finalBot.hands.forEach((h, hi) => {
    const startIdx = (DISPLAY_BOTS[seat].hands[hi] && DISPLAY_BOTS[seat].hands[hi].cards.length) || 0;
    for (let ci = startIdx; ci < h.cards.length; ci++) steps.push({ hi, ci });
  });

  for (const step of steps) {
    if (token !== DEAL_TOKEN) return;
    await sleep(bjDelay(BJ_CARD_DELAY));
    if (token !== DEAL_TOKEN) return;
    while (DISPLAY_BOTS[seat].hands.length <= step.hi) DISPLAY_BOTS[seat].hands.push({ cards: [], total: null, bust: false, doubled: false });
    DISPLAY_BOTS[seat].hands[step.hi].cards.push(finalBot.hands[step.hi].cards[step.ci]);
    renderBlackjackRound(bjBuildDisplayRound());
  }
  DISPLAY_BOTS[seat] = finalBot; // finalize with real totals/bust/doubled flags
  renderBlackjackRound(bjBuildDisplayRound());
  await sleep(bjDelay(BJ_SEAT_PAUSE));
}

// Reveals the dealer's hole card, then hits (one card at a time) until
// the dealer's final total from the server is reached.
async function bjAnimateDealerTurn(round, token) {
  if (token !== DEAL_TOKEN) return;
  DISPLAY_DEALER = { cards: [round.dealer.cards[0], round.dealer.cards[1]], revealed: true, total: null };
  renderBlackjackRound(bjBuildDisplayRound());
  await sleep(bjDelay(BJ_CARD_DELAY));
  for (let i = 2; i < round.dealer.cards.length; i++) {
    if (token !== DEAL_TOKEN) return;
    DISPLAY_DEALER.cards.push(round.dealer.cards[i]);
    renderBlackjackRound(bjBuildDisplayRound());
    await sleep(bjDelay(BJ_CARD_DELAY));
  }
  DISPLAY_DEALER = round.dealer; // finalize (adds the real total)
  renderBlackjackRound(bjBuildDisplayRound());
  await sleep(bjDelay(BJ_SEAT_PAUSE));
}

// Restores a saved round without replaying its deal animation.
function bjShowRoundStatic(round) {
  DEAL_TOKEN++; // make sure no stale animation loop can interfere
  CURRENT_ROUND = round;
  // Bots that haven't had their turn yet (everyone while insurance is pending,
  // otherwise the seats after the human) show only the pair they were dealt,
  // exactly like a live deal. The server's bots are already fully resolved, so
  // showing them as-is would reveal their splits/hits before their turn.
  const botHasPlayed = seat => round.phase === "done" || (round.phase === "playing" && seat < round.humanSeat);
  DISPLAY_BOTS = {};
  Object.keys(round.bots || {}).forEach(k => {
    const seat = Number(k), bot = round.bots[k];
    if (!bot || seat === round.humanSeat) return;
    DISPLAY_BOTS[seat] = botHasPlayed(seat) ? bot : bjBotDealtView(bot);
  });
  DISPLAY_DEALER = round.dealer;
  DISPLAY_HUMAN_HANDS = null;
  ACTIVE_SEAT = (round.phase === "playing" || round.phase === "insurance") ? round.humanSeat : null;
  SHOW_RESULTS = round.phase === "done";
  _bjSuppressCardAnim = true;
  renderBlackjackRound(bjBuildDisplayRound());
  _bjSuppressCardAnim = false;
  document.getElementById("bjBetForm").classList.add("hidden");
  document.getElementById("bjTableArea").classList.remove("hidden");
  document.getElementById("bjNewRoundBtn").classList.toggle("hidden", round.phase !== "done");
  const msgBox = document.getElementById("bjRoundMsg");
  msgBox.innerHTML = "";
  if (round.phase === "insurance") document.getElementById("bjInsuranceArea").classList.remove("hidden");
  if (round.phase === "playing") { document.getElementById("bjActionArea").classList.remove("hidden"); bjUpdateActionButtons(); }
  if (round.phase === "done") {
    let msg = round.netChange === 0 ? '<div class="success-msg">You broke even this round.</div>' : round.netChange > 0
      ? `<div class="success-msg">You WON ${fmtMoney(round.netChange)} this round!</div>`
      : `<div class="error-msg">You lost ${fmtMoney(Math.abs(round.netChange))} this round.</div>`;
    if (round.hitWinLimit && round.winLimitMessage) {
      msg += `<div class="success-msg" style="margin-top:8px;">${escapeHtml(round.winLimitMessage)}</div>`;
    }
    msgBox.innerHTML = msg;
  }
}

function bjUpdateActionButtons() {
  const r = CURRENT_ROUND;
  if (r.phase !== "playing") return;
  const hand = r.hands[r.activeHandIndex];
  const canDouble = hand.cards.length === 2 && !hand.doubled && !hand.isSplitAces && !hand.cards.some(c => c.r === "A");
  const canSplit = hand.cards.length === 2 && !hand.isSplitAces && bjCardValueClient(hand.cards[0].r) === bjCardValueClient(hand.cards[1].r);
  document.getElementById("bjDoubleBtn").classList.toggle("hidden", !canDouble);
  document.getElementById("bjSplitBtn").classList.toggle("hidden", !canSplit);
}

// Builds the object actually handed to renderBlackjackRound() — mixes the
// server's true CURRENT_ROUND (for things that are never animated, like
// the bet amount and insurance state) with the DISPLAY_* "reveal so far"
// state for the parts being animated in.
function bjBuildDisplayRound() {
  return {
    phase: CURRENT_ROUND.phase,
    humanSeat: CURRENT_ROUND.humanSeat,
    botSeats: CURRENT_ROUND.botSeats,
    bots: DISPLAY_BOTS,
    dealer: DISPLAY_DEALER,
    insurance: CURRENT_ROUND.insurance,
    hands: DISPLAY_HUMAN_HANDS || CURRENT_ROUND.hands,
    activeHandIndex: CURRENT_ROUND.activeHandIndex,
    results: SHOW_RESULTS ? CURRENT_ROUND.results : null,
    activeSeat: ACTIVE_SEAT
  };
}

// Only touches the DOM when the markup really changed (ignoring the
// one-shot fade-in class), so unchanged cards aren't torn down and rebuilt
// on every deal step and a card's fade-in can finish playing.
function bjSetHtml(el, html) {
  const strip = (h) => h.replace(/ bj-card-in/g, "");
  if (el.dataset.h !== undefined && strip(el.dataset.h) === strip(html)) return;
  el.innerHTML = html;
  el.dataset.h = html;
}

function renderBlackjackRound(r) {
  // Dealer
  const dealerHidden = !r.dealer.revealed;
  const dealerHandEl = document.getElementById("bjDealerHand");
  if (dealerHandEl) {
    bjSetHtml(dealerHandEl, r.dealer.cards.length
      ? (dealerHidden
          ? bjCardHtml(r.dealer.cards[0], false, "dealer-0") + (r.dealer.cards.length > 1 || CURRENT_ROUND.dealer.revealed === false ? bjCardHtml(null, true, "dealer-hole") : "")
          : bjHandHtml(r.dealer.cards, 0, "dealer"))
      : "");
  }
  const dealerTotalEl = document.getElementById("bjDealerTotal");
  if (dealerTotalEl) dealerTotalEl.textContent = r.dealer.revealed && r.dealer.total !== null ? `Total: ${r.dealer.total}` : "";

  // Seats 1, 2, 3 in table order
  const seatsRow = document.getElementById("bjSeatsRow");
  if (seatsRow) {
    for (let seat = 1; seat <= 3; seat++) {
      const isHuman = seat === r.humanSeat;
      const div = document.createElement("div");
      div.className = "bj-seat" + (isHuman ? " is-human" : "");
      if (r.activeSeat === seat) div.classList.add("is-active");

      const playingCaption = (r.activeSeat === seat && !isHuman) ? `<div class="bj-playing-tag">Playing...</div>` : "";

      if (isHuman) {
        let html = `<div class="bj-seat-name">${icon("users", 14)} You (seat ${seat})</div>`;
        (r.hands || []).forEach((h, i) => {
          const active = r.phase === "playing" && r.activeSeat === seat && i === r.activeHandIndex;
          html += `<div class="bj-hand-group" style="${active ? 'outline:2px dashed var(--bj-orange-74);border-radius:8px;padding:4px;' : ''}">
            <div class="bj-hand">${bjHandHtml(h.cards, 0, `human-${i}`)}</div>
            ${h.cards.length ? `<div class="bj-total">${fmtMoney(h.bet)}. Total: ${h.total}${h.doubled ? " (doubled)" : ""}</div>` : ""}
            ${h.status !== "playing" && r.results ? `<span class="bj-outcome ${bjOutcomeClass(r.results[i])}">${bjOutcomeLabel(r.results[i])}</span>` : ""}
          </div>`;
        });
        div.innerHTML = html;
      } else {
        const bot = r.bots[seat];
        let html = `<div class="bj-seat-name">${icon("users", 14)} ${escapeHtml(bot.name)}</div>${playingCaption}`;
        bot.hands.forEach((h, hi) => {
          html += `<div class="bj-hand-group">
            <div class="bj-hand">${bjHandHtml(h.cards, 0, `seat${seat}-b${hi}`)}</div>
            ${h.cards.length && h.total !== null ? `<div class="bj-total">Total: ${h.total}${h.bust ? " (bust)" : ""}${h.doubled ? " (doubled)" : ""}</div>` : ""}
          </div>`;
        });
        div.innerHTML = html;
      }
      const existing = seatsRow.children[seat - 1];
      if (!existing) seatsRow.appendChild(div);
      else {
        if (existing.className !== div.className) existing.className = div.className;
        bjSetHtml(existing, div.innerHTML);
      }
    }
  }

  if (r.phase !== "insurance") document.getElementById("bjInsuranceArea")?.classList.add("hidden");
  if (r.phase !== "playing" || r.activeSeat !== r.humanSeat) document.getElementById("bjActionArea")?.classList.add("hidden");
}

function renderRecentBlackjack(cls) {
  const mine = cls.txns.filter(t => t.type === "gambling" && t.from === CURRENT.username && t.note.startsWith("Blackjack")).slice(0, 15);
  const box = document.getElementById("bjRecentBets");
  document.getElementById("bjNoBets").classList.toggle("hidden", mine.length > 0);
  box.innerHTML = "";
  mine.forEach(t => {
    const won = t.note.includes("WON");
    const row = document.createElement("div");
    row.className = "auto-row";
    row.innerHTML = `
      <div class="auto-details">${escapeHtml(t.note)} <div class="muted-small">${escapeHtml(txnDisplayDate(t))}</div></div>
      <div class="${won ? 'ticker-up' : 'ticker-down'}" style="font-weight:900;">${won ? "+" : "-"}${fmtMoney(t.amount)}</div>
    `;
    box.appendChild(row);
  });
}

async function saveBlackjackSettingsUI() {
  await saveBlackjackSettings(CURRENT.classCode, {
    enabled: document.getElementById("bjEnabled").checked,
    minBet: document.getElementById("bjMin").value,
    maxBet: document.getElementById("bjMax").value
  });
  document.getElementById("bjSettingsMsg").innerHTML = `<div class="success-msg">Saved!</div>`;
  await render();
}

/* ===================== Shared: mode switch, chrome, init, render ===================== */

// Blackjack needs real horizontal space for the dealer row + 3 seats
// side-by-side, so it's landscape-only on narrow/mobile screens. Rather
// than listening for orientationchange/resize in JS to toggle this, the
// prompt is injected once here and left entirely to a CSS media query
// (see blackjack.css) — the browser re-evaluates that instantly on
// rotation, so there's no listener to maintain and no risk of it getting
// out of sync with the actual screen orientation.
function mountBjRotatePrompt() {
  const container = document.getElementById("bjStudentView");
  if (!container || document.getElementById("bjRotatePrompt")) return;
  const prompt = document.createElement("div");
  prompt.id = "bjRotatePrompt";
  prompt.className = "bj-rotate-prompt";
  prompt.innerHTML = `
    <div class="bj-rotate-icon"></div>
    <h3>Rotate your device</h3>
    <p class="muted-small">Blackjack needs a landscape screen so the whole table fits. Turn your phone or tablet sideways to keep playing.</p>
  `;
  container.insertBefore(prompt, container.firstChild);
}

function switchMode(mode, auto) {
  if (!auto) USER_PICKED_MODE = true;
  MODE = mode;
  // Tells the floating balance widget (the data-*.js files) to switch between showing
  // cash (Account tab) and chips (Roulette/Blackjack) — a no-op if the
  // widget isn't mounted (e.g. for a teacher).
  if (typeof anwSetGamblingMode === "function") anwSetGamblingMode(mode);
  document.getElementById("modeBtnRoulette").classList.toggle("active", mode === "roulette");
  document.getElementById("modeBtnBlackjack").classList.toggle("active", mode === "blackjack");
  document.getElementById("modeBtnAccount").classList.toggle("active", mode === "account");
  document.getElementById("rouletteSection").classList.toggle("hidden", mode !== "roulette");
  document.getElementById("blackjackSection").classList.toggle("hidden", mode !== "blackjack");
  document.getElementById("accountSection").classList.toggle("hidden", mode !== "account");
  document.getElementById("teacherRouletteSettings").classList.toggle("hidden", mode !== "roulette");
  document.getElementById("teacherBlackjackSettings").classList.toggle("hidden", mode !== "blackjack");
  document.getElementById("teacherAccountSettings").classList.toggle("hidden", mode !== "account");
  placePerfControl(mode);
  // init() re-asserts the Account tab right after render() has already read and painted the card, so that repeat read
  // (user + class doc) is skipped unless a write has settled since. A tab the student clicks (auto is falsy) always re-reads.
  if (mode === "account" && !IS_TEACHER && !(auto && gamblingAccountCardWriteSeq === (window._t29WriteSeq || 0))) refreshGamblingAccountCard();
}

// The Effects-quality slider is one element that moves to sit just above the
// activity / recent-bets card of whichever page (Account, Roulette,
// Blackjack) is showing. Teachers have no recent-bets cards, so it goes
// above the class activity on Account and under the settings elsewhere.
function placePerfControl(mode) {
  const ctrl = document.getElementById("perfControl");
  const el = (id) => document.getElementById(id);
  if (!ctrl) return;
  if (IS_TEACHER) { ctrl.style.display = "none"; return; }
  const h = el({ account: "hGamblingRecent", roulette: "hRecent", blackjack: "bjHRecent" }[mode]);
  const card = h && h.closest(".card");
  if (card) card.parentNode.insertBefore(ctrl, card);
}

function paintChrome() {
  paintIconSlots();
  document.getElementById("pageTitle").innerHTML = icon("dice", 26) + " Gambling";
  document.getElementById("pageIntro").textContent = IS_TEACHER
    ? "Set the limits for Roulette and Blackjack, including each student's daily buy-in and winning limits, and see every bet your students place."
    : "Pick a game below. Only bet what you can afford to lose!";
  document.getElementById("hSettings").innerHTML = icon("roulette", 18) + " Roulette settings";
  document.getElementById("saveSettingsBtn").innerHTML = "Save settings";
  document.getElementById("labEnabled").textContent = "Allow students to gamble";
  document.getElementById("hDisabled").innerHTML = icon("dice", 20) + " Gambling is paused";
  document.getElementById("hBet").textContent = "Place a bet";
  document.getElementById("hRecent").innerHTML = icon("history", 18) + " My recent bets";

  document.getElementById("bjHSettings").innerHTML = icon("cards", 18) + " Blackjack settings";
  document.getElementById("bjSaveSettingsBtn").innerHTML = "Save settings";
  document.getElementById("bjLabEnabled").textContent = "Allow students to play Blackjack";
  document.getElementById("bjHDisabled").innerHTML = icon("cards", 20) + " Blackjack is paused";
  document.getElementById("bjHTable").textContent = "Blackjack table";
  document.getElementById("bjHRecent").innerHTML = icon("history", 18) + " My recent bets";

  document.getElementById("hAccountSettings").innerHTML = "Gambling account settings";
  document.getElementById("acctSaveSettingsBtn").innerHTML = "Save settings";
  document.getElementById("acctHDisabled").innerHTML = icon("dice", 20) + " Gambling is paused";
  document.getElementById("hGamblingAccount").textContent = "Gambling account";
  const actBox = document.getElementById("gAcctRecentTxns");
  const actHead = actBox && [...document.querySelectorAll("h1,h2,h3,h4")].filter(h => /my gambling activity/i.test(h.textContent) && (h.compareDocumentPosition(actBox) & Node.DOCUMENT_POSITION_FOLLOWING)).pop();
  if (actHead) actHead.innerHTML = icon("history", 18) + " My gambling activity";
}

async function init() {
  const u = await requireLogin();
  if (!u) return;
  CURRENT = u;
  IS_TEACHER = u.role === "teacher";
  document.getElementById("whoami").textContent = t29DisplayName(u);
  document.getElementById("navHome").href = IS_TEACHER ? "teacher" : "student";
  document.getElementById("navHomeLabel").textContent = "Dashboard";
  document.getElementById("teacherPanel").classList.toggle("hidden", !IS_TEACHER);
  document.getElementById("studentView").classList.toggle("hidden", IS_TEACHER);
  paintChrome();
  mountBjRotatePrompt();
  mountBetChips();
  // These 8 jobs are all independent of each other (each is its own
  // guarded, self-contained check-and-maybe-write), so running them one
  // at a time — 8 separate sequential network round-trips — was a big
  // chunk of load time, especially on a slow mobile connection. Running
  // them together cuts that to roughly the time of the single slowest one.
  // Writes are counted (see _anwOnWriteSettled in data-core.js), so the second full render below only
  // happens when a job or popup actually changed something, or the first paint failed.
  const T29_WRITES_BEFORE = window._t29WriteSeq || 0;
  let firstPaintOk = true;
  const T29_STARTUP_JOBS = Promise.all([
    IS_TEACHER
      ? safeBgJob(payDayForClassIfDue(u.classCode), "payDayForClassIfDue")
      : safeBgJob(payMyWageIfDue(u.username), "payMyWageIfDue"),
    safeBgJob(processAutomations(u.classCode), "processAutomations"),
    safeBgJob(processLoanInterest(u.classCode), "processLoanInterest"),
    safeBgJob(processTermDeposits(u.classCode), "processTermDeposits"),
    IS_TEACHER
      ? safeBgJob(applyInterestToClassIfDue(u.classCode), "applyInterestToClassIfDue")
      : safeBgJob(applyMyInterestIfDue(u.username), "applyMyInterestIfDue"),
    safeBgJob(processInsurancePayments(u.classCode), "processInsurancePayments"),
    safeBgJob(processWeeklyEvents(u.classCode), "processWeeklyEvents"),
    safeBgJob(processWeeklyBigEvents(u.classCode), "processWeeklyBigEvents")
  ]);
  // Kick the day's jobs off but DON'T block the page on them: paint what
  // we already have first, then wait. On the first load of the day pay day
  // alone can take seconds (it writes per student), and blocking here is
  // what made a phone sit on a blank page. The popups and the final
  // render() below still run after the jobs, exactly as they did before.
  await t29FirstPaint(() => render().catch(e => { firstPaintOk = false; throw e; }));
  await T29_STARTUP_JOBS;
  // These popups read the results of the jobs above, so they still need
  // to run afterwards — but stay sequential since each checks whether
  // another popup is already showing before deciding to show its own.
  await checkWeeklyEventPopup(u.username, u.classCode);
  await checkBigEventPopup(u.username, u.classCode);
  if (!firstPaintOk || (window._t29WriteSeq || 0) !== T29_WRITES_BEFORE) await render();
  if (!USER_PICKED_MODE) switchMode("account", true);
}

async function render() {
  const dealToken = DEAL_TOKEN;
  CLS = withNewModuleDefaults(await getClassCached(CURRENT.classCode));
  if (!CLS) return;
  const g = CLS.gambling;
  const bj = CLS.blackjack;

  if (IS_TEACHER) {
    document.getElementById("gEnabled").checked = !!g.enabled;
    document.getElementById("gMin").value = g.minBet;
    document.getElementById("gMax").value = g.maxBet;
    document.getElementById("gDailyBuyIn").value = g.dailyBuyInLimit === null || g.dailyBuyInLimit === undefined ? "" : g.dailyBuyInLimit;
    document.getElementById("gDailyWinLimit").value = g.dailyWinLimit === null || g.dailyWinLimit === undefined ? "" : g.dailyWinLimit;
    document.getElementById("gWinLimitMessage").value = g.winLimitMessage || "";
    document.getElementById("pStraight").value = g.payouts.straightUp;
    document.getElementById("pSplit").value = g.payouts.split;
    document.getElementById("pStreet").value = g.payouts.street;
    document.getElementById("pCorner").value = g.payouts.corner;
    document.getElementById("pSixLine").value = g.payouts.sixLine;
    document.getElementById("pOddEven").value = g.payouts.oddEven;

    document.getElementById("bjEnabled").checked = bj.enabled !== false;
    document.getElementById("bjMin").value = bj.minBet;
    document.getElementById("bjMax").value = bj.maxBet;
    await renderTeacherGamblingRecent(CLS);
    return;
  }

  const blackjackEnabled = !!g.enabled && bj.enabled !== false;
  // getModuleLockReasons and getBlackjackRound are independent reads (one's
  // cross-module lock state, the other is "does this student have a round
  // in progress"), but used to run one after the other — a second full
  // network round-trip on every render(), which happens after nearly every
  // action in this file. Firing them together halves that wait. The one
  // trade-off: if the module turns out to be locked below, the resumed-round
  // fetch was wasted — an acceptable cost for a rare state, to save a trip
  // on every normal render.
  const [lockReasons, resumedRound] = await Promise.all([
    getModuleLockReasons(CURRENT.username, CURRENT.classCode),
    blackjackEnabled ? getBlackjackRound(CURRENT.username) : Promise.resolve(null)
  ]);
  const lockedModules = Object.keys(lockReasons);
  applyNavModuleLocks(lockReasons);
  const lockedBanner = document.getElementById("gamblingLockedBanner");
  if (lockedModules.includes("gambling")) {
    lockedBanner.classList.remove("hidden");
    lockedBanner.innerHTML = `<p style="margin:0;"><strong>Gambling is locked</strong><br>${MODULE_LOCK_MESSAGE[lockReasons.gambling] || MODULE_LOCK_MESSAGE.lifestyle}</p>`;
    document.getElementById("studentView").classList.add("hidden");
    return;
  }
  lockedBanner.classList.add("hidden");
  document.getElementById("studentView").classList.remove("hidden");
  { const r = t29TaxRate(CLS, "gambling"); document.getElementById("gamblingTaxNote").innerHTML = t29TaxNoteHtml(r ? `Gambling winnings are taxed at <strong>${t29TaxPct(r)}</strong> before they are paid to you.` : ""); }

  /* ---- Shared gambling account tab (Account) ---- */
  // Deliberately not gated on g.enabled — even when the whole module is
  // paused, the tab itself stays reachable so a student can still cash
  // out; renderGamblingAccountCard() handles showing the paused banner
  // and hiding the buy-in form for that case.
  refreshGamblingAccountCardIfVisible();
  renderGamblingAccountRecent(CLS);

  /* ---- Roulette tab ---- */
  const rouletteEnabled = !!g.enabled;
  document.getElementById("disabledBanner").classList.toggle("hidden", rouletteEnabled);
  document.getElementById("rouletteStudentView").classList.toggle("hidden", !rouletteEnabled);
  if (rouletteEnabled) {
    document.getElementById("betLimits").textContent = `Bets must be between ${fmtMoney(g.minBet)} and ${fmtMoney(g.maxBet)}.`;
    renderPicker();
    renderRecentRoulette(CLS);
  }

  /* ---- Blackjack tab ---- */
  document.getElementById("bjDisabledBanner").classList.toggle("hidden", blackjackEnabled);
  document.getElementById("bjDisabledText").textContent = (!g.enabled)
    ? "Your teacher has temporarily turned off the Gambling module. Check back later!"
    : "Your teacher has temporarily turned off Blackjack for this class. Check back later!";
  document.getElementById("bjStudentView").classList.toggle("hidden", !blackjackEnabled);
  if (blackjackEnabled) {
    document.getElementById("bjBetLimits").textContent = `Bets must be between ${fmtMoney(bj.minBet)} and ${fmtMoney(bj.maxBet)}.`;

    // Resume an in-progress Blackjack round if the page was refreshed
    // mid-hand — the bet is already escrowed server-side, so this just
    // re-shows it (statically, no reveal animation) instead of losing it.
    // (Fetched together with lockReasons above, not here.)
    // A deal or reset that happened during this refresh owns the table state.
    if (dealToken !== DEAL_TOKEN || BJ_DEAL_PENDING || CURRENT_ROUND) {
      // local state is authoritative — leave the table alone
    } else if (resumedRound && resumedRound.version.split("/", 1)[0] !== BJ_DISMISSED_ROUND_ID) {
      bjShowRoundStatic(resumedRound);
    } else {
      document.getElementById("bjBetForm").classList.remove("hidden");
      document.getElementById("bjTableArea").classList.add("hidden");
    }
    renderRecentBlackjack(CLS);
  }
  syncBetChips("roulette");
  syncBetChips("blackjack");
}

document.addEventListener("DOMContentLoaded", init);

// Enter key shortcuts: pressing Enter in an amount box clicks its matching
// button. Delegated on document so it works even if the inputs get re-rendered.
const ENTER_KEY_MAP = {
  betAmount: "spinBtn",
  bjBetAmount: "bjDealBtn",
  gAcctBuyInAmount: "gAcctBuyInBtn",
  gAcctCashOutAmount: "gAcctCashOutBtn"
};
document.addEventListener("keydown", (e) => {
  if (e.key !== "Enter" || e.isComposing) return;
  const btnId = ENTER_KEY_MAP[e.target && e.target.id];
  if (!btnId) return;
  const btn = document.getElementById(btnId);
  if (!btn || btn.disabled) return;
  e.preventDefault();
  btn.click();
});
