let CURRENT, IS_TEACHER, PLANS = [], planSignature;
const pendingDeposits = new Set();
const pendingWithdrawals = new Set();

function paintChrome() {
  paintIconSlots();
  document.getElementById("pageTitle").innerHTML = icon("sprout", 26) + " Term Deposit";
  document.getElementById("pageIntro").textContent = IS_TEACHER
    ? "Create term deposit plans for your class, each with its own minimum deposit, term length, weekly interest rate and early withdrawal fee. You can edit them later."
    : "Lock money away for a fixed number of days to earn interest. Break it early and you'll pay a fee instead.";
  document.getElementById("hAdd").innerHTML = "Add a term deposit plan";
  document.getElementById("addBtn").innerHTML = "Add plan";
  document.getElementById("hMine").innerHTML = "My term deposits";
  document.getElementById("hEdit").innerHTML = "Edit term deposit plan";
}

async function init() {
  const u = await requireLogin();
  if (!u) return;
  CURRENT = u;
  IS_TEACHER = u.role === "teacher";
  document.getElementById("whoami").textContent = t29DisplayName(u);
  document.getElementById("navHome").href = IS_TEACHER ? "teacher.html" : "student.html";
  document.getElementById("navHomeLabel").textContent = "Dashboard";
  document.getElementById("teacherPanel").classList.toggle("hidden", !IS_TEACHER);
  document.getElementById("mineCard").classList.toggle("hidden", IS_TEACHER);
  paintChrome();
  // These 8 jobs are all independent of each other (each is its own
  // guarded, self-contained check-and-maybe-write), so running them one
  // at a time — 8 separate sequential network round-trips — was a big
  // chunk of load time, especially on a slow mobile connection. Running
  // them together cuts that to roughly the time of the single slowest one.
  const T29_STARTUP_JOBS = Promise.all([
    IS_TEACHER
      ? safeBgJob(payDayForClassIfDue(u.classCode), "payDayForClassIfDue")
      : safeBgJob(payMyWageIfDue(u.username), "payMyWageIfDue"),
    IS_TEACHER
      ? safeBgJob(dailyLifeAllowanceForClassIfDue(u.classCode), "dailyLifeAllowanceForClassIfDue")
      : safeBgJob(payMyDailyLifeAllowanceIfDue(u.username), "payMyDailyLifeAllowanceIfDue"),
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
  await t29FirstPaint(render);
  await T29_STARTUP_JOBS;
  // These popups read the results of the jobs above, so they still need
  // to run afterwards — but stay sequential since each checks whether
  // another popup is already showing before deciding to show its own.
  await checkWeeklyEventPopup(u.username, u.classCode);
  await checkBigEventPopup(u.username, u.classCode);
  await render();
}

async function render() {
  // getUser and getClass are independent reads — CURRENT.classCode is
  // already known without needing `me` first, so fetch both at once
  // instead of waiting on one before starting the other.
  const [me, cls] = await Promise.all([getUserCached(CURRENT.username), getClassCached(CURRENT.classCode)]);
  if (!me || !cls) return;
  const plans = (cls.termDepositPlans || []).filter(p => p.active);
  // Background reconciliation can finish while the student is entering an amount.
  const signature = JSON.stringify(plans);
  if (signature !== planSignature) {
    renderPlans(plans);
    planSignature = signature;
  }

  if (!IS_TEACHER) {
    const deposits = me.termDeposits || [];
    document.getElementById("noMine").classList.toggle("hidden", deposits.length > 0);
    const box = document.getElementById("myDeposits");
    box.innerHTML = "";
    const today = nzDateKey();
    deposits.forEach(d => {
      const terms = termDepositPlanFor(d, cls);
      const mature = d.matureDate && d.matureDate <= today;
      const feePct = Math.min(100, Math.max(0, Number(terms?.earlyFeePct) || 0));
      const state = !terms ? "Terms unavailable. Ask your teacher to check this deposit."
        : mature ? "Ready for maturity payout" : `${feePct}% fee if withdrawn early`;
      const row = document.createElement("div");
      row.className = "auto-row";
      row.innerHTML = `
        <div class="auto-details"><strong>${fmtMoney(d.amount)}</strong> in ${escapeHtml(terms?.name || "Term deposit")}
          <div class="muted-small">Matures ${escapeHtml(d.matureDate || "date unavailable")} &middot; ${state}</div>
        </div>
        ${terms && !mature ? '<button class="btn small coral" type="button">Withdraw early</button>' : ""}
      `;
      row.querySelector("button")?.addEventListener("click", () => withdrawEarly(d.id, feePct));
      box.appendChild(row);
    });
  }
}

function renderPlans(plans) {
  PLANS = plans;

  const list = document.getElementById("planList");
  list.innerHTML = "";
  document.getElementById("noPlans").classList.toggle("hidden", plans.length > 0);

  plans.forEach(p => {
    const div = document.createElement("div");
    div.className = "card company-card";
    div.innerHTML = `
      <div class="flex-between">
        <div>
          <h4>${escapeHtml(p.name)}</h4>
          <p class="muted-small">Minimum ${fmtMoney(p.minAmount)} &middot; ${Number(p.days)} days &middot; ${Number(p.rate)}% interest/week (compounds to maturity) &middot; ${Math.min(100, Math.max(0, Number(p.earlyFeePct) || 0))}% fee if broken early</p>
        </div>
        <div>
          ${IS_TEACHER
            ? `<div class="row-flex" style="gap:8px;">
                 <button class="btn small" type="button" data-edit>Edit</button>
                 <button class="btn small coral" type="button" data-remove>Remove</button>
               </div>`
            : `<div class="row-flex" style="gap:8px;">
                 <input type="number" min="${Number(p.minAmount)}" step="0.01" id="amt-${escapeHtml(p.id)}" aria-label="Deposit amount for ${escapeHtml(p.name)}" placeholder="Amount" style="max-width:140px;">
                 <button class="btn small gold" type="button" id="depositBtn-${escapeHtml(p.id)}">Deposit</button>
               </div>`}
        </div>
      </div>
      <div id="msg-${escapeHtml(p.id)}" role="status"></div>
    `;
    if (IS_TEACHER) {
      div.querySelector("[data-edit]").addEventListener("click", () => openEditPlan(p.id));
      div.querySelector("[data-remove]").addEventListener("click", () => deletePlan(p.id));
    } else {
      const button = div.querySelector("button");
      button.disabled = pendingDeposits.has(p.id);
      button.addEventListener("click", () => openDeposit(p.id));
    }
    list.appendChild(div);
  });
}

async function addPlan(e) {
  e.preventDefault();
  const plan = {
    name: document.getElementById("tName").value.trim(),
    minAmount: document.getElementById("tMin").value,
    days: document.getElementById("tDays").value,
    rate: document.getElementById("tRate").value,
    earlyFeePct: document.getElementById("tFee").value
  };
  await addTermDepositPlan(CURRENT.classCode, plan);
  document.getElementById("addMsg").innerHTML = `<div class="success-msg">Plan added!</div>`;
  ["tName","tMin","tDays","tRate","tFee"].forEach(id => document.getElementById(id).value = "");
  await render();
  return false;
}

function openEditPlan(id) {
  const p = PLANS.find(pl => pl.id === id);
  if (!p) return;
  document.getElementById("eId").value = p.id;
  document.getElementById("eName").value = p.name;
  document.getElementById("eMin").value = p.minAmount;
  document.getElementById("eDays").value = p.days;
  document.getElementById("eRate").value = p.rate;
  document.getElementById("eFee").value = p.earlyFeePct;
  document.getElementById("editMsg").innerHTML = "";
  document.getElementById("editPlanCard").classList.remove("hidden");
  document.getElementById("editPlanCard").scrollIntoView({ behavior: "smooth", block: "start" });
}

function cancelEditPlan() {
  document.getElementById("editPlanCard").classList.add("hidden");
}

async function saveEditPlan(e) {
  e.preventDefault();
  const id = document.getElementById("eId").value;
  const plan = {
    name: document.getElementById("eName").value.trim(),
    minAmount: document.getElementById("eMin").value,
    days: document.getElementById("eDays").value,
    rate: document.getElementById("eRate").value,
    earlyFeePct: document.getElementById("eFee").value
  };
  const button = e.submitter || e.target.querySelector('[type="submit"]');
  if (button?.disabled) return false;
  if (button) button.disabled = true;
  try {
    await editTermDepositPlan(CURRENT.classCode, id, plan);
    document.getElementById("editPlanCard").classList.add("hidden");
    await render();
  } catch {
    document.getElementById("editMsg").textContent = "Couldn't save this plan. Refresh the page and try again.";
  } finally {
    if (button) button.disabled = false;
  }
  return false;
}

async function deletePlan(id) {
  if (await t29Confirm("Remove this term deposit plan? Existing deposits under it are unaffected.")) {
    await removeTermDepositPlan(CURRENT.classCode, id);
    await render();
  }
}

async function openDeposit(id) {
  // Same double-tap guard as buy() in market.js — no confirm() here to
  // absorb an eager double-click before the first deposit's result shows.
  const btn = document.getElementById("depositBtn-" + id);
  if (pendingDeposits.has(id)) return;
  pendingDeposits.add(id);
  if (btn) btn.disabled = true;
  try {
    const amt = document.getElementById("amt-" + id).value;
    const res = await openTermDeposit(CURRENT.username, CURRENT.classCode, id, amt);
    if (!res.ok) {
      const message = document.getElementById("msg-" + id);
      if (message) message.innerHTML = `<div class="error-msg">${escapeHtml(res.error)}</div>`;
      return;
    }
    const input = document.getElementById("amt-" + id);
    if (input) input.value = "";
    await render();
    // render() rebuilds the plan's card (and its message box), so the
    // message goes in afterwards.
    flashMsg(document.getElementById("msg-" + id), `<div class="success-msg">Locked in!</div>`);
  } finally {
    pendingDeposits.delete(id);
    const currentButton = document.getElementById("depositBtn-" + id);
    if (currentButton) currentButton.disabled = false;
  }
}

async function withdrawEarly(depositId, feePct) {
  if (pendingWithdrawals.has(depositId)) return;
  pendingWithdrawals.add(depositId);
  try {
    const fee = feePct ? `You'll pay a ${feePct}% withdrawal fee and forfeit interest.` : "You'll forfeit interest.";
    if (!await t29Confirm(`Withdraw early? ${fee}`)) return;
    const result = await withdrawTermDepositEarly(CURRENT.username, depositId, feePct);
    if (!result.ok) {
      if (result.feeChanged) {
        window._rcDel?.("classes", CURRENT.classCode);
        await render();
      }
      await t29Alert(result.error || "Couldn't withdraw this deposit. Please try again.");
      return;
    }
    await render();
  } finally {
    pendingWithdrawals.delete(depositId);
  }
}

document.addEventListener("DOMContentLoaded", init);
