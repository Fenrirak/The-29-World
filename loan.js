let CURRENT, IS_TEACHER;
let LOAN_CONTEXT, LOAN_SUBMITTING = false;

function paintChrome() {
  paintIconSlots();
  document.getElementById("pageTitle").innerHTML = icon("loan", 26) + " Loans";
  document.getElementById("pageIntro").textContent = IS_TEACHER
    ? "Set up bank loan ranges, class borrowing limits, and the pay-day threshold for student loan repayments."
    : "Bank loans charge interest when you borrow and each Monday while you owe money. Interest-free student loans pay for training in selected jobs.";
  document.getElementById("hSettings").innerHTML = "Loan settings";
  document.getElementById("addTierBtn").innerHTML = "Add loan range";
  document.getElementById("labTierMin").innerHTML = "Minimum amount";
  document.getElementById("labTierMax").innerHTML = "Maximum amount";
  document.getElementById("labTierTerm").innerHTML = "Term (weeks)";
  document.getElementById("labTierRate").innerHTML = "Interest rate (% per week, compounding)";
  document.getElementById("labMaxLoan").innerHTML = "Overall maximum loan amount (0 = no extra cap beyond the ranges above)";
  document.getElementById("labMaxLoanCount").innerHTML = "Maximum number of loans a student can have open at once (0 = no limit)";
  document.getElementById("saveMaxLoanBtn").innerHTML = "Save maximums";
  document.getElementById("hLoanLifestyle").innerHTML = "Lifestyle rating penalty";
  document.getElementById("labLoanLifestyleEnabled").textContent = "Dock lifestyle points for outstanding loans";
  document.getElementById("labLoanLifestylePoints").innerHTML = "Lifestyle points lost";
  document.getElementById("labLoanLifestylePerAmount").innerHTML = "Per this much owed";
  document.getElementById("saveLoanLifestyleBtn").innerHTML = "Save penalty";
  document.getElementById("hTake").innerHTML = "Take out a loan";
  document.getElementById("labLoanAmount").innerHTML = "How much do you want to borrow?";
  document.getElementById("takeLoanBtn").textContent = "Review and borrow";
  document.getElementById("hMyLoan").innerHTML = "My loans";
  document.getElementById("hPastLoans").innerHTML = "Loan history";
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
  document.getElementById("studentPanel").classList.toggle("hidden", IS_TEACHER);
  paintChrome();
  document.getElementById("loanAmount").addEventListener("input", updateLoanPreview);
  // Same fix as the other pages: run the independent background jobs
  // together instead of one sequential network round-trip each. This page
  // previously fired none of these at all — not even its own
  // processLoanInterest — so loan interest/pay day/etc. for the class only
  // ever got processed by whichever other page a student happened to load.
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

function termLabel(weeks) {
  return `${weeks} week${weeks === 1 ? "" : "s"}`;
}

async function render() {
  const cls = withNewModuleDefaults(await getClassCached(CURRENT.classCode));
  const tiers = cls.loanTiers || [];

  if (IS_TEACHER) {
    const list = document.getElementById("tierList");
    list.innerHTML = "";
    document.getElementById("noTiers").classList.toggle("hidden", tiers.length > 0);
    tiers.forEach(t => {
      const div = document.createElement("div");
      div.className = "card company-card";
      div.innerHTML = `
        <div class="flex-between">
          <div>
            <h4>${fmtMoney(t.min)}: ${fmtMoney(t.max)}</h4>
            <p>${termLabel(t.termWeeks)} · <strong>${t.rate}%</strong> interest per week</p>
            <p class="muted-small">${loanRangeRequirements(t)}</p>
          </div>
          <div>
            <button class="btn small secondary" onclick="editTier('${t.id}')">Edit</button>
            <button class="btn small coral" onclick="removeTier('${t.id}')">Remove</button>
          </div>
        </div>
      `;
      list.appendChild(div);
    });
    document.getElementById("maxLoanInput").value = cls.maxLoanAmount || "";
    document.getElementById("maxLoanCountInput").value = cls.maxLoanCount || "";
    t29FillSetting("studentLoanThresholdInput", studentLoanThreshold(cls));
    const lc = cls.lifestyleConfig.loan;
    document.getElementById("loanLifestyleEnabled").checked = !!(lc && lc.enabled);
    document.getElementById("loanLifestylePoints").value = lc && lc.points ? lc.points : "";
    document.getElementById("loanLifestylePerAmount").value = lc && lc.perAmount ? lc.perAmount : "";
  }

  if (!IS_TEACHER) {
    const me = await getUserCached(CURRENT.username);
    if (!me) return;
    LOAN_CONTEXT = { cls, me };
    const options = tiers.filter(t => t.active);
    const optBox = document.getElementById("loanOptionsList");
    optBox.innerHTML = "";
    document.getElementById("noTiersStudent").classList.toggle("hidden", options.length > 0);
    document.getElementById("loanOptions").classList.toggle("hidden", options.length === 0);
    optBox.innerHTML = options.slice().sort((a, b) => a.min - b.min).map(t =>
      `<div class="lending-option"><strong>${fmtMoney(t.min)} – ${fmtMoney(t.max)}</strong>
        <span>${termLabel(t.termWeeks)} · ${t.rate}% per week</span>
        <small>${loanRangeRequirements(t)}</small></div>`
    ).join("");

    const loans = me.loans || [];
    const activeLoans = loans.filter(l => l.status === "active");
    const atCountLimit = cls.maxLoanCount > 0 && activeLoans.length >= cls.maxLoanCount;
    document.getElementById("noLoan").classList.toggle("hidden", activeLoans.length > 0 || atCountLimit);
    document.getElementById("loanLimitReached").classList.toggle("hidden", !atCountLimit);
    if (atCountLimit) {
      document.getElementById("loanLimitReached").textContent =
        `You have ${cls.maxLoanCount} loan${cls.maxLoanCount === 1 ? "" : "s"} open. That's the max your teacher allows at once. Pay one off to borrow again.`;
    }

    const lc = cls.lifestyleConfig.loan;
    const noteEl = document.getElementById("loanLifestyleNote");
    if (lc && lc.enabled && lc.perAmount > 0 && lc.points > 0) {
      const currentOwed = activeLoans.reduce((sum, l) => sum + l.owed, 0);
      const pointsLost = Math.floor(currentOwed / lc.perAmount) * lc.points;
      noteEl.classList.remove("hidden");
      noteEl.innerHTML = pointsLost > 0
        ? `Owing ${fmtMoney(currentOwed)} is currently costing you <strong>${pointsLost} lifestyle point${pointsLost === 1 ? "" : "s"}</strong> (${lc.points} point${lc.points === 1 ? "" : "s"} lost per ${fmtMoney(lc.perAmount)} owed).`
        : `Loans here cost lifestyle points once you owe ${fmtMoney(lc.perAmount)} or more (${lc.points} point${lc.points === 1 ? "" : "s"} per ${fmtMoney(lc.perAmount)} owed).`;
    } else {
      noteEl.classList.add("hidden");
    }

    const box = document.getElementById("myLoanBox");
    box.innerHTML = "";
    document.getElementById("loanAmount").disabled = options.length === 0;
    const todayKey = nzDateKeyLocal();
    activeLoans.forEach(loan => {
      const isStudent = loan.kind === "student";
      const overdue = !!loan.dueDate && loan.dueDate < todayKey;
      const currentLoan = { ...loan };
      accrueLoanInterest(currentLoan, isoWeekKey());
      const owed = currentLoan.owed;
      const target = !isStudent && loan.weeklyCompounding && loan.termWeeks >= 1 && loan.termWeeks <= 520
        ? loanWeeklyEstimate(loan.principal, loan.rate, loan.termWeeks).weekly : 0;
      const terms = isStudent
        ? `<strong>Student loan · ${escapeHtml(loan.jobTitle || "Job training")}</strong>
            <div class="muted-small">${fmtMoney(loan.principal)} borrowed · 0% interest</div>
            <div class="muted-small">Pay day puts 12% of gross pay above ${fmtMoney(studentLoanThreshold(cls))} towards your student loans. You can make extra repayments below.</div>`
        : `<strong>${fmtMoney(loan.principal)}</strong> borrowed &middot; ${loan.rate}%/week over ${termLabel(loan.termWeeks)}
            <div class="muted-small">Due ${loan.dueDate}${overdue ? ". Overdue" : ""}</div>
            ${target ? `<div class="muted-small">Original weekly repayment target: ${fmtMoney(target)}</div>` : ""}`;
      const row = document.createElement("div");
      row.className = "card company-card";
      row.style.marginBottom = "12px";
      row.innerHTML = `
        <div class="auto-row">
          <div class="auto-details">
            ${terms}
          </div>
          <div class="${overdue ? 'status-declined' : 'status-pending'}">${fmtMoney(owed)} owed</div>
        </div>
        <form onsubmit="return repayLoanForm(event, '${loan.id}')" style="margin-top:12px;">
          <label for="repayAmount-${loan.id}">Repay amount (up to ${fmtMoney(owed)})</label>
          <input id="repayAmount-${loan.id}" type="number" min="0.01" max="${owed}" step="0.01" required>
          <button class="btn gold" type="submit">Make a repayment</button>
        </form>
        <div id="repayMsg-${loan.id}"></div>
      `;
      box.appendChild(row);
    });

    const past = loans.filter(l => l.status === "paid").slice().reverse();
    document.getElementById("pastLoansCard").classList.toggle("hidden", past.length === 0);
    const pastBox = document.getElementById("pastLoansList");
    pastBox.innerHTML = "";
    past.forEach(l => {
      const row = document.createElement("div");
      row.className = "auto-row";
      const terms = l.kind === "student"
        ? `<strong>Student loan · ${escapeHtml(l.jobTitle || "Job training")}</strong><div class="muted-small">${fmtMoney(l.principal)} borrowed · 0% interest</div>`
        : `<strong>${fmtMoney(l.principal)}</strong> borrowed &middot; ${l.rate}%/week over ${termLabel(l.termWeeks)}`;
      row.innerHTML = `<div class="auto-details">${terms}<div class="muted-small">Taken ${l.takenDate}</div></div><span class="status-approved">Paid off</span>`;
      pastBox.appendChild(row);
    });

    updateLoanPreview();
  }
}

// Same NZ-calendar date key format used server-side, computed client-side
// just for the "is this overdue" comparison in the UI.
function nzDateKeyLocal() {
  return nzDateKey();
}

function loanRangeRequirements(tier) {
  const min = lendingMinScore(tier.minCreditScore);
  return `${min ? `Credit score ${min}+` : "Open to students with no credit history"} · ${tier.checkAffordability ? "Budget check required" : "No budget check required"}`;
}

function updateLoanPreview() {
  const input = document.getElementById("loanAmount");
  const preview = document.getElementById("loanPreview");
  const button = document.getElementById("takeLoanBtn");
  button.disabled = true;
  preview.replaceChildren();
  if (!LOAN_CONTEXT || input.disabled || !input.value || !input.validity.valid) return;
  const { cls, me } = LOAN_CONTEXT;
  const offer = bankLoanOffer(cls, me, cleanAmount(input.value), CURRENT.username);
  if (offer.error) { preview.textContent = offer.error; return; }
  const score = offer.score === null ? "No credit history yet" : `Your score is ${offer.score}`;
  const credit = offer.minimum
    ? `${score}. This loan needs ${offer.minimum} or higher.`
    : `${score}. This loan is open without a score.`;
  const budgetStatus = offer.after >= 0 ? `${fmtMoney(offer.after)} left per week` : `${fmtMoney(-offer.after)} short per week`;
  preview.innerHTML = `<div class="lending-quote">
    <div class="lending-quote-head"><strong>Your loan estimate</strong><span>${termLabel(offer.terms[1])} · ${offer.terms[2]}% per week</span></div>
    <dl class="lending-quote-totals">
      <div><dt>Weekly target</dt><dd>${fmtMoney(offer.weekly)}</dd></div>
      <div><dt>Total repayment</dt><dd>${fmtMoney(offer.total)}</dd></div>
    </dl>
    <p class="muted-small">Estimate if you pay each week before Monday, starting this week. The last payment may be smaller. Paying more slowly can cost more.</p>
    <div class="lending-quote-checks">
      <div><strong>Credit history</strong><span class="${offer.creditOK ? "" : "ticker-down"}">${credit}</span></div>
      <div><strong>Weekly budget</strong><span class="${offer.budgetCheck && offer.after < 0 ? "ticker-down" : ""}">${budgetStatus} after this loan.${offer.budgetCheck ? (offer.after < 0 ? " Try a smaller amount." : "") : " Estimate only for this loan."}</span></div>
    </div>
    <details><summary>See budget estimate</summary><p class="muted-small">${fmtMoney(offer.budget.income)} regular income − ${fmtMoney(offer.budget.bills)} bills and current repayments − ${fmtMoney(offer.weekly)} for this loan.</p></details>
  </div>`;
  button.disabled = LOAN_SUBMITTING || !offer.approved;
  return offer;
}

async function addTier(e) {
  e.preventDefault();
  const tier = {
    min: document.getElementById("tierMin").value,
    max: document.getElementById("tierMax").value,
    termWeeks: document.getElementById("tierTerm").value,
    rate: document.getElementById("tierRate").value,
    minCreditScore: document.getElementById("tierCredit").value,
    checkAffordability: document.getElementById("tierBudget").checked
  };
  if (Number(tier.min) >= Number(tier.max)) {
    document.getElementById("tierMsg").innerHTML = `<div class="error-msg">The maximum amount needs to be more than the minimum.</div>`;
    return false;
  }
  const editingId = document.getElementById("addTierBtn").dataset.editingId;
  const button = document.getElementById("addTierBtn");
  if (button.disabled) return false;
  button.disabled = true;
  try {
    if (editingId) await updateLoanTier(CURRENT.classCode, editingId, tier);
    else await addLoanTier(CURRENT.classCode, tier);
    resetTierForm();
    document.getElementById("tierMsg").innerHTML = '<div class="success-msg">Loan range saved.</div>';
    await render();
  } catch (err) {
    document.getElementById("tierMsg").innerHTML = '<div class="error-msg">Couldn’t save the loan range. Please try again.</div>';
  } finally {
    button.disabled = false;
  }
  return false;
}

function resetTierForm() {
  const button = document.getElementById("addTierBtn");
  button.form.reset();
  delete button.dataset.editingId;
  button.textContent = "Add loan range";
  document.getElementById("cancelTierBtn").classList.add("hidden");
}

async function editTier(id) {
  const cls = await getClassCached(CURRENT.classCode);
  const tier = (cls.loanTiers || []).find(t => t.id === id);
  if (!tier) return;
  document.getElementById("tierMin").value = tier.min;
  document.getElementById("tierMax").value = tier.max;
  document.getElementById("tierTerm").value = tier.termWeeks;
  document.getElementById("tierRate").value = tier.rate;
  document.getElementById("tierCredit").value = lendingMinScore(tier.minCreditScore);
  document.getElementById("tierBudget").checked = tier.checkAffordability === true;
  document.getElementById("addTierBtn").dataset.editingId = id;
  document.getElementById("addTierBtn").innerHTML = "Save changes";
  document.getElementById("cancelTierBtn").classList.remove("hidden");
  document.getElementById("addTierBtn").scrollIntoView({ behavior: "smooth", block: "center" });
}

async function removeTier(id) {
  if (await t29Confirm("Remove this loan range?")) {
    await removeLoanTier(CURRENT.classCode, id);
    await render();
  }
}

async function saveStudentLoanSettings(event) {
  event.preventDefault();
  const button = event.currentTarget.querySelector("button");
  if (button.disabled) return;
  const msg = document.getElementById("studentLoanSettingsMsg");
  button.disabled = true;
  try {
    await saveStudentLoanThreshold(CURRENT.classCode, document.getElementById("studentLoanThresholdInput").value);
    msg.className = "success-msg";
    msg.textContent = "Repayment threshold saved.";
  } catch (err) {
    msg.className = "error-msg";
    msg.textContent = err.message || "Couldn't save the threshold. Try again.";
  } finally {
    button.disabled = false;
  }
}

async function saveMaxLoan() {
  const amount = document.getElementById("maxLoanInput").value || 0;
  const count = document.getElementById("maxLoanCountInput").value || 0;
  await Promise.all([
    setMaxLoanAmount(CURRENT.classCode, amount),
    setMaxLoanCount(CURRENT.classCode, count)
  ]);
  document.getElementById("maxLoanMsg").innerHTML = `<div class="success-msg">Saved!</div>`;
  await render();
}

async function saveLoanLifestylePenalty() {
  const enabled = document.getElementById("loanLifestyleEnabled").checked;
  const points = document.getElementById("loanLifestylePoints").value || 0;
  const perAmount = document.getElementById("loanLifestylePerAmount").value || 0;
  if (enabled && (!(Number(points) > 0) || !(Number(perAmount) > 0))) {
    document.getElementById("loanLifestyleMsg").innerHTML = `<div class="error-msg">Enter both a points value and an amount greater than zero to turn this on.</div>`;
    return;
  }
  await setLoanLifestylePenalty(CURRENT.classCode, { enabled, points, perAmount });
  document.getElementById("loanLifestyleMsg").innerHTML = `<div class="success-msg">Saved!</div>`;
  await render();
}

async function takeLoanForm(e) {
  e.preventDefault();
  if (LOAN_SUBMITTING) return false;
  const offer = updateLoanPreview();
  if (!offer?.approved) return false;
  const amount = cleanAmount(document.getElementById("loanAmount").value);
  LOAN_SUBMITTING = true;
  document.getElementById("takeLoanBtn").disabled = true;
  try {
    if (!await t29Confirm(`Borrow ${fmtMoney(amount)}? Aim to repay ${fmtMoney(offer.weekly)} a week for up to ${termLabel(offer.terms[1])}, starting this week. Estimated total: ${fmtMoney(offer.total)}.`)) return false;
    const res = await takeLoan(CURRENT.username, CURRENT.classCode, amount, offer.terms);
    const box = document.getElementById("takeLoanMsg");
    box.className = res.ok ? "success-msg" : "error-msg";
    box.textContent = res.ok ? `Loan approved. You owe ${fmtMoney(res.owed)} so far. See My loans for your due date.` : res.error;
    if (res.ok) document.getElementById("loanAmount").value = "";
    await render();
    return false;
  } finally {
    LOAN_SUBMITTING = false;
    updateLoanPreview();
  }
}

async function repayLoanForm(e, loanId) {
  e.preventDefault();
  // Same guard as takeLoanForm above.
  const btn = e.target.querySelector("button[type=submit]");
  if (btn && btn.disabled) return false;
  if (btn) btn.disabled = true;
  try {
    const amount = document.getElementById(`repayAmount-${loanId}`).value;
    const res = await repayLoan(CURRENT.username, loanId, amount);
    if (!res.ok) {
      document.getElementById(`repayMsg-${loanId}`).innerHTML = `<div class="error-msg">${res.error}</div>`;
      return false;
    }
    await render();
    return false;
  } finally {
    if (btn) btn.disabled = false;
  }
}

document.addEventListener("DOMContentLoaded", init);
