let CURRENT, IS_TEACHER, EDITING_ID = null, EDITING_TERMS = null;
let renderSequence = 0, renderedDay = "";
const TRANSPORT_BUSY = new Set();

function comfortStars(n) {
  n = vehicleComfort(n);
  return `<span role="img" class="ticker-up" aria-label="${n} out of 5">${'★'.repeat(n)}${'☆'.repeat(5 - n)}</span>`;
}

function transportFeedback(id, message, ok = false) {
  const el = document.getElementById(id) || document.getElementById("transportMsg");
  if (!el) return;
  el.className = ok ? "success-msg" : "error-msg";
  el.textContent = message;
}

async function transportAction(key, message, action) {
  if (TRANSPORT_BUSY.has(key)) return;
  TRANSPORT_BUSY.add(key);
  const button = document.getElementById(key);
  if (button) button.disabled = true;
  try { await action(); }
  catch (e) { transportFeedback(message, e.message || "Couldn't save. Check your connection and retry."); }
  finally {
    TRANSPORT_BUSY.delete(key);
    if (button?.isConnected) button.disabled = false;
  }
}

async function refreshTransport() {
  try { await render(); }
  catch (error) { console.warn("Could not refresh Transport", error); }
}

function vehicleTypeLabel(type) {
  return type === "truck" ? "Truck" : type === "bike" ? "Bike/Scooter" : "Car";
}

function paintChrome() {
  paintIconSlots();
  document.getElementById("pageTitle").innerHTML = icon("car", 26) + " Transport";
  document.getElementById("pageIntro").textContent = IS_TEACHER
    ? "Add the vehicles your class can buy, then set the weekly public transport fee, sell-back rates and truck licence. Comfort ratings feed lifestyle scores, but only a student's comfiest vehicle counts."
    : "Buy a car, bike or truck with cash or an eligible credit card. Only your comfiest vehicle counts towards your lifestyle score and weekly expenses.";
  document.getElementById("hAdd").innerHTML = "Add a vehicle";
  document.getElementById("addBtn").innerHTML = icon("plus", 15) + " Add vehicle";
  document.getElementById("hMyVehicles").innerHTML = "My vehicles";
  document.getElementById("hBrowse").innerHTML = "Available vehicles";
  document.getElementById("hLicenceSettings").innerHTML = "Truck licence";
  document.getElementById("hLicenceBuy").innerHTML = "Truck licence";
  document.getElementById("hSellBack").innerHTML = "Sell-back rates";
  document.getElementById("hTransportSettings").innerHTML = "Weekly transport expenses";
  document.getElementById("hTransportExpenses").innerHTML = "Weekly transport expenses";
  document.getElementById("hLifeFeeOverrides").innerHTML = "Public transport fee by life event";
  document.getElementById("labStock").textContent = "Stock limit (leave blank for unlimited)";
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
  document.getElementById("licenceSettingsPanel").classList.toggle("hidden", !IS_TEACHER);
  document.getElementById("sellBackPanel").classList.toggle("hidden", !IS_TEACHER);
  document.getElementById("transportSettingsPanel").classList.toggle("hidden", !IS_TEACHER);
  document.getElementById("lifeFeeOverridesPanel").classList.toggle("hidden", !IS_TEACHER);
  document.getElementById("transportExpensesPanel").classList.toggle("hidden", IS_TEACHER);
  document.getElementById("myVehiclesPanel").classList.toggle("hidden", IS_TEACHER);
  if (IS_TEACHER) onTypeChange();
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
  startTransportDateRefresh();
}

async function render() {
  const request = ++renderSequence;
  // getUser and getClass are independent reads — CURRENT.classCode is
  // already known without needing `me` first, so fetch both at once
  // instead of waiting on one before starting the other.
  const [me, cls] = await Promise.all([getUserCached(CURRENT.username), getClassCached(CURRENT.classCode)]);
  if (request !== renderSequence) return;
  if (!me || !cls) { transportFeedback("transportMsg", "Transport is unavailable. Reopen this class to try again."); return; }
  const students = IS_TEACHER ? await getClassStudents(CURRENT.classCode, cls) : [];
  if (request !== renderSequence) return;
  renderedDay = nzDateKey();
  const vehicles = (cls.vehicles || []).filter(Boolean);
  const vehTaxEl = document.getElementById("vehTaxNote");
  if (vehTaxEl) { const r = IS_TEACHER ? 0 : t29TaxRate(cls, "transport"); vehTaxEl.innerHTML = t29TaxNoteHtml(r ? `Buying a vehicle adds <strong>${t29TaxPct(r)}</strong> tax on top of the price.` : ""); }
  const names = new Map(students.map(s => [s.username, s.name]));
  const licence = cls.truckLicence || { price: 0, description: "" };
  const hasTruckVehicle = vehicles.some(v => v.type === "truck");

  if (IS_TEACHER) {
    t29FillSetting("lcPrice", licence.price);
    t29FillSetting("lcDesc", licence.description);
    const rates = cls.sellBackRates || { car: 0.85, truck: 0.85, bike: 0.85 };
    t29FillSetting("sbCar", Math.round((rates.car ?? 0.85) * 100));
    t29FillSetting("sbTruck", Math.round((rates.truck ?? 0.85) * 100));
    t29FillSetting("sbBike", Math.round((rates.bike ?? 0.85) * 100));
    const ptf = cls.publicTransportFee || { amount: 0, description: "" };
    t29FillSetting("ptfAmount", ptf.amount);
    t29FillSetting("ptfDesc", ptf.description);
    t29FillSetting("transportDaySelect", cls.transportDay || "Fri");

    // One row per life event template currently defined in the Life
    // module, pre-filled with its current fee override (blank = none, so
    // that life event just uses the flat fee above). Rebuilt fresh every
    // render so a life event added/renamed/removed elsewhere shows up
    // here without needing its own separate sync logic.
    const lifeItemsForFees = (cls.lifeItems || []).filter(Boolean);
    const feeOverrides = cls.publicTransportFeeOverrides || {};
    const feeBody = document.getElementById("lifeFeeOverridesBody");
    const drafts = new Map([...feeBody.querySelectorAll("[data-edited]")].map(input =>
      [input.dataset.id, { expected: input.dataset.expected, value: input.value }]));
    document.getElementById("noLifeItemsForFees").classList.toggle("hidden", lifeItemsForFees.length > 0);
    document.getElementById("lifeFeeSaveBtn").classList.toggle("hidden", lifeItemsForFees.length === 0);
    feeBody.innerHTML = lifeItemsForFees.map(it => `
      <div class="auto-row">
        <label class="auto-details" for="lifeFee-${escapeHtml(it.id)}">${escapeHtml(it.name)}</label>
        <input id="lifeFee-${escapeHtml(it.id)}" data-id="${escapeHtml(it.id)}" type="number" min="0" step="0.01" placeholder="Flat fee" style="max-width:140px;">
      </div>
    `).join("");
    for (const input of feeBody.querySelectorAll("input")) {
      const draft = drafts.get(input.dataset.id);
      input.dataset.expected = draft?.expected ?? String(feeOverrides[input.dataset.id] ?? "");
      input.value = draft?.value ?? input.dataset.expected;
      if (draft) input.dataset.edited = "true";
      input.addEventListener("input", () => { input.dataset.edited = "true"; });
    }
  } else {
    // Only bother showing the licence card to students if there's actually
    // a truck listed (or they already hold the licence) — otherwise it's
    // just clutter in classes that don't use trucks.
    const showLicence = hasTruckVehicle || me.truckLicence;
    document.getElementById("licencePanel").classList.toggle("hidden", !showLicence);
    if (showLicence) {
      document.getElementById("licenceDesc").textContent = licence.description || "Required before buying a truck.";
      document.getElementById("licenceStatus").innerHTML = me.truckLicence
        ? `<span class="badge mint">Licensed</span>`
        : `<div class="flex-between"><strong>${fmtMoney(licence.price || 0)}</strong>
             <button class="btn small gold" id="buyLicenceBtn" onclick="buyLicence()">Buy licence</button></div>`;
    }
    renderTransportExpenses(me, cls);
  }

  // Selling a vehicle is held while a transport big event is waiting (see bigEventLockUi in events-ui.js).
  const beLock = IS_TEACHER ? { locked: false, attr: "", note: "" } : bigEventLockUi(cls, me.username, "vehicle");
  if (!IS_TEACHER) {
    const mine = vehicles.filter(v => (v.owners || []).includes(me.username));
    const myList = document.getElementById("myVehiclesList");
    myList.innerHTML = "";
    myList.onclick = transportVehicleClick;
    document.getElementById("noMyVehicles").classList.toggle("hidden", mine.length > 0);
    const todayKey = nzDateKey();
    mine.forEach(v => {
      const isTruck = v.type === "truck";
      const drivenToday = isTruck && me.truckCheckins && me.truckCheckins[v.id] === todayKey;
      const div = document.createElement("div");
      div.className = "card company-card";
      div.innerHTML = `
        <div class="flex-between">
          <div>
            <h4>${escapeHtml(v.name)} <span class="muted-small">(${vehicleTypeLabel(v.type)})</span></h4>
            ${v.description ? `<p>${escapeHtml(v.description)}</p>` : ""}
            <p>${comfortStars(v.comfort)} comfort</p>
            <p>Current price <strong>${fmtMoney(v.price)}</strong></p>
            ${isTruck ? `<p class="muted-small">Driving pays ${fmtMoney(v.drivePayout || 0)}/day &middot; ${drivenToday ? "already driven today" : "not driven today yet"}</p>` : ""}
            ${(v.weeklyExpense > 0 || v.publicTransportOffsetPct > 0) ? `<p class="muted-small">${v.weeklyExpense > 0 ? `${fmtMoney(v.weeklyExpense)}/week upkeep` : ""}${v.weeklyExpense > 0 && v.publicTransportOffsetPct > 0 ? " &middot; " : ""}${v.publicTransportOffsetPct > 0 ? `knocks ${v.publicTransportOffsetPct}% off your public transport fee` : ""}</p>` : ""}
          </div>
          <div class="row-flex" style="gap:8px;">
            ${isTruck ? `<button class="btn small gold" id="driveBtn-${escapeHtml(v.id)}" ${drivenToday || !me.truckLicence ? "disabled" : ""} data-transport="drive" data-vehicle="${escapeHtml(v.id)}">${drivenToday ? "Driven today" : me.truckLicence ? "Drive today" : "Licence required"}</button>` : ""}
            <button class="btn small secondary" data-transport="sell" data-vehicle="${escapeHtml(v.id)}"${beLock.attr}>Sell back</button>
          </div>
        </div>
        ${beLock.note}
        <div id="drive-msg-${escapeHtml(v.id)}" role="status"></div>
      `;
      myList.appendChild(div);
    });
  }

  const list = document.getElementById("vehicleList");
  list.innerHTML = "";
  list.onclick = transportVehicleClick;
  document.getElementById("noVehicles").classList.toggle("hidden", vehicles.length > 0);

  const ownsAnyTruck = !IS_TEACHER && vehicles.some(v => v.type === "truck" && (v.owners || []).includes(me.username));

  vehicles.forEach(v => {
    const owners = v.owners || [];
    const isMine = owners.includes(me.username);
    const hasLimit = v.stockLimit !== null && v.stockLimit !== undefined;
    const remaining = hasLimit ? Math.max(0, v.stockLimit - owners.length) : null;
    const soldOut = hasLimit && remaining <= 0;
    const needsLicence = v.type === "truck" && !IS_TEACHER && !me.truckLicence;
    const truckLimitReached = v.type === "truck" && !IS_TEACHER && !isMine && ownsAnyTruck;
    const ownedLabel = owners.length === 0 ? "Available"
      : `Owned by ${owners.length} student${owners.length === 1 ? "" : "s"}`;
    const stockLabel = hasLimit
      ? (soldOut ? `Sold out (0 of ${v.stockLimit} left)` : `${remaining} of ${v.stockLimit} left`)
      : "Unlimited stock";
    const ownerRows = IS_TEACHER && owners.length > 0
      ? `<div class="owner-list">${owners.map(o => `
          <div class="auto-row">
            <div class="auto-details">${escapeHtml(names.get(o) || o)}</div>
            <button class="btn small secondary" id="forceSell-${escapeHtml(v.id)}-${escapeHtml(o)}" data-transport="force" data-vehicle="${escapeHtml(v.id)}" data-owner="${escapeHtml(o)}">Sell back</button>
          </div>`).join("")}</div>`
      : "";
    const div = document.createElement("div");
    div.className = "card company-card";
    div.innerHTML = `
      <div class="flex-between">
        <div>
          <h4>${escapeHtml(v.name)} <span class="muted-small">(${vehicleTypeLabel(v.type)})</span> ${isMine ? '<span class="badge mint">Yours</span>' : ""}</h4>
          ${v.description ? `<p>${escapeHtml(v.description)}</p>` : ""}
          <p>${comfortStars(v.comfort)} comfort</p>
          <p>${priceWithLifeDiscount(me, "transport", v.price)}${IS_TEACHER ? "" : t29TaxChip(cls, "transport")} &middot; ${stockLabel.toLowerCase()}</p>
          <p class="muted-small">${ownedLabel}</p>
          ${(v.weeklyExpense > 0 || v.publicTransportOffsetPct > 0) ? `<p class="muted-small">${v.weeklyExpense > 0 ? `${fmtMoney(v.weeklyExpense)}/week upkeep` : ""}${v.weeklyExpense > 0 && v.publicTransportOffsetPct > 0 ? " &middot; " : ""}${v.publicTransportOffsetPct > 0 ? `knocks ${v.publicTransportOffsetPct}% off public transport` : ""}</p>` : ""}
          ${needsLicence ? `<p class="muted-small">Requires a truck licence. See above.</p>` : ""}
          ${truckLimitReached ? `<p class="muted-small">You can only own one truck at a time.</p>` : ""}
          ${ownerRows}
        </div>
        <div class="row-flex" style="gap:8px;">
          ${IS_TEACHER
            ? `<button class="btn small secondary" data-transport="edit" data-vehicle="${escapeHtml(v.id)}">${icon("edit", 13)} Edit</button><button class="btn small coral" id="deleteVeh-${escapeHtml(v.id)}" data-transport="delete" data-vehicle="${escapeHtml(v.id)}">${icon("trash", 13)} Remove</button>`
            : isMine
              ? `<button class="btn small secondary" data-transport="sell" data-vehicle="${escapeHtml(v.id)}"${beLock.attr}>Sell back</button>`
              : soldOut
                ? `<button class="btn small gold" disabled>Sold out</button>`
                : needsLicence
                  ? `<button class="btn small gold" disabled>Licence required</button>`
                  : truckLimitReached
                    ? `<button class="btn small gold" disabled>One truck max</button>`
                    : `<button class="btn small gold" id="buyVehBtn-${escapeHtml(v.id)}" data-transport="buy" data-vehicle="${escapeHtml(v.id)}">Buy</button>`}
        </div>
      </div>
      ${isMine ? beLock.note : ""}
      <div id="msg-${escapeHtml(v.id)}" role="status"></div>
    `;
    list.appendChild(div);
  });
}

function transportVehicleClick(event) {
  const button = event.target.closest("button[data-transport]");
  if (!button || button.disabled) return;
  const { transport, vehicle, owner } = button.dataset;
  switch (transport) {
    case "drive": return driveTruck(vehicle);
    case "sell": return sellMine(vehicle);
    case "buy": return buyVeh(vehicle);
    case "edit": return editVeh(vehicle);
    case "delete": return deleteVeh(vehicle);
    case "force": return forceSell(vehicle, owner);
  }
}

async function addProp(e) {
  e.preventDefault();
  if (TRANSPORT_BUSY.has("addBtn")) return false;
  const veh = {
    name: document.getElementById("hName").value.trim(),
    price: document.getElementById("hPrice").value,
    comfort: document.getElementById("hComfort").value,
    description: document.getElementById("hDesc").value.trim(),
    type: document.getElementById("hType").value,
    drivePayout: document.getElementById("hPayout").value,
    weeklyExpense: document.getElementById("hWeeklyExpense").value,
    publicTransportOffsetPct: document.getElementById("hPublicOffset").value,
    stockLimit: document.getElementById("hStock").value.trim()
  };
  const id = EDITING_ID, terms = EDITING_TERMS;
  await transportAction("addBtn", "addMsg", async () => {
    const cancel = document.getElementById("cancelEditBtn");
    cancel.disabled = true;
    try {
      if (id) await updateVehicle(CURRENT.classCode, id, veh, terms);
      else await addVehicle(CURRENT.classCode, veh);
      clearVehicleForm();
      transportFeedback("addMsg", id ? "Vehicle updated." : "Vehicle added.", true);
      await refreshTransport();
    } finally { cancel.disabled = false; }
  });
  return false;
}

function onTypeChange() {
  const isTruck = document.getElementById("hType").value === "truck";
  document.getElementById("hPayoutWrap").classList.toggle("hidden", !isTruck);
}

async function editVeh(id) {
  if (TRANSPORT_BUSY.has("addBtn")) return;
  const cls = await getClassCached(CURRENT.classCode).catch(() => null);
  if (TRANSPORT_BUSY.has("addBtn")) return;
  const veh = (cls?.vehicles || []).find(v => v?.id === id);
  if (!veh) { transportFeedback("addMsg", "That vehicle is unavailable. Refresh the class and try again."); return; }
  EDITING_ID = id;
  EDITING_TERMS = vehicleEditKey(veh);
  document.getElementById("hName").value = veh.name;
  document.getElementById("hPrice").value = veh.price;
  document.getElementById("hComfort").value = vehicleComfort(veh.comfort, 3);
  document.getElementById("hDesc").value = veh.description || "";
  document.getElementById("hType").value = normalizeVehicleType(veh.type);
  document.getElementById("hPayout").value = veh.drivePayout || 0;
  document.getElementById("hWeeklyExpense").value = veh.weeklyExpense || 0;
  document.getElementById("hPublicOffset").value = veh.publicTransportOffsetPct || 0;
  onTypeChange();
  document.getElementById("hStock").value = (veh.stockLimit === null || veh.stockLimit === undefined) ? "" : veh.stockLimit;
  document.getElementById("hAdd").innerHTML = icon("edit", 18) + " Edit vehicle";
  document.getElementById("addBtn").innerHTML = "Save changes";
  document.getElementById("cancelEditBtn").classList.remove("hidden");
  document.getElementById("addMsg").innerHTML = "";
  document.getElementById("hName").focus({ preventScroll: true });
  document.getElementById("teacherPanel").scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth", block: "start" });
}

function cancelEditVeh() {
  if (TRANSPORT_BUSY.has("addBtn")) return;
  clearVehicleForm();
}

function clearVehicleForm() {
  EDITING_ID = null;
  EDITING_TERMS = null;
  ["hName","hPrice","hDesc","hStock"].forEach(id => document.getElementById(id).value = "");
  document.getElementById("hComfort").value = 3;
  document.getElementById("hType").value = "car";
  document.getElementById("hPayout").value = 0;
  document.getElementById("hWeeklyExpense").value = 0;
  document.getElementById("hPublicOffset").value = 0;
  onTypeChange();
  document.getElementById("hAdd").innerHTML = "Add a vehicle";
  document.getElementById("addBtn").innerHTML = icon("plus", 15) + " Add vehicle";
  document.getElementById("cancelEditBtn").classList.add("hidden");
}

async function saveLicenceConfig() {
  const price = document.getElementById("lcPrice").value;
  const desc = document.getElementById("lcDesc").value.trim();
  await transportAction("lcSaveBtn", "lcMsg", async () => {
    await setTruckLicenceConfig(CURRENT.classCode, price, desc);
    transportFeedback("lcMsg", "Licence settings saved.", true);
    await refreshTransport();
  });
}

async function saveSellBackRates() {
  const rates = {
    car: document.getElementById("sbCar").value,
    truck: document.getElementById("sbTruck").value,
    bike: document.getElementById("sbBike").value
  };
  await transportAction("sbSaveBtn", "sbMsg", async () => {
    await setSellBackRates(CURRENT.classCode, rates);
    transportFeedback("sbMsg", "Sell-back rates saved.", true);
    await refreshTransport();
  });
}

async function buyLicence() {
  await transportAction("buyLicenceBtn", "licenceMsg", async () => {
    const licCls = await getClassCached(CURRENT.classCode);
    if (!licCls) throw new Error("Licence settings are unavailable.");
    const expectedAmount = transportAmount(licCls.truckLicence?.price);
    if (expectedAmount === null) throw new Error("The licence cost could not be verified.");
    const pay = await cardAskPay(expectedAmount, "Truck licence");
    if (!pay) return; // backed out
    const res = await buyTruckLicence(CURRENT.username, CURRENT.classCode, { ...pay, expectedAmount });
    if (res.ok || res.stale) await refreshTransport();
    transportFeedback("licenceMsg", res.ok ? "Truck licence purchased." : res.error, res.ok);
  });
}

// Shared flow for a teacher-initiated removal that might warrant a refund:
// confirms the removal itself, then asks yes/no on a refund, and if yes,
// lets the teacher type the exact percentage. Returns a rate (0-1) to hand
// to the underlying sell function, or null if the teacher backed out.
async function confirmRefundRate(removeQuestion, defaultPct) {
  if (!await t29Confirm(removeQuestion)) return null;
  const wantsRefund = await t29Confirm("Give the student a refund for this?", { confirmText: "Give a refund", cancelText: "No refund", danger: false });
  if (!wantsRefund) return 0;
  const input = await t29Prompt("What percentage of the price should be refunded? (0-100)", String(defaultPct), { type: "number", min: 0, max: 100, confirmText: "Refund" });
  if (input === null) return null;
  let pct = Number(input);
  if (isNaN(pct)) pct = defaultPct;
  pct = Math.max(0, Math.min(100, pct));
  return pct / 100;
}
async function deleteVeh(id) {
  await transportAction("deleteVeh-" + id, "msg-" + id, async () => {
    const cls = await getClassCached(CURRENT.classCode);
    const veh = cls?.vehicles?.find(v => v?.id === id);
    if (!veh) throw new Error("This vehicle is no longer listed.");
    const owners = [...(veh.owners || [])];
    if (!await t29Confirm(`Remove ${veh.name}? Any owners will not be refunded automatically.`)) return;
    await removeVehicle(CURRENT.classCode, id, owners);
    await refreshTransport();
    transportFeedback("transportMsg", "Vehicle removed.", true);
  });
}
async function forceSell(id, username) {
  await transportAction(`forceSell-${id}-${username}`, "msg-" + id, async () => {
    const cls = await getClassCached(CURRENT.classCode);
    const veh = cls?.vehicles?.find(v => v?.id === id);
    const price = veh && transportAmount(veh.price);
    if (price == null) throw new Error("This vehicle's current price could not be verified.");
    const rate = await confirmRefundRate(`Sell this student's vehicle back to the class? The current value is ${fmtMoney(price)}.`, 90);
    if (rate === null) return;
    const res = await sellVehicle(CURRENT.classCode, id, username, rate, { price, payout: transportAmount(price * rate) });
    if (res.ok || res.stale) await refreshTransport();
    transportFeedback("msg-" + id, res.ok ? `Sold back for ${fmtMoney(res.payout)}.` : res.error, res.ok);
  });
}
async function sellMine(id) {
  await transportAction("sellVeh-" + id, "msg-" + id, async () => {
    const cls = await getClassCached(CURRENT.classCode);
    const veh = cls?.vehicles?.find(v => v?.id === id);
    const price = veh && transportAmount(veh.price);
    const rate = cls?.sellBackRates?.[normalizeVehicleType(veh?.type)] ?? 0.85;
    const payout = price == null ? null : transportAmount(price * rate);
    if (payout === null) throw new Error("This vehicle's refund could not be verified.");
    if (!await t29Confirm(`Sell your vehicle for ${fmtMoney(payout)} (${Math.round(rate * 100)}% of its current price)?`)) return;
    const res = await sellVehicle(CURRENT.classCode, id, CURRENT.username, undefined, { price, payout });
    if (res.ok || res.stale) await refreshTransport();
    transportFeedback("msg-" + id, res.ok ? `Sold back for ${fmtMoney(res.payout)}.` : res.error, res.ok);
  });
}
async function buyVeh(id) {
  await transportAction("buyVehBtn-" + id, "msg-" + id, async () => {
    const [vMe, vCls0] = await Promise.all([getUserCached(CURRENT.username), getClassCached(CURRENT.classCode)]);
    const vCls = withNewModuleDefaults(vCls0), vVeh = vCls?.vehicles.find(v => v?.id === id);
    if (!vMe || !vVeh) throw new Error("This vehicle is no longer available.");
    const price = transportAmount(vVeh.price);
    if (price === null) throw new Error("This vehicle's price could not be verified.");
    const lifeVid = await lifeAskVoucher(vMe, "transport", price, vVeh.name);
    if (lifeVid === null) return;
    const expectedAmount = applyTaxToExpense(vCls, "transport", applyLifeDiscount(vMe, "transport", price, lifeVid)).total;
    if (transportAmount(expectedAmount) === null) throw new Error("This vehicle's total could not be verified.");
    const pay = await cardAskPay(expectedAmount, vVeh.name);
    if (!pay) return; // backed out
    const res = await buyVehicle(CURRENT.username, CURRENT.classCode, id,
      { ...pay, lifeVoucherId: lifeVid, expectedAmount, expectedVehicle: vehicleEditKey(vVeh) });
    if (res.ok || res.stale) await refreshTransport();
    transportFeedback("msg-" + id, res.ok ? "Vehicle purchased." : res.error, res.ok);
  });
}

// Guards autoSettleZeroTransport below against firing twice while its
// await is in flight (e.g. two renders back-to-back before the first
// write lands) — same shape as the disabled-button double-tap guards
// used elsewhere in this file, just for a call render() triggers itself
// rather than a click.
let TRANSPORT_AUTO_SETTLING = false;
// Retry a failed write after reconnect or wake. An ordinary redraw alone
// never starts it again, which avoids a loop while the page is offline.
let transportZeroAttemptedWeek = "";
function startTransportDateRefresh() {
  let timer, refreshing = false;
  const schedule = () => {
    if (document.hidden) return;
    const now = trustedNow();
    const nextDay = nzTimeToMs(dateKeyPlusDays(nzDateKey(now), 1), 0);
    timer = setTimeout(() => checkDate(false), Math.max(500, nextDay - now.getTime() + 250));
  };
  async function checkDate(retry) {
    clearTimeout(timer);
    if (document.hidden || refreshing) return;
    refreshing = true;
    try {
      if (retry && !TRANSPORT_AUTO_SETTLING) transportZeroAttemptedWeek = "";
      if (retry || renderedDay !== nzDateKey()) await refreshTransport();
    } finally { refreshing = false; schedule(); }
  }
  window.addEventListener("online", () => checkDate(true));
  document.addEventListener("visibilitychange", () => checkDate(true));
  schedule();
}
// A student with $0 net transport expense (fee fully offset by a vehicle,
// or no fee set) still needs transportLastWeekPaid marked so they don't
// show as overdue next render — but there's nothing to actually charge,
// so this settles it the same way payTransportExpenses always has,
// without making the student click a "Pay now — $0.00" button first.
async function autoSettleZeroTransport(week) {
  if (TRANSPORT_AUTO_SETTLING || transportZeroAttemptedWeek === week) return;
  TRANSPORT_AUTO_SETTLING = true;
  transportZeroAttemptedWeek = week;
  try {
    const res = await payTransportExpenses(CURRENT.username, CURRENT.classCode, { zeroOnly: true, expectedWeek: week });
    if (res.ok || res.stale) await refreshTransport();
  } catch (err) {
    console.warn("Could not refresh transport settlement", err);
  } finally {
    TRANSPORT_AUTO_SETTLING = false;
  }
}

function renderTransportExpenses(me, cls) {
  const amt = transportWeeklyAmount(cls, me);
  const dueDay = transportDueDay(cls);
  const now = trustedNow(), weekKey = isoWeekKey(now);
  const paidThisWeek = me.transportLastWeekPaid === weekKey;
  const overdue = isTransportPaymentOverdue(me, cls);
  const isDueToday = nzDayName(now) === dueDay;
  const invalid = transportAmount(amt.total) === null;

  let statusBadge, actionHtml;
  if (invalid) {
    statusBadge = `<span class="badge coral">Amount unavailable</span>`;
    actionHtml = `<p class="muted-small">Ask your teacher to check the transport settings.</p>`;
  } else if (paidThisWeek) {
    statusBadge = `<span class="badge mint">Paid this week</span>`;
    actionHtml = `<p class="muted-small">All sorted. Next payment due ${DAY_FULL[dueDay]}.</p>`;
  } else if (amt.total === 0 && isDueToday) {
    // Nothing owed this cycle — settle it in the background (see
    // autoSettleZeroTransport) instead of asking for a click on a $0 charge.
    autoSettleZeroTransport(weekKey);
    statusBadge = `<span class="badge navy">Nothing owed</span>`;
    actionHtml = `<p class="muted-small">Nothing owed this week. Next check ${DAY_FULL[dueDay]}.</p>`;
  } else if (overdue) {
    statusBadge = `<span class="badge coral">Overdue</span>`;
    actionHtml = isDueToday
      ? `<button class="btn gold" id="payTransportBtn" onclick="payTransport()">Pay now: ${fmtMoney(amt.total)}</button>`
      : `<p class="muted-small">A past payment was missed. Check with your teacher. You can pay again on ${DAY_FULL[dueDay]}.</p>`;
  } else if (isDueToday) {
    statusBadge = `<span class="badge gold">Due today</span>`;
    actionHtml = `<button class="btn gold" id="payTransportBtn" onclick="payTransport()">Pay now: ${fmtMoney(amt.total)}</button>`;
  } else {
    statusBadge = `<span class="badge navy">Not due yet</span>`;
    actionHtml = `<p class="muted-small">Next payment due ${DAY_FULL[dueDay]}.</p>`;
  }

  const lines = [];
  if (amt.vehicle && amt.vehicleExpense > 0) {
    lines.push(`<p>${escapeHtml(amt.vehicle.name)} upkeep &middot; <strong>${fmtMoney(amt.vehicleExpense)}</strong></p>`);
  }
  lines.push(`<p>Public transport fee${amt.lifeFeeName ? ` <span class="muted-small">(${escapeHtml(amt.lifeFeeName)} rate)</span>` : ""}${amt.publicFeeOffset > 0 ? ` <span class="muted-small">(${fmtMoney(amt.publicFeeBase)} − ${fmtMoney(amt.publicFeeOffset)} vehicle discount)</span>` : ""} &middot; <strong>${fmtMoney(amt.publicFeeDue)}</strong></p>`);

  document.getElementById("transportExpensesBody").innerHTML = `
    <div class="flex-between" style="align-items:flex-start;">
      <div>${lines.join("")}</div>
      <div class="transport-total">
        <div class="transport-total-amt">${invalid ? "—" : fmtMoney(amt.total)}</div>
        ${statusBadge}
      </div>
    </div>
    <div style="margin-top:10px;">${actionHtml}</div>
    <div id="transportPayMsg" role="status"></div>
  `;
}

async function payTransport() {
  await transportAction("payTransportBtn", "transportPayMsg", async () => {
    const expectedWeek = isoWeekKey();
    const [tMe, tCls0] = await Promise.all([getUserCached(CURRENT.username), getClassCached(CURRENT.classCode)]);
    if (!tMe || !tCls0) throw new Error("Transport expenses are unavailable.");
    const expectedAmount = transportWeeklyAmount(withNewModuleDefaults(tCls0), Object.assign({ username: CURRENT.username }, tMe)).total;
    if (transportAmount(expectedAmount) === null) throw new Error("This week's transport bill could not be verified.");
    const pay = await cardAskPay(expectedAmount, "This week's transport expenses");
    if (!pay) return; // backed out
    const res = await payTransportExpenses(CURRENT.username, CURRENT.classCode, { ...pay, expectedWeek, expectedAmount });
    if (res.ok || res.stale) await refreshTransport();
    transportFeedback("transportPayMsg", res.ok ? `Paid ${fmtMoney(res.amount)} for this week's transport.` : res.error, res.ok);
  });
}

async function saveTransportSettings() {
  const amount = document.getElementById("ptfAmount").value;
  const desc = document.getElementById("ptfDesc").value.trim();
  const day = document.getElementById("transportDaySelect").value;
  await transportAction("ptfSaveBtn", "ptfMsg", async () => {
    await setTransportSettings(CURRENT.classCode, amount, desc, day);
    transportFeedback("ptfMsg", "Transport settings saved.", true);
    await refreshTransport();
  });
}

async function saveLifeFeeOverrides() {
  await transportAction("lifeFeeSaveBtn", "lifeFeeMsg", async () => {
    const inputs = () => [...document.querySelectorAll("#lifeFeeOverridesBody [data-edited]")];
    const changed = Object.fromEntries(inputs().map(el => [el.dataset.id, { expected: el.dataset.expected, amount: el.value }]));
    if (!Object.keys(changed).length) { transportFeedback("lifeFeeMsg", "There are no edited fares to save.", true); return; }
    const saved = await setPublicTransportFeeOverrides(CURRENT.classCode, changed);
    for (const input of inputs()) {
      const submitted = changed[input.dataset.id];
      if (!submitted) continue;
      input.dataset.expected = String(saved[input.dataset.id] ?? "");
      if (input.value === submitted.amount) delete input.dataset.edited;
    }
    transportFeedback("lifeFeeMsg", "Life event fares saved.", true);
    await refreshTransport();
  });
}

async function driveTruck(vehId) {
  await transportAction("driveBtn-" + vehId, "drive-msg-" + vehId, async () => {
    const res = await checkinTruckDrive(CURRENT.username, CURRENT.classCode, vehId);
    if (res.ok) await refreshTransport();
    transportFeedback("drive-msg-" + vehId, res.ok ? `You earned ${fmtMoney(res.amount)} for driving.` : res.error, res.ok);
  });
}

document.addEventListener("DOMContentLoaded", init);
