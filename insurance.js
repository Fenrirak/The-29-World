let CURRENT, IS_TEACHER, EDITING_PLAN_ID = null;
let EDITING_PLAN_REVISION = null, SAVING_PLAN = false, CHANGING_COVER = false;
let RENDER_SEQUENCE = 0;
// While a big event is waiting, signing up and cancelling are held (see bigEventLockUi in events-ui.js).
let BE_LOCK = null;

const DAY_INDEX = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

function nextPaymentInfo(dayAbbr) {
  const targetIdx = Object.hasOwn(DAY_INDEX, dayAbbr) ? DAY_INDEX[dayAbbr] : DAY_INDEX.Fri;
  // Payments run on the NZ calendar, so work out "today" in NZ time (using
  // the server-corrected clock), not the visiting device's own timezone.
  const now = trustedNow();
  const todayIdx = DAY_INDEX[nzDayName(now)];
  const daysUntil = (targetIdx - todayIdx + 7) % 7;
  const next = new Date(`${dateKeyPlusDays(nzDateKey(now), daysUntil)}T12:00:00Z`);
  return {
    daysUntil,
    dateStr: next.toLocaleDateString("en-NZ", { weekday: "long", month: "short", day: "numeric", timeZone: "UTC" }),
    isToday: daysUntil === 0
  };
}

function insuranceStarCount(n) { return Math.max(0, Math.min(5, Math.trunc(Number(n) || 0))); }

function stars(n) {
  n = insuranceStarCount(n);
  return n ? '★'.repeat(n) + '☆'.repeat(5 - n) : "";
}

const COVERAGE_LABEL = { jobs: "Jobs / Income", general: "General (bad random events)", property: "Property", transport: "Transport" };

// Property and transport plans are grouped into insurance companies (see
// insuranceCompaniesOf in data-life.js). These are filled on every render.
let COMPANIES = [];
let PLANS_BY_ID = new Map();
const heldInsurance = user => Array.isArray(user.insurance) ? user.insurance : [];
// Company cards the viewer has opened — kept across re-renders (e.g. after
// signing up) so the card they were looking at doesn't snap shut.
const OPEN_COMPANIES = new Set();
const KIND_INFO = {
  transport: { icon: "car", title: "Car & transport insurance" },
  property: { icon: "house", title: "Home & property insurance" }
};

// Fills the "Type of cover" list for the chosen coverage (property and
// transport only — the list is hidden for the others). `selected` picks a
// type (when editing); without it the current pick is kept if still valid.
function updatePlanTypeSelect(selected) {
  const coverage = document.getElementById("pCoverage").value;
  const types = INSURANCE_TYPES[coverage] || [];
  const sel = document.getElementById("pInsType");
  const keep = selected !== undefined ? selected : sel.value;
  sel.innerHTML = `<option value="" disabled>Choose a type…</option>`
    + types.map(t => `<option value="${t.key}">${escapeHtml(t.label)}</option>`).join("");
  sel.value = types.some(t => t.key === keep) ? keep : "";
  document.getElementById("pInsTypeWrap").classList.toggle("hidden", !types.length);
}

// Shows the company + type pickers for property/transport plans and fills
// the company list with that kind's companies. `companyId`/`insType` pick
// what's selected (when editing); without them the current picks are kept
// when still valid.
function updatePlanFormForCoverage(companyId, insType) {
  const coverage = document.getElementById("pCoverage").value;
  const hasCompanies = !!INSURANCE_TYPES[coverage];
  document.getElementById("pCompanyWrap").classList.toggle("hidden", !hasCompanies);
  updatePlanTypeSelect(insType);
  const sel = document.getElementById("pCompany");
  const keep = companyId !== undefined ? companyId : sel.value;
  const companies = COMPANIES.filter(c => c.coverage === coverage);
  sel.innerHTML = `<option value="" disabled>Choose a company…</option>`
    + companies.map(c => `<option value="${escapeHtml(c.id)}">${escapeHtml(c.name)}</option>`).join("")
    + `<option value="new">+ New company…</option>`;
  sel.value = (keep === "new" || companies.some(c => c.id === keep)) ? keep : (companies.length ? "" : "new");
  updateCompanyNameField();
  document.getElementById("labName").textContent = hasCompanies ? "Plan name (optional. Blank uses the type)" : "Plan name";
  document.getElementById("pName").placeholder = hasCompanies ? "e.g. Premium Cover" : "e.g. Basic Cover";
}

function updateCompanyNameField() {
  const isNew = document.getElementById("pCompany").value === "new";
  document.getElementById("pCompanyNameWrap").classList.toggle("hidden", !isNew);
}

// "Transport — Comprehensive Insurance", or just "Transport" with no type.
function coverageText(p) {
  const typeLabel = insuranceTypeLabel(p.coverage, p.insType);
  return (COVERAGE_LABEL[p.coverage] || "—") + (typeLabel ? `: ${typeLabel}` : "");
}

// Sign up / cancel for students, edit / remove for the teacher.
function planButtonsHtml(p, owned) {
  const id = escapeHtml(p.id), arg = escapeHtml(JSON.stringify(p.id));
  if (IS_TEACHER) {
    return `<button class="btn small secondary" onclick="startEditPlan(${arg})">Edit</button>
      <button class="btn small coral" onclick="deletePlan(${arg})">Remove</button>`;
  }
  const held = BE_LOCK && BE_LOCK.locked ? BE_LOCK.attr : "";
  return owned
    ? `<button class="btn small secondary" id="cancelBtn-${id}" onclick="cancelPlan(${arg})"${held}>Cancel cover</button>`
    : `<button class="btn small gold" id="buyBtn-${id}" onclick="buyPlan(${arg})"${held}>Sign up</button>`;
}

function planPriceHtml(p, me) {
  const fee = Number(p.signupFee) || 0;
  const rating = stars(p.stars);
  return `<strong>${fmtMoney(p.price)}</strong>/week &middot; ${fmtMoney(p.excess)} excess`
    + (fee ? ` &middot; ${priceWithLifeDiscount(me, "insurance", fee)} sign-up fee` : "")
    + (rating ? ` &middot; <span class="ticker-up" role="img" aria-label="${rating.lastIndexOf('★') + 1} out of 5 lifestyle stars">${rating}</span>` : "");
}

// A Jobs / General plan (or an older property/transport plan that isn't in
// a company yet) — shown on its own card, same as always.
function singlePlanCardHtml(p, me) {
  const owned = heldInsurance(me).includes(p.id);
  const needsCompany = IS_TEACHER && INSURANCE_TYPES[p.coverage];
  return `
    <div class="card company-card">
      <div class="flex-between">
        <div>
          <h4>${escapeHtml(p.name)} ${owned ? '<span class="badge mint">You have this</span>' : ""}</h4>
          ${p.description ? `<p>${escapeHtml(p.description)}</p>` : ""}
          <p class="muted-small">Covers: ${escapeHtml(coverageText(p))}
            ${needsCompany ? `<span class="badge coral">Not in a company yet. Click Edit to choose one</span>` : ""}</p>
          <p>${planPriceHtml(p, me)}</p>
        </div>
        <div>${planButtonsHtml(p, owned)}</div>
      </div>
      <div id="msg-${escapeHtml(p.id)}" role="status"></div>
    </div>`;
}

// One plan inside an opened company card.
function companyPlanRowHtml(p, me, owned) {
  const typeLabel = insuranceTypeLabel(p.coverage, p.insType);
  return `
    <div class="ins-plan-row${owned ? " owned" : ""}">
      <div class="ins-plan-info">
        <div class="ins-plan-name"><strong>${escapeHtml(p.name)}</strong>
          ${typeLabel && typeLabel !== p.name ? `<span class="badge navy">${escapeHtml(typeLabel)}</span>` : ""}
          ${owned ? `<span class="badge mint">You have this</span>` : ""}
          ${IS_TEACHER && !typeLabel ? `<span class="badge coral">Type not set. Click Edit</span>` : ""}
        </div>
        ${p.description ? `<div class="muted-small">${escapeHtml(p.description)}</div>` : ""}
        ${insuranceTypeCoversText(p.coverage, p.insType) ? `<div class="ins-plan-covers">${escapeHtml(insuranceTypeCoversText(p.coverage, p.insType))}</div>` : ""}
        <div class="ins-plan-price">${planPriceHtml(p, me)}</div>
      </div>
      <div class="ins-plan-actions">${planButtonsHtml(p, owned)}</div>
      <div class="ins-plan-msg" id="msg-${escapeHtml(p.id)}" role="status"></div>
    </div>`;
}

// A company card: closed it shows the name, how many plans and the
// cheapest price; tapping it opens the list of plans to pick from.
function companyCardHtml(co, me) {
  const mine = new Set(heldInsurance(me));
  const plans = co.plans.slice().sort((a, b) => (Number(a.price) || 0) - (Number(b.price) || 0));
  const ownedCount = plans.filter(p => mine.has(p.id)).length;
  const open = OPEN_COMPANIES.has(co.id);
  const cheapest = plans.length ? Math.min(...plans.map(p => Number(p.price) || 0)) : 0;
  const id = escapeHtml(co.id), arg = escapeHtml(JSON.stringify(co.id));
  return `
    <div class="card ins-co${open ? " open" : ""}" id="co-${id}">
      <button type="button" class="ins-co-head" aria-expanded="${open}" aria-controls="coBody-${id}" onclick="toggleCompany(${arg})">
        <span class="ins-co-main">
          <span class="ins-co-name">${escapeHtml(co.name)}
            ${ownedCount ? `<span class="badge mint">You have ${ownedCount === 1 ? "1 plan" : ownedCount + " plans"}</span>` : ""}</span>
          <span class="muted-small">${plans.length} plan${plans.length === 1 ? "" : "s"} &middot; from ${fmtMoney(cheapest)}/week</span>
        </span>
        <span class="ins-co-caret" aria-hidden="true">&#9656;</span>
      </button>
      <div class="ins-co-body" id="coBody-${id}" ${open ? "" : "hidden"}>
        <p class="muted-small">${IS_TEACHER
          ? "Students open this company to see these plans and pick the one they want."
          : "Pick the plan you want. You can have more than one plan, but each event can only be claimed once, on one plan."}</p>
        ${plans.map(p => companyPlanRowHtml(p, me, mine.has(p.id))).join("")}
        ${IS_TEACHER ? `
        <div class="ins-co-actions">
          <button class="btn small gold" onclick="startAddToCompany(${arg})">Add a plan</button>
          <button class="btn small secondary" onclick="renameCompany(${arg})">Rename company</button>
          <button class="btn small coral" onclick="deleteCompany(${arg})">Remove company</button>
        </div>` : ""}
      </div>
    </div>`;
}

function toggleCompany(id) {
  const card = document.getElementById("co-" + id);
  if (!card) return;
  const open = !OPEN_COMPANIES.has(id);
  if (open) OPEN_COMPANIES.add(id); else OPEN_COMPANIES.delete(id);
  card.classList.toggle("open", open);
  card.querySelector(".ins-co-head").setAttribute("aria-expanded", String(open));
  card.querySelector(".ins-co-body").hidden = !open;
}

function paintChrome() {
  paintIconSlots();
  document.getElementById("pageTitle").innerHTML = icon("shield", 26) + " Insurance";
  document.getElementById("pageIntro").textContent = IS_TEACHER
    ? "Build insurance plans for your class by choosing the company, type of cover, price and excess, and set the day premiums are paid."
    : "Protect yourself against the unexpected: pay a small weekly premium now, save on the excess later.";
  document.getElementById("hAdd").innerHTML = "Add an insurance plan";
  document.getElementById("addBtn").innerHTML = "Add plan";
  document.getElementById("hMine").innerHTML = icon("shield", 18) + " My cover";
  document.getElementById("hPayDay").innerHTML = icon("calendar", 18) + " Premium payment day";
  document.getElementById("saveDayBtn").innerHTML = "Save day";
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
  document.getElementById("payDayCard").classList.toggle("hidden", !IS_TEACHER);
  document.getElementById("hMine").closest(".card").classList.toggle("hidden", IS_TEACHER);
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
  const seq = ++RENDER_SEQUENCE;
  const [me, cls] = await Promise.all([getUserCached(CURRENT.username), getClassCached(CURRENT.classCode)]);
  if (seq !== RENDER_SEQUENCE) return;
  if (!me || !cls) throw new Error("INSURANCE_CLASS");
  const held = new Set(heldInsurance(me));
  const plans = (cls.insurancePlans || []).filter(p => p?.id && (IS_TEACHER || p.active !== false || held.has(p.id)));
  BE_LOCK = IS_TEACHER ? null : bigEventLockUi(cls, CURRENT.username, "insurance");
  COMPANIES = insuranceCompaniesOf({ insurancePlans: plans });
  PLANS_BY_ID = new Map(plans.map(p => [p.id, p]));

  if (IS_TEACHER) {
    t29FillSetting("insuranceDay", cls.insuranceDay || "Fri");
    updatePlanFormForCoverage(); // refresh the company list, keeping the current picks
  }

  const list = document.getElementById("planList");
  document.getElementById("noPlans").classList.toggle("hidden", plans.length > 0);

  // Companies first (transport, then property, A–Z), then every plan that
  // isn't in a company: Jobs, General and any older property/transport plan.
  let html = "";
  ["transport", "property"].forEach(coverage => {
    const cos = COMPANIES.filter(c => c.coverage === coverage).sort((a, b) => a.name.localeCompare(b.name));
    if (!cos.length) return;
    html += `<h2 class="ins-section-title">${icon(KIND_INFO[coverage].icon, 22)} ${KIND_INFO[coverage].title}</h2>`;
    html += cos.map(co => companyCardHtml(co, me)).join("");
  });
  const grouped = new Set(COMPANIES.flatMap(c => c.plans.map(p => p.id)));
  const singles = plans.filter(p => !grouped.has(p.id));
  if (singles.length) {
    if (COMPANIES.length) html += `<h2 class="ins-section-title">${icon("shield", 22)} Other insurance</h2>`;
    html += singles.map(p => singlePlanCardHtml(p, me)).join("");
  }
  if (BE_LOCK && BE_LOCK.locked) {
    html = `<div class="be-lock-banner" role="status">${icon("lock", 16)} <span>Signing up and cancelling cover are locked while a big event is waiting. Tap the Big event timer to deal with it first.</span></div>` + html;
  }
  list.innerHTML = html;

  if (!IS_TEACHER) {
    const mine = plans.filter(p => held.has(p.id));
    document.getElementById("noMine").classList.toggle("hidden", mine.length > 0);
    const box = document.getElementById("myPlans");
    box.innerHTML = "";
    const payInfo = nextPaymentInfo(cls.insuranceDay);
    mine.forEach(p => {
      const row = document.createElement("div");
      row.className = "auto-row";
      const payText = payInfo.isToday
        ? `<span class="badge gold">Premium day is today</span>`
        : `Next premium day: ${payInfo.dateStr} (in ${payInfo.daysUntil} day${payInfo.daysUntil === 1 ? "" : "s"})`;
      const typeLabel = insuranceTypeLabel(p.coverage, p.insType);
      const showType = typeLabel && typeLabel !== p.name;
      row.innerHTML = `<div class="auto-details"><strong>${escapeHtml(insurancePlanName(p))}</strong>${showType ? ` (${escapeHtml(typeLabel)})` : ""} &middot; ${fmtMoney(p.price)}/week &middot; ${fmtMoney(p.excess)} excess &middot; ${payText}</div>`;
      box.appendChild(row);
    });
  }
}

function insuranceMessage(target, message, success = false) {
  const box = document.getElementById(target) || document.getElementById("insuranceStatus");
  if (!box) return;
  box.innerHTML = `<div class="${success ? "success-msg" : "error-msg"}">${escapeHtml(message)}</div>`;
}

function insuranceError(error) {
  return ({
    INSURANCE_CLASS: "This class is no longer available for this change. Reload to check your class.",
    INSURANCE_PLAN: "This plan has already been removed. Refresh the list before trying again.",
    INSURANCE_COMPANY: "This company is no longer available. Choose another company or make a new one.",
    INSURANCE_COMPANY_EXISTS: "Another company of this type already has that name.",
    INSURANCE_COMPANY_NAME: "Enter a company name.",
    INSURANCE_CHANGED: "The insurance details have changed. Review them again before saving.",
    INSURANCE_TYPE: "Choose a valid type of cover.",
    INSURANCE_PRICE: "Enter a valid weekly price, excess and sign-up fee.",
    INSURANCE_STARS: "Use a whole number from zero to five for lifestyle stars."
  })[error?.message] || "The change could not be confirmed. Check your connection and reload the list before trying again.";
}

// Clears the plan details, leaving "What's covered" and the company as
// they are (so the teacher can add several plans to one company in a row).
function clearPlanDetails() {
  ["pName","pPrice","pExcess","pDesc","pCompanyName"].forEach(id => document.getElementById(id).value = "");
  document.getElementById("pStars").value = 0;
  document.getElementById("pSignupFee").value = 0;
  updatePlanTypeSelect("");
}

async function addPlan(e) {
  e.preventDefault();
  if (SAVING_PLAN) return false;
  const fail = (text, focusId) => {
    insuranceMessage("addMsg", text);
    if (focusId) document.getElementById(focusId).focus();
    return false;
  };
  const coverage = document.getElementById("pCoverage").value;
  const hasCompanies = !!INSURANCE_TYPES[coverage];
  const plan = {
    name: document.getElementById("pName").value.trim(),
    price: document.getElementById("pPrice").value,
    excess: document.getElementById("pExcess").value,
    coverage,
    insType: document.getElementById("pInsType").value,
    companyId: document.getElementById("pCompany").value,
    companyName: document.getElementById("pCompanyName").value.trim(),
    description: document.getElementById("pDesc").value.trim(),
    stars: document.getElementById("pStars").value,
    signupFee: document.getElementById("pSignupFee").value
  };
  if (hasCompanies) {
    if (!plan.companyId) return fail(`Choose which company sells this plan, or make a new one.`, "pCompany");
    if (plan.companyId === "new") {
      if (!plan.companyName) return fail(`Type the new company's name.`, "pCompanyName");
    }
    if (!insuranceTypeLabel(coverage, plan.insType)) return fail(`Choose which type of ${coverage} insurance this is.`, "pInsType");
  } else if (!plan.name) {
    return fail("Give this plan a name.", "pName");
  }
  const editing = EDITING_PLAN_ID;
  const submit = document.getElementById("addBtn"), cancel = document.getElementById("cancelEditBtn");
  SAVING_PLAN = true;
  submit.disabled = cancel.disabled = true;
  try {
    const saved = editing
      ? await editInsurancePlan(CURRENT.classCode, editing, plan, EDITING_PLAN_REVISION)
      : await addInsurancePlan(CURRENT.classCode, plan);
    if (editing) cancelEditPlan();
    else clearPlanDetails();
    const message = editing ? "Plan updated." : `Plan added${saved.company ? ` to ${saved.company}` : ""}.`;
    if (saved.companyId) OPEN_COMPANIES.add(saved.companyId);
    try {
      await render();
      if (!editing && saved.companyId) updatePlanFormForCoverage(saved.companyId);
      insuranceMessage("addMsg", message, true);
    } catch {
      insuranceMessage("addMsg", `${message} Reload to refresh the list.`, true);
    }
  } catch (error) {
    if (["INSURANCE_CHANGED", "INSURANCE_PLAN", "INSURANCE_COMPANY"].includes(error?.message)) {
      window._rcDel?.("classes", CURRENT.classCode);
      await render().catch(() => {});
    }
    insuranceMessage("addMsg", insuranceError(error));
  } finally {
    SAVING_PLAN = false;
    submit.disabled = cancel.disabled = false;
  }
  return false;
}

function startEditPlan(id) {
  const p = PLANS_BY_ID.get(id);
  if (!p || SAVING_PLAN) return;
  EDITING_PLAN_ID = p.id;
  EDITING_PLAN_REVISION = insurancePlanRevision(p);
  document.getElementById("pCoverage").value = p.coverage || "general";
  updatePlanFormForCoverage(p.companyId || "", p.insType || "");
  // A plan named after its own type shows blank here, so changing the type
  // renames it to match.
  document.getElementById("pName").value = p.name === insuranceTypeLabel(p.coverage, p.insType) ? "" : (p.name || "");
  document.getElementById("pCompanyName").value = "";
  document.getElementById("pPrice").value = p.price || 0;
  document.getElementById("pExcess").value = p.excess || 0;
  document.getElementById("pDesc").value = p.description || "";
  document.getElementById("pStars").value = insuranceStarCount(p.stars);
  document.getElementById("pSignupFee").value = p.signupFee || 0;
  document.getElementById("hAdd").innerHTML = icon("edit", 18) + " Edit insurance plan";
  document.getElementById("addBtn").innerHTML = "Save changes";
  document.getElementById("cancelEditBtn").classList.remove("hidden");
  document.getElementById("addMsg").innerHTML = "";
  document.getElementById("teacherPanel").scrollIntoView({ behavior: "smooth" });
}

function cancelEditPlan() {
  EDITING_PLAN_ID = null;
  EDITING_PLAN_REVISION = null;
  clearPlanDetails();
  document.getElementById("pCoverage").value = "general";
  updatePlanFormForCoverage("", "");
  document.getElementById("hAdd").innerHTML = "Add an insurance plan";
  document.getElementById("addBtn").innerHTML = "Add plan";
  document.getElementById("cancelEditBtn").classList.add("hidden");
}

// "Add a plan" on a company card: sets the form up for that company.
function startAddToCompany(id) {
  const co = COMPANIES.find(c => c.id === id);
  if (!co || SAVING_PLAN) return;
  cancelEditPlan();
  document.getElementById("pCoverage").value = co.coverage;
  updatePlanFormForCoverage(co.id, "");
  document.getElementById("addMsg").innerHTML = `<div class="muted-small">Adding a plan to ${escapeHtml(co.name)}.</div>`;
  document.getElementById("teacherPanel").scrollIntoView({ behavior: "smooth" });
}

async function renameCompany(id) {
  const co = COMPANIES.find(c => c.id === id);
  if (!co) return;
  const name = await t29Prompt("New name for this company:", co.name, { confirmText: "Rename", placeholder: "Company name" });
  if (name === null || !name.trim() || name.trim() === co.name) return;
  await insuranceCatalogueAction(() => renameInsuranceCompany(CURRENT.classCode, id, name, co.name), "Company renamed.");
}

async function deleteCompany(id) {
  const co = COMPANIES.find(c => c.id === id);
  if (!co) return;
  const n = co.plans.length;
  if (!await t29Confirm(`Remove ${co.name} and its ${n === 1 ? "plan" : n + " plans"}? Students who have one of these plans will lose that cover.`)) return;
  await insuranceCatalogueAction(async () => {
    await removeInsuranceCompany(CURRENT.classCode, id, co.plans.map(p => p.id));
    if (EDITING_PLAN_ID && co.plans.some(p => p.id === EDITING_PLAN_ID)) cancelEditPlan();
    OPEN_COMPANIES.delete(id);
  }, "Company removed.");
}

async function deletePlan(id) {
  const plan = PLANS_BY_ID.get(id);
  if (!plan || !await t29Confirm(`Remove ${insurancePlanName(plan)}? Students who have this plan will lose that cover.`)) return;
  await insuranceCatalogueAction(async () => {
    await removeInsurancePlan(CURRENT.classCode, id, insurancePlanRevision(plan));
    if (id === EDITING_PLAN_ID) cancelEditPlan();
  }, "Plan removed.");
}

async function insuranceCatalogueAction(change, success) {
  try {
    await change();
  } catch (error) {
    if (["INSURANCE_CHANGED", "INSURANCE_PLAN", "INSURANCE_COMPANY"].includes(error?.message)) {
      window._rcDel?.("classes", CURRENT.classCode);
      await render().catch(() => {});
    }
    insuranceMessage("insuranceStatus", insuranceError(error));
    return;
  }
  try {
    await render();
    insuranceMessage("insuranceStatus", success, true);
  } catch {
    insuranceMessage("insuranceStatus", `${success} Reload to refresh the list.`, true);
  }
}

async function buyPlan(id) {
  const plan = PLANS_BY_ID.get(id);
  const btn = document.getElementById("buyBtn-" + id);
  if (!plan || !btn || btn.disabled || CHANGING_COVER) return;
  CHANGING_COVER = true;
  btn.disabled = true;
  try {
    const cents = Math.round(Number(plan.signupFee ?? 0) * 100);
    if (!Number.isSafeInteger(cents) || cents < 0) {
      insuranceMessage("msg-" + id, "Ask your teacher to check the sign-up fee for this plan.");
      return;
    }
    let fee = cents / 100, lifeVid = "";
    if (fee > 0) {
      const me = await getUserCached(CURRENT.username);
      const chosen = await lifeAskVoucher(me, "insurance", fee, "Insurance sign-up fee");
      if (chosen === null) return;
      lifeVid = chosen;
      fee = applyLifeDiscount(me, "insurance", fee, lifeVid);
    }
    if (fee > 0 && !await t29Confirm(`This plan has a one-off sign-up fee of ${fmtMoney(fee)}, charged immediately. Continue?`)) return;
    const pay = fee > 0 ? await cardAskPay(fee, "Insurance sign-up fee") : {};
    if (!pay) return; // backed out
    const res = await buyInsurance(CURRENT.username, CURRENT.classCode, id,
      { ...pay, lifeVoucherId: lifeVid, expectedFee: fee, expectedPlan: insurancePlanRevision(plan) });
    await showInsuranceResult(id, res, res.ok ? "cancelBtn-" : "buyBtn-", "You're covered. Set up your weekly premium payments to your teacher in Bank.");
  } catch (error) {
    insuranceMessage("msg-" + id, insuranceError(error));
  } finally {
    CHANGING_COVER = false;
    btn.disabled = false;
    if (btn.isConnected && document.activeElement === document.body) btn.focus({ preventScroll: true });
  }
}

async function cancelPlan(id) {
  const btn = document.getElementById("cancelBtn-" + id);
  if (!btn || btn.disabled || CHANGING_COVER) return;
  CHANGING_COVER = true;
  btn.disabled = true;
  const plan = PLANS_BY_ID.get(id);
  const name = plan ? insurancePlanName(plan) : "this insurance";
  try {
    if (!await t29Confirm(`Cancel ${name}?\n\nYou lose this cover straight away. Signing up again can cost another fee. Review any recurring payment you set up in Bank.`, { confirmText: "Cancel cover", cancelText: "Keep my cover", danger: true })) return;
    const res = await cancelInsurance(CURRENT.username, id, CURRENT.classCode);
    await showInsuranceResult(id, res, res.ok ? "buyBtn-" : "cancelBtn-", "Cover cancelled. Review any recurring payment you set up in Bank.");
  } catch (error) {
    insuranceMessage("msg-" + id, insuranceError(error));
  } finally {
    CHANGING_COVER = false;
    btn.disabled = false;
    if (btn.isConnected && document.activeElement === document.body) btn.focus({ preventScroll: true });
  }
}

async function showInsuranceResult(id, result, nextAction, success) {
  let message = result.ok ? success : result.error;
  try {
    if (result.refresh) window._rcDel?.("classes", CURRENT.classCode);
    await render();
    const button = document.getElementById(nextAction + id);
    button?.focus({ preventScroll: true });
  } catch {
    if (result.ok) message += " Reload to refresh the list.";
  }
  insuranceMessage("msg-" + id, message, result.ok);
}

async function saveInsuranceDay() {
  const day = document.getElementById("insuranceDay").value;
  const button = document.getElementById("saveDayBtn");
  if (!Object.hasOwn(DAY_INDEX, day) || button.disabled) return;
  button.disabled = true;
  try {
    await insuranceCatalogueAction(() => classesColUpdateInsuranceDay(CURRENT.classCode, day), "Premium day saved.");
  } finally { button.disabled = false; }
}

document.addEventListener("DOMContentLoaded", () => init().catch(error => insuranceMessage("insuranceStatus", insuranceError(error))));
