/* creditcard.js — the credit card screens on the Bank page, plus the "pay
   with card" bar on the Store page.

   All the money rules (statements, interest, fees, cashback, vouchers,
   paying, applying) live in data-money.js under "Credit cards". This file
   only draws things and calls those functions, then asks bank.js's
   render() to redraw. Look for the cardXxx() helpers there. */

let CC_CLS = null, CC_ME = null, CC_STUDENTS = [];
let CC_STORE_PAY = { useCard: false, voucherId: "", split: false, cardMax: "" };
const CC_PAYMENT_PENDING = new Set();

function ccEsc(s) { return escapeHtml(s === undefined || s === null ? "" : String(s)); }
function ccTier(cls, planId) {
  const plans = (cls.cardPlans || []).slice().sort((a, b) => a.limit - b.limit);
  const i = plans.findIndex(p => p.id === planId);
  return (i < 0 ? 0 : i) % 5;
}
// Plans still store the tier's starting rating in `minLifestyle` (that is what
// the server-side check compares against); these helpers show/pick it by tier name.
function ccTierForRating(cls, rating) {
  return ((cls && cls.lifestyleThresholds) || []).find(t => Number(t.min) === Number(rating)) || null;
}
function ccTierNeedText(cls, rating) {
  const tier = ccTierForRating(cls, rating);
  return tier ? `the <strong>${ccEsc(tier.label)}</strong> lifestyle tier (rating ${rating}+)` : `a lifestyle rating of <strong>${rating}</strong>`;
}
function ccTierSelectHtml(cls, rating) {
  const th = (cls && cls.lifestyleThresholds) || [];
  const cur = Number(rating) || 0;
  const opts = th.map(x => `<option value="${x.min}" ${Number(x.min) === cur ? "selected" : ""}>${ccEsc(x.label)} (rating ${x.min}+)</option>`);
  if (!th.some(x => Number(x.min) === cur)) opts.unshift(`<option value="${cur}" selected>${cur > 0 ? "Custom. Rating " + cur + "+" : "No minimum"}</option>`);
  return `<select id="ccp-minls">${opts.join("")}</select>`;
}
function ccPlural(n, w) { return `${n} ${w}${n === 1 ? "" : "s"}`; }

/* ---------------- Card colour themes (teacher picks one per plan) ---------------- */
const CC_THEMES = [
  { id: "ocean",    name: "Ocean Blue",     c: ["#1f3a6e", "#4a7ae0"] },
  { id: "violet",   name: "Violet",         c: ["#5b3fb0", "#9a86e6"] },
  { id: "midnight", name: "Midnight Black", c: ["#15151c", "#4a4330"] },
  { id: "emerald",  name: "Emerald",        c: ["#1b6b57", "#4fb8b0"] },
  { id: "ruby",     name: "Ruby Red",       c: ["#8f1d2c", "#e0586a"] },
  { id: "sunset",   name: "Sunset Orange",  c: ["#c4511a", "#f2a65a"] },
  { id: "gold",     name: "Royal Gold",     c: ["#8a6414", "#e6c35c"] },
  { id: "rose",     name: "Rose Pink",      c: ["#b03a6f", "#f08fb8"] },
  { id: "forest",   name: "Forest Green",   c: ["#1e4d2b", "#5fa86a"] },
  { id: "teal",     name: "Teal",           c: ["#0f5f6b", "#3fc1c9"] },
  { id: "slate",    name: "Slate Grey",     c: ["#2f3a4a", "#8795a8"] },
  { id: "plum",     name: "Plum",           c: ["#4a1f5e", "#a455c4"] }
];
const CC_STRIPES = "repeating-linear-gradient(115deg,rgba(255,255,255,.07) 0,rgba(255,255,255,.07) 6px,rgba(255,255,255,0) 6px,rgba(255,255,255,0) 14px)";
function ccThemeBg(t) { return `${CC_STRIPES},linear-gradient(135deg,${t.c[0]},${t.c[1]})`; }
function ccThemeStyle(plan) {
  const t = CC_THEMES.find(x => x.id === (plan && plan.theme));
  // !important so it wins over the tier colours in style.css
  return t ? `background:${ccThemeBg(t)} !important;` : "";
}
function ccInjectThemeCss() {
  if (document.getElementById("ccThemeCss")) return;
  const st = document.createElement("style");
  st.id = "ccThemeCss";
  st.textContent = `
.cc-themes{display:grid;grid-template-columns:repeat(auto-fill,minmax(132px,1fr));gap:12px;margin-top:6px}
.cc-theme{appearance:none;background:none;border:0;padding:0;cursor:pointer;text-align:left;font:inherit;color:inherit}
.cc-mini{position:relative;height:82px;border-radius:10px;padding:8px 9px;color:var(--on-fill);display:flex;flex-direction:column;justify-content:space-between;
  box-shadow:var(--shadow-btn);outline:3px solid transparent;outline-offset:2px;transition:transform .12s,outline-color .12s}
.cc-theme:hover .cc-mini,.cc-theme:focus-visible .cc-mini{transform:translateY(-2px)}
.cc-theme.on .cc-mini{outline-color:var(--gold)}
.cc-mini-top{display:flex;justify-content:space-between;font-size:7px;letter-spacing:.14em;font-weight:800;opacity:.92}
:root{--cc-chip-face:linear-gradient(135deg,#f3dc95,#c9a24a);--cc-theme-rainbow:linear-gradient(135deg,#4a7ae0,#9a86e6 25%,#e0586a 50%,#f2a65a 75%,#4fb8b0);}
.cc-mini-chip{width:19px;height:14px;border-radius:3px;background:var(--cc-chip-face)}
.cc-mini-bot{display:flex;justify-content:space-between;align-items:flex-end;gap:6px;font-size:8px;font-weight:800;text-transform:uppercase;line-height:1.1}
.cc-mini-name{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}
.cc-mini-limit{white-space:nowrap}
.cc-mini-tick{position:absolute;top:-7px;right:-7px;width:20px;height:20px;border-radius:50%;background:var(--gold);color:var(--on-bright-gold);
  display:none;align-items:center;justify-content:center;box-shadow:var(--shadow-btn)}
.cc-theme.on .cc-mini-tick{display:flex}
.cc-theme-label{display:block;font-size:12px;font-weight:700;margin-top:7px}
.cc-theme.random .cc-mini{background:repeating-linear-gradient(115deg,rgba(255,255,255,.07) 0,rgba(255,255,255,.07) 6px,rgba(255,255,255,0) 6px,rgba(255,255,255,0) 14px),var(--cc-theme-rainbow)}
`;
  document.head.appendChild(st);
}
function ccMiniCard(bgStyle, name, limit) {
  return `<span class="cc-mini" style="${bgStyle}"><span class="cc-mini-tick" aria-hidden="true">✓</span>
    <span class="cc-mini-top"><span>29 WORLD™</span><span>)))</span></span>
    <span class="cc-mini-chip"></span>
    <span class="cc-mini-bot"><span class="cc-mini-name">${ccEsc(name)}</span><span class="cc-mini-limit">${ccEsc(limit)}</span></span></span>`;
}
function ccThemePickerHtml(p) {
  ccInjectThemeCss();
  const cur = (CC_THEMES.some(t => t.id === p.theme) ? p.theme : "random");
  const name = p.name || "Card name", limit = fmtMoney(Number(p.limit) || 0);
  const tile = (id, label, bg, extra) => `<button type="button" role="radio" aria-checked="${cur === id}" class="cc-theme ${extra || ""} ${cur === id ? "on" : ""}" data-theme="${id}" onclick="ccPickTheme('${id}')">${ccMiniCard(bg, name, limit)}<span class="cc-theme-label">${label}</span></button>`;
  return `<div class="wide"><label>Card colour</label>
    <div class="cc-themes" id="ccThemePicker" role="radiogroup" aria-label="Card colour">
      ${tile("random", "Random", "", "random")}
      ${CC_THEMES.map(t => tile(t.id, t.name, `background:${ccThemeBg(t)};`)).join("")}
    </div>
    <input type="hidden" id="ccp-theme" value="${cur}">
    <div class="muted-small">Random picks a colour no other card is using yet (any colour if they're all taken) when you save, then keeps it.</div></div>`;
}
function ccPickTheme(id) {
  document.getElementById("ccp-theme").value = id;
  document.querySelectorAll("#ccThemePicker .cc-theme").forEach(b => {
    const on = b.dataset.theme === id;
    b.classList.toggle("on", on);
    b.setAttribute("aria-checked", on ? "true" : "false");
  });
}
// Keep the previews showing the plan's real name and limit as the teacher types
function ccThemeLive() {
  const n = document.getElementById("ccp-name"), l = document.getElementById("ccp-limit");
  document.querySelectorAll("#ccThemePicker .cc-mini-name").forEach(el => { el.textContent = (n && n.value.trim()) || "Card name"; });
  document.querySelectorAll("#ccThemePicker .cc-mini-limit").forEach(el => { el.textContent = fmtMoney(Number(l && l.value) || 0); });
}
function ccThemeInit() {
  ["ccp-name", "ccp-limit"].forEach(i => { const el = document.getElementById(i); if (el) el.addEventListener("input", ccThemeLive); });
}
// Random: prefer a colour no other live card uses; if none left, any colour. Never repeat this card's own colour when re-rolling.
function ccRandomTheme(planId) {
  const all = CC_CLS.cardPlans || [];
  const used = new Set(all.filter(p => !p.archived && p.id !== planId).map(p => p.theme));
  let pool = CC_THEMES.filter(t => !used.has(t.id));
  if (!pool.length) pool = CC_THEMES.slice();
  const own = planId ? ((all.find(p => p.id === planId) || {}).theme) : "";
  if (pool.length > 1) pool = pool.filter(t => t.id !== own);
  return pool[Math.floor(Math.random() * pool.length)].id;
}

/* ---------------- Lifetime totals: what adds up to them ---------------- */
// Cashback box = cashback + spend rewards + vouchers used. Interest box = interest + fees.
function ccLtCashTotal(lt) { return cardRound(((lt && lt.cashback) || 0) + ((lt && lt.voucherSaved) || 0)); }
// Parts are tracked on the card (data-money.js, cardLifetimeAdd). For a card that already had
// totals, older parts are recovered from the class transaction list (it only keeps the newest
// ~200 lines class-wide); whatever is left shows as "Earlier", so the lines always add up.
function ccLifetimeParts(me, cls, card) {
  const c = card || me.creditCard, lt = c.lifetime || {}, T = v => cardRound(v || 0);
  const from = lt.trackedFrom || Infinity, since = c.appliedTs || 0;
  const num = m => (m ? Number(m[1].replace(/,/g, "")) : 0);
  let bPct = 0, bFixed = 0, bMonthly = 0, bLate = 0;
  ((cls && cls.txns) || []).filter(t => t && t.ts && t.ts < from && t.ts >= since).forEach(t => {
    const amt = T(t.amount), note = t.note || "";
    if (t.type === "card-cashback" && t.to === me.username) {
      let pv = num(/% cashback \$([\d,]+(?:\.\d+)?)/.exec(note)), fv = num(/ = \$([\d,]+(?:\.\d+)?)\s*$/.exec(note));
      if (Math.abs(pv + fv - amt) > 0.011) { pv = amt; fv = 0; } // can't split it (capped at the spend): call it cashback
      bPct += pv; bFixed += fv;
    } else if (t.type === "card-fee" && t.from === me.username) {
      if (/^Late payment fee/.test(note)) bLate += amt; else bMonthly += amt;
    }
  });
  let pct = T(lt.cashbackPct), fixed = T(lt.rewardFixed), monthly = T(lt.monthlyFees), late = T(lt.lateFees);
  const cashOld = Math.max(0, T(lt.cashback) - pct - fixed), feeOld = Math.max(0, T(lt.fees) - monthly - late);
  if (bPct + bFixed <= cashOld + 0.004) { pct += bPct; fixed += bFixed; }       // never let recovered lines overshoot the total
  if (bMonthly + bLate <= feeOld + 0.004) { monthly += bMonthly; late += bLate; }
  return {
    cash: { lines: [["Cashback", T(pct)], ["Spend reward", T(fixed)], ["Voucher", T(lt.voucherSaved)]], earlier: T(Math.max(0, T(lt.cashback) - pct - fixed)) },
    cost: { lines: [["Interest", T(lt.interest)], ["Monthly fee", T(monthly)], ["Late fee", T(late)]], earlier: T(Math.max(0, T(lt.fees) - monthly - late)) }
  };
}
function ccInjectLifetimeCss() {
  if (document.getElementById("ccLtCss")) return;
  const st = document.createElement("style");
  st.id = "ccLtCss";
  st.textContent = `
.cc-ltb{display:grid;grid-template-columns:1fr 1fr;gap:10px;width:100%;max-width:400px;margin-top:-6px}
.cc-ltb ul{list-style:none;margin:0;padding:0;font-size:15px;line-height:1.55;text-align:left}
.cc-ltb ul:last-child{text-align:right}
.cc-ltb li{padding:1px 0}
.cc-ltb b{font-weight:800}
.cc-ltb b.good{color:var(--pastel-mint-text)}.cc-ltb b.bad{color:var(--pastel-coral-text)}
.cc-ltb .none{opacity:.65}`;
  document.head.appendChild(st);
}
function ccLifetimeHtml(me, cls, card) {
  ccInjectLifetimeCss();
  const p = ccLifetimeParts(me, cls, card);
  const col = (g, tone, sign) => {
    const rows = g.lines.filter(l => l[1] > 0.004).map(l => `<li>${ccEsc(l[0])}: <b class="${tone}">${sign}${fmtMoney(l[1])}</b></li>`);
    if (g.earlier > 0.004) rows.push(`<li title="From before this breakdown was kept">Earlier: <b class="${tone}">${sign}${fmtMoney(g.earlier)}</b></li>`);
    return `<ul>${rows.join("") || `<li class="none">Nothing yet</li>`}</ul>`;
  };
  return `<div class="cc-ltb">${col(p.cash, "good", "+")}${col(p.cost, "bad", "\u2212")}</div>`;
}

/* ---------------- Little building blocks ---------------- */
function ccVisual(cls, plan, name, last4, opts) {
  opts = opts || {};
  return `
    <div class="cc-visual cc-t${ccTier(cls, plan.id)} ${opts.small ? "sm" : ""} ${opts.pending ? "is-pending" : ""}" style="${ccThemeStyle(plan)}">
      <div class="cc-v-top">
        <span class="cc-v-brand">29 WORLD™</span>
        <span class="cc-v-wave" aria-hidden="true"><svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"><path d="M8 7c3.2 2.8 3.2 7.2 0 10 1.2-3.2 1.2-6.8 0-10Z"/><path d="M12 4.5c4.9 4.2 4.9 10.8 0 15 2.2-4.8 2.2-10.2 0-15Z"/><path d="M16 2.5c6.4 5.6 6.4 13.4 0 19 3.3-6 3.3-13 0-19Z"/></svg></span>
      </div>
      <div class="cc-v-chip" aria-hidden="true"></div>
      <div class="cc-v-num">${opts.small ? "" : `•••• •••• •••• ${ccEsc(last4 || "0000")}`}</div>
      <div class="cc-v-bottom">
        <div class="cc-v-who"><small>${opts.small ? "CARD" : "CARDHOLDER"}</small><span>${ccEsc(opts.small ? plan.name : name)}</span></div>
        <div class="cc-v-limit"><small>LIMIT</small><span>${fmtMoney(plan.limit)}</span></div>
      </div>
      ${opts.small ? "" : `<div class="cc-v-plan">${ccEsc(plan.name)}</div>`}
    </div>`;
}
function ccPerks(plan) {
  const out = [];
  if (plan.cashbackPct > 0) out.push(`<span class="cc-chip mint">${icon("coin", 12)}${plan.cashbackPct}% cashback</span>`);
  if (plan.rewardEvery > 0 && plan.rewardBack > 0) out.push(`<span class="cc-chip mint">${fmtMoney(plan.rewardBack)} back per ${fmtMoney(plan.rewardEvery)} in one purchase</span>`);
  if (plan.storeDiscountPct > 0) out.push(`<span class="cc-chip gold">${icon("cart", 12)}${plan.storeDiscountPct}% off the class store</span>`);
  (plan.vouchers || []).forEach(v => out.push(`<span class="cc-chip lilac">${icon("ticket", 12)}<span class="voucher-label">${v.kind === "percent" ? `${v.value}% off voucher` : `${fmtMoney(v.value)} store voucher`}</span></span>`));
  return out.length ? out.join("") : `<span class="cc-chip plain">No extra perks</span>`;
}
// Rewards panel: spend-and-earn counts ONE purchase at a time (nothing adds up or rolls over); % cashback is per statement.
function ccRewardsHtml(plan, c, today) {
  if (!cardHasRewards(plan)) return "";
  const spend = cardRound(c.periodSpend || 0), r = cardRewardOf(plan, spend);
  const days = Math.max(0, daysBetweenKeys(today, c.nextCloseKey));
  const when = days === 0 ? "today" : days === 1 ? "tomorrow" : `in ${days} days`;
  const fixed = plan.rewardEvery > 0 && plan.rewardBack > 0;
  const step = fixed ? `
    <div class="cc-rw-row"><div class="cc-rw-line"><strong>Spend ${fmtMoney(plan.rewardEvery)} or more in one purchase to earn ${fmtMoney(plan.rewardBack)} back</strong>
      <span>Every ${fmtMoney(plan.rewardEvery)} in a single purchase earns ${fmtMoney(plan.rewardBack)}. Each purchase counts on its own, so smaller ones don't add up and nothing rolls over to the next.</span></div></div>` : "";
  const pct = plan.cashbackPct > 0 ? `
    <div class="cc-rw-row cc-rw-pct"><div class="cc-rw-line"><strong>${plan.cashbackPct}% cashback</strong><span>on ${fmtMoney(spend)} spent this statement</span></div><b>+${fmtMoney(r.pct)}</b></div>` : "";
  return `
    <section class="cc-rw" aria-label="Rewards">
      <div class="cc-rw-top"><div class="cc-rw-title"><strong>Rewards</strong><span>Paid out ${when} · ${ccEsc(cardDateLabel(c.nextCloseKey))}</span></div></div>
      ${step}${pct}
      <div class="cc-rw-foot"><span>Rewards are added when your statement closes and come <strong>off your closing balance</strong>, so you pay less. Payments to other students don't earn rewards.</span></div>
    </section>`;
}
function ccFacts(plan) {
  const f = (k, v) => `<div class="cc-fact"><span>${k}</span><strong>${v}</strong></div>`;
  return `<div class="cc-facts">
    ${f("Interest", plan.rate > 0 ? `${plan.rate}% every 2 weeks` : "None")}
    ${f("Monthly fee", plan.monthlyFee > 0 ? fmtMoney(plan.monthlyFee) : "None")}
    ${f("Interest-free", plan.freeDays > 0 ? `${ccPlural(plan.freeDays, "day")} to pay` : "Pay on statement day")}
    ${f("Minimum payment", `${plan.minPct}%`)}
    ${f("Late fee", plan.lateFee > 0 ? fmtMoney(plan.lateFee) : "None")}
  </div>`;
}
function ccMsg(id, html) { const el = document.getElementById(id); if (el) el.innerHTML = html || ""; }

/* ---------------- Entry point (called from bank.js render) ---------------- */
function renderCreditCard(me, cls, students) {
  CC_CLS = cls; CC_ME = me; CC_STUDENTS = students || [];
  const sCard = document.getElementById("cardCard"), tCard = document.getElementById("cardTeacherCard");
  if (!sCard || !tCard) return;
  sCard.classList.toggle("hidden", IS_TEACHER);
  tCard.classList.toggle("hidden", !IS_TEACHER);
  if (IS_TEACHER) ccRenderTeacher(cls, CC_STUDENTS);
  else ccRenderStudent(me, cls);
}

/* ================= Student ================= */
function ccInjectMultiCss() {
  if (document.getElementById("ccMultiCss")) return;
  const st = document.createElement("style");
  st.id = "ccMultiCss";
  st.textContent = `
.cc-card-title{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px;margin:26px 0 14px;padding-top:18px;border-top:1px solid rgba(128,128,128,.25)}
.cc-card-title h3{margin:0}
.cc-others-head{margin:28px 0 6px;padding-top:18px;border-top:1px solid rgba(128,128,128,.25)}
.cc-others-head h3{margin:0 0 4px}`;
  document.head.appendChild(st);
}
function ccRenderStudent(me, cls) {
  ccInjectMultiCss();
  ccInjectCreditCss();
  const el = document.getElementById("cardCard");
  const st = cardSettings(cls), plans = cardPlansOf(cls).slice().sort((a, b) => a.limit - b.limit);
  const maxN = cardMaxFor(cls), held = cardsHeld(me);
  const mine = held.filter(c => c.status === "active"), pend = held.filter(c => c.status === "pending");
  const heldIds = new Set(held.map(c => c.planId));
  el.classList.remove("hidden"); // always visible to students in the Bank tab
  const head = (note) => `<div class="flex-between cc-head"><h2 id="hCard">Credit card${maxN > 1 ? "s" : ""}</h2>${note ? `<span class="cc-head-note">${note}</span>` : ""}</div>`;
  const approvalNote = st.approval === "instant" ? "Instant approval" : "Teacher approval needed";
  const off = !st.enabled;
  const score = lifestyleRatingFromData(cls, me, me.username);
  const atCap = held.length >= maxN;
  let html = "";

  // ---- the cards this student already holds or has applied for ----
  mine.forEach(c => { html += ccActiveHtml(me, cls, c, { main: c === me.creditCard, many: held.length > 1 }); });
  pend.forEach(c => { html += ccPendingHtml(me, cls, c, held.length > 1); });

  // ---- every other card on offer: always visible, even while one is open ----
  const rest = plans.filter(p => !heldIds.has(p.id));
  const denied = !held.length && me.creditCard && me.creditCard.status === "denied";
  if (rest.length || !held.length) {
    const credit = creditScoreOf(cls, me).score;
    const budget = rest.some(p => p.checkAffordability) ? lendingWeeklyBudget(cls, me, me.username) : null;
    const tiles = rest.map(p => ccPlanTile(me, cls, p, score, off, atCap, credit, budget)).join("");
    let body;
    if (!plans.length) {
      body = `<div class="cc-off">${icon("lock", 22)}<div><strong>${off ? "Credit cards aren't open yet" : "No cards on offer yet"}</strong><span>${off ? "Your teacher hasn't switched credit cards on for the class." : "Your teacher hasn't set up any cards yet."} Check back soon.</span></div></div>`;
    } else if (!rest.length) {
      body = "";
    } else {
      body = (off ? `<div class="cc-off">${icon("lock", 22)}<div><strong>Applications aren't open yet</strong><span>Have a look at the cards below. Your teacher will open applications soon.</span></div></div>` : "")
        + (atCap && !off ? `<div class="cc-note">${icon("lock", 16)}<span>You hold ${held.length} of ${maxN} card${maxN === 1 ? "" : "s"}, the most your teacher allows. Cancel${pend.length ? " or withdraw" : ""} one to apply for a different card.</span></div>` : "")
        + `<div class="cc-plans">${tiles}</div>`;
    }
    if (body) {
      html += held.length
        ? `<div class="cc-others-head"><h3>${icon("creditcard", 16)} ${rest.length === 1 ? "Another card" : "Other cards"} you can look at</h3><div class="muted-small">You hold ${held.length} of ${maxN}${maxN === 1 ? " card" : " cards"}.</div></div>${body}`
        : body;
    }
  }
  el.innerHTML = head(off && !held.length ? "Not open yet" : approvalNote)
    + (denied ? `<div class="cc-note bad">${icon("bell", 16)}<span>Your last application wasn't approved. You can pick another card below.</span></div>` : "")
    + html
    + `<div id="ccMsg"></div>`;
}
function ccPendingHtml(me, cls, card, many) {
  const plan = cardPlanById(cls, card.planId), pid = ccEsc(card.planId);
  const blocked = plan && (plan.archived || !cardSettings(cls).enabled
    ? "Applications are closed for this plan."
    : cardLendingCheck(cls, me, plan, me.username));
  return `${many ? `<div class="cc-card-title"><h3>${plan ? ccEsc(plan.name) : "Card application"}</h3></div>` : ""}
    ${plan ? `<div class="cc-pending">
        <div class="cc-pending-card">${ccVisual(cls, plan, me.name, cardLast4(me.username), { pending: true })}</div>
        <div class="cc-pending-text">
          <span class="badge gold">${icon("history", 12)} Waiting for approval</span>
          <h3>Your ${ccEsc(plan.name)} application is with your teacher</h3>
          <p class="muted-small">${blocked ? ccEsc(blocked) : "You'll be able to spend as soon as it's approved."}</p>
          <button class="btn small" onclick="ccCancel('${pid}')">Withdraw application</button>
        </div></div>` : `<p class="muted-small">That plan is no longer available.</p><button class="btn small" onclick="ccCancel('${pid}')">Withdraw application</button>`}`;
}
function ccPlanTile(me, cls, p, score, off, atCap, credit, budget) {
  const locked = score < p.minLifestyle;
  const instant = cardSettings(cls).approval === "instant";
  const reason = cardLendingCheck(cls, me, p, me.username, budget, credit);
  return `<div class="cc-plan ${locked || off || reason ? "locked" : ""}">
    ${ccVisual(cls, p, me.name, "", { small: true })}
    <div class="cc-plan-body">
      ${ccFacts(p)}
      <div class="cc-perks">${ccPerks(p)}</div>
      <p class="muted-small cc-credit-requirement">${ccPlanRequirements(p)}</p>
      ${off
        ? `<div class="cc-lock">${icon("lock", 14)}<span>Applications aren't open yet</span></div>`
        : locked
        ? `<div class="cc-lock">${icon("lock", 14)}<span>Needs ${ccTierNeedText(cls, p.minLifestyle)}. Yours is ${Math.floor(score * 10) / 10}</span></div>`
        : atCap
        ? `<div class="cc-lock">${icon("lock", 14)}<span>Card limit reached (${cardMaxFor(cls)}). Cancel a card to apply</span></div>`
        : reason
        ? `<div class="cc-lock">${ccEsc(reason)}</div>`
        : `<button class="btn gold" onclick="ccApply('${ccEsc(p.id)}')">${instant ? "Get this card" : "Apply for this card"}</button>`}
    </div>
  </div>`;
}
function ccPlanRequirements(plan) {
  const minimum = lendingMinScore(plan.minCreditScore);
  return `${minimum ? `Credit score ${minimum}+` : "Open to students with no credit history"}${plan.checkAffordability ? " · Budget check required" : ""}`;
}
function ccPaymentRow(planId, owing) {
  const pid = ccEsc(planId), disabled = owing <= 0.004 || CC_PAYMENT_PENDING.has(planId) ? "disabled" : "";
  return `<div class="cc-pay-row">
    <div class="cc-pay-input"><span>$</span><input id="ccPayAmt-${pid}" type="number" min="0.01" max="${owing}" step="0.01" placeholder="0.00" ${disabled}></div>
    <button type="button" class="btn mint" id="ccPayBtn-${pid}" data-card-plan="${pid}" onclick="ccPay(this.dataset.cardPlan)" ${disabled}>Pay</button>
  </div>`;
}

function ccActiveHtml(me, cls, c, o) {
  o = o || {};
  const pid = ccEsc(c.planId), plan = cardPlanById(cls, c.planId);
  const owing = cardRound(c.balance || 0);
  if (!plan) return `<div class="cc-pay">
    <p class="muted-small">Your teacher removed this card plan. ${owing > 0.004 ? "You can still pay the balance." : "Your balance is cleared."}</p>
    ${owing > 0.004 ? `<label for="ccPayAmt-${pid}">Make a payment · ${fmtMoney(owing)} owing</label>${ccPaymentRow(c.planId, owing)}`
      : `<button type="button" class="btn small secondary" data-card-plan="${pid}" onclick="ccCancel(this.dataset.cardPlan)">Close card</button>`}
  </div>`;
  const today = nzDateKey(), s = c.stmt, rem = cardStmtRemaining(c);
  const avail = cardAvailable(c, plan);
  const unbilled = cardRound(Math.max(0, owing - rem));
  const canPay = owing > 0.004; // you can pay any time, not only once a statement closes
  const usedPct = plan.limit > 0 ? Math.min(100, owing / plan.limit * 100) : 0;
  const pen = cls.lifestyleConfig && cls.lifestyleConfig.creditCard;
  const penPts = pen && pen.enabled && pen.perAmount > 0 && pen.points > 0 ? Math.floor(rem / pen.perAmount) * pen.points : 0;

  // ---- the statement banner ----
  let banner;
  if (s && rem > 0.004) {
    const days = daysBetweenKeys(today, s.dueKey), pastDue = days < 0;
    const late = cardMinimumOverdue(c, today), minimum = cardMinimumRemaining(s);
    const span = Math.max(1, daysBetweenKeys(s.closeKey, s.dueKey));
    const pct = Math.max(0, Math.min(100, daysBetweenKeys(s.closeKey, today) / span * 100));
    const cls2 = late ? "late" : !pastDue && days <= 2 ? "soon" : "";
    banner = `<div class="cc-stmt ${cls2}">
      <div class="cc-stmt-top">
        <div>
          <div class="cc-stmt-label">${pastDue ? "Carried balance" : "Remaining statement balance"}</div>
          <div class="cc-stmt-value">${fmtMoney(rem)}</div>
          ${rem < s.amount - 0.004 ? `<div class="cc-stmt-sub">${fmtMoney(s.amount)} statement · ${fmtMoney(s.paid)} paid so far</div>` : `<div class="cc-stmt-sub">Statement closed ${ccEsc(cardDateLabel(s.closeKey))}</div>`}
        </div>
        <div class="cc-stmt-due"><small>${pastDue ? "Minimum payment" : "Pay by"}</small><strong>${pastDue
          ? late ? `${fmtMoney(minimum)} overdue` : cardMinimumMissed(s) ? "Paid late" : s.minDue > 0 ? "Paid on time" : "None required"
          : ccEsc(cardDateLabel(s.dueKey))}</strong>
          <span>${late ? `${ccPlural(Math.abs(days), "day")} late` : pastDue ? "" : days === 0 ? "due today" : `${ccPlural(days, "day")} left`}</span></div>
      </div>
      ${!pastDue ? `<div class="cc-timeline"><div class="cc-timeline-fill" style="width:${pct.toFixed(1)}%"></div></div>
      <div class="cc-timeline-labels"><span>Statement closed</span><span>Interest-free until due date</span></div>` : ""}
      <div class="cc-stmt-hint">${pastDue
        ? plan.rate > 0 ? `The next statement can charge ${plan.rate}% interest on the balance you carry into it.` : "This card charges no interest on the carried balance."
        : `Pay ${fmtMoney(rem)} by the due date to avoid interest. ${minimum > 0 ? `Minimum still to pay: ${fmtMoney(minimum)}.` : "Your minimum is covered."}`}</div>
      ${penPts > 0 ? `<div class="cc-pen">${icon("bell", 14)}<span>Unpaid, this is costing you <strong>${penPts} lifestyle point${penPts === 1 ? "" : "s"}</strong>.</span></div>` : ""}
    </div>`;
  } else {
    banner = `<div class="cc-stmt ok">
      <div class="cc-stmt-top"><div>
        <div class="cc-stmt-label">${icon("medal", 14)} ${s ? "Statement paid" : "No statement yet"}</div>
        <div class="cc-stmt-value">${fmtMoney(0)}</div>
        <div class="cc-stmt-sub">${s ? `Nothing to pay from ${ccEsc(cardDateLabel(s.closeKey))}` : "Your first statement is on its way"}</div>
      </div><div class="cc-stmt-due"><small>Next statement</small><strong>${ccEsc(cardDateLabel(c.nextCloseKey))}</strong><span>${ccPlural(Math.max(0, daysBetweenKeys(today, c.nextCloseKey)), "day")} to go</span></div></div>
    </div>`;
  }

  // ---- vouchers ----
  const vs = cardVouchersOf(c, today);
  const vouchers = vs.length ? `<div class="cc-vouchers"><h3>${icon("ticket", 16)} Your vouchers</h3><div class="cc-voucher-row">${vs.map(v => `
      <a class="cc-voucher" href="store">
        <div class="cc-voucher-val">${v.kind === "percent" ? `${v.value}%` : fmtMoney(v.left)}</div>
        <div class="cc-voucher-txt"><strong>${v.kind === "percent" ? "off a store purchase" : "store credit"}</strong><span>Use by ${ccEsc(cardDateLabel(v.expiryKey))}</span></div>
      </a>`).join("")}</div></div>` : "";

  // ---- statement breakdown ----
  const lt = c.lifetime || { cashback: 0, interest: 0, fees: 0 };
  const breakdown = s ? `
    <div class="cc-fact"><span>Spent that period</span><strong>${fmtMoney(s.spend || 0)}</strong></div>
    ${s.interest > 0 ? `<div class="cc-fact"><span>Interest charged</span><strong>${fmtMoney(s.interest)}</strong></div>` : ""}
    ${s.fee > 0 ? `<div class="cc-fact"><span>Monthly fee</span><strong>${fmtMoney(s.fee)}</strong></div>` : ""}
    ${s.lateFee > 0 ? `<div class="cc-fact"><span>Late fee</span><strong>${fmtMoney(s.lateFee)}</strong></div>` : ""}
    ${s.cashbackPct > 0 ? `<div class="cc-fact"><span>Cashback</span><strong>−${fmtMoney(s.cashbackPct)}</strong></div>` : ""}
    ${s.rewardFixed > 0 ? `<div class="cc-fact"><span>Spend reward (${s.rewardSteps} × ${fmtMoney(s.rewardBack)})</span><strong>−${fmtMoney(s.rewardFixed)}</strong></div>` : ""}
    ${s.cashback > 0 && !(s.cashbackPct > 0) && !(s.rewardFixed > 0) ? `<div class="cc-fact"><span>Cashback earned</span><strong>−${fmtMoney(s.cashback)}</strong></div>` : ""}
    <div class="cc-fact"><span>Closing balance</span><strong>${fmtMoney(s.amount)}</strong></div>` : `<p class="muted-small">No statement has closed yet.</p>`;

  const title = o.many ? `<div class="cc-card-title"><h3>${ccEsc(plan.name)}</h3>${o.main
    ? `<span class="badge mint">${icon("cart", 12)} Used for purchases</span>`
    : `<button class="btn small" onclick="ccMakePrimary('${pid}')">Use this card for purchases</button>`}</div>` : "";
  return `${title}
  <div class="cc-active">
    <div class="cc-left">
      ${ccVisual(cls, plan, me.name, cardLast4(me.username))}
      <div class="cc-perks center">${ccPerks(plan)}</div>
      <div class="cc-lifetime">
        <div><span>Cashback &amp; rewards</span><strong class="good">${fmtMoney(ccLtCashTotal(lt))}</strong></div>
        <div><span>Interest &amp; fees charged</span><strong class="${(lt.interest || 0) + (lt.fees || 0) > 0 ? "bad" : ""}">${fmtMoney((lt.interest || 0) + (lt.fees || 0))}</strong></div>
      </div>
      ${ccLifetimeHtml(me, cls, c)}
    </div>
    <div class="cc-right">
      ${banner}
      <div class="cc-limit">
        <div class="cc-limit-head"><span>Owing <strong>${fmtMoney(owing)}</strong> of ${fmtMoney(plan.limit)}</span><span class="cc-avail">${fmtMoney(avail)} available</span></div>
        <div class="cc-limit-bar"><div class="cc-limit-fill ${usedPct > 85 ? "hot" : ""}" style="width:${usedPct.toFixed(1)}%"></div></div>
        ${plan.cashbackPct > 0 ? (() => { const e = cardRewardOf(plan, c.periodSpend || 0).pct; return `<div class="cc-limit-earn ${e > 0 ? "has" : ""}">${icon("coin", 14)}<span>Cashback earned so far</span><strong>+${fmtMoney(e)}</strong></div>`; })() : ""}
        <div class="cc-limit-sub">${unbilled > 0 ? `${fmtMoney(unbilled)} owing from spending since your last statement · it closes ${ccEsc(cardDateLabel(c.nextCloseKey))}` : `Next statement closes ${ccEsc(cardDateLabel(c.nextCloseKey))}`}</div>
      </div>
      ${ccRewardsHtml(plan, c, today)}
      ${o.main ? `<label class="cc-check cc-check-tile"><input type="checkbox" ${c.eventsOnCard ? "checked" : ""} onchange="ccSetEventsPref(this.checked)"> Put unexpected costs (random events) on this card first</label>
      <div class="muted-small" style="margin-bottom:8px;">Big events ask you how to pay each time. Random events can't ask first, so this is their default (cash covers anything over your limit).</div>` : (o.many ? `<div class="muted-small" style="margin-bottom:8px;">The Store, events, rentals and other purchases are charged to your <strong>purchases card</strong>. You can still pay this card's bill any time.</div>` : "")}
      <div class="cc-pay">
        <label for="ccPayAmt-${pid}">Make a payment <span class="muted-small">from your cash (${fmtMoney(me.balance)})</span></label>
        ${canPay ? `<div class="muted-small" style="margin-bottom:6px;">Pay any time.${unbilled > 0.004 ? (rem > 0.004 ? " Your closing balance is paid first, then the rest goes towards spending that hasn't been billed yet, so your next statement is smaller." : " It goes towards spending that hasn't been billed yet, so your next statement is smaller.") : ""}</div>` : `<div class="muted-small" style="margin-bottom:6px;">You don't owe anything on your card right now.</div>`}
        ${ccPaymentRow(c.planId, owing)}
        <div class="cc-quick">
          ${rem > 0.004 ? `<button type="button" onclick="ccFill(${rem}, '${pid}')">Closing balance · ${fmtMoney(rem)}</button>` : ""}
          ${rem > 0.004 && s && (s.minDue - (s.paid || 0)) > 0.004 ? `<button type="button" onclick="ccFill(${cardRound(Math.min(rem, s.minDue - (s.paid || 0)))}, '${pid}')">Minimum · ${fmtMoney(Math.min(rem, s.minDue - (s.paid || 0)))}</button>` : ""}
          ${unbilled > 0.004 ? `<button type="button" onclick="ccFill(${owing}, '${pid}')">${rem > 0.004 ? "Everything owed" : "Pay it all"} · ${fmtMoney(owing)}</button>` : ""}
        </div>
      </div>
    </div>
  </div>
  ${vouchers}
  <details class="cc-more">
    <summary>${icon("settings", 14)} How your card works</summary>
    <div class="cc-more-grid">
      <div><h4>Your plan</h4>${ccFacts(plan)}</div>
      <div><h4>Last statement</h4><div class="cc-facts">${breakdown}</div></div>
    </div>
    <ul class="cc-rules">
      <li>Your statement closes every 2 weeks (on a ${ccEsc(DAY_FULL[cardSettings(cls).statementDay] || "Friday")}). Whatever you owe then becomes the <strong>closing balance</strong>.</li>
      <li>You can make a payment <strong>any time</strong>, not just after a statement closes. It goes to your closing balance first, then to spending that hasn't been billed yet, which makes your next statement smaller.</li>
      <li>Pay it <strong>in full</strong> by the due date and there's no interest. If you don't, interest is added at the next statement, only on the part you still owe from this one, never on new spending.</li>
      <li>The monthly fee is charged every 4 weeks. Cashback is added up when each statement closes, and spend-and-earn rewards are earned one purchase at a time. Both are taken <strong>off your closing balance</strong> (so your bill is smaller). They aren't paid into your cash, unless you owe less than you earned.</li>
      <li>Use it wherever a real card works: the <a href="store">Store</a> (card perks apply there), Transport, insurance sign-up fees, the Trade Centre (not houses), school rentals, and big or random events. Automatic payments can go on it too, but only to your teacher. It can't pay mortgages, another student (except for Trade Centre purchases), loans, savings, shares or gambling.</li>
      <li>On a big purchase (or one your card can't cover) you can split the payment between card and cash.</li>
    </ul>
  </details>
  <div class="cc-close" style="margin-top:14px;">
    <button class="btn small ghost" onclick="ccCancel('${pid}')">Cancel this card</button>
    <div class="muted-small" style="margin-top:6px;">${owing <= 0.004 ? "Closes your card. Any unused vouchers will be lost." : "You can cancel once you owe nothing on the card."}</div>
  </div>`;
}

/* ---- Student actions ---- */
function ccFill(n, pid) { const i = document.getElementById("ccPayAmt-" + pid); if (i) { i.value = cardRound(n).toFixed(2); i.focus(); } }
async function ccApply(planId) {
  ccMsg("ccMsg", "");
  const res = await applyForCreditCard(CURRENT.username, CURRENT.classCode, planId);
  if (!res.ok) { ccMsg("ccMsg", `<div class="error-msg">${ccEsc(res.error)}</div>`); return; }
  await render();
  ccMsg("ccMsg", `<div class="success-msg">${res.status === "active" ? "Your card is ready! Your first statement date is shown below." : "Application sent to your teacher."}</div>`);
}
async function ccPay(pid) {
  if (CC_PAYMENT_PENDING.has(pid)) return;
  const input = document.getElementById("ccPayAmt-" + pid);
  const button = document.getElementById("ccPayBtn-" + pid);
  const amt = cardRound(input ? input.value : 0);
  const plan = CC_CLS ? cardPlanById(CC_CLS, pid) : null;
  ccMsg("ccMsg", "");
  CC_PAYMENT_PENDING.add(pid);
  if (button) button.disabled = true;
  try {
    const res = await payCreditCard(CURRENT.username, CURRENT.classCode, amt, pid, plan ? plan.name : "");
    if (!res.ok) { ccMsg("ccMsg", `<div class="error-msg">${ccEsc(res.error)}</div>`); return; }
    if (input) input.value = "";
    await render();
    ccMsg("ccMsg", `<div class="success-msg">Paid ${fmtMoney(amt)}${plan && cardsActive(CC_ME).length > 1 ? ` to your ${ccEsc(plan.name)} card` : ""}.${res.clearedStmt ? " Your closing balance is cleared." : ""}${res.toNew > 0.004 ? ` ${fmtMoney(res.toNew)} went towards spending that hasn't been billed yet, so your next statement will be smaller.` : ""}</div>`);
  } finally {
    CC_PAYMENT_PENDING.delete(pid);
    const currentButton = document.getElementById("ccPayBtn-" + pid);
    const currentInput = document.getElementById("ccPayAmt-" + pid);
    if (currentButton && currentInput && Number(currentInput.max) > 0) {
      currentButton.disabled = false;
      currentInput.disabled = false;
    }
  }
}
async function ccSetEventsPref(on) {
  await setCardEventsPref(CURRENT.username, on);
  await render();
  ccMsg("ccMsg", `<div class="success-msg">${on ? "Unexpected costs will go on your card first." : "Unexpected costs will come out of your cash."}</div>`);
}
async function ccMakePrimary(pid) {
  ccMsg("ccMsg", "");
  const res = await setPrimaryCard(CURRENT.username, pid);
  if (!res.ok) { ccMsg("ccMsg", `<div class="error-msg">${ccEsc(res.error)}</div>`); return; }
  await render();
  const plan = CC_CLS ? cardPlanById(CC_CLS, pid) : null;
  ccMsg("ccMsg", `<div class="success-msg">${plan ? ccEsc(plan.name) : "That card"} is now the card used for purchases.</div>`);
}
async function ccCancel(pid) {
  const c = CC_ME ? cardHeldByPlan(CC_ME, pid) : null;
  const msg = c && c.status === "pending" ? "Withdraw your card application?" : "Cancel this credit card? Any unused vouchers on it will be lost.";
  if (!await t29Confirm(msg)) return;
  const res = await cancelCreditCard(CURRENT.username, CURRENT.classCode, pid);
  if (!res.ok) { ccMsg("ccMsg", `<div class="error-msg">${ccEsc(res.error)}</div>`); return; }
  await render();
}

/* ================= Credit score and overdrafts (student side) ================= */
function ccInjectCreditCss() {
  if (document.getElementById("ccCreditCss")) return;
  const st = document.createElement("style");
  st.id = "ccCreditCss";
  st.textContent = `
.cs-wrap{display:grid;grid-template-columns:minmax(0,5fr) minmax(0,6fr);gap:16px;align-items:stretch;margin-top:6px}
@media(max-width:760px){.cs-wrap{grid-template-columns:minmax(0,1fr)}}
.cs-main,.cs-factors{background:var(--cc-surface);border:1.5px solid var(--line);border-radius:var(--r-5);padding:18px 20px;min-width:0}
.cs-main{display:flex;flex-direction:column;align-items:center;text-align:center;gap:8px;justify-content:center}
.cs-num{font-size:3.4rem;font-weight:900;line-height:1;color:var(--ink)}
.cs-num span{font-size:var(--fs-md);font-weight:700;color:var(--muted);white-space:nowrap}
.cs-main h3{margin:0}
.cs-sub{margin:4px 0 0;font-size:var(--fs-sm);color:var(--muted);line-height:1.4}
.cs-factors h3{margin:0 0 12px;font-size:1rem}
.cs-list{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:10px}
.cs-list li{display:flex;gap:12px;align-items:flex-start}
.cs-pts{flex:none;min-width:58px;text-align:center;font-weight:900;border-radius:99px;padding:3px 10px;font-size:var(--fs-md);border:1.5px solid transparent}
.cs-pts.good{background:var(--cc-mint-bg);color:var(--cc-mint-ink);border-color:var(--cc-mint-line)}
.cs-pts.bad{background:var(--cc-coral-bg);color:var(--cc-coral-ink);border-color:var(--cc-coral-line)}
.cs-pts.zero{background:var(--cc-yellow-bg);color:var(--cc-yellow-ink);border-color:var(--cc-yellow-line)}
.cs-list strong{display:block;line-height:1.3}
.cs-list .cs-d{display:block;font-size:var(--fs-sm);color:var(--muted);line-height:1.4}
.cs-tips{margin-top:14px;border:1.5px solid var(--line);background:var(--surface-1);border-radius:var(--r-5);padding:14px 18px}
.cs-tips h3{display:flex;align-items:center;gap:8px;margin:0 0 6px;font-size:1rem;color:inherit}
.cs-tips ul{margin:0;padding-left:1.2em;line-height:1.55;font-size:var(--fs-md)}
.cs-tips li{margin:2px 0}
.cc-pair{display:inline-flex;align-items:center;flex-wrap:wrap;gap:6px 8px}
.cc-pair>span{white-space:nowrap}
.cs-empty{margin:0;color:var(--muted);font-size:var(--fs-md);line-height:1.5}
.od-actions{display:flex;flex-wrap:wrap;align-items:end;gap:12px;margin-top:12px}
.od-actions label{flex:1 1 230px;margin:0}
.od-actions select{margin-top:6px}
.od-facts dd{margin:0;text-align:right;font-weight:700}
.od-status{margin-top:12px}
.od-status:empty{margin:0}
`;
  document.head.appendChild(st);
}

function renderCreditScore(me, cls, students) {
  const el = document.getElementById("creditScoreCard");
  if (!el) return;
  const tile = document.getElementById("creditStat");
  el.classList.remove("hidden");
  tile.classList.toggle("hidden", !!IS_TEACHER);
  if (IS_TEACHER) {
    ccRenderTeacherScores(el, cls, students);
    return;
  }
  ccInjectCreditCss();
  const r = creditScoreOf(cls, me), st = cardSettings(cls);
  if (r.band) tile.dataset.tone = r.band.tone;
  else delete tile.dataset.tone;
  document.getElementById("creditStatValue").textContent = r.score ?? "—";
  document.getElementById("creditStatBand").textContent = r.band ? `${r.band.label} (out of ${CREDIT_MAX})` : "No credit history yet";
  const factors = r.factors.length
    ? `<ul class="cs-list">${r.factors.map(f => `<li><span class="cs-pts ${f.pts > 0 ? "good" : f.pts < 0 ? "bad" : "zero"}">${f.pts > 0 ? "+" : f.pts < 0 ? "−" : ""}${Math.abs(f.pts)}</span><div><strong>${ccEsc(f.label)}</strong><span class="cs-d">${ccEsc(f.detail)}</span></div></li>`).join("")}</ul>`
    : `<p class="cs-empty">Once you have a repayment record, you’ll see what adds or takes away points here.</p>`;
  const od = r.stats.oweNow > 0.004
    ? `<div class="cc-note bad">${icon("bell", 16)}<span><strong>You have an unarranged overdraft of ${fmtMoney(r.stats.oweNow)}.</strong> ${st.overdraftOn && st.overdraftFee > 0 ? `The ${fmtMoney(st.overdraftFee)} fee applies when it starts and each week it remains unpaid. ` : ""}This lowers your credit score until you bring the affected balances within their limits.</span></div>`
    : "";
  el.innerHTML = `
    <div class="flex-between cc-head"><h2 id="hCredit">Credit score</h2></div>
    ${od}
    <div class="cs-wrap">
      <div class="cs-main">
        ${r.band ? `<div class="cs-num">${r.score}<span> / ${CREDIT_MAX.toLocaleString("en-NZ")}</span></div>
          <span class="badge ${r.band.tone}">${ccEsc(r.band.label)}</span>
          <p class="cs-sub">Your credit score in 29 World</p>`
          : `<h3>No credit history yet</h3><p class="cs-sub">A score appears when you have a payment or overdraft record.</p>`}
      </div>
      <div class="cs-factors">
        <h3>What's affecting your score</h3>
        ${factors}
      </div>
    </div>
    <div class="cs-tips"><h3>${r.band ? "How to improve it" : "How to build history"}</h3><ul>${r.tips.map(t => `<li>${ccEsc(t)}</li>`).join("")}</ul></div>
    <details class="cc-more">
      <summary>How your credit score works</summary>
      <ul class="cc-rules">
        <li>Your score runs from ${CREDIT_MIN} to ${CREDIT_MAX}. Once you have a payment or overdraft record, we work it out by adding or subtracting points from ${CREDIT_BASE}.</li>
        <li>Paying card minimums and bank loans on time builds your score. Keeping card balances low can help once you have card payment history.</li>
        <li>Missing a required card or bank loan payment, carrying a high card balance, or using an unarranged overdraft can lower your score.</li>
        <li>After a slip, every week with no new problems wins some points back.</li>
        <li>Your everyday accounts share one arranged limit. Debt beyond that limit or in a savings account is unarranged.</li>
      </ul>
    </details>`;
  return r.score;
}

function renderArrangedOverdraft(me, cls, score) {
  const el = document.getElementById("arrangedOverdraftCard");
  el.classList.toggle("hidden", IS_TEACHER);
  if (IS_TEACHER) return;
  const limit = arrangedOverdraftLimit(me);
  const { everyday, accounts } = overdraftBalances(me, cls);
  const open = acctOpenIdsOf(me);
  const eligible = accounts.filter(a => a.everyday && open.includes(a.id));
  const owing = everyday > 0 || me.balance < 0;
  const offers = arrangedOverdraftOffers(cls).filter(b => b.overdraft).sort((a, b) => a.min - b.min);
  let controls;
  if (limit) {
    const used = Math.min(limit, everyday);
    controls = `<dl class="cc-facts od-facts">
      <div class="cc-fact"><dt>Shared arranged limit</dt><dd>${fmtMoney(limit)}</dd></div>
      <div class="cc-fact"><dt>Overdraft used</dt><dd>${fmtMoney(used)}</dd></div>
      <div class="cc-fact"><dt>Overdraft remaining</dt><dd>${fmtMoney(cardRound(limit - used))}</dd></div>
      ${eligible.filter(a => a.balance < 0).map(a => `<div class="cc-fact"><dt>${ccEsc(acctNameOf(cls, me, a.id))} overdrawn</dt><dd>${fmtMoney(-a.balance)}</dd></div>`).join("")}
    </dl>
    <button class="btn small secondary" type="button" onclick="changeArrangedOverdraft(this, 0)" ${owing ? "disabled" : ""}>Close overdraft</button>
    ${owing ? '<p class="muted-small">Bring your everyday accounts back to $0 before closing your overdraft.</p>' : ""}`;
  } else {
    const available = offers.filter(b => lendingCreditCheck(b.min, score));
    if (!offers.length) controls = "<p>Your class has paused new overdrafts.</p>";
    else if (!available.length) controls = `<p>You'll qualify for an arranged overdraft when your credit score reaches ${offers[0].min}.</p>`;
    else if (!eligible.length || owing) controls = `<p>${!eligible.length ? "Open an everyday account" : "Bring your everyday accounts back to $0"} before signing up.</p>`;
    else controls = `<form class="od-actions" onsubmit="event.preventDefault(); changeArrangedOverdraft(this.querySelector('button'), Number(this.elements.limit.value));">
      <label>Overdraft limit
        <select name="limit">${[...new Set(available.map(b => b.overdraft))].sort((a, b) => a - b).map(amount => `<option value="${amount}">${fmtMoney(amount)}</option>`).join("")}</select>
      </label>
      <button class="btn secondary" type="submit">Set up overdraft</button>
    </form>`;
    if (offers.length) controls += `<p class="muted-small od-status">Limits by score: ${offers.map(b => `${fmtMoney(b.overdraft)} ${b.min ? `at ${b.min}+` : "open without a score"}`).join(" · ")}</p>`;
  }
  el.innerHTML = `<h2 id="hArrangedOverdraft">Arranged overdraft</h2>
    <p>Your everyday accounts share this limit. Pick one when you send money or set up an automatic payment in Bank. Store purchases, transport and insurance sign-up fees use your main account. Money paid into an overdrawn account reduces what you owe. There is no interest or overdraft fee within the agreed limit.</p>
    ${controls}<div class="od-status" id="arrangedOverdraftMsg" role="status"></div>`;
}

async function changeArrangedOverdraft(button, limit) {
  if (button.disabled) return;
  button.disabled = true;
  try {
    const copy = limit ? `Set up a shared arranged overdraft of ${fmtMoney(limit)} across your everyday accounts? Any amount you use needs to be repaid.` : "Close your arranged overdraft?";
    if (!await t29Confirm(copy)) return;
    const result = await setArrangedOverdraft(CURRENT.username, CURRENT.classCode, limit);
    if (result.ok) await render();
    ccMsg("arrangedOverdraftMsg", result.ok
      ? `<div class="success-msg">${limit ? `Your ${fmtMoney(limit)} arranged overdraft is ready to use.` : "Arranged overdraft closed."}</div>`
      : `<div class="error-msg">${ccEsc(result.error)}</div>`);
    if (result.ok) document.querySelector("#arrangedOverdraftCard button")?.focus();
  } finally {
    button.disabled = false;
  }
}


/* ================= Teacher ================= */
function ccRenderTeacherScores(el, cls, students) {
  const rows = students.filter(s => s && s.role !== "teacher")
    .map(s => ({ s, r: creditScoreOf(cls, s) }))
    .sort((a, b) => (a.r.score ?? Infinity) - (b.r.score ?? Infinity));
  const heading = `<h2>Credit scores</h2>`;
  if (!rows.length) {
    el.innerHTML = `${heading}<p class="muted-small">No students have joined this class yet.</p>`;
    return;
  }
  const avg = creditClassAverage(cls, students);
  el.innerHTML = `${heading}
    <p class="muted-small">${avg.band ? `Class average ${avg.avg} (${ccEsc(avg.band.label)}) · ${avg.n} of ${rows.length} students have a score` : "No students have a credit score yet."}</p>
    <div class="table-scroll cc-tablewrap"><table class="stack-table"><thead><tr><th>Student</th><th>Score</th><th>Overdrawn now</th><th>Late payments</th></tr></thead><tbody>${rows.map(({ s, r }) =>
      `<tr><td>${ccEsc(s.name)}</td><td>${r.band ? `<span class="badge ${r.band.tone}">${r.score} · ${ccEsc(r.band.label)}</span>` : "No history yet"}</td><td>${r.stats.oweNow > 0.004 ? `<span class="badge coral">${fmtMoney(r.stats.oweNow)}</span>` : "No"}</td><td>${r.stats.late || r.stats.loansLate ? [r.stats.late && ccPlural(r.stats.late, "card"), r.stats.loansLate && ccPlural(r.stats.loansLate, "loan")].filter(Boolean).join(" · ") : "None"}</td></tr>`).join("")}</tbody></table></div>`;
}

function ccRenderTeacher(cls, students) {
  ccInjectCreditCss();
  const el = document.getElementById("cardTeacherCard");
  const st = cardSettings(cls), allPlans = cls.cardPlans || [];
  const overdraftOffers = arrangedOverdraftOffers(cls);
  const live = allPlans.filter(p => !p.archived), archived = allPlans.filter(p => p.archived);
  const pen = (cls.lifestyleConfig && cls.lifestyleConfig.creditCard) || { enabled: false, perAmount: 0, points: 1 };
  // One row per CARD (a student can hold several), each tied to its student.
  const pending = [], active = [];
  students.forEach(s => cardsHeld(s).forEach(c => (c.status === "pending" ? pending : active).push({ s, c })));
  const today = nzDateKey();
  const dayOpts = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map(d => `<option value="${d}" ${st.statementDay === d ? "selected" : ""}>${DAY_FULL[d]}</option>`).join("");

  const planRows = live.length ? live.slice().sort((a, b) => a.limit - b.limit).map(p => {
    const n = students.filter(s => cardHeldByPlan(s, p.id)).length;
    return `<div class="cc-tplan">
      ${ccVisual(cls, p, "", "", { small: true })}
      <div class="cc-tplan-body">
        <div class="cc-tplan-top"><strong>${ccEsc(p.name)}</strong><span class="badge navy">${ccPlural(n, "holder")}</span></div>
        ${ccFacts(p)}
        <div class="cc-perks">${ccPerks(p)}</div>
        <div class="muted-small">${ccTierForRating(cls, p.minLifestyle) ? "Needs the " + ccEsc(ccTierForRating(cls, p.minLifestyle).label) + " tier or higher" : "Needs lifestyle rating " + p.minLifestyle + "+"}</div>
        <p class="muted-small cc-credit-requirement">${ccPlanRequirements(p)}</p>
        <div class="cc-tplan-actions"><button class="btn small" onclick="ccEditPlan('${ccEsc(p.id)}')">Edit</button>
          <button class="btn small coral" onclick="ccRemovePlan('${ccEsc(p.id)}')">${n > 0 ? "Retire" : "Delete"}</button></div>
      </div></div>`;
  }).join("") : `<div class="empty-state"><p>No plans yet. Add your first one below. Try a basic card with a low limit, then a premium one with better perks.</p></div>`;

  const pendRows = pending.length ? `<h3 class="cc-sub">${icon("history", 16)} Waiting for approval (${pending.length})</h3>
    <div class="table-scroll cc-tablewrap"><table class="stack-table"><thead><tr><th>Student</th><th>Card</th><th>Lifestyle</th><th></th></tr></thead><tbody>${pending.map(({ s, c }) => {
      const p = cardPlanById(cls, c.planId); if (!p) return "";
      const sc = lifestyleRatingFromData(cls, s, s.username), ok = sc >= p.minLifestyle;
      const blocked = p.archived || !st.enabled ? "Applications are closed for this plan." : cardLendingCheck(cls, s, p, s.username);
      return `<tr><td>${ccEsc(s.name)}</td><td>${ccEsc(p.name)} · ${fmtMoney(p.limit)}</td>
        <td><span class="badge ${ok ? "mint" : "coral"}">${Math.floor(sc * 10) / 10} / ${p.minLifestyle} needed${ccTierForRating(cls, p.minLifestyle) ? " (" + ccEsc(ccTierForRating(cls, p.minLifestyle).label) + ")" : ""}</span>${blocked ? `<p class="muted-small">${ccEsc(blocked)}</p>` : ""}</td>
        <td class="cc-row-actions"><button class="btn small mint" ${blocked ? "disabled" : ""} onclick="ccApprove('${escapeJsAttr(s.username)}', ${ok}, '${escapeJsAttr(c.planId)}')">Approve</button>
          <button class="btn small coral" onclick="ccDecline('${escapeJsAttr(s.username)}', '${escapeJsAttr(c.planId)}')">Decline</button></td></tr>`;
    }).join("")}</tbody></table></div>` : "";

  const cardRows = active.length ? `<h3 class="cc-sub">Cards in use (${active.length})</h3>
    <div class="table-scroll cc-tablewrap"><table class="stack-table"><thead><tr><th>Student</th><th>Card</th><th>Owing</th><th>Unpaid statement</th><th>Due</th><th>Status</th></tr></thead><tbody>${active.map(({ s, c }) => {
      const p = cardPlanById(cls, c.planId), rem = cardStmtRemaining(c);
      let status = `<span class="badge mint">Clear</span>`, due = "—";
      if (c.stmt && rem > 0.004) {
        const d = daysBetweenKeys(today, c.stmt.dueKey); due = ccEsc(cardDateLabel(c.stmt.dueKey));
        status = cardMinimumOverdue(c, today) ? `<span class="badge coral">Minimum overdue</span>`
          : d < 0 ? `<span class="badge navy">Carried balance</span>` : `<span class="badge gold">${d === 0 ? "Due today" : `${ccPlural(d, "day")} left`}</span>`;
      } else if ((c.balance || 0) > 0.004) status = `<span class="badge navy">Spending</span>`;
      return `<tr><td>${ccEsc(s.name)}</td><td>${p ? ccEsc(p.name) : "—"}${s.creditCard === c && cardsActive(s).length > 1 ? ` <span class="muted-small">(for purchases)</span>` : ""}</td><td>${fmtMoney(c.balance || 0)}</td><td>${rem > 0.004 ? fmtMoney(rem) : "—"}</td><td>${due}</td><td>${status}</td></tr>`;
    }).join("")}</tbody></table></div>` : "";

  const decNum = (id, val, label) => `<input id="${id}" type="number" min="0" step="0.01" value="${val}" aria-label="${label}" onchange="ccSaveSettings()">`;
  const overdueN = active.filter(({ c }) => cardMinimumOverdue(c, today)).length;
  const penNum = (id, val, label, ph) => `<input id="${id}" type="number" min="0" step="1" value="${val}" aria-label="${label}" ${ph ? `placeholder="${ph}"` : ""} onchange="ccSaveSettings()">`;

  el.innerHTML = `
    <div class="flex-between cc-head"><h2 id="hCardT">Credit cards</h2>
      <label class="cc-switch"><input type="checkbox" id="ccsEnabled" ${st.enabled ? "checked" : ""} onchange="ccSaveSettings()"><span class="cc-switch-track"></span><span>${st.enabled ? "On for students" : "Off"}</span></label></div>
    <p class="cc-intro">Students spend now and pay later, like a real New Zealand card. Statements close every 2 weeks; pay the closing balance by the due date to avoid interest.</p>
    <div class="cc-tstats">
      <div class="cc-tstat"><span>Cards in use</span><strong>${active.length}</strong></div>
      <div class="cc-tstat ${pending.length ? "alert" : ""}"><span>Waiting for approval</span><strong>${pending.length}</strong></div>
      <div class="cc-tstat ${overdueN ? "bad" : ""}"><span>Overdue</span><strong>${overdueN}</strong></div>
      <div class="cc-tstat"><span>Plans on offer</span><strong>${live.length}</strong></div>
    </div>
    <section class="cc-panel">
      <div class="cc-panel-head"><h3>${icon("settings", 16)} Settings</h3><span class="muted-small">Changes save as soon as you make them</span></div>
      <div class="cc-settings">
        <div class="cc-set"><label for="ccsApproval">New cards</label><p>Who decides when a student applies.</p>
          <select id="ccsApproval" onchange="ccSaveSettings()"><option value="teacher" ${st.approval === "teacher" ? "selected" : ""}>You approve each one</option><option value="instant" ${st.approval === "instant" ? "selected" : ""}>Instant for eligible students</option></select></div>
        <div class="cc-set"><label for="ccsMax">Cards per student</label><p>Most cards a student can hold (or have applied for) at once. Students who already hold more keep them. Default 2.</p>
          <div class="cc-num"><input id="ccsMax" type="number" min="1" max="${CARD_MAX_ALLOWED}" step="1" value="${cardMaxFor(cls)}" onchange="ccSaveSettings()"></div></div>
        <div class="cc-set"><label for="ccsDay">Statement closes on</label><p>Statements then close every 2 weeks.</p>
          <select id="ccsDay" onchange="ccSaveSettings()">${dayOpts}</select></div>
        <div class="cc-set"><label for="ccsSplit">Part-payments from</label><p>Smallest purchase a student may split between card and cash. A purchase the card can't cover can always be split.</p>
          <div class="cc-num money"><i>$</i><input id="ccsSplit" type="number" min="0" step="1" value="${st.splitMin}" onchange="ccSaveSettings()"></div></div>
        <div class="cc-set cc-set-pen ${pen.enabled ? "" : "is-off"}">
          <div class="cc-set-text"><label for="ccsPenOn">Lifestyle penalty for unpaid balance</label>
            <p>Counts last statement's unpaid closing balance, starting the day it closes (free days included).</p></div>
          <div class="cc-set-ctl">
            <label class="cc-switch"><input type="checkbox" id="ccsPenOn" ${pen.enabled ? "checked" : ""} onchange="ccSaveSettings()"><span class="cc-switch-track"></span><span>${pen.enabled ? "On" : "Off"}</span></label>
            <div class="cc-sentence"><span>−</span><div class="cc-num">${penNum("ccsPenPts", pen.points || 1, "Lifestyle points deducted")}</div><span>pt per</span><div class="cc-num money"><i>$</i>${penNum("ccsPenAmt", pen.perAmount || "", "Unpaid dollars per deduction", "50")}</div><span>unpaid</span></div>
          </div>
        </div>
        <div class="cc-set cc-set-pen ${st.overdraftOn ? "" : "is-off"}">
          <div class="cc-set-text"><label for="ccsOdOn">Overdraft fee</label>
            <p>Charged when a student exceeds their shared everyday-account limit or overdraws a savings account, then weekly while unarranged debt remains. Unarranged overdrafts lower credit scores even with fees switched off.</p></div>
          <div class="cc-set-ctl">
            <label class="cc-switch"><input type="checkbox" id="ccsOdOn" ${st.overdraftOn ? "checked" : ""} onchange="ccSaveSettings()"><span class="cc-switch-track"></span><span>${st.overdraftOn ? "On" : "Off"}</span></label>
            <div class="cc-sentence"><span class="cc-pair"><div class="cc-num money"><i>$</i>${decNum("ccsOdFee", st.overdraftFee, "Weekly overdraft fee in dollars")}</div><span>per week overdrawn</span></span></div>
          </div>
        </div>
      </div>
    </section>
    <form class="cc-panel cc-od-panel" aria-labelledby="ccOdTitle" aria-describedby="ccOdHint" data-next-offer="${overdraftOffers.length}" onsubmit="event.preventDefault(); ccSaveOverdraftOffers(this);">
      <div class="cc-panel-head"><h3 id="ccOdTitle">Arranged overdraft offers</h3></div>
      <p class="muted-small cc-od-hint" id="ccOdHint">Set a minimum score and borrowing limit for each offer. Use a minimum score of 0 for a starter offer. A $0 limit closes an offer to new signups.</p>
      <div class="cc-od-offers">
        ${overdraftOffers.map(ccOverdraftOfferHtml).join("")}
      </div>
      <div class="cc-od-footer">
        <button class="btn secondary" type="button" onclick="ccAddOverdraftOffer(this.form)">Add offer</button>
        <button class="btn gold" type="submit">Save overdraft offers</button>
        <div id="ccOdMsg" role="status"></div>
      </div>
    </form>
    <div id="ccTMsg" role="status"></div>
    <h3 class="cc-sub">Plans</h3>
    <div class="cc-tplans">${planRows}</div>
    ${archived.length ? `<p class="muted-small cc-archived">Retired: ${archived.map(p => `${ccEsc(p.name)} <a href="#" onclick="ccRestorePlan('${ccEsc(p.id)}');return false;">restore</a>`).join(" · ")}</p>` : ""}
    <div class="cc-form-wrap"><button class="btn gold small" onclick="ccEditPlan('')" id="ccNewBtn">+ Add a plan</button>
      <form class="cc-form hidden" id="ccPlanForm" onsubmit="return ccSavePlan(event)"></form></div>
    ${pendRows}${cardRows}`;
}

function ccRewardEditHtml(p) {
  const on = p.rewardEvery > 0 && p.rewardBack > 0;
  const fld = (id, label, val, hint) => `<div><label for="ccp-${id}">${label}</label><input id="ccp-${id}" type="number" min="0" step="0.01" value="${val}" oninput="ccRewardPreview()"><div class="muted-small">${hint}</div></div>`;
  return `${fld("rwback", "Spend-and-earn reward ($ back)", on ? p.rewardBack : "", "Leave both spend-and-earn boxes blank for none")}
    ${fld("rwevery", "Earned per ($) in one purchase", on ? p.rewardEvery : "", "Only a single purchase counts toward this")}
    <div class="wide muted-small" id="ccp-rwprev" aria-live="polite"></div>`;
}
function ccRewardPreview() {
  const out = document.getElementById("ccp-rwprev"); if (!out) return;
  const back = Number(document.getElementById("ccp-rwback").value) || 0, every = Number(document.getElementById("ccp-rwevery").value) || 0;
  if (!back && !every) { out.textContent = "No spend-and-earn reward. Students only get the % cashback (if you set one)."; return; }
  if (!(back > 0 && every > 0)) { out.textContent = "Fill in both amounts to turn the spend-and-earn reward on."; return; }
  const eff = Math.min(back, every);
  out.textContent = `One purchase of ${fmtMoney(every)} or more earns ${fmtMoney(eff)} back (${fmtMoney(every * 2)} earns ${fmtMoney(eff * 2)}); ${fmtMoney(Math.max(0, every - 0.01))} earns nothing. Purchases don't add together and nothing rolls over.${back > every ? ` The reward is capped at ${fmtMoney(every)} per ${fmtMoney(every)}.` : ""}`;
}
function ccPlanFormHtml(p) {
  const v = p.vouchers || [];
  const vRow = (i) => {
    const cur = v[i] || { kind: "", value: "" };
    return `<div class="cc-vrow"><select id="ccp-vk${i}"><option value="">No voucher</option>
      <option value="credit" ${cur.kind === "credit" ? "selected" : ""}>$ store credit</option><option value="percent" ${cur.kind === "percent" ? "selected" : ""}>% off a purchase</option></select>
      <input id="ccp-vv${i}" type="number" min="0" step="0.01" value="${cur.value}" placeholder="amount"></div>`;
  };
  const fld = (id, label, val, step, hint) => `<div><label for="ccp-${id}">${label}</label><input id="ccp-${id}" type="number" min="0" step="${step || "0.01"}" value="${val}" required>${hint ? `<div class="muted-small">${hint}</div>` : ""}</div>`;
  return `
    <h3>${p.id ? "Edit plan" : "New plan"}</h3>
    <div class="cc-form-grid">
      <div class="wide"><label for="ccp-name">Plan name</label><input id="ccp-name" maxlength="40" value="${ccEsc(p.name)}" placeholder="e.g. Everyday Classic" required></div>
      ${ccThemePickerHtml(p)}
      ${fld("limit", "Spending limit ($)", p.limit, "1")}
      ${fld("rate", "Interest (% every 2 weeks)", p.rate, "0.01", "Charged on what's still unpaid from the last statement (not on new spending)")}
      ${fld("fee", "Monthly fee ($)", p.monthlyFee, "0.01", "Charged every 4 weeks")}
      ${fld("free", "Interest-free days to pay", p.freeDays, "1", "0–" + CARD_MAX_FREE_DAYS + " days after the statement closes")}
      <div><label for="ccp-minls">Minimum lifestyle tier</label>${ccTierSelectHtml(CC_CLS, p.minLifestyle)}<div class="muted-small">Students need at least this tier to get the card</div></div>
      <div><label for="ccp-mincredit">Minimum credit score</label><input id="ccp-mincredit" type="number" min="0" max="1000" step="1" value="${lendingMinScore(p.minCreditScore)}" required><div class="muted-small">Use 0 to allow students with no credit history to apply.</div></div>
      <div class="wide"><label class="lending-check"><input id="ccp-budget" type="checkbox" ${p.checkAffordability ? "checked" : ""}> Require repayments to fit the weekly budget</label><div class="muted-small">At the full limit, the estimate covers fees, interest and some repayment of the amount borrowed.</div></div>
      ${fld("minpct", "Minimum payment (%)", p.minPct, "0.1", "Smallest repayment due by the due date, as a % of the closing balance")}
      ${fld("late", "Late fee ($)", p.lateFee, "0.01", "If the minimum isn't paid by the due date")}
      ${fld("cash", "Cashback (%)", p.cashbackPct, "0.1", "Of card spending, credited each statement")}
      ${fld("disc", "Class store discount (%)", p.storeDiscountPct, "0.1", "When paying with this card")}
      ${ccRewardEditHtml(p)}
    </div>
    <label>Vouchers <span class="muted-small">issued to the student every statement, valid until the next one</span></label>
    <div class="cc-vouchers-edit">${vRow(0)}${vRow(1)}</div>
    <div class="cc-form-actions"><button class="btn gold" type="submit">Save plan</button><button class="btn" type="button" onclick="ccCancelEdit()">Cancel</button></div>
    <input type="hidden" id="ccp-id" value="${ccEsc(p.id || "")}">`;
}
function ccEditPlan(id) {
  const base = { id: "", name: "", limit: 500, rate: 2, monthlyFee: 0, freeDays: 7, minLifestyle: 0, minPct: 5, lateFee: 5, cashbackPct: 0, rewardEvery: 0, rewardBack: 0, storeDiscountPct: 0, vouchers: [], checkAffordability: true };
  const p = id ? ((CC_CLS.cardPlans || []).find(x => x.id === id) || base) : base;
  const f = document.getElementById("ccPlanForm");
  f.innerHTML = ccPlanFormHtml(p);
  f.classList.remove("hidden");
  ccThemeInit();
  ccRewardPreview();
  document.getElementById("ccNewBtn").classList.add("hidden");
  f.scrollIntoView({ behavior: "smooth", block: "center" });
}
function ccCancelEdit() {
  document.getElementById("ccPlanForm").classList.add("hidden");
  document.getElementById("ccNewBtn").classList.remove("hidden");
}
async function ccSavePlan(e) {
  e.preventDefault();
  const button = e.currentTarget.querySelector('button[type="submit"]');
  if (button.disabled) return false;
  const g = id => document.getElementById("ccp-" + id).value;
  const vouchers = [0, 1].map(i => ({ kind: g("vk" + i), value: g("vv" + i) })).filter(v => v.kind && Number(v.value) > 0);
  const id = g("id");
  const old = id ? (CC_CLS.cardPlans || []).find(p => p.id === id) : null;
  const g0name = g("name");
  const rb = Number(g("rwback")) || 0, re = Number(g("rwevery")) || 0, rwOn = rb > 0 && re > 0;
  if ((rb > 0) !== (re > 0)) {
    ccMsg("ccTMsg", `<div class="error-msg">Fill in both spend-and-earn amounts, or leave both blank.</div>`);
    return false;
  }
  const theme = CC_THEMES.some(t => t.id === g("theme")) ? g("theme") : ccRandomTheme(id);
  button.disabled = true;
  try {
    await saveCardPlan(CURRENT.classCode, {
      id: id || undefined, name: g("name"), limit: g("limit"), rate: g("rate"), monthlyFee: g("fee"), freeDays: g("free"),
      minLifestyle: g("minls"), minCreditScore: g("mincredit"), checkAffordability: document.getElementById("ccp-budget").checked,
      minPct: g("minpct"), lateFee: g("late"), cashbackPct: g("cash"), rewardEvery: rwOn ? g("rwevery") : 0, rewardBack: rwOn ? g("rwback") : 0, storeDiscountPct: g("disc"),
      vouchers, theme, archived: old ? !!old.archived : false
    });
  } catch (e) {
    ccMsg("ccTMsg", '<div class="error-msg">Couldn’t save the card plan. Please try again.</div>');
    return false;
  } finally {
    button.disabled = false;
  }
  await render();
  const saved = (CC_CLS.cardPlans || []).slice().reverse().find(p => id ? p.id === id : p.name === g0name);
  if (theme && saved && saved.theme !== theme) {
    ccMsg("ccTMsg", `<div class="error-msg">Plan saved, but the card colour wasn't kept. SaveCardPlan() in data-money.js needs to store the <code>theme</code> field.</div>`);
    return false;
  }
  ccMsg("ccTMsg", `<div class="success-msg">Plan saved. Changes apply to existing cards at their next statement and in the store straight away.</div>`);
  return false;
}
async function ccRemovePlan(id) {
  const n = CC_STUDENTS.filter(s => s.creditCard && (s.creditCard.status === "active" || s.creditCard.status === "pending") && s.creditCard.planId === id).length;
  const ok = await t29Confirm(n > 0 ? `${ccPlural(n, "student")} hold or applied for this card. It will be retired: hidden from new applicants, but existing cards keep working. Continue?` : "Delete this plan?");
  if (!ok) return;
  await removeCardPlan(CURRENT.classCode, id, n > 0);
  await render();
}
async function ccRestorePlan(id) {
  const p = (CC_CLS.cardPlans || []).find(x => x.id === id);
  if (p) await saveCardPlan(CURRENT.classCode, Object.assign({}, p, { archived: false }));
  await render();
}
async function ccSaveSettings() {
  const g = id => document.getElementById(id);
  await saveCardSettings(CURRENT.classCode, { enabled: g("ccsEnabled").checked, approval: g("ccsApproval").value, statementDay: g("ccsDay").value, splitMin: g("ccsSplit").value, maxCards: g("ccsMax").value,
    overdraftOn: g("ccsOdOn").checked, overdraftFee: g("ccsOdFee").value });
  await setCardLifestylePenalty(CURRENT.classCode, { enabled: g("ccsPenOn").checked, perAmount: g("ccsPenAmt").value, points: g("ccsPenPts").value });
  await render();
  ccMsg("ccTMsg", `<div class="success-msg">Saved.</div>`);
}
function ccOverdraftOfferHtml(offer, i) {
  return `<div class="cc-set" role="group" aria-labelledby="ccOdOffer-${i}">
          <div class="flex-between"><h4 id="ccOdOffer-${i}">Offer ${i + 1}</h4><button class="btn small secondary" type="button" onclick="ccRemoveOverdraftOffer(this)" aria-label="Remove offer ${i + 1}">Remove</button></div>
          <div class="cc-od-fields">
            <div>
              <label for="ccOdScore-${i}">Minimum score</label>
              <div class="cc-num"><input id="ccOdScore-${i}" type="number" min="0" max="1000" step="1" inputmode="numeric" required value="${offer.min}"></div>
            </div>
            <div>
              <label for="ccOdLimit-${i}">Borrowing limit</label>
              <div class="cc-num money"><i aria-hidden="true">$</i><input id="ccOdLimit-${i}" aria-label="Borrowing limit in dollars" type="number" min="0" max="1000" step="1" inputmode="numeric" required value="${offer.overdraft}"></div>
            </div>
          </div>
        </div>`;
}
function ccAddOverdraftOffer(form) {
  const rows = form.querySelector(".cc-od-offers");
  const index = Number(form.dataset.nextOffer);
  form.dataset.nextOffer = index + 1;
  rows.insertAdjacentHTML("beforeend", ccOverdraftOfferHtml({ min: "", overdraft: "" }, index));
  rows.lastElementChild.querySelector("input").focus();
}
function ccRemoveOverdraftOffer(button) {
  const row = button.closest(".cc-set");
  const next = row.nextElementSibling || row.previousElementSibling;
  const form = button.form;
  row.remove();
  (next?.querySelector("button") || form.querySelector(".cc-od-footer button")).focus();
}
async function ccSaveOverdraftOffers(form) {
  const button = form.querySelector('button[type="submit"]');
  button.disabled = true;
  const offers = [...form.querySelectorAll(".cc-od-offers .cc-set")].map(row => {
    const [score, limit] = row.querySelectorAll("input");
    return { min: score.value, overdraft: limit.value };
  });
  try {
    await saveArrangedOverdraftOffers(CURRENT.classCode, offers);
    ccMsg("ccOdMsg", '<div class="success-msg">Overdraft offers saved.</div>');
  } catch (e) {
    ccMsg("ccOdMsg", '<div class="error-msg">Couldn’t save your overdraft offers. Please try again.</div>');
  } finally {
    button.disabled = false;
  }
}
async function ccApprove(username, eligible, planId) {
  if (!eligible && !await t29Confirm("This student is below the lifestyle rating for that card. Approve anyway?")) return;
  const res = await approveCreditCard(CURRENT.classCode, username, planId);
  await render();
  if (!res.ok) ccMsg("ccTMsg", `<div class="error-msg">${ccEsc(res.error)}</div>`);
}
async function ccDecline(username, planId) {
  const res = await declineCreditCard(CURRENT.classCode, username, planId);
  if (!res.ok) ccMsg("ccTMsg", `<div class="error-msg">${ccEsc(res.error)}</div>`);
  await render();
}

/* ================= Store: "Pay with" bar ================= */
// Called by store.js render(). Fills #storePayBar for a student who holds an
// active card; hidden for everyone else.
function ccStoreBarRender(me, cls) {
  const el = document.getElementById("storePayBar");
  if (!el) return;
  const plan = cardIsActive(me) ? cardPlanById(cls, me.creditCard.planId) : null;
  if (!plan) { el.classList.add("hidden"); CC_STORE_PAY = { useCard: false, voucherId: "", split: false, cardMax: "" }; return; }
  const vs = cardUsableVouchers(me, nzDateKey());
  if (!vs.some(v => v.id === CC_STORE_PAY.voucherId)) CC_STORE_PAY.voucherId = "";
  if (!CC_STORE_PAY.init) {
    let d = me.storePayDefault;
    try { d = localStorage.getItem("anw_storePay_" + CURRENT.username) || d; } catch (e) { /* ignore */ }
    CC_STORE_PAY.useCard = d === "card"; CC_STORE_PAY.init = true;
  }
  const useCard = CC_STORE_PAY.useCard;
  const avail = cardAvailable(me.creditCard, plan);
  el.classList.remove("hidden");
  el.innerHTML = `
    <div class="cc-pb-title"><strong>Pay with</strong></div>
    <div class="cc-pb-seg" role="group" aria-label="Payment method">
      <button type="button" class="${useCard ? "" : "on"}" onclick="ccStoreSetPay(false)">Cash<small>${fmtMoney(me.balance)}</small></button>
      <button type="button" class="${useCard ? "on" : ""}" onclick="ccStoreSetPay(true)">${cardsActive(me).length > 1 ? ccEsc(plan.name) + " card" : "Credit card"}<small>${fmtMoney(avail)} available</small></button>
    </div>
    <div class="cc-pb-perks">${useCard
      ? (plan.storeDiscountPct > 0 ? `<span class="cc-chip gold">${plan.storeDiscountPct}% card discount applied</span>` : "")
        + (plan.cashbackPct > 0 ? `<span class="cc-chip mint">${plan.cashbackPct}% cashback</span>` : "")
        + (plan.rewardEvery > 0 && plan.rewardBack > 0 ? `<span class="cc-chip mint">${fmtMoney(plan.rewardBack)} back per ${fmtMoney(plan.rewardEvery)} in one purchase</span>` : "")
        + `<span class="cc-chip plain">Billed on your next statement</span>`
      : `<span class="cc-chip plain">Switch to card for discount &amp; cashback</span>`}</div>
    ${useCard ? `<div class="cc-pb-split">
      <label class="cc-check"><input type="checkbox" ${CC_STORE_PAY.split ? "checked" : ""} onchange="ccStoreSetSplit(this.checked)"> Part card, part cash</label>
      ${CC_STORE_PAY.split ? `<span>Card covers up to $<input id="ccStoreCardMax" type="number" min="0.01" step="0.01" style="width:90px" value="${ccEsc(CC_STORE_PAY.cardMax)}" placeholder="all it can" onchange="ccStoreSetCardMax(this.value)"></span>` : ""}
      <div class="muted-small">${CC_STORE_PAY.split ? "A split gets cashback on the card part but not the store discount. " : ""}Splitting works on purchases of ${fmtMoney(cardSettings(cls).splitMin)} or more, or whenever the card can't cover it all.</div></div>` : ""}
    ${vs.length ? `<div class="cc-pb-voucher"><label for="ccStoreVoucher">Voucher</label>
      <select id="ccStoreVoucher" onchange="ccStoreSetVoucher(this.value)"><option value="">None</option>${vs.map(v => `<option value="${ccEsc(v.id)}" ${CC_STORE_PAY.voucherId === v.id ? "selected" : ""}>${ccEsc(cardVoucherLabel(v))} · by ${ccEsc(cardDateLabel(v.expiryKey))}</option>`).join("")}</select></div>` : ""}`;
}
async function ccStoreSetPay(useCard) {
  CC_STORE_PAY.useCard = !!useCard;
  if (!useCard) CC_STORE_PAY.split = false;
  if (typeof ME_CACHE !== "undefined" && ME_CACHE) ME_CACHE.storePayDefault = useCard ? "card" : "cash";
  try { localStorage.setItem("anw_storePay_" + CURRENT.username, useCard ? "card" : "cash"); } catch (e) { /* ignore */ }
  ccStoreRefresh();
  try { await setStorePayDefault(CURRENT.username, !!useCard); }
  catch (e) { console.error("Couldn't save store default to the server. Check Firestore rules allow storePayDefault:", e); }
}
function ccStoreSetSplit(on) { CC_STORE_PAY.split = !!on; ccStoreRefresh(); }
function ccStoreSetCardMax(v) { CC_STORE_PAY.cardMax = v === "" ? "" : String(Math.max(0, Number(v) || 0)); ccStoreRefresh(); }
function ccStoreSetVoucher(id) { CC_STORE_PAY.voucherId = id || ""; ccStoreRefresh(); }
function ccStoreRefresh() {
  if (typeof ME_CACHE !== "undefined" && ME_CACHE && typeof CLS_CACHE !== "undefined" && CLS_CACHE) ccStoreBarRender(ME_CACHE, CLS_CACHE);
  if (typeof updateAllBuyLabels === "function") updateAllBuyLabels();
}
