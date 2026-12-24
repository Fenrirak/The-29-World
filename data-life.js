// AI AGENTS: the Cloud Functions jobs use a copy of logic from this file.
// If you change interest or weekly event logic (or anything it depends on),
// REMIND THE OWNER to rebuild (npm run build in _cloud-functions/functions),
// upload the rebuilt file to GitHub, and redeploy the jobs from Cloud Shell.
// Uploading to GitHub alone does NOT update the jobs.
/* ===================== 29 World™ — data layer: life =====================
   Jobs, transport, insurance, side hustles, the class store, the Life
   module, big events and random events, the lifestyle rating (including
   module locks and the nav-bar helpers that go with them), and quizzes.
   Part of the data layer — see the top of data-core.js for how the five
   data-*.js files fit together.
====================================================================== */

/* ---------------- Jobs ---------------- */
/* Resolves the student's effective tier within a job — falls back to the
   first tier if jobTierId is unset or no longer valid (tier was removed). */
function getStudentTier(job, student) {
  if (!job || !job.tiers || !job.tiers.length) return null;
  if (student && student.jobTierId) {
    const found = job.tiers.find(t => t.id === student.jobTierId);
    if (found) return found;
  }
  return job.tiers[0]; // entry-level fallback
}

function jobStudentLoanAmount(job) {
  const amount = cleanAmount(job?.studentLoanAmount ?? 0);
  return Number.isFinite(amount) && amount > 0 ? amount : 0;
}

function cleanJobStudentLoan(value) {
  const amount = cleanAmount(value);
  if (!Number.isSafeInteger(Math.round(amount * 100)) || amount < 0) {
    throw new Error("Enter a valid student loan amount.");
  }
  return amount;
}

function jobStudentLoanRequired(job, student) {
  return (student.loans || []).some(loan => loan.kind === "student" && loan.jobId === job.id)
    ? 0 : jobStudentLoanAmount(job);
}

function jobStudentLoanLimit(cls, student, amount) {
  const limit = loanLimitForAmount(cls, student.loans || [], amount);
  if (limit === "OVER_COUNT") return "The class limit for open loans has been reached. Pay off a loan before borrowing again.";
  if (limit === "OVER_MAX") return "This student loan would exceed the class borrowing limit.";
  return "";
}

/* A teacher can cap how many students hold a job at once. 0 or nothing saved = no cap.
   Applications are never capped, only holding the job. */
function jobMaxStudents(job) {
  const max = Math.floor(Number(job?.maxStudents));
  return Number.isFinite(max) && max > 0 ? max : 0;
}

function cleanJobMax(value) {
  if (value === undefined || value === null || String(value).trim() === "" || value === 0) return 0;
  const max = Number(value);
  if (!Number.isInteger(max) || max < 1 || max > 999) {
    throw new Error("Enter a whole number of students (1 or more), or leave it blank for no limit.");
  }
  return max;
}

// Counted fresh from the students' own records on every hiring attempt. Applying and approving also
// write the class document, so two hires at the same moment collide and one of them counts again.
async function jobIsFullFor(cls, classCode, job, username) {
  const max = jobMaxStudents(job);
  if (!max) return false;
  const others = await Promise.all((cls.students || []).filter(u => u !== username).map(u =>
    getUser(u, { fresh: true }).catch(e => {
      if (e.code === "permission-denied") return null; // protected legacy profile or stale roster entry
      throw e;
    })));
  return others.filter(s => s && s.role === "student" && s.classCode === classCode && s.jobId === job.id).length >= max;
}

function jobFullMessage(job) {
  return `${job.title} is full (limit: ${jobMaxStudents(job)}). Raise the limit or take someone off the job first.`;
}

// Both hiring paths use the current job and student documents in the same transaction.
function jobHire(cls, job, student, username, agreedAmount, full = false) {
  const tier = job?.tiers?.[0];
  if (!tier) throw new Error("That job isn't open anymore.");
  if (student.jobId === job.id) return { update: null, loanEntry: null };
  if (full) throw new Error(jobFullMessage(job));
  const amount = jobStudentLoanRequired(job, student);
  if (agreedAmount !== amount) throw new Error("The job's loan terms changed. The student needs to apply again.");
  const update = { jobId: job.id, jobTierId: tier.id, jobTierSince: nzDateKey(), pendingPromotion: null };
  if (!amount) return { update, loanEntry: null };

  const limit = jobStudentLoanLimit(cls, student, amount);
  if (limit) throw new Error(limit);
  const loan = {
    id: uid("loan"), kind: "student", jobId: job.id, jobTitle: job.title,
    principal: amount, owed: amount, rate: 0, takenDate: nzDateKey(), status: "active"
  };
  update.loans = (student.loans || []).concat(loan);
  const loanEntry = buildLedgerEntry({
    type: "student-loan", to: username, amount,
    note: `Student loan for ${job.title} training. ${fmtMoney(amount)} borrowed at 0% interest.`
  });
  if (!t29SvActive()) Object.assign(update, reportFieldsForLedger(student, username, cls.txns || [], [loanEntry]));
  return { update, loanEntry };
}

async function addJob(classCode, title, tiers, autoPromoteWeeks, logType, log, studentLoanAmount = 0, maxStudents = 0) {
  const classRef = classesCol().doc(classCode);
  const clean = cleanJobLog(logType, log);
  const loanAmount = cleanJobStudentLoan(studentLoanAmount);
  const max = cleanJobMax(maxStudents);
  await fdb.runTransaction(async (t) => {
    const snap = await t.get(classRef);
    if (!snap.exists) throw new Error("Class not found.");
    const cls = snap.data();
    const jobs = cls.jobs || [];
    jobs.push({
      id: uid("j"), title: sanitizeUserText(title, 60),
      tiers: (tiers || []).map(tier => ({
        id: uid("t"), name: sanitizeUserText(tier.name, 60) || "Tier 1",
        wage: Math.max(0, Number(tier.wage) || 0), description: sanitizeUserText(tier.description, 200)
      })),
      autoPromoteWeeks: Math.max(0, Number(autoPromoteWeeks) || 0),
      logType: clean.type, log: clean.log, studentLoanAmount: loanAmount, maxStudents: max
    });
    t.update(classRef, { jobs });
  });
}
async function updateJob(classCode, jobId, updates) {
  const classRef = classesCol().doc(classCode);
  let before = null, after = null; // what the teacher changed, for the job holders' notification
  await fdb.runTransaction(async (t) => {
    before = null; after = null; // reset every attempt — this callback can be retried
    const snap = await t.get(classRef);
    if (!snap.exists) throw new Error("Class not found.");
    const cls = snap.data();
    const job = cls.jobs.find(j => j.id === jobId);
    if (!job) throw new Error("That job no longer exists.");
    before = { title: job.title, autoPromoteWeeks: job.autoPromoteWeeks || 0, tiers: (job.tiers || []).map(x => ({ id: x.id, name: x.name, wage: x.wage })) };
    // Same sanitizing as addJob — editing a job is the same write path and
    // shouldn't be a way to sneak back in what creating one blocks.
    job.title = sanitizeUserText(updates.title, 60);
    if (updates.tiers) {
      job.tiers = updates.tiers.map(tier => ({
        id: tier.id || uid("t"), name: sanitizeUserText(tier.name, 60) || "Tier 1",
        wage: Math.max(0, Number(tier.wage) || 0), description: sanitizeUserText(tier.description, 200)
      }));
    }
    job.autoPromoteWeeks = Math.max(0, Number(updates.autoPromoteWeeks) || 0);
    if (updates.logType !== undefined) { const c = cleanJobLog(updates.logType, updates.log); job.logType = c.type; job.log = c.log; }
    if (updates.studentLoanAmount !== undefined) job.studentLoanAmount = cleanJobStudentLoan(updates.studentLoanAmount);
    if (updates.maxStudents !== undefined) job.maxStudents = cleanJobMax(updates.maxStudents);
    t.update(classRef, { jobs: cls.jobs });
    after = { title: job.title, autoPromoteWeeks: job.autoPromoteWeeks, tiers: (job.tiers || []).map(x => ({ id: x.id, name: x.name, wage: x.wage })) };
  });
  if (before && after) {
    const holders = (await getClassStudents(classCode).catch(() => [])).filter(s => s && s.role !== "teacher" && s.jobId === jobId);
    const m = fmtMoney, out = [];
    holders.forEach(s => {
      const parts = [];
      if (after.title !== before.title) parts.push(`job renamed from ${before.title} to ${after.title}`);
      const myId = s.jobTierId || (before.tiers[0] && before.tiers[0].id);
      const oldT = before.tiers.find(x => x.id === myId), newT = after.tiers.find(x => x.id === myId);
      if (oldT && !newT) parts.push(`your tier (${oldT.name}) was removed`);
      else if (oldT && newT) {
        if (oldT.name !== newT.name) parts.push(`your tier is now called ${newT.name}`);
        if (Number(oldT.wage) !== Number(newT.wage)) parts.push(`your wage ${m(oldT.wage)} → ${m(newT.wage)}`);
      }
      if (after.autoPromoteWeeks !== before.autoPromoteWeeks) {
        parts.push(after.autoPromoteWeeks > 0 ? `you are now offered a promotion every ${after.autoPromoteWeeks} ${after.autoPromoteWeeks === 1 ? "week" : "weeks"}` : "automatic promotions were turned off");
      }
      if (!parts.length) return;
      const wageUp = oldT && newT && Number(newT.wage) > Number(oldT.wage), wageDown = oldT && newT && Number(newT.wage) < Number(oldT.wage);
      out.push({ to: s.username, icon: "briefcase", tone: wageUp ? "mint" : (wageDown ? "coral" : "gold"),
        title: `Your teacher changed your job: ${after.title}`, body: parts.join("; ") + ".", href: "jobs" });
    });
    await t29NotifyStudents(classCode, out);
  }
}
async function removeJob(classCode, jobId) {
  const classRef = classesCol().doc(classCode);
  let affectedStudents = [], removedTitle = "";
  await fdb.runTransaction(async (t) => {
    affectedStudents = []; removedTitle = "";
    const snap = await t.get(classRef);
    if (!snap.exists) return;
    const cls = snap.data();
    const removed = cls.jobs.find(j => j.id === jobId);
    cls.jobs = cls.jobs.filter(j => j.id !== jobId);
    cls.jobApplications = (cls.jobApplications || []).filter(a => a.jobId !== jobId);
    t.update(classRef, { jobs: cls.jobs, jobApplications: cls.jobApplications });
    affectedStudents = cls.students || [];
    removedTitle = removed ? removed.title : "";
  });
  // unassign anyone with this job (separate user docs)
  const students = await Promise.all(affectedStudents.map(getUser));
  const removed = await Promise.all(students.filter(s => s && s.jobId === jobId).map(async s => {
    const ref = usersCol().doc(s.username);
    return fdb.runTransaction(async tx => {
      const snapshot = await tx.get(ref);
      const current = snapshot.exists && snapshot.data();
      if (!current || current.classCode !== classCode || current.jobId !== jobId) return null;
      tx.update(ref, { jobId: null, jobTierId: null, jobTierSince: null, pendingPromotion: null });
      return s;
    });
  }));
  const lost = removed.filter(Boolean);
  if (lost.length) {
    await t29NotifyStudents(classCode, { to: lost.map(s => s.username), icon: "briefcase", tone: "coral",
      title: `Your teacher removed the job ${removedTitle || "you had"}`, body: "You don't have a job right now. Check the Jobs page to apply for another one.", href: "jobs" });
  }
}
async function assignJob(studentUser, jobId, classCode) {
  const ref = usersCol().doc(studentUser);
  const assigned = await fdb.runTransaction(async t => {
    const snap = await t.get(ref);
    if (!snap.exists) throw new Error("Student not found.");
    const stu = snap.data();
    if ((stu.jobId || null) === (jobId || null)) return null;
    const cc = classCode || stu.classCode;
    const classSnap = await t.get(classesCol().doc(cc));
    const cls = classSnap.data();
    if (!cls || stu.classCode !== cc) throw new Error("Class not found.");
    const jobs = cls.jobs || [];
    const job = jobs.find(j => j.id === jobId);
    if (jobId && !job?.tiers?.length) throw new Error("That job isn't open anymore.");
    if (job && jobStudentLoanRequired(job, stu)) {
      throw new Error("Ask the student to apply from Jobs so they can agree to the loan.");
    }
    if (job && await jobIsFullFor(cls, cc, job, studentUser)) throw new Error(jobFullMessage(job));
    const tierId = job?.tiers[0].id || null;
    t.update(ref, { jobId: jobId || null, jobTierId: tierId, jobTierSince: tierId ? nzDateKey() : null, pendingPromotion: null });
    return { cc, job, oldJob: jobs.find(j => j.id === stu.jobId) };
  });
  if (assigned) {
    const { cc, job, oldJob } = assigned;
    if (job) {
      const tier = job.tiers[0];
      await t29NotifyStudents(cc, { to: studentUser, icon: "briefcase", tone: "mint",
        title: `Your teacher gave you a job: ${job ? job.title : "a new job"}`,
        body: tier ? `You start as ${tier.name}, earning ${fmtMoney(tier.wage)} per pay.` : "Check the Jobs page for the details.", href: "jobs" });
    } else {
      await t29NotifyStudents(cc, { to: studentUser, icon: "briefcase", tone: "coral",
        title: "Your teacher took you off your job", body: oldJob ? `You no longer work as ${oldJob.title}.` : "You no longer have a job.", href: "jobs" });
    }
  }
}

/* ---------------- Approval settings (Jobs page) ----------------
   "auto": the student gets the job / side hustle straight away. "approval": it waits for the teacher.
   Nothing saved counts as "approval", which is how classes worked before this setting existed. */
function approvalModeFor(cls, kind) {
  const v = cls && (kind === "job" ? cls.jobApprovalMode : cls.sideHustleApprovalMode);
  return v === "auto" ? "auto" : "approval";
}
async function setApprovalModes(classCode, jobMode, hustleMode) {
  const ok = m => m === "auto" || m === "approval";
  if (!ok(jobMode) || !ok(hustleMode)) throw new Error("Choose auto-approve or teacher approval.");
  await classesCol().doc(classCode).update({ jobApprovalMode: jobMode, sideHustleApprovalMode: hustleMode });
}

/* ---------------- Job applications ---------------- */
async function approveApplication(classCode, appId) {
  const classRef = classesCol().doc(classCode);
  const approved = await fdb.runTransaction(async (t) => {
    const snap = await t.get(classRef);
    if (!snap.exists) return;
    const cls = snap.data();
    if (cls.archived || cls.cvDeletionPending) throw new Error("This class is no longer available for applications.");
    const app = (cls.jobApplications || []).find(a => a.id === appId);
    if (app?.status !== "pending") return;
    const job = (cls.jobs || []).find(j => j.id === app.jobId);
    const userRef = usersCol().doc(app.studentUser);
    const user = (await t.get(userRef)).data();
    if (!user || user.role !== "student" || user.classCode !== classCode || user.cvDeletionPending) throw new Error("The student is no longer in this class.");
    const full = !!job && await jobIsFullFor(cls, classCode, job, app.studentUser);
    const { update, loanEntry } = jobHire(cls, job, user, app.studentUser, app.studentLoanAmount || 0, full);
    app.status = "approved";
    if (loanEntry) _autoAppendTxns(cls, [loanEntry], t, classRef);
    t.update(classRef, { jobApplications: cls.jobApplications, ...(loanEntry ? { txns: cls.txns } : {}) });
    if (update) t.update(userRef, update);
    return { studentUser: app.studentUser, job, loanEntry };
  });
  if (approved) {
    const { studentUser, job, loanEntry } = approved;
    const tier = job.tiers[0];
    await t29NotifyStudents(classCode, { to: studentUser, icon: "briefcase", tone: "mint",
      title: `Your teacher approved your job application: ${job.title}`,
      body: `You start as ${tier.name}, earning ${fmtMoney(tier.wage)} per pay.` +
        (loanEntry ? ` Your ${fmtMoney(loanEntry.amount)} student loan is in Loans.` : ""), href: "jobs" });
  }
}
async function declineApplication(classCode, appId) {
  const classRef = classesCol().doc(classCode);
  let declined = null;
  await fdb.runTransaction(async (t) => {
    declined = null; // reset every attempt — this callback can be retried
    const snap = await t.get(classRef);
    if (!snap.exists) return;
    const cls = snap.data();
    const app = (cls.jobApplications || []).find(a => a.id === appId);
    if (app?.status !== "pending") return;
    app.status = "declined";
    t.update(classRef, { jobApplications: cls.jobApplications });
    declined = { user: app.studentUser, jobId: app.jobId, title: ((cls.jobs || []).find(j => j.id === app.jobId) || {}).title };
  });
  if (declined) {
    await t29NotifyStudents(classCode, { to: declined.user, icon: "briefcase", tone: "coral",
      title: `Your teacher declined your job application${declined.title ? `: ${declined.title}` : ""}`,
      body: "You can apply for a different job on the Jobs page.", href: "jobs" });
  }
}


/* ---------------- Job tier management ---------------- */

// Set a student to any specific tier within their current job.
// Promotes (higher index) → queues an OFFER the student must accept before
// it takes effect (see respondToPromotion below) — their tier/wage does not
// change yet. Demotes (lower index) → applied immediately, no consent needed.
async function setStudentJobTier(classCode, username, tierId) {
  const ref = usersCol().doc(username);
  const result = await fdb.runTransaction(async tx => {
    const [classSnap, userSnap] = await Promise.all([tx.get(classesCol().doc(classCode)), tx.get(ref)]);
    const student = userSnap.exists && userSnap.data();
    if (!classSnap.exists || !student || student.classCode !== classCode) return { ok: false, error: "Not found." };
    const job = (classSnap.data().jobs || []).find(j => j.id === student.jobId);
    if (!job?.tiers?.length) return { ok: false, error: "No job or tiers found." };
    const newIdx = job.tiers.findIndex(t => t.id === tierId);
    if (newIdx < 0) return { ok: false, error: "Tier not found." };
    const tier = job.tiers[newIdx];
    const curIdx = Math.max(0, job.tiers.findIndex(t => t.id === student.jobTierId));
    if (newIdx === curIdx) return { ok: true, tier, isPromotion: false, unchanged: true };
    if (newIdx > curIdx) {
      if (student.pendingPromotion) return { ok: false, error: "This student already has a pending promotion offer." };
      tx.update(ref, { pendingPromotion: { jobId: job.id, tierId, jobTitle: job.title, tierName: tier.name,
        description: tier.description || "", wage: tier.wage, date: nowStr() } });
      return { ok: true, tier, isPromotion: true, offered: true };
    }
    tx.update(ref, { jobTierId: tierId, jobTierSince: nzDateKey(), pendingPromotion: null });
    return { ok: true, tier, isPromotion: false, oldWage: job.tiers[curIdx].wage, jobTitle: job.title };
  });
  if (result.ok && !result.unchanged && !result.isPromotion) {
    await t29NotifyStudents(classCode, { to: username, icon: "briefcase", tone: "coral",
      title: `Your teacher moved you down to ${result.tier.name} (${result.jobTitle})`,
      body: `Your wage is now ${fmtMoney(result.tier.wage)} (was ${fmtMoney(result.oldWage)}).`, href: "jobs" });
  }
  return result;
}

// Auto-promotion background job. Runs on every page load alongside the other
// startup jobs. For each job with autoPromoteWeeks > 0, queues a promotion
// OFFER (does not apply it) for eligible students exactly one tier up.
// Skips students who already have an unresolved offer, so it won't pile
// on/overwrite one every time the page reloads while they're deciding.
// Uses per-student transactions for idempotency — safe against concurrent
// tab loads. Fast no-op when no jobs are configured for auto-promotion.
async function processJobPromotions(classCode) {
  // Putting a new offer on a student's doc is teacher-only in
  // firestore.rules (a student can only answer one), so from a student's
  // page every attempt here was refused — skip the reads and round trips.
  if (t29SessionStudent()) return 0;
  const cls = await getClass(classCode);
  if (!cls || cls.archived) return 0;
  const promotableJobs = (cls.jobs || []).filter(
    j => j.autoPromoteWeeks > 0 && j.tiers && j.tiers.length > 1
  );
  if (!promotableJobs.length) return 0;
  const students = await getClassStudents(classCode);
  const today = nzDateKey();
  let count = 0;
  for (const student of students) {
    if (!student.jobId || !student.jobTierSince) continue;
    if (student.pendingPromotion) continue; // already has an unresolved offer
    const job = promotableJobs.find(j => j.id === student.jobId);
    if (!job) continue;
    const curIdx = student.jobTierId ? job.tiers.findIndex(t => t.id === student.jobTierId) : 0;
    const effectiveIdx = curIdx === -1 ? 0 : curIdx;
    if (effectiveIdx >= job.tiers.length - 1) continue;
    const weeksSince = Math.floor(daysBetweenKeys(student.jobTierSince, today) / 7);
    if (weeksSince < Number(job.autoPromoteWeeks)) continue;
    let offered = false;
    try {
      const userRef = usersCol().doc(student.username);
      await fdb.runTransaction(async (t) => {
        offered = false; // reset every attempt: this callback can be retried
        const [snap, classSnap] = await Promise.all([t.get(userRef), t.get(classesCol().doc(classCode))]);
        if (!snap.exists || !classSnap.exists) return;
        const live = snap.data();
        const liveClass = classSnap.data();
        const job = (liveClass.jobs || []).find(j => j.id === student.jobId);
        if (liveClass.archived || !job?.tiers?.length || !(job.autoPromoteWeeks > 0)) return;
        if (live.classCode !== classCode || live.jobId !== job.id || !live.jobTierSince) return;
        if (live.pendingPromotion) return; // race guard
        const liveIdx = live.jobTierId ? job.tiers.findIndex(ti => ti.id === live.jobTierId) : 0;
        const liveEff = liveIdx === -1 ? 0 : liveIdx;
        if (liveEff >= job.tiers.length - 1) return;
        const liveWeeks = Math.floor(daysBetweenKeys(live.jobTierSince, today) / 7);
        if (liveWeeks < Number(job.autoPromoteWeeks)) return;
        const nextTier = job.tiers[liveEff + 1];
        offered = true;
        t.update(userRef, {
          pendingPromotion: {
            jobId: job.id, tierId: nextTier.id,
            jobTitle: job.title, tierName: nextTier.name, description: nextTier.description || "",
            wage: nextTier.wage, date: nowStr()
          }
        });
      });
    } catch (e) { offered = false; }
    if (offered) count++;
  }
  return count;
}

// Peek at a student's pending promotion offer. Does NOT clear it — the
// offer stays in place (and keeps showing) until the student explicitly
// accepts or declines via respondToPromotion. Call after startup jobs on
// student-facing pages.
// PERF FIX: this is the last of a chain of four checks that run
// back-to-back at the end of every page's init() — see the comment on
// checkWeeklyEventPopup in events-ui.js. Was an uncached getUser(); this
// student's own doc was almost certainly just fetched (and cached) by
// one of the three checks immediately before this one, so reuse it
// instead of paying for a fifth network round trip in the same chain.
async function checkPromotionNotification(username) {
  const user = await getUserCached(username);
  const promo = user && user.pendingPromotion;
  if (!promo) return null;
  // Older offers predate the description snapshot. Resolve their target tier
  // without changing the stored offer or preventing a response if offline.
  if (typeof promo.description === "string") return promo;
  try {
    const cls = await getClassCached(user.classCode);
    const job = ((cls && cls.jobs) || []).find(j => j.id === promo.jobId);
    const tier = job && (job.tiers || []).find(t => t.id === promo.tierId);
    return { ...promo, description: (tier && tier.description) || "" };
  } catch (e) {
    return { ...promo, description: "" };
  }
}

// Student responds to a pending promotion offer, whether it was queued
// automatically or offered manually by the teacher. Accepting applies the
// new tier; declining leaves them exactly where they are. Either way
// jobTierSince resets to today — for an accept that's just the normal start
// of the new tier's clock, and for a decline it pushes the next
// auto-promotion check out a full cycle instead of re-offering the very
// next time a page loads.
async function respondToPromotion(username, accept, displayed) {
  const ref = usersCol().doc(username);
  return fdb.runTransaction(async tx => {
    const snap = await tx.get(ref);
    const user = snap.exists && snap.data();
    const promo = user && user.pendingPromotion;
    if (!promo) return { ok: false, error: "This promotion offer has ended." };
    if (displayed && ["jobId", "tierId", "wage", "date", "tierName", "jobTitle"].some(key => displayed[key] !== promo[key])) {
      return { ok: false, error: "Your teacher changed the promotion offer. Review the new offer before responding." };
    }
    const update = { pendingPromotion: null };
    let accepted = false;
    if (user.jobId === promo.jobId) {
      if (accept) {
        const classSnap = await tx.get(classesCol().doc(user.classCode));
        const job = classSnap.exists && (classSnap.data().jobs || []).find(j => j.id === promo.jobId);
        accepted = !!job?.tiers?.some(t => t.id === promo.tierId);
        if (accepted) update.jobTierId = promo.tierId;
      }
      if (accepted || !accept) update.jobTierSince = nzDateKey();
    }
    tx.update(ref, update);
    return accept && !accepted ? { ok: false, error: "This promotion is no longer available." } : { ok: true, accepted, promo };
  });
}

// Teacher revokes an outstanding promotion offer before the student has
// responded to it. No side effects beyond removing the offer itself.
async function cancelPendingPromotion(username) {
  const ref = usersCol().doc(username);
  const withdrawn = await fdb.runTransaction(async tx => {
    const snap = await tx.get(ref);
    const user = snap.exists && snap.data();
    if (!user?.pendingPromotion) return null;
    tx.update(ref, { pendingPromotion: null });
    return { classCode: user.classCode, promo: user.pendingPromotion };
  });
  if (withdrawn) {
    const { classCode, promo } = withdrawn;
    await t29NotifyStudents(classCode, { to: username, icon: "briefcase", tone: "coral",
      title: "Your teacher withdrew your promotion offer",
      body: `The offer to become ${promo.tierName || "the next tier"}${promo.jobTitle ? ` (${promo.jobTitle})` : ""} is no longer available.`, href: "jobs" });
  }
  return { ok: true };
}

/* ===================== Transport ===================== */
const VEHICLE_TYPES = ["car", "truck", "bike"];
function normalizeVehicleType(t) {
  return VEHICLE_TYPES.includes(t) ? t : "car";
}
function transportAmount(raw) {
  const amount = Number(raw ?? 0), cents = Math.round(amount * 100);
  return amount >= 0 && Number.isSafeInteger(cents) ? cents / 100 : null;
}
function vehicleComfort(value, fallback = 0) {
  const comfort = Number(value);
  return Number.isFinite(comfort) && comfort > 0 ? Math.max(1, Math.min(5, Math.round(comfort))) : fallback;
}
function transportCashAfter(user, difference) {
  const cents = Math.round(Number(user.balance ?? 0) * 100) + Math.round(difference * 100);
  if (!Number.isSafeInteger(cents)) throw new Error("BAD_CASH");
  return cents / 100;
}
function vehicleSettings(v) {
  const name = String(v.name || "").trim();
  const price = transportAmount(v.price), drivePayout = transportAmount(v.drivePayout), weeklyExpense = transportAmount(v.weeklyExpense);
  const offset = Number(v.publicTransportOffsetPct ?? 0);
  const stockLimit = v.stockLimit == null || v.stockLimit === "" ? null : Number(v.stockLimit);
  if (!name || price === null || drivePayout === null || weeklyExpense === null || !(offset >= 0 && offset <= 100)
    || (stockLimit !== null && (!Number.isSafeInteger(stockLimit) || stockLimit < 0))) {
    throw new Error("Enter valid vehicle costs, stock, and a name before saving.");
  }
  return { name, price, comfort: vehicleComfort(v.comfort, 1), description: String(v.description || ""),
    type: normalizeVehicleType(v.type), drivePayout, weeklyExpense, publicTransportOffsetPct: offset, stockLimit };
}
function vehicleEditKey(v) {
  return JSON.stringify([v.name, v.price, v.comfort, v.description, v.type, v.drivePayout, v.weeklyExpense,
    v.publicTransportOffsetPct, v.stockLimit]);
}
async function addVehicle(classCode, v) {
  const classRef = classesCol().doc(classCode);
  const settings = vehicleSettings(v);
  await fdb.runTransaction(async (t) => {
    const snap = await t.get(classRef);
    const cls = withNewModuleDefaults(snap.exists ? snap.data() : null);
    if (!cls || cls.archived || cls.cvDeletionPending) throw new Error("This class is no longer available.");
    cls.vehicles.push({ id: uid("veh"), ...settings, owners: [] });
    t.update(classRef, { vehicles: cls.vehicles });
  });
}
async function removeVehicle(classCode, vehId, expectedOwners) {
  const classRef = classesCol().doc(classCode);
  let gone = null;
  await fdb.runTransaction(async (t) => {
    gone = null; // reset every attempt — this callback can be retried
    const snap = await t.get(classRef);
    const cls = withNewModuleDefaults(snap.exists ? snap.data() : null);
    if (!cls || cls.archived || cls.cvDeletionPending) throw new Error("This class is no longer available.");
    const target = cls.vehicles.find(v => v.id === vehId);
    if (!target) throw new Error("This vehicle is no longer listed.");
    const owners = (target.owners || []).slice();
    if (expectedOwners && JSON.stringify([...owners].sort()) !== JSON.stringify([...expectedOwners].sort())) {
      throw new Error("The owners changed. Review the vehicle before removing it.");
    }
    gone = { name: target.name, owners };
    cls.vehicles = cls.vehicles.filter(v => v.id !== vehId);
    t.update(classRef, { vehicles: cls.vehicles });
  });
  if (gone && gone.owners.length) {
    await t29NotifyStudents(classCode, { to: gone.owners, icon: "car", tone: "coral",
      title: `Your teacher removed the vehicle ${gone.name}`, body: "It is no longer in your belongings. Check with your teacher if you expected a refund.", href: "transport" });
  }
}
async function updateVehicle(classCode, vehId, updates, expected) {
  const classRef = classesCol().doc(classCode);
  const settings = vehicleSettings(updates);
  let before = null, after = null; // what the teacher changed, for the owners' notification
  await fdb.runTransaction(async (t) => {
    before = null; after = null; // reset every attempt — this callback can be retried
    const snap = await t.get(classRef);
    const cls = withNewModuleDefaults(snap.exists ? snap.data() : null);
    if (!cls || cls.archived || cls.cvDeletionPending) throw new Error("This class is no longer available.");
    const veh = cls.vehicles.find(v => v.id === vehId);
    if (!veh) throw new Error("This vehicle is no longer listed.");
    if (expected !== undefined && vehicleEditKey(veh) !== expected) throw new Error("This vehicle changed. Reopen it to review the latest settings.");
    before = { name: veh.name, price: veh.price, comfort: veh.comfort, drivePayout: veh.drivePayout || 0,
               weeklyExpense: veh.weeklyExpense || 0, offset: veh.publicTransportOffsetPct || 0, owners: (veh.owners || []).slice() };
    Object.assign(veh, settings);
    if (veh.price !== before.price) delete veh.preCrisisPrice;
    if (veh.weeklyExpense !== before.weeklyExpense) delete veh.preCrisisExpense;
    t.update(classRef, { vehicles: cls.vehicles });
    after = { name: veh.name, price: veh.price, comfort: veh.comfort, drivePayout: veh.drivePayout || 0,
              weeklyExpense: veh.weeklyExpense || 0, offset: veh.publicTransportOffsetPct || 0 };
  });
  if (before && after && before.owners.length) {
    const m = fmtMoney, parts = [];
    if (after.name !== before.name) parts.push(`renamed to ${after.name}`);
    if (Number(after.price) !== Number(before.price)) parts.push(`price ${m(before.price)} → ${m(after.price)}`);
    if (Number(after.comfort) !== Number(before.comfort)) parts.push(`comfort ${before.comfort} → ${after.comfort} stars`);
    if (after.weeklyExpense !== before.weeklyExpense) parts.push(`weekly running cost ${m(before.weeklyExpense)} → ${m(after.weeklyExpense)}`);
    if (after.drivePayout !== before.drivePayout) parts.push(`pay per drive ${m(before.drivePayout)} → ${m(after.drivePayout)}`);
    if (after.offset !== before.offset) parts.push(`public transport offset ${before.offset}% → ${after.offset}%`);
    if (parts.length) {
      await t29NotifyStudents(classCode, { to: before.owners, icon: "car", tone: "gold",
        title: `Your teacher changed your vehicle: ${before.name}`, body: parts.join("; ") + ".", href: "transport" });
    }
  }
}
async function buyVehicle(username, classCode, vehId, opts) {
  const userRef = usersCol().doc(username);
  const classRef = classesCol().doc(classCode);
  try {
    await fdb.runTransaction(async (t) => {
      const userSnap = await t.get(userRef);
      const classSnap = await t.get(classRef);
      if (!userSnap.exists || !classSnap.exists) throw new Error("NOT_FOUND");
      const user = userSnap.data();
      const cls = withNewModuleDefaults(classSnap.data());
      if (cls.archived || cls.cvDeletionPending || user.cvDeletionPending || (user.classCode && user.classCode !== classCode)) throw new Error("NOT_FOUND");
      const veh = cls.vehicles.find(v => v.id === vehId);
      if (!veh) throw new Error("NOT_FOUND");
      if (opts?.expectedVehicle !== undefined && opts.expectedVehicle !== vehicleEditKey(veh)) throw new Error("QUOTE_CHANGED");
      veh.owners = veh.owners || [];
      if (veh.owners.includes(username)) throw new Error("ALREADY_OWN");
      if (veh.stockLimit !== null && veh.stockLimit !== undefined && veh.owners.length >= veh.stockLimit) throw new Error("SOLD_OUT");
      const isTeacher = user.role === "teacher";
      if (normalizeVehicleType(veh.type) === "truck") {
        if (!isTeacher && !user.truckLicence) throw new Error("NO_LICENCE");
        // Max one truck per student — check every vehicle in the class,
        // not just this listing, since a student could otherwise own a
        // truck from one listing and try to buy a different truck too.
        const alreadyOwnsTruck = !isTeacher && cls.vehicles.some(v2 =>
          normalizeVehicleType(v2.type) === "truck" && (v2.owners || []).includes(username));
        if (alreadyOwnsTruck) throw new Error("TRUCK_LIMIT");
      }
      const lifeVid = isTeacher ? "" : ((opts && opts.lifeVoucherId) || "");
      if (lifeVid && !lifeFindVoucher(user, "transport", lifeVid)) throw new Error("LIFEV");
      const price = transportAmount(veh.price);
      if (price === null) throw new Error("BAD_CASH");
      const discountedVehPrice = applyLifeDiscount(user, "transport", price, lifeVid);
      const { total: taxedPrice, taxAmount: tax } = applyTaxToExpense(cls, "transport", discountedVehPrice);
      if (transportAmount(taxedPrice) === null) throw new Error("BAD_CASH");
      if (opts?.expectedAmount !== undefined && opts.expectedAmount !== taxedPrice) throw new Error("QUOTE_CHANGED");
      if (lifeVid) lifeConsumeVoucher(user, "transport", lifeVid);
      const payRes = isTeacher ? { card: 0, cash: taxedPrice } : cardPayInTxn(user, cls, taxedPrice, opts, true);
      veh.owners.push(username);
      const entries = purchaseTxnParts(username, payRes, "Transport", { type: "vehicle-buy",
        note: `Bought: ${veh.name}` + (tax > 0 ? ` (incl. ${fmtMoney(tax)} tax)` : "") }).map(buildLedgerEntry);
      if (!isTeacher) t.update(userRef, { balance: transportCashAfter(user, -payRes.cash),
        ...(payRes.card > 0 ? { creditCard: user.creditCard } : {}), ...(lifeVid ? { lifeVoucherUsed: user.lifeVoucherUsed } : {}),
        ...reportFieldsForLedger(user, username, cls.txns, entries) });
      t.update(classRef, { vehicles: cls.vehicles, txns: appendBudgetLedger(t, classRef, cls, entries) });
    });
  } catch (e) {
    { const cm = cardPayError(e); if (cm) return { ok: false, error: cm }; }
    if (e.message === "ALREADY_OWN") return { ok: false, error: "You already own this vehicle." };
    if (e.message === "BROKE") return { ok: false, error: "You don't have enough money for that." };
    if (e.message === "SOLD_OUT") return { ok: false, error: "This vehicle is sold out." };
    if (e.message === "NO_LICENCE") return { ok: false, error: "You need a truck licence before buying this vehicle." };
    if (e.message === "TRUCK_LIMIT") return { ok: false, error: "You can only own one truck at a time." };
    if (e.message === "LIFEV") return { ok: false, error: "That life voucher isn't available any more (already used this week?). Pick another or none." };
    if (e.message === "QUOTE_CHANGED") return { ok: false, stale: true, error: "The vehicle or total changed. Review the updated offer before buying." };
    if (e.message === "BAD_CASH") return { ok: false, error: "This vehicle's total or your balance could not be verified." };
    return { ok: false, error: "Something went wrong. Please try again." };
  }
  return { ok: true };
}
// Returns { ok } (ok: false with an error when a student's own sale is
// blocked by a waiting big event — see pendingBigEventFor).
async function sellVehicle(classCode, vehId, username, rate, expected) {
  const classRef = classesCol().doc(classCode);
  try {
    return await fdb.runTransaction(async (t) => {
      const snap = await t.get(classRef);
      const cls = withNewModuleDefaults(snap.exists ? snap.data() : null);
      if (!cls || cls.archived || cls.cvDeletionPending) return { ok: false, error: "This class is no longer available." };
      const veh = cls?.vehicles.find(v => v.id === vehId);
      if (!(veh?.owners || []).includes(username)) return { ok: false, error: "This vehicle is no longer owned by that student." };
      if (t29SessionStudent() === username && pendingBigEventFor(cls, username, "vehicle", vehId))
        return { ok: false, error: BIG_EVENT_BLOCK_MESSAGE };
      const ownerRef = usersCol().doc(username);
      const ownerSnap = await t.get(ownerRef);
      if (!ownerSnap.exists) return { ok: false, error: "The vehicle owner's account could not be found." };
      const ownerData = ownerSnap.data();
      if (ownerData.cvDeletionPending || (ownerData.classCode && ownerData.classCode !== classCode)) return { ok: false, error: "The vehicle owner is no longer in this class." };
      const effectiveRate = rate ?? cls.sellBackRates[normalizeVehicleType(veh.type)] ?? 0.85;
      const price = transportAmount(veh.price);
      const payout = price === null ? null : transportAmount(price * effectiveRate);
      if (payout === null || !(effectiveRate >= 0 && effectiveRate <= 1)) return { ok: false, error: "This vehicle's refund is invalid." };
      if (expected && (expected.price !== price || expected.payout !== payout)) {
        return { ok: false, stale: true, error: "The confirmed refund changed. Review the updated amount before selling." };
      }
      const entry = buildLedgerEntry({ type: "vehicle-sell", to: username, amount: payout, note: `Sold back: ${veh.name}` });
      veh.owners = veh.owners.filter(o => o !== username);
      if (ownerData.role !== "teacher" || payout > 0) {
        t.update(ownerRef, { balance: transportCashAfter(ownerData, payout),
          ...reportFieldsForLedger(ownerData, username, cls.txns, [entry]) });
      }
      t.update(classRef, { vehicles: cls.vehicles, txns: appendBudgetLedger(t, classRef, cls, [entry]) });
      return { ok: true, name: veh.name, payout };
    });
  } catch (e) {
    return { ok: false, error: "The sale could not be saved. Check your vehicle and try again." };
  }
}

// Teacher-set price/description for the class-wide truck licence. Students
// must hold this licence (see buyTruckLicence) before they're allowed to
// buy any vehicle of type "truck" — see the NO_LICENCE check in buyVehicle.
async function setTruckLicenceConfig(classCode, price, description) {
  price = transportAmount(price);
  if (price === null) throw new Error("Enter a valid licence cost.");
  const clean = { price, description: description || "" };
  await classesCol().doc(classCode).update({ truckLicence: clean });
  return clean;
}
async function buyTruckLicence(username, classCode, opts) {
  const userRef = usersCol().doc(username);
  const classRef = classesCol().doc(classCode);
  try {
    await fdb.runTransaction(async (t) => {
      const userSnap = await t.get(userRef);
      const classSnap = await t.get(classRef);
      if (!userSnap.exists || !classSnap.exists) throw new Error("NOT_FOUND");
      const user = userSnap.data();
      const cls = withNewModuleDefaults(classSnap.data());
      if (cls.archived || cls.cvDeletionPending || user.cvDeletionPending || (user.classCode && user.classCode !== classCode)) throw new Error("NOT_FOUND");
      if (user.truckLicence) throw new Error("ALREADY");
      const price = transportAmount(cls.truckLicence.price);
      if (price === null) throw new Error("BAD_CASH");
      if (opts?.expectedAmount !== undefined && opts.expectedAmount !== price) throw new Error("QUOTE_CHANGED");
      const isTeacher = user.role === "teacher";
      const payRes = isTeacher ? { card: 0, cash: price } : cardPayInTxn(user, cls, price, opts, true);
      const entries = purchaseTxnParts(username, payRes, "Transport", { type: "truck-licence-buy", note: "Bought truck licence" }).map(buildLedgerEntry);
      const update = { truckLicence: true };
      if (!isTeacher) {
        update.balance = transportCashAfter(user, -payRes.cash);
        if (payRes.card > 0) update.creditCard = user.creditCard;
        Object.assign(update, reportFieldsForLedger(user, username, cls.txns, entries));
      }
      t.update(userRef, update);
      t.update(classRef, { txns: appendBudgetLedger(t, classRef, cls, entries) });
    });
  } catch (e) {
    { const cm = cardPayError(e); if (cm) return { ok: false, error: cm }; }
    if (e.message === "ALREADY") return { ok: false, error: "You already have a truck licence." };
    if (e.message === "BROKE") return { ok: false, error: "You don't have enough money for that." };
    if (e.message === "QUOTE_CHANGED") return { ok: false, stale: true, error: "The licence cost changed. Review the new total before buying." };
    if (e.message === "BAD_CASH") return { ok: false, error: "The licence cost or your balance could not be verified." };
    return { ok: false, error: "Something went wrong. Please try again." };
  }
  return { ok: true };
}
// Teacher control to revoke a student's truck licence (e.g. from the
// profile panel) — no refund, mirrors the manual nature of repossession.
async function revokeTruckLicence(username) {
  const stu = await getUser(username).catch(() => null);
  await usersCol().doc(username).update({ truckLicence: false });
  if (stu && stu.classCode && stu.truckLicence) {
    await t29NotifyStudents(stu.classCode, { to: username, icon: "car", tone: "coral",
      title: "Your teacher took away your truck licence", body: "You can't drive trucks until you get a licence again.", href: "transport" });
  }
  return true;
}

// Teacher-set percentage (per vehicle category) a student gets back when
// selling their own vehicle via sellMine — see the fallback in sellVehicle
// above. Forced repossessions (forceSell/profileRemoveVehicle) always pass
// their own explicit rate and are unaffected by this.
async function setSellBackRates(classCode, rates) {
  const clean = {};
  VEHICLE_TYPES.forEach(type => {
    let pct = Number(rates[type]);
    if (isNaN(pct)) pct = 85;
    pct = Math.max(0, Math.min(100, pct));
    clean[type] = Math.round(pct) / 100;
  });
  const oldCls = await getClass(classCode).catch(() => null);
  const oldRates = (oldCls && oldCls.sellBackRates) || {};
  await classesCol().doc(classCode).update({ sellBackRates: clean });
  const out = [];
  VEHICLE_TYPES.forEach(type => {
    const was = oldRates[type] !== undefined ? oldRates[type] : 0.85;
    if (Math.round(was * 100) === Math.round(clean[type] * 100)) return;
    const owners = [];
    ((oldCls && oldCls.vehicles) || []).filter(v => normalizeVehicleType(v.type) === type).forEach(v => (v.owners || []).forEach(u => owners.push(u)));
    out.push({ to: owners, icon: "car", tone: clean[type] > was ? "mint" : "coral",
      title: `Your teacher changed the sell-back rate for ${type === "bike" ? "bikes" : type + "s"}`,
      body: `Selling one back now returns ${Math.round(clean[type] * 100)}% of its price (was ${Math.round(was * 100)}%).`, href: "transport" });
  });
  await t29NotifyStudents(classCode, out);
  return clean;
}

// Owning a truck works like a side hustle a student already qualifies for:
// no fixed check-in hour, no teacher approval — the truck they own can be
// "driven" once per calendar day (NZ time) for the flat amount the teacher
// set on that specific truck (veh.drivePayout). Tracked per-vehicle on the
// user doc (truckCheckins: { [vehId]: dateKey }) even though a student can
// only own one truck at a time (see TRUCK_LIMIT in buyVehicle) — keeps this
// resilient if that cap is ever relaxed, and survives selling one truck and
// buying a different one without carrying over a stale check-in.
async function checkinTruckDrive(username, classCode, vehId) {
  if (await isModuleLockedForStudent(username, classCode, "transport")) {
    return { ok: false, error: await moduleLockedError(username, classCode, "transport", "Transport") };
  }
  const userRef = usersCol().doc(username);
  const classRef = classesCol().doc(classCode);
  try {
    return await fdb.runTransaction(async (t) => {
      const userSnap = await t.get(userRef);
      const classSnap = await t.get(classRef);
      if (!userSnap.exists || !classSnap.exists) throw new Error("GONE");
      const user = userSnap.data();
      const cls = withNewModuleDefaults(classSnap.data());
      if (cls.archived || cls.cvDeletionPending || user.cvDeletionPending || (user.classCode && user.classCode !== classCode)) throw new Error("GONE");
      if (user.role !== "teacher" && !user.truckLicence) throw new Error("NO_LICENCE");
      const veh = cls.vehicles.find(v => v.id === vehId);
      if (!veh) throw new Error("NOT_FOUND");
      if (normalizeVehicleType(veh.type) !== "truck") throw new Error("NOT_TRUCK");
      if (!(veh.owners || []).includes(username)) throw new Error("NOT_OWNER");

      const todayKey = nzDateKey();
      const checkins = user.truckCheckins || {};
      if (checkins[vehId] === todayKey) throw new Error("ALREADY");

      const amount = transportAmount(veh.drivePayout);
      if (amount === null) throw new Error("BAD_PAYOUT");
      const newBal = transportCashAfter(user, amount);
      const update = {
        balance: newBal,
        [`truckCheckins.${vehId}`]: todayKey
      };
      if (!t29SvActive()) {
        const receipt = buildLedgerEntry({ type: "truck-drive", to: username, amount, note: `Drove truck: ${veh.name}` });
        Object.assign(update, reportFieldsForLedger(user, username, cls.txns || [], [receipt]));
        t.update(classRef, { txns: appendBudgetLedger(t, classRef, cls, [receipt]) });
      }
      t.update(userRef, update);
      return { ok: true, amount };
    });
  } catch (e) {
    if (e.message === "NOT_FOUND" || e.message === "NOT_OWNER") return { ok: false, error: "You don't own that truck." };
    if (e.message === "NOT_TRUCK") return { ok: false, error: "That vehicle isn't a truck." };
    if (e.message === "NO_LICENCE") return { ok: false, error: "You need a truck licence before driving." };
    if (e.message === "ALREADY") return { ok: false, error: "You've already driven this truck today." };
    return { ok: false, error: "Something went wrong. Please try again." };
  }
}

/* ===================== Weekly transport expenses =====================
   Every student owes a weekly transport cost even if they own nothing —
   the class-wide public transport fee (setPublicTransportFee) — payable
   once a week via payTransportExpenses. Owning a vehicle adds that
   vehicle's own weeklyExpense on top, but also knocks a percentage of its
   own publicTransportOffsetPct off the public transport fee (floored at
   $0), modelling "owning a car means you don't need the bus as much". A
   student can own several vehicles, but — matching the existing
   "comfort doesn't stack" rule for lifestyle scoring — only their
   comfiest owned vehicle's weeklyExpense/publicTransportOffsetPct count.

   On top of that flat fee, a teacher can also set a different public
   transport fee for students currently holding a specific Life-module
   life event (see setPublicTransportFeeOverrides/currentLifeTransportFee
   below) — e.g. "Moved to the city" could carry its own, higher fee than
   the class default. Still entirely teacher-set, just per life event
   instead of one single number. A student with no matching life event
   (or in a class that's never touched this) just pays the flat fee,
   exactly as before this existed. */

// Save the weekly fee and due day together so a payment sees one policy.
async function setTransportSettings(classCode, amount, description, day) {
  amount = transportAmount(amount);
  if (amount === null || !DAY_NAMES.includes(day)) throw new Error("Enter a valid fare and select a payment day.");
  const clean = { amount, description: (description || "").trim() };
  const ref = classesCol().doc(classCode);
  const before = await fdb.runTransaction(async t => {
    const cls = (await t.get(ref)).data();
    if (!cls || cls.archived || cls.cvDeletionPending) throw new Error("This class is no longer available.");
    t.update(ref, { publicTransportFee: clean, transportDay: day });
    return { amount: transportAmount(cls.publicTransportFee?.amount) || 0, day: transportDueDay(cls) };
  });
  const notices = [];
  if (before.amount !== amount) notices.push({ to: "all", icon: "car", tone: amount > before.amount ? "coral" : "mint",
    title: "Your teacher changed the weekly public transport fee",
    body: `It is now ${fmtMoney(amount)} a week (was ${fmtMoney(before.amount)}).`, href: "transport" });
  if (before.day !== day) notices.push({ to: "all", icon: "car", tone: "gold",
    title: "Your teacher changed the transport payment day", body: `Transport expenses are now paid on ${day} (was ${before.day}).`, href: "transport" });
  await t29NotifyStudents(classCode, notices);
  return clean;
}
// Update only the edited rows. An unavailable or changed row needs review;
// settings made in another tab for other events remain intact.
async function setPublicTransportFeeOverrides(classCode, changes) {
  const ref = classesCol().doc(classCode);
  const { clean, ids, flat } = await fdb.runTransaction(async t => {
    const cls = (await t.get(ref)).data();
    if (!cls || cls.archived || cls.cvDeletionPending) throw new Error("This class is no longer available.");
    const active = new Set((cls.lifeItems || []).map(item => item.id));
    const prior = cls.publicTransportFeeOverrides || {};
    const clean = Object.fromEntries(Object.entries(prior).filter(([id]) => active.has(id)));
    for (const [id, change] of Object.entries(changes)) {
      if (!active.has(id) || String(prior[id] ?? "") !== change.expected) {
        throw new Error("A life event's fare or availability changed. Reload to review the latest settings.");
      }
      if (change.amount === "") delete clean[id];
      else {
        const amount = transportAmount(change.amount);
        if (amount === null) throw new Error("Enter valid fares for the edited life events.");
        clean[id] = amount;
      }
    }
    const ids = [...new Set([...Object.keys(prior), ...Object.keys(clean)])].filter(id => prior[id] !== clean[id]);
    if (ids.length) t.update(ref, { publicTransportFeeOverrides: clean });
    return { clean, ids, flat: transportAmount(cls.publicTransportFee?.amount) || 0 };
  });
  if (ids.length) {
    try {
      const affected = await t29StudentsWhere(classCode, s => (s.lifeItems || []).some(it => ids.includes(it.templateId)));
      await t29NotifyStudents(classCode, { to: affected, icon: "car", tone: "gold",
        title: "Your teacher changed your public transport fee",
        body: `The fee that goes with one of your life events was changed${flat ? ` (the usual fee is ${fmtMoney(flat)} a week)` : ""}. Check the Transport page for what you owe.`, href: "transport" });
    } catch (error) { console.warn("Could not send transport fee notices", error); }
  }
  return clean;
}
// Which of a student's currently-held life events (if any) carries a
// teacher-set override for the public transport fee. Matched by
// templateId — the id of the *template* the life item was granted from
// (see grantLifeItem) — so it keeps applying even if the teacher later
// tweaks the template's name or other benefits. A student's life keeps
// moving forward, so when more than one held life event has an override,
// the most recently granted one wins rather than combining — this models
// a student's *current* circumstances, not every life event they've ever
// been granted. Returns null (meaning: fall back to the flat
// cls.publicTransportFee) if nothing they hold has an override configured,
// including for a user with no lifeItems at all (e.g. a teacher).
function currentLifeTransportFee(cls, user) {
  const overrides = cls.publicTransportFeeOverrides || {};
  // grantedAt is only a date, so two granted on the same day are told
  // apart by their place in the list (grantLifeItem adds to the end).
  const eligible = ((user && user.lifeItems) || [])
    .map((it, i) => ({ it, i }))
    .filter(x => x.it?.templateId && Object.hasOwn(overrides, x.it.templateId))
    .sort((a, b) => String(b.it.grantedAt || "").localeCompare(String(a.it.grantedAt || "")) || b.i - a.i);
  if (!eligible.length) return null;
  const chosen = eligible[0].it;
  return { amount: Math.max(0, Number(overrides[chosen.templateId]) || 0), name: chosen.name };
}
// A student's comfiest owned vehicle — the only one whose weeklyExpense
// and publicTransportOffsetPct count if they own more than one (see header
// comment above). Returns null if they own nothing.
function comfiestOwnedVehicle(vehicles, username) {
  return (vehicles || []).filter(v => (v?.owners || []).includes(username))
    .reduce((best, v) => (!best || (Number(v.comfort) || 0) > (Number(best.comfort) || 0)) ? v : best, null);
}

// The full breakdown of what a student owes this week — used both to
// display the amount ahead of time (transport.js) and to actually charge
// it (payTransportExpenses below), so the number shown is never different
// from the number they get charged. Takes the student's full user doc
// (not just their username) since a life-event fee override (see
// currentLifeTransportFee) needs to read their lifeItems.
function transportWeeklyAmount(cls, user) {
  const username = user.username;
  const vehicle = comfiestOwnedVehicle(cls.vehicles, username);
  const vehicleExpense = vehicle ? Math.max(0, Number(vehicle.weeklyExpense) || 0) : 0;
  const lifeFee = currentLifeTransportFee(cls, user);
  const publicFeeBase = lifeFee ? lifeFee.amount : Math.max(0, Number((cls.publicTransportFee || {}).amount) || 0);
  const publicFeeOffsetPct = vehicle ? Math.max(0, Math.min(100, Number(vehicle.publicTransportOffsetPct) || 0)) : 0;
  const publicFeeOffset = Math.round(publicFeeBase * (publicFeeOffsetPct / 100) * 100) / 100;
  const publicFeeDue = Math.max(0, Math.round((publicFeeBase - publicFeeOffset) * 100) / 100);
  const total = Math.round((vehicleExpense + publicFeeDue) * 100) / 100;
  return { vehicle, vehicleExpense, publicFeeBase, publicFeeOffsetPct, publicFeeOffset, publicFeeDue, total, lifeFeeName: lifeFee ? lifeFee.name : null };
}

// Which ISO week the most recently-passed transport due day falls in —
// same logic as lastMortgageDueWeekKey, just keyed off cls.transportDay.
function transportDueDay(cls) {
  return DAY_NAMES.includes(cls.transportDay) ? cls.transportDay : "Fri";
}
function lastTransportDueDateKey(cls, now = trustedNow()) {
  const isoIdx = day => (DAY_NAMES.indexOf(day) + 6) % 7;
  const dueIdx = isoIdx(transportDueDay(cls));
  const todayIdx = isoIdx(nzDayName(now));
  let daysSinceDue = todayIdx - dueIdx;
  if (daysSinceDue <= 0) daysSinceDue += 7;
  return dateKeyPlusDays(nzDateKey(now), -daysSinceDue);
}
function lastTransportDueWeekKey(cls, now = trustedNow()) {
  return isoWeekKey(new Date(dateKeyToUTC(lastTransportDueDateKey(cls, now))));
}

// The ISO week key of this student's currently-unpaid transport cycle, or
// null if there isn't one — mirrors overdueMortgageWeekKey. There's no
// "first week is free" exemption here (unlike a mortgage's purchase week):
// the public transport fee applies to every student whether or not they
// own a vehicle, but never for a due day before they joined the class.
function overdueTransportWeekKey(user, cls) {
  const now = trustedNow(), weekKey = isoWeekKey(now);
  if ((user.transportLastWeekPaid || null) === weekKey) return null; // already paid this week
  // Nothing to pay (no fee set, or it's fully offset by their vehicle)
  // means nothing can be overdue — a $0 week is only left unmarked because
  // the student didn't open Transport on the due day to settle it.
  if (!(transportWeeklyAmount(cls, user).total > 0)) return null;
  const startTimes = [cls.createdAt, user.joinedAt];
  // Older accounts have no joinedAt. A retained welcome record still
  // identifies their start; a restart also starts a fresh billing period.
  (cls.txns || []).forEach(t => {
    if (t?.type === "welcome" && t.to === user.username) startTimes.push(t.ts);
  });
  const starts = startTimes.filter(t => Number.isFinite(t) && t > 0);
  if (starts.length && lastTransportDueDateKey(cls, now) < nzDateKey(new Date(Math.max(...starts)))) return null;
  const lastDueWeekKey = lastTransportDueWeekKey(cls, now);
  if (lastDueWeekKey === weekKey) return weekKey; // this week's due day already passed
  if ((user.transportLastWeekPaid || null) === lastDueWeekKey) return null; // that earlier cycle was paid
  return lastDueWeekKey; // an earlier due day passed without payment and hasn't been caught up since
}
// Whether a student currently has a missed weekly transport payment. Used
// to show a red "payment overdue" warning on the teacher's student profile
// popup, alongside a button to waive it (see resolveTransportOverdue).
// Purely a read of already-loaded data — doesn't touch the database.
function isTransportPaymentOverdue(user, cls) {
  return overdueTransportWeekKey(user, cls) !== null;
}

// Student-initiated weekly payment — only works on the class's transportDay
// (teacher-set), once per ISO week. An unaffordable payment is simply
// refused (BROKE); nothing is part-paid and nothing accumulates as debt,
// since only the student can trigger a charge in the first place. If a due
// day is missed entirely, the week is just skipped over (see
// overdueTransportWeekKey) and flagged for the teacher, rather than being
// charged retroactively — the teacher can only waive it, never force-collect
// it, matching how mortgage overdue works.
async function payTransportExpenses(username, classCode, opts) {
  const userRef = usersCol().doc(username);
  const classRef = classesCol().doc(classCode);
  let breakdown;
  try {
    breakdown = await fdb.runTransaction(async (t) => {
      const userSnap = await t.get(userRef);
      const classSnap = await t.get(classRef);
      if (!userSnap.exists || !classSnap.exists) throw new Error("NOT_FOUND");
      const user = userSnap.data();
      const cls = withNewModuleDefaults(classSnap.data());
      if (cls.archived || cls.cvDeletionPending || user.cvDeletionPending || (user.classCode && user.classCode !== classCode)) throw new Error("NOT_FOUND");
      const now = trustedNow(), weekKey = isoWeekKey(now);
      if (opts?.expectedWeek !== undefined && opts.expectedWeek !== weekKey) throw new Error("AMOUNT_CHANGED");
      if (transportDueDay(cls) !== nzDayName(now)) throw new Error("WRONG_DAY");
      if ((user.transportLastWeekPaid || null) === weekKey) throw new Error("ALREADY_PAID");
      const breakdown = transportWeeklyAmount(cls, Object.assign({ username }, user));
      const amt = breakdown.total;
      if (transportAmount(amt) === null) throw new Error("BAD_CASH");
      if (opts?.zeroOnly && amt !== 0) throw new Error("AMOUNT_CHANGED");
      if (opts?.expectedAmount !== undefined && opts.expectedAmount !== amt) throw new Error("AMOUNT_CHANGED");
      const update = { transportLastWeekPaid: weekKey };
      if (amt > 0) {
        const payRes = cardPayInTxn(user, cls, amt, opts, true);
        update.balance = transportCashAfter(user, -payRes.cash);
        if (payRes.card > 0) update.creditCard = user.creditCard;
        if (!t29SvActive()) {
          const parts = [];
          if (breakdown.vehicleExpense > 0) parts.push(`${fmtMoney(breakdown.vehicleExpense)} vehicle upkeep`);
          if (breakdown.publicFeeDue > 0) parts.push(`${fmtMoney(breakdown.publicFeeDue)} public transport`);
          const entries = purchaseTxnParts(username, payRes, "Transport", { type: "transport-expense",
            scheduled: true, note: `Weekly transport expenses (${parts.join(" + ") || "none"})` }).map(buildLedgerEntry);
          Object.assign(update, reportFieldsForLedger(user, username, cls.txns, entries));
          t.update(classRef, { txns: appendBudgetLedger(t, classRef, cls, entries) });
        }
      }
      t.update(userRef, update);
      return breakdown;
    });
  } catch (e) {
    { const cm = cardPayError(e); if (cm) return { ok: false, error: cm }; }
    if (e.message === "WRONG_DAY") return { ok: false, error: "Transport expenses can only be paid on their due day." };
    if (e.message === "ALREADY_PAID") return { ok: false, error: "You've already paid this week." };
    if (e.message === "BROKE") return { ok: false, error: "You don't have enough cash for this week's transport expenses." };
    if (e.message === "BAD_CASH") return { ok: false, error: "This week's transport total or your balance could not be verified." };
    if (e.message === "AMOUNT_CHANGED") return { ok: false, stale: true, error: "The transport bill or week changed. Review the updated amount before paying." };
    return { ok: false, error: "Something went wrong. Please try again." };
  }
  return { ok: true, amount: breakdown.total, breakdown };
}

// Teacher-only: clear a student's currently-missed transport payment
// without taking any money from them — mirrors resolveMortgageOverdue.
// Refuses if there's nothing actually overdue, so it can't be used to
// pre-pay ahead of schedule.
async function resolveTransportOverdue(classCode, username) {
  const userRef = usersCol().doc(username);
  const classRef = classesCol().doc(classCode);
  let resolved = false;
  try {
    await fdb.runTransaction(async (t) => {
      const userSnap = await t.get(userRef);
      const classSnap = await t.get(classRef);
      if (!userSnap.exists || !classSnap.exists) throw new Error("NOT_FOUND");
      const user = Object.assign({ username }, userSnap.data());
      const cls = withNewModuleDefaults(classSnap.data());
      if (cls.archived || cls.cvDeletionPending || user.cvDeletionPending || (user.classCode && user.classCode !== classCode)) throw new Error("NOT_FOUND");
      const overdueWeekKey = overdueTransportWeekKey(user, cls);
      if (!overdueWeekKey) throw new Error("NOT_OVERDUE");
      resolved = true;
      t.update(userRef, { transportLastWeekPaid: overdueWeekKey });
    });
  } catch (e) {
    if (e.message === "NOT_OVERDUE") return { ok: false, error: "This student doesn't have an overdue transport payment." };
    return { ok: false, error: "Something went wrong. Please try again." };
  }
  if (resolved) {
    await t29NotifyStudents(classCode, { to: username, icon: "car", tone: "mint",
      title: "Your teacher cleared your overdue transport payment", body: "No money was taken from you for that payment.", href: "transport" });
  }
  return { ok: resolved };
}

/* ===================== Insurance ===================== */
// What can happen in a property or transport event. Every event made after
// this existed says which one it is ("incident"), and each insurance type
// below only covers the ones its description says. Events from before this
// have no incident and work exactly as they always did. `label` is what the
// teacher picks from, `you` is how it's put to the student.
const INSURANCE_INCIDENTS = {
  transport: [
    { key: "third-party", label: "Someone else's property was damaged", short: "damage to someone else's property", you: "You damaged someone else's property" },
    { key: "fire", label: "Fire", short: "fire", you: "Fire" },
    { key: "theft", label: "Theft", short: "theft", you: "Theft" },
    { key: "accident", label: "Accident (damage to their own vehicle)", short: "accidents", you: "Accident (damage to your own vehicle)" },
    { key: "vandalism", label: "Vandalism", short: "vandalism", you: "Vandalism" },
    { key: "storm", label: "Storm or flood", short: "storms and floods", you: "Storm or flood" }
  ],
  property: [
    { key: "contents", label: "Contents only (the things inside the home)", short: "contents only", you: "The things inside your home were damaged" },
    { key: "house", label: "The house only", short: "the house itself", you: "Your house was damaged" },
    { key: "both", label: "The house and its contents", short: "the house and contents", you: "Your house and everything in it were damaged" }
  ]
};
const ALL_TRANSPORT_INCIDENTS = INSURANCE_INCIDENTS.transport.map(i => i.key);

// The kinds of property and transport insurance a plan can be. Each plan of
// that coverage is one of these types, and an event (big or weekly) can
// list which types cover it and how much each one pays out — see
// insuranceClaimOptions below. Jobs and General plans have no types.
//   covers   — the incidents this type can be claimed for
//   vehicles — "cars": cars and bikes only; "trucks": trucks only
//   writeOff — Indemnity: when the house itself is damaged it pays the
//              house's full market price and the insurer takes the house
const INSURANCE_TYPES = {
  transport: [
    { key: "comprehensive", label: "Comprehensive Insurance", covers: ALL_TRANSPORT_INCIDENTS, vehicles: "cars",
      coversText: "Covers accidents, fire, theft, vandalism, storms, floods and damage to other people's property. Cars and bikes only." },
    { key: "third-party", label: "Third-Party Only", covers: ["third-party"], vehicles: "cars",
      coversText: "Covers damage you cause to other people's property only, not your own vehicle, so if a big event damages yours too, you still lose it. Cars and bikes only." },
    { key: "tpft", label: "Third-Party, Fire, and Theft", covers: ["third-party", "fire", "theft"], vehicles: "cars",
      coversText: "Covers damage to other people's property, plus fire and theft. Not accidents, vandalism or storms, if a big event damages your own vehicle one of those ways, you still lose it. Cars and bikes only." },
    { key: "truck", label: "Truck Insurance", covers: ALL_TRANSPORT_INCIDENTS, vehicles: "trucks",
      coversText: "Covers anything that happens to your truck. Trucks only." }
  ],
  property: [
    { key: "contents", label: "Contents Insurance", covers: ["contents", "both"],
      coversText: "Covers the things inside your home, not the house itself." },
    { key: "indemnity", label: "Indemnity Cover (Present Value)", covers: ["contents", "house", "both"], writeOff: true,
      coversText: "Covers your contents (a set amount) and your house (its full market price, then the insurer takes the house)." },
    { key: "sum-insured", label: "Sum Insured Cover", covers: ["contents", "house", "both"],
      coversText: "Covers your contents and your house with a set amount. You keep your house." }
  ]
};

function insuranceTypeInfo(coverage, type) {
  const types = Object.hasOwn(INSURANCE_TYPES, coverage) ? INSURANCE_TYPES[coverage] : [];
  return types.find(x => x.key === type) || null;
}

function insuranceTypeLabel(coverage, type) {
  const t = insuranceTypeInfo(coverage, type);
  return t ? t.label : "";
}

function insuranceTypeCoversText(coverage, type) {
  const t = insuranceTypeInfo(coverage, type);
  return t ? t.coversText : "";
}

function insuranceIncidentInfo(coverage, incident) {
  const incidents = Object.hasOwn(INSURANCE_INCIDENTS, coverage) ? INSURANCE_INCIDENTS[coverage] : [];
  return incidents.find(x => x.key === incident) || null;
}

// An event's incident(s) as a list. A transport event can have several
// (e.g. an accident that also damaged someone else's car) and saves them as
// a list; a property event has one, saved as a plain value (its "house and
// contents" choice already covers both). Older events have none, and
// transport events made before several were allowed saved a plain value —
// both read fine through this.
function incidentList(incident) {
  if (Array.isArray(incident)) return incident;
  return incident ? [incident] : [];
}

// An event's incident(s), kept only when real for that coverage: a list for
// transport (in the usual order, no repeats), one value for property.
// null when there are none.
function cleanIncident(coverage, incident) {
  const valid = incidentList(incident).filter(k => insuranceIncidentInfo(coverage, k));
  if (coverage === "transport") {
    const keys = INSURANCE_INCIDENTS.transport.map(i => i.key).filter(k => valid.includes(k));
    return keys.length ? keys : null;
  }
  return valid[0] || null;
}

// The incident(s) in words — `field` is "label" (teacher) or "you" (student).
function incidentLabels(coverage, incident, field) {
  return incidentList(incident).map(k => insuranceIncidentInfo(coverage, k)).filter(Boolean).map(i => i[field]);
}

// Does this type cover what happened? When several things happened,
// needAll decides whether it has to cover every one of them (to pay the
// whole cost) or just one (to pay the teacher's set amount for its part).
// Events with no incident (made before incidents existed) are covered by
// every type, same as before.
function typeCoversIncident(coverage, type, incident, needAll) {
  const list = incidentList(incident);
  if (!list.length) return true;
  const t = insuranceTypeInfo(coverage, type);
  if (!t) return false;
  return needAll ? list.every(k => t.covers.includes(k)) : list.some(k => t.covers.includes(k));
}

// Truck Insurance only covers trucks; the other transport types only cover
// cars and bikes. Unknown vehicle (or no type) = no restriction.
function typeFitsVehicle(coverage, type, vehicleType) {
  const t = insuranceTypeInfo(coverage, type);
  if (!t || !t.vehicles || !vehicleType) return true;
  return t.vehicles === "trucks" ? vehicleType === "truck" : vehicleType !== "truck";
}

// Which vehicles a transport event can hit. "cars" (the default, and what every event made before
// this existed counts as) means cars and bikes; "trucks" means trucks only. A truck is only ever hit
// by events made for trucks, and a truck event never goes to a car or a bike.
function cleanEventVehicles(v) { return v === "trucks" ? "trucks" : "cars"; }
function vehicleInEventScope(vehicle, scope) {
  const isTruck = !!vehicle && normalizeVehicleType(vehicle.type) === "truck";
  return cleanEventVehicles(scope) === "trucks" ? isTruck : !isTruck;
}
function eventVehiclesLabel(scope) { return cleanEventVehicles(scope) === "trucks" ? "Trucks only" : "Cars and bikes"; }
// Whether an insurance type could cover an event that hits these vehicles (Truck Insurance is for
// trucks only; the other transport types are for cars and bikes only).
function typeFitsEventVehicles(coverage, type, scope) {
  const t = insuranceTypeInfo(coverage, type);
  if (coverage !== "transport" || !t || !t.vehicles) return true;
  return cleanEventVehicles(scope) === "trucks" ? t.vehicles === "trucks" : t.vehicles !== "trucks";
}

// Indemnity pays the house's market price (and the insurer takes the
// house) when the house itself was damaged.
function isHouseWriteOff(coverage, type, incident) {
  const t = insuranceTypeInfo(coverage, type);
  const list = incidentList(incident);
  return !!(t && t.writeOff && (list.includes("house") || list.includes("both")));
}

// A plan's type, kept only when it's a real type for that plan's coverage.
function cleanInsuranceType(coverage, type) {
  return insuranceTypeLabel(coverage, type) ? type : null;
}

// Property and transport plans belong to an insurance company (e.g. "AA Car
// Insurance") that students open to pick a plan from. Each plan carries its
// company's id and name (companyId / company) - a company is simply every
// plan sharing a companyId, so there's no separate list to keep in sync.
// Each company is either property or transport, never both. Plans made
// before companies existed (and all Jobs / General plans) have no company
// and show on their own, exactly as before.
function insurancePlanName(p) {
  if (!p) return "";
  return p.company ? `${p.company}: ${p.name}` : p.name;
}

// [{ id, name, coverage, plans: [...] }], in the order first seen.
function insuranceCompaniesOf(cls) {
  const map = new Map();
  (cls.insurancePlans || []).forEach(p => {
    if (!p?.companyId || !Object.hasOwn(INSURANCE_TYPES, p.coverage)) return;
    if (!map.has(p.companyId)) map.set(p.companyId, { id: p.companyId, name: String(p.company || "Insurance company"), coverage: p.coverage, plans: [] });
    map.get(p.companyId).plans.push(p);
  });
  return [...map.values()];
}

// The company a property/transport plan is saved under: an existing
// company of the same coverage (by id), or a brand-new one when companyId
// is "new" and a name is given. Any other plan never has one.
function planCompanyFields(cls, coverage, companyId, companyName) {
  if (!Object.hasOwn(INSURANCE_TYPES, coverage)) return { companyId: null, company: null };
  const companies = insuranceCompaniesOf(cls).filter(c => c.coverage === coverage);
  const name = String(companyName || "").trim().slice(0, 60);
  const existing = companyId === "new" && name
    ? companies.find(c => c.name.trim().toLowerCase() === name.toLowerCase())
    : companies.find(c => c.id === companyId);
  if (existing) return { companyId: existing.id, company: existing.name };
  if (companyId === "new" && name) return { companyId: uid("insco"), company: name };
  return { companyId: null, company: null };
}

// A plan's own name. Company plans can leave it blank, which names it after
// its type (e.g. "Comprehensive Insurance").
function cleanPlanName(name, coverage, insType) {
  return String(name || "").trim() || insuranceTypeLabel(coverage, insType) || "Insurance plan";
}

// Used for both a saved edit and the confirmation before signing up. An old
// tab must not overwrite, or sign a student up for, newly changed terms.
function insurancePlanRevision(plan) {
  return JSON.stringify([plan.name, plan.companyId, plan.company, plan.coverage, plan.insType, plan.price,
    plan.excess, plan.signupFee, plan.stars, plan.description, plan.active]);
}

function insurancePlanFields(cls, plan) {
  const coverage = plan.coverage || "general";
  const grouped = Object.hasOwn(INSURANCE_TYPES, coverage);
  const insType = cleanInsuranceType(coverage, plan.insType);
  if ((grouped && !insType) || (!grouped && !["general", "jobs"].includes(coverage))) throw new Error("INSURANCE_TYPE");
  const company = planCompanyFields(cls, coverage, plan.companyId, plan.companyName);
  if (grouped && !company.companyId) throw new Error("INSURANCE_COMPANY");
  const amounts = [plan.price, plan.excess, plan.signupFee].map(raw => Math.round(Number(raw ?? 0) * 100));
  if (amounts.some(cents => !Number.isSafeInteger(cents) || cents < 0)) throw new Error("INSURANCE_PRICE");
  const [price, excess, signupFee] = amounts.map(cents => cents / 100);
  const stars = Number(plan.stars ?? 0);
  if (!Number.isInteger(stars) || stars < 0 || stars > 5) throw new Error("INSURANCE_STARS");
  return { name: cleanPlanName(plan.name, coverage, insType).slice(0, 100), price, excess, signupFee, stars,
    coverage, insType, ...company, description: String(plan.description || "").trim().slice(0, 300) };
}

// An event's list of covered types for saving: only real types for that
// coverage that cover what happened, each listed once, with a payout that's
// never negative. Indemnity on a house-only event needs no amount (it pays
// the house's market price), so that's stored as 0.
function cleanInsuranceCover(coverage, cover, incident, vehicles) {
  const seen = new Set();
  return (Array.isArray(cover) ? cover : [])
    .filter(c => {
      if (!c || !insuranceTypeLabel(coverage, c.type) || seen.has(c.type)) return false;
      if (!typeCoversIncident(coverage, c.type, incident)) return false;
      if (!typeFitsEventVehicles(coverage, c.type, vehicles)) return false; // Truck Insurance only on truck events, the rest only on car/bike events
      seen.add(c.type);
      return true;
    })
    .map(c => ({
      type: c.type,
      payout: isHouseWriteOff(coverage, c.type, incident) && incident === "house"
        ? 0 : Math.max(0, Math.round((Number(c.payout) || 0) * 100) / 100)
    }));
}

// Plain-text summary of an event's covered types, e.g.
// "Comprehensive Insurance pays $1,000.00 · Third-Party Only pays $200.00".
function insuranceCoverSummary(coverage, cover, incident) {
  return (cover || []).map(c => {
    const label = insuranceTypeLabel(coverage, c.type);
    if (isHouseWriteOff(coverage, c.type, incident)) {
      return incident === "both"
        ? `${label} pays the house's market price + ${fmtMoney(c.payout)} for contents (the insurer takes the house)`
        : `${label} pays the house's market price (the insurer takes the house)`;
    }
    return `${label} pays ${fmtMoney(c.payout)}`;
  }).join(" · ");
}

// Which of the student's things an event hits: one of their vehicles for a
// transport event, one of their properties for a property event. Picked at
// random when the event is handed out and saved on it (assetId, assetName,
// assetType), so claims and losing the asset apply to that exact thing.
// Returns null when the student has nothing the event could hit.
//   allowRenters — a weekly contents-only (or older, no-incident) property
//                  event can also go to a student who rents their home;
//                  there's no house of theirs to record.
//   pricedOnly   — only count vehicles/properties that have a price (what a
//                  percentage-of-price event needs to be worked out).
//   vehicles     — transport only: "cars" (cars and bikes, the default) or "trucks".
//                  An event never hits a vehicle outside its scope, so a truck only
//                  ever gets events made for trucks.
function pickEventAsset(cls, username, coverage, incident, allowRenters, pricedOnly, vehicles) {
  const pick = list => list[Math.floor(Math.random() * list.length)];
  if (coverage === "transport") {
    const mine = (cls.vehicles || []).filter(v => (v.owners || []).includes(username) && (!pricedOnly || Number(v.price) > 0)
      && vehicleInEventScope(v, vehicles));
    if (!mine.length) return null;
    const v = pick(mine);
    return { assetId: v.id, assetName: v.name || "", assetType: normalizeVehicleType(v.type) };
  }
  if (coverage === "property") {
    const owned = (cls.properties || []).filter(p => p.owner === username && (!pricedOnly || Number(p.price) > 0));
    if (owned.length) {
      const p = pick(owned);
      return { assetId: p.id, assetName: p.name || "", assetType: "property" };
    }
    const houseHit = incident === "house" || incident === "both";
    const rents = (cls.properties || []).some(p => p.sublet && p.sublet.tenant === username)
      || (cls.npcProperties || []).some(p => p.tenant === username);
    return allowRenters && !houseHit && rents ? { assetId: null, assetName: "", assetType: "rented-home" } : null;
  }
  return {};
}

// The vehicle/property an event hit, looked up as it is right now (null if
// the student no longer owns it). Events from before this was recorded use
// the student's first one — the same one losing the asset always took.
function eventAssetNow(cls, username, coverage, entry) {
  const e = entry || {};
  if (coverage === "transport") {
    const mine = (cls.vehicles || []).filter(v => (v.owners || []).includes(username));
    const vehicle = e.assetId ? (mine.find(v => v.id === e.assetId) || null)
      : (mine.find(v => vehicleInEventScope(v, e.vehicles)) || null);
    return { vehicle, vehicleType: vehicle ? normalizeVehicleType(vehicle.type) : (e.assetType || null) };
  }
  if (coverage === "property") {
    const mine = (cls.properties || []).filter(p => p.owner === username);
    const property = e.assetId ? (mine.find(p => p.id === e.assetId) || null)
      : (e.assetType === "rented-home" ? null : (mine[0] || null));
    return { property };
  }
  return {};
}

// Hands a property back to the market, clearing the same fields selling it
// does (see sellProperty) — including any classmate renting it, since
// there's no owner left for them to rent from.
function releasePropertyFields(prop) {
  prop.owner = null;
  prop.mortgage = null;
  prop.occupancy = null;
  prop.rentLastWeekPaid = null;
  prop.purchasePrice = null;
  prop.sublet = null;
}

// What an Indemnity write-off of this property works out to — the same
// way selling it does: its market price, minus any mortgage still owed
// and the break fee for ending that mortgage early.
function propertyWriteOffAmounts(cls, prop) {
  let mortgagePayoff = 0, breakFee = 0;
  if (prop.mortgage) {
    mortgagePayoff = typeof mortgageWeekAmount === "function"
      ? mortgageWeekAmount(prop.mortgage).balanceBefore
      : (Number(prop.mortgage.principalRemaining) || 0);
    breakFee = Math.max(0, Number(cls.propertyBreakFee) || 0);
  }
  return {
    market: Math.max(0, Math.round((Number(prop.price) || 0) * 100) / 100),
    mortgagePayoff: Math.round((Number(mortgagePayoff) || 0) * 100) / 100,
    breakFee
  };
}

// Every plan the student holds that can be claimed against an event, with
// what the claim works out to — cheapest for the student first.
//   coverage — which plans count: "general", "jobs", "property" or "transport"
//   cover    — the event's [{ type, payout }] list. Empty (every event made
//              before types existed, or one with no types ticked) means any
//              plan of that coverage counts and covers the whole cost,
//              exactly how claims always worked.
//   cost     — the event's loss, as a positive amount
//   entry    — the event itself (optional): its incident decides which types
//              cover it, and the vehicle/property it hit decides whether
//              Truck Insurance or the car types apply and what an Indemnity
//              write-off is worth (see eventAssetNow).
// Each option has:
//   studentPays — big events: what the student pays to claim (the plan's
//                 excess plus whatever the payout doesn't cover)
//   payout      — weekly events (already charged): what the insurer pays
//                 back (the covered amount minus the excess, never below 0)
// An Indemnity claim on house damage is a write-off instead (writeOff:
// true): the insurer pays the house's full market price (plus the set
// amount for contents if they were damaged too), any mortgage still owed
// and its break fee come out of that first, then the excess — and the
// house goes to the insurer. `net` is what the student ends up with (it
// can be negative, same as selling a house with a big mortgage); for a
// write-off both studentPays and payout reflect it.
function insuranceClaimOptions(cls, user, coverage, cover, cost, entry) {
  const r2 = n => Math.round(n * 100) / 100;
  const rawLoss = Number(cost ?? 0);
  if (!Number.isSafeInteger(Math.round(rawLoss * 100))) return [];
  const loss = Math.max(0, rawLoss);
  const typed = Array.isArray(cover) && cover.length > 0;
  const incident = entry && entry.incident ? entry.incident : null;
  const username = (entry && entry.studentUser) || user.username;
  const asset = eventAssetNow(cls, username, coverage, entry);
  return [...new Set(Array.isArray(user.insurance) ? user.insurance : [])]
    .map(id => (cls.insurancePlans || []).find(p => p?.id === id))
    .filter(p => p && p.coverage === coverage)
    .map(plan => {
      const row = typed ? cover.find(c => c.type === plan.insType) : null;
      if (typed && !row) return null;
      // A ticked type pays the teacher's amount for its part, so covering
      // one of the things that happened is enough; with nothing ticked a
      // plan pays the whole cost, so it has to cover all of them.
      if (plan.insType && !typeCoversIncident(coverage, plan.insType, incident, !typed)) return null;
      if (coverage === "transport" && plan.insType && !typeFitsVehicle(coverage, plan.insType, asset.vehicleType)) return null;
      const rawExcess = Number(plan.excess ?? 0);
      if (!Number.isSafeInteger(Math.round(rawExcess * 100))) return null;
      const excess = Math.max(0, rawExcess);
      if (typed && isHouseWriteOff(coverage, plan.insType, incident)) {
        const property = asset.property;
        if (!property) return null; // no house of theirs to write off (sold it, or they rent)
        const w = propertyWriteOffAmounts(cls, property);
        const contents = incident === "both" ? Math.max(0, Number(row.payout) || 0) : 0;
        const net = r2(w.market + contents - w.mortgagePayoff - w.breakFee - excess);
        if (!Number.isSafeInteger(Math.round(net * 100))) return null;
        return { plan, writeOff: true, property, houseValue: w.market, contents, mortgagePayoff: w.mortgagePayoff,
          breakFee: w.breakFee, excess, net, covered: loss, uncovered: 0, studentPays: r2(-net), payout: net };
      }
      let covered = loss;
      if (typed) covered = Math.min(loss, Math.max(0, Number(row.payout) || 0));
      const uncovered = r2(loss - covered);
      const excessDue = r2(Math.min(covered, excess));
      return { plan, covered: r2(covered), excess, excessDue, uncovered,
        studentPays: r2(uncovered + excessDue), payout: r2(Math.max(0, covered - excess)) };
    })
    .filter(Boolean)
    .sort((a, b) => a.studentPays - b.studentPays);
}

// A big event's claim options (insuranceClaimOptions), plus one rule for
// transport events that can cost the student their vehicle: a plan that
// only covers damage to someone ELSE's property (e.g. Third-Party Only
// after an accident) doesn't fix the student's own vehicle, so claiming
// on it still loses the vehicle (losesVehicle: true). The insurer pays for
// the other person's damage and the student pays the excess due on that part — the
// rest isn't charged, since losing the vehicle stands in for their own
// damage. Events that never take the vehicle, events that only damaged
// someone else's property, and plans with no type all work as before.
function bigEventClaimOptions(cls, user, entry) {
  const coverage = MODULE_TO_COVERAGE[entry.module];
  if (!coverage) return [];
  const options = insuranceClaimOptions(cls, user, coverage, entry.insuranceCover, entry.cost, entry);
  if (coverage !== "transport" || entry.takesAsset === false) return options;
  const ownDamage = incidentList(entry.incident).filter(k => k !== "third-party");
  if (!ownDamage.length) return options;
  return options.map(o => {
    const t = insuranceTypeInfo("transport", o.plan.insType);
    if (!t || t.covers.some(k => ownDamage.includes(k))) return o;
    return Object.assign({}, o, { losesVehicle: true, uncovered: 0, studentPays: o.excessDue });
  }).sort((a, b) => a.studentPays - b.studentPays);
}

// Plain-text breakdown of a write-off option, e.g. "The insurer pays
// $300,000.00 for 12 Smith St, minus $250,000.00 mortgage and $50.00
// excess: you get $49,950.00 and the house goes to the insurer."
function writeOffText(o) {
  const name = (o.property && o.property.name) || "your house";
  const minus = [];
  if (o.mortgagePayoff > 0) minus.push(`${fmtMoney(o.mortgagePayoff)} left on the mortgage`);
  if (o.breakFee > 0) minus.push(`${fmtMoney(o.breakFee)} mortgage break fee`);
  if (o.excess > 0) minus.push(`${fmtMoney(o.excess)} excess`);
  return `The insurer pays ${fmtMoney(o.houseValue)} (today's market price) for ${name}`
    + (o.contents > 0 ? ` + ${fmtMoney(o.contents)} for contents` : "")
    + (minus.length ? `, minus ${minus.length > 1 ? minus.slice(0, -1).join(", ") + " and " + minus[minus.length - 1] : minus[0]}` : "")
    + (o.net >= 0 ? `: you get ${fmtMoney(o.net)}` : `: you still owe ${fmtMoney(-o.net)}`)
    + ` and ${name} goes to the insurer.`;
}

async function addInsurancePlan(classCode, plan) {
  const classRef = classesCol().doc(classCode);
  let added = null;
  await fdb.runTransaction(async (t) => {
    added = null; // reset every attempt — this callback can be retried
    const snap = await t.get(classRef);
    if (!snap.exists) throw new Error("INSURANCE_CLASS");
    const cls = withNewModuleDefaults(snap.data());
    if (cls.archived || cls.cvDeletionPending) throw new Error("INSURANCE_CLASS");
    added = { id: uid("ins"), ...insurancePlanFields(cls, plan), active: true };
    cls.insurancePlans.push(added);
    t.update(classRef, { insurancePlans: cls.insurancePlans });
  });
  if (added) {
    await t29NotifyStudents(classCode, { to: "all", icon: "shield", tone: "navy",
      title: `Your teacher added a new insurance plan: ${added.name}`,
      body: `${fmtMoney(added.price)} per week, with a ${fmtMoney(added.excess)} excess. See it on the Insurance page.`, href: "insurance" });
  }
  return added;
}
async function removeInsurancePlan(classCode, planId, expected) {
  const classRef = classesCol().doc(classCode);
  let gone = null;
  await fdb.runTransaction(async (t) => {
    gone = null; // reset every attempt — this callback can be retried
    const snap = await t.get(classRef);
    if (!snap.exists) throw new Error("INSURANCE_CLASS");
    const cls = withNewModuleDefaults(snap.data());
    if (cls.archived || cls.cvDeletionPending) throw new Error("INSURANCE_CLASS");
    const target = cls.insurancePlans.find(p => p?.id === planId);
    if (!target) throw new Error("INSURANCE_PLAN");
    if (expected && insurancePlanRevision(target) !== expected) throw new Error("INSURANCE_CHANGED");
    gone = target.name;
    cls.insurancePlans = cls.insurancePlans.filter(p => p?.id !== planId);
    t.update(classRef, { insurancePlans: cls.insurancePlans });
  });
  if (gone) {
    const subs = await t29StudentsWhere(classCode, s => (s.insurance || []).includes(planId));
    await t29NotifyStudents(classCode, { to: subs, icon: "shield", tone: "coral",
      title: `Your teacher removed the insurance plan ${gone}`,
      body: "You are no longer covered by it. Review any recurring payment you set up for it in Bank.", href: "insurance" });
  }
}
async function editInsurancePlan(classCode, planId, plan, expected) {
  const classRef = classesCol().doc(classCode);
  let before = null, after = null; // what the teacher changed, for the subscribers' notification
  await fdb.runTransaction(async (t) => {
    before = null; after = null; // reset every attempt — this callback can be retried
    const snap = await t.get(classRef);
    if (!snap.exists) throw new Error("INSURANCE_CLASS");
    const cls = withNewModuleDefaults(snap.data());
    if (cls.archived || cls.cvDeletionPending) throw new Error("INSURANCE_CLASS");
    const idx = cls.insurancePlans.findIndex(p => p?.id === planId);
    if (idx === -1) throw new Error("INSURANCE_PLAN");
    const existing = cls.insurancePlans[idx];
    if (expected && insurancePlanRevision(existing) !== expected) throw new Error("INSURANCE_CHANGED");
    cls.insurancePlans[idx] = { ...existing, ...insurancePlanFields(cls, plan) };
    t.update(classRef, { insurancePlans: cls.insurancePlans });
    before = existing; after = cls.insurancePlans[idx];
  });
  if (before && after) {
    const m = fmtMoney, parts = [];
    if (after.name !== before.name) parts.push(`renamed to ${after.name}`);
    if ((Number(before.price) || 0) !== after.price) parts.push(`price ${m(before.price || 0)} → ${m(after.price)} per week`);
    if ((Number(before.excess) || 0) !== after.excess) parts.push(`excess ${m(before.excess || 0)} → ${m(after.excess)}`);
    if (before.coverage !== after.coverage || before.insType !== after.insType) parts.push(`what it covers changed (${insuranceTypeLabel(after.coverage, after.insType) || after.coverage})`);
    if ((Number(before.stars) || 0) !== after.stars) parts.push(`lifestyle stars ${before.stars || 0} → ${after.stars}`);
    if ((Number(before.signupFee) || 0) !== after.signupFee) parts.push(`sign-up fee ${m(before.signupFee || 0)} → ${m(after.signupFee)}`);
    if ((before.description || "") !== after.description) parts.push("its description changed");
    if (before.companyId !== after.companyId && after.company) parts.push(`moved to ${after.company}`);
    if (parts.length) {
      const subs = await t29StudentsWhere(classCode, s => (s.insurance || []).includes(planId));
      const priceUp = after.price > (Number(before.price) || 0);
      await t29NotifyStudents(classCode, { to: subs, icon: "shield", tone: after.price === (Number(before.price) || 0) ? "gold" : (priceUp ? "coral" : "mint"),
        title: `Your teacher changed your insurance plan: ${before.name}`,
        body: parts.join("; ") + (after.price !== (Number(before.price) || 0) ? ". Review any recurring payment you set up in Bank." : "."),
        href: "insurance" });
    }
  }
  return after;
}
// Renames a company - every plan under it carries the name, so all of
// them are updated together.
async function renameInsuranceCompany(classCode, companyId, name, expectedName) {
  const clean = String(name || "").trim().slice(0, 60);
  if (!clean) throw new Error("INSURANCE_COMPANY_NAME");
  const classRef = classesCol().doc(classCode);
  let oldName = "", ids = [];
  await fdb.runTransaction(async (t) => {
    oldName = ""; ids = []; // reset every attempt — this callback can be retried
    const snap = await t.get(classRef);
    if (!snap.exists) throw new Error("INSURANCE_CLASS");
    const cls = withNewModuleDefaults(snap.data());
    if (cls.archived || cls.cvDeletionPending) throw new Error("INSURANCE_CLASS");
    const companies = insuranceCompaniesOf(cls);
    const company = companies.find(c => c.id === companyId);
    if (!company) throw new Error("INSURANCE_COMPANY");
    if (expectedName !== undefined && company.name !== expectedName) throw new Error("INSURANCE_CHANGED");
    if (companies.some(c => c.id !== companyId && c.coverage === company.coverage && c.name.toLowerCase() === clean.toLowerCase())) {
      throw new Error("INSURANCE_COMPANY_EXISTS");
    }
    oldName = company.name;
    company.plans.forEach(p => {
      if (p.company !== clean) { ids.push(p.id); p.company = clean; }
    });
    if (ids.length) t.update(classRef, { insurancePlans: cls.insurancePlans });
  });
  if (ids.length) {
    const subs = await t29StudentsWhere(classCode, s => (s.insurance || []).some(id => ids.includes(id)));
    await t29NotifyStudents(classCode, { to: subs, icon: "shield", tone: "gold",
      title: "Your teacher renamed your insurance company", body: `${oldName || "It"} is now called ${clean}.`, href: "insurance" });
  }
}
// Removes a company and every plan under it (same as removing each plan).
async function removeInsuranceCompany(classCode, companyId, expectedPlanIds) {
  const classRef = classesCol().doc(classCode);
  let removed = [];
  await fdb.runTransaction(async (t) => {
    removed = []; // reset every attempt — this callback can be retried
    const snap = await t.get(classRef);
    if (!snap.exists) throw new Error("INSURANCE_CLASS");
    const cls = withNewModuleDefaults(snap.data());
    if (cls.archived || cls.cvDeletionPending) throw new Error("INSURANCE_CLASS");
    removed = cls.insurancePlans.filter(p => p?.companyId === companyId).map(p => ({ id: p.id, name: p.name, company: p.company }));
    if (!removed.length) throw new Error("INSURANCE_COMPANY");
    const ids = new Set(expectedPlanIds);
    if (expectedPlanIds && (removed.length !== ids.size || removed.some(p => !ids.has(p.id)))) throw new Error("INSURANCE_CHANGED");
    cls.insurancePlans = cls.insurancePlans.filter(p => p?.companyId !== companyId);
    t.update(classRef, { insurancePlans: cls.insurancePlans });
  });
  if (removed.length) {
    const ids = removed.map(p => p.id);
    const subs = await t29StudentsWhere(classCode, s => (s.insurance || []).some(id => ids.includes(id)));
    await t29NotifyStudents(classCode, { to: subs, icon: "shield", tone: "coral",
      title: `Your teacher removed the insurance company ${removed[0].company || ""}`.trim(),
      body: "You are no longer covered by its plans. Review any recurring payments you set up for them in Bank.", href: "insurance" });
  }
}

/* ---------------- Job logs: saving, check-ins and the daily questionnaire ---------------- */
function cleanJobQuestion(q) {
  const prompt = sanitizeUserText(q && q.prompt, 200);
  if (!prompt) return null;
  const id = (q && q.id) || uid("q");
  if (q.type === "text") {
    const raw = Array.isArray(q.answers) ? q.answers : String(q.answers || "").split("\n");
    const answers = raw.map(a => sanitizeUserText(a, 80)).filter(Boolean).slice(0, 10);
    return answers.length ? { id, type: "text", prompt, answers } : null;
  }
  const options = [];
  let correct = -1;
  (q.options || []).forEach((o, i) => {
    const text = sanitizeUserText(o, 100);
    if (!text) return;
    if (i === Number(q.correct)) correct = options.length;
    options.push(text);
  });
  return options.length >= 2 && options.length <= 6 && correct >= 0 ? { id, type: "choice", prompt, options, correct } : null;
}
// Turns whatever the form sends into what gets stored on the job.
function cleanJobLog(logType, log) {
  const type = JOB_LOG_TYPES[logType] ? logType : "tasks";
  if (type === "tasks") return { type, log: null };
  const l = log || {};
  const days = JOB_LOG_DAY_KEYS.filter(d => (l.days || []).includes(d));
  const safeDays = days.length ? days : ["Mon", "Tue", "Wed", "Thu", "Fri"];
  const startMin = _jlInt(l.startMin, 0, 1435, 540);
  const out = {
    days: safeDays, startMin,
    freq: ["weekly", "interval"].includes(l.freq) ? l.freq : "daily",
    every: _jlInt(l.every, 2, 6, 2),
    startKey: /^\d{4}-\d{2}-\d{2}$/.test(l.startKey || "") ? l.startKey : nzDateKey(),
    winMins: _jlInt(l.winMins, 5, Math.min(240, 1440 - startMin), 15),
    windowOn: type === "checkin" ? true : !!l.windowOn
  };
  if (type === "quiz") {
    out.questions = (l.questions || []).map(cleanJobQuestion).filter(Boolean).slice(0, 30);
    out.attempts = _jlInt(l.attempts, 1, 5, 2);
    out.perDay = _jlInt(l.perDay, 0, out.questions.length, 0);
  }
  return { type, log: out };
}

const JOB_LOG_KEEP_DAYS = 28;
function _jobLogPrune(days, todayKey) {
  const out = {};
  Object.keys(days || {}).forEach(k => { if (daysBetweenKeys(k, todayKey) <= JOB_LOG_KEEP_DAYS) out[k] = days[k]; });
  return out;
}
const JOB_LOG_ERRORS = {
  NO_JOB: "You don't have a job right now.", WRONG_TYPE: "Your job doesn't use this kind of log.",
  OFF_DAY: "There's no log today.", EARLY: "It isn't time yet.", CLOSED: "Today's window has closed.",
  ALREADY: "You've already done today's log.", ALREADY_WEEK: "You've already done this week's log.", NO_TRIES: "You're out of attempts for today.",
  NO_QUESTIONS: "Your teacher hasn't added any questions yet.",
  TICKED: "Your job is already ticked off for this pay cycle.", TICK_LIMIT: "You've used all 3 tick-off requests for today. Try again tomorrow."
};
function _jobLogFail(e) { return { ok: false, error: JOB_LOG_ERRORS[e && e.message] || "Something went wrong. Please try again." }; }
function _jobLogNowLabel() { const hm = nzHourMinute(); return jobLogTimeLabel(hm.hour * 60 + hm.minute); }
function _jobLogGate(job, type) {
  if (!job) throw new Error("NO_JOB");
  if (jobLogType(job) !== type) throw new Error("WRONG_TYPE");
  const w = jobLogWindowState(job);
  if (w.state === "off") throw new Error("OFF_DAY");
  if (w.state === "early") throw new Error("EARLY");
  if (w.state === "closed") throw new Error("CLOSED");
}

// Check-in jobs: counts today if the student is inside the window.
async function jobLogCheckin(username, classCode) {
  const userRef = usersCol().doc(username), classRef = classesCol().doc(classCode);
  let at = "";
  try {
    await fdb.runTransaction(async (t) => {
      const userSnap = await t.get(userRef), classSnap = await t.get(classRef);
      if (!userSnap.exists || !classSnap.exists) throw new Error("NO_JOB");
      const user = userSnap.data(), cls = classSnap.data();
      const job = (cls.jobs || []).find(j => j.id === user.jobId);
      _jobLogGate(job, "checkin");
      const today = nzDateKey();
      const days = _jobLogPrune(user.jobLog && user.jobLog.days, today);
      if (days[today] && days[today].j === job.id && days[today].ok) throw new Error("ALREADY");
      if (jobLogSettings(job).freq === "weekly" && jobLogStatus(user, job, cls).done > 0) throw new Error("ALREADY_WEEK");
      at = _jobLogNowLabel();
      days[today] = { j: job.id, ok: true, at };
      t.update(userRef, { jobLog: { days } });
    });
  } catch (e) { return _jobLogFail(e); }
  return { ok: true, at };
}

/* Questionnaire jobs. A student gets the same questions all day (picked by a
   seeded shuffle, so a refresh doesn't change them) and different ones the
   next day. The answer key is never put in what the page shows. */
function _jlSeed(str) { let h = 2166136261; for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; }
function _jlRng(a) {
  return function () {
    a |= 0; a = a + 0x6D2B79F5 | 0;
    let t = Math.imul(a ^ a >>> 15, 1 | a);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}
function _jlShuffle(arr, rnd) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}
function jobQuizToday(job, username, dateKey) {
  const s = jobLogSettings(job);
  if (!s.questions.length) return [];
  if (s.perDay > 0 && s.perDay < s.questions.length) return _jlShuffle(s.questions, _jlRng(_jlSeed(`q|${job.id}|${username}|${dateKey}`))).slice(0, s.perDay);
  return s.questions;
}
// What the student sees: no answers, and choices in a different order per student per day.
function jobQuizView(job, username, dateKey) {
  const rnd = _jlRng(_jlSeed(`o|${job.id}|${username}|${dateKey}`));
  return jobQuizToday(job, username, dateKey).map(q => q.type === "text"
    ? { id: q.id, type: "text", prompt: q.prompt }
    : { id: q.id, type: "choice", prompt: q.prompt, options: _jlShuffle(q.options.map((text, i) => ({ i, text })), rnd) });
}
function _jlNorm(s) { return String(s == null ? "" : s).toLowerCase().replace(/[^\p{L}\p{N}\s.\-]/gu, " ").replace(/\s+/g, " ").trim().replace(/\.+$/, ""); }
function jobQuizGradeOne(q, a) {
  if (q.type === "text") { const n = _jlNorm(a); return n !== "" && (q.answers || []).some(x => _jlNorm(x) === n); }
  return a !== undefined && a !== null && a !== "" && Number(a) === q.correct;
}
// answers = { [questionId]: chosen option number (as first created) or typed text }
async function jobQuizSubmit(username, classCode, answers, shown) {
  const userRef = usersCol().doc(username), classRef = classesCol().doc(classCode);
  let res = null;
  try {
    await fdb.runTransaction(async (t) => {
      res = null; // this callback can be retried
      const userSnap = await t.get(userRef), classSnap = await t.get(classRef);
      if (!userSnap.exists || !classSnap.exists) throw new Error("NO_JOB");
      const user = userSnap.data(), cls = classSnap.data();
      const job = (cls.jobs || []).find(j => j.id === user.jobId);
      _jobLogGate(job, "quiz");
      const s = jobLogSettings(job), today = nzDateKey();
      const qs = jobQuizToday(job, username, today);
      if (shown && (shown.jobId !== job.id || shown.date !== today || shown.questions !== JSON.stringify(qs))) throw new Error("QUIZ_CHANGED");
      const days = _jobLogPrune(user.jobLog && user.jobLog.days, today);
      const prev = days[today] && days[today].j === job.id ? days[today] : { tries: 0, ok: false };
      if (prev.ok) throw new Error("ALREADY");
      if (s.freq === "weekly" && jobLogStatus(user, job, cls).done > 0) throw new Error("ALREADY_WEEK");
      if ((prev.tries || 0) >= s.attempts) throw new Error("NO_TRIES");
      if (!qs.length) throw new Error("NO_QUESTIONS");
      const wrong = qs.filter(q => !jobQuizGradeOne(q, answers && answers[q.id])).map(q => q.id);
      const passed = wrong.length === 0, tries = (prev.tries || 0) + 1;
      days[today] = { j: job.id, ok: passed, tries, score: qs.length - wrong.length, of: qs.length };
      if (passed) days[today].at = _jobLogNowLabel();
      t.update(userRef, { jobLog: { days } });
      res = { ok: true, passed, wrong, total: qs.length, tries, triesLeft: Math.max(0, s.attempts - tries), at: days[today].at || "" };
    });
  } catch (e) {
    if (e.message === "QUIZ_CHANGED") return { ok: false, changed: true, error: "Your job questionnaire changed. Close it and reopen it to get your current questions." };
    return _jobLogFail(e);
  }
  return res || { ok: false, error: "Something went wrong. Please try again." };
}

/* Tasks jobs: the student asks the teacher to tick their job off. Max 3 requests a day. */
const JOB_TICK_REQ_MAX = 3;
function jobTickRequestsLeft(user) {
  const r = user && user.jobTickReq;
  return Math.max(0, JOB_TICK_REQ_MAX - (r && r.date === nzDateKey() ? (r.n || 0) : 0));
}
async function requestJobTick(username, classCode) {
  const userRef = usersCol().doc(username), classRef = classesCol().doc(classCode);
  let n = 0, title = "";
  try {
    await fdb.runTransaction(async (t) => {
      const userSnap = await t.get(userRef), classSnap = await t.get(classRef);
      if (!userSnap.exists || !classSnap.exists) throw new Error("NO_JOB");
      const user = userSnap.data(), cls = classSnap.data();
      const job = (cls.jobs || []).find(j => j.id === user.jobId);
      if (!job) throw new Error("NO_JOB");
      if (jobLogType(job) !== "tasks") throw new Error("WRONG_TYPE");
      if (jobTaskTicked(user, cls)) throw new Error("TICKED");
      const today = nzDateKey(), r = user.jobTickReq;
      n = (r && r.date === today ? (r.n || 0) : 0) + 1;
      if (n > JOB_TICK_REQ_MAX) throw new Error("TICK_LIMIT");
      title = job.title || "their job";
      t.update(userRef, { jobTickReq: { date: today, n } });
    });
  } catch (e) { return _jobLogFail(e); }
  await t29NotifyTeacher(classCode, "tick", "req", `${title}: request ${n} of ${JOB_TICK_REQ_MAX} today`);
  return { ok: true, n, left: JOB_TICK_REQ_MAX - n };
}

/* ===================== Side hustles =====================
   Teacher defines a list of side hustle "jobs", each with a payout amount
   per possible check-in hour (0-23, NZ time). A student picks one hustle
   and one hour of the day as their standing check-in time, then must
   check in every day within 15 minutes after that hour to get paid. */
// Side-hustle pay-outs can't be negative (a negative one would take money
// from a student for checking in).
function cleanHustlePayouts(p) {
  const out = {};
  Object.keys(p || {}).forEach(k => {
    const n = Number(p[k]);
    out[k] = (Number.isFinite(n) && n < 0) ? 0 : p[k];
  });
  return out;
}
// Streak bonus fields from the teacher's form: +$ per consecutive day (0 = none) and an optional
// ceiling on the bonus (null = no limit). Always numbers/null, never undefined (Firestore rejects undefined).
function cleanHustleStreak(h) {
  const r2 = n => Math.round(n * 100) / 100;
  const bonus = Number(h && h.streakBonus);
  const max = Number(h && h.streakBonusMax);
  const streakBonus = Number.isFinite(bonus) && bonus > 0 ? r2(bonus) : 0;
  const streakBonusMax = streakBonus > 0 && Number.isFinite(max) && max > 0 ? r2(max) : null;
  return { streakBonus, streakBonusMax };
}
// ---- Pay helpers shared by the teacher's builder/list and the student's pay chart ----
// "Offered" = an hour (0-23) with a payout above zero.
function hustleOfferedHours(payouts) {
  return Object.keys(payouts || {}).map(Number)
    .filter(h => Number.isInteger(h) && h >= 0 && h <= 23 && Number(payouts[h]) > 0).sort((a, b) => a - b);
}
function hustleMoney(n) { const v = Math.round((Number(n) || 0) * 100) / 100; return "$" + (Number.isInteger(v) ? v : v.toFixed(2)); }
// Consecutive hours paying the same amount collapse into one run: [{from, to, amount}].
function hustlePayRuns(payouts) {
  const runs = [];
  hustleOfferedHours(payouts).forEach(h => {
    const amt = Number(payouts[h]), last = runs[runs.length - 1];
    if (last && last.to === h - 1 && last.amount === amt) last.to = h; else runs.push({ from: h, to: h, amount: amt });
  });
  return runs;
}
function hustleRunLabel(r) { return r.from === r.to ? hourLabel(r.from) : hourLabel(r.from) + "–" + hourLabel(r.to); }
function hustlePayRange(payouts) {
  const hrs = hustleOfferedHours(payouts);
  if (!hrs.length) return null;
  const a = hrs.map(h => Number(payouts[h]));
  return { min: Math.min(...a), max: Math.max(...a), count: hrs.length };
}
async function addSideHustle(classCode, hustle) {
  const classRef = classesCol().doc(classCode);
  await fdb.runTransaction(async (t) => {
    const snap = await t.get(classRef);
    if (!snap.exists) return;
    const cls = withNewModuleDefaults(snap.data());
    cls.sideHustles.push({
      id: uid("sh"), name: hustle.name, description: hustle.description || "",
      payouts: cleanHustlePayouts(hustle.payouts), ...cleanHustleStreak(hustle)
    });
    t.update(classRef, { sideHustles: cls.sideHustles });
  });
  await t29NotifyStudents(classCode, { to: "all", icon: "briefcase", tone: "navy",
    title: `Your teacher added a new side hustle: ${hustle.name}`, body: "Have a look on your dashboard to see what it pays.", href: "student" });
}
// Teacher: add several side hustles at once (the recommended set). One notification for the lot.
async function addSideHustles(classCode, hustles) {
  const list = (hustles || []).filter(h => h && String(h.name || "").trim());
  if (!list.length) return { ok: false, error: "Nothing to add." };
  const classRef = classesCol().doc(classCode);
  await fdb.runTransaction(async (t) => {
    const snap = await t.get(classRef);
    if (!snap.exists) return;
    const cls = withNewModuleDefaults(snap.data());
    list.forEach(h => cls.sideHustles.push({
      id: uid("sh"), name: h.name, description: h.description || "",
      payouts: cleanHustlePayouts(h.payouts), ...cleanHustleStreak(h)
    }));
    t.update(classRef, { sideHustles: cls.sideHustles });
  });
  await t29NotifyStudents(classCode, { to: "all", icon: "briefcase", tone: "navy",
    title: list.length === 1 ? `Your teacher added a new side hustle: ${list[0].name}` : `Your teacher added ${list.length} new side hustles`,
    body: "Have a look on your dashboard to see what they pay.", href: "student" });
  return { ok: true, count: list.length };
}
async function editSideHustle(classCode, hustleId, hustle) {
  const classRef = classesCol().doc(classCode);
  let before = null, after = null; // what the teacher changed, for the side hustlers' notification
  await fdb.runTransaction(async (t) => {
    before = null; after = null; // reset every attempt — this callback can be retried
    const snap = await t.get(classRef);
    if (!snap.exists) return;
    const cls = withNewModuleDefaults(snap.data());
    const idx = cls.sideHustles.findIndex(h => h.id === hustleId);
    if (idx === -1) return;
    const prevH = cls.sideHustles[idx];
    cls.sideHustles[idx] = {
      ...cls.sideHustles[idx],
      name: hustle.name, description: hustle.description || "", payouts: cleanHustlePayouts(hustle.payouts),
      // callers that don't pass streak fields leave the existing bonus alone
      ...((hustle.streakBonus === undefined && hustle.streakBonusMax === undefined) ? {} : cleanHustleStreak(hustle))
    };
    t.update(classRef, { sideHustles: cls.sideHustles });
    before = prevH; after = cls.sideHustles[idx];
  });
  if (before && after) {
    const doers = (await getClassStudents(classCode).catch(() => [])).filter(s => s && s.role !== "teacher" && s.sideHustle && s.sideHustle.hustleId === hustleId);
    const out = [];
    doers.forEach(s => {
      const parts = [], hr = s.sideHustle.checkinHour;
      if (after.name !== before.name) parts.push(`renamed to ${after.name}`);
      const a = Number((before.payouts || {})[hr]) || 0, b = Number((after.payouts || {})[hr]) || 0;
      if (a !== b) parts.push(`your ${hourLabel(hr)} check-in pays ${fmtMoney(b)} (was ${fmtMoney(a)})`);
      const sa = Number(before.streakBonus) || 0, sb = Number(after.streakBonus) || 0;
      const ma = Number(before.streakBonusMax) || 0, mb = Number(after.streakBonusMax) || 0;
      if (sa !== sb) parts.push(sb > 0 ? `streak bonus is now +${fmtMoney(sb)} for every consecutive day you check in${sa > 0 ? ` (was +${fmtMoney(sa)})` : ""}` : "the streak bonus was removed");
      else if (sb > 0 && ma !== mb) parts.push(mb > 0 ? `the streak bonus now tops out at +${fmtMoney(mb)}` : "the streak bonus no longer has a limit");
      if (!parts.length) return;
      const delta = (b - a) + (sb - sa);
      out.push({ to: s.username, icon: "briefcase", tone: delta > 0 ? "mint" : (delta < 0 ? "coral" : "gold"),
        title: `Your teacher changed your side hustle: ${before.name}`, body: parts.join("; ") + ".", href: "student" });
    });
    await t29NotifyStudents(classCode, out);
  }
}
async function removeSideHustle(classCode, hustleId) {
  const classRef = classesCol().doc(classCode);
  let gone = null;
  await fdb.runTransaction(async (t) => {
    gone = null; // reset every attempt — this callback can be retried
    const snap = await t.get(classRef);
    if (!snap.exists) return;
    const cls = withNewModuleDefaults(snap.data());
    const target = cls.sideHustles.find(h => h.id === hustleId);
    if (target) gone = target.name;
    cls.sideHustles = cls.sideHustles.filter(h => h.id !== hustleId);
    t.update(classRef, { sideHustles: cls.sideHustles });
  });
  if (gone) {
    const doers = await t29StudentsWhere(classCode, s => s.sideHustle && s.sideHustle.hustleId === hustleId);
    await t29NotifyStudents(classCode, { to: doers, icon: "briefcase", tone: "coral",
      title: `Your teacher removed the side hustle ${gone}`, body: "You can't check in for it any more. Pick another side hustle from your dashboard.", href: "student" });
  }
}

// Student picks (or changes) which hustle + hour they're committing to.
// The teacher chooses (Jobs page) whether that applies at once ("auto") or waits for
// their approval ("approval", which includes the very first pick). A class that never
// chose keeps the old rule: the first pick is free, later changes need approval (this
// stops someone quietly retiming their check-in to whenever they happen to be checking in).
async function requestSideHustleChange(username, classCode, hustleId, hour) {
  if (await isModuleLockedForStudent(username, classCode, "sidehustle")) {
    return { ok: false, error: "Side hustles are locked for you right now. Check the message on your dashboard for what will unlock them." };
  }
  const cls = await getClass(classCode);
  if (!cls) return { ok: false, error: "Class not found." };
  const hustle = (cls.sideHustles || []).find(h => h.id === hustleId);
  if (!hustle) return { ok: false, error: "That side hustle isn't available." };
  const h = Number(hour);
  if (!Number.isInteger(h) || h < 0 || h > 23) return { ok: false, error: "Pick a valid check-in time." };

  const user = await getUser(username);
  if (!user) return { ok: false, error: "User not found." };

  const hasCurrent = !!(user.sideHustle && user.sideHustle.hustleId);
  if (hasCurrent && user.sideHustle.hustleId === hustleId && user.sideHustle.checkinHour === h) {
    return { ok: false, error: "That's already your current side hustle." };
  }

  const mode = cls.sideHustleApprovalMode;
  if (mode === "auto" || (!hasCurrent && mode !== "approval")) {
    const res = await setStudentSideHustle(username, classCode, hustleId, h);
    // Anything that was waiting from before auto-approve was switched on is replaced by this pick.
    if (res.ok && (user.sideHustleRequest || user.sideHustleDenialNote)) {
      await usersCol().doc(username).update({ sideHustleRequest: null, sideHustleDenialNote: null });
    }
    return res;
  }

  await usersCol().doc(username).update({
    sideHustleRequest: { hustleId, checkinHour: h, status: "pending", requestedAt: nowStr() },
    sideHustleDenialNote: null
  });
  await t29NotifyTeacher(classCode, "hustle", "req", `${hustle.name} at ${hourLabel(h)}`);
  return { ok: true, pending: true };
}

// Internal — actually applies a hustle/hour to a student. Used for the
// first-ever pick and by the teacher when approving a change request.
async function setStudentSideHustle(username, classCode, hustleId, hour) {
  const cls = await getClass(classCode);
  if (!cls) return { ok: false, error: "Class not found." };
  const hustle = (cls.sideHustles || []).find(h => h.id === hustleId);
  if (!hustle) return { ok: false, error: "That side hustle isn't available." };
  const h = Number(hour);
  if (!Number.isInteger(h) || h < 0 || h > 23) return { ok: false, error: "Pick a valid check-in time." };

  const user = await getUser(username);
  if (!user) return { ok: false, error: "User not found." };
  const prev = user.sideHustle || {};
  const sameCommitment = prev.hustleId === hustleId && prev.checkinHour === h;
  await usersCol().doc(username).update({
    sideHustle: {
      hustleId, checkinHour: h,
      lastCheckin: sameCommitment ? (prev.lastCheckin || null) : null,
      streak: sameCommitment ? (prev.streak || 0) : 0
    }
  });
  return { ok: true };
}

// Teacher approves a pending change request — applies it and clears the request.
async function approveSideHustleChange(username, classCode) {
  const user = await getUser(username);
  if (!user || !user.sideHustleRequest || user.sideHustleRequest.status !== "pending") {
    return { ok: false, error: "No pending request." };
  }
  const req = user.sideHustleRequest;
  const res = await setStudentSideHustle(username, classCode, req.hustleId, req.checkinHour);
  if (!res.ok) return res;
  await usersCol().doc(username).update({ sideHustleRequest: null });
  const cls = await getClass(classCode).catch(() => null);
  const hustle = cls && (cls.sideHustles || []).find(h => h.id === req.hustleId);
  await t29NotifyStudents(classCode, { to: username, icon: "briefcase", tone: "mint",
    title: "Your teacher approved your side hustle change",
    body: `You now do ${hustle ? hustle.name : "your new side hustle"}, checking in at ${hourLabel(req.checkinHour)}.`, href: "student" });
  return { ok: true };
}

// Teacher denies a pending change request — leaves the student's current
// hustle/hour untouched, but leaves a note explaining why.
async function denySideHustleChange(username, reason) {
  await usersCol().doc(username).update({
    sideHustleRequest: null,
    sideHustleDenialNote: (reason || "").trim() || "Your teacher denied this change."
  });
  return { ok: true };
}

function sideHustleCheckinQuote(hustle, hour, streak, user) {
  const base = Number(hustle.payouts?.[hour]);
  if (!(base > 0) || !Number.isFinite(base)) return null;
  const bonus = sideHustleStreakBonus(hustle, streak);
  const boost = 1 + (getLifeBenefitTotals(user).incomePercent || 0) / 100;
  const cents = Math.round((base + bonus) * boost * 100);
  if (!Number.isSafeInteger(cents)) return null;
  return { amount: cents / 100, bonus: Math.round(bonus * boost * 100) / 100 };
}

// Pays out if the student is inside their 15-minute check-in window and
// hasn't already checked in today (NZ calendar day).
async function checkinSideHustle(username, classCode) {
  const userRef = usersCol().doc(username);
  const classRef = classesCol().doc(classCode);
  try {
    return await fdb.runTransaction(async (t) => {
      const userSnap = await t.get(userRef);
      const classSnap = await t.get(classRef);
      if (!userSnap.exists || !classSnap.exists) throw new Error("GONE");
      const user = userSnap.data();
      const cls = withNewModuleDefaults(classSnap.data());
      if (isModuleLockedForStudentFromData(cls, user, username, "sidehustle")) throw new Error("LOCKED");
      const sh = user.sideHustle;
      if (!sh || !sh.hustleId) throw new Error("NO_HUSTLE");
      const hustle = cls.sideHustles.find(h => h.id === sh.hustleId);
      if (!hustle) throw new Error("NO_HUSTLE");

      const now = trustedNow();
      const { hour, minute } = nzHourMinute(now);
      if (hour !== sh.checkinHour || minute > 15) throw new Error("WRONG_TIME");

      const todayKey = nzDateKey(now);
      if (sh.lastCheckin === todayKey) throw new Error("ALREADY");

      // Checking in the day after the last check-in extends the streak; a longer gap starts it again at 1.
      const streak = sideHustleStreakAfterCheckin(sh, todayKey);
      const quote = sideHustleCheckinQuote(hustle, hour, streak, user);
      if (!quote) throw new Error("NO_HOUR");
      const { amount, bonus } = quote;
      const newBal = Math.round(((Number(user.balance) || 0) + amount) * 100) / 100;
      const update = {
        balance: newBal,
        "sideHustle.lastCheckin": todayKey,
        "sideHustle.streak": streak
      };
      if (!t29SvActive()) {
        const note = `Side hustle check-in: ${hustle.name}${bonus > 0 ? ` (day ${streak} streak, includes ${fmtMoney(bonus)} bonus)` : ""}`;
        const receipt = buildLedgerEntry({ type: "side-hustle", to: username, amount, note });
        Object.assign(update, reportFieldsForLedger(user, username, cls.txns || [], [receipt]));
        t.update(classRef, { txns: appendBudgetLedger(t, classRef, cls, [receipt]) });
      }
      t.update(userRef, update);
      return { ok: true, amount, streak, bonus };
    });
  } catch (e) {
    if (e.message === "LOCKED") return { ok: false, error: "Side hustles are locked for you right now. Check the message on your dashboard for what will unlock them." };
    if (e.message === "NO_HUSTLE") return { ok: false, error: "Pick a side hustle and check-in time first." };
    if (e.message === "NO_HOUR") return { ok: false, error: "This check-in hour is no longer offered. Pick another time or ask your teacher." };
    if (e.message === "WRONG_TIME") return { ok: false, error: "You can only check in within 15 minutes after your chosen time." };
    if (e.message === "ALREADY") return { ok: false, error: "You've already checked in today." };
    return { ok: false, error: "Something went wrong. Please try again." };
  }
}

async function buyInsurance(username, classCode, planId, opts) {
  const userRef = usersCol().doc(username);
  const classRef = classesCol().doc(classCode);
  let fee = 0;
  try {
    await fdb.runTransaction(async (t) => {
      const userSnap = await t.get(userRef);
      const classSnap = await t.get(classRef);
      if (!userSnap.exists || !classSnap.exists) throw new Error("NOT_FOUND");
      const user = userSnap.data();
      const cls = withNewModuleDefaults(classSnap.data());
      if (user.role !== "student" || (user.classCode && user.classCode !== classCode) || cls.archived || cls.cvDeletionPending || user.cvDeletionPending) {
        throw new Error("INSURANCE_CLASS");
      }
      const plan = cls.insurancePlans.find(p => p?.id === planId && p.active !== false);
      if (!plan) throw new Error("INSURANCE_PLAN");
      // Insurance taken out after a big event happened can't be used to
      // cover it — the event has to be answered first.
      if (hasPendingBigEvent(cls, username)) throw new Error("BIG_EVENT");
      user.insurance = Array.isArray(user.insurance) ? user.insurance : [];
      if (user.insurance.includes(planId)) throw new Error("ALREADY");
      if (opts?.expectedPlan && insurancePlanRevision(plan) !== opts.expectedPlan) throw new Error("INSURANCE_CHANGED");
      const cents = Math.round(Number(plan.signupFee ?? 0) * 100);
      if (!Number.isSafeInteger(cents) || cents < 0) throw new Error("INSURANCE_PRICE");
      fee = cents / 100;
      const lifeVid = fee > 0 ? opts?.lifeVoucherId || "" : "";
      if (lifeVid && !lifeFindVoucher(user, "insurance", lifeVid)) throw new Error("LIFEV");
      fee = applyLifeDiscount(user, "insurance", fee, lifeVid);
      if (opts?.expectedFee != null && fee !== opts.expectedFee) throw new Error("FEE_CHANGED");
      if (lifeVid) lifeConsumeVoucher(user, "insurance", lifeVid);
      const payRes = fee > 0 ? cardPayInTxn(user, cls, fee, opts, true) : { card: 0, cash: 0 };
      user.insurance.push(planId);
      const update = { insurance: user.insurance };
      if (lifeVid) update.lifeVoucherUsed = user.lifeVoucherUsed;
      if (fee > 0) {
        const nextCash = Math.round((Number(user.balance) - payRes.cash) * 100);
        if (!Number.isSafeInteger(nextCash)) throw new Error("INSURANCE_BALANCE");
        update.balance = nextCash / 100;
        if (payRes.card > 0) update.creditCard = user.creditCard;
      }
      if (!t29SvActive()) {
        const planName = insurancePlanName(plan);
        const entries = [buildLedgerEntry({ type: "insurance-buy", from: username, amount: 0, note: `Signed up for insurance: ${planName}. Premiums due weekly` })];
        if (fee > 0) entries.push(...purchaseTxnParts(username, payRes, "Insurance", { type: "insurance-signup-fee",
          note: `Sign-up fee for insurance: ${planName}` }).map(buildLedgerEntry).reverse());
        Object.assign(update, reportFieldsForLedger(user, username, cls.txns, entries));
        t.update(classRef, { txns: appendBudgetLedger(t, classRef, cls, entries) });
      }
      t.update(userRef, update);
    });
  } catch (e) {
    { const cm = cardPayError(e); if (cm) return { ok: false, error: cm }; }
    if (e.message === "ALREADY") return { ok: false, error: "You already have this plan." };
    if (e.message === "LIFEV") return { ok: false, error: "That life voucher isn't available any more (already used this week?). Pick another or none." };
    if (e.message === "FEE_CHANGED") return { ok: false, refresh: true, error: "The sign-up fee changed. Review the current fee and try again." };
    if (e.message === "INSURANCE_CHANGED") return { ok: false, refresh: true, error: "The plan terms changed. Review the plan before signing up." };
    if (e.message === "INSURANCE_PLAN") return { ok: false, refresh: true, error: "That insurance plan is no longer available." };
    if (e.message === "INSURANCE_CLASS") return { ok: false, error: "This class or account is no longer available for sign-up." };
    if (e.message === "INSURANCE_PRICE") return { ok: false, error: "Ask your teacher to check the sign-up fee for this plan." };
    if (e.message === "INSURANCE_BALANCE") return { ok: false, error: "The account balance could not be updated safely. Ask your teacher to check it." };
    if (e.message === "BIG_EVENT") return { ok: false, error: BIG_EVENT_BLOCK_MESSAGE };
    if (e.message === "BROKE") return { ok: false, error: `You don't have enough money to pay the ${fmtMoney(fee)} sign-up fee.` };
    return { ok: false, error: "Something went wrong. Please try again." };
  }
  return { ok: true };
}
// Returns { ok } (ok: false with an error when a student's own cancellation is held by a waiting big
// event — see hasPendingBigEvent). A teacher cancelling a student's plan is never held.
async function cancelInsurance(username, planId, expectedClassCode) {
  const userRef = usersCol().doc(username);
  return fdb.runTransaction(async (t) => {
    const snap = await t.get(userRef);
    if (!snap.exists) return { ok: false, error: "This account is no longer available." };
    const user = snap.data();
    if (expectedClassCode && expectedClassCode !== user.classCode) return { ok: false, error: "Your class has changed. Reload before cancelling cover." };
    if (t29SessionStudent() === username && user.classCode) {
      const clsSnap = await t.get(classesCol().doc(user.classCode));
      const cls = clsSnap.exists ? withNewModuleDefaults(clsSnap.data()) : null;
      if (!cls || cls.archived || cls.cvDeletionPending || user.cvDeletionPending) return { ok: false, error: "This class or account is no longer available for changes." };
      if (hasPendingBigEvent(cls, username)) return { ok: false, error: BIG_EVENT_BLOCK_MESSAGE };
    }
    const held = Array.isArray(user.insurance) ? user.insurance : [];
    if (held.includes(planId)) t.update(userRef, { insurance: held.filter(id => id !== planId) });
    return { ok: true };
  });
}

/* ===================== Class store ===================== */
// Per-student buying limit. item.buyLimit = most units ONE student may ever buy from the store (null = no limit).
// It counts purchases, not what they own: user.storeBought[itemId] goes up with every unit bought and never
// comes back down, so selling an item back or trading it away doesn't free up more allowance.
function storeBuyLimit(item) { const n = Math.floor(Number(item && item.buyLimit)); return n > 0 ? n : null; }
function storeBoughtCount(user, itemId) { return Math.max(0, Math.floor(Number(user && user.storeBought && user.storeBought[itemId])) || 0); }
function storeBuyRoom(user, item) { const lim = storeBuyLimit(item); return lim === null ? Infinity : Math.max(0, lim - storeBoughtCount(user, item.id)); }
function storeBoughtAdd(user, itemId, qty) { user.storeBought = Object.assign({}, user.storeBought || {}); user.storeBought[itemId] = storeBoughtCount(user, itemId) + qty; }
function storeLimitError(user, item) {
  const lim = storeBuyLimit(item), had = storeBoughtCount(user, item.id), room = Math.max(0, lim - had);
  return room <= 0 ? `You've already bought your limit of ${lim} ${item.name} (${lim} per student).`
    : `Your teacher limits ${item.name} to ${lim} per student and you've bought ${had} already, so you can buy ${room} more.`;
}
function storeStockTotal(item) {
  if (item.stockTotal !== undefined) return item.stockTotal;
  return item.stock == null ? null : Math.max(0, Number(item.stock) || 0) + Math.max(0, Number(item.sold) || 0);
}
function storeCatalogKey(item) {
  return JSON.stringify([item.name, item.price, item.description || "", item.effect || "",
    storeStockTotal(item), item.stars || 0, item.countsNetWorth !== false, storeBuyLimit(item)]);
}
function cleanStoreItem(item) {
  const name = String(item.name || "").trim();
  const priceText = String(item.price ?? "").trim();
  const price = cleanAmount(priceText);
  const whole = (value, minimum, label) => {
    if (value == null || String(value).trim() === "") return null;
    const number = Number(value);
    if (!Number.isSafeInteger(number) || number < minimum) throw new Error(`Enter a whole number for ${label}.`);
    return number;
  };
  if (!name) throw new Error("Enter an item name.");
  if (!priceText || !Number.isSafeInteger(Math.round(price * 100)) || price < 0) throw new Error("Enter a valid price of $0 or more.");
  const stars = whole(item.stars, 0, "lifestyle stars") ?? 0;
  if (stars > 5) throw new Error("Enter between zero and five lifestyle stars.");
  return { name, price, description: String(item.description || "").trim(), effect: String(item.effect || "").trim(),
    stockTotal: whole(item.stock, 0, "stock"), stars, countsNetWorth: item.countsNetWorth !== false,
    buyLimit: whole(item.buyLimit, 1, "the per-student limit") };
}
async function addStoreItem(classCode, item) {
  const clean = cleanStoreItem(item);
  const classRef = classesCol().doc(classCode);
  await fdb.runTransaction(async (t) => {
    const snap = await t.get(classRef);
    if (!snap.exists || snap.data().archived || snap.data().cvDeletionPending) throw new Error("This class is no longer available.");
    const cls = withNewModuleDefaults(snap.data());
    // stockTotal is the "bank" figure the teacher sets; stock is what's
    // actually left to buy right now; sold tracks units bought so far so
    // that a later change to stockTotal (see updateStoreItem) can be
    // applied as "bank total minus what's already gone out the door"
    // instead of blindly overwriting the remaining count.
    cls.storeItems.push({
      id: uid("item"), ...clean, stock: clean.stockTotal, sold: 0, archived: false
    });
    t.update(classRef, { storeItems: cls.storeItems });
  });
}
async function updateStoreItem(classCode, itemId, item, expected) {
  const clean = cleanStoreItem(item);
  const classRef = classesCol().doc(classCode);
  let before = null, after = null; // what the teacher changed, for the owners' notification
  await fdb.runTransaction(async (t) => {
    before = null; after = null; // reset every attempt — this callback can be retried
    const snap = await t.get(classRef);
    if (!snap.exists || snap.data().archived || snap.data().cvDeletionPending) throw new Error("This class is no longer available.");
    const cls = withNewModuleDefaults(snap.data());
    const existing = cls.storeItems.find(i => i.id === itemId);
    if (!existing || existing.archived) throw new Error("This item is no longer in the store.");
    if (expected != null && storeCatalogKey(existing) !== expected) throw new Error("This item changed in another session. Reopen the item to review the latest version.");
    before = { name: existing.name, price: existing.price, stars: existing.stars || 0, effect: existing.effect || "",
               description: existing.description || "", countsNetWorth: existing.countsNetWorth !== false };
    Object.assign(existing, clean);
    if (existing.price !== before.price) delete existing.preCrisisPrice;
    // Re-derive what's left from the new bank total minus units already
    // sold (e.g. bank set to 5, 2 already sold -> 3 left), rather than
    // setting remaining stock straight to the entered number. Floored at
    // 0 in case the teacher lowers the bank below what's already sold.
    existing.stock = clean.stockTotal === null ? null : Math.max(0, clean.stockTotal - (Number(existing.sold) || 0));
    t.update(classRef, { storeItems: cls.storeItems });
    after = { name: existing.name, price: existing.price, stars: existing.stars || 0, effect: existing.effect || "",
              description: existing.description || "", countsNetWorth: existing.countsNetWorth };
  });
  if (before && after) {
    const m = fmtMoney, parts = [];
    if (after.name !== before.name) parts.push(`renamed to ${after.name}`);
    if (after.price !== before.price) parts.push(`price ${m(before.price)} → ${m(after.price)}`);
    if (after.stars !== before.stars) parts.push(`lifestyle stars ${before.stars} → ${after.stars}`);
    if (after.effect !== before.effect) parts.push(after.effect ? `effect is now "${after.effect}"` : "its effect was removed");
    if (after.countsNetWorth !== before.countsNetWorth) parts.push(after.countsNetWorth ? "it now counts towards your net worth" : "it no longer counts towards your net worth");
    if (after.description !== before.description) parts.push("its description changed");
    if (parts.length) {
      try {
        const owners = await t29StudentsWhere(classCode, s => (s.storeItems || []).includes(itemId));
        const priceUp = after.price > before.price;
        await t29NotifyStudents(classCode, { to: owners, icon: "cart", tone: after.price === before.price ? "gold" : (priceUp ? "mint" : "coral"),
          title: `Your teacher changed ${before.name}, which you own`, body: parts.join("; ") + ".", href: "store" });
      } catch (error) { console.warn("Store change notice could not be sent", error); }
    }
  }
}
// Removing an item from the store no longer deletes its record outright —
// it's archived instead (hidden from the buyable list) so that students who
// already own one can still sell it back for a refund, and it still counts
// toward lifestyle rating / net worth as before.
async function removeStoreItem(classCode, itemId, expected) {
  const classRef = classesCol().doc(classCode);
  let gone = null;
  await fdb.runTransaction(async (t) => {
    gone = null; // reset every attempt — this callback can be retried
    const snap = await t.get(classRef);
    if (!snap.exists || snap.data().archived || snap.data().cvDeletionPending) throw new Error("This class is no longer available.");
    const cls = withNewModuleDefaults(snap.data());
    const item = cls.storeItems.find(i => i.id === itemId);
    if (!item || item.archived) throw new Error("This item is no longer in the store.");
    if (expected != null && storeCatalogKey(item) !== expected) throw new Error("This item changed. Review the current item before removing it.");
    item.archived = true;
    t.update(classRef, { storeItems: cls.storeItems });
    gone = item.name;
  });
  if (gone) {
    try {
      const owners = await t29StudentsWhere(classCode, s => (s.storeItems || []).includes(itemId));
      await t29NotifyStudents(classCode, { to: owners, icon: "cart", tone: "gold",
        title: `Your teacher removed ${gone} from the store`,
        body: "You still own the one you bought, but nobody can buy it any more.", href: "store" });
    } catch (error) { console.warn("Store removal notice could not be sent", error); }
  }
}
// Saves the teacher's chosen display order. The array order of
// cls.storeItems IS the order students see. Archived items keep their
// slots; only the live items are rearranged into `orderedIds` order (any
// live item not listed, e.g. added a moment ago, is kept at the end).
// Optionally saves the sort mode in the same transaction.
async function reorderStoreItems(classCode, orderedIds, sortMode) {
  const classRef = classesCol().doc(classCode);
  await fdb.runTransaction(async (t) => {
    const snap = await t.get(classRef);
    if (!snap.exists || snap.data().archived || snap.data().cvDeletionPending) throw new Error("This class is no longer available.");
    const cls = withNewModuleDefaults(snap.data());
    const byId = new Map(cls.storeItems.map(i => [i.id, i]));
    const seen = new Set();
    const ordered = [];
    (orderedIds || []).forEach(id => {
      const it = byId.get(id);
      if (it && !it.archived && !seen.has(id)) { seen.add(id); ordered.push(it); }
    });
    cls.storeItems.forEach(it => { if (!it.archived && !seen.has(it.id)) ordered.push(it); });
    let k = 0;
    cls.storeItems = cls.storeItems.map(it => it.archived ? it : ordered[k++]);
    const upd = { storeItems: cls.storeItems };
    if (sortMode) upd.storeSortMode = sortMode;
    t.update(classRef, upd);
  });
}
async function setStoreSortMode(classCode, mode) {
  const allowed = ["manual", "name-asc", "name-desc", "price-asc", "price-desc", "stars-desc", "stock-asc", "sold-desc"];
  if (!allowed.includes(mode)) throw new Error("Unknown sort mode");
  const ref = classesCol().doc(classCode);
  await fdb.runTransaction(async t => {
    const snap = await t.get(ref);
    if (!snap.exists || snap.data().archived || snap.data().cvDeletionPending) throw new Error("This class is no longer available.");
    t.update(ref, { storeSortMode: mode });
  });
}
/* ===================== What each store unit cost (caps sell-back refunds) =====================
   Selling back used to refund a flat 80% of the LIST price, so anything bought for less than
   that (a voucher, a life voucher, a card discount) could be sold straight back at a profit.
   user.storePaid[itemId] now holds what each owned unit actually cost, lowest first, and a
   student's own sell-back refunds the lower of 80% of list and what that unit cost.
   Units with no record (gifts from the teacher, items bought before this existed) keep the
   plain 80%-of-list refund. A unit that changes hands on the Trade Centre carries its cost
   with it, so trading it can't be used to wash the discount away. */
function storePaidList(user, itemId) {
  const owned = (user.storeItems || []).filter(id => id === itemId).length;
  const raw = (user.storePaid && user.storePaid[itemId]) || [];
  // Units that left some other way (a teacher took one) leave stale records: keep the cheapest.
  return (Array.isArray(raw) ? raw : []).map(Number).filter(n => isFinite(n) && n >= 0).sort((a, b) => a - b).slice(0, owned);
}
function storePaidSet(user, itemId, list) {
  user.storePaid = Object.assign({}, user.storePaid || {});
  if (list.length) user.storePaid[itemId] = list; else delete user.storePaid[itemId];
}
// Call AFTER the units were pushed onto user.storeItems. Returns true if user.storePaid changed.
function storePaidAdd(user, itemId, total, qty) {
  const cents = Math.round(Number(total) * 100);
  if (user.role === "teacher" || !Number.isSafeInteger(cents) || cents < 0) return false;
  const base = Math.floor(cents / qty), extra = cents % qty;
  const list = storePaidList(user, itemId);
  for (let i = 0; i < qty; i++) list.push((base + Number(i < extra)) / 100);
  storePaidSet(user, itemId, list.sort((a, b) => a - b));
  return true;
}
// What the next unit of this item would refund if the student sold it back now.
function storeNextRefund(user, item) {
  const flat = Math.round(Number(item.price) * 0.8 * 100) / 100;
  const list = storePaidList(user, item.id);
  return list.length ? Math.min(flat, list[0]) : flat;
}
// Button/confirm wording: "80%" normally, the dollar amount when what they paid is lower.
function storeRefundLabel(user, item) {
  const flat = Math.round(Number(item.price) * 0.8 * 100) / 100;
  const now = storeNextRefund(user, item);
  return now < flat ? fmtMoney(now) : "80%";
}
function storeCashAfter(user, change) {
  const cents = Math.round(Number(user.balance ?? 0) * 100) + Math.round(change * 100);
  if (!Number.isSafeInteger(cents)) throw new Error("INVALID_AMOUNT");
  return cents / 100;
}
function checkStoreCheckout(cls, user, username, classCode) {
  if (cls.archived || cls.cvDeletionPending || user.cvDeletionPending || user.classCode !== classCode) throw new Error("UNAVAILABLE");
  if (user.role === "student" && isModuleLockedForStudentFromData(cls, user, username, "store")) throw new Error("LOCKED");
}
function validStorePrice(price) { return price != null && Number(price) >= 0 && Number.isSafeInteger(Math.round(Number(price) * 100)); }
function storeCheckoutError(error) {
  if (error.message === "UNAVAILABLE") return "Your account or class is no longer available.";
  if (error.message === "LOCKED") return "The Store is locked right now. Check your dashboard for what's needed to unlock it.";
  if (error.message === "INVALID_AMOUNT") return "The price or balance cannot safely be used for this purchase. Ask your teacher to check it.";
  return "";
}

// opts = { useCard, voucherId } — pay with the credit card and/or use a card voucher.
async function buyStoreItem(username, classCode, itemId, qty, opts) {
  opts = opts || {};
  qty = Math.floor(Number(qty)) || 1;
  if (qty < 1) qty = 1;
  qty = Math.min(qty, 999); // each unit is pushed onto the user's doc, so an absurd qty could hang the tab or blow Firestore's 1 MB doc limit
  const userRef = usersCol().doc(username);
  const classRef = classesCol().doc(classCode);
  let limMsg = "";
  try {
    await fdb.runTransaction(async (t) => {
      const userSnap = await t.get(userRef);
      const classSnap = await t.get(classRef);
      if (!userSnap.exists || !classSnap.exists) throw new Error("NOT_FOUND");
      const user = userSnap.data();
      const cls = withNewModuleDefaults(classSnap.data());
      checkStoreCheckout(cls, user, username, classCode);
      let voucherNote = "";
      const item = cls.storeItems.find(i => i.id === itemId);
      if (!item || item.archived) throw new Error("NOT_FOUND");
      if (!validStorePrice(item.price) || !validStorePrice(Number(item.price) * qty)) throw new Error("INVALID_AMOUNT");
      if (item.stock != null && item.stock < qty) throw new Error("OUT");
      if (user.role !== "teacher" && storeBuyRoom(user, item) < qty) { limMsg = storeLimitError(user, item); throw new Error("LIMITED"); }
      // No store tax — the price shown is what's paid.
      const isTeacher = user.role === "teacher";
      const usedCard = !!opts.useCard && !isTeacher;
      // The class-store card discount needs the WHOLE bill on the card; a split gets cashback only.
      const pr = cardStorePricing(user, cls, item.price, qty, usedCard && !opts.split, isTeacher ? "" : opts.voucherId, nzDateKey(), isTeacher ? "" : opts.lifeVoucherId);
      if (opts.voucherId && !isTeacher && !pr.voucher) throw new Error("VOUCHER");
      if (opts.lifeVoucherId && !isTeacher && !pr.lifeVoucher) throw new Error("LIFEV");
      if (pr.lifeVoucher) lifeConsumeVoucher(user, "store", pr.lifeVoucher.id);
      const total = pr.total;
      const payRes = isTeacher ? { card: 0, cash: total }
        : cardPayInTxn(user, cls, total, { useCard: usedCard, split: !!opts.split, cardMax: opts.cardMax }, true);
      if (pr.voucher) { cardConsumeVoucher(user.creditCard, pr.voucher); voucherNote = ` (${pr.voucher.label} voucher saved ${fmtMoney(pr.voucher.saves)})`; }
      if (pr.lifeVoucher) voucherNote += ` (${pr.lifeVoucher.pct}% life voucher: ${pr.lifeVoucher.name})`;
      if (item.stock != null) item.stock -= qty;
      item.sold = (Number(item.sold) || 0) + qty;
      user.storeItems = user.storeItems || [];
      for (let i = 0; i < qty; i++) user.storeItems.push(itemId);
      if (!isTeacher) storeBoughtAdd(user, itemId, qty);
      const paidTouched = storePaidAdd(user, itemId, total, qty);
      const entries = purchaseTxnParts(username, payRes, null, { type: "store-buy",
        note: `Bought from store: ${item.name}${qty > 1 ? ` ×${qty}` : ""}${voucherNote}` }).map(buildLedgerEntry);
      if (!isTeacher) {
        const patch = { balance: storeCashAfter(user, -payRes.cash), storeItems: user.storeItems,
          ...reportFieldsForLedger(user, username, cls.txns, entries) };
        if (payRes.card > 0 || pr.voucher) patch.creditCard = user.creditCard;
        if (pr.lifeVoucher) patch.lifeVoucherUsed = user.lifeVoucherUsed;
        if (paidTouched) patch.storePaid = user.storePaid;
        if (user.storeBought) patch.storeBought = user.storeBought;
        t.update(userRef, patch);
      }
      else t.update(userRef, { storeItems: user.storeItems });
      t.update(classRef, { storeItems: cls.storeItems, txns: appendBudgetLedger(t, classRef, cls, entries) });
    });
  } catch (e) {
    const checkoutError = storeCheckoutError(e);
    if (checkoutError) return { ok: false, error: checkoutError };
    { const cm = cardPayError(e); if (cm) return { ok: false, error: cm }; }
    if (e.message === "OUT") return { ok: false, error: "Not enough stock left for that quantity." };
    if (e.message === "LIMITED") return { ok: false, error: limMsg || "You've reached your limit for that item." };
    if (e.message === "BROKE") return { ok: false, error: "You don't have enough money for that." };
    if (e.message === "LIMIT") return { ok: false, error: "That would go over your credit card limit." };
    if (e.message === "NOCARD") return { ok: false, error: "Your credit card isn't available. Pay with cash instead." };
    if (e.message === "VOUCHER") return { ok: false, error: "That voucher isn't valid any more. Pick another or none." };
    if (e.message === "LIFEV") return { ok: false, error: "That life voucher isn't available any more (already used this week?). Pick another or none." };
    return { ok: false, error: "Something went wrong. Please try again." };
  }
  return { ok: true, qty };
}

// Checks out a whole cart as ONE transaction (all-or-nothing): one price, one
// voucher, one card charge (so spend-and-earn judges the cart total as a single
// purchase), one receipt. lines = [{ id, qty }]; opts as for buyStoreItem.
async function buyStoreCart(username, classCode, lines, opts) {
  opts = opts || {};
  const want = new Map();
  (lines || []).forEach(l => {
    const q = Math.floor(Number(l && l.qty)) || 0;
    if (l && l.id && q > 0) want.set(l.id, (want.get(l.id) || 0) + q);
  });
  if (!want.size) return { ok: false, error: "Your cart is empty." };
  const totalQty = [...want.values()].reduce((sum, qty) => sum + qty, 0);
  if (!Number.isSafeInteger(totalQty) || totalQty > 999) return { ok: false, error: "Buy up to 999 units at a time. Remove some items and try again." };
  const userRef = usersCol().doc(username);
  const classRef = classesCol().doc(classCode);
  let failName = "", paid = 0, limMsg = "";
  try {
    await fdb.runTransaction(async (t) => {
      const userSnap = await t.get(userRef);
      const classSnap = await t.get(classRef);
      if (!userSnap.exists || !classSnap.exists) throw new Error("NOT_FOUND");
      const user = userSnap.data();
      const cls = withNewModuleDefaults(classSnap.data());
      checkStoreCheckout(cls, user, username, classCode);
      let voucherNote = "";
      const names = [];
      let base = 0;
      const picked = [];
      for (const [id, qty] of want) {
        const item = cls.storeItems.find(i => i.id === id);
        if (!item || item.archived) throw new Error("NOT_FOUND");
        if (!validStorePrice(item.price)) throw new Error("INVALID_AMOUNT");
        if (item.stock != null && item.stock < qty) { failName = item.name; throw new Error("OUT"); }
        if (user.role !== "teacher" && storeBuyRoom(user, item) < qty) { limMsg = storeLimitError(user, item) + " Nothing was bought."; throw new Error("LIMITED"); }
        picked.push({ item, qty });
        base += Number(item.price) * qty;
        names.push(`${item.name}${qty > 1 ? ` ×${qty}` : ""}`);
      }
      if (!validStorePrice(base)) throw new Error("INVALID_AMOUNT");
      const isTeacher = user.role === "teacher";
      const usedCard = !!opts.useCard && !isTeacher;
      // Same pricing as a single purchase, applied to the whole basket (one voucher, one card discount).
      const pr = cardStorePricing(user, cls, base, 1, usedCard && !opts.split, isTeacher ? "" : opts.voucherId, nzDateKey(), isTeacher ? "" : opts.lifeVoucherId);
      if (opts.voucherId && !isTeacher && !pr.voucher) throw new Error("VOUCHER");
      if (opts.lifeVoucherId && !isTeacher && !pr.lifeVoucher) throw new Error("LIFEV");
      if (pr.lifeVoucher) lifeConsumeVoucher(user, "store", pr.lifeVoucher.id);
      const total = pr.total;
      if (opts.expectedTotal != null && cardRound(opts.expectedTotal) !== total) throw new Error("PRICE_CHANGED");
      const payRes = isTeacher ? { card: 0, cash: total }
        : cardPayInTxn(user, cls, total, { useCard: usedCard, split: !!opts.split, cardMax: opts.cardMax }, true);
      if (pr.voucher) { cardConsumeVoucher(user.creditCard, pr.voucher); voucherNote = ` (${pr.voucher.label} voucher saved ${fmtMoney(pr.voucher.saves)})`; }
      if (pr.lifeVoucher) voucherNote += ` (${pr.lifeVoucher.pct}% life voucher: ${pr.lifeVoucher.name})`;
      user.storeItems = user.storeItems || [];
      let paidTouched = false;
      let subtotal = 0, assignedCents = 0;
      const totalCents = Math.round(total * 100);
      picked.forEach(({ item, qty }) => {
        if (item.stock != null) item.stock -= qty;
        item.sold = (Number(item.sold) || 0) + qty;
        for (let i = 0; i < qty; i++) user.storeItems.push(item.id);
        if (!isTeacher) storeBoughtAdd(user, item.id, qty);
        subtotal += Number(item.price) * qty;
        const throughLine = base > 0 ? Math.round(totalCents * (subtotal / base)) : 0;
        if (storePaidAdd(user, item.id, (throughLine - assignedCents) / 100, qty)) paidTouched = true;
        assignedCents = throughLine;
      });
      const entries = purchaseTxnParts(username, payRes, null, { type: "store-buy",
        note: `Bought from store: ${names.join(", ")}${voucherNote}` }).map(buildLedgerEntry);
      paid = total;
      if (!isTeacher) {
        const patch = { balance: storeCashAfter(user, -payRes.cash), storeItems: user.storeItems,
          ...reportFieldsForLedger(user, username, cls.txns, entries) };
        if (payRes.card > 0 || pr.voucher) patch.creditCard = user.creditCard;
        if (pr.lifeVoucher) patch.lifeVoucherUsed = user.lifeVoucherUsed;
        if (paidTouched) patch.storePaid = user.storePaid;
        if (user.storeBought) patch.storeBought = user.storeBought;
        t.update(userRef, patch);
      } else t.update(userRef, { storeItems: user.storeItems });
      t.update(classRef, { storeItems: cls.storeItems, txns: appendBudgetLedger(t, classRef, cls, entries) });
    });
  } catch (e) {
    const checkoutError = storeCheckoutError(e);
    if (checkoutError) return { ok: false, error: checkoutError };
    { const cm = cardPayError(e); if (cm) return { ok: false, error: cm }; }
    if (e.message === "OUT") return { ok: false, error: `Not enough stock left for ${failName || "one of the items"}. Nothing was bought.` };
    if (e.message === "LIMITED") return { ok: false, error: limMsg || "You've reached your limit for one of those items. Nothing was bought." };
    if (e.message === "BROKE") return { ok: false, error: "You don't have enough money for that." };
    if (e.message === "NOT_FOUND") return { ok: false, error: "One of those items isn't in the store any more. Nothing was bought." };
    if (e.message === "PRICE_CHANGED") return { ok: false, error: "The total changed. Review the updated price before checking out again." };
    if (e.message === "VOUCHER") return { ok: false, error: "That voucher isn't valid any more. Pick another or none." };
    if (e.message === "LIFEV") return { ok: false, error: "That life voucher isn't available any more (already used this week?). Pick another or none." };
    return { ok: false, error: "Something went wrong. Please try again." };
  }
  return { ok: true, qty: totalQty, total: paid };
}

// Sell back one unit of an owned store item: 80% of its base price, but never more than the
// student paid for that unit (see storePaidList). A teacher-chosen `rate` skips that cap.
// Removes it from the student's owned items (which also reduces their
// lifestyle rating automatically, since that's computed live from
// user.storeItems) and restocks it if the item has limited stock.
// Teacher-only: gift a store item to a student for free, ignoring price
// and stock entirely (even if the item shows 0 left). Doesn't touch the
// item's stock/sold counters, since this is a manual override outside
// the normal buy/sell accounting.
async function giveFreeStoreItem(classCode, username, itemId) {
  const userRef = usersCol().doc(username);
  const classRef = classesCol().doc(classCode);
  let itemName = "";
  try {
    await fdb.runTransaction(async (t) => {
      const userSnap = await t.get(userRef);
      const classSnap = await t.get(classRef);
      if (!userSnap.exists || !classSnap.exists) throw new Error("NOT_FOUND");
      const user = userSnap.data();
      const cls = withNewModuleDefaults(classSnap.data());
      const item = cls.storeItems.find(i => i.id === itemId);
      if (!item) throw new Error("NOT_FOUND");
      itemName = item.name;
      user.storeItems = user.storeItems || [];
      user.storeItems.push(itemId);
      t.update(userRef, { storeItems: user.storeItems });
      const receipt = buildLedgerEntry({ type: "store-gift", to: username, amount: 0, note: `Given for free by teacher: ${itemName}` });
      t.update(classRef, { txns: appendBudgetLedger(t, classRef, cls, [receipt]) });
    });
  } catch (e) {
    return { ok: false, error: "Something went wrong. Please try again." };
  }
  await t29NotifyStudents(classCode, { to: username, icon: "cart", tone: "mint",
    title: `Your teacher gave you ${itemName} for free`, body: "It is now in your belongings.", href: "store" });
  return { ok: true };
}

async function sellStoreItem(username, classCode, itemId, rate, expectedRefund) {
  const userRef = usersCol().doc(username);
  const classRef = classesCol().doc(classCode);
  let payout;
  try {
    payout = await fdb.runTransaction(async (t) => {
      const userSnap = await t.get(userRef);
      const classSnap = await t.get(classRef);
      if (!userSnap.exists || !classSnap.exists) throw new Error("NOT_FOUND");
      const user = userSnap.data();
      const cls = withNewModuleDefaults(classSnap.data());
      if (cls.archived || cls.cvDeletionPending || user.cvDeletionPending || user.classCode !== classCode) throw new Error("UNAVAILABLE");
      const item = cls.storeItems.find(i => i.id === itemId);
      if (!item) throw new Error("NOT_FOUND");
      user.storeItems = user.storeItems || [];
      const idx = user.storeItems.indexOf(itemId);
      if (idx === -1) throw new Error("NOT_OWNED");
      const basis = storePaidList(user, itemId); // before the splice, while the unit still counts as owned
      user.storeItems.splice(idx, 1);
      const effectiveRate = rate !== undefined ? rate : 0.8;
      const flat = Math.round(item.price * effectiveRate * 100) / 100;
      if (!Number.isSafeInteger(Math.round(flat * 100)) || flat < 0) throw new Error("BAD_REFUND");
      const cost = rate === undefined ? basis.shift() : basis.pop();
      const capped = rate === undefined && cost < flat;
      const payout = capped ? cost : flat;
      if (expectedRefund != null && payout !== expectedRefund) throw new Error("PRICE_CHANGED");
      if (cost !== undefined) storePaidSet(user, itemId, basis);
      item.sold = Math.max(0, (item.sold || 0) - 1);
      if (item.stock != null) item.stock = Number.isFinite(item.stockTotal) ? Math.max(0, item.stockTotal - item.sold) : item.stock + 1;
      const entry = buildLedgerEntry({ type: "store-sell", to: username, amount: payout,
        note: `Sold back to store: ${item.name} (${capped ? "refund capped at what you paid" : Math.round(effectiveRate * 100) + "% refund"})`,
        ...(cost !== undefined ? { costBasisSold: cost } : {}) });
      const isTeacher = user.role === "teacher";
      const sellPatch = { storeItems: user.storeItems };
      if (cost !== undefined) sellPatch.storePaid = user.storePaid;
      if (!isTeacher) Object.assign(sellPatch, { balance: storeCashAfter(user, payout) },
        reportFieldsForLedger(user, username, cls.txns, [entry]));
      t.update(userRef, sellPatch);
      t.update(classRef, { storeItems: cls.storeItems, txns: appendBudgetLedger(t, classRef, cls, [entry]) });
      return payout;
    });
  } catch (e) {
    if (e.message === "NOT_OWNED") return { ok: false, error: "You don't own that item." };
    if (e.message === "PRICE_CHANGED") return { ok: false, stale: true, error: "The refund changed. Review the updated amount before selling." };
    if (e.message === "UNAVAILABLE") return { ok: false, error: "Your account or class is no longer available." };
    if (e.message === "INVALID_AMOUNT") return { ok: false, error: "The refund cannot safely be added to your balance. Ask your teacher to check it." };
    return { ok: false, error: "Something went wrong. Please try again." };
  }
  return { ok: true, payout };
}

// Same as sellStoreItem, but removes `qty` units of the same item in one
// transaction and logs a single combined activity entry instead of one
// per unit. Used by the teacher's bulk-remove control on a student's
// profile. Silently caps qty at how many the student actually owns.
async function sellStoreItemBulk(username, classCode, itemId, qty, rate) {
  qty = Math.max(1, Math.floor(Number(qty)) || 1);
  const userRef = usersCol().doc(username);
  const classRef = classesCol().doc(classCode);
  let sale;
  try {
    sale = await fdb.runTransaction(async (t) => {
      const userSnap = await t.get(userRef);
      const classSnap = await t.get(classRef);
      if (!userSnap.exists || !classSnap.exists) throw new Error("NOT_FOUND");
      const user = userSnap.data();
      const cls = withNewModuleDefaults(classSnap.data());
      if (cls.archived || cls.cvDeletionPending || user.cvDeletionPending || user.classCode !== classCode) throw new Error("UNAVAILABLE");
      const item = cls.storeItems.find(i => i.id === itemId);
      if (!item) throw new Error("NOT_FOUND");
      user.storeItems = user.storeItems || [];
      const ownedCount = user.storeItems.filter(id => id === itemId).length;
      if (ownedCount === 0) throw new Error("NOT_OWNED");
      const removedCount = Math.min(qty, ownedCount);
      const effectiveRate = rate !== undefined ? rate : 0.8;
      const perUnitPayout = Math.round(item.price * effectiveRate * 100) / 100;
      if (!Number.isSafeInteger(Math.round(perUnitPayout * 100)) || perUnitPayout < 0) throw new Error("BAD_REFUND");
      const basis = storePaidList(user, itemId); // same cost records as sellStoreItem
      const hadPaid = basis.length > 0;
      let sum = 0, basisSum = 0, costKnown = 0;
      for (let i = 0; i < removedCount; i++) {
        const idx = user.storeItems.indexOf(itemId);
        user.storeItems.splice(idx, 1);
        const cost = rate === undefined ? basis.shift() : basis.pop();
        if (cost !== undefined) { basisSum += cost; costKnown++; }
        sum += rate === undefined && cost !== undefined ? Math.min(perUnitPayout, cost) : perUnitPayout;
      }
      item.sold = Math.max(0, (item.sold || 0) - removedCount);
      if (item.stock != null) item.stock = Number.isFinite(item.stockTotal) ? Math.max(0, item.stockTotal - item.sold) : item.stock + removedCount;
      if (hadPaid) storePaidSet(user, itemId, basis);
      const totalPayout = Math.round(sum * 100) / 100;
      const entry = buildLedgerEntry({ type: "store-sell", to: username, amount: totalPayout,
        note: `Sold back to store: ${item.name} ×${removedCount} (${Math.round(effectiveRate * 100)}% refund)`,
        ...(costKnown === removedCount ? { costBasisSold: Math.round(basisSum * 100) / 100 } : {}) });
      const isTeacher = user.role === "teacher";
      const sellPatch = { storeItems: user.storeItems };
      if (hadPaid) sellPatch.storePaid = user.storePaid;
      if (!isTeacher) Object.assign(sellPatch, { balance: storeCashAfter(user, totalPayout) },
        reportFieldsForLedger(user, username, cls.txns, [entry]));
      t.update(userRef, sellPatch);
      t.update(classRef, { storeItems: cls.storeItems, txns: appendBudgetLedger(t, classRef, cls, [entry]) });
      return { ok: true, payout: totalPayout, removed: removedCount };
    });
  } catch (e) {
    if (e.message === "NOT_OWNED") return { ok: false, error: "You don't own that item." };
    if (e.message === "UNAVAILABLE") return { ok: false, error: "The account or class is no longer available." };
    if (e.message === "INVALID_AMOUNT") return { ok: false, error: "The refund cannot safely be added to this balance." };
    return { ok: false, error: "Something went wrong. Please try again." };
  }
  return sale;
}

/* ===================== Life module =====================
   Teacher-defined "life event" templates (cls.lifeItems), each bundling
   any mix of benefits. Granting one to a student (grantLifeItem) copies a
   snapshot of the template's benefits onto user.lifeItems — a student can
   hold any number of these at once and their effects stack (see
   getLifeBenefitTotals, used everywhere a benefit actually applies). */
// Each life item template also carries its own allowance frequency —
// "weekly" (default: paid alongside the class's normal Pay Day, see
// _payStudentWeeklyLifeAllowance) or "daily" (paid once per calendar day
// regardless of Pay Day, see _payStudentDailyLifeAllowance). Only the
// allowance benefit cares about this; every other benefit (income %,
// discounts, lifestyle points, tax cut) applies continuously either way.
function normalizeLifeFrequency(f) {
  return f === "daily" ? "daily" : "weekly";
}
// Plain-English "A → B" list of what differs between two sets of life-event benefits.
function lifeBenefitChangeParts(a, b) {
  const labels = {
    cashOnce: ["one-off cash", v => fmtMoney(v)], allowance: ["allowance", v => fmtMoney(v)],
    incomePercent: ["income boost", v => v + "%"], discountStore: ["weekly store voucher", v => v + "%"],
    discountTransport: ["weekly transport voucher", v => v + "%"], discountProperty: ["weekly property voucher", v => v + "%"],
    discountInsurance: ["weekly insurance voucher", v => v + "%"], lifestylePoints: ["lifestyle points", v => String(v)],
    taxCutPercent: ["wage tax cut", v => v + "%"]
  };
  const parts = [];
  Object.keys(labels).forEach(k => {
    const x = Number((a || {})[k]) || 0, y = Number((b || {})[k]) || 0;
    if (x !== y) parts.push(`${labels[k][0]} ${labels[k][1](x)} → ${labels[k][1](y)}`);
  });
  return parts;
}
function sanitizeLifeBenefits(b) {
  b = b || {};
  const num = v => { const n = Number(v); return isFinite(n) ? n : 0; };
  return {
    cashOnce: num(b.cashOnce),                                  // one-time, paid the moment it's granted
    allowance: Math.max(0, num(b.allowance)),                   // recurring $, paid alongside every pay day
    incomePercent: num(b.incomePercent),                        // % added to job wages + side hustle pay (can be negative)
    discountStore: Math.max(0, Math.min(95, num(b.discountStore))),
    discountTransport: Math.max(0, Math.min(95, num(b.discountTransport))),
    discountProperty: Math.max(0, Math.min(95, num(b.discountProperty))),
    discountInsurance: Math.max(0, Math.min(95, num(b.discountInsurance))),
    lifestylePoints: num(b.lifestylePoints),                    // flat add to lifestyle rating (can be negative)
    taxCutPercent: Math.max(0, Math.min(95, num(b.taxCutPercent))) // % knocked off the student's wage tax bill
  };
}
// Sums every benefit across all of a student's currently-held life items.
// Percentage fields are clamped after summing so stacking several
// generous items can't push a discount to/past 100% or flip income
// negative in a runaway way. Safe to call with a bare user doc (or one
// with no lifeItems at all) from anywhere in this file.
function getLifeBenefitTotals(user) {
  const items = (user && user.lifeItems) || [];
  const totals = { allowance: 0, incomePercent: 0, discountStore: 0, discountTransport: 0, discountProperty: 0, discountInsurance: 0, lifestylePoints: 0, taxCutPercent: 0 };
  items.forEach(it => {
    const b = it.benefits || {};
    Object.keys(totals).forEach(k => { totals[k] += Number(b[k]) || 0; });
  });
  ["discountStore", "discountTransport", "discountProperty", "discountInsurance", "taxCutPercent"].forEach(k => {
    totals[k] = Math.min(95, Math.max(0, totals[k]));
  });
  totals.incomePercent = Math.max(-95, totals.incomePercent);
  return totals;
}
// Sums just the allowance from a student's life items that match one
// frequency ("weekly" or "daily"), so the two payout jobs (weekly, inside
// Pay Day; daily, _payStudentDailyLifeAllowance) each only pay their own
// slice and never double up on the other's items.
function getLifeAllowanceByFrequency(user, frequency) {
  const items = (user && user.lifeItems) || [];
  let total = 0;
  items.forEach(it => {
    if (normalizeLifeFrequency(it.frequency) !== frequency) return;
    total += Number((it.benefits || {}).allowance) || 0;
  });
  return Math.round(total * 100) / 100;
}
// ---- Weekly life vouchers ----
// A life item's store / transport / property / insurance % is no longer an
// always-on discount. Each week it gives the student ONE voucher per category,
// picked at checkout (like a credit card voucher) and used once. A voucher is
// available until the end of the NZ ISO week (isoWeekKey) and is then
// replaced by a fresh one. Used vouchers are stamped on the student's own doc
// as user.lifeVoucherUsed = { "<lifeItemId>:<category>": "<isoWeekKey>" }.
// Only students get vouchers (a teacher's own prices stay full price).
function lifeVoucherBenefitKey(category) { return "discount" + category.charAt(0).toUpperCase() + category.slice(1); }
function lifeUsableVouchers(user, category) {
  if (!user || user.role === "teacher") return [];
  const wk = isoWeekKey(), used = user.lifeVoucherUsed || {}, key = lifeVoucherBenefitKey(category), out = [];
  (user.lifeItems || []).forEach(it => {
    const pct = Math.max(0, Math.min(95, Number((it.benefits || {})[key]) || 0));
    if (!pct) return;
    const id = it.id + ":" + category;
    if (used[id] === wk) return;
    out.push({ id, itemName: it.name || "Life event", pct, category });
  });
  return out;
}
function lifeFindVoucher(user, category, voucherId) {
  return voucherId ? (lifeUsableVouchers(user, category).find(v => v.id === voucherId) || null) : null;
}
// Price after the chosen life voucher (or the plain price if none / invalid).
function applyLifeDiscount(user, category, baseAmount, voucherId) {
  const base = Math.round((Number(baseAmount) || 0) * 100) / 100;
  const v = lifeFindVoucher(user, category, voucherId);
  if (!v || !(base > 0)) return base;
  return Math.round(base * (1 - v.pct / 100) * 100) / 100;
}
// Marks the voucher used on the in-memory user doc. The caller must write
// user.lifeVoucherUsed back in the SAME transaction. Last week's stamps are
// dropped here so the map never grows. Returns false if it isn't valid.
function lifeConsumeVoucher(user, category, voucherId) {
  const v = lifeFindVoucher(user, category, voucherId);
  if (!v) return false;
  const wk = isoWeekKey(), old = user.lifeVoucherUsed || {}, next = {};
  Object.keys(old).forEach(k => { if (old[k] === wk) next[k] = wk; });
  next[v.id] = wk;
  user.lifeVoucherUsed = next;
  return true;
}
// Browse-card price: always the plain price now, plus a small badge when the
// student has a weekly voucher waiting for this category.
function priceWithLifeDiscount(user, category, baseAmount) {
  const base = Math.round((Number(baseAmount) || 0) * 100) / 100;
  const vs = base > 0 ? lifeUsableVouchers(user, category) : [];
  if (!vs.length) return `<strong>${fmtMoney(base)}</strong>`;
  const best = Math.max.apply(null, vs.map(v => v.pct));
  return `<span class="life-price"><strong>${fmtMoney(base)}</strong><span class="badge lilac">${icon("ticket", 11)}<span class="voucher-label">${best}% voucher ready</span></span></span>`;
}
async function addLifeItem(classCode, item) {
  const classRef = classesCol().doc(classCode);
  await fdb.runTransaction(async (t) => {
    const snap = await t.get(classRef);
    if (!snap.exists) throw new Error("Class not found.");
    const cls = withNewModuleDefaults(snap.data());
    cls.lifeItems.push({
      id: uid("life"),
      name: (item.name || "").trim() || "Untitled life event",
      description: (item.description || "").trim(),
      benefits: sanitizeLifeBenefits(item.benefits),
      frequency: normalizeLifeFrequency(item.frequency)
    });
    t.update(classRef, { lifeItems: cls.lifeItems });
  });
}
// Edits the template AND every student's copy of it, so students who
// already have it get the new benefits from now on. Their one-time cash
// was paid when it was given, so editing it is never paid (or taken back)
// again — their copy keeps the amount they actually got.
// Returns { ok, updated, failed } — failed lists students whose copy
// couldn't be saved (they keep the old version until it's edited again).
async function updateLifeItem(classCode, itemId, item) {
  const classRef = classesCol().doc(classCode);
  const name = (item.name || "").trim() || "Untitled life event";
  const description = (item.description || "").trim();
  const benefits = sanitizeLifeBenefits(item.benefits);
  const frequency = normalizeLifeFrequency(item.frequency);
  let found = false, before = null;
  await fdb.runTransaction(async (t) => {
    found = false; before = null;
    const snap = await t.get(classRef);
    if (!snap.exists) return;
    const cls = withNewModuleDefaults(snap.data());
    const existing = cls.lifeItems.find(i => i.id === itemId);
    if (!existing) return;
    found = true;
    before = { name: existing.name, description: existing.description || "", benefits: existing.benefits || {}, frequency: existing.frequency || "weekly" };
    existing.name = name;
    existing.description = description;
    existing.benefits = benefits;
    existing.frequency = frequency;
    t.update(classRef, { lifeItems: cls.lifeItems });
  });
  if (!found) return { ok: false, updated: 0, failed: [] };

  let updated = 0;
  const failed = [];
  const students = await getClassStudents(classCode);
  for (const s of students) {
    if (!(s.lifeItems || []).some(it => it.templateId === itemId)) continue;
    const userRef = usersCol().doc(s.username);
    try {
      let changed = false;
      await fdb.runTransaction(async (t) => {
        changed = false;
        const snap = await t.get(userRef);
        const classSnap = await t.get(classRef);
        const student = snap.exists ? snap.data() : null;
        const latest = classSnap.exists && (classSnap.data().lifeItems || []).find(i => i.id === itemId);
        if (!student || student.classCode !== classCode || !latest) return;
        const items = student.lifeItems || [];
        items.forEach(it => {
          if (it.templateId !== itemId) return;
          const paidCash = Number((it.benefits || {}).cashOnce) || 0;
          it.name = latest.name;
          it.description = latest.description || "";
          it.benefits = Object.assign({}, latest.benefits, { cashOnce: paidCash });
          it.frequency = normalizeLifeFrequency(latest.frequency);
          changed = true;
        });
        if (changed) t.update(userRef, { lifeItems: items });
      });
      if (changed) updated++;
    } catch (e) {
      console.warn("updateLifeItem: couldn't update " + s.username + "'s copy", e);
      failed.push(s.name || s.username);
    }
  }
  if (before) {
    const parts = [];
    if (name !== before.name) parts.push(`renamed to ${name}`);
    parts.push(...lifeBenefitChangeParts(before.benefits, benefits));
    if (frequency !== before.frequency) parts.push(`paid ${frequency} instead of ${before.frequency}`);
    if (description !== before.description) parts.push("its description changed");
    if (parts.length) {
      const holders = students.filter(s => (s.lifeItems || []).some(it => it.templateId === itemId) && !failed.includes(s.name || s.username)).map(s => s.username);
      await t29NotifyStudents(classCode, { to: holders, icon: "star", tone: "gold",
        title: `Your teacher changed your life event: ${before.name}`, body: parts.join("; ") + ".", href: "life" });
    }
  }
  return { ok: true, updated, failed };
}
// Removing a template only stops it being handed out again — students who
// already have it keep their snapshot of its benefits untouched.
async function removeLifeItem(classCode, itemId) {
  const classRef = classesCol().doc(classCode);
  await fdb.runTransaction(async (t) => {
    const snap = await t.get(classRef);
    if (!snap.exists) return;
    const cls = withNewModuleDefaults(snap.data());
    cls.lifeItems = cls.lifeItems.filter(i => i.id !== itemId);
    t.update(classRef, { lifeItems: cls.lifeItems });
  });
}
// Grants a snapshot of a life item template to a student. Any one-time
// cash benefit is paid immediately; everything else (allowance, income %,
// discounts, lifestyle points, tax cut) takes effect passively wherever
// getLifeBenefitTotals()/applyLifeDiscount() are consulted. Students can
// hold more than one at once — nothing here dedupes against what they
// already have, so giving the same template twice stacks it twice.
async function grantLifeItem(classCode, username, templateId, teacherUsername) {
  const userRef = usersCol().doc(username);
  const classRef = classesCol().doc(classCode);
  let tmpl;
  try {
    await fdb.runTransaction(async (t) => {
      const userSnap = await t.get(userRef);
      const classSnap = await t.get(classRef);
      if (!userSnap.exists || !classSnap.exists) throw new Error("NOT_FOUND");
      const user = userSnap.data();
      if (user.role !== "student" || user.classCode !== classCode) throw new Error("NO_STUDENT");
      const cls = withNewModuleDefaults(classSnap.data());
      tmpl = cls.lifeItems.find(i => i.id === templateId);
      if (!tmpl) throw new Error("NOT_FOUND");
      user.lifeItems = user.lifeItems || [];
      const benefits = sanitizeLifeBenefits(tmpl.benefits);
      const cashOnce = benefits.cashOnce;
      user.lifeItems.push({
        id: uid("life"), templateId: tmpl.id, name: tmpl.name,
        description: tmpl.description || "", benefits,
        frequency: normalizeLifeFrequency(tmpl.frequency),
        grantedAt: nzDateKey(), grantedBy: teacherUsername || null
      });
      const update = { lifeItems: user.lifeItems };
      const entry = buildLedgerEntry({ type: "life-grant", to: username, amount: cashOnce, note: `Life event: ${tmpl.name}` });
      if (cashOnce) update.balance = Math.round((Number(user.balance || 0) + cashOnce) * 100) / 100;
      Object.assign(update, reportFieldsForLedger(user, username, cls.txns || [], [entry]));
      t.update(userRef, update);
      t.update(classRef, { txns: appendBudgetLedger(t, classRef, cls, [entry]) });
    });
  } catch (e) {
    if (e.message === "NOT_FOUND") return { ok: false, error: "That life item no longer exists." };
    if (e.message === "NO_STUDENT") return { ok: false, error: "That student is no longer in this class." };
    return { ok: false, error: "Something went wrong. Please try again." };
  }
  if (username !== teacherUsername) {
    const gp = lifeBenefitChangeParts({}, sanitizeLifeBenefits(tmpl.benefits)).map(s => s.replace(/ 0%? → /, " ").replace(/^(.*?) \$0\.00 → /, "$1 "));
    await t29NotifyStudents(classCode, { to: username, icon: "star", tone: "mint",
      title: `Your teacher gave you a life event: ${tmpl.name}`,
      body: (gp.length ? gp.join("; ") + "." : (tmpl.description || "Check the Life page for the details.")), href: "life" });
  }
  return { ok: true };
}
async function revokeLifeItem(classCode, username, grantId) {
  const userRef = usersCol().doc(username);
  const classRef = classesCol().doc(classCode);
  const item = await fdb.runTransaction(async (t) => {
    const snap = await t.get(userRef);
    const classSnap = await t.get(classRef);
    if (!snap.exists || !classSnap.exists) return null;
    const user = snap.data();
    if (user.classCode !== classCode) return null;
    const items = user.lifeItems || [];
    const found = items.find(i => i.id === grantId);
    if (!found) return null;
    const cls = classSnap.data();
    const entry = buildLedgerEntry({ type: "life-revoke", from: username, amount: 0, note: `Life event removed: ${found.name}` });
    t.update(userRef, { lifeItems: items.filter(i => i.id !== grantId) });
    t.update(classRef, { txns: appendBudgetLedger(t, classRef, cls, [entry]) });
    return found;
  });
  if (item) {
    await t29NotifyStudents(classCode, { to: username, icon: "star", tone: "coral",
      title: `Your teacher removed your life event: ${item.name}`, body: "Its benefits no longer apply to you.", href: "life" });
  }
  return { ok: true };
}

/* ===================== Big events ===================== */
const BIG_EVENT_MODULES = ["income", "property", "transport", "general"];
// "General" isn't tied to any module — it's only valid on "good" events
// (a pure windfall with nothing at stake), since "bad" events need a real
// job/property/vehicle to attach the loss/insurance-claim to.
const BIG_EVENT_ASSET_MODULES = ["income", "property", "transport"];
const MODULE_TO_COVERAGE = { income: "jobs", property: "property", transport: "transport" };

// A student with a bad big event still waiting for an answer has to deal
// with it before they can do anything related to it. They can look at everything, and can put the
// popup away once for a few minutes (see snoozeBigEvent), but until it is answered they can't get
// rid of the kind of thing it is about (sell a vehicle or a property, or sell it on in the Trade
// Centre) or change their insurance — otherwise not paying would cost them nothing. kind is
// "property" or "vehicle". It covers every one of that kind, not just the one the event hit.
// Returns the event holding it, or null.
function pendingBigEventFor(cls, username, kind, assetId) {
  const module = kind === "vehicle" ? "transport" : kind;
  return (cls.bigEventLog || []).find(e => e.studentUser === username && e.status === "pending" && e.module === module) || null;
}
// Whether the student has any bad big event still waiting for an answer.
function hasPendingBigEvent(cls, username) {
  return (cls.bigEventLog || []).some(e => e.studentUser === username && e.status === "pending");
}
// The first bad big event waiting for this student, or null.
function firstPendingBigEvent(cls, username) {
  return (cls.bigEventLog || []).find(e => e.studentUser === username && e.status === "pending") || null;
}
// What a waiting big event holds still, for the pages to show (buttons greyed out, with the reason).
// { locked, event, vehicles, property, insurance }
function bigEventLockFor(cls, username) {
  const waiting = (cls && cls.bigEventLog || []).filter(e => e.studentUser === username && e.status === "pending");
  return {
    locked: waiting.length > 0, event: waiting[0] || null,
    vehicles: waiting.some(e => e.module === "transport"),
    property: waiting.some(e => e.module === "property"),
    insurance: waiting.length > 0
  };
}
const BIG_EVENT_BLOCK_MESSAGE = "You have a big event waiting. Deal with it first (tap the Big event timer to open it), then you can do that.";

/* ---------------- Putting a big event aside for 5 minutes ----------------
   A big event can be dismissed ONCE, for 5 minutes, so the student can check what they need and move
   money between their accounts to pay for it. The moment it is first dismissed the 5 minutes start
   (snoozeUntil, saved on the event so it holds on every page and device). Opening it again from the
   timer doesn't reset anything: it can be dismissed again, but the same clock keeps running, and
   once it reaches zero the popup comes back and can't be dismissed any more. While it is waiting,
   everything in pendingBigEventFor / hasPendingBigEvent above stays locked. Two reminders happen on
   the way: at half time (a reminder popup) and with 1 minute left ("have you moved your money?").
   Each reminder is claimed once, on the event, so it isn't repeated on another page or device. */
const BIG_EVENT_SNOOZE_MS = 5 * 60 * 1000;
const BIG_EVENT_SNOOZE_HALF_MS = 2.5 * 60 * 1000;   // reminder when this much is left
const BIG_EVENT_SNOOZE_FINAL_MS = 60 * 1000;        // "have you moved your money?" when this much is left

// Where an event's 5 minutes stand, as of nowMs:
//   used        — it has been dismissed once already (the clock is running or has run out)
//   running     — the clock is still counting down
//   expired     — the 5 minutes are up: the popup is forced and can't be dismissed
//   remainingMs — what is left (0 when not started or expired)
//   canDismiss  — the popup may be put away (not yet used, or still within the 5 minutes)
function bigEventSnooze(entry, nowMs) {
  const until = Number(entry && entry.snoozeUntil) || 0;
  const now = nowMs === undefined ? trustedNow().getTime() : nowMs;
  const used = until > 0;
  const remainingMs = used ? Math.max(0, until - now) : 0;
  return { used, running: used && remainingMs > 0, expired: used && remainingMs <= 0, remainingMs, canDismiss: !used || remainingMs > 0, total: BIG_EVENT_SNOOZE_MS };
}

// Dismiss a waiting big event. The first time starts the 5 minutes; any time after that, while they
// last, it just confirms the clock that is already running. Once they are up it refuses.
async function snoozeBigEvent(username, classCode, logId) {
  const classRef = classesCol().doc(classCode);
  let snoozeUntil = 0;
  try {
    await fdb.runTransaction(async (t) => {
      snoozeUntil = 0;
      const snap = await t.get(classRef);
      if (!snap.exists) throw new Error("NOT_FOUND");
      const log = withNewModuleDefaults(snap.data()).bigEventLog || [];
      const entry = log.find(e => e.id === logId && e.studentUser === username && e.status === "pending");
      if (!entry) throw new Error("NOT_FOUND");
      const now = trustedNow().getTime();
      if (!entry.snoozeUntil) {
        entry.snoozeStartedAt = now;
        entry.snoozeUntil = now + BIG_EVENT_SNOOZE_MS;
        t.update(classRef, { bigEventLog: log });
      } else if (entry.snoozeUntil <= now) {
        throw new Error("EXPIRED");
      }
      snoozeUntil = entry.snoozeUntil;
    });
  } catch (e) {
    if (e.message === "EXPIRED") return { ok: false, expired: true, error: "Your 5 minutes are up. You need to deal with this now." };
    if (e.message === "NOT_FOUND") return { ok: false, gone: true, error: "That event isn't waiting any more." };
    return { ok: false, error: "Something went wrong. Please try again." };
  }
  return { ok: true, snoozeUntil };
}

// Once-only claim of a reminder: which is "half" (halfway through the 5 minutes) or "final" (1 minute
// left). Returns true ONLY to the single caller that flips it on, so the reminder is shown once, however
// many pages or devices are open. Claiming "final" also uses up "half", so a student who comes back
// late isn't given both reminders at once.
async function claimBigEventReminder(classCode, logId, which) {
  const classRef = classesCol().doc(classCode);
  let won = false;
  await fdb.runTransaction(async (t) => {
    won = false;
    const snap = await t.get(classRef);
    if (!snap.exists) return;
    const log = snap.data().bigEventLog || [];
    const entry = log.find(e => e.id === logId);
    if (!entry || entry.status !== "pending") return;
    if (which === "final") {
      if (entry.snoozeFinalShown) return;
      entry.snoozeFinalShown = true;
      entry.snoozeHalfShown = true;
    } else {
      if (entry.snoozeHalfShown) return;
      entry.snoozeHalfShown = true;
    }
    t.update(classRef, { bigEventLog: log });
    won = true;
  });
  return won;
}

// "general" is only a legal module for "good" events — a "bad" event
// always needs a real asset to threaten/insure, so it silently falls back
// to "income" if someone tries to save a bad event as general (shouldn't
// happen via the UI, but keep the data model honest either way).
function resolveBigEventModule(module, kind) {
  const isGood = kind === "good";
  const allowed = isGood ? BIG_EVENT_MODULES : BIG_EVENT_ASSET_MODULES;
  if (allowed.includes(module)) return module;
  return isGood ? "general" : "income";
}

/* ---------------- A set amount, or a % of the item's present cost ----------------
   Any big or weekly event can cost / pay either a set amount or a percentage
   of what the thing it's about is worth RIGHT NOW (EVENT_PERCENT_BASES):
     income    — the student's weekly wage (their job tier's wage, before tax)
     property  — the market price of the property the event hits
     transport — the price of the vehicle the event hits
   The percentage is turned into a plain dollar amount at the moment the event
   actually happens (revealBigEvent / revealWeeklyEvent), once the property or
   vehicle it hits has been settled, and saved on the log entry. Everything
   after that (paying, insurance claims, popups, history) just sees an
   ordinary amount, and a price that moves later never changes an event that
   has already been issued. */
const EVENT_PERCENT_BASES = ["income", "property", "transport"];
const EVENT_PERCENT_MAX = 1000;

// A percentage for saving: a number between -1000 and 1000 to two decimals, or 0 if it isn't one.
function cleanEventPercent(p) {
  const n = Number(p);
  if (!Number.isFinite(n)) return 0;
  return Math.max(-EVENT_PERCENT_MAX, Math.min(EVENT_PERCENT_MAX, Math.round(n * 100) / 100));
}
// value × percent%, to the cent (rounding half away from zero, so -x% mirrors +x%).
function eventPercentOf(value, percent) {
  const cents = Number(value) * Number(percent);
  return (Math.sign(cents) * Math.round(Math.abs(cents))) / 100 + 0;
}
function eventPercentText(percent) { return `${Math.abs(Number(percent) || 0)}%`; }

// What a percentage is taken from, as it is right now: { value, label } —
// label reads after "of", e.g. "your Honda Civic's present price ($12,000.00)" —
// or null when the student has no such item (or it has no price). For
// property/transport, `assetEntry` says which of their things it is
// ({ assetId, ... }); without one it's their first (see eventAssetNow).
function eventBaseValue(cls, student, base, assetEntry) {
  if (!student) return null;
  if (base === "income") {
    if (!student.jobId) return null;
    const job = (cls.jobs || []).find(j => j.id === student.jobId);
    const tier = job ? getStudentTier(job, student) : null;
    const wage = tier ? Number(tier.wage) || 0 : 0;
    return wage > 0 ? { value: wage, label: `your weekly wage (${fmtMoney(wage)})` } : null;
  }
  if (base === "transport") {
    const v = eventAssetNow(cls, student.username, "transport", assetEntry).vehicle;
    const price = v ? Number(v.price) || 0 : 0;
    return price > 0 ? { value: price, label: `${v.name ? v.name + "'s" : "your vehicle's"} present price (${fmtMoney(price)})` } : null;
  }
  if (base === "property") {
    const p = eventAssetNow(cls, student.username, "property", assetEntry).property;
    const price = p ? Number(p.price) || 0 : 0;
    return price > 0 ? { value: price, label: `${p.name ? p.name + "'s" : "your property's"} present market price (${fmtMoney(price)})` } : null;
  }
  return null;
}
// Whether the student has anything a percentage of that kind could be taken from.
function eventBaseAvailable(cls, student, base, vehicles) {
  if (!student) return false;
  if (base === "income") return !!eventBaseValue(cls, student, "income", null);
  if (base === "transport") return (cls.vehicles || []).some(v => (v.owners || []).includes(student.username) && Number(v.price) > 0 && vehicleInEventScope(v, vehicles));
  if (base === "property") return (cls.properties || []).some(p => p.owner === student.username && Number(p.price) > 0);
  return false;
}

// A big event's cost fields for saving. Percentages only make sense with
// something to take a percentage of, so "general" events are always a set
// amount. A percentage event keeps cost at 0 — the real amount is worked
// out when it happens.
function cleanBigEventCost(ev, module) {
  const percent = EVENT_PERCENT_BASES.includes(module) && ev.costMode === "percent"
    ? Math.abs(cleanEventPercent(ev.costPercent)) : 0;
  if (percent > 0) return { costMode: "percent", costPercent: percent, cost: 0 };
  return { costMode: "fixed", costPercent: null, cost: Math.max(0, Number(ev.cost) || 0) };
}
function bigEventIsPercent(def) {
  return def.costMode === "percent" && Number(def.costPercent) > 0 && EVENT_PERCENT_BASES.includes(def.module);
}

// One big event def from the teacher's form fields (or a ready-made one). Shared by addBigEventDef,
// addBigEventDefs and the base template.
function buildBigEventDef(ev) {
  const kind = ev.kind === "good" ? "good" : "bad";
  const module = resolveBigEventModule(ev.module, kind);
  return {
    id: uid("big"), name: ev.name,
    module,
    kind,
    // What happened (fire, theft, house damage...) decides which insurance types can cover it.
    // Only for bad property/transport events.
    incident: kind === "bad" ? cleanIncident(MODULE_TO_COVERAGE[module], ev.incident) : null,
    // Which property/transport insurance types cover this event and how much each pays out
    // (see insuranceClaimOptions). Empty = any plan of the matching coverage covers the whole cost.
    insuranceCover: kind === "bad" ? cleanInsuranceCover(MODULE_TO_COVERAGE[module],
      ev.insuranceCover, cleanIncident(MODULE_TO_COVERAGE[module], ev.incident), ev.vehicles) : [],
    // Which vehicles a transport event can hit: "cars" (cars and bikes) or "trucks". Trucks only ever
    // get the events made for them.
    vehicles: module === "transport" ? cleanEventVehicles(ev.vehicles) : null,
    ...cleanBigEventCost(ev, module), description: ev.description || "", active: true,
    // Whether NOT paying this event costs the student the related job/property/vehicle. Defaults
    // to true so existing "bad" events keep behaving as before. When false the student only owes
    // the amount (covered by insurance if they have a matching plan). Ignored for "general" events.
    takesAsset: ev.takesAsset === false ? false : true
  };
}
async function addBigEventDef(classCode, ev) {
  return addBigEventDefs(classCode, [ev]);
}
// Teacher: add several big events at once (the recommended set).
async function addBigEventDefs(classCode, evs) {
  const list = (evs || []).filter(e => e && String(e.name || "").trim());
  if (!list.length) return { ok: false, error: "Nothing to add." };
  const classRef = classesCol().doc(classCode);
  await fdb.runTransaction(async (t) => {
    const snap = await t.get(classRef);
    if (!snap.exists) return;
    const cls = withNewModuleDefaults(snap.data());
    list.forEach(ev => cls.bigEventDefs.push(buildBigEventDef(ev)));
    t.update(classRef, { bigEventDefs: cls.bigEventDefs });
  });
  return { ok: true, count: list.length };
}
async function removeBigEventDef(classCode, defId) {
  const classRef = classesCol().doc(classCode);
  await fdb.runTransaction(async (t) => {
    const snap = await t.get(classRef);
    if (!snap.exists) return;
    const cls = withNewModuleDefaults(snap.data());
    cls.bigEventDefs = cls.bigEventDefs.filter(e => e.id !== defId);
    t.update(classRef, { bigEventDefs: cls.bigEventDefs });
  });
}
async function updateBigEventDef(classCode, defId, ev) {
  const classRef = classesCol().doc(classCode);
  await fdb.runTransaction(async (t) => {
    const snap = await t.get(classRef);
    if (!snap.exists) return;
    const cls = withNewModuleDefaults(snap.data());
    const existing = cls.bigEventDefs.find(e => e.id === defId);
    if (!existing) return;
    const kind = ev.kind === "good" ? "good" : "bad";
    existing.name = ev.name;
    existing.kind = kind;
    existing.module = resolveBigEventModule(ev.module, kind);
    existing.incident = kind === "bad" ? cleanIncident(MODULE_TO_COVERAGE[existing.module], ev.incident) : null;
    existing.vehicles = existing.module === "transport" ? cleanEventVehicles(ev.vehicles) : null;
    existing.insuranceCover = kind === "bad" ? cleanInsuranceCover(MODULE_TO_COVERAGE[existing.module], ev.insuranceCover, existing.incident, existing.vehicles) : [];
    Object.assign(existing, cleanBigEventCost(ev, existing.module));
    existing.description = ev.description || "";
    existing.takesAsset = ev.takesAsset === false ? false : true;
    t.update(classRef, { bigEventDefs: cls.bigEventDefs });
  });
}
/* ---------------- Let students see every possible event ----------------
   Teacher switch on the Events page. When on, students get an "All possible events" tab listing every
   active random event and big event the class can hand out. Stored on the class doc as
   studentsSeeAllEvents (missing = off); students can't write it (it is in the locked list in
   firestore.rules). Turning it on tells the class; turning it off is quiet. */
function studentsSeeAllEvents(cls) {
  return !!(cls && cls.studentsSeeAllEvents === true);
}
async function setStudentsSeeAllEvents(classCode, on) {
  const want = !!on;
  const classRef = classesCol().doc(classCode);
  let changed = false;
  await fdb.runTransaction(async (t) => {
    changed = false;
    const snap = await t.get(classRef);
    if (!snap.exists) return;
    if ((snap.data().studentsSeeAllEvents === true) === want) return;
    t.update(classRef, { studentsSeeAllEvents: want });
    changed = true;
  });
  if (changed && want) {
    await t29NotifyStudents(classCode, { to: "all", icon: "eye", tone: "mint",
      title: "You can now see every possible event",
      body: "Open Events to browse all the random and big events that can happen in your class.", href: "events" });
  }
  return { ok: true, changed };
}
/* ---------------- When in the week events happen ----------------
   Weekly events and big events land on school days (Monday to Friday), at
   a random moment between 8:30am and 3pm NZ time — when students are most
   likely to be on the site — instead of all at once the moment the week's
   events are handed out. A student who isn't on the site then sees it the
   next time they are. */
const EVENT_WINDOW_START_MIN = 8 * 60 + 30; // 8:30am
const EVENT_WINDOW_END_MIN = 15 * 60;       // 3:00pm
const EVENT_SCHOOL_DAYS = 5;                // Monday to Friday

// The school days still to come this NZ week — today too, while there's
// still time left in its window — each as { dayKey, from, to }: the span of
// real time an event on that day can happen in.
function eventDaysLeftThisWeek(time) {
  const now = time.getTime();
  const todayKey = nzDateKey(time);
  const todayIdx = (DAY_NAMES.indexOf(nzDayName(time)) + 6) % 7; // Mon = 0 ... Sun = 6
  const days = [];
  for (let i = todayIdx; i < EVENT_SCHOOL_DAYS; i++) {
    const dayKey = dateKeyPlusDays(todayKey, i - todayIdx);
    const from = Math.max(now, nzTimeToMs(dayKey, EVENT_WINDOW_START_MIN));
    const to = nzTimeToMs(dayKey, EVENT_WINDOW_END_MIN);
    if (to > from) days.push({ dayKey, from, to });
  }
  return days;
}
function eventMomentIn(day) {
  return day.from + Math.floor(Math.random() * (day.to - day.from));
}
function eventShuffled(list) {
  const a = list.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// Each NZ week, every student has a 30% chance of a big event. Whether they
// get one is decided the first time a teacher's page loads that week, but it
// happens at a random moment on a random school day (see
// eventDaysLeftThisWeek), not as soon as the week starts: until then it's
// "scheduled", and the student's own page brings it to life when its moment
// comes (revealBigEvent, called from checkBigEventPopup).
const BIG_EVENT_WEEKLY_CHANCE = 0.3;

// Whether a big event can go to this student right now: "good" events go to
// anyone; a bad one needs the job, property or vehicle it puts at risk.
function bigEventFitsStudent(cls, student, d) {
  // A percentage event needs something to take the percentage of.
  if (bigEventIsPercent(d) && !eventBaseAvailable(cls, student, d.module, d.vehicles)) return false;
  const ownsInScope = () => (cls.vehicles || []).some(v => (v.owners || []).includes(student.username) && vehicleInEventScope(v, d.vehicles));
  // A windfall made for trucks only goes to someone who owns a truck.
  if (d.kind === "good") return d.module === "transport" && cleanEventVehicles(d.vehicles) === "trucks" ? ownsInScope() : true;
  if (d.module === "income") return !!student.jobId;
  if (d.module === "property") return (cls.properties || []).some(p => p.owner === student.username);
  // A transport event needs a vehicle it is allowed to hit: truck events only go to truck owners, and
  // every other transport event only to owners of a car or bike, never to a truck.
  if (d.module === "transport") return ownsInScope();
  return true;
}
function pickBigEventDef(cls, student, defs) {
  const fits = defs.filter(d => bigEventFitsStudent(cls, student, d));
  return fits.length ? fits[Math.floor(Math.random() * fits.length)] : null;
}
// Short tag naming the property/vehicle a big event is about, for
// transaction notes. Empty when it isn't about one specific asset.
function bigEventAssetTag(e) {
  if (!e || !e.assetName) return "";
  return ` (${e.assetType === "property" ? "property" : "vehicle"}: ${e.assetName})`;
}
// A big event log entry for one student, from the event as it is now.
function bigEventEntry(cls, username, def, weekKey, revealAt) {
  const percent = bigEventIsPercent(def);
  // Which of their properties/vehicles this hits (see pickEventAsset). A
  // good event has nothing to hit — unless its payout is a percentage of a
  // house's or vehicle's price, then it's that one (and it has to have a price).
  const coverage = def.kind !== "good" ? MODULE_TO_COVERAGE[def.module] : null;
  const assetKind = coverage === "property" || coverage === "transport" ? coverage
    : ((percent || def.kind === "good") && (def.module === "property" || def.module === "transport") ? def.module : null);
  const asset = assetKind
    ? pickEventAsset(cls, username, assetKind, def.kind === "good" ? null : def.incident, false, percent, def.vehicles) : null;
  return {
    ...(asset || {}),
    incident: def.incident || null,
    // Which vehicles this could hit, kept so the right one is found again later (see eventAssetNow).
    vehicles: def.module === "transport" ? cleanEventVehicles(def.vehicles) : null,
    id: uid("bigevlog"), studentUser: username, defId: def.id, week: weekKey, date: nowStr(), revealAt,
    name: def.name, module: def.module, kind: def.kind || "bad", description: def.description || "",
    // A percentage event's dollar cost is worked out when it happens (revealBigEvent).
    cost: percent ? 0 : def.cost, costMode: percent ? "percent" : "fixed", costPercent: percent ? def.costPercent : null,
    // Locked in once it happens, so editing the event afterwards never
    // changes how an already-issued one resolves.
    takesAsset: def.takesAsset === false ? false : true,
    insuranceCover: def.insuranceCover || [],
    status: "scheduled"
  };
}

// "Run this week's big events now": every eligible student gets one right
// away, skipping the 30% chance. Anyone whose big event for this week is
// still waiting for its day gets it now instead; anyone who's already had
// this week's is left alone (so clicking twice can't stack them up).
async function forceWeeklyBigEvents(classCode) {
  return await processWeeklyBigEvents(classCode, { forceAll: true });
}

function appendScheduledEvents(history, additions, limit, roster) {
  let excess = history.length + additions.length - limit;
  if (excess <= 0) return history.concat(additions);
  const retained = history.filter(entry => {
    const outstanding = roster.has(entry.studentUser) && ["planned", "scheduled", "pending"].includes(entry.status);
    if (outstanding || excess <= 0) return true;
    excess--;
    return false;
  });
  if (excess > 0) throw new Error("EVENT_QUEUE_FULL");
  return retained.concat(additions);
}

async function processWeeklyBigEvents(classCode, opts) {
  const forceAll = !!(opts && opts.forceAll);
  if (!forceAll && t29SessionStudent()) return 0;
  const classRef = classesCol().doc(classCode);
  const time = trustedNow();
  const weekKey = isoWeekKey(time);
  const cls = withNewModuleDefaults(await getClass(classCode));
  if (!cls || (!forceAll && (cls.archived || cls.lastBigEventWeekRun === weekKey))) return 0;
  if (!(cls.bigEventDefs || []).some(e => e.active)) return 0;

  const days = forceAll ? [] : eventDaysLeftThisWeek(time);
  if (!forceAll && !days.length) return 0;
  const students = await getClassStudents(classCode, cls);
  const now = time.getTime();

  // Save the schedule and completion marker together so a failed or interrupted
  // run can be retried. Recalculate from the current log on transaction retries.
  return fdb.runTransaction(async t => {
    const snap = await t.get(classRef);
    if (!snap.exists) return 0;
    const liveCls = withNewModuleDefaults(snap.data());
    if (!forceAll && (liveCls.archived || liveCls.lastBigEventWeekRun === weekKey)) return 0;
    const activeDefs = (liveCls.bigEventDefs || []).filter(e => e.active);
    if (!activeDefs.length) return 0;
    const roster = new Set(liveCls.students);
    // Never more than one big event a week: anyone who already has this
    // week's — on its way or already happened — is skipped.
    const thisWeek = (liveCls.bigEventLog || []).filter(e => e.week === weekKey && e.status !== "skipped");
    const newEntries = [];
    const bringForward = new Set();
    for (const student of students) {
      if (!roster.has(student.username)) continue;
      const had = thisWeek.filter(e => e.studentUser === student.username);
      if (had.length) {
        if (forceAll) had.filter(e => e.status === "scheduled").forEach(e => bringForward.add(e.id));
        continue;
      }
      let revealAt = now;
      if (!forceAll) {
        if (Math.random() >= BIG_EVENT_WEEKLY_CHANCE) continue;
        revealAt = eventMomentIn(days[Math.floor(Math.random() * days.length)]);
      }
      // Only events the student has something at stake for (a job, a
      // property, or a vehicle) — no "lost your job" event without a job.
      const def = pickBigEventDef(liveCls, student, activeDefs);
      if (!def) continue;
      newEntries.push(bigEventEntry(liveCls, student.username, def, weekKey, revealAt));
    }

    const log = liveCls.bigEventLog || [];
    log.forEach(e => { if (bringForward.has(e.id) && e.status === "scheduled") e.revealAt = now; });
    const count = newEntries.length + bringForward.size;
    t.update(classRef, {
      lastBigEventWeekRun: weekKey,
      ...(count ? { bigEventLog: appendScheduledEvents(log, newEntries, 300, roster) } : {})
    });
    return count;
  });
}

// Brings a scheduled big event to life once its moment has come (see
// checkBigEventPopup). It was planned days earlier, so it's checked against
// the student as they are now: an event that's been removed or switched
// off, or that no longer fits them (no job any more, no vehicle...), is
// swapped for another that does fit — or dropped ("skipped") if none does —
// and one that hit a vehicle or property they've since got rid of moves to
// another of theirs. A bad event becomes "pending" (it has to be
// answered); a good one is paid out here and marked "received". Safe to
// call twice (two tabs): only the call that moves it on from "scheduled"
// does anything. Returns the entry as it now is, or null.
async function revealBigEvent(classCode, logId) {
  const classRef = classesCol().doc(classCode);
  let entry = null;
  await fdb.runTransaction(async (t) => {
    entry = null;
    const snap = await t.get(classRef);
    if (!snap.exists) return;
    const liveCls = withNewModuleDefaults(snap.data());
    const found = (liveCls.bigEventLog || []).find(e => e.id === logId);
    if (!found || found.status !== "scheduled") return;
    const userSnap = await t.get(usersCol().doc(found.studentUser));
    if (!userSnap.exists) return;
    const student = Object.assign({}, userSnap.exists ? userSnap.data() : {}, { username: found.studentUser });
    const activeDefs = (liveCls.bigEventDefs || []).filter(d => d.active);
    let def = activeDefs.find(d => d.id === found.defId);
    if (!def || !bigEventFitsStudent(liveCls, student, def)) def = pickBigEventDef(liveCls, student, activeDefs);
    if (!def) {
      found.status = "skipped";
      t.update(classRef, { bigEventLog: liveCls.bigEventLog });
      return;
    }
    const fresh = bigEventEntry(liveCls, found.studentUser, def, found.week, found.revealAt);
    // Keep the vehicle/property it was planned to hit while it's still theirs.
    const coverage = def.kind !== "good" ? MODULE_TO_COVERAGE[def.module] : null;
    let planned = (coverage === "property" || coverage === "transport") && def.id === found.defId && found.assetId
      ? eventAssetNow(liveCls, found.studentUser, coverage, found)[coverage === "transport" ? "vehicle" : "property"] : null;
    // A vehicle planned before trucks got their own events isn't kept if it's outside what the event can hit now.
    if (planned && coverage === "transport" && !vehicleInEventScope(planned, def.vehicles)) planned = null;
    const asset = planned ? { assetId: found.assetId, assetName: found.assetName, assetType: found.assetType } : {};
    Object.assign(found, { assetId: null, assetName: null, assetType: null }, fresh, asset, {
      id: found.id, date: nowStr(),
      status: def.kind === "good" ? "received" : "pending"
    });
    // A percentage event is worked out now, from what the property/vehicle/
    // wage is worth at this moment, and saved as a plain dollar cost.
    if (bigEventIsPercent(def)) {
      const priced = eventBaseValue(liveCls, student, def.module, found);
      if (!priced) {
        found.status = "skipped";
        t.update(classRef, { bigEventLog: liveCls.bigEventLog });
        return;
      }
      found.cost = eventPercentOf(priced.value, def.costPercent);
      found.basisValue = priced.value;
      found.basisNote = `${eventPercentText(def.costPercent)} of ${priced.label}`;
    }
    entry = Object.assign({}, found);
    const classUpdate = { bigEventLog: liveCls.bigEventLog };
    if (entry.kind === "good") {
      const note = `Big event windfall: "${entry.name}"` + bigEventAssetTag(entry) + (entry.description ? ": " + entry.description : "") + (entry.basisNote ? ` (${entry.basisNote})` : "");
      const receipt = buildLedgerEntry({ type: "big-event", to: found.studentUser, amount: entry.cost, note });
      const report = reportFieldsForLedger(student, found.studentUser, liveCls.txns || [], [receipt]);
      t.update(usersCol().doc(found.studentUser), { balance: Math.round(((Number(student.balance) || 0) + entry.cost) * 100) / 100, ...report });
      classUpdate.txns = appendBudgetLedger(t, classRef, liveCls, [receipt]);
    }
    t.update(classRef, classUpdate);
  });
  return entry;
}

// choice: 'forfeit' | 'pay' | 'claim'
// paySource (used when choice is 'pay' or 'claim'): 'cash' (the default) or 'card'. A big event can
// no longer be paid straight from savings: students get 5 minutes (see snoozeBigEvent) to move money
// into their everyday account first.
// planId (only used when choice === 'claim'): which of the student's plans
// to claim on — optional, see the claim branch below.
async function resolveBigEvent(username, classCode, logId, choice, paySource, planId) {
  const userRef = usersCol().doc(username);
  const classRef = classesCol().doc(classCode);
  try {
    await fdb.runTransaction(async (t) => {
      const userSnap = await t.get(userRef);
      const classSnap = await t.get(classRef);
      if (!userSnap.exists || !classSnap.exists) throw new Error("NOT_FOUND");
      const user = userSnap.data();
      const cls = withNewModuleDefaults(classSnap.data());
      const entry = (cls.bigEventLog || []).find(e => e.id === logId && e.studentUser === username);
      if (!entry || entry.status !== "pending") return; // another tab may have settled it
      let outcomeNote = "", amount = 0, writeOffNet = null, bigCard = 0;
      const isTeacher = user.role === "teacher";
      const assetTag = bigEventAssetTag(entry);
      const finish = (classFields = {}, userFields = {}) => {
        const note = outcomeNote + assetTag;
        const parts = writeOffNet !== null
          ? [{ type: writeOffNet >= 0 ? "insurance-claim" : "property-sell", to: username, amount: writeOffNet, note }]
          : bigCard > 0 ? purchaseTxnParts(username, { card: bigCard, cash: Math.round((amount - bigCard) * 100) / 100 }, "Big events", { type: "big-event", surprise: true, note })
            : [{ type: "big-event", from: username, amount, note }];
        const entries = parts.map(buildLedgerEntry).reverse();
        Object.assign(userFields, reportFieldsForLedger(user, username, cls.txns || [], entries));
        if (Object.keys(userFields).length) t.update(userRef, userFields);
        t.update(classRef, { ...classFields, bigEventLog: cls.bigEventLog, txns: appendBudgetLedger(t, classRef, cls, entries) });
      };

      if (choice === "forfeit") {
        // Defensive server-side check — the UI already hides this option
        // when the event doesn't put the asset at risk, but never trust
        // the client alone.
        if (entry.takesAsset === false) throw new Error("NO_FORFEIT");
        entry.status = "lost";
        outcomeNote = `Didn't pay for "${entry.name}". Lost the associated ${entry.module}`;
        if (entry.module === "income") {
          finish({}, { jobId: null, jobTierId: null, jobTierSince: null, pendingPromotion: null });
        } else if (entry.module === "property") {
          // The property this event hit (older events: their first one).
          const prop = eventAssetNow(cls, username, "property", entry).property;
          if (prop) releasePropertyFields(prop);
          finish({ properties: cls.properties });
        } else if (entry.module === "transport") {
          const veh = eventAssetNow(cls, username, "transport", entry).vehicle;
          if (veh) veh.owners = veh.owners.filter(o => o !== username);
          finish({ vehicles: cls.vehicles });
        } else finish();
      } else if (choice === "pay") {
        if (paySource === "savings") throw new Error("NO_SAVINGS_PAY");
        const cash = Number(user.balance) || 0;
        // Cash is allowed to go negative here, same as fines and choice
        // events elsewhere in the app. Hard-blocking it used to leave
        // students with takesAsset:false events and no matching insurance
        // stuck in a modal with every button disabled and no way out.
        entry.status = "paid";
        amount = entry.cost;
        outcomeNote = `Paid ${fmtMoney(entry.cost)} for "${entry.name}"`;
        const update = {};
        if (!isTeacher) {
          if (paySource === "card") {
            // As much as the card has room for goes on it; the rest comes out
            // of cash (which may go negative here, like paying from cash does).
            const cp = cardTakeEventCost(user, cls, entry.cost, true);
            if (!(cp.card > 0)) throw new Error("LIMIT");
            bigCard = cp.card;
            update.balance = Math.round((cash - cp.cash) * 100) / 100;
            update.creditCard = user.creditCard;
          } else {
            update.balance = Math.round((cash - entry.cost) * 100) / 100;
          }
        }
        finish({}, update);
      } else if (choice === "claim") {
        // The student pays the plan's excess plus whatever that plan's
        // type doesn't pay out for this event (nothing extra for events
        // with no insurance types set — those cover the whole cost).
        // planId picks which of the student's matching plans to claim on;
        // without one, the cheapest for the student is used.
        const options = bigEventClaimOptions(cls, user, entry);
        // Without a planId, never pick a write-off or a claim that loses
        // the vehicle for the student — those give something away, so
        // they must always be chosen on purpose.
        const option = planId ? options.find(o => o.plan.id === planId) : options.find(o => !o.writeOff && !o.losesVehicle);
        if (!option) throw new Error("NO_PLAN");
        const cash = Number(user.balance) || 0;
        if (paySource === "savings") throw new Error("NO_SAVINGS_PAY");
        if (option.writeOff) {
          // Indemnity on house damage: the insurer pays the market price
          // and takes the house (see insuranceClaimOptions).
          if (!isTeacher && option.net < 0 && cash < -option.net) throw new Error("BROKE_EXCESS");
          releasePropertyFields(option.property);
          entry.status = "claimed";
          entry.writtenOff = true;
          entry.claimNet = isTeacher ? 0 : option.net;
          writeOffNet = option.net;
          outcomeNote = `Claimed insurance (${insurancePlanName(option.plan)}) for "${entry.name}": ${writeOffText(option)}`;
          const update = !isTeacher && option.net ? { balance: Math.round((cash + option.net) * 100) / 100 } : {};
          finish({ properties: cls.properties }, update);
          return;
        }
        // The excess (and anything the plan doesn't cover) can go on the card
        // too; whatever the card has no room for must still come from cash.
        let cp = { card: 0, cash: option.studentPays };
        if (paySource === "card" && !isTeacher && option.studentPays > 0) {
          cp = cardTakeEventCost(user, cls, option.studentPays, true);
          if (!(cp.card > 0)) throw new Error("LIMIT");
          bigCard = cp.card;
        }
        const toPay = cp.cash;
        if (!isTeacher && toPay > 0 && cash < toPay) throw new Error("BROKE_EXCESS");
        const claimUpd = () => Object.assign({ balance: Math.round((cash - toPay) * 100) / 100 },
          bigCard > 0 ? { creditCard: user.creditCard } : {});
        entry.status = "claimed";
        amount = isTeacher ? 0 : option.studentPays;
        entry.claimNet = amount === 0 ? 0 : -amount;
        if (option.losesVehicle) {
          // The insurer pays the other person; their own vehicle isn't
          // covered, so it's lost (see bigEventClaimOptions).
          const veh = eventAssetNow(cls, username, "transport", entry).vehicle;
          if (veh) veh.owners = veh.owners.filter(o => o !== username);
          entry.lostVehicle = true;
          outcomeNote = `Claimed insurance (${insurancePlanName(option.plan)}) for "${entry.name}". Excess due ${fmtMoney(option.excessDue)}. `
            + `the insurer covered the damage to someone else's property, but not their own vehicle${veh && veh.name ? ` (${veh.name})` : ""}, so they lost it`;
          finish({ vehicles: cls.vehicles }, !isTeacher && (toPay > 0 || bigCard > 0) ? claimUpd() : {});
          return;
        }
        outcomeNote = `Claimed insurance (${insurancePlanName(option.plan)}) for "${entry.name}". Excess due ${fmtMoney(option.excessDue)}`
          + (option.uncovered > 0 ? ` + ${fmtMoney(option.uncovered)} not covered` : "");
        finish({}, !isTeacher && (toPay > 0 || bigCard > 0) ? claimUpd() : {});
      } else {
        throw new Error("BAD_CHOICE");
      }
    });
  } catch (e) {
    { const cm = cardPayError(e); if (cm) return { ok: false, error: cm }; }
    if (e.message === "BROKE") return { ok: false, error: "You don't have enough cash to pay that." };
    if (e.message === "NO_SAVINGS_PAY") return { ok: false, error: "A big event can't be paid straight from savings. Move the money into your everyday account first." };
    if (e.message === "BROKE_EXCESS") return { ok: false, error: "You don't have enough in your everyday account to pay for this claim. Move some money across first." };
    if (e.message === "NO_PLAN") return { ok: false, error: "You don't have an insurance plan that covers this." };
    if (e.message === "NO_FORFEIT") return { ok: false, error: "This event doesn't allow losing the asset. You need to pay or claim insurance." };
    if (e.message === "NOT_FOUND") return { ok: false, error: "That event is no longer pending." };
    return { ok: false, error: "Something went wrong. Please try again." };
  }
  return { ok: true };
}

/* ===================== Random events ===================== */
// Which insurance a bad weekly event can be claimed on: "general" (the
// default, and what every event made before this existed uses), or
// "property"/"transport" — those can also list which insurance types
// cover it and what each pays out (see insuranceClaimOptions).
function weeklyEventInsurance(ev) {
  const coverage = ev.severity === "bad" && ["property", "transport"].includes(ev.coverage) ? ev.coverage : "general";
  const incident = cleanIncident(coverage, ev.incident);
  const vehicles = cleanEventVehicles(ev.vehicles); // only matters when the event hits a vehicle; "cars" = cars and bikes
  return { coverage, incident, vehicles, insuranceCover: cleanInsuranceCover(coverage, ev.insuranceCover, incident, vehicles) };
}

// A bad event tied to property or transport only goes to students who
// have one — a home they own or rent, or a vehicle — so nobody gets a
// "your car broke down" event without a car. Damage to the house itself
// only goes to students who own a house (see pickEventAsset). Everything
// else (all events made before this existed included) can go to anyone,
// same as always.
function weeklyEventFitsStudent(cls, username, ev, student) {
  // A percentage event needs something to take the percentage of.
  const base = weeklyEventBase(ev);
  if (base && !eventBaseAvailable(cls, student || { username }, base, ev.vehicles)) return false;
  if (ev.severity !== "bad") return true;
  if (ev.coverage === "property" || ev.coverage === "transport") {
    return pickEventAsset(cls, username, ev.coverage, cleanIncident(ev.coverage, ev.incident), !base, !!base, ev.vehicles) !== null;
  }
  return true;
}

// What a weekly event's percentage is of ("income" | "property" | "transport"),
// or null when it has no percentage (set amounts, and every event made before
// this existed). A fixed event has one percentage; a multiple-choice event
// has one per choice written as a percentage — all of the same thing.
function weeklyEventBase(ev) {
  const pct = Number(ev.amountPercent);
  const usesPercent = ev.type === "choice"
    ? (ev.options || []).some(o => Number(o.percent))
    : ev.amountMode === "percent" && Number.isFinite(pct) && pct !== 0;
  return usesPercent && EVENT_PERCENT_BASES.includes(ev.amountBase) ? ev.amountBase : null;
}
// The property/vehicle a weekly event is tied to: the one its insurance is
// about, or — for a percentage of a house/vehicle price on an event with
// general insurance — that house/vehicle. null when it's tied to none.
function weeklyEventAssetCoverage(insurance, base) {
  if (insurance.coverage !== "general") return insurance.coverage;
  return base === "property" || base === "transport" ? base : null;
}
// A weekly event's amount fields for saving. An event tied to property or
// transport insurance takes its percentage from that same property/vehicle.
function weeklyEventAmountFields(ev) {
  const isChoice = ev.type === "choice";
  const pct = !isChoice && ev.amountMode === "percent" ? cleanEventPercent(ev.amountPercent) : 0;
  const anyOptionPct = isChoice && (ev.options || []).some(o => cleanEventPercent(o.percent) !== 0);
  if (!pct && !anyOptionPct) return { amountMode: "fixed", amountPercent: null, amountBase: null };
  const coverage = weeklyEventInsurance(ev).coverage;
  const base = coverage !== "general" ? coverage
    : (EVENT_PERCENT_BASES.includes(ev.amountBase) ? ev.amountBase : "income");
  return { amountMode: pct ? "percent" : "fixed", amountPercent: pct || null, amountBase: base };
}
// A multiple-choice event's choices for saving (a choice is either a set
// amount or a percentage — percentage ones keep amount 0 until it happens).
function cleanEventOptions(options) {
  return (options || []).map(o => {
    const percent = cleanEventPercent(o.percent);
    return Object.assign(
      { id: uid("opt"), label: o.label || "", amount: percent ? 0 : Number(o.amount) || 0, outcome: o.outcome || "" },
      percent ? { percent } : {});
  });
}

// One weekly event def from the teacher's form fields (or a ready-made one). Shared by addEventDef,
// addEventDefs and the base template, so every route saves exactly the same shape.
function buildEventDef(ev) {
  const isChoice = ev.type === "choice";
  const amt = weeklyEventAmountFields(ev);
  return {
    id: uid("ev"), name: ev.name, amount: amt.amountMode === "percent" ? 0 : Number(ev.amount) || 0,
    description: ev.description || "", repeatable: !!ev.repeatable,
    severity: ev.severity === "bad" ? "bad" : "neutral", active: true,
    ...weeklyEventInsurance(ev),
    ...amt,
    type: isChoice ? "choice" : "fixed",
    options: isChoice ? cleanEventOptions(ev.options) : []
  };
}
async function addEventDef(classCode, ev) {
  return addEventDefs(classCode, [ev]);
}
// Teacher: add several weekly events at once (the recommended set).
async function addEventDefs(classCode, evs) {
  const list = (evs || []).filter(e => e && String(e.name || "").trim());
  if (!list.length) return { ok: false, error: "Nothing to add." };
  const classRef = classesCol().doc(classCode);
  await fdb.runTransaction(async (t) => {
    const snap = await t.get(classRef);
    if (!snap.exists) return;
    const cls = withNewModuleDefaults(snap.data());
    list.forEach(ev => cls.eventDefs.push(buildEventDef(ev)));
    t.update(classRef, { eventDefs: cls.eventDefs });
  });
  return { ok: true, count: list.length };
}
async function removeEventDef(classCode, evId) {
  const classRef = classesCol().doc(classCode);
  await fdb.runTransaction(async (t) => {
    const snap = await t.get(classRef);
    if (!snap.exists) return;
    const cls = withNewModuleDefaults(snap.data());
    cls.eventDefs = cls.eventDefs.filter(e => e.id !== evId);
    t.update(classRef, { eventDefs: cls.eventDefs });
  });
}
async function updateEventDef(classCode, evId, ev) {
  const classRef = classesCol().doc(classCode);
  await fdb.runTransaction(async (t) => {
    const snap = await t.get(classRef);
    if (!snap.exists) return;
    const cls = withNewModuleDefaults(snap.data());
    const existing = cls.eventDefs.find(e => e.id === evId);
    if (!existing) return;
    const isChoice = ev.type === "choice";
    existing.name = ev.name;
    const amt = weeklyEventAmountFields(ev);
    existing.amount = amt.amountMode === "percent" ? 0 : Number(ev.amount) || 0;
    existing.description = ev.description || "";
    existing.repeatable = !!ev.repeatable;
    existing.severity = ev.severity === "bad" ? "bad" : "neutral";
    Object.assign(existing, weeklyEventInsurance(ev), amt);
    existing.type = isChoice ? "choice" : "fixed";
    existing.options = isChoice ? cleanEventOptions(ev.options) : [];
    t.update(classRef, { eventDefs: cls.eventDefs });
  });
}
// Every NZ week, each student gets 2 to 5 of the class's active events, each
// on a different school day (see eventDaysLeftThisWeek) — never two on the
// same day. The whole week is planned the first time a teacher's page loads
// that week (lastEventWeekRun is teacher-only in firestore.rules, so a
// student's page can't do it), and each event then happens when its moment
// comes round, the next time the student is on the site (revealWeeklyEvent,
// called from checkWeeklyEventPopup).
const WEEKLY_EVENTS_MIN = 2;
const WEEKLY_EVENTS_MAX = 5;
const MANUAL_EVENT_MAX_DELAY_MS = 20 * 60000;

// Manual "Run this week's events now": one extra event for every student,
// popping up within the next 20 minutes, on top of whatever the week
// already has planned. Ignores the "can't repeat" rules too, so a class
// with only a few events still gets one each.
async function forceWeeklyEvents(classCode) {
  return await processWeeklyEvents(classCode, { ignoreAlreadyHad: true });
}

// One planned weekly event for a student. Its details come from the event
// as it is now, and are refreshed from the teacher's live list when it
// happens (revealWeeklyEvent) — so editing or removing an event still
// counts for ones planned earlier in the week.
function weeklyEventEntry(cls, username, ev, weekKey, dayKey, revealAt, manual) {
  const insurance = weeklyEventInsurance(ev);
  // Which of their properties/vehicles this hits (see pickEventAsset) — a
  // percentage of a price needs one that's theirs and has a price (no renters).
  const base = weeklyEventBase(ev);
  const assetCoverage = weeklyEventAssetCoverage(insurance, base);
  const asset = assetCoverage
    ? pickEventAsset(cls, username, assetCoverage, assetCoverage === insurance.coverage ? insurance.incident : null, !base, !!base, insurance.vehicles) : null;
  const isChoice = ev.type === "choice";
  const entry = {
    id: uid("evlog"), studentUser: username, eventId: ev.id, date: nowStr(), day: dayKey, week: weekKey, revealAt,
    name: ev.name, amount: isChoice ? null : ev.amount, description: ev.description || "", severity: ev.severity || "neutral",
    claimed: false, type: isChoice ? "choice" : "fixed", status: "planned", ...insurance, ...(asset || {})
  };
  if (isChoice) entry.options = ev.options || [];
  if (manual) entry.manual = true;
  return entry;
}

async function processWeeklyEvents(classCode, opts) {
  const manual = !!(opts && opts.ignoreAlreadyHad); // "Run this week's events now"
  if (!manual && t29SessionStudent()) return 0;
  const classRef = classesCol().doc(classCode);
  const time = trustedNow();
  const weekKey = isoWeekKey(time);
  const cls = withNewModuleDefaults(await getClass(classCode));
  if (!cls || (!manual && (cls.archived || cls.lastEventWeekRun === weekKey))) return 0;
  if (!(cls.eventDefs || []).some(e => e.active)) return 0;

  const days = manual ? [] : eventDaysLeftThisWeek(time);
  if (!manual && !days.length) return 0;
  const students = await getClassStudents(classCode, cls);
  const now = time.getTime();
  const todayKey = nzDateKey(time);

  return fdb.runTransaction(async t => {
    const snap = await t.get(classRef);
    if (!snap.exists) return 0;
    const liveCls = withNewModuleDefaults(snap.data());
    if (!manual && (liveCls.archived || liveCls.lastEventWeekRun === weekKey)) return 0;
    const activeDefs = (liveCls.eventDefs || []).filter(e => e.active);
    if (!activeDefs.length) return 0;
    const roster = new Set(liveCls.students);
    const eventLog = liveCls.eventLog || [];
    const newLogEntries = [];

    for (const student of students) {
      if (!roster.has(student.username)) continue;
      const mine = eventLog.filter(l => l.studentUser === student.username);
      let slots;
      if (manual) {
        slots = [{ dayKey: todayKey, revealAt: now + Math.floor(Math.random() * MANUAL_EVENT_MAX_DELAY_MS) }];
      } else {
        // Events this student already has this week (e.g. from earlier in
        // the week, before this was set up) count towards the 2-5, and the
        // days they fell on aren't used again.
        const thisWeek = mine.filter(l => l.week === weekKey && !l.manual && l.status !== "skipped");
        const usedDays = new Set(thisWeek.map(l => l.day));
        const want = WEEKLY_EVENTS_MIN + Math.floor(Math.random() * (WEEKLY_EVENTS_MAX - WEEKLY_EVENTS_MIN + 1));
        slots = eventShuffled(days.filter(d => !usedDays.has(d.dayKey)))
          .slice(0, Math.max(0, want - thisWeek.length))
          .map(d => ({ dayKey: d.dayKey, revealAt: eventMomentIn(d) }))
          .sort((a, b) => a.revealAt - b.revealAt);
      }

      const already = new Set(mine.map(l => l.eventId));
      // The event a student was given most recently is never given again
      // straight after, even if it's "repeatable" — repeatable just means it
      // can come back round later. A manual run overrides this (and the
      // "can't repeat" rule), otherwise a class with only one active event
      // would get nothing at all on an explicit "run now".
      let lastEventId = mine.length ? mine[mine.length - 1].eventId : null;
      for (const slot of slots) {
        const pool = activeDefs.filter(e => (manual || (e.id !== lastEventId && (e.repeatable || !already.has(e.id))))
          && weeklyEventFitsStudent(liveCls, student.username, e, student));
        if (pool.length === 0) break;
        const ev = pool[Math.floor(Math.random() * pool.length)];
        already.add(ev.id);
        lastEventId = ev.id;
        newLogEntries.push(weeklyEventEntry(liveCls, student.username, ev, weekKey, slot.dayKey, slot.revealAt, manual));
      }
    }

    if (!manual || newLogEntries.length) {
      t.update(classRef, {
        ...(!manual ? { lastEventWeekRun: weekKey } : {}),
        ...(newLogEntries.length ? { eventLog: appendScheduledEvents(eventLog, newLogEntries, 500, roster) } : {})
      });
    }
    return newLogEntries.length;
  });
}

// Whether the vehicle/home a planned weekly event was going to hit is still
// the student's (see pickEventAsset for what each kind of event can hit).
function weeklyEventAssetStillFits(cls, username, coverage, incident, entry, allowRenters = true, vehicles) {
  if (coverage === "transport") {
    return !!entry.assetId && (cls.vehicles || []).some(v => v.id === entry.assetId && (v.owners || []).includes(username) && vehicleInEventScope(v, vehicles));
  }
  if (coverage === "property") {
    if (entry.assetType === "rented-home") {
      if (!allowRenters) return false; // a percentage of a price needs a home of their own
      // A renter only gets events that don't damage the house itself — and
      // once they own a home, events hit that instead.
      if (incident === "house" || incident === "both") return false;
      if ((cls.properties || []).some(p => p.owner === username)) return false;
      return (cls.properties || []).some(p => p.sublet && p.sublet.tenant === username)
        || (cls.npcProperties || []).some(p => p.tenant === username);
    }
    return !!entry.assetId && (cls.properties || []).some(p => p.id === entry.assetId && p.owner === username);
  }
  return true;
}

// Brings one planned weekly event to life the moment it's about to be shown
// (see checkWeeklyEventPopup in events-ui.js) — never before, so a
// student's balance can't change before they see what happened and why.
// It was planned days earlier, so it's checked against the teacher's live
// list first: a removed or switched-off event is dropped ("skipped"), an
// edited one uses its new details, and one about a vehicle or home the
// student no longer has moves to another they do have — or is dropped if
// they have none. A fixed-amount event is charged here; a multiple-choice
// one becomes "pending" and waits for the student's answer
// (resolveChoiceEvent). Also handles "scheduled" fixed events from before
// weeks were planned ahead. Safe to call twice (e.g. two tabs): only the
// call that moves it on does anything. Returns the entry as it now is, or
// null if there's nothing to show.
// Once-only "show the popup" claim, stored on the log entry in Firestore so
// it holds across every device/browser/tab the student logs in on (the old
// per-device localStorage marker couldn't). kind: "weekly" | "big".
// Returns true ONLY to the single caller that flips popupShown from unset to
// true — that caller (and nobody else) shows the popup. Everyone else, e.g.
// a second device or a tab racing this one, gets false and shows nothing.
async function claimEventPopup(classCode, kind, logId) {
  const field = kind === "big" ? "bigEventLog" : "eventLog";
  const classRef = classesCol().doc(classCode);
  let won = false;
  await fdb.runTransaction(async (t) => {
    won = false;
    const snap = await t.get(classRef);
    if (!snap.exists) return;
    const log = snap.data()[field] || [];
    const found = log.find(l => l.id === logId);
    if (!found || found.popupShown) return;
    found.popupShown = true;
    t.update(classRef, { [field]: log });
    won = true;
  });
  return won;
}

function weeklyEventLedgerEntries(username, amount, card, note) {
  if (!(card > 0)) return [buildLedgerEntry({ type: "event", to: username, amount, note })];
  const cash = Math.round((amount + card) * 100) / 100;
  const entries = [buildLedgerEntry({ type: "card-purchase", cat: "Random events", surprise: true, from: username, amount: card, note: note + " (credit card)" })];
  if (cash < 0) entries.push(buildLedgerEntry({ type: "event", to: username, amount: cash, note: note + ` (${fmtMoney(card)} went on the credit card)` }));
  return entries;
}

async function revealWeeklyEvent(classCode, eventLogId) {
  const classRef = classesCol().doc(classCode);
  let entry = null;
  await fdb.runTransaction(async (t) => {
    entry = null;
    const snap = await t.get(classRef);
    if (!snap.exists) return;
    const liveCls = withNewModuleDefaults(snap.data());
    const found = (liveCls.eventLog || []).find(l => l.id === eventLogId);
    if (!found) return;
    const planned = found.status === "planned";
    const legacy = found.status === "scheduled" && found.type === "fixed";
    if (!planned && !legacy) return;
    const userRef = usersCol().doc(found.studentUser);
    const userSnap = await t.get(userRef);
    if (!userSnap.exists) return;
    const user = userSnap.data();
    if (planned) {
      const ev = (liveCls.eventDefs || []).find(d => d.id === found.eventId && d.active);
      const insurance = ev ? weeklyEventInsurance(ev) : null;
      // A percentage event is worked out from what the student has right
      // now (see eventBaseValue) — read them first, before anything is written.
      const base = ev ? weeklyEventBase(ev) : null;
      const assetCoverage = ev ? weeklyEventAssetCoverage(insurance, base) : null;
      let asset = { assetId: null, assetName: null, assetType: null };
      if (ev && assetCoverage) {
        const assetIncident = assetCoverage === insurance.coverage ? insurance.incident : null;
        asset = weeklyEventAssetStillFits(liveCls, found.studentUser, assetCoverage, assetIncident, found, !base, insurance.vehicles)
          ? { assetId: found.assetId, assetName: found.assetName, assetType: found.assetType }
          : pickEventAsset(liveCls, found.studentUser, assetCoverage, assetIncident, !base, !!base, insurance.vehicles);
      }
      let priced = null;
      if (ev && base && asset) {
        const student = Object.assign({}, user, { username: found.studentUser });
        priced = eventBaseValue(liveCls, student, base, asset);
      }
      if (!ev || !asset || (base && !priced)) {
        found.status = "skipped";
        t.update(classRef, { eventLog: liveCls.eventLog });
        return;
      }
      const isChoice = ev.type === "choice";
      let amount = isChoice ? null : ev.amount;
      let options = isChoice ? (ev.options || []) : null;
      if (priced) {
        if (isChoice) options = options.map(o => Number(o.percent) ? Object.assign({}, o, { amount: eventPercentOf(priced.value, o.percent) }) : o);
        else amount = eventPercentOf(priced.value, ev.amountPercent);
      }
      Object.assign(found, insurance, asset, {
        name: ev.name, description: ev.description || "", severity: ev.severity || "neutral",
        type: isChoice ? "choice" : "fixed", amount, date: nowStr()
      });
      if (isChoice) found.options = options;
      else delete found.options;
      // What the percentage was taken from, kept with the event so it can be shown.
      delete found.basisNote;
      delete found.basisLabel;
      if (priced) {
        found.basisLabel = priced.label;
        if (!isChoice) found.basisNote = `${eventPercentText(ev.amountPercent)} of ${priced.label}`;
      }
    }
    found.revealedDay = nzDateKey();
    found.status = found.type === "choice" ? "pending" : "resolved";
    // Charge the event in full. Insurance is optional: the student can
    // choose a claim in the popup afterwards, including any write-off.
    entry = Object.assign({}, found);
    // The outcome and its money commit together. A failed charge leaves the
    // event available to retry instead of permanently marking it resolved.
    const classUpdate = { eventLog: liveCls.eventLog };
    if (entry.type === "fixed") {
      entry.amount = found.amount = Number(entry.amount ?? 0);
      if (!Number.isFinite(entry.amount)) {
        found.status = "skipped";
        entry = null;
        t.update(classRef, classUpdate);
        return;
      }
      let update = {}, evCard = 0;
      if (entry.amount < 0 && user.role !== "teacher") {
        const pay = cardTakeEventCost(user, liveCls, -entry.amount);
        evCard = pay.card;
        update = { balance: Math.round(((Number(user.balance) || 0) - pay.cash) * 100) / 100 };
        if (pay.card > 0) update.creditCard = user.creditCard;
      } else if (user.role !== "teacher" || entry.amount > 0) update.balance = Math.round(((Number(user.balance) || 0) + entry.amount) * 100) / 100;
      const note = entry.name + (entry.description ? ": " + entry.description : "") + (entry.basisNote ? " (" + entry.basisNote + ")" : "") + (entry.insuranceNote ? " " + entry.insuranceNote : "");
      const entries = weeklyEventLedgerEntries(found.studentUser, entry.amount, evCard, note);
      Object.assign(update, reportFieldsForLedger(user, found.studentUser, liveCls.txns || [], entries));
      if (Object.keys(update).length) t.update(userRef, update);
      classUpdate.txns = appendBudgetLedger(t, classRef, liveCls, entries);
    }
    t.update(classRef, classUpdate);
  });
  return entry;
}

// The ways a student can claim insurance on a bad weekly event they've
// already been charged for (see insuranceClaimOptions) — best payout
// first. Old log entries have no coverage saved, so they're General.
// Indemnity write-offs (writeOff: true) are in here too; the popups always
// show those separately, since claiming one gives the house away.
function weeklyEventClaimOptions(cls, user, entry) {
  if (!entry || entry.severity !== "bad" || entry.claimed) return [];
  const loss = Math.abs(Math.min(0, Number(entry.amount) || 0));
  return insuranceClaimOptions(cls, user, entry.coverage || "general", entry.insuranceCover, loss, entry)
    .sort((a, b) => b.payout - a.payout);
}

// Claim insurance against a bad weekly event. Pays back what that plan
// covers minus its excess (never below zero), and marks the event as
// claimed so it can't be claimed twice.
async function claimInsuranceForEvent(username, classCode, eventLogId, planId) {
  const userRef = usersCol().doc(username);
  const classRef = classesCol().doc(classCode);
  try {
    return await fdb.runTransaction(async (t) => {
      const userSnap = await t.get(userRef);
      const classSnap = await t.get(classRef);
      if (!userSnap.exists || !classSnap.exists) throw new Error("NOT_FOUND");
      const user = userSnap.data();
      const cls = withNewModuleDefaults(classSnap.data());
      const entry = (cls.eventLog || []).find(e => e.id === eventLogId && e.studentUser === username);
      // Not charged yet (or never happened), so nothing to claim back.
      if (!entry || entry.severity !== "bad" || entry.claimed || ["planned", "scheduled", "pending", "skipped"].includes(entry.status)) throw new Error("NOT_CLAIMABLE");
      const option = weeklyEventClaimOptions(cls, user, entry).find(o => o.plan.id === planId);
      if (!option) throw new Error("NO_PLAN");
      const payout = option.payout, cash = Number(user.balance) || 0;
      let note = `Insurance claim (${insurancePlanName(option.plan)})` + (entry.name ? ` for "${entry.name}"` : "");
      const classUpdate = { eventLog: cls.eventLog };
      entry.claimed = true;
      if (option.writeOff) {
        // Indemnity on house damage: the insurer pays the market price and
        // takes the house (see insuranceClaimOptions).
        if (option.net < 0 && cash < -option.net) throw new Error("BROKE");
        releasePropertyFields(option.property);
        entry.writtenOff = true;
        note += ": " + writeOffText(option);
        classUpdate.properties = cls.properties;
      }
      const receipt = buildLedgerEntry({ type: payout >= 0 ? "insurance-claim" : "property-sell", to: username, amount: payout, note });
      const report = reportFieldsForLedger(user, username, cls.txns || [], [receipt]);
      t.update(userRef, { balance: Math.round((cash + payout) * 100) / 100, ...report });
      classUpdate.txns = appendBudgetLedger(t, classRef, cls, [receipt]);
      t.update(classRef, classUpdate);
      return { ok: true, payout, writeOff: !!option.writeOff };
    });
  } catch (e) {
    if (e.message === "NO_PLAN") return { ok: false, error: "You don't have an insurance plan that covers this." };
    if (e.message === "NOT_CLAIMABLE") return { ok: false, error: "That event can't be claimed." };
    if (e.message === "BROKE") return { ok: false, error: "You don't have enough cash to cover what's still owed on the mortgage." };
    return { ok: false, error: "Something went wrong. Please try again." };
  }
}

// Resolves a pending multiple-choice weekly event: applies the balance
// change for the option the student picked, and marks it resolved so it
// won't be asked again and behaves like a normal (already-happened) event.
async function resolveChoiceEvent(username, classCode, logId, optionId) {
  const userRef = usersCol().doc(username);
  const classRef = classesCol().doc(classCode);
  try {
    return await fdb.runTransaction(async (t) => {
      const userSnap = await t.get(userRef);
      const classSnap = await t.get(classRef);
      if (!userSnap.exists || !classSnap.exists) throw new Error("NOT_FOUND");
      const user = userSnap.data();
      const cls = withNewModuleDefaults(classSnap.data());
      const entry = (cls.eventLog || []).find(e => e.id === logId && e.studentUser === username);
      if (!entry || entry.status !== "pending") return { ok: false, finished: true };
      let option = (entry.options || []).find(o => o.id === optionId);
      if (!option) throw new Error("NOT_FOUND");

      // The entry's options are a snapshot taken when it was assigned —
      // if the teacher has since fixed/edited the event definition (e.g.
      // correcting an amount that had been saved as 0), that snapshot is
      // stale. Prefer the live definition's amount for this option when
      // we can confidently match it up (by id, or failing that by label),
      // so a teacher's fix actually takes effect for events already
      // sitting in a student's queue instead of only future assignments.
      const liveDef = (cls.eventDefs || []).find(d => d.id === entry.eventId);
      if (liveDef && liveDef.options) {
        const liveOption = liveDef.options.find(o => o.id === option.id)
          || liveDef.options.find(o => o.label.trim().toLowerCase() === option.label.trim().toLowerCase());
        // A percentage choice keeps the dollar amount worked out when the event happened.
        if (liveOption && !liveOption.percent && !option.percent) option = liveOption;
      }

      const amount = Number(option.amount), outcome = option.outcome || "";
      if (!Number.isFinite(amount)) throw new Error("INVALID_AMOUNT");
      entry.status = "resolved";
      entry.revealedDay = entry.revealedDay || nzDateKey();
      entry.chosenOptionId = optionId;
      entry.amount = amount;
      entry.outcome = outcome;
      const note = `${entry.name}. Chose "${option.label}"` + (option.outcome ? `: ${option.outcome}` : "")
        + (option.percent && entry.basisLabel ? ` (${eventPercentText(option.percent)} of ${entry.basisLabel})` : "");
      const isTeacher = user.role === "teacher";
      let evCard = 0;
      const update = {};
      if (!isTeacher) {
        const cash = Number(user.balance) || 0;
        if (amount < 0 && cardEventsOn(user)) {
          // The student chose to put unexpected costs on their card first.
          const cp = cardTakeEventCost(user, cls, -amount);
          evCard = cp.card;
          update.balance = Math.round((cash - cp.cash) * 100) / 100;
          if (cp.card > 0) update.creditCard = user.creditCard;
        } else update.balance = Math.round((cash + amount) * 100) / 100;
      }
      const entries = weeklyEventLedgerEntries(username, amount, evCard, note);
      Object.assign(update, reportFieldsForLedger(user, username, cls.txns || [], entries));
      if (Object.keys(update).length) t.update(userRef, update);
      t.update(classRef, { eventLog: cls.eventLog, txns: appendBudgetLedger(t, classRef, cls, entries) });
      return { ok: true, amount, outcome };
    });
  } catch (e) {
    return { ok: false, error: "Something went wrong. Please try again." };
  }
}

// Insurance premiums are NOT auto-deducted. Students are responsible for
// setting up their own recurring payment for premiums via the Bank tab's
// automations feature. This function is intentionally disabled (kept as a
// no-op stub in case anything still calls it) so premiums are never
// silently withdrawn on the insurance day.
async function processInsurancePayments(classCode) {
  return 0;
}

// Everything a single student owns, for the teacher's "view student" panel.
// `properties` holds every unit the student owns (a student can own more
// than one — their lifestyle bonus stacks across all of them, see
// lifestyleRatingFromData); `property` is kept as the first one for any
// old caller that only ever expected a single property.
async function getStudentPossessions(username, classCode) {
  const cls = withNewModuleDefaults(await getClass(classCode));
  const user = await getUser(username);
  if (!cls || !user) return null;
  const properties = cls.properties.filter(p => p.owner === username);
  const property = properties[0] || null;
  // The property (if any) this student is renting FROM A CLASSMATE — a
  // separate thing from `property`/`properties` above, since a student can
  // own places they don't live in while renting somewhere else themselves.
  const rentedHome = cls.properties.find(p => p.sublet && p.sublet.tenant === username) || null;
  // Same idea as rentedHome above, but for a teacher-listed (NPC) rental —
  // a student can only ever be in one of property/rentedHome/rentedNpcHome
  // at once (see currentHomeOf), but they're fetched independently here
  // since a profile view may want to show whichever one applies.
  const rentedNpcHome = (cls.npcProperties || []).find(p => p.tenant === username) || null;
  const vehicles = cls.vehicles.filter(v => (v.owners || []).includes(username));
  const vehicle = vehicles.reduce((best, v) => (!best || v.comfort > best.comfort) ? v : best, null);
  const storeItems = (user.storeItems || []).map(id => cls.storeItems.find(i => i.id === id)).filter(Boolean)
    .map(i => ({ ...i }));
  const insurance = (user.insurance || []).map(id => cls.insurancePlans.find(p => p.id === id)).filter(Boolean);
  return { property, properties, rentedHome, rentedNpcHome, vehicle, vehicles, storeItems, insurance };
}

/* ===================== Lifestyle rating ===================== */
// Lifestyle-score bonus for choosing to live in an owned property instead
// of renting it out (see setPropertyOccupancy). Each property has its own
// teacher-set number of "stars" this bonus is worth (prop.livingBonusStars,
// set on the property itself alongside its comfort rating), converted to
// points using the property category's own points-per-star weight.
function propertyLivingBonusPoints(cfg, prop) {
  const stars = Number(prop && prop.livingBonusStars) || 0;
  const weight = (cfg && cfg.property) ? Number(cfg.property.weight) || 0 : 0;
  return stars * weight;
}
// Lets a listing preview its lifestyle impact before a student buys it:
// the points they'd get just for owning it, plus the extra points on top
// if they choose to live in it. Returns null if the property category is
// switched off entirely, so callers know not to show anything.
function propertyLifestylePreview(cls, prop) {
  const cfg = (cls && cls.lifestyleConfig) || {};
  if (!cfg.property || !cfg.property.enabled || !prop) return null;
  const weight = Number(cfg.property.weight) || 0;
  const livingStars = Number(prop.livingBonusStars) || 0;
  return {
    ownPoints: (Number(prop.comfort) || 0) * weight,
    livingBonusPoints: livingStars * weight,
    livingBonusStars: livingStars,
    weight
  };
}
// Flat lifestyle-score bonus for renting a home from a classmate — same
// "somewhere to live" idea as the per-property living bonus above, but
// deliberately ignores the rented property's own comfort rating (a tenant
// doesn't own the asset, just occupies it) rather than stacking a
// comfort×weight score on top, the way an owner living in their own place
// does.
const TENANT_LIVING_BONUS = 5;

async function saveLifestyleConfig(classCode, config) {
  const oldCfg = (((await getClass(classCode).catch(() => null)) || {}).lifestyleConfig) || {};
  await classesCol().doc(classCode).update({ lifestyleConfig: config });
  // The card/loan penalties have their own notices; anything else is a change to how the rating is worked out.
  const strip = c => { const o = Object.assign({}, c || {}); delete o.creditCard; delete o.loan; return JSON.stringify(o); };
  if (strip(oldCfg) !== strip(config)) {
    await t29NotifyStudents(classCode, { to: "all", icon: "star", tone: "gold",
      title: "Your teacher changed how your lifestyle rating is worked out",
      body: "Your rating may go up or down. Check the Life page to see where you are now.", href: "life" });
  }
}
// thresholds: array of { min, max, label, minNetWorth, minPropertyComfort,
// minTransportComfort }, sorted low to high, describing named bands for the
// uncapped (0+) lifestyle score (e.g. Poor 0-10, Good 10-20). The top band's
// `max` is just where its own editable range stops — any score at or above
// it still qualifies (see lifestyleLabelFor below), so the highest band
// effectively has no ceiling. The min* fields are
// optional extra requirements a student must meet to actually be shown that
// band, even if their score alone would qualify — e.g. a "Luxurious" band
// might require a net worth of at least $500 and a property with a comfort
// rating of at least 4, so a student can't reach it on store items alone.
// A value of 0 means "no requirement" for that field.
async function saveLifestyleThresholds(classCode, thresholds) {
  const clean = thresholds
    .map(t => ({
      min: Math.max(0, Number(t.min) || 0), // uncapped — score can exceed 100
      max: Math.max(0, Number(t.max) || 0), // uncapped — score can exceed 100
      label: (t.label || "").trim() || "Untitled",
      minNetWorth: Math.max(0, Number(t.minNetWorth) || 0),
      // Uncapped — a property's comfort can exceed 5 once a living-in bonus
      // (see propertyLivingBonusPoints/TENANT_LIVING_BONUS) is stacked on
      // top of its base comfort rating, so a band requirement must be able
      // to ask for more than 5 too.
      minPropertyComfort: Math.max(0, Number(t.minPropertyComfort) || 0),
      minTransportComfort: Math.max(0, Math.min(5, Number(t.minTransportComfort) || 0))
    }))
    .sort((a, b) => a.min - b.min);
  const oldTh = ((await getClass(classCode).catch(() => null)) || {}).lifestyleThresholds || [];
  await classesCol().doc(classCode).update({ lifestyleThresholds: clean });
  if (JSON.stringify(oldTh) !== JSON.stringify(clean)) {
    await t29NotifyStudents(classCode, { to: "all", icon: "star", tone: "gold",
      title: "Your teacher changed the lifestyle levels",
      body: clean.length ? `The levels are now: ${clean.map(x => `${x.label} from ${x.min}`).join(", ")}.` : "The lifestyle levels were cleared.", href: "life" });
  }
}
// Does a student meet a given band's extra requirements? `stats` is
// optional — omit it (or pass nothing) to check score-range membership
// only, which keeps this backward compatible with any existing callers
// that only ever dealt with the score.
function bandRequirementsMet(band, stats) {
  if (!stats) return true;
  if (band.minNetWorth && (stats.netWorth || 0) < band.minNetWorth) return false;
  if (band.minPropertyComfort && (stats.propertyComfort || 0) < band.minPropertyComfort) return false;
  if (band.minTransportComfort && (stats.transportComfort || 0) < band.minTransportComfort) return false;
  return true;
}
// Finds the label for an uncapped (0+) score. If `stats` is passed (netWorth,
// propertyComfort, transportComfort), a band whose extra requirements
// aren't met is skipped in favour of the next band down that the student
// does qualify for, so a high score alone can't skip requirements — see
// lifestyleBandForStudent, which builds `stats` for you.
function lifestyleLabelFor(score, thresholds, stats) {
  if (!thresholds || thresholds.length === 0) return "";
  let targetIndex = thresholds.findIndex(t => score >= t.min && score < t.max);
  if (targetIndex === -1) {
    const last = thresholds[thresholds.length - 1];
    if (score >= last.max) targetIndex = thresholds.length - 1;
  }
  if (targetIndex === -1) return "";
  for (let i = targetIndex; i >= 0; i--) {
    if (bandRequirementsMet(thresholds[i], stats)) return thresholds[i].label;
  }
  return "";
}
// Convenience wrapper: works out a student's lifestyle score AND the extra
// stats (net worth, owned property/vehicle comfort) needed to enforce band
// requirements, then returns the label they actually qualify for.
async function lifestyleBandForStudent(username, classCode, precomputedBoard, snapshot) {
  const cls = snapshot?.cls ?? withNewModuleDefaults(await getClassCached(classCode));
  if (!cls) return "";
  const score = snapshot?.score ?? await lifestyleRating(username, classCode);
  // Accept an already-computed leaderboard when the caller has one handy
  // (e.g. render() loops that just built it) instead of recomputing it —
  // classLeaderboard() re-reads every student in the class, so doing that
  // a second time here for a single student's band was wasteful.
  const board = precomputedBoard || await classLeaderboard(classCode);
  const row = board.find(r => r.username === username);
  // Stacked total across every property the student owns, not just one,
  // matching how the property category now contributes to the score itself.
  const ownedProperties = (cls.properties || []).filter(p => p.owner === username);
  const ownedVehicles = (cls.vehicles || []).filter(v => (v.owners || []).includes(username));
  const stats = {
    netWorth: row ? row.net : 0,
    // Base comfort for every owned property, plus its living-in bonus
    // stars when the student is actually living in it (rather than renting
    // it out) — same stacking the score itself uses in
    // lifestyleRatingFromData, so this can legitimately exceed 5 and a
    // band's minPropertyComfort requirement is allowed to ask for that.
    propertyComfort: ownedProperties.reduce((sum, p) => sum + (p.comfort || 0) + (p.occupancy === "living" ? (Number(p.livingBonusStars) || 0) : 0), 0),
    // Best comfort among the vehicles the student owns — transport stars
    // don't stack, matching how transport now contributes to the score
    // itself (see lifestyleRatingFromData).
    transportComfort: ownedVehicles.reduce((best, v) => Math.max(best, v.comfort || 0), 0)
  };
  return lifestyleLabelFor(score, cls.lifestyleThresholds, stats);
}
// Works out what a student still needs — in score points, net worth, owned
// property comfort, and owned transport comfort — to reach the next
// lifestyle band above the one they currently qualify for. Mirrors the same
// score-range + requirements-met walk that lifestyleLabelFor/
// lifestyleBandForStudent use, so "next tier" always lines up with whatever
// band the student is actually shown. Returns null when there's nothing to
// show (no thresholds configured for this class). Returns
// { atTop: true, currentLabel } when the student already qualifies for the
// highest configured band, or { atTop: false, currentLabel, nextLabel,
// pointsNeeded, netWorthNeeded, propertyComfortNeeded, transportComfortNeeded }
// otherwise, where every *Needed field is a >=0 remaining gap (0 = already met).
async function lifestyleTierProgress(username, classCode, precomputedBoard) {
  const cls = withNewModuleDefaults(await getClassCached(classCode));
  if (!cls) return null;
  const thresholds = cls.lifestyleThresholds || [];
  if (!thresholds.length) return null;

  const score = await lifestyleRating(username, classCode);
  const board = precomputedBoard || await classLeaderboard(classCode);
  const row = board.find(r => r.username === username);
  const ownedProperties = (cls.properties || []).filter(p => p.owner === username);
  const ownedVehicles = (cls.vehicles || []).filter(v => (v.owners || []).includes(username));
  const stats = {
    netWorth: row ? row.net : 0,
    propertyComfort: ownedProperties.reduce((sum, p) => sum + (p.comfort || 0) + (p.occupancy === "living" ? (Number(p.livingBonusStars) || 0) : 0), 0),
    // Best comfort among owned vehicles, not a sum — see the matching note
    // in lifestyleBandForStudent above.
    transportComfort: ownedVehicles.reduce((best, v) => Math.max(best, v.comfort || 0), 0)
  };

  // Same score-range lookup as lifestyleLabelFor.
  let targetIndex = thresholds.findIndex(t => score >= t.min && score < t.max);
  if (targetIndex === -1) {
    const last = thresholds[thresholds.length - 1];
    if (score >= last.max) targetIndex = thresholds.length - 1;
  }

  // Walk down from the score-qualified band to find the one whose extra
  // requirements are actually met — same rule lifestyleLabelFor applies —
  // so "current" here always matches the label shown on the account page.
  let currentIndex = -1;
  for (let i = targetIndex; i >= 0; i--) {
    if (bandRequirementsMet(thresholds[i], stats)) { currentIndex = i; break; }
  }

  const currentLabel = currentIndex >= 0 ? thresholds[currentIndex].label : "";
  const nextIndex = currentIndex + 1;
  if (nextIndex >= thresholds.length) {
    return { atTop: true, currentLabel };
  }

  const next = thresholds[nextIndex];
  return {
    atTop: false,
    currentLabel,
    nextLabel: next.label,
    pointsNeeded: Math.max(0, Math.ceil(next.min) - score),
    netWorthNeeded: Math.max(0, next.minNetWorth - stats.netWorth),
    propertyComfortNeeded: Math.max(0, next.minPropertyComfort - stats.propertyComfort),
    transportComfortNeeded: Math.max(0, next.minTransportComfort - stats.transportComfort)
  };
}
// Pure calculation, no fetching — split out of lifestyleRating() so callers
// that already have `cls`/`user` in hand (e.g. startBlackjackRound, which
// needs both anyway regardless of lock status) can compute a rating without
// triggering their own extra getClass()/getUser() reads. lifestyleRating()
// below is unchanged in behavior for every existing caller.
function lifestyleRatingFromData(cls, user, username) {
  if (!cls || !user) return 0;
  if (user.lifestyleOverride !== undefined && user.lifestyleOverride !== null) {
    // Uncapped — a teacher override can be set to any non-negative score,
    // it just can't go negative.
    return Math.max(0, Math.round(Number(user.lifestyleOverride) || 0));
  }
  const cfg = cls.lifestyleConfig;
  let score = 0;

  if (cfg.property && cfg.property.enabled) {
    // Every owned property contributes its own comfort × weight — stars
    // stack across all properties a student owns (unlike transport below,
    // which only counts a student's single best vehicle).
    const owned = cls.properties.filter(p => p.owner === username);
    owned.forEach(p => {
      score += (p.comfort || 0) * (cfg.property.weight || 0);
      // Living in a property (as opposed to renting it out) earns a
      // teacher-set number of bonus "stars" on top of its base comfort
      // score, for each property the student is living in. Renting one
      // out instead earns weekly rent (see processPropertyRent) but no
      // bonus — that property still only counts for its base comfort.
      if (p.occupancy === "living") score += propertyLivingBonusPoints(cfg, p);
    });
    // Renting a home from a classmate earns the same flat "somewhere to
    // live" bonus an owner gets for living in their own place — but never
    // both at once, since a student can only live in one home at a time
    // (see currentHomeOf), and never scaled by the rented property's
    // comfort rating the way owning one is.
    if (cls.properties.some(p => p.sublet && p.sublet.tenant === username)) {
      score += TENANT_LIVING_BONUS;
    }
    // Renting a school-listed (NPC) property earns whatever flat lifestyle
    // bonus the teacher set directly on that listing, instead of the flat
    // TENANT_LIVING_BONUS a classmate sublet gives — a student can only
    // ever be in one of these three housing states at once (see
    // currentHomeOf), so this never stacks with the two blocks above.
    const npcHome = (cls.npcProperties || []).find(p => p.tenant === username);
    if (npcHome) score += Number(npcHome.lifestylePoints) || 0;
  }
  if (cfg.transport && cfg.transport.enabled) {
    // Transport stars don't stack — only the comfiest vehicle a student
    // owns counts towards their score, the same as if that were the only
    // vehicle they owned. Owning a second or third vehicle adds no points.
    const owned = cls.vehicles.filter(v => (v.owners || []).includes(username));
    const best = owned.reduce((b, v) => (!b || (v.comfort || 0) > (b.comfort || 0)) ? v : b, null);
    if (best) score += (best.comfort || 0) * (cfg.transport.weight || 0);
  }
  if (cfg.store && cfg.store.enabled) {
    const owned = user.storeItems || [];
    owned.forEach(itemId => {
      const item = cls.storeItems.find(i => i.id === itemId);
      if (item) score += (item.stars || 0) * (cfg.store.weight || 0);
    });
  }
  if (cfg.insurance && cfg.insurance.enabled) {
    const owned = user.insurance || [];
    owned.forEach(planId => {
      const plan = cls.insurancePlans.find(p => p.id === planId);
      if (plan) score += (plan.stars || 0) * (cfg.insurance.weight || 0);
    });
  }
  if (cfg.loan && cfg.loan.enabled && cfg.loan.perAmount > 0 && cfg.loan.points > 0) {
    const owedTotal = (user.loans || [])
      .filter(l => l.status === "active")
      .reduce((sum, l) => sum + l.owed, 0);
    score -= Math.floor(owedTotal / cfg.loan.perAmount) * cfg.loan.points;
  }
  if (cfg.creditCard && cfg.creditCard.enabled && cfg.creditCard.perAmount > 0 && cfg.creditCard.points > 0) {
    score -= Math.floor(cardOwedForPenalty(user) / cfg.creditCard.perAmount) * cfg.creditCard.points;
  }
  score += getLifeBenefitTotals(user).lifestylePoints;
  // A student with nowhere to live — not living in a property they own,
  // not renting from a classmate, not renting a school listing — has their
  // whole lifestyle rating reset to 0, no matter what else they own. Gated
  // on the property category being enabled at all: if a teacher has
  // switched property scoring off entirely, "having a home" isn't part of
  // lifestyle for this class and this rule doesn't apply either.
  if (cfg.property && cfg.property.enabled && !currentHomeOf(cls, username)) {
    return 0;
  }
  // Uncapped — a student's computed score can grow without limit as they
  // accumulate property/transport/store/insurance comfort, it just can't
  // go negative.
  return Math.max(0, Math.round(score));
}
async function lifestyleRating(username, classCode) {
  const cls = withNewModuleDefaults(await getClassCached(classCode));
  const user = await getUserCached(username);
  return lifestyleRatingFromData(cls, user, username);
}
// Same computation as lifestyleRating(), but returns the itemised list of
// what's adding to (or subtracting from) the score instead of just the
// final number — powers the student-facing "why is my score X" popup.
async function lifestyleRatingBreakdown(username, classCode, snapshot) {
  const cls = snapshot?.cls ?? withNewModuleDefaults(await getClassCached(classCode));
  const user = snapshot?.student ?? await getUserCached(username);
  if (!cls || !user) return { items: [], total: 0, overridden: false };
  if (user.lifestyleOverride !== undefined && user.lifestyleOverride !== null) {
    return { items: [], total: Math.max(0, Math.round(Number(user.lifestyleOverride) || 0)), overridden: true };
  }
  const cfg = cls.lifestyleConfig;
  const items = [];
  let score = 0;

  if (cfg.property && cfg.property.enabled) {
    // Every owned property gets its own line (and its own living bonus
    // line, if applicable) — points stack across all properties owned.
    const owned = cls.properties.filter(p => p.owner === username);
    owned.forEach(p => {
      const pts = (p.comfort || 0) * (cfg.property.weight || 0);
      score += pts;
      items.push({ type: "gain", label: p.name || "Property", detail: `${p.comfort || 0} comfort × ${cfg.property.weight || 0} pts/star`, points: pts });
      if (p.occupancy === "living") {
        const bonus = propertyLivingBonusPoints(cfg, p);
        score += bonus;
        items.push({ type: "gain", label: `Living in ${p.name || "your property"}`, detail: `${p.livingBonusStars || 0} bonus star${(p.livingBonusStars || 0) === 1 ? "" : "s"} × ${cfg.property.weight || 0} pts/star for living in it instead of renting it out`, points: bonus });
      }
    });
    const tenantHome = cls.properties.find(p => p.sublet && p.sublet.tenant === username);
    if (tenantHome) {
      score += TENANT_LIVING_BONUS;
      items.push({ type: "gain", label: "Renting a home from a classmate", detail: `${tenantHome.name}. Flat bonus for having somewhere to live (comfort rating not counted, since you don't own it)`, points: TENANT_LIVING_BONUS });
    }
    const npcHome = (cls.npcProperties || []).find(p => p.tenant === username);
    if (npcHome) {
      const pts = Number(npcHome.lifestylePoints) || 0;
      if (pts) {
        score += pts;
        items.push({ type: "gain", label: `Renting ${npcHome.name || "a school listing"}`, detail: "Renting directly from the school. Bonus set by your teacher for this listing", points: pts });
      }
    }
  }
  if (cfg.transport && cfg.transport.enabled) {
    // Transport stars don't stack — only the comfiest owned vehicle scores
    // points. Every other owned vehicle still gets its own line so a
    // student can see it, but at 0 points with a note explaining why.
    const owned = cls.vehicles.filter(v => (v.owners || []).includes(username));
    const best = owned.reduce((b, v) => (!b || (v.comfort || 0) > (b.comfort || 0)) ? v : b, null);
    owned.forEach(v => {
      const isBest = !!best && v.id === best.id;
      const pts = isBest ? (v.comfort || 0) * (cfg.transport.weight || 0) : 0;
      if (isBest) score += pts;
      items.push({
        type: "gain",
        label: v.name || "Vehicle",
        detail: isBest
          ? `${v.comfort || 0} comfort × ${cfg.transport.weight || 0} pts/star (your comfiest vehicle)`
          : `${v.comfort || 0} comfort, not counted, since only your comfiest vehicle scores points`,
        points: pts
      });
    });
  }
  if (cfg.store && cfg.store.enabled) {
    const owned = user.storeItems || [];
    owned.forEach(itemId => {
      const item = cls.storeItems.find(i => i.id === itemId);
      if (item) {
        const pts = (item.stars || 0) * (cfg.store.weight || 0);
        score += pts;
        items.push({ type: "gain", label: item.name, detail: `${item.stars || 0}★ × ${cfg.store.weight || 0} pts/star`, points: pts });
      }
    });
  }
  if (cfg.insurance && cfg.insurance.enabled) {
    const owned = user.insurance || [];
    owned.forEach(planId => {
      const plan = cls.insurancePlans.find(p => p.id === planId);
      if (plan) {
        const pts = (plan.stars || 0) * (cfg.insurance.weight || 0);
        score += pts;
        items.push({ type: "gain", label: insurancePlanName(plan), detail: `${plan.stars || 0}★ × ${cfg.insurance.weight || 0} pts/star`, points: pts });
      }
    });
  }
  if (cfg.loan && cfg.loan.enabled && cfg.loan.perAmount > 0 && cfg.loan.points > 0) {
    const owedTotal = (user.loans || [])
      .filter(l => l.status === "active")
      .reduce((sum, l) => sum + l.owed, 0);
    const penalty = Math.floor(owedTotal / cfg.loan.perAmount) * cfg.loan.points;
    if (penalty > 0) {
      score -= penalty;
      items.push({ type: "loss", label: "Outstanding loans", detail: `${fmtMoney(owedTotal)} owed · ${cfg.loan.points} pt${cfg.loan.points === 1 ? "" : "s"} per ${fmtMoney(cfg.loan.perAmount)} owed`, points: penalty });
    }
  }
  if (cfg.creditCard && cfg.creditCard.enabled && cfg.creditCard.perAmount > 0 && cfg.creditCard.points > 0) {
    const cardOwed = cardOwedForPenalty(user);
    const cardPenalty = Math.floor(cardOwed / cfg.creditCard.perAmount) * cfg.creditCard.points;
    if (cardPenalty > 0) {
      score -= cardPenalty;
      items.push({ type: "loss", label: "Unpaid credit card statement", detail: `${fmtMoney(cardOwed)} still unpaid · ${cfg.creditCard.points} pt${cfg.creditCard.points === 1 ? "" : "s"} per ${fmtMoney(cfg.creditCard.perAmount)} owed`, points: cardPenalty });
    }
  }
  (user.lifeItems || []).forEach(it => {
    const pts = Number(it.benefits && it.benefits.lifestylePoints) || 0;
    if (pts) {
      score += pts;
      items.push({ type: pts >= 0 ? "gain" : "loss", label: it.name || "Life event", detail: "Life event bonus", points: Math.abs(pts) });
    }
  });

  // Same "no home = 0" rule as lifestyleRatingFromData — shown here as an
  // explicit line item (rather than just silently returning 0) so a
  // student isn't left wondering why their total doesn't match the gains
  // list above it.
  const rawTotal = Math.max(0, Math.round(score));
  let total = rawTotal;
  if (cfg.property && cfg.property.enabled && !currentHomeOf(cls, username)) {
    if (rawTotal > 0) {
      items.push({ type: "loss", label: "No stable home", detail: "You're not living anywhere right now, not a property you own, a classmate's rental, or a school rental. Everything above is worth 0 until you move in somewhere.", points: rawTotal });
    }
    total = 0;
  }

  return { items, total, overridden: false };
}
// Teacher-set lifestyle score that overrides the computed one entirely —
// the student can't move it by buying/selling anything while it's active.
async function setLifestyleOverride(username, score) {
  const n = Number(score);
  if (!Number.isFinite(n)) return { ok: false, error: "Enter a number 0 or greater." };
  const clamped = Math.max(0, Math.round(n));
  const stu = await getUser(username).catch(() => null);
  await usersCol().doc(username).update({ lifestyleOverride: clamped });
  if (stu && stu.classCode) {
    await t29NotifyStudents(stu.classCode, { to: username, icon: "star", tone: "gold",
      title: `Your teacher set your lifestyle rating to ${clamped}`, body: "It stays at this number until your teacher removes it.", href: "life" });
  }
  return { ok: true };
}
async function clearLifestyleOverride(username) {
  const stu = await getUser(username).catch(() => null);
  await usersCol().doc(username).update({ lifestyleOverride: null });
  if (stu && stu.classCode && stu.lifestyleOverride !== null && stu.lifestyleOverride !== undefined) {
    await t29NotifyStudents(stu.classCode, { to: username, icon: "star", tone: "gold",
      title: "Your teacher removed your fixed lifestyle rating", body: "Your rating is worked out from what you own and do again.", href: "life" });
  }
  return { ok: true };
}

// Registry of modules that can be locked by lifestyle rating. "key" must
// match what each module's own page passes to isModuleLockedForStudent.
const LIFESTYLE_LOCKABLE_MODULES = [
  { key: "bank", label: "Bank" },
  { key: "budget", label: "Budget" },
  { key: "termdeposit", label: "Term Deposit" },
  { key: "kiwisaver", label: "KiwiSaver" },
  { key: "loan", label: "Loans" },
  { key: "market", label: "Stock Market" },
  { key: "store", label: "Store" },
  { key: "jobs", label: "Jobs" },
  { key: "transport", label: "Transport" },
  { key: "property", label: "Property" },
  { key: "insurance", label: "Insurance" },
  { key: "bigevents", label: "Events" },
  { key: "life", label: "Life" },
  { key: "gambling", label: "Gambling" },
  { key: "marketplace", label: "Trade Centre" },
  { key: "sidehustle", label: "Side hustle" }
];

// Modules a quiz can be attached to. Side hustle isn't one: it has no page of its own to put a
// quiz over (it can still be locked by lifestyle rating).
const QUIZ_UNLOCKABLE_MODULES = LIFESTYLE_LOCKABLE_MODULES.filter(m => m.key !== "sidehustle");
// The module a quiz really locks ("" for practice-only quizzes, including any old side hustle one).
function quizModuleKey(q) {
  return q && QUIZ_UNLOCKABLE_MODULES.some(m => m.key === q.moduleKey) ? q.moduleKey : "";
}

async function saveLifestyleLock(classCode, threshold, modules) {
  const clean = {
    // Uncapped to match the now-uncapped lifestyle score — a teacher may
    // need a lock threshold above 100 once scores commonly run higher.
    threshold: Math.max(0, Math.round(Number(threshold) || 0)),
    modules: (modules || []).filter(k => LIFESTYLE_LOCKABLE_MODULES.some(m => m.key === k))
  };
  const oldLock = ((await getClass(classCode).catch(() => null)) || {}).lifestyleLock || { threshold: 0, modules: [] };
  await classesCol().doc(classCode).update({ lifestyleLock: clean });
  if (oldLock.threshold !== clean.threshold || JSON.stringify((oldLock.modules || []).slice().sort()) !== JSON.stringify(clean.modules.slice().sort())) {
    const names = clean.modules.map(k => (LIFESTYLE_LOCKABLE_MODULES.find(x => x.key === k) || {}).label || k);
    await t29NotifyStudents(classCode, { to: "all", icon: "lock", tone: "gold",
      title: "Your teacher changed the lifestyle locks",
      body: clean.modules.length && clean.threshold > 0 ? `You need a lifestyle rating of ${clean.threshold} to use: ${names.join(", ")}.` : "No pages are locked by lifestyle rating any more.", href: "life" });
  }
  return clean;
}

// Which modules are currently locked for this student (empty array if none).
// Pure version of the lock check, for callers that already have `cls` and
// `user` loaded (see lifestyleRatingFromData above for why). Mirrors
// getLockedModulesForStudent()'s logic exactly, just without fetching.
function getLifestyleLockedModulesFromData(cls, user, username) {
  const lock = cls.lifestyleLock;
  if (!lock || !lock.modules || lock.modules.length === 0) return [];
  const score = lifestyleRatingFromData(cls, user, username);
  if (score > lock.threshold) return [];
  return lock.modules;
}

// Modules a student can't get into yet because they haven't PASSED the
// quiz their teacher attached to that module. Only bites while the
// teacher's master quiz-gate switch is on (cls.quizGate.enabled) — with it
// off, quizzes are still there to take, they just don't lock anything.
// See the Quizzes section for the quiz/result shapes.
function getQuizLockedModulesFromData(cls, user) {
  // A quiz locks its module as soon as it is attached to one and active. (There used to be a
  // separate master switch that defaulted to OFF, so quizzes set on a module silently locked nothing.)
  if (!user || user.role === "teacher") return [];
  const results = user.quizResults || {};
  const locked = [];
  (cls.quizzes || []).forEach(q => {
    if (!q.active || !quizModuleKey(q)) return;
    const r = results[q.id];
    if (!r || !r.passed) {
      if (!locked.includes(q.moduleKey)) locked.push(q.moduleKey);
    }
  });
  return locked;
}

// The two lock systems (lifestyle rating, quiz gate) are independent and
// can each lock the same module, so this returns a map of
// moduleKey -> "lifestyle" | "quiz" | "both" rather than a bare list. The
// UI uses it to explain the RIGHT thing to a student — "your rating is too
// low" and "you need to pass a quiz first" need very different next steps.
// Student view (a teacher previewing the app as a student): NOTHING is locked. Every module opens, and
// the page shows a popup explaining what would lock it for a real student (see qgSvLockNotice in
// quiz-gate.js). Because every lock check below goes through getModuleLockReasonsFromData, this one
// switch covers the menu greying, the page covers, the dashboard banners and the action checks.
function t29SvLocksOff(username) {
  try {
    const st = typeof t29SvState === "function" ? t29SvState() : null;
    return !!st && (!username || st.u === username);
  } catch (e) { return false; }
}

function getModuleLockReasonsFromData(cls, user, username) {
  if (t29SvLocksOff(username)) return {};
  const reasons = {};
  getLifestyleLockedModulesFromData(cls, user, username).forEach(k => { reasons[k] = "lifestyle"; });
  getQuizLockedModulesFromData(cls, user).forEach(k => {
    reasons[k] = reasons[k] ? "both" : "quiz";
  });
  return reasons;
}

// What WOULD lock each module for a normal student, judged from the teacher's own account in student
// view: { moduleKey: { lifestyle: { score, threshold }, quiz: true } }. Display only, never enforced.
// "score" is the teacher's rating in student view: a student whose rating is at that level is locked
// out of the module whenever score <= threshold.
function t29SvWouldBeLockedFromData(cls, user, username) {
  const out = {};
  if (!cls) return out;
  const lock = cls.lifestyleLock;
  if (lock && lock.modules && lock.modules.length) {
    const score = lifestyleRatingFromData(cls, user, username);
    if (score <= lock.threshold) lock.modules.forEach(k => { out[k] = { lifestyle: { score, threshold: lock.threshold } }; });
  }
  // A student who hasn't passed anything yet is stopped by every active quiz that is attached to a module.
  getQuizLockedModulesFromData(cls, { role: "student", quizResults: {} }).forEach(k => { (out[k] = out[k] || {}).quiz = true; });
  return out;
}

function getLockedModulesForStudentFromData(cls, user, username) {
  return Object.keys(getModuleLockReasonsFromData(cls, user, username));
}
function isModuleLockedForStudentFromData(cls, user, username, moduleKey) {
  return getLockedModulesForStudentFromData(cls, user, username).includes(moduleKey);
}

// Same short-circuit as before, just widened: skip the extra getUser()
// read only when NEITHER lock system has anything configured to check
// against (which is still the common case for most classes).
function _classHasAnyModuleLock(cls) {
  const lock = cls.lifestyleLock;
  const lifestyleOn = !!(lock && lock.modules && lock.modules.length);
  const quizOn = !!(cls.quizzes || []).some(q => q.active && quizModuleKey(q));
  return lifestyleOn || quizOn;
}

// A module can be locked by the lifestyle rating, an unpassed quiz, or both, so error messages
// say which one it really is instead of always blaming the lifestyle rating.
async function moduleLockedError(username, classCode, moduleKey, label) {
  let reason = "lifestyle";
  try { reason = (await getModuleLockReasons(username, classCode))[moduleKey] || "lifestyle"; } catch (e) { /* keep the default */ }
  const why = reason === "quiz" ? "you haven't passed its quiz yet"
    : reason === "both" ? "you haven't passed its quiz and your lifestyle rating is too low"
    : "of your lifestyle rating";
  return `${label} is locked for you right now because ${why}.`;
}

async function getModuleLockReasons(username, classCode) {
  const cls = withNewModuleDefaults(await getClassCached(classCode));
  if (!cls || !_classHasAnyModuleLock(cls)) return {};
  const user = await getUserCached(username);
  return getModuleLockReasonsFromData(cls, user, username);
}
async function getLockedModulesForStudent(username, classCode) {
  return Object.keys(await getModuleLockReasons(username, classCode));
}
async function isModuleLockedForStudent(username, classCode, moduleKey) {
  const locked = await getLockedModulesForStudent(username, classCode);
  return locked.includes(moduleKey);
}

// Shared across every page's topbar: greys out nav links to locked
// modules and blocks navigating to them. Pages just need
// nav a[data-module="key"] attributes matching LIFESTYLE_LOCKABLE_MODULES.
const MODULE_LOCK_MESSAGE = {
  lifestyle: "This module is locked because your lifestyle rating is too low right now. Check with your teacher about what's needed to unlock it.",
  quiz: "This module is locked until you pass the quiz your teacher set for it.",
  both: "This module is locked: you need to pass its quiz, and your lifestyle rating is too low right now."
};

/* Nav links that only make sense for a teacher. Students get to their
   report card from a button on their own dashboard, and quizzes come to
   them as a popup the moment they open a module that needs one — so
   neither earns a permanent tab in a nav bar that is already full.
   Removed rather than hidden so fitTopbar() measures the real row. */
const NAV_TEACHER_ONLY = ["reports", "quizzes", "tax", "worksheets"];
function applyNavRoleVisibility(role) {
  if (role === "teacher") {
    // The budget tab is "Budget" for students but a class-wide overview
    // for teachers, so it reads "Budgeting" in their nav.
    document.querySelectorAll('nav a[data-module="budget"] .nav-label').forEach(l => { l.textContent = "Budgeting"; });
    // BUGFIX: style.css hides the Quizzes/Reports links until <html> has
    // this class (so a student never sees them flash up while the page is
    // still working out who's logged in) — but nothing ever added it, so
    // teachers never got those two links in the menu at all.
    if (!document.documentElement.classList.contains("role-teacher")) {
      document.documentElement.classList.add("role-teacher");
      if (typeof fitTopbar === "function") fitTopbar();
    }
    return;
  }
  const here = (window.location.pathname.split("/").pop() || "").toLowerCase();
  let removed = false;
  // A role-teacher class replayed from the last visit must not outlive the role.
  if (document.documentElement.classList.contains("role-teacher")) {
    document.documentElement.classList.remove("role-teacher");
    document.querySelectorAll('nav a[data-module="budget"] .nav-label').forEach(l => { l.textContent = "Budget"; });
    removed = true;
  }
  document.querySelectorAll("nav a[href]").forEach(a => {
    const href = (a.getAttribute("href") || "").split("/").pop();
    // Never strip the link to the page the student is actually on — one
    // who followed the report-card button should still see where they are
    // in the nav, even though the tab isn't offered to them.
    if (href.toLowerCase() === here) return;
    if (NAV_TEACHER_ONLY.includes(href)) { a.remove(); removed = true; }
  });
  if (removed && typeof fitTopbar === "function") fitTopbar();
}

// `lockedModules` may be either the plain array this has always taken, or
// the moduleKey -> reason map from getModuleLockReasons(). Accepting both
// keeps every existing caller working unchanged while letting newer ones
// pass the reason through for a more useful message.
function applyNavModuleLocks(lockedModules) {
  const reasons = Array.isArray(lockedModules)
    ? lockedModules.reduce((acc, k) => { acc[k] = "lifestyle"; return acc; }, {})
    : (lockedModules || {});
  document.querySelectorAll("nav a[data-module]").forEach(a => {
    const key = a.dataset.module;
    const reason = reasons[key];
    a.classList.toggle("nav-locked", !!reason);
    a.classList.toggle("nav-quiz", reason === "quiz" || reason === "both");
    if (reason === "quiz" || reason === "both") {
      // A quiz lock can be cleared by the student, so the link still works: they go INTO the
      // module and its page shows the quiz over everything (qgGuardModulePage in quiz-gate.js).
      a.onclick = null;
    } else if (reason) {
      a.onclick = (e) => {
        e.preventDefault();
        alert(MODULE_LOCK_MESSAGE[reason] || MODULE_LOCK_MESSAGE.lifestyle);
      };
    } else {
      a.onclick = null;
    }
  });
}

/* ===================== Financial-literacy quizzes =====================
   Short teacher-written quizzes ("how compound interest works", "how
   mortgages work") that a student must PASS before the module they're
   attached to unlocks. This deliberately reuses the module-lock plumbing
   the lifestyle lock already established (see LIFESTYLE_LOCKABLE_MODULES /
   getModuleLockReasonsFromData above) rather than inventing a second one,
   so every page that already greys out a locked nav link keeps working
   with no change.

   Shapes:
     cls.quizGate = { enabled }                 // master on/off switch
     cls.quizzes  = [{
       id, title, description,
       moduleKey,          // "" = practice only, locks nothing
       passMark,           // percent, 0-100
       reward,             // one-off cash bonus the first time it's passed
       active,
       questions: [{ id, text, options: [..], answer: <index>, explain }]
     }]
     user.quizResults = {
       [quizId]: { passed, bestPct, lastPct, attempts, lastDate, rewarded }
     }
   Results live on the USER doc (not the class) for the same reason
   balances do: it's per-student state read on every page load, and keeping
   it off the shared class doc avoids every student's attempt writing to
   the one document the whole class already contends on.
====================================================================== */
const QUIZ_DEFAULT_PASS_MARK = 70;
const QUIZ_MAX_QUESTIONS = 20;

// Accepts the loose shape the teacher UI collects and returns a clean,
// fully-populated quiz object. Questions with no text, or fewer than 2
// options, are dropped rather than saved half-formed.
function quizPassMarkOrDefault(v) {
  if (v === null || v === undefined || String(v).trim() === "") return QUIZ_DEFAULT_PASS_MARK;
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? n : QUIZ_DEFAULT_PASS_MARK;
}

function quizRewardAmount(value) {
  const cents = Math.round(Number(value) * 100);
  return Number.isSafeInteger(cents) && cents > 0 ? cents / 100 : 0;
}

function normalizeQuiz(q, existing) {
  const questions = (q.questions || []).slice(0, QUIZ_MAX_QUESTIONS).map(raw => {
    const typed = (raw.options || []).map(o => String(o || "").trim());
    const options = typed.filter(o => o !== "");
    const text = String(raw.text || "").trim();
    if (!text || options.length < 2) return null;
    // The tick follows its option when blank options above it are dropped
    // (otherwise it would land on a different option).
    let answer = Math.floor(Number(raw.answer));
    answer = answer >= 0 && answer < typed.length && typed[answer] !== ""
      ? typed.slice(0, answer).filter(o => o !== "").length
      : 0;
    return {
      id: raw.id || uid("qq"),
      text, options, answer,
      explain: String(raw.explain || "").trim()
    };
  }).filter(Boolean);

  return {
    id: (existing && existing.id) || q.id || uid("quiz"),
    title: String(q.title || "Untitled quiz").trim(),
    description: String(q.description || "").trim(),
    moduleKey: quizModuleKey(q),
    // A pass mark of 0 is allowed (anyone who finishes passes) — only a
    // missing one falls back to the default.
    passMark: Math.max(0, Math.min(100, quizPassMarkOrDefault(q.passMark))),
    reward: quizRewardAmount(q.reward),
    active: q.active === undefined ? true : !!q.active,
    // Optional due date (NZ date, "YYYY-MM-DD"). Past it, the teacher is told who hasn't passed.
    deadline: quizCleanDeadline(q.deadline),
    questions
  };
}

function quizCleanDeadline(v) {
  const s = String(v || "").trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(Date.parse(s + "T00:00:00Z")) ? s : "";
}

async function setQuizGateEnabled(classCode, enabled) {
  const wasOn = !!((((await getClass(classCode).catch(() => null)) || {}).quizGate) || {}).enabled;
  await classesCol().doc(classCode).update({ quizGate: { enabled: !!enabled } });
  if (wasOn !== !!enabled) {
    await t29NotifyStudents(classCode, { to: "all", icon: "lock", tone: "gold",
      title: enabled ? "Your teacher turned quiz locks on" : "Your teacher turned quiz locks off",
      body: enabled ? "Some pages may need a passed quiz before you can use them." : "Quizzes no longer lock any pages.", href: "quizzes" });
  }
  return !!enabled;
}

async function addQuiz(classCode, quiz) {
  const clean = normalizeQuiz(quiz);
  if (!clean.questions.length) return { ok: false, error: "Add at least one question with two or more answer options." };
  const classRef = classesCol().doc(classCode);
  await fdb.runTransaction(async (t) => {
    const snap = await t.get(classRef);
    if (!snap.exists) throw new Error("Class not found.");
    const cls = withNewModuleDefaults(snap.data());
    cls.quizzes.push(clean);
    t.update(classRef, { quizzes: cls.quizzes });
  });
  return { ok: true, quiz: clean };
}

async function updateQuiz(classCode, quizId, quiz) {
  const classRef = classesCol().doc(classCode);
  return fdb.runTransaction(async (t) => {
    const snap = await t.get(classRef);
    if (!snap.exists) return { ok: false, error: "Class not found." };
    const cls = withNewModuleDefaults(snap.data());
    const idx = cls.quizzes.findIndex(q => q.id === quizId);
    if (idx === -1) return { ok: false, error: "That quiz couldn't be found." };
    // Editing a quiz must not flip it on or off: Active/Paused is its own switch.
    const clean = normalizeQuiz(Object.assign({}, quiz, { active: cls.quizzes[idx].active }), cls.quizzes[idx]);
    if (!clean.questions.length) return { ok: false, error: "Add at least one question with two or more answer options." };
    cls.quizzes[idx] = clean;
    t.update(classRef, { quizzes: cls.quizzes });
    return { ok: true };
  });
}

async function removeQuiz(classCode, quizId) {
  const classRef = classesCol().doc(classCode);
  await fdb.runTransaction(async (t) => {
    const snap = await t.get(classRef);
    if (!snap.exists) return;
    const cls = withNewModuleDefaults(snap.data());
    cls.quizzes = cls.quizzes.filter(q => q.id !== quizId);
    t.update(classRef, { quizzes: cls.quizzes });
  });
  return { ok: true };
}

async function setQuizActive(classCode, quizId, active) {
  const classRef = classesCol().doc(classCode);
  await fdb.runTransaction(async (t) => {
    const snap = await t.get(classRef);
    if (!snap.exists) return;
    const cls = withNewModuleDefaults(snap.data());
    const q = cls.quizzes.find(x => x.id === quizId);
    if (!q) return;
    q.active = !!active;
    t.update(classRef, { quizzes: cls.quizzes });
  });
  return { ok: true };
}

// "overdue" (past the due date), "today", "upcoming" or null (no deadline).
function quizDeadlineState(q, todayKey) {
  if (!q || !q.deadline) return null;
  const t = todayKey || nzDateKey();
  return q.deadline < t ? "overdue" : q.deadline === t ? "today" : "upcoming";
}
function quizDaysUntil(deadline, todayKey) {
  const a = Date.parse((todayKey || nzDateKey()) + "T00:00:00Z"), b = Date.parse(deadline + "T00:00:00Z");
  return Math.round((b - a) / 86400000);
}
function quizDeadlineLabel(deadline) {
  const d = new Date(deadline + "T00:00:00Z");
  return d.toLocaleDateString("en-NZ", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
}
// Students who haven't passed a quiz whose deadline has gone by:
// [{ quiz, students: [{ username, name }] }]. Pure; pass in the class and its students.
function quizOverdueRows(cls, students, todayKey) {
  const t = todayKey || nzDateKey();
  return (cls.quizzes || []).filter(q => q.active && q.deadline && q.deadline < t).map(q => ({
    quiz: q,
    students: (students || []).filter(s => s && s.username && s.role !== "teacher" && !(quizResultFor(s, q.id) || {}).passed)
      .map(s => ({ username: s.username, name: s.name || s.username }))
  })).filter(r => r.students.length);
}
// Teacher: nudge everyone who still hasn't passed this quiz.
async function remindQuizStudents(classCode, quizId) {
  const cls = withNewModuleDefaults(await getClass(classCode));
  const q = cls && cls.quizzes.find(x => x.id === quizId);
  if (!q) return { ok: false, count: 0 };
  const todo = await t29StudentsWhere(classCode, s => !(quizResultFor(s, q.id) || {}).passed);
  const label = QUIZ_UNLOCKABLE_MODULES.find(m => m.key === quizModuleKey(q))?.label;
  await t29NotifyStudents(classCode, { to: todo, icon: "quiz", tone: "coral",
    title: `Reminder: pass the quiz "${q.title}"`,
    body: q.deadline ? `It was due ${quizDeadlineLabel(q.deadline)}.${label ? " " + label + " stays locked until you pass." : ""}` : (label ? label + " stays locked until you pass." : ""),
    href: label ? (LIFESTYLE_NAV_HREF[q.moduleKey] || "student") : "student#practiceQuizzes" });
  return { ok: true, count: todo.length };
}
const LIFESTYLE_NAV_HREF = { bank: "bank", budget: "budget", termdeposit: "termdeposit", kiwisaver: "kiwisaver", loan: "loan", market: "market", store: "store", jobs: "jobs", transport: "transport", property: "property", insurance: "insurance", bigevents: "events", life: "life", gambling: "gambling", marketplace: "marketplace", sidehustle: "student" };

// Teacher: add several quizzes at once (the recommended set).
async function addQuizzes(classCode, quizzes) {
  const clean = (quizzes || []).map(q => normalizeQuiz(q)).filter(q => q.questions.length);
  if (!clean.length) return { ok: false, error: "Nothing to add." };
  const classRef = classesCol().doc(classCode);
  return fdb.runTransaction(async (t) => {
    const snap = await t.get(classRef);
    if (!snap.exists) return { ok: false, error: "Class not found." };
    const cls = withNewModuleDefaults(snap.data());
    const titles = new Set(cls.quizzes.map(q => String(q.title || "").trim().toLowerCase()));
    const added = [];
    for (const q of clean) {
      const title = q.title.toLowerCase();
      if (titles.has(title)) continue;
      titles.add(title);
      added.push(q);
    }
    if (added.length) t.update(classRef, { quizzes: cls.quizzes.concat(added) });
    return { ok: true, count: added.length };
  });
}
// Teacher: switch every quiz on (locking its module) or off at once.
async function setAllQuizzesActive(classCode, active) {
  const classRef = classesCol().doc(classCode);
  await fdb.runTransaction(async (t) => {
    const snap = await t.get(classRef);
    if (!snap.exists) return;
    const cls = withNewModuleDefaults(snap.data());
    cls.quizzes.forEach(q => { q.active = !!active; });
    t.update(classRef, { quizzes: cls.quizzes });
  });
  return { ok: true };
}

function quizResultFor(user, quizId) {
  const result = ((user && user.quizResults) || {})[quizId];
  return result && !(result.rewarded && result.attempts === 0) ? result : null;
}

// Grades one attempt and records it. Returns a per-question review so the
// student immediately sees WHICH ones they got wrong and why — the whole
// point of a literacy quiz is the explanation, not the score.
function quizQuestionContent(quiz) {
  return JSON.stringify([quizModuleKey(quiz), quiz.passMark, quiz.reward,
    quiz.questions.map(q => [q.id, q.text, q.options, q.answer, q.explain || ""])]);
}

async function submitQuizAttempt(username, classCode, quizId, answers, shownQuiz) {
  const userRef = usersCol().doc(username);
  const classRef = classesCol().doc(classCode);
  try {
    return await fdb.runTransaction(async (t) => {
      const userSnap = await t.get(userRef);
      const classSnap = await t.get(classRef);
      if (!userSnap.exists || !classSnap.exists) throw new Error("NOT_FOUND");
      const user = userSnap.data();
      if (user.role !== "student" || user.classCode !== classCode) throw new Error("NOT_FOUND");
      const cls = withNewModuleDefaults(classSnap.data());
      const quiz = cls.quizzes.find(q => q.id === quizId);
      if (!quiz || !quiz.active) throw new Error("NOT_FOUND");
      if (shownQuiz && quizQuestionContent(quiz) !== quizQuestionContent(shownQuiz)) throw new Error("CHANGED");

      const review = quiz.questions.map(q => {
        const raw = answers ? answers[q.id] : undefined;
        const chosen = (raw === undefined || raw === null || raw === "") ? null : Number(raw);
        return {
          id: q.id, text: q.text, options: q.options,
          chosen, answer: q.answer, correct: chosen === q.answer, explain: q.explain
        };
      });
      const total = review.length;
      const correct = review.filter(r => r.correct).length;
      const pct = total ? Math.round((correct / total) * 100) : 0;
      const passed = pct >= quiz.passMark;

      const results = user.quizResults || {};
      const prev = results[quizId] || { passed: false, bestPct: 0, attempts: 0, rewarded: false };
      const newlyPassed = passed && !prev.passed;
      const reward = quizRewardAmount(quiz.reward);
      const payReward = newlyPassed && reward > 0 && !prev.rewarded;
      results[quizId] = {
        passed: prev.passed || passed,
        bestPct: Math.max(prev.bestPct || 0, pct),
        lastPct: pct,
        attempts: (prev.attempts || 0) + 1,
        lastDate: nzDateKey(),
        rewarded: prev.rewarded || payReward
      };

      const update = { quizResults: results };
      // The reward is paid once, on the first pass ever — retaking a quiz
      // you've already passed can never farm it again.
      if (payReward) {
        const entry = buildLedgerEntry({ type: "quiz-reward", to: username, amount: reward, note: `Passed the quiz: ${quiz.title}` });
        update.balance = Math.round((Number(user.balance || 0) + reward) * 100) / 100;
        Object.assign(update, reportFieldsForLedger(user, username, cls.txns || [], [entry]));
        t.update(classRef, { txns: appendBudgetLedger(t, classRef, cls, [entry]) });
      }
      t.update(userRef, update);
      const moduleKey = quizModuleKey(quiz);
      const remaining = moduleKey && getQuizLockedModulesFromData(cls, { ...user, quizResults: results }).includes(moduleKey);
      return { ok: true, correct, total, pct, passed, newlyPassed, passMark: quiz.passMark, review, reward: payReward ? reward : 0, remaining: !!remaining };
    });
  } catch (e) {
    if (e.message === "NOT_FOUND") return { ok: false, changed: true, error: "This quiz is no longer available." };
    if (e.message === "CHANGED") return { ok: false, changed: true, error: "Your teacher changed this quiz. Close it, then open it again to see the new questions." };
    return { ok: false, error: "Something went wrong. Please try again." };
  }
}

// Teacher override: wipe one student's result for a quiz so they start
// again from scratch (which locks the module back up if the gate is on).
async function resetQuizResult(username, quizId) {
  const userRef = usersCol().doc(username);
  let hadResult = false, classCode = null;
  await fdb.runTransaction(async (t) => {
    hadResult = false; classCode = null; // reset every attempt — this callback can be retried
    const snap = await t.get(userRef);
    if (!snap.exists) return;
    const user = snap.data();
    const results = user.quizResults || {};
    hadResult = !!results[quizId]; classCode = user.classCode;
    if (!hadResult) return;
    // Resetting coursework must preserve whether the one-off bonus was paid.
    if (results[quizId].rewarded) results[quizId] = { passed: false, bestPct: 0, lastPct: 0, attempts: 0, lastDate: "", rewarded: true };
    else delete results[quizId];
    t.update(userRef, { quizResults: results });
  });
  if (hadResult && classCode) {
    const cls = await getClass(classCode).catch(() => null);
    const q = cls && (cls.quizzes || []).find(x => x.id === quizId);
    await t29NotifyStudents(classCode, { to: username, icon: "star", tone: "gold",
      title: `Your teacher reset your result for the quiz${q ? ": " + q.title : ""}`, body: "You can take it again.",
      href: q && quizModuleKey(q) ? LIFESTYLE_NAV_HREF[q.moduleKey] : "student#practiceQuizzes" });
  }
  return { ok: true };
}
