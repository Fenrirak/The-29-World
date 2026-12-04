// This page is the one place students land when their class is archived
// and they haven't chosen memory lane yet — it must load even though the
// class is archived, so it calls requireLogin with { allowArchived: true }
// (same pattern as timeup.js's { skipTimeLimit: true }).
let CURRENT, CLASS;

async function init() {
  const u = await requireLogin({ allowArchived: true, skipTimeLimit: true });
  if (!u) return;
  if (u.role !== "student") { window.location.href = "teacher-home.html"; return; }
  CURRENT = u;

  paintIconSlots();
  document.getElementById("lockIcon").innerHTML = icon("lock", 40);
  document.getElementById("whoami").textContent = u.name;

  try { CLASS = await getClassCached(u.classCode); }
  catch (err) {
    if (t29IsConnectionError(err)) { t29ShowConnectionProblem(); return; }
    console.warn("Could not load archive status", err);
  }
  if (!CLASS || CLASS.cvDeletionPending) {
    document.getElementById("pageTitle").textContent = CLASS ? `"${CLASS.name}" is being deleted` : "This class is unavailable";
    document.getElementById("explainText").textContent = "Contact your teacher if you need help accessing your class.";
    document.getElementById("memoryLaneBtn").hidden = true;
    t29PageReady();
    return;
  }
  if (!CLASS.archived) {
    // Reopened (or somehow not archived) while this tab was open — no
    // reason to keep the student stuck here.
    window.location.href = "student.html";
    return;
  }
  document.getElementById("pageTitle").textContent = `"${CLASS.name}" has been archived`;
  if (CLASS.autoArchived) {
    document.getElementById("explainText").textContent = "This class was paused automatically because nobody had used it for 3 months. Nothing has been lost, and your teacher can reopen it any time.";
  }
  t29PageReady();

  // Already chose memory lane earlier this session — skip straight in.
  if (isMemoryLaneActive(u.classCode)) {
    window.location.href = "student.html";
  }
}

function strollDownMemoryLane() {
  if (!CLASS?.archived || CLASS.cvDeletionPending) return;
  enterMemoryLane(CURRENT.classCode);
  window.location.href = "student.html";
}

document.addEventListener("DOMContentLoaded", init);
