let CURRENT, ALL_CLASSES = [], NC_MODE = "new", SHARE_CODE = null;
let CLASS_GRID_READ = 0, SHARE_READ = 0, OPENING_CLASS = false;

function fmtDate(ts) {
  if (!ts) return "Unknown date";
  return new Date(ts).toLocaleDateString("en-NZ", { timeZone: "Pacific/Auckland", day: "numeric", month: "short", year: "numeric" });
}

function showMsg(text, ok) {
  document.getElementById("msg").innerHTML = text
    ? `<div class="${ok ? "success-msg" : "error-msg"}">${escapeHtml(text)}</div>` : "";
}

async function init() {
  const u = await requireLogin({ skipActivity: true });
  if (!u) return;
  if (u.role !== "teacher") { window.location.href = "student.html"; return; }
  CURRENT = u;
  document.getElementById("accountSecurityBtn").classList.toggle("hidden", !T29_REQUIRE_TEACHER_MFA);
  await t29SvRecoverStale(u); // clears what a student view left behind if its tab was closed without exiting
  document.getElementById("whoami").textContent = t29DisplayName(u);
  paintIconSlots();
  await t29FirstPaint(render);
  loanInterestForMyClasses(); // background - never holds up the page
}

// Loan interest is charged on Mondays, and it is normally triggered by whoever
// opens a page that day. A teacher who only opens this landing page (and never
// a class page) would otherwise start nothing, so on a Monday charge it here for
// every student in each of the teacher's active classes. It can't double up: each
// loan is stamped with the week it was last charged, and that stamp is checked
// inside the database transaction, so a repeat run (or a student's own page
// load) finds the week already done and charges nothing.
async function loanInterestForMyClasses() {
  try {
    if (nzDayName() !== "Mon") return;
    const classes = ALL_CLASSES.length ? ALL_CLASSES : await getTeacherClasses(CURRENT.username);
    for (const c of classes) {
      if (c.archived) continue;
      await safeBgJob(processLoanInterest(c.code), "processLoanInterest");
    }
  } catch (e) { console.error("Loan interest (teacher home) failed:", e); }
}

async function render() {
  const read = ++CLASS_GRID_READ;
  const classes = await getTeacherClasses(CURRENT.username);
  if (read !== CLASS_GRID_READ) return;
  ALL_CLASSES = classes;
  paintClassGrid();
  // PERF: archive any class nobody has used for 3 months (there's no server, so this is
  // where it happens) AFTER the classes are on screen, not before. The grid is only
  // redrawn if a class actually got archived.
  const list = ALL_CLASSES;
  const wasArchived = list.map(c => c.archived);
  t29AutoArchiveStaleClasses(list).then(() => {
    if (list === ALL_CLASSES && list.some((c, i) => c.archived !== wasArchived[i])) paintClassGrid();
  }).catch(e => console.warn("Auto-archive check failed:", e));
}

function paintClassGrid() {
  const grid = document.getElementById("classGrid");
  const noClasses = document.getElementById("noClasses");
  noClasses.classList.toggle("hidden", ALL_CLASSES.length > 0);
  grid.innerHTML = "";

  ALL_CLASSES.forEach(cls => {
    const card = document.createElement("div");
    card.className = "class-card" + (cls.archived ? " archived" : "");
    card.innerHTML = `
      <div class="class-card-main">
        <h3>${icon("mortarboard", 18)} ${escapeHtml(cls.name)}</h3>
        ${cls.archived ? `<span class="badge coral">${icon("lock", 12)} Archived</span>` : ""}
        ${cls.archived && cls.autoArchived ? `<span class="muted-small" style="display:block;margin-top:4px;">Archived automatically after 3 months with no activity. Reopen it any time.</span>` : ""}
        ${cls.isOwner ? "" : `<span class="badge navy">${icon("users", 12)} Co-teacher</span> <span class="muted-small">Owner: ${escapeHtml(cls.ownerUsername)}</span>`}
        ${cls.isOwner && cls.coTeachers.length ? `<span class="badge navy">${icon("users", 12)} ${cls.coTeachers.length} co-teacher${cls.coTeachers.length === 1 ? "" : "s"}</span>` : ""}
        <div class="class-card-meta">
          <span>${icon("users", 14)} ${cls.studentCount} student${cls.studentCount === 1 ? "" : "s"}</span>
          <span>${icon("calendar", 14)} Created ${fmtDate(cls.createdAt)}</span>
          <span>${icon("key", 14)} Class code: ${cls.code}</span>
        </div>
      </div>
      <div class="class-card-actions">
        <button class="btn small gold" type="button" data-open="${cls.code}">${icon("send", 12)} Open</button>
        ${cls.isOwner ? `
        <button class="btn small secondary" type="button" data-share="${cls.code}">${icon("send", 12)} Share Template</button>
        <button class="btn small secondary" type="button" data-archive="${cls.code}">${cls.archived ? icon("repeat", 12) + " Reopen" : icon("lock", 12) + " Archive"}</button>
        <button class="btn small coral" type="button" data-delete="${cls.code}">${icon("trash", 12)} Delete</button>` : `
        <button class="btn small secondary" type="button" data-leave="${cls.code}">${icon("logout", 12)} Leave class</button>`}
      </div>
    `;
    card.addEventListener("click", () => openClass(cls.code));
    card.querySelector("[data-open]").addEventListener("click", (e) => { e.stopPropagation(); openClass(cls.code); });
    if (cls.isOwner) {
      card.querySelector("[data-share]").addEventListener("click", (e) => { e.stopPropagation(); openShareModal(cls.code, cls.name); });
      card.querySelector("[data-archive]").addEventListener("click", (e) => { e.stopPropagation(); toggleArchive(cls.code, cls.archived, cls.name); });
      card.querySelector("[data-delete]").addEventListener("click", (e) => { e.stopPropagation(); deleteClassClick(cls.code, cls.name); });
    } else {
      card.querySelector("[data-leave]").addEventListener("click", (e) => { e.stopPropagation(); leaveCoTeachClick(cls.code, cls.name); });
    }
    grid.appendChild(card);
  });

  const newCard = document.createElement("div");
  newCard.className = "new-class-card";
  newCard.innerHTML = `
    <div>${icon("plus", 26)}</div>
    <button class="btn small gold" type="button" onclick="openNewClassModal('new')">Create a new class</button>
    <button class="btn small secondary" type="button" onclick="openNewClassModal('template')">New class from a template</button>
  `;
  grid.appendChild(newCard);
}

async function openClass(code) {
  if (OPENING_CLASS) return;
  OPENING_CLASS = true;
  showMsg("");
  try {
    const res = await switchActiveClass(CURRENT.username, code);
    if (!res.ok) { showMsg(res.error, false); return; }
    try { sessionStorage.setItem("t29-class-opened", "1"); } catch { /* the class was already switched */ }
    window.location.href = "teacher.html";
  } catch (err) {
    console.warn("Could not open class", err);
    showMsg("Couldn't open the class. Check your connection and try again.", false);
  } finally { OPENING_CLASS = false; }
}

async function joinCoTeachClick() {
  showMsg("");
  const typed = await t29Prompt("Enter the co-teacher code the class owner gave you (it looks like F7K2M-AB12CD34).", "", { placeholder: "Co-teacher code", confirmText: "Join class" });
  if (typed === null || !typed.trim()) return;
  const res = await t29JoinAsCoTeacher(CURRENT.username, typed);
  if (!res.ok) { showMsg(res.error, false); return; }
  showMsg("You're now a co-teacher of that class. Open it below.", true);
  await render();
}

async function leaveCoTeachClick(code, name) {
  if (!await t29Confirm(`Leave "${name}"? You'll stop being a co-teacher and the owner would need to invite you again.`)) return;
  try { await t29LeaveAsCoTeacher(code, CURRENT.username); } catch (e) { showMsg("Couldn't leave the class. Please try again.", false); return; }
  await render();
}

async function accountSecurityClick() {
  if (!T29_REQUIRE_TEACHER_MFA) return;
  const button = document.getElementById("accountSecurityBtn");
  showMsg("");
  button.disabled = true;
  try {
    const message = await window.t29TeacherMfa.manage();
    if (message) showMsg(message, true);
  } catch (e) {
    if (e.code !== "t29/mfa-cancelled") {
      const failure = t29SignInStepFailure(e);
      const wrongPassword = ["auth/invalid-credential", "auth/wrong-password"].includes(e.code);
      showMsg(failure?.error || (wrongPassword ? "Your current password is incorrect." : "Couldn't open or update account security. Log in again and retry."), false);
    }
  } finally {
    button.disabled = false;
    button.focus();
  }
}

async function toggleArchive(code, currentlyArchived, name) {
  const question = currentlyArchived
    ? `Reopen "${name}"? Students will be able to use it again right away.`
    : `Archive "${name}"? Students won't be able to do anything in this class until it's reopened. They'll be able to view it read-only if you let them, but nothing will be lost. You can reopen it any time.`;
  if (!await t29Confirm(question)) return;
  try {
    const result = await setClassArchived(code, !currentlyArchived);
    if (!result.ok) { showMsg(result.error, false); return; }
    await render();
  } catch (err) {
    console.warn("Could not change class archive state", err);
    showMsg("Couldn't refresh the class archive status. Check your connection and reload this page.", false);
  }
}

async function deleteClassClick(code, name) {
  const typed = await t29Prompt(
    `This will PERMANENTLY delete "${name}". Every student account in it, all balances, and all activity history. This cannot be undone.\n\nIf you just want to pause the class instead, use Archive.\n\nType the class name exactly to confirm deletion:`, "", { placeholder: "Class name", confirmText: "Delete class", danger: true }
  );
  if (typed === null) return;
  if (typed.trim() !== name) {
    alert("That didn't match the class name, so nothing was deleted.");
    return;
  }
  const res = await deleteClassPermanently(CURRENT.username, code);
  if (!res.ok) { alert(res.error); return; }
  await render();
}

async function openShareModal(code, name) {
  const read = ++SHARE_READ;
  SHARE_CODE = code;
  document.getElementById("shareModalClassName").textContent = name;
  document.getElementById("shareLinkArea").classList.add("hidden");
  document.getElementById("shareLinkInput").value = "";
  document.getElementById("shareModalMsg").innerHTML = `<p class="muted-small">Generating your link…</p>`;
  document.getElementById("shareTemplateModal").classList.remove("hidden");

  try {
    const res = await getOrCreateTemplateShare(code, CURRENT.username);
    if (read !== SHARE_READ) return;
    if (!res.ok) {
      document.getElementById("shareModalMsg").innerHTML = `<div class="error-msg">${escapeHtml(res.error)}</div>`;
      return;
    }
    const link = new URL("import-template.html?token=" + encodeURIComponent(res.token), window.location.href).href;
    document.getElementById("shareLinkInput").value = link;
    document.getElementById("shareLinkArea").classList.remove("hidden");
    document.getElementById("shareModalMsg").innerHTML = "";
  } catch (err) {
    console.error("getOrCreateTemplateShare failed:", err);
    if (read !== SHARE_READ) return;
    document.getElementById("shareModalMsg").innerHTML =
      `<div class="error-msg">Couldn't generate a share link right now. Please try again.</div>`;
  }
}

function closeShareModal() {
  SHARE_READ++;
  document.getElementById("shareTemplateModal").classList.add("hidden");
  SHARE_CODE = null;
}

async function copyShareLink() {
  const input = document.getElementById("shareLinkInput");
  input.select();
  const btn = document.getElementById("copyShareLinkBtn");
  try {
    await navigator.clipboard.writeText(input.value);
    const original = btn.textContent;
    btn.textContent = "Copied!";
    setTimeout(() => { btn.textContent = original; }, 1500);
  } catch (err) {
    // Clipboard API unavailable/blocked — the link is already selected
    // in the input, so the teacher can just press Ctrl/Cmd+C themselves.
    document.getElementById("shareModalMsg").innerHTML =
      `<div class="error-msg">Couldn't copy automatically. The link is selected, so press Ctrl/Cmd+C to copy it.</div>`;
  }
}

async function stopSharing() {
  const code = SHARE_CODE, read = SHARE_READ;
  if (!code) return;
  if (!await t29Confirm("Stop sharing this class? The current link will stop working. You can share it again anytime, which creates a brand new link.")) return;
  if (read !== SHARE_READ) return;
  try {
    const result = await revokeTemplateShare(code, CURRENT.username);
    if (read !== SHARE_READ) return;
    if (result.ok) closeShareModal();
    else document.getElementById("shareModalMsg").innerHTML = `<div class="error-msg">${escapeHtml(result.error)}</div>`;
  } catch (err) {
    console.warn("Could not revoke template share", err);
    if (read === SHARE_READ) document.getElementById("shareModalMsg").innerHTML = `<div class="error-msg">Couldn't turn off sharing. Check your connection and try again.</div>`;
  }
}

function updateNewClassBaseSetup() {
  const enabled = NC_MODE !== "template" && document.querySelector('input[name="ncStart"][value="base"]').checked;
  const select = document.getElementById("ncTerms");
  updateBaseTemplateTermPicker(select, enabled);
  document.getElementById("ncBaseDetails").classList.toggle("hidden", !enabled);
  if (enabled) {
    document.getElementById("ncBaseList").innerHTML = t29BaseTemplateSummary(select.value)
      .map(t => `<li>${escapeHtml(t)}</li>`).join("");
  }
}

function openNewClassModal(mode) {
  NC_MODE = mode;
  showMsg("");
  document.getElementById("ncMsg").innerHTML = "";
  document.getElementById("ncName").value = "";
  const templateWrap = document.getElementById("ncTemplateWrap");
  const templateSelect = document.getElementById("ncTemplate");
  const startWrap = document.getElementById("ncStartWrap");
  startWrap.classList.toggle("hidden", mode === "template");
  if (mode !== "template") {
    document.querySelector('input[name="ncStart"][value="base"]').checked = true;
    document.getElementById("ncTerms").selectedIndex = 0;
    document.getElementById("ncBaseDetails").open = false;
  }
  updateNewClassBaseSetup();
  if (mode === "template") {
    if (ALL_CLASSES.filter(c => c.isOwner).length === 0) {
      alert("You don't have any classes yet to copy settings from. Create a brand new class first.");
      return;
    }
    document.getElementById("newClassModalTitle").textContent = "New class from a template";
    templateWrap.classList.remove("hidden");
    templateSelect.innerHTML = ALL_CLASSES.filter(c => c.isOwner).map(c => `<option value="${c.code}">${escapeHtml(c.name)}</option>`).join("");
  } else {
    document.getElementById("newClassModalTitle").textContent = "Create a new class";
    templateWrap.classList.add("hidden");
  }
  document.getElementById("newClassModal").classList.remove("hidden");
  document.getElementById("ncName").focus();
}

function closeNewClassModal() {
  document.getElementById("newClassModal").classList.add("hidden");
}

async function submitNewClass(e) {
  e.preventDefault();
  const btn = document.getElementById("ncSubmitBtn");
  if (btn.disabled) return false;
  const name = document.getElementById("ncName").value.trim();
  btn.disabled = true;
  try {
    const startChoice = (document.querySelector('input[name="ncStart"]:checked') || {}).value;
    const res = NC_MODE === "template"
      ? await createClassFromTemplate(CURRENT.username, name, document.getElementById("ncTemplate").value)
      : (startChoice === "base" && typeof createClassFromBaseTemplate === "function")
        ? await createClassFromBaseTemplate(CURRENT.username, name, document.getElementById("ncTerms").value)
        : await createClassForTeacher(CURRENT.username, name);
    if (!res.ok) {
      document.getElementById("ncMsg").innerHTML = `<div class="error-msg">${escapeHtml(res.error)}</div>`;
      btn.disabled = false;
      return false;
    }
    try { sessionStorage.setItem("t29-class-opened", "1"); } catch { /* the class was already created */ }
    window.location.href = "teacher.html?welcome=1";
  } catch (err) {
    document.getElementById("ncMsg").innerHTML = `<div class="error-msg">Something went wrong. Please try again.</div>`;
    btn.disabled = false;
  }
  return false;
}

// Delete my account: explains what will be lost, then needs DELETE typed, the password, and a final yes.
function openDeleteAccountModal() {
  showMsg("");
  const owned = ALL_CLASSES.filter(c => c.isOwner);
  const students = owned.reduce((n, c) => n + (c.studentCount || 0), 0);
  document.getElementById("daSummary").textContent = owned.length
    ? `Right now that is ${owned.length} class${owned.length === 1 ? "" : "es"} and ${students} student account${students === 1 ? "" : "s"}.`
    : "You don't own any classes right now, so only your account itself will be deleted.";
  document.getElementById("daConfirm").value = "";
  document.getElementById("daPassword").value = "";
  document.getElementById("daMsg").innerHTML = "";
  document.getElementById("deleteAccountModal").classList.remove("hidden");
  document.getElementById("daConfirm").focus();
}

function closeDeleteAccountModal() {
  document.getElementById("deleteAccountModal").classList.add("hidden");
  document.getElementById("daPassword").value = "";
}

async function submitDeleteAccount(e) {
  e.preventDefault();
  const msg = document.getElementById("daMsg");
  const btn = document.getElementById("daSubmitBtn");
  if (document.getElementById("daConfirm").value.trim() !== "DELETE") {
    msg.innerHTML = `<div class="error-msg">Type DELETE (in capitals) to confirm.</div>`;
    return false;
  }
  const password = document.getElementById("daPassword").value;
  if (!password) { msg.innerHTML = `<div class="error-msg">Enter your password to confirm.</div>`; return false; }
  if (!await t29Confirm("Last chance: delete your account and everything in your classes forever? This cannot be undone.")) return false;
  btn.disabled = true;
  msg.innerHTML = `<p class="muted-small">Deleting… please keep this page open.</p>`;
  try {
    const res = await t29DeleteTeacherAccount(CURRENT.username, password);
    if (!res.ok) { msg.innerHTML = `<div class="error-msg">${escapeHtml(res.error)}</div>`; btn.disabled = false; return false; }
    if (res.warning) alert(res.warning);
    window.location.href = "login.html";
  } catch (err) {
    console.error("Account deletion failed:", err);
    msg.innerHTML = `<div class="error-msg">Something went wrong. Please try again.</div>`;
    btn.disabled = false;
  }
  return false;
}

document.addEventListener("DOMContentLoaded", init);
