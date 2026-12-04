/* ===================== 29 World™ — Quiz gate popup =====================
   When a teacher attaches a financial-literacy quiz to a module and turns
   the gate on, the student doesn't go looking for a Quizzes page — the
   quiz comes to THEM, as a popup, the moment they try to open the module
   it guards. Pass it and the module opens straight away.

   Loaded on every page (after data-life.js). applyNavModuleLocks() in data-life.js
   calls t29OpenQuizGate() for any nav link locked by a quiz; nothing else
   has to know this file exists. All the grading lives in the data-*.js files
   (submitQuizAttempt) — this is only the popup around it.
========================================================================== */

let QG_QUIZ = null;      // the quiz currently open in the popup
let QG_CONTEXT = null;   // { moduleKey, href, alsoLifestyleLocked }
let QG_SUBMITTING = false;
let QG_OPENING = false;
let QG_RETURN_FOCUS = null;

function qgEsc(s) {
  return String(s === undefined || s === null ? "" : s)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

function qgModuleLabel(key) {
  const m = LIFESTYLE_LOCKABLE_MODULES.find(x => x.key === key);
  return m ? m.label : key;
}

// The quiz standing between this student and `moduleKey`: the first active
// one attached to that module they haven't passed yet.
function qgFindQuiz(cls, user, moduleKey, quizId) {
  return (cls.quizzes || []).find(q => {
    if (!q.active || q.moduleKey !== moduleKey || (quizId && q.id !== quizId)) return false;
    const r = quizResultFor(user, q.id);
    return !r || !r.passed;
  }) || null;
}

function qgCloseGate() {
  if (QG_SUBMITTING) return;
  const el = document.getElementById("t29QuizGate");
  if (el) el.remove();
  const practice = QG_CONTEXT?.quizId && !QG_CONTEXT.moduleKey && qgPracticeButton(QG_CONTEXT.quizId);
  const focus = practice || (QG_RETURN_FOCUS?.isConnected ? QG_RETURN_FOCUS : null);
  if (focus) focus.focus();
  QG_RETURN_FOCUS = null;
  QG_QUIZ = null;
  QG_CONTEXT = null;
  QG_SUBMITTING = false;
}

function qgOverlayHtml(inner) {
  return `<div class="anw-modal-card qg-card">${inner}</div>`;
}

async function t29OpenQuizGate(moduleKey, opts = {}) {
  await qgOpen({ ...opts, moduleKey });
}

async function qgOpen(context) {
  if (QG_OPENING || document.getElementById("t29QuizGate")) return;
  QG_OPENING = true;
  const returnFocus = document.activeElement;
  try {
    const session = await getSessionUser();
    if (!session || session.role !== "student" || session._studentView) return;
    const [raw, me] = await Promise.all([getClass(session.classCode), getUser(session.username)]);
    if (!raw || !me) return;
    const cls = withNewModuleDefaults(raw);
    const quiz = context.moduleKey ? qgFindQuiz(cls, me, context.moduleKey, context.quizId)
      : cls.quizzes.find(q => q.id === context.quizId && q.active && !quizModuleKey(q));
    if (!quiz) {
      await t29Alert("This quiz is no longer available. Reload the page to refresh your quizzes.");
      return;
    }
    QG_RETURN_FOCUS = returnFocus;
    qgShowQuiz(quiz, { ...context, session });
  } catch {
    await t29Alert("Couldn’t open this quiz. Check your connection and try again.");
  } finally { QG_OPENING = false; }
}

function qgShowQuiz(quiz, context) {
  const moduleKey = context.moduleKey;
  QG_QUIZ = quiz;
  QG_CONTEXT = context;

  const overlay = document.createElement("div");
  overlay.id = "t29QuizGate";
  overlay.className = "anw-modal-overlay";
  overlay.innerHTML = qgOverlayHtml(`
    <div class="qg-head">
      <div>
        <p class="qg-kicker">${moduleKey ? `${icon("lock", 12)} ${qgEsc(qgModuleLabel(moduleKey))} is locked` : "Practice quiz"}</p>
        <h3 class="qg-title" id="qgTitle" tabindex="-1">${qgEsc(quiz.title)}</h3>
        ${quiz.description ? `<p class="qg-desc">${qgEsc(quiz.description)}</p>` : ""}
      </div>
      <button class="btn small secondary" type="button" onclick="qgCloseGate()">Close</button>
    </div>
    <p class="qg-meta">${quiz.questions.length} ${quiz.questions.length === 1 ? "question" : "questions"} · you need ${quiz.passMark}% to pass${quiz.deadline ? ` · due ${qgEsc(quizDeadlineLabel(quiz.deadline))}${quizDeadlineState(quiz) === "overdue" ? " (overdue)" : ""}` : ""}${quiz.reward > 0 ? ` · ${fmtMoney(quiz.reward)} bonus the first time you pass` : ""}</p>
    <div id="qgResult" tabindex="-1"></div>
    <div id="qgBody">${qgQuestionsHtml(quiz)}</div>
    <div id="qgMsg" role="status"></div>
    <div class="qg-actions">
      <button class="btn gold" type="button" id="qgSubmit" onclick="qgSubmit()">Submit answers</button>
      <button class="btn secondary" type="button" id="qgRetry" style="display:none;" onclick="qgRetry()">Try again</button>
      <button class="btn mint" type="button" id="qgContinue" style="display:none;" onclick="qgContinue()">Continue</button>
    </div>
  `);
  const dialog = overlay.firstElementChild;
  dialog.setAttribute("role", "dialog");
  dialog.setAttribute("aria-modal", "true");
  dialog.setAttribute("aria-labelledby", "qgTitle");
  dialog.addEventListener("keydown", event => {
    if (event.key === "Escape") { event.stopPropagation(); qgCloseGate(); }
    if (event.key !== "Tab") return;
    const controls = [...dialog.querySelectorAll("button:not(:disabled), input:not(:disabled)")].filter(el => el.offsetWidth);
    if (!controls.length) return;
    const first = controls[0], last = controls.at(-1);
    if (event.shiftKey && (!controls.includes(document.activeElement) || document.activeElement === first)) {
      event.preventDefault(); last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault(); first.focus();
    }
  });
  overlay.addEventListener("click", e => { if (e.target === overlay) qgCloseGate(); });
  document.body.appendChild(overlay);
  dialog.querySelector("#qgTitle").focus();
}

function renderPracticeQuizzes(me, cls) {
  const section = document.getElementById("practiceQuizzes");
  const list = document.getElementById("practiceQuizList");
  const quizzes = me.role === "student" && !t29SvActive() ? (cls.quizzes || []).filter(q => q.active && !quizModuleKey(q)) : [];
  section.classList.toggle("hidden", !quizzes.length);
  const state = JSON.stringify(quizzes.map(q => [q.id, q.title, !!quizResultFor(me, q.id)?.passed]));
  if (list.dataset.quizState === state) return;
  list.dataset.quizState = state;
  const activeQuiz = document.activeElement?.dataset.practiceQuiz;
  list.replaceChildren(...quizzes.map(q => {
    const item = document.createElement("li");
    const button = document.createElement("button");
    button.type = "button";
    button.className = "btn small secondary";
    button.dataset.practiceQuiz = q.id;
    button.textContent = q.title;
    button.addEventListener("click", () => qgOpen({ quizId: q.id }));
    const status = document.createElement("span");
    if (quizResultFor(me, q.id)?.passed) status.textContent = " Passed";
    item.append(button, status);
    return item;
  }));
  if (activeQuiz) [...list.querySelectorAll("button")].find(b => b.dataset.practiceQuiz === activeQuiz)?.focus();
}

function qgPracticeButton(quizId) {
  return [...document.querySelectorAll("#practiceQuizList button")].find(button => button.dataset.practiceQuiz === quizId);
}

// Opens the quiz for a module from anywhere (e.g. a notification), and
// goes to that module's page once it's passed.
async function t29OpenQuizForModule(moduleKey, quizId) {
  const session = await getSessionUser();
  if (!session || session.role !== "student" || session._studentView) return;
  const link = document.querySelector(`nav a[data-module="${moduleKey}"]`);
  const reasons = await getModuleLockReasons(session.username, session.classCode);
  if (reasons[moduleKey] !== "quiz" && reasons[moduleKey] !== "both") {
    // Already passed (the notification was from before) — just go there.
    if (link) window.location.href = link.getAttribute("href");
    return;
  }
  await t29OpenQuizGate(moduleKey, { href: link ? link.getAttribute("href") : "", quizId, alsoLifestyleLocked: reasons[moduleKey] === "both" });
}

function qgQuestionsHtml(quiz) {
  return quiz.questions.map((q, i) => `
    <div class="quiz-question" id="qg-q-${qgEsc(q.id)}">
      <p class="qtext">${i + 1}. ${qgEsc(q.text)}</p>
      ${q.options.map((opt, j) => `
        <label class="quiz-option" id="qg-opt-${qgEsc(q.id)}-${j}">
          <input type="radio" name="qg-ans-${qgEsc(q.id)}" value="${j}" onchange="qgMarkChosen(QG_QUIZ.questions[${i}].id, ${j})">
          <span>${qgEsc(opt)}</span>
        </label>`).join("")}
    </div>`).join("");
}

function qgMarkChosen(qid, idx) {
  const q = QG_QUIZ && QG_QUIZ.questions.find(x => x.id === qid);
  if (!q) return;
  q.options.forEach((_, j) => {
    const el = document.getElementById(`qg-opt-${qid}-${j}`);
    if (el) el.classList.toggle("chosen", j === idx);
  });
}

// Wipes the marking and starts the same quiz over, without closing the
// popup or making the student find their way back to it.
function qgRetry() {
  if (!QG_QUIZ) return;
  document.getElementById("qgResult").innerHTML = "";
  document.getElementById("qgMsg").innerHTML = "";
  document.getElementById("qgBody").innerHTML = qgQuestionsHtml(QG_QUIZ);
  document.getElementById("qgSubmit").style.display = "";
  document.getElementById("qgRetry").style.display = "none";
  document.getElementById("qgBody").scrollIntoView({ behavior: "smooth", block: "start" });
}

// Passed: go where they were trying to go in the first place. If the
// module is ALSO lifestyle-locked, passing the quiz doesn't open it, so
// say that plainly instead of navigating them into a locked page.
function qgContinue() {
  const ctx = QG_CONTEXT;
  qgCloseGate();
  if (!ctx) return;
  if (!ctx.moduleKey) return;
  if (ctx.alsoLifestyleLocked) {
    alert("Quiz passed. This module is still locked by your lifestyle rating, though. Ask your teacher what's needed to raise it.");
    if (document.getElementById("t29PageLock")) window.location.reload(); // refresh the cover so it says the right thing
    return;
  }
  if (ctx.href) window.location.href = ctx.href;
  else window.location.reload();
}

async function qgSubmit() {
  if (!QG_QUIZ || QG_SUBMITTING) return;
  const { session } = QG_CONTEXT;
  const answers = Object.create(null);
  let unanswered = 0;
  QG_QUIZ.questions.forEach(q => {
    const checked = document.querySelector(`input[name="qg-ans-${CSS.escape(String(q.id))}"]:checked`);
    if (checked) answers[q.id] = Number(checked.value);
    else unanswered++;
  });
  QG_SUBMITTING = true;
  const btn = document.getElementById("qgSubmit");
  btn.disabled = true;
  let res;
  try {
    if (unanswered > 0 && !await t29Confirm(`${unanswered} ${unanswered === 1 ? "question is" : "questions are"} still blank. They'll be marked wrong. Submit anyway?`)) return;
    res = await submitQuizAttempt(session.username, session.classCode, QG_QUIZ.id, answers, QG_QUIZ);
  } catch {
    res = { ok: false, error: "Couldn’t confirm your result. Check your connection and try again." };
  } finally {
    QG_SUBMITTING = false;
    btn.disabled = false;
  }
  if (!res.ok) {
    document.getElementById("qgMsg").innerHTML = `<div class="error-msg">${qgEsc(res.error)}</div>`;
    if (res.changed) btn.disabled = true;
    return;
  }

  const moduleName = QG_CONTEXT.moduleKey ? qgEsc(qgModuleLabel(QG_CONTEXT.moduleKey)) : "";
  const result = document.getElementById("qgResult");
  result.innerHTML = `
    <div class="quiz-score ${res.passed ? "pass" : "fail"}">
      <span class="big">${res.pct}%</span>
      <span class="txt">
        ${res.correct} out of ${res.total} correct. ${res.passed ? `Quiz passed.${res.remaining ? ` You have another quiz to pass for ${moduleName}.` : ""}` : `You need ${res.passMark}% to pass.`}<br>
        ${res.passed
          ? (res.reward > 0 ? `${fmtMoney(res.reward)} bonus paid into your account.` : "Have a look at the explanations below if you like, then carry on.")
          : "Read the explanations below, then have another go, as many times as you need."}
      </span>
    </div>`;

  // Mark the paper in place: colour every option and drop the teacher's
  // explanation under each question. This is the part that does the
  // actual teaching, so it shows whether they passed or not.
  res.review.forEach(r => {
    r.options.forEach((_, j) => {
      const el = document.getElementById(`qg-opt-${r.id}-${j}`);
      if (!el) return;
      el.classList.remove("chosen");
      if (j === r.answer) el.classList.add("right");
      else if (j === r.chosen) el.classList.add("wrong");
      const input = el.querySelector("input");
      if (input) input.disabled = true;
    });
    const box = document.getElementById(`qg-q-${r.id}`);
    if (box && r.explain && !box.querySelector(".quiz-explain")) {
      const p = document.createElement("p");
      p.className = "quiz-explain";
      p.innerHTML = `<strong>${r.correct ? "Correct." : "Not quite."}</strong> ${qgEsc(r.explain)}`;
      box.appendChild(p);
    }
  });

  document.getElementById("qgSubmit").style.display = "none";
  document.getElementById("qgRetry").style.display = res.passed ? "none" : "";
  document.getElementById("qgContinue").style.display = res.passed ? "" : "none";
  result.focus({ preventScroll: true });
  result.scrollIntoView({ behavior: "smooth", block: "center" });
  if (QG_CONTEXT.quizId && !QG_CONTEXT.moduleKey && res.passed) {
    const status = qgPracticeButton(QG_CONTEXT.quizId)?.nextElementSibling;
    if (status) status.textContent = " Passed";
  }
}

/* ---------------- Locked module pages ----------------
   applyNavModuleLocks only stops the menu link. A locked page can still be
   reached another way — a button on the dashboard, a notification, or
   typing its address — so each module page checks for itself as well and
   covers the page while it's locked (with the quiz on top, when a quiz is
   what locks it). Stock Market and Gambling already lock their own page
   with a banner, so they're left to that. */
// (Market and Gambling used to be skipped here because they show their own banner. A banner
// isn't a lock, so they get the same cover as every other module now.)

// Which module this page is, from its own menu link (every module page's
// menu has a link to itself with a data-module key).
function qgCurrentModuleKey() {
  const here = (window.location.pathname.split("/").pop() || "").toLowerCase();
  if (!here) return null;
  const link = [...document.querySelectorAll("nav a[data-module]")]
    .find(a => ((a.getAttribute("href") || "").split("/").pop() || "").toLowerCase() === here);
  return link ? link.getAttribute("data-module") : null;
}

async function qgGuardModulePage() {
  const moduleKey = qgCurrentModuleKey();
  if (!moduleKey) return;
  const session = await getSessionUser();
  if (!session || session.role !== "student" || !session.classCode) return;
  // Student view is never locked: it gets a notice explaining what would lock this module instead.
  if (session._studentView) { await qgSvLockNotice(moduleKey, session); return; }
  const raw = await getClassCached(session.classCode);
  if (!raw) return;
  const cls = withNewModuleDefaults(raw);
  if (!_classHasAnyModuleLock(cls)) return;
  const me = Object.assign({ username: session.username }, await getUserCached(session.username));
  const reason = getModuleLockReasonsFromData(cls, me, session.username)[moduleKey];
  if (reason) qgShowPageLock(moduleKey, reason);
}

function qgShowPageLock(moduleKey, reason) {
  if (document.getElementById("t29PageLock")) return;
  // Nothing on the page underneath can be seen, tabbed to or clicked until the lock is gone.
  document.body.classList.add("t29-page-locked");
  const mainEl = document.querySelector("main");
  if (mainEl) { mainEl.inert = true; mainEl.setAttribute("aria-hidden", "true"); }
  const canQuiz = reason === "quiz" || reason === "both";
  const quizOpts = `{ alsoLifestyleLocked: ${reason === "both"} }`;
  const overlay = document.createElement("div");
  overlay.id = "t29PageLock";
  overlay.className = "anw-modal-overlay";
  overlay.innerHTML = qgOverlayHtml(`
    <p class="qg-kicker">${icon("lock", 12)} ${qgEsc(qgModuleLabel(moduleKey))} is locked</p>
    <p>${qgEsc(MODULE_LOCK_MESSAGE[reason] || MODULE_LOCK_MESSAGE.lifestyle)}</p>
    <div class="qg-actions">
      ${canQuiz ? `<button class="btn gold" type="button" onclick="t29OpenQuizGate('${moduleKey}', ${quizOpts})">Take the quiz</button>` : ""}
      <a class="btn secondary" href="student.html">Back to my dashboard</a>
    </div>`);
  document.body.appendChild(overlay);
  // Passing reloads the page (no href given — see qgContinue), which runs
  // this check again and finds it unlocked.
  if (canQuiz) t29OpenQuizGate(moduleKey, { alsoLifestyleLocked: reason === "both" });
}

/* ---------------- Student view: "this would be locked" notice ----------------
   A teacher previewing as a student can open every module. For one that a real student could not
   open, this explains why (lifestyle rating, an unpassed quiz, or the teacher having switched it off)
   with a button to carry on into the module. The page stays covered until they press it, the same way
   a real lock covers it, so nothing about the module is skipped past by accident. */
async function qgSvLockNotice(moduleKey, session) {
  const raw = await getClassCached(session.classCode);
  if (!raw) return;
  const cls = withNewModuleDefaults(raw);
  const me = Object.assign({ username: session.username }, await getUserCached(session.username));
  const would = t29SvWouldBeLockedFromData(cls, me, session.username)[moduleKey] || {};
  const lines = [];
  if (would.lifestyle) {
    lines.push(`This would be locked for a normal student if their lifestyle rating is at yours (${would.lifestyle.score}). The lock applies at ${would.lifestyle.threshold} or below.`);
  }
  if (would.quiz) lines.push("This would be locked for a normal student until they pass the quiz you set for this module.");
  // The Casino has its own on/off switch and page notices, so it isn't repeated here.
  if (moduleKey !== "gambling" && typeof moduleIsOff === "function" && moduleIsOff(cls, moduleKey)) {
    lines.push("This module has been switched off by you (the teacher), so students can't see or open it.");
  }
  if (lines.length) qgShowSvNotice(moduleKey, lines);
}

function qgShowSvNotice(moduleKey, lines) {
  if (document.getElementById("t29SvLockNote")) return;
  document.body.classList.add("t29-page-locked");
  const mainEl = document.querySelector("main");
  if (mainEl) { mainEl.inert = true; mainEl.setAttribute("aria-hidden", "true"); }
  const overlay = document.createElement("div");
  overlay.id = "t29SvLockNote";
  overlay.className = "anw-modal-overlay";
  overlay.innerHTML = qgOverlayHtml(`
    <p class="qg-kicker">${icon("lock", 12)} ${qgEsc(qgModuleLabel(moduleKey))} would be locked</p>
    ${lines.map(l => `<p>${qgEsc(l)}</p>`).join("")}
    <p class="muted-small">Student view lets you in anyway, so nothing here is locked for you.</p>
    <div class="qg-actions"><button class="btn gold" type="button" id="t29SvLockGo">Continue to module</button></div>`);
  const close = () => {
    overlay.remove();
    document.body.classList.remove("t29-page-locked");
    if (mainEl) { mainEl.inert = false; mainEl.removeAttribute("aria-hidden"); }
    document.removeEventListener("keydown", onKey);
  };
  const onKey = e => { if (e.key === "Escape") close(); };
  overlay.querySelector("#t29SvLockGo").addEventListener("click", close);
  document.addEventListener("keydown", onKey);
  document.body.appendChild(overlay);
  overlay.querySelector("#t29SvLockGo").focus();
}

document.addEventListener("DOMContentLoaded", () => {
  qgGuardModulePage().catch(e => console.warn("Module page lock check failed:", e));
});
