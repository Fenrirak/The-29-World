let CURRENT, IS_TEACHER, EDITING_ID = null;
let lifeEditRequest = 0;

const LIFE_FORM_IDS = ["liName", "liDesc", "liCash", "liAllowance", "liIncome", "liDiscStore", "liDiscTransport", "liDiscProperty", "liDiscInsurance", "liLifestyle", "liTaxCut"];
// liAllowanceFrequency is a <select> with its own default ("weekly"), so
// it's handled separately from the plain inputs above (see
// resetLifeForm/startEditLifeItem/readLifeFormBenefits).

// Turns a benefits object into the small row of badges shown next to a
// family event, wherever it's rendered (teacher's list, a student's own
// cards). Only benefits that are actually non-zero are shown.
function lifeBenefitChips(b, frequency) {
  b = b || {};
  const chips = [];
  const num = k => Number(b[k]) || 0;
  if (num("cashOnce")) chips.push(`<span class="badge gold">${num("cashOnce") >= 0 ? "+" : ""}${fmtMoney(b.cashOnce)} one-time</span>`);
  if (num("allowance")) chips.push(`<span class="badge mint">+${fmtMoney(b.allowance)} ${frequency === "daily" ? "every day" : "every pay day"}</span>`);
  if (num("incomePercent")) chips.push(`<span class="badge ${num("incomePercent") >= 0 ? "mint" : "coral"}">${num("incomePercent") >= 0 ? "+" : ""}${b.incomePercent}% job income</span>`);
  if (num("discountStore")) chips.push(`<span class="badge lilac">${b.discountStore}% off Store, weekly voucher</span>`);
  if (num("discountTransport")) chips.push(`<span class="badge lilac">${b.discountTransport}% off Transport, weekly voucher</span>`);
  if (num("discountProperty")) chips.push(`<span class="badge lilac">${b.discountProperty}% off Property, weekly voucher</span>`);
  if (num("discountInsurance")) chips.push(`<span class="badge lilac">${b.discountInsurance}% off Insurance, weekly voucher</span>`);
  if (num("lifestylePoints")) chips.push(`<span class="badge ${num("lifestylePoints") >= 0 ? "navy" : "coral"}">${num("lifestylePoints") >= 0 ? "+" : ""}${b.lifestylePoints} lifestyle pts</span>`);
  if (num("taxCutPercent")) chips.push(`<span class="badge navy">${b.taxCutPercent}% off tax bill</span>`);
  return chips.length ? chips.join(" ") : `<span class="muted-small">No active benefits set</span>`;
}

function paintChrome() {
  paintIconSlots();
  document.getElementById("pageTitle").innerHTML = icon("trophy", 26) + " Life";
  document.getElementById("pageIntro").textContent = IS_TEACHER
    ? "Give a student a \"life event\" (got a job promotion, got married, had a kid, whatever fits your class) bundled with real in-game perks. Build each one once, then hand it out to as many students as you like. Students can hold more than one at a time and the perks stack."
    : "Life events (like a job promotion, getting married or having a kid) come with real in-game perks. Your teacher hands them out, and you can hold more than one at a time. The perks from all of them stack, so see what you've got below.";
  document.getElementById("hAdd").innerHTML = "Create a family event";
  document.getElementById("addBtn").innerHTML = "Add family event";
  document.getElementById("hDefs").innerHTML = "Family events";
  document.getElementById("hGranted").innerHTML = "Who has what";
  document.getElementById("hMyLife").innerHTML = "My life";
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
  document.getElementById("defListCard").classList.toggle("hidden", !IS_TEACHER);
  document.getElementById("grantedCard").classList.toggle("hidden", !IS_TEACHER);
  document.getElementById("myLifeCard").classList.toggle("hidden", IS_TEACHER);
  paintChrome();

  // Same set of independent, self-contained background jobs every other
  // page kicks off on load (see events.js) — a student landing here
  // first still gets paid/charged/matured on schedule, including the new
  // life-item recurring allowance, which rides along inside pay day.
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
  await t29FirstPaint(render);
  await T29_STARTUP_JOBS;
  await checkWeeklyEventPopup(u.username, u.classCode);
  await checkBigEventPopup(u.username, u.classCode);
  await checkAdjustmentPopup(u.username, u.classCode);
  await render();
}

async function render() {
  const cls = await getClassCached(CURRENT.classCode);
  const items = cls.lifeItems || [];

  if (IS_TEACHER) {
    const students = await getClassStudents(CURRENT.classCode, cls);

    const list = document.getElementById("defList");
    list.innerHTML = "";
    document.getElementById("noDefs").classList.toggle("hidden", items.length > 0);
    items.forEach(item => {
      const div = document.createElement("div");
      const id = escapeHtml(item.id);
      const arg = escapeJsAttr(item.id);
      div.className = "card company-card";
      div.innerHTML = `
        <div class="flex-between">
          <div>
            <h4>${escapeHtml(item.name)}</h4>
            ${item.description ? `<p>${escapeHtml(item.description)}</p>` : ""}
            <div style="margin-top:6px;">${lifeBenefitChips(item.benefits, item.frequency)}</div>
          </div>
          <div style="display:flex;gap:8px;">
            <button class="btn small secondary" type="button" onclick="startEditLifeItem('${arg}')">Edit</button>
            <button class="btn small coral" type="button" onclick="deleteLifeItem('${arg}')">Remove</button>
          </div>
        </div>
        <div class="flex-row" style="align-items:center;gap:8px;margin-top:10px;flex-wrap:wrap;">
          <select id="give-${id}" aria-label="Student to receive ${escapeHtml(item.name)}" style="max-width:220px;" ${students.length ? "" : "disabled"}></select>
          <button class="btn small gold" type="button" onclick="giveLifeItem('${arg}', this)" ${students.length ? "" : "disabled"}>Give to student</button>
        </div>
        <div id="giveMsg-${id}" aria-live="polite"></div>
      `;
      list.appendChild(div);
      const sel = div.querySelector("select");
      sel.innerHTML = students.map(s => `<option value="${escapeHtml(s.username)}">${escapeHtml(s.name)}</option>`).join("") || '<option>No students yet</option>';
    });

    const grantedBox = document.getElementById("grantedList");
    grantedBox.innerHTML = "";
    const withItems = students.filter(s => (s.lifeItems || []).length > 0);
    document.getElementById("noGranted").classList.toggle("hidden", withItems.length > 0);
    withItems.forEach(s => {
      const row = document.createElement("div");
      row.className = "auto-row";
      const chips = (s.lifeItems || []).map(it => `
        <span class="badge navy" style="margin-right:6px;margin-bottom:4px;display:inline-flex;align-items:center;gap:4px;">
          ${escapeHtml(it.name)}
          <button type="button" onclick="revokeLifeItemFor('${escapeJsAttr(s.username)}','${escapeJsAttr(it.id)}', this)" title="Revoke" aria-label="Revoke ${escapeHtml(it.name)} from ${escapeHtml(s.name)}" class="chip-x">&times;</button>
        </span>
      `).join("");
      row.innerHTML = `<div class="auto-details"><strong>${escapeHtml(s.name)}</strong><div style="margin-top:4px;">${chips}</div></div>`;
      grantedBox.appendChild(row);
    });
  } else {
    const me = await getUserCached(CURRENT.username);
    const mine = me.lifeItems || [];
    document.getElementById("noMine").classList.toggle("hidden", mine.length > 0);
    const box = document.getElementById("myLifeList");
    box.innerHTML = "";
    mine.slice().reverse().forEach(it => {
      const div = document.createElement("div");
      div.className = "card company-card";
      div.innerHTML = `
        <h4>${escapeHtml(it.name)}</h4>
        <p>${escapeHtml(it.description) || ""}</p>
        <div>${lifeBenefitChips(it.benefits, it.frequency)}</div>
        ${it.grantedAt ? `<p class="muted-small" style="margin-top:8px;">Given ${escapeHtml(it.grantedAt)}</p>` : ""}
      `;
      box.appendChild(div);
    });
  }
}

function readLifeFormBenefits() {
  return {
    cashOnce: document.getElementById("liCash").value,
    allowance: document.getElementById("liAllowance").value,
    incomePercent: document.getElementById("liIncome").value,
    discountStore: document.getElementById("liDiscStore").value,
    discountTransport: document.getElementById("liDiscTransport").value,
    discountProperty: document.getElementById("liDiscProperty").value,
    discountInsurance: document.getElementById("liDiscInsurance").value,
    lifestylePoints: document.getElementById("liLifestyle").value,
    taxCutPercent: document.getElementById("liTaxCut").value
  };
}

async function saveLifeItemForm(e) {
  e.preventDefault();
  const button = document.getElementById("addBtn");
  const box = document.getElementById("addMsg");
  if (button.disabled) return false;
  const item = {
    name: document.getElementById("liName").value.trim(),
    description: document.getElementById("liDesc").value.trim(),
    benefits: readLifeFormBenefits(),
    frequency: document.getElementById("liAllowanceFrequency").value
  };
  if (!item.name) return false;
  button.disabled = true;
  box.textContent = "Saving…";
  try {
    if (EDITING_ID) {
      const res = await updateLifeItem(CURRENT.classCode, EDITING_ID, item);
      if (!res.ok) {
        box.innerHTML = `<div class="error-msg">That family event no longer exists.</div>`;
        return false;
      }
      if (res.failed.length) {
        box.innerHTML = `<div class="error-msg">Family event updated, but these students still have the old version: ${res.failed.map(escapeHtml).join(", ")}. Save it again to retry.</div>`;
        await render().catch(() => { box.append(" Reload the page to refresh the list."); });
        return false;
      }
      box.innerHTML = `<div class="success-msg">Family event updated.</div>`;
    } else {
      await addLifeItem(CURRENT.classCode, item);
      box.innerHTML = `<div class="success-msg">Family event added!</div>`;
    }
    resetLifeForm();
  } catch {
    box.innerHTML = `<div class="error-msg">Couldn’t save the family event. Try again.</div>`;
    return false;
  } finally {
    button.disabled = false;
  }
  await render().catch(() => { box.append(" Reload the page to refresh the list."); });
  return false;
}

function resetLifeForm() {
  lifeEditRequest++;
  EDITING_ID = null;
  LIFE_FORM_IDS.forEach(id => document.getElementById(id).value = "");
  document.getElementById("liAllowanceFrequency").value = "weekly";
  document.getElementById("addBtn").innerHTML = "Add family event";
  const cancelBtn = document.getElementById("cancelEditBtn");
  if (cancelBtn) cancelBtn.remove();
}

function startEditLifeItem(id) {
  const submit = document.getElementById("addBtn");
  if (submit.disabled) return;
  const request = ++lifeEditRequest;
  getClassCached(CURRENT.classCode).then(cls => {
    if (request !== lifeEditRequest || submit.disabled) return;
    const d = (cls?.lifeItems || []).find(x => x.id === id);
    if (!d) return;
    EDITING_ID = id;
    document.getElementById("liName").value = d.name || "";
    document.getElementById("liDesc").value = d.description || "";
    const b = d.benefits || {};
    document.getElementById("liCash").value = b.cashOnce || "";
    document.getElementById("liAllowance").value = b.allowance || "";
    document.getElementById("liIncome").value = b.incomePercent || "";
    document.getElementById("liDiscStore").value = b.discountStore || "";
    document.getElementById("liDiscTransport").value = b.discountTransport || "";
    document.getElementById("liDiscProperty").value = b.discountProperty || "";
    document.getElementById("liDiscInsurance").value = b.discountInsurance || "";
    document.getElementById("liLifestyle").value = b.lifestylePoints || "";
    document.getElementById("liTaxCut").value = b.taxCutPercent || "";
    document.getElementById("liAllowanceFrequency").value = d.frequency === "daily" ? "daily" : "weekly";
    document.getElementById("addBtn").innerHTML = "Save changes";
    if (!document.getElementById("cancelEditBtn")) {
      const cancelBtn = document.createElement("button");
      cancelBtn.type = "button";
      cancelBtn.id = "cancelEditBtn";
      cancelBtn.className = "btn small secondary";
      cancelBtn.style.marginLeft = "8px";
      cancelBtn.textContent = "Cancel edit";
      cancelBtn.onclick = () => { if (!submit.disabled) resetLifeForm(); };
      document.getElementById("addBtn").insertAdjacentElement("afterend", cancelBtn);
    }
    document.getElementById("addBtn").scrollIntoView({ behavior: "smooth", block: "center" });
  }).catch(() => t29Alert("Couldn’t load the family event. Check your connection and try again."));
}

async function deleteLifeItem(id) {
  if (await t29Confirm("Remove this family event? Students who already have it keep their benefits. This only stops it being given out again.")) {
    if (id === EDITING_ID) resetLifeForm();
    await removeLifeItem(CURRENT.classCode, id);
    await render();
  }
}

async function giveLifeItem(templateId, button) {
  const sel = document.getElementById(`give-${templateId}`);
  const box = document.getElementById(`giveMsg-${templateId}`);
  if (!sel || !sel.value || button.disabled) return;
  button.disabled = true;
  sel.disabled = true;
  try {
    const res = await grantLifeItem(CURRENT.classCode, sel.value, templateId, CURRENT.username);
    if (!res.ok) { box.innerHTML = `<div class="error-msg">${escapeHtml(res.error)}</div>`; return; }
    box.innerHTML = '<div class="success-msg">Given!</div>';
    try {
      await render();
      flashMsg(document.getElementById(`giveMsg-${templateId}`), '<div class="success-msg">Given!</div>');
    } catch { box.append(" Reload the page to refresh the list."); }
  } finally {
    button.disabled = false;
    sel.disabled = false;
  }
}

async function revokeLifeItemFor(username, grantId, button) {
  if (button.disabled) return;
  button.disabled = true;
  try {
    if (!await t29Confirm("Remove this family event from this student? Their benefits from it will stop immediately.")) return;
    await revokeLifeItem(CURRENT.classCode, username, grantId);
    await render();
  } catch {
    await t29Alert("Couldn’t refresh the student’s family events. Reload the page to check the change.");
  } finally { button.disabled = false; }
}

document.addEventListener("DOMContentLoaded", init);
