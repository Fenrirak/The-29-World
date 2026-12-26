// AI AGENTS: the Cloud Functions jobs use a copy of logic from this file.
// If you change interest or weekly event logic (or anything it depends on),
// REMIND THE OWNER to rebuild (npm run build in _cloud-functions/functions),
// upload the rebuilt file to GitHub, and redeploy the jobs from Cloud Shell.
// Uploading to GitHub alone does NOT update the jobs.
/* ===================== 29 World™ — data layer: money =====================
   Wages and allowances, savings, loans, automatic payments, term deposits,
   interest, net worth / leaderboard, reports, tax, the budgeting tool,
   savings goals and the parent view.
   Part of the data layer — see the top of data-core.js for how the five
   data-*.js files fit together.
====================================================================== */

// ===================== Wages & life-item allowances — two entry points =====================
// Same fix, same reasoning as interest (see the big comment above
// applyMyInterestIfDue/applyInterestToClassIfDue in this file): wages and
// life-item allowances are also brand-new money with no matching debit
// anywhere, so a student's session can only ever safely credit THEIR OWN
// account, never a classmate's. The old design tracked "who's been paid"
// in ONE shared object per job (payDayProgress/lifeDailyProgress) on the
// class doc — locked to teacher writes for exactly the "free money
// replay" reason explained on lockedFields in firestore.rules — so a
// student's page load calling autoPayDayIfDue/processDailyLifeAllowance
// always failed silently (caught, logged, page kept loading) and only a
// teacher's visit ever actually paid anyone.
//
// Fix: track "was I paid" PER STUDENT, on their own /users doc
// (lastWagePaid / lastLifeAllowanceWeeklyPaid / lastLifeAllowanceDailyPaid
// — plain self-writable date-key stamps, same idea as interest's
// lastInterestApplied). Every path that pays money funnels through the
// small _pay...() helpers below, each of which credits, stamps and records
// the receipt in one transaction — Firestore serializes
// concurrent transactions on the same document, so whichever path gets
// to a given student first "wins" and every other path's fresh re-check
// sees the stamp and backs off. This holds regardless of how many
// tabs/devices/paths hit the same student at once, exactly like interest.
//
//   1. payMyWageIfDue(username) / payMyDailyLifeAllowanceIfDue(username)
//      — called from student.js and from bank.js when the CURRENT
//      visitor is a student. Pays ONLY that one student's own wage/
//      allowance, if their own schedule says it's due. A student in a
//      class can receive the current period's pay when they visit on payday.
//
//   2. payDayForClassIfDue(classCode) / dailyLifeAllowanceForClassIfDue
//      (classCode) — called from teacher.js and from bank.js when the
//      CURRENT visitor is a teacher (the direct replacements for the old
//      class-wide autoPayDayIfDue/processDailyLifeAllowance). A
//      teacher's session CAN write every student's doc, so these keep
//      doing what the old auto-runs did — walk the whole roster and pay
//      everyone who's due — but the "who's due" and "don't double-pay"
//      checks are now per student, so anyone already paid via their own
//      visit is correctly skipped, and only the ones who haven't opened
//      anything yet get topped up. A teacher's visit is still a full
//      safety-net sweep of the class; it just no longer re-pays people
//      who don't need it.
//
// payDay(classCode) — the manual "Run Pay Day" button — shares the exact
// same per-student stamp, just with the schedule/day check bypassed
// (force): it can never double-pay someone the automatic path (or that
// student's own visit) already paid today, for the same reason the
// manual "Apply Interest" button can't.

// Pure: what would this student's wage payment be right now, if they're
// eligible? Returns null if they have no job, an unrecognized job, or
// haven't had this week's job task ticked as approved yet.
function computeWageCredit(cls, student) {
  if (!student.jobId) return null;
  const job = (cls.jobs || []).find(j => j.id === student.jobId);
  if (!job) return null;
  if (!isJobTaskApprovedThisWeek(student, cls)) return null;
  return wageCreditEstimate(cls, student, wageAttendance(cls, student));
}
// { done, expected } days logged for a check-in / questionnaire job (null for task jobs).
// The wage is paid as done / expected of the full wage, e.g. 3 of 5 days = 3/5.
function wageAttendance(cls, student) {
  const job = student && student.jobId ? (cls.jobs || []).find(j => j.id === student.jobId) : null;
  if (!job || jobLogType(job) === "tasks") return null;
  const st = jobLogStatus(student, job, cls, true);
  return { done: st.done, expected: st.expected };
}
// What this student's wage comes to after tax, life-event benefits and
// student loan repayments and KiwiSaver, whether or not this week's job task has been approved yet —
// the budget uses it to show what pay day will bring, and pay day itself
// pays exactly this. Assumes they have a job.
//
// Returns the take-home pay (`net`), the tax after any life-event tax cut
// (`taxAmount`), and every line of the payslip: `gross`, `bracketTax`
// (the normal bracket tax), `taxRefund` (the life-event tax cut), `boost`
// (the life-event pay change, can be negative) and `kiwi` (KiwiSaver, or
// null). Take-home pay includes the student loan and KiwiSaver deductions.
function wageCreditEstimate(cls, student, att) {
  const job = (cls.jobs || []).find(j => j.id === student.jobId) || {};
  const tier = getStudentTier(job, student);
  const fullWage = tier ? Number(tier.wage) || 0 : 0;
  const frac = att && att.expected > 0 ? Math.min(1, att.done / att.expected) : 1;
  const wage = Math.round(fullWage * frac * 100) / 100;
  let { net, taxAmount } = applyWageTax(cls, wage);
  const bracketTax = taxAmount;
  // Life items can boost/cut take-home wage (incomePercent) and knock a
  // percentage off the tax bill just withheld (taxCutPercent) — applied
  // here, after the normal bracket tax, so they layer on top instead of
  // interacting with the bracket math itself.
  const life = getLifeBenefitTotals(student);
  let boost = 0, taxRefund = 0;
  if (life.incomePercent) {
    const before = net;
    net = Math.round(net * (1 + life.incomePercent / 100) * 100) / 100;
    boost = Math.round((net - before) * 100) / 100;
  }
  if (life.taxCutPercent && taxAmount > 0) {
    taxRefund = Math.round(taxAmount * (life.taxCutPercent / 100) * 100) / 100;
    net = Math.round((net + taxRefund) * 100) / 100;
    taxAmount = Math.round((taxAmount - taxRefund) * 100) / 100;
  }
  const studentLoan = studentLoanPayroll(cls, student, wage, net);
  net = cleanAmount(net - studentLoan.amount);
  // KiwiSaver comes out last, as a percentage of the GROSS wage (that's
  // how it works in real life — it's worked out before tax, but taken
  // from the pay that's left after tax).
  const kiwi = kiwiSaverPayBreakdown(cls, student, wage, net, nzDateKey());
  if (kiwi && kiwi.you > 0) net = Math.round((net - kiwi.you) * 100) / 100;
  const tierLabel = tier ? tier.name : job.title;
  return { net, taxAmount, tierLabel, jobTitle: job.title || "", gross: Math.round(wage * 100) / 100, bracketTax, taxRefund, boost, kiwi, studentLoan,
           fullWage: Math.round(fullWage * 100) / 100, attendance: att ? { done: att.done, expected: att.expected } : null };
}

// PERF FIX: quick checks on the student doc the caller ALREADY read, used
// to skip opening a transaction that could only end in "nothing to do".
// Each transaction costs two round trips to the database (read, then
// commit) and the class-wide sweeps below run them one student at a
// time — so a class of 25 where nobody has, say, a daily allowance spent
// ~50 round trips (several seconds) on EVERY teacher page load doing
// nothing at all, because "nothing to pay" is deliberately left
// unstamped and so was re-checked forever.
//
// These mirror the "return without writing" checks inside the matching
// transactions exactly, so a skipped student gets the same outcome as
// before. The transactions themselves still re-check everything against
// fresh data before paying anyone, so these can never cause a double
// payment; at worst a change made in the last split second (say, a job
// assigned while this page was loading) is picked up on the next page
// load instead of this one — exactly how the "already paid today" skips
// next to them already behave.
function _hasRecognisedJob(cls, student) {
  return !!(student.jobId && (cls.jobs || []).some(j => j.id === student.jobId));
}
function _wageMightBePayable(cls, student) {
  return _hasRecognisedJob(cls, student) && isJobTaskApprovedThisWeek(student, cls);
}
function _interestMightBePayable(cls, student) {
  return computeInterestCredit(cls, student).changed;
}

// Each receipt, report total and payment stamp commits with its balance change.
function commitStudentCredit(tx, room, cls, ref, user, username, update, receipts) {
  const entries = receipts.map(buildLedgerEntry).reverse();
  if (entries.length) {
    update.reportAccounting = reportAccountingView({ ...user, username }, entries.concat(cls.txns || []));
    tx.update(room, { txns: appendBudgetLedger(tx, room, cls, entries) });
  }
  tx.update(ref, update);
}

async function _payStudentWage(classCode, username, dateKey, { force = false } = {}) {
  const ref = usersCol().doc(username), room = classesCol().doc(classCode);
  return fdb.runTransaction(async tx => {
    const user = (await tx.get(ref)).data(), cls = (await tx.get(room)).data();
    if (!cls || cls.archived || cls.cvDeletionPending || user?.role !== "student" || user.classCode !== classCode ||
        dateKey !== nzDateKey() || (!force && jobLogDayOf(dateKey) !== cls.payDay) ||
        wagePaidOn(user, dateKey)) return null;
    const job = (cls.jobs || []).find(j => j.id === user.jobId);
    if (!job) return null;
    const credit = computeWageCredit(cls, user);
    if (!credit) return jobLogType(job) === "tasks" ? { skippedUnapproved: true } : { skippedNoLogs: true };
    const update = {
      balance: cleanAmount((Number(user.balance) || 0) + credit.net),
      lastWagePaid: dateKey,
      payslips: [buildPayslip(cls, credit, dateKey), ...(user.payslips || [])].slice(0, PAYSLIPS_MAX)
    };
    if (credit.kiwi) update.kiwiSaver = kiwiSaverAfterPay(user, credit.kiwi, dateKey, cls);
    if (credit.studentLoan.amount > 0) update.loans = credit.studentLoan.loans;
    const extras = [];
    if (credit.taxAmount > 0) extras.push(`${fmtMoney(credit.taxAmount)} tax withheld`);
    if (credit.kiwi?.you > 0) extras.push(`${fmtMoney(credit.kiwi.you)} to KiwiSaver`);
    if (credit.studentLoan.amount > 0) extras.push(`${fmtMoney(credit.studentLoan.amount)} to student loans`);
    commitStudentCredit(tx, room, cls, ref, user, username, update, [{
      type: "wage", to: username, amount: credit.net, kiwi: credit.kiwi || null,
      note: "Pay day: " + credit.tierLabel + (extras.length ? ` (${extras.join(", ")})` : "")
    }]);
    return { credited: credit };
  });
}

async function payStudentLifeAllowance(classCode, username, dateKey, frequency, force) {
  const ref = usersCol().doc(username), room = classesCol().doc(classCode);
  const stamp = frequency === "weekly" ? "lastLifeAllowanceWeeklyPaid" : "lastLifeAllowanceDailyPaid";
  return fdb.runTransaction(async tx => {
    const user = (await tx.get(ref)).data(), cls = (await tx.get(room)).data();
    if (!cls || cls.archived || cls.cvDeletionPending || user?.role !== "student" || user.classCode !== classCode ||
        user[stamp] === dateKey || dateKey !== nzDateKey() ||
        (frequency === "weekly" && !force && jobLogDayOf(dateKey) !== cls.payDay)) return null;
    const amount = getLifeAllowanceByFrequency(user, frequency);
    if (!amount) return null;
    const update = { balance: cleanAmount((Number(user.balance) || 0) + amount), [stamp]: dateKey };
    commitStudentCredit(tx, room, cls, ref, user, username, update, [{
      type: "life-allowance", to: username, amount, note: `Life event allowance (${frequency})`
    }]);
    return amount;
  });
}

function _payStudentWeeklyLifeAllowance(classCode, username, dateKey, { force = false } = {}) {
  return payStudentLifeAllowance(classCode, username, dateKey, "weekly", force);
}

function _payStudentDailyLifeAllowance(classCode, username, dateKey) {
  return payStudentLifeAllowance(classCode, username, dateKey, "daily", false);
}

// Self-apply entry point — student.js, and bank.js for a student. Pays
// wages + weekly life allowance into ONLY the current student's own
// account, if their own schedule says it's due today.
async function payMyWageIfDue(username) {
  const todayKey = nzDateKey();
  const user = await getUser(username);
  if (!user || user.role !== "student") return 0;
  const cls = await getClass(user.classCode);
  if (!cls || !cls.payDay || cls.archived) return 0;
  if (nzDayName() !== cls.payDay) return 0;
  let count = 0;
  if (user.lastWagePaid !== todayKey && _wageMightBePayable(cls, user)) {
    const r = await _payStudentWage(user.classCode, username, todayKey);
    if (r && r.credited) count++;
  }
  if (user.lastLifeAllowanceWeeklyPaid !== todayKey && getLifeAllowanceByFrequency(user, "weekly")) {
    const credited = await _payStudentWeeklyLifeAllowance(user.classCode, username, todayKey);
    if (credited) count++;
  }
  return count;
}

// Self-apply entry point for the DAILY life-item allowance — runs every
// calendar day regardless of the class's pay day.
async function payMyDailyLifeAllowanceIfDue(username) {
  const todayKey = nzDateKey();
  const user = await getUser(username);
  if (!user || user.role !== "student") return 0;
  if (user.lastLifeAllowanceDailyPaid === todayKey) return 0;
  if (!getLifeAllowanceByFrequency(user, "daily")) return 0; // no daily allowance — see _wageMightBePayable
  const credited = await _payStudentDailyLifeAllowance(user.classCode, username, todayKey);
  return credited ? 1 : 0;
}

// Teacher-triggered entry point (auto, on page load) — replaces the old
// class-wide autoPayDayIfDue. Sweeps every student, paying whoever's due
// and hasn't already been paid today (by their own visit or an earlier
// pass of this same sweep).
function wagePaidOn(user, day) {
  return user.lastWagePaid === day || (user.payslips || []).some(s => s?.dateKey === day);
}

// Only the teacher can create or consume a due-date approval snapshot. Never
// reconstruct deductions or apply today's rates to a historical pay period.
async function settleApprovedWages(classCode, username) {
  const ref = usersCol().doc(username), room = classesCol().doc(classCode);
  return fdb.runTransaction(async tx => {
    const user = (await tx.get(ref)).data(), cls = (await tx.get(room)).data();
    if (!user || user.role !== "student" || user.classCode !== classCode || !cls || cls.archived) return 0;
    const pending = { ...(user.approvedWageSlips || {}) }, slips = [...(user.payslips || [])];
    const entries = [];
    const deductionUpdates = {};
    let changed = false, balance = Number(user.balance) || 0, last = user.lastWagePaid || "";
    for (const day of Object.keys(pending).sort()) {
      if (day >= nzDateKey()) continue;
      const proof = pending[day], slip = proof?.slip;
      if (!wagePaidOn(user, day)) {
        if (day <= (user.wageReviewThrough || "") || day <= last || proof?.classCode !== classCode ||
            slip?.dateKey !== day || !Number.isSafeInteger(Math.round(slip.net * 100)) ||
            !(slip.net >= 0) || (slip.kiwi && !proof.adjustments?.kiwiSaver) ||
            (slip.studentLoan && !proof.adjustments?.loans)) continue;
        const changes = Object.entries(proof.adjustments || {});
        if (changes.some(([key, delta]) => !["kiwiSaver","loans"].includes(key) ||
          JSON.stringify(deductionUpdates[key] ?? user[key] ?? null) !== JSON.stringify(delta.before))) continue;
        for (const [key, delta] of changes) deductionUpdates[key] = delta.after;
        balance = cleanAmount(balance + slip.net);
        last = day;
        slips.unshift({ ...slip, ts: Date.now() });
        entries.unshift(buildLedgerEntry({ type: "wage", to: username, amount: slip.net, note: "Approved pay for " + day }));
      }
      delete pending[day];
      changed = true;
    }
    if (!changed) return 0;
    const updates = { approvedWageSlips: pending };
    if (entries.length) {
      Object.assign(updates, deductionUpdates, { balance, lastWagePaid: last, payslips: slips.slice(0, PAYSLIPS_MAX) });
      tx.update(room, { txns: appendBudgetLedger(tx, room, cls, entries) });
      updates.reportAccounting = reportAccountingView({ ...user, username }, entries.concat(cls.txns || []));
    }
    tx.update(ref, updates);
    return entries.length;
  });
}

function wageReviewPeriod(user, cls) {
  if (cls.archived) return null;
  const yesterday = dateKeyPlusDays(nzDateKey(), -1);
  const through = user.wageReviewThrough || "";
  const dates = new Set(Object.keys(user.approvedWageSlips || {}).filter(day =>
    day <= yesterday && day > through && !wagePaidOn(user, day)));
  if (cls.payDay && (user.jobId || user.jobTaskApproval || user.lastWagePaid || user.payslips?.length)) {
    let day = yesterday;
    for (let i = 0; i < 7 && jobLogDayOf(day) !== cls.payDay; i++) day = dateKeyPlusDays(day, -1);
    const started = Math.max(Number(user.joinedAt) || 0, Number(cls.createdAt) || 0);
    const first = started > 0 ? nzDateKey(new Date(started)) : day;
    while (jobLogDayOf(day) === cls.payDay && day >= first && day > through) {
      if (!wagePaidOn(user, day)) dates.add(day);
      day = dateKeyPlusDays(day, -7);
    }
  }
  const sorted = [...dates].sort();
  if (!sorted.length) return null;
  const latest = sorted[sorted.length - 1];
  return { earliest: sorted[0], latest, count: sorted.length, dates: sorted, through: latest };
}

async function payDayForClassIfDue(classCode) {
  const cls = await getClass(classCode);
  if (!cls || !cls.payDay || cls.archived) return 0;
  if (nzDayName() !== cls.payDay) return 0;
  const result = await _runPayDayForClass(classCode, nzDateKey(), { force: false, cls });
  return result.newlyPaid;
}

// Manual "Run Pay Day" button (teacher.js) — always actually checks
// every student, even if today's auto-run (or students' own visits)
// already covered some of them. It will still never pay the same
// student twice for the same day; it only pays students who have a job
// but haven't been paid yet today (e.g. ones missed by an earlier
// partial/failed run, or ones assigned a job/approved after auto-run).
async function payDay(classCode) {
  return await _runPayDayForClass(classCode, nzDateKey(), { force: true });
}

// Limit concurrent work for background jobs that update independent student documents.
const SWEEP_PARALLEL = 6;
async function t29RunLimited(items, limit, fn) {
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      await fn(items[i], i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}
async function _runPayDayForClass(classCode, dateKey, { force = false, cls: precomputedCls } = {}) {
  const cls = precomputedCls || await getClass(classCode);
  if (!cls) return { paidCount: 0, newlyPaid: 0, hasJobs: false, unapprovedCount: 0 };
  const students = await getClassStudents(classCode, cls);
  let hasJobs = false;
  let paidCount = 0;
  let newlyPaid = 0;
  let unapprovedCount = 0;
  let noLogCount = 0; // check-in / questionnaire jobs with no days logged: earned nothing
  const toPay = [];
  for (const student of students) {
    if (student.jobId && (cls.jobs || []).find(j => j.id === student.jobId)) hasJobs = true;
    if (student.lastWagePaid === dateKey) { paidCount++; continue; } // already covered — cheap in-memory skip before opening a transaction
    if (!_wageMightBePayable(cls, student)) {
      // Same answer _payStudentWage's transaction would give, without the
      // two round trips: no job means nothing to pay, and a job whose task
      // isn't ticked yet is reported as unapproved.
      if (_hasRecognisedJob(cls, student) && !cls.archived) {
        const _j = (cls.jobs || []).find(j => j.id === student.jobId);
        if (jobLogType(_j) === "tasks") unapprovedCount++; else noLogCount++;
      }
      continue;
    }
    toPay.push(student);
  }
  // Payroll transactions share the class ledger. Serialize this sweep's writes
  // to avoid creating contention between payments from the same browser.
  for (const student of toPay) {
    const result = await _payStudentWage(classCode, student.username, dateKey, { force });
    if (result?.credited) { newlyPaid++; paidCount++; }
    else if (result?.skippedUnapproved) unapprovedCount++;
    else if (result?.skippedNoLogs) noLogCount++;
  }
  for (const student of students) {
    if (student.lastLifeAllowanceWeeklyPaid !== dateKey && getLifeAllowanceByFrequency(student, "weekly")) {
      await _payStudentWeeklyLifeAllowance(classCode, student.username, dateKey, { force });
    }
  }
  return { paidCount, newlyPaid, hasJobs, unapprovedCount, noLogCount };
}

// Teacher-triggered entry point (auto, on page load) for the DAILY
// life-item allowance — replaces the old class-wide
// processDailyLifeAllowance. Runs every calendar day, completely
// independent of the class's weekly Pay Day.
async function dailyLifeAllowanceForClassIfDue(classCode) {
  const cls = await getClass(classCode);
  if (!cls || cls.archived) return 0;
  const todayKey = nzDateKey();
  const students = await getClassStudents(classCode, cls);
  let newlyPaid = 0;
  for (const student of students) {
    if (student.lastLifeAllowanceDailyPaid !== todayKey && getLifeAllowanceByFrequency(student, "daily")) {
      if (await _payStudentDailyLifeAllowance(classCode, student.username, todayKey)) newlyPaid++;
    }
  }
  return newlyPaid;
}

/* ===================== Payslips =====================
   Every pay day saves a payslip on the student's own doc (user.payslips,
   newest first, the latest PAYSLIPS_MAX), written in the SAME transaction
   that pays them — so a payslip is a record of exactly what was paid, not
   a recalculation that could drift if the teacher later changes the tax
   brackets or the wage. The Jobs page shows them.
     { id, dateKey, ts, job, tier,
       gross,                      // the wage before anything comes off
       tax, taxBands: [{ from, upTo, rate, amount, tax }],
       taxRefund,                  // life-event tax cut
       boost,                      // life-event pay change (+ or -)
       kiwi: null | { rate, paused, you, employerRate, employerGross,
                      esctRate, esct, employerNet, govt },
       net }                       // what landed in their cash
   net = gross - tax + taxRefund + boost - studentLoan - kiwi.you, to the cent. */
const PAYSLIPS_MAX = 12;

// Payslips use the same bracket calculation as the amount deducted.
function wageTaxBands(cls, wage) {
  return calculateWageTax(cls, wage).bands;
}

function buildPayslip(cls, credit, dateKey) {
  const k = credit.kiwi;
  return {
    id: uid("ps"), dateKey, ts: Date.now(),
    job: credit.jobTitle || "", tier: credit.tierLabel || "",
    gross: credit.gross, tax: credit.bracketTax, taxBands: wageTaxBands(cls, credit.gross),
    taxRefund: credit.taxRefund || 0, boost: credit.boost || 0,
    kiwi: k ? {
      rate: k.rate, paused: !!k.paused, you: k.you, employerRate: k.employerRate || 0,
      employerGross: k.employerGross, esctRate: k.esctRate, esct: k.esct,
      employerNet: k.employerNet, govt: k.govt
    } : null,
    net: credit.net, studentLoan: credit.studentLoan?.amount || 0,
    // For check-in / questionnaire jobs: days logged out of days possible, and the full wage before scaling.
    attendance: credit.attendance || null, fullWage: credit.fullWage || credit.gross
  };
}

/* ===================== KiwiSaver =====================
   New Zealand's work-based retirement savings scheme, following the real
   rules as they stand from 1 April 2026:

     - Starting a job signs you up automatically (KiwiSaver is on for
       every class unless the teacher switches it off). You can opt out only between week 2 and
       week 8 (we allow the first 8 weeks) and get back what you put in.
       After that you stay a member, but can pause ("savings suspension").
     - YOU put in 3.5% of your pay before tax (the default since 1 April
       2026), or 4%, 6%, 8% or 10% if you choose — or 3% as a temporary
       lower rate. It's taken out of your pay every pay day.
     - YOUR EMPLOYER adds 3.5% of your pay on top (3% if you've dropped to
       3%). Their contribution is taxed first — Employer Superannuation
       Contribution Tax (ESCT) — at a rate set by what you earn in a year.
     - THE GOVERNMENT adds 25c for every $1 you put in, up to $260.72 a
       KiwiSaver year (1 July – 30 June). Nothing if you earn over $180,000
       a year. (In real life it's paid once a year; here it's added each
       pay day so students see it happen.)
     - The money is invested in a fund. Conservative / Balanced / Growth
       go up (and sometimes down) by different amounts — new members start
       in Balanced, the real default fund.
     - It's locked until you retire (65). The exceptions here are the real
       ones: buying your FIRST home (after enough time as a member, leaving
       $1,000 in), significant financial hardship (teacher-approved; not
       the government's contributions), and the teacher's "Retire the
       class", after which everyone can take out what they like.

   The game runs faster than real life (class savings interest is set per
   WEEK), so fund returns are per week too, with a teacher-set average and
   swing for each fund. A fund's result for a week is the same for every
   student in the class who's in it — worked out from the class code and
   the week (kiwiSaverFundReturn), so any page can show it without storing
   anything, and nobody's luck differs from a classmate's.

   Shapes:
     cls.kiwiSaver = { enabled, govt, funds: { conservative: {avg, swing}, ... },
                       firstHomeWeeks, firstHomeKeep, retired, retiredAt }
     user.kiwiSaver = { status: "member" | "optedOut", rate, fund, paused,
                        joinedKey, optOutUntil, balance,
                        you, employer, govt, growth, withdrawn,   // running totals
                        govtYear, govtThisYear, lastReturnWeek,
                        history: [{ w, fund, pct, gain, v }], firstHomeUsed }
     user.retiredJob = the job "Retire the class" took away, so Undo can
                       give it back (teacher-written only).

   Same "pay yourself safely" design as wages: everything a student's own
   visit does is a transaction on their OWN doc, and the teacher's visit
   sweeps the class for anyone who hasn't been round yet.
====================================================================== */
const KS_RATES = [3, 3.5, 4, 6, 8, 10];
const KS_DEFAULT_RATE = 3.5;
const KS_EMPLOYER_RATE = 3.5;
const KS_GOVT_PER_DOLLAR = 0.25;
const KS_GOVT_YEAR_MAX = 260.72;
const KS_GOVT_INCOME_LIMIT = 180000;
// ESCT bands from 1 April 2025 (unchanged for 2026/27): a year's pay plus
// the employer's contributions -> tax rate on those contributions.
const KS_ESCT_BANDS = [
  { upTo: 18720, rate: 10.5 }, { upTo: 64200, rate: 17.5 }, { upTo: 93720, rate: 30 },
  { upTo: 216000, rate: 33 }, { upTo: Infinity, rate: 39 }
];
const KS_OPT_OUT_DAYS = 56;
const KS_FUNDS = {
  conservative: { name: "Conservative", avg: 1, swing: 1, about: "Mostly cash and bonds. Small, steady growth that hardly ever goes down." },
  balanced: { name: "Balanced", avg: 2, swing: 3, about: "About half shares, half cash and bonds. Grows more, with some ups and downs." },
  growth: { name: "Growth", avg: 3, swing: 6, about: "Mostly shares. Grows the most over time, but some weeks it goes down." }
};
const KS_FUND_ORDER = ["conservative", "balanced", "growth"];
const KS_DEFAULT_FUND = "balanced";
const KS_HISTORY_MAX = 26;
const KS_CATCH_UP_WEEKS = 26; // a student away for longer than this only catches up the last 26 weeks
function ksRound(n) { return Math.round((Number(n) || 0) * 100) / 100; }

// The class's KiwiSaver settings, with defaults filled in.
function kiwiSaverSettings(cls) {
  const raw = (cls && cls.kiwiSaver) || {};
  const funds = {};
  KS_FUND_ORDER.forEach(k => {
    const f = (raw.funds && raw.funds[k]) || {};
    const avg = Number(f.avg), swing = Number(f.swing);
    funds[k] = {
      avg: f.avg !== undefined && f.avg !== null && Number.isFinite(avg) ? avg : KS_FUNDS[k].avg,
      swing: f.swing !== undefined && f.swing !== null && Number.isFinite(swing) && swing >= 0 ? swing : KS_FUNDS[k].swing
    };
  });
  const weeks = Number(raw.firstHomeWeeks), keep = Number(raw.firstHomeKeep);
  return {
    // On unless the teacher has switched it off.
    enabled: raw.enabled !== false,
    govt: raw.govt !== false,
    funds,
    firstHomeWeeks: raw.firstHomeWeeks !== undefined && Number.isFinite(weeks) && weeks >= 0 ? Math.floor(weeks) : 3,
    firstHomeKeep: raw.firstHomeKeep !== undefined && Number.isFinite(keep) && keep >= 0 ? ksRound(keep) : 1000,
    retired: !!raw.retired,
    retiredAt: raw.retiredAt || null
  };
}

// A clean copy of a student's KiwiSaver, or null if they've never had one.
function kiwiSaverOf(user) {
  const raw = user && user.kiwiSaver;
  if (!raw || typeof raw !== "object") return null;
  const num = v => ksRound(v);
  return {
    status: raw.status === "optedOut" ? "optedOut" : "member",
    rate: KS_RATES.includes(Number(raw.rate)) ? Number(raw.rate) : KS_DEFAULT_RATE,
    fund: KS_FUNDS[raw.fund] ? raw.fund : KS_DEFAULT_FUND,
    paused: !!raw.paused,
    joinedKey: raw.joinedKey || nzDateKey(),
    optOutUntil: raw.optOutUntil || null,
    balance: num(raw.balance), you: num(raw.you), employer: num(raw.employer), govt: num(raw.govt),
    growth: num(raw.growth), withdrawn: num(raw.withdrawn),
    govtYear: raw.govtYear || null, govtThisYear: num(raw.govtThisYear),
    lastReturnWeek: raw.lastReturnWeek || null,
    history: Array.isArray(raw.history) ? raw.history.slice(-KS_HISTORY_MAX) : [],
    firstHomeUsed: !!raw.firstHomeUsed
  };
}

// A brand-new member. `auto` = signed up automatically by starting a job,
// which is the only way in that comes with an opt-out window.
function ksNewMember(todayKey, auto) {
  return {
    status: "member", rate: KS_DEFAULT_RATE, fund: KS_DEFAULT_FUND, paused: false,
    joinedKey: todayKey, optOutUntil: auto ? dateKeyPlusDays(todayKey, KS_OPT_OUT_DAYS) : null,
    balance: 0, you: 0, employer: 0, govt: 0, growth: 0, withdrawn: 0,
    govtYear: null, govtThisYear: 0,
    // Last week counts as done, so the first fund result is for the week
    // they joined (applied the Monday after).
    lastReturnWeek: dateKeyPlusDays(budgetWeekStartKey(), -7),
    history: [], firstHomeUsed: false
  };
}

// KiwiSaver years run 1 July – 30 June. "2026" = 1 Jul 2026 – 30 Jun 2027.
function ksYearOf(dateKey) {
  const y = Number(dateKey.slice(0, 4)), m = Number(dateKey.slice(5, 7));
  return String(m >= 7 ? y : y - 1);
}
function ksEsctRate(yearlyPayPlusEmployer) {
  for (const b of KS_ESCT_BANDS) if (yearlyPayPlusEmployer <= b.upTo) return b.rate;
  return 39;
}
// How much the government adds for `contributed` of the student's own
// money, given what it has already added this KiwiSaver year.
function ksGovtMatch(ks, contributed, yearlyIncome, todayKey) {
  if (!(contributed > 0) || yearlyIncome > KS_GOVT_INCOME_LIMIT) return 0;
  const used = ks && ks.govtYear === ksYearOf(todayKey) ? ks.govtThisYear : 0;
  return ksRound(Math.max(0, Math.min(contributed * KS_GOVT_PER_DOLLAR, KS_GOVT_YEAR_MAX - used)));
}
function ksAddGovt(ks, amount, todayKey) {
  const year = ksYearOf(todayKey);
  if (ks.govtYear !== year) { ks.govtYear = year; ks.govtThisYear = 0; }
  ks.govtThisYear = ksRound(ks.govtThisYear + amount);
}
// What the student's job pays in a year (their wage x 52), for the
// government's $180,000 limit and ESCT. 0 with no job.
function ksYearlyPay(cls, user) {
  const job = user && user.jobId ? (cls.jobs || []).find(j => j.id === user.jobId) : null;
  const tier = job ? getStudentTier(job, user) : null;
  return tier ? (Number(tier.wage) || 0) * 52 : 0;
}

// Pure: what KiwiSaver does to one pay of `gross`, where `takeHome` is what
// would be left after tax (the most their own contribution can take).
// null = KiwiSaver isn't part of this pay at all (switched off, class
// retired, or they opted out). `enrolling` = this pay signs them up.
function kiwiSaverPayBreakdown(cls, user, gross, takeHome, todayKey) {
  const s = kiwiSaverSettings(cls);
  if (!s.enabled || s.retired || !(gross > 0)) return null;
  const existing = kiwiSaverOf(user);
  if (existing && existing.status !== "member") return null;
  const ks = existing || ksNewMember(todayKey, true);
  const base = { enrolling: !existing, paused: false, rate: ks.rate, employerRate: 0, you: 0, employerGross: 0, esctRate: 0, esct: 0, employerNet: 0, govt: 0 };
  if (ks.paused) return Object.assign(base, { paused: true });
  const you = ksRound(Math.min(gross * ks.rate / 100, Math.max(0, takeHome)));
  const employerRate = ks.rate < KS_EMPLOYER_RATE ? ks.rate : KS_EMPLOYER_RATE;
  const employerGross = ksRound(gross * employerRate / 100);
  const esctRate = ksEsctRate((gross + employerGross) * 52);
  const esct = ksRound(employerGross * esctRate / 100);
  const employerNet = ksRound(employerGross - esct);
  const govt = s.govt ? ksGovtMatch(ks, you, gross * 52, todayKey) : 0;
  return Object.assign(base, { you, employerRate, employerGross, esctRate, esct, employerNet, govt });
}

/* ---- Weekly fund results ---- */
// A number in [0, 1) that's always the same for the same text.
function ksHash01(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
  h ^= h >>> 15; h = Math.imul(h, 2246822507);
  h ^= h >>> 13; h = Math.imul(h, 3266489909);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}
// The fund's result (percent) for the week starting on Monday `mondayKey`:
// somewhere between avg - swing and avg + swing, every value equally likely.
function kiwiSaverFundReturn(cls, fund, mondayKey) {
  const f = kiwiSaverSettings(cls).funds[fund] || kiwiSaverSettings(cls).funds[KS_DEFAULT_FUND];
  const u = ksHash01(String((cls && cls.code) || "") + "|" + mondayKey + "|" + fund);
  return Math.round((f.avg + f.swing * (2 * u - 1)) * 100) / 100;
}
// Mondays of finished weeks whose result this member hasn't had yet.
function kiwiSaverPendingWeeks(ks, thisMonday) {
  if (!ks) return [];
  const lastWeek = dateKeyPlusDays(thisMonday, -7);
  let w = ks.lastReturnWeek ? dateKeyPlusDays(ks.lastReturnWeek, 7) : null;
  if (!w || w > lastWeek) return [];
  const earliest = dateKeyPlusDays(thisMonday, -7 * KS_CATCH_UP_WEEKS);
  if (w < earliest) w = earliest;
  const out = [];
  while (w <= lastWeek) { out.push(w); w = dateKeyPlusDays(w, 7); }
  return out;
}
// Brings a member's balance up to date with every finished week's fund
// result (mutates and returns ks). A $0 balance just moves the marker on.
function ksCatchUp(cls, ks, thisMonday) {
  const weeks = kiwiSaverPendingWeeks(ks, thisMonday || budgetWeekStartKey());
  if (!weeks.length) {
    if (!ks.lastReturnWeek) ks.lastReturnWeek = dateKeyPlusDays(thisMonday || budgetWeekStartKey(), -7);
    return ks;
  }
  if (kiwiSaverSettings(cls).enabled) {
    weeks.forEach(w => {
      if (!(ks.balance > 0)) return;
      const pct = kiwiSaverFundReturn(cls, ks.fund, w);
      const gain = ksRound(ks.balance * pct / 100);
      ks.balance = ksRound(ks.balance + gain);
      ks.growth = ksRound(ks.growth + gain);
      ks.history.push({ w, fund: ks.fund, pct, gain, v: ks.balance });
    });
    ks.history = ks.history.slice(-KS_HISTORY_MAX);
  }
  ks.lastReturnWeek = weeks[weeks.length - 1];
  return ks;
}
function kiwiSaverReturnsDue(cls, user) {
  const ks = kiwiSaverOf(user);
  if (!ks || !kiwiSaverSettings(cls).enabled) return false;
  return kiwiSaverPendingWeeks(ks, budgetWeekStartKey()).length > 0 && ks.balance > 0;
}

// The member's KiwiSaver after a pay day's contributions (signing them up
// first if this pay is what enrols them).
function kiwiSaverAfterPay(user, kiwi, todayKey, cls) {
  let ks = kiwiSaverOf(user) || ksNewMember(todayKey, true);
  if (cls) ks = ksCatchUp(cls, ks);
  if (!kiwi || kiwi.paused) return ks;
  ks.you = ksRound(ks.you + kiwi.you);
  ks.employer = ksRound(ks.employer + kiwi.employerNet);
  ks.govt = ksRound(ks.govt + kiwi.govt);
  ks.balance = ksRound(ks.balance + kiwi.you + kiwi.employerNet + kiwi.govt);
  if (kiwi.govt > 0) ksAddGovt(ks, kiwi.govt, todayKey);
  return ks;
}

// One student's catch-up, as a transaction on their own doc.
async function _ksApplyReturns(classCode, username, precomputedCls) {
  const userRef = usersCol().doc(username);
  let applied = false;
  try {
    await fdb.runTransaction(async (t) => {
      applied = false;
      const snap = await t.get(userRef);
      if (!snap.exists) return;
      const user = snap.data();
      if (user.role !== "student") return;
      const cls = precomputedCls || await getClass(classCode);
      if (!cls || cls.archived || !kiwiSaverReturnsDue(cls, user)) return;
      const ks = ksCatchUp(cls, kiwiSaverOf(user));
      t.update(userRef, { kiwiSaver: ks });
      applied = true;
    });
  } catch (e) {
    return false;
  }
  return applied;
}
// Student's own visit.
async function applyMyKiwiSaverReturnsIfDue(username) {
  const user = await getUser(username);
  if (!user || user.role !== "student") return 0;
  const cls = await getClass(user.classCode);
  if (!cls || cls.archived || !kiwiSaverReturnsDue(cls, user)) return 0;
  return (await _ksApplyReturns(user.classCode, username, cls)) ? 1 : 0;
}
// Teacher's visit: everyone who hasn't been round yet.
async function kiwiSaverReturnsForClassIfDue(classCode) {
  const cls = await getClass(classCode);
  if (!cls || cls.archived || !kiwiSaverSettings(cls).enabled) return 0;
  const students = await getClassStudents(classCode, cls);
  let count = 0;
  await t29RunLimited(students.filter(s => kiwiSaverReturnsDue(cls, s)), SWEEP_PARALLEL, async s => {
    if (await _ksApplyReturns(classCode, s.username, cls)) count++;
  });
  return count;
}

/* ---- What a student can do ---- */
// Runs `change(user, cls, ks, todayKey)` on the student's own doc in one
// transaction. `change` returns the fields to write (plus an optional
// `_log` entry and `_result`) or throws Error("CODE").
const KS_ERRORS = {
  OFF: "KiwiSaver isn't switched on for your class.",
  NOT_MEMBER: "You're not in KiwiSaver.",
  BAD_RATE: "Pick one of the contribution rates.",
  BAD_FUND: "Pick one of the funds.",
  BAD_AMOUNT: "Enter an amount greater than zero.",
  BROKE: "You don't have enough cash for that.",
  TOO_MUCH: "That's more than you can take out.",
  OPT_OUT_CLOSED: "You can only opt out in your first 8 weeks after being signed up. You can pause your contributions instead.",
  LOCKED: "Your KiwiSaver is locked until you retire.",
  RETIRED: "Your class has retired, so no more money goes into KiwiSaver."
};
async function _ksStudentAction(username, change) {
  const userRef = usersCol().doc(username);
  const sandbox = t29SvActive();
  try {
    const result = await fdb.runTransaction(async (t) => {
      const snap = await t.get(userRef);
      if (!snap.exists) throw new Error("NOT_FOUND");
      const user = snap.data();
      if (!user.classCode) throw new Error("NOT_FOUND");
      const classRef = classesCol().doc(user.classCode);
      const classSnap = await t.get(classRef);
      const cls = classSnap.exists ? withNewModuleDefaults(classSnap.data()) : null;
      if (!cls || cls.archived || cls.cvDeletionPending) throw new Error("NOT_FOUND");
      const todayKey = nzDateKey();
      const existing = kiwiSaverOf(user);
      const ks = existing ? ksCatchUp(cls, existing) : null;
      const { _log: log, _result: result = null, ...patch } = change(user, cls, ks, todayKey);
      if (log && !sandbox) {
        const entry = buildLedgerEntry(log);
        Object.assign(patch, reportFieldsForLedger(user, username, cls.txns, [entry]));
        t.update(classRef, { txns: appendBudgetLedger(t, classRef, cls, [entry]) });
      }
      t.update(userRef, patch);
      return result;
    });
    return { ok: true, result };
  } catch (e) {
    return { ok: false, error: KS_ERRORS[e.message] || "Something went wrong. Please try again." };
  }
}

// Joining, or changing rate / fund / pause. Any of the three can be left
// out. Someone with a job who's never been in is being signed up the
// automatic way (with an opt-out window); anyone else is joining by choice.
async function kiwiSaverSaveChoices(username, { rate, fund, paused } = {}) {
  return _ksStudentAction(username, (user, cls, ks, todayKey) => {
    const s = kiwiSaverSettings(cls);
    if (!s.enabled) throw new Error("OFF");
    if (rate !== undefined && !KS_RATES.includes(Number(rate))) throw new Error("BAD_RATE");
    if (fund !== undefined && !KS_FUNDS[fund]) throw new Error("BAD_FUND");
    let next = ks;
    if (!next) next = ksNewMember(todayKey, !!user.jobId);
    else if (next.status !== "member") {
      // Rejoining after opting out — by choice, so no opt-out window.
      next = Object.assign(next, { status: "member", joinedKey: todayKey, optOutUntil: null, paused: false,
        lastReturnWeek: dateKeyPlusDays(budgetWeekStartKey(), -7) });
    }
    if (rate !== undefined) next.rate = Number(rate);
    if (fund !== undefined) next.fund = fund;
    if (paused !== undefined) next.paused = !!paused;
    return { kiwiSaver: next, _result: { choices: next } };
  });
}

// Opting out (first 8 weeks only): what they put in comes back as cash;
// the employer's and government's money goes back to them.
async function kiwiSaverOptOut(username) {
  return _ksStudentAction(username, (user, cls, ks, todayKey) => {
    if (!ks || ks.status !== "member") throw new Error("NOT_MEMBER");
    if (!ks.optOutUntil || todayKey > ks.optOutUntil) throw new Error("OPT_OUT_CLOSED");
    const refund = ksRound(Math.max(0, ks.you - ks.withdrawn));
    const next = Object.assign(ksNewMember(todayKey, false), { status: "optedOut", joinedKey: ks.joinedKey, optOutUntil: null });
    const out = { kiwiSaver: next, balance: ksRound((user.balance || 0) + refund) };
    if (refund > 0) out._log = { type: "kiwisaver-refund", to: username, amount: refund, note: "Opted out of KiwiSaver. Your contributions refunded" };
    out._result = { refund };
    return out;
  });
}

// Putting extra money in from cash (a "voluntary contribution"). Counts
// towards the government's 25c-per-$1, like real life.
async function kiwiSaverContribute(username, amount) {
  amount = cleanAmount(amount);
  return _ksStudentAction(username, (user, cls, ks, todayKey) => {
    const s = kiwiSaverSettings(cls);
    if (!s.enabled) throw new Error("OFF");
    if (s.retired) throw new Error("RETIRED");
    if (!(amount > 0)) throw new Error("BAD_AMOUNT");
    if ((user.balance || 0) < amount) throw new Error("BROKE");
    let next = ks && ks.status === "member" ? ks : null;
    if (!next) throw new Error("NOT_MEMBER");
    const govt = s.govt ? ksGovtMatch(next, amount, ksYearlyPay(cls, user), todayKey) : 0;
    next.you = ksRound(next.you + amount);
    next.govt = ksRound(next.govt + govt);
    next.balance = ksRound(next.balance + amount + govt);
    if (govt > 0) ksAddGovt(next, govt, todayKey);
    return {
      kiwiSaver: next, balance: ksRound(user.balance - amount),
      _log: { type: "kiwisaver-in", from: username, amount, govt, note: "Extra KiwiSaver contribution" + (govt > 0 ? ` (+${fmtMoney(govt)} from the government)` : "") },
      _result: { govt }
    };
  });
}

// Taking money out once the class has retired.
async function kiwiSaverWithdraw(username, amount) {
  amount = cleanAmount(amount);
  return _ksStudentAction(username, (user, cls, ks) => {
    const s = kiwiSaverSettings(cls);
    if (!s.retired) throw new Error("LOCKED");
    if (!ks) throw new Error("NOT_MEMBER");
    if (!(amount > 0)) throw new Error("BAD_AMOUNT");
    if (amount > ks.balance + 0.001) throw new Error("TOO_MUCH");
    ks.balance = ksRound(ks.balance - amount);
    ks.withdrawn = ksRound(ks.withdrawn + amount);
    return {
      kiwiSaver: ks, balance: ksRound((user.balance || 0) + amount),
      _log: { type: "kiwisaver-out", to: username, amount, note: "KiwiSaver withdrawal (retired)" }
    };
  });
}

// Can this student put KiwiSaver towards buying a property right now?
// { eligible, available, reason } — `reason` says why not, in plain words.
function kiwiSaverFirstHomeInfo(cls, user, username) {
  const s = kiwiSaverSettings(cls);
  const ks = kiwiSaverOf(user);
  const no = reason => ({ eligible: false, available: 0, reason });
  if (!s.enabled || !ks || !(ks.balance > 0)) return no("");
  const ownsHome = (cls.properties || []).some(p => p.owner === username);
  if (s.retired) {
    if (ownsHome) return no("");
    return { eligible: true, available: ks.balance, reason: "" };
  }
  if (ks.firstHomeUsed) return no("You've already used your KiwiSaver for your first home.");
  if (ownsHome) return no("KiwiSaver can only go towards your first home, and you already own a property.");
  const weeksIn = Math.floor(daysBetweenKeys(ks.joinedKey, nzDateKey()) / 7);
  if (weeksIn < s.firstHomeWeeks) {
    return no(`You can use KiwiSaver for your first home once you've been in it for ${s.firstHomeWeeks} week${s.firstHomeWeeks === 1 ? "" : "s"} (you've been in for ${weeksIn}).`);
  }
  const available = ksRound(Math.max(0, ks.balance - s.firstHomeKeep));
  if (!(available > 0)) return no(`${fmtMoney(s.firstHomeKeep)} has to stay in your KiwiSaver, so there's nothing to take out for a home yet.`);
  return { eligible: true, available, reason: "" };
}

/* ---- Teacher ---- */
async function saveKiwiSaverSettings(classCode, settings) {
  const cls = await getClass(classCode);
  if (!cls) return { ok: false, error: "Class not found." };
  const cur = kiwiSaverSettings(cls);
  const funds = {};
  for (const k of KS_FUND_ORDER) {
    const f = (settings.funds && settings.funds[k]) || cur.funds[k];
    const avg = Number(f.avg), swing = Number(f.swing);
    if (!Number.isFinite(avg) || avg < -50 || avg > 50) return { ok: false, error: `Enter an average for ${KS_FUNDS[k].name} between -50% and 50%.` };
    if (!Number.isFinite(swing) || swing < 0 || swing > 50) return { ok: false, error: `Enter ups and downs for ${KS_FUNDS[k].name} between 0% and 50%.` };
    funds[k] = { avg: Math.round(avg * 100) / 100, swing: Math.round(swing * 100) / 100 };
  }
  const weeks = settings.firstHomeWeeks === undefined ? cur.firstHomeWeeks : Number(settings.firstHomeWeeks);
  const keep = settings.firstHomeKeep === undefined ? cur.firstHomeKeep : Number(settings.firstHomeKeep);
  if (!Number.isFinite(weeks) || weeks < 0 || weeks > 520) return { ok: false, error: "Enter the number of weeks before a first-home withdrawal (0 or more)." };
  if (!Number.isFinite(keep) || keep < 0) return { ok: false, error: "Enter how much has to stay in KiwiSaver (0 or more)." };
  const next = {
    enabled: settings.enabled === undefined ? cur.enabled : !!settings.enabled,
    govt: settings.govt === undefined ? cur.govt : !!settings.govt,
    funds, firstHomeWeeks: Math.floor(weeks), firstHomeKeep: ksRound(keep),
    retired: cur.retired, retiredAt: cur.retiredAt
  };
  await classesCol().doc(classCode).update({ kiwiSaver: next });
  const parts = [], everyone = [];
  if (cur.enabled !== next.enabled) everyone.push(next.enabled ? "KiwiSaver is now switched on" : "KiwiSaver is now switched off");
  if (cur.govt !== next.govt) parts.push(next.govt ? "the government contribution is now on" : "the government contribution is now off");
  KS_FUND_ORDER.forEach(k => {
    const a = cur.funds[k], b = next.funds[k];
    if (a.avg !== b.avg) parts.push(`${KS_FUNDS[k].name} fund average return ${a.avg}% → ${b.avg}%`);
    if (a.swing !== b.swing) parts.push(`${KS_FUNDS[k].name} fund ups and downs ±${a.swing}% → ±${b.swing}%`);
  });
  if (cur.firstHomeWeeks !== next.firstHomeWeeks) parts.push(`first-home withdrawals need ${next.firstHomeWeeks} weeks (was ${cur.firstHomeWeeks})`);
  if (cur.firstHomeKeep !== next.firstHomeKeep) parts.push(`${fmtMoney(next.firstHomeKeep)} must stay in KiwiSaver after a first-home withdrawal (was ${fmtMoney(cur.firstHomeKeep)})`);
  const out = [];
  if (everyone.length) out.push({ to: "all", icon: "kiwi", tone: "gold", title: "Your teacher changed KiwiSaver", body: everyone.join("; ") + ".", href: "kiwisaver" });
  if (parts.length) {
    const members = await t29StudentsWhere(classCode, s => { const k = kiwiSaverOf(s); return !!k && k.status === "member"; });
    out.push({ to: members, icon: "kiwi", tone: "gold", title: "Your teacher changed your KiwiSaver settings", body: parts.join("; ") + ".", href: "kiwisaver" });
  }
  await t29NotifyStudents(classCode, out);
  return { ok: true };
}

// Significant financial hardship: the teacher releases some of a
// student's KiwiSaver to them as cash. Like real life, the government's
// contributions can't come out this way.
function kiwiSaverHardshipMax(ks) {
  return ks ? ksRound(Math.max(0, ks.balance - ks.govt)) : 0;
}
async function kiwiSaverHardshipRelease(classCode, username, amount, reason) {
  amount = cleanAmount(amount);
  if (!(amount > 0)) return { ok: false, error: KS_ERRORS.BAD_AMOUNT };
  const userRef = usersCol().doc(username), classRef = classesCol().doc(classCode);
  const why = sanitizeUserText(reason || "", 120);
  try {
    await fdb.runTransaction(async (t) => {
      const [snap, classSnap] = await Promise.all([t.get(userRef), t.get(classRef)]);
      if (!snap.exists || !classSnap.exists) throw new Error("NOT_FOUND");
      const user = snap.data();
      const cls = withNewModuleDefaults(classSnap.data());
      if (user.classCode !== classCode || cls.archived || cls.cvDeletionPending) throw new Error("NOT_FOUND");
      const existing = kiwiSaverOf(user);
      if (!existing) throw new Error("NOT_MEMBER");
      const ks = ksCatchUp(cls, existing);
      if (amount > kiwiSaverHardshipMax(ks) + 0.001) throw new Error("TOO_MUCH");
      ks.balance = ksRound(ks.balance - amount);
      ks.withdrawn = ksRound(ks.withdrawn + amount);
      const entry = buildLedgerEntry({ type: "kiwisaver-out", to: username, amount,
        note: "KiwiSaver hardship withdrawal" + (why ? ": " + why : "") });
      t.update(userRef, { kiwiSaver: ks, balance: ksRound((user.balance || 0) + amount),
        ...reportFieldsForLedger(user, username, cls.txns, [entry]) });
      t.update(classRef, { txns: appendBudgetLedger(t, classRef, cls, [entry]) });
    });
  } catch (e) {
    if (e.message === "TOO_MUCH") return { ok: false, error: "That's more than can be released. The government's contributions have to stay in." };
    return { ok: false, error: KS_ERRORS[e.message] || "Something went wrong. Please try again." };
  }
  await t29NotifyStudents(classCode, { to: username, icon: "kiwi", tone: "mint",
    title: `Your teacher released ${fmtMoney(amount)} from your KiwiSaver`, body: "It was added to your cash balance." + (why ? ` Reason: ${why}` : ""), href: "kiwisaver" });
  return { ok: true };
}

// "Retire the class": everyone reaches 65. Every job is taken away (kept
// in user.retiredJob so Undo can give it back), nothing more goes into
// KiwiSaver, and everyone can take out as much as they like.
async function retireClass(classCode) {
  const cls = await getClass(classCode);
  if (!cls) return { ok: false, error: "Class not found." };
  const s = kiwiSaverSettings(cls);
  const students = await getClassStudents(classCode, cls);
  const failed = [];
  await t29RunLimited(students, SWEEP_PARALLEL, async st => {
    if (!st.jobId && !st.pendingPromotion) return;
    try {
      await usersCol().doc(st.username).update({
        retiredJob: { jobId: st.jobId || null, jobTierId: st.jobTierId || null, jobTierSince: st.jobTierSince || null },
        jobId: null, jobTierId: null, jobTierSince: null, pendingPromotion: null
      });
    } catch (e) { failed.push(st.name || st.username); }
  });
  await classesCol().doc(classCode).update({ kiwiSaver: Object.assign({}, s, { retired: true, retiredAt: Date.now() }) });
  await t29NotifyStudents(classCode, { to: students.filter(st => (st.jobId || st.pendingPromotion) && !failed.includes(st.name || st.username)).map(st => st.username), icon: "kiwi", tone: "gold",
    title: "Your teacher retired the class", body: "Your job has ended for now, so your wages stop. Your KiwiSaver savings are still yours.", href: "kiwisaver" });
  return { ok: true, failed };
}
async function undoRetireClass(classCode) {
  const cls = await getClass(classCode);
  if (!cls) return { ok: false, error: "Class not found." };
  const s = kiwiSaverSettings(cls);
  const students = await getClassStudents(classCode, cls);
  const failed = [], restored = [];
  await t29RunLimited(students, SWEEP_PARALLEL, async st => {
    if (!st.retiredJob) return;
    const r = st.retiredJob;
    const jobStillThere = r.jobId && (cls.jobs || []).some(j => j.id === r.jobId);
    const update = { retiredJob: firebase.firestore.FieldValue.delete() };
    // Only give the old job back if they haven't been given a new one since.
    if (!st.jobId && jobStillThere) Object.assign(update, { jobId: r.jobId, jobTierId: r.jobTierId || null, jobTierSince: r.jobTierSince || null });
    try { await usersCol().doc(st.username).update(update); restored.push(st.username); } catch (e) { failed.push(st.name || st.username); }
  });
  await classesCol().doc(classCode).update({ kiwiSaver: Object.assign({}, s, { retired: false, retiredAt: null }) });
  await t29NotifyStudents(classCode, { to: restored, icon: "kiwi", tone: "mint",
    title: "Your teacher ended retirement", body: "Your job is back, so your wages start again.", href: "jobs" });
  return { ok: true, failed };
}

// Plain-English description of when interest is next applied, for
// whichever page shows a student's interest rate/amount. Used in bank.js.
const INTEREST_FREQ_LABEL = { daily: "every day", weekly: "every week", fortnightly: "every 2 weeks", monthly: "every 4 weeks" };
const DAY_FULL = { Mon: "Monday", Tue: "Tuesday", Wed: "Wednesday", Thu: "Thursday", Fri: "Friday", Sat: "Saturday", Sun: "Sunday" };
function interestScheduleLabel(cls) {
  if (!cls || !cls.interestAuto) {
    return "Your teacher applies interest manually. There's no fixed schedule.";
  }
  const freq = cls.interestFrequency || "weekly";
  if (freq === "daily") return "Interest is paid automatically every day.";
  const dayName = DAY_FULL[cls.interestDay || "Fri"] || cls.interestDay;
  return `Interest is paid automatically ${INTEREST_FREQ_LABEL[freq] || "every week"}, on ${dayName}.`;
}

// Pure calculation shared by every path that pays interest (self-apply,
// the teacher-triggered auto batch, and the teacher's manual "Apply
// Interest" button) — see the three callers below. Keeping the math in
// ONE place means all three can never quietly disagree on how much
// interest a given balance/savings figure is worth.
function computeInterestCredit(cls, student) {
  student = acctLogical(student); // interest is worked out per account, so on the logical view (result is logical too)
  const savings = Number(student.savings ?? 0);
  const balance = Number(student.balance ?? 0);
  const savingsTax = acctInterest(cls, savings, cls.interestRate);
  const cashTax = acctInterest(cls, balance, cls.cashInterestRate);
  const updatedSavings = Math.round((savings + savingsTax.net) * 100);
  const updatedBalance = Math.round((balance + cashTax.net) * 100);
  if (!Number.isSafeInteger(updatedSavings) || !Number.isSafeInteger(updatedBalance)) {
    throw new Error("Interest could not be applied because an account balance is invalid or too large.");
  }
  const acct = acctComputeInterest(cls, student);
  return {
    acct,
    changed: savingsTax.net !== 0 || cashTax.net !== 0 || acct.changed,
    savingsNet: savingsTax.net, savingsTaxAmount: savingsTax.taxAmount,
    cashNet: cashTax.net, cashTaxAmount: cashTax.taxAmount,
    newSavings: updatedSavings / 100,
    newBalance: updatedBalance / 100
  };
}

function interestLines(username, credit) {
  const lines = [];
  function recordInterest(type, net, tax, accountName, bonus = false) {
    if (net > 0) lines.push({ type, to: username, amount: net,
      note: accountName + ' interest' + (bonus ? ' (incl. no-withdrawal bonus)' : '')
        + (tax > 0 ? ' (' + fmtMoney(tax) + ' tax withheld)' : '') });
    if (net < 0) lines.push({ type: 'overdraft-interest', from: username, amount: -net,
      note: 'Overdraft interest: ' + accountName });
  }
  recordInterest('interest', credit.savingsNet, credit.savingsTaxAmount, 'Savings account');
  for (const item of credit.acct.lines) {
    if (item.kind === 'fee') {
      lines.push({ type: 'account-fee', from: username, amount: item.amount, note: 'Account fee: ' + item.name });
    } else {
      recordInterest('interest', item.net, item.tax, item.name, item.bonus);
    }
  }
  recordInterest('cash-interest', credit.cashNet, credit.cashTaxAmount, 'Cash balance');
  return lines;
}

// Re-read the class terms and the student's accounts on each transaction attempt.
async function _creditStudentInterest(classCode, username, dateKey, { force = false } = {}) {
  const ref = usersCol().doc(username), room = classesCol().doc(classCode);
  return fdb.runTransaction(async tx => {
    const user = (await tx.get(ref)).data(), cls = (await tx.get(room)).data();
    if (!cls || cls.archived || cls.cvDeletionPending || user?.role !== "student" ||
        user.classCode !== classCode || dateKey !== nzDateKey() || user.lastInterestApplied >= dateKey ||
        (!force && !isInterestDueForUser(cls, user, dateKey))) return null;
    const credit = computeInterestCredit(cls, user);
    if (!credit.changed) return null;
    const fields = { savings: credit.newSavings, balance: credit.newBalance, lastInterestApplied: dateKey };
    if (credit.acct.accounts) fields.bankAccounts = credit.acct.accounts;
    commitStudentCredit(tx, room, cls, ref, user, username, acctStoreFields(user, fields), interestLines(username, credit));
    return credit;
  });
}

// Manual "Apply Interest" button (teacher.js) — pays every student who
// hasn't already been paid TODAY, regardless of the interestAuto
// schedule (it's a deliberate override, same spirit as payDay()'s manual
// "force" button). It can never double-pay someone the automatic
// schedule (or that student's own visit) already paid today — see
// _creditStudentInterest's lastInterestApplied check above, which this
// shares with every other path that pays interest.
async function applyInterest(classCode) {
  const cls = await getClass(classCode);
  if (!cls) return 0;
  const todayKey = nzDateKey();
  const students = await getClassStudents(classCode, cls);
  let count = 0;
  for (const student of students) {
    if (student.lastInterestApplied >= todayKey || !_interestMightBePayable(cls, student)) continue;
    if (await _creditStudentInterest(classCode, student.username, todayKey, { force: true })) count++;
  }
  return count;
}

// Legacy entry points still move between the spending balance and default savings.
function depositToSavings(username, amount) { return moveDefaultSavings(username, amount, true); }
function withdrawFromSavings(username, amount) { return moveDefaultSavings(username, amount, false); }

async function moveDefaultSavings(username, amount, depositing) {
  amount = cleanAmount(amount);
  if (!(amount > 0)) return { ok: false, error: "Enter an amount greater than zero." };
  const userRef = usersCol().doc(username);
  const sandbox = t29SvActive();
  try {
    await fdb.runTransaction(async (t) => {
      const snap = await t.get(userRef);
      if (!snap.exists) throw new Error("NOT_FOUND");
      const user = snap.data();
      if (acctDefaultClosed(user, "savings") || acctMainClosed(user)) throw new Error("CLOSED");
      if ((depositing ? user.balance : (user.savings || 0)) < amount) throw new Error("BROKE");
      const delta = depositing ? amount : -amount;
      const patch = { balance: acctRound(user.balance - delta), savings: acctRound((user.savings || 0) + delta) };
      if (!sandbox) {
        if (!user.classCode) throw new Error("NOT_FOUND");
        const classRef = classesCol().doc(user.classCode);
        const classSnap = await t.get(classRef);
        if (!classSnap.exists || classSnap.data().archived || classSnap.data().cvDeletionPending) throw new Error("NOT_FOUND");
        const cls = classSnap.data();
        const entry = buildLedgerEntry(depositing ? { type: "savings-deposit", from: username, amount, note: "Deposited into Savings Account" }
          : { type: "savings-withdraw", to: username, amount, note: "Withdrew from Savings Account" });
        Object.assign(patch, reportFieldsForLedger(user, username, cls.txns, [entry]));
        t.update(classRef, { txns: appendBudgetLedger(t, classRef, cls, [entry]) });
      }
      t.update(userRef, patch);
    });
  } catch (e) {
    if (e.message === "BROKE") return { ok: false, error: depositing ? "You don't have enough cash for that." : "You don't have that much in savings." };
    if (e.message === "CLOSED") return { ok: false, error: "That account is closed. Open it again from the Bank page first." };
    return { ok: false, error: "Something went wrong. Please try again." };
  }
  return { ok: true };
}

/* ===================== Loans ===================== */
function loanMoneyCents(value) {
  const cents = Math.round(Number(value) * 100);
  return Number.isSafeInteger(cents) ? cents : NaN;
}

function loanTierTerms(tier) {
  const min = loanMoneyCents(tier.min), max = loanMoneyCents(tier.max);
  const termWeeks = Number(tier.termWeeks), rate = Number(tier.rate);
  if (!(min >= 0 && max > min) || !Number.isInteger(termWeeks) || termWeeks < 1 || termWeeks > 520 ||
      !Number.isFinite(rate) || rate < 0 || rate > 100) {
    throw new LendingOfferError("Enter an increasing amount range, a term of 1 to 520 weeks, and a rate of 0 to 100%.");
  }
  return { min: min / 100, max: max / 100, termWeeks, rate,
    minCreditScore: lendingMinScore(tier.minCreditScore), checkAffordability: tier.checkAffordability === true };
}

async function addLoanTier(classCode, tier) {
  const terms = loanTierTerms(tier);
  const classRef = classesCol().doc(classCode);
  await fdb.runTransaction(async (t) => {
    const snap = await t.get(classRef);
    if (!snap.exists || snap.data().archived || snap.data().cvDeletionPending) throw new LendingOfferError("This class is no longer available.");
    const cls = withNewModuleDefaults(snap.data());
    cls.loanTiers.push({ id: uid("loantier"), ...terms, active: true });
    t.update(classRef, { loanTiers: cls.loanTiers });
  });
}
async function updateLoanTier(classCode, tierId, tier) {
  const terms = loanTierTerms(tier);
  const classRef = classesCol().doc(classCode);
  await fdb.runTransaction(async (t) => {
    const snap = await t.get(classRef);
    if (!snap.exists || snap.data().archived || snap.data().cvDeletionPending) throw new LendingOfferError("This class is no longer available.");
    const cls = withNewModuleDefaults(snap.data());
    const existing = cls.loanTiers.find(x => x.id === tierId);
    if (!existing) throw new LendingOfferError("This loan range was already removed. Refresh the list and try again.");
    Object.assign(existing, terms);
    t.update(classRef, { loanTiers: cls.loanTiers });
  });
}
async function removeLoanTier(classCode, tierId) {
  const classRef = classesCol().doc(classCode);
  await fdb.runTransaction(async (t) => {
    const snap = await t.get(classRef);
    if (!snap.exists || snap.data().archived || snap.data().cvDeletionPending) throw new LendingOfferError("This class is no longer available.");
    const cls = withNewModuleDefaults(snap.data());
    const next = cls.loanTiers.filter(x => x.id !== tierId);
    if (next.length !== cls.loanTiers.length) t.update(classRef, { loanTiers: next });
  });
}
async function saveLoanLimits(classCode, amount, count) {
  const cents = loanMoneyCents(amount), wholeCount = Number(count);
  if (!(cents >= 0 && Number.isSafeInteger(wholeCount) && wholeCount >= 0)) {
    throw new LendingOfferError("Enter a non-negative amount and a whole number of loans.");
  }
  await classesCol().doc(classCode).update({ maxLoanAmount: cents / 100, maxLoanCount: wholeCount });
}
// Lets a teacher dock lifestyle points for outstanding loan debt: for every
// `perAmount` a student currently owes (active loans only), they lose
// `points` off their computed lifestyle score. Feeds into lifestyleRating().
async function setLoanLifestylePenalty(classCode, { enabled, perAmount, points }) {
  const cents = loanMoneyCents(perAmount), wholePoints = Number(points);
  if (!(cents >= 0 && Number.isSafeInteger(wholePoints) && wholePoints >= 0) || (enabled && !(cents > 0 && wholePoints > 0))) {
    throw new LendingOfferError("Enter points and an amount greater than zero to turn on the penalty.");
  }
  const clean = {
    enabled: !!enabled,
    perAmount: cents / 100,
    points: wholePoints
  };
  const classRef = classesCol().doc(classCode);
  const old = await fdb.runTransaction(async t => {
    const snap = await t.get(classRef);
    const cls = snap.data();
    if (!cls || cls.archived || cls.cvDeletionPending) throw new LendingOfferError("This class is no longer available.");
    t.update(classRef, { "lifestyleConfig.loan": clean });
    return cls.lifestyleConfig?.loan || { enabled: false, perAmount: 0, points: 0 };
  });
  const desc = p => p.enabled && p.perAmount > 0 && p.points > 0 ? `lose ${p.points} lifestyle ${p.points === 1 ? "point" : "points"} for every ${fmtMoney(p.perAmount)} owing` : "no lifestyle penalty";
  if (!!old.enabled !== clean.enabled || (clean.enabled && (Number(old.perAmount) !== clean.perAmount || Number(old.points) !== clean.points))) {
    try {
      const borrowers = await t29StudentsWhere(classCode, s => (s.loans || []).some(l => l.status === "active"));
      await t29NotifyStudents(classCode, { to: borrowers, icon: "loan", tone: "gold",
        title: "Your teacher changed the loan lifestyle penalty", body: `Now: ${desc(clean)} (was: ${desc(old)}).`, href: "loan" });
    } catch (error) { console.warn("Could not notify borrowers of a saved penalty change", error); }
  }
  return clean;
}

// Which tier a requested amount falls into — the teacher's price ranges
// should be set up so they don't gap or overlap, but if ranges do overlap
// the first (lowest-set-up) match wins.
function findLoanTier(cls, amount) {
  return (cls.loanTiers || []).find(t => t.active && amount >= t.min && amount <= t.max) || null;
}

const STUDENT_LOAN_RATE = 0.12;
const DEFAULT_STUDENT_LOAN_THRESHOLD = 90;

function studentLoanThreshold(cls) {
  const amount = cleanAmount(cls?.studentLoanThreshold ?? DEFAULT_STUDENT_LOAN_THRESHOLD);
  return Number.isFinite(amount) && amount >= 0 ? amount : DEFAULT_STUDENT_LOAN_THRESHOLD;
}

function studentLoanDeduction(cls, gross) {
  return cleanAmount(Math.max(0, gross - studentLoanThreshold(cls)) * STUDENT_LOAN_RATE);
}

function studentLoanPayroll(cls, student, gross, available) {
  const deduction = Math.min(studentLoanDeduction(cls, gross), Math.max(0, available));
  let remaining = deduction;
  const loans = (student.loans || []).map(loan => {
    if (!(remaining > 0) || loan.kind !== "student" || loan.status !== "active" || !(loan.owed > 0)) return loan;
    const payment = Math.min(remaining, loan.owed);
    remaining = cleanAmount(remaining - payment);
    const owed = cleanAmount(loan.owed - payment);
    return owed ? { ...loan, owed } : { ...loan, owed: 0, status: "paid", paidDate: nzDateKey() };
  });
  return { amount: cleanAmount(deduction - remaining), loans };
}

async function saveStudentLoanThreshold(classCode, value) {
  const cents = loanMoneyCents(value);
  if (String(value ?? "").trim() === "" || !(cents >= 0)) {
    throw new Error("Enter a repayment threshold of $0 or more.");
  }
  await classesCol().doc(classCode).update({ studentLoanThreshold: cents / 100 });
}

// Class borrowing limits count principal and active loans across both loan types.
function loanLimitForAmount(cls, loans, amount) {
  const active = loans.filter(loan => loan.status === "active");
  const total = cleanAmount(amount + active.reduce((sum, loan) => sum + Number(loan.principal || 0), 0));
  if (cls.maxLoanAmount > 0 && total > cls.maxLoanAmount) return "OVER_MAX";
  if (cls.maxLoanCount > 0 && active.length >= cls.maxLoanCount) return "OVER_COUNT";
  return "";
}

function lendingMinScore(value) {
  return Math.min(CREDIT_MAX, Math.max(0, Math.round(Number(value) || 0)));
}

function lendingCreditCheck(minimum, score) {
  return minimum === 0 || (score !== null && score >= minimum);
}

// A credit limit represents potential debt. Budget for a repayment that
// reduces principal even when a plan's statement minimum is very small.
function cardWeeklyCommitment(plan) {
  const limit = Number(plan.limit) || 0;
  const repaymentPct = Math.max(Number(plan.minPct) || 0, (Number(plan.rate) || 0) + 2);
  const weekly = limit * repaymentPct / 200 + (Number(plan.monthlyFee) || 0) / 4;
  return Math.ceil(weekly * 100 - 1e-8) / 100;
}

class LendingOfferError extends Error {}

// The loan charges a week of interest at opening and then every Monday.
// This estimate assumes one payment before each following Monday, starting this week.
function loanWeeklyEstimate(amount, rate, weeks, firstInterest = true) {
  const factor = 1 + rate / 100, principal = loanMoneyCents(amount);
  let low = 1, high = Math.round((principal / 100) * (firstInterest ? factor : 1) * 100);
  if (!Number.isSafeInteger(high) || high < 1) return { weekly: 0, total: 0 };
  // Find the smallest whole-cent payment that repays the loan by the end
  // of the term. The estimate follows the same rounding as the live charge.
  const simulate = payment => {
    let balance = principal, total = 0;
    for (let i = 0; i < weeks && balance > 0; i++) {
      if (i > 0 || firstInterest) balance = Math.round((balance / 100) * factor * 100);
      if (!Number.isSafeInteger(balance)) return { balance: Infinity, total: Infinity };
      const paid = Math.min(balance, payment);
      balance -= paid;
      total += paid;
    }
    return { balance, total };
  };
  while (low < high) {
    const mid = low + Math.floor((high - low) / 2);
    if (simulate(mid).balance > 0) low = mid + 1;
    else high = mid;
  }
  return { weekly: low / 100, total: simulate(low).total / 100 };
}

function lendingWeeklyBudget(cls, user, username = user.username) {
  const today = nzDateKey(), week = isoWeekKey();
  const { net } = wageCreditEstimate(cls, user, null);
  const recentPay = (user.payslips || []).filter(p => p.dateKey && p.dateKey <= today && daysBetweenKeys(p.dateKey, today) <= 28)
    .sort((a, b) => b.dateKey.localeCompare(a.dateKey))[0];
  const wage = !cls.payDay || !user.jobId ? 0 : recentPay ? Math.min(net, Math.max(0, Number(recentPay.net) || 0))
    : isJobTaskApprovedThisWeek(user, cls) ? wageCreditEstimate(cls, user, wageAttendance(cls, user)).net : 0;
  let income = wage + (cls.payDay ? getLifeAllowanceByFrequency(user, "weekly") : 0);
  let bills = homeContributionOf(cls, username) + transportWeeklyAmount(cls, user).total;
  (cls.properties || []).forEach(p => {
    if (p.owner === username) {
      if (p.occupancy === "rented") income += Number(p.rentPerWeek) || 0;
      if (p.mortgage?.weeksLeft > 0) bills += mortgageWeekAmount(p.mortgage).total;
    }
    if (p.sublet?.tenant === username) bills += Number(p.sublet.price) || 0;
  });
  (cls.npcProperties || []).forEach(p => {
    if (p.tenant === username) bills += Number(p.rentPerWeek) || 0;
  });
  // If the mortgage or rent was prepaid or move-in week is free, it still belongs in a normal weekly budget.
  for (const a of budgetAutomations(cls).filter(a => a.active && a.type !== "savings-transfer")) {
    const weekly = (Number(a.amount) || 0) * 7 / (FREQ_DAYS[a.frequency] || 7);
    if (a.studentUser === username) bills += weekly;
    else if (a.studentUser === cls.teacher && (a.toUser === username || a.toUser === AUTOPAY_ALL_STUDENTS)) income += weekly;
  }
  bills += budgetInsuranceInfo(cls, user, username).gap;
  const overdraft = overdraftBalances(user, cls);
  bills += overdraft.everyday + overdraft.other;
  for (const loan of user.loans || []) {
    if (loan.status !== "active" || loan.kind === "student" || !(loan.owed > 0)) continue;
    const due = typeof loan.dueDate === "string" ? loan.dueDate : "";
    const weeksLeft = Math.min(520, Math.max(1, Math.ceil(daysBetweenKeys(today, due) / 7) || 1));
    const accrues = loan.weeklyCompounding ? Number(loan.rate) || 0 : 0;
    const projected = { ...loan };
    const interest = accrueLoanInterest(projected, week);
    if (interest?.unsafe || !Number.isSafeInteger(loanMoneyCents(projected.owed))) {
      return { income: cleanAmount(income), bills: NaN, spare: NaN };
    }
    if (weeksLeft === 1 && due <= today) bills += Number(projected.owed);
    else bills += loanWeeklyEstimate(projected.owed, accrues, weeksLeft, false).weekly;
  }
  for (const card of cardsActive(user)) {
    const plan = cardPlanById(cls, card.planId);
    if (!plan) continue;
    const minLeft = cardMinimumRemaining(card.stmt);
    const limitReserve = cardWeeklyCommitment(plan);
    bills += Math.max(limitReserve, minLeft > 0.004 && today >= card.stmt.dueKey ? minLeft
      : Math.max(minLeft, (card.balance * plan.minPct / 100) || 0) / 2);
  }
  income = cleanAmount(income);
  bills = cleanAmount(bills);
  return { income, bills, spare: cleanAmount(income - bills) };
}

function bankLoanOffer(cls, user, amount, username = user.username) {
  if (!(amount > 0) || !Number.isSafeInteger(Math.round(amount * 100))) return { error: "Enter an amount greater than zero." };
  if (isModuleLockedForStudentFromData(cls, user, username, "loan")) return { error: "New loans are locked for you right now. Check your dashboard for what will unlock them." };
  const tier = findLoanTier(cls, amount);
  if (!tier) return { error: "That amount is outside the loan ranges your teacher has set." };
  const limit = loanLimitForAmount(cls, user.loans || [], amount);
  if (limit === "OVER_MAX") return { error: "That would put you above your class borrowing limit." };
  if (limit === "OVER_COUNT") return { error: "You already have the maximum number of loans your teacher allows." };
  const minimum = lendingMinScore(tier.minCreditScore), score = creditScoreOf(cls, user).score;
  const term = Math.round(Number(tier.termWeeks));
  const rate = Number(tier.rate);
  if (!Number.isInteger(term) || term < 1 || term > 520 || !Number.isFinite(rate) || rate < 0 || rate > 100) return { error: "This loan range needs updated terms. Ask your teacher to check it." };
  const quote = loanWeeklyEstimate(amount, rate, term);
  if (!(quote.total > 0) || !Number.isSafeInteger(Math.round(quote.total * 100))) return { error: "That loan amount is too high." };
  const budget = lendingWeeklyBudget(cls, user, username);
  const creditOK = lendingCreditCheck(minimum, score);
  const after = cleanAmount(budget.spare - quote.weekly);
  const budgetCheck = tier.checkAffordability === true;
  if (budgetCheck && !Number.isFinite(after)) return { error: "Your current loan information is incomplete. Ask your teacher to check it before borrowing again." };
  return { tier, ...quote, budget, after, budgetCheck, creditOK, minimum, score,
    terms: [tier.id, term, rate, minimum, budgetCheck],
    approved: creditOK && (!budgetCheck || after >= 0) };
}

async function takeLoan(username, classCode, amount, reviewedTerms, requestId = uid("loan")) {
  amount = cleanAmount(amount);
  const userRef = usersCol().doc(username);
  const classRef = classesCol().doc(classCode);
  try {
    return await fdb.runTransaction(async (t) => {
      const userSnap = await t.get(userRef);
      const classSnap = await t.get(classRef);
      if (!userSnap.exists || !classSnap.exists) throw new Error("NOT_FOUND");
      const user = userSnap.data();
      const cls = withNewModuleDefaults(classSnap.data());
      const sandbox = t29SvActive();
      if (cls.archived || cls.cvDeletionPending || user.cvDeletionPending || (!sandbox && (user.role !== "student" || user.classCode !== classCode))) {
        throw new LendingOfferError("New loans are unavailable for this account.");
      }
      const existingLoans = user.loans || [];
      const existing = existingLoans.find(loan => loan?.id === requestId);
      if (existing) {
        if (existing.principal !== amount) throw new LendingOfferError("This loan request is already recorded with a different amount.");
        return { ok: true, owed: existing.owed };
      }
      const offer = bankLoanOffer(cls, user, amount, username);
      if (offer.error) throw new LendingOfferError(offer.error);
      if (reviewedTerms && JSON.stringify(offer.terms) !== JSON.stringify(reviewedTerms)) throw new LendingOfferError("The loan terms changed. Review the updated offer.");
      if (!offer.creditOK) throw new LendingOfferError(`This loan needs a credit score of ${offer.minimum} or higher.`);
      if (!offer.approved) throw new LendingOfferError("The weekly repayment is above your estimated budget. Try a smaller amount.");
      const { tier } = offer;
      const now = trustedNow(), todayKey = nzDateKey(now);
      const dueDate = dateKeyPlusDays(todayKey, offer.terms[1] * 7);
      // tier.rate is a WEEKLY rate that compounds live, not a lump sum
      // pre-computed for the whole term up front. The first week's
      // interest is charged right here, the moment the loan is taken out;
      // after that, processLoanInterest() charges the same weekly rate
      // again every Monday for as long as the loan stays active, so
      // paying it off early genuinely saves interest.
      const rate = offer.terms[2];
      const owed = loanMoneyCents(amount * (1 + rate / 100)) / 100;
      const balance = loanMoneyCents(user.balance) + loanMoneyCents(amount);
      if (!Number.isSafeInteger(balance)) throw new LendingOfferError("Your cash balance needs review before you take out a loan.");
      const interestAmt = Math.round((owed - amount) * 100) / 100;
      const loan = {
        id: requestId, tierId: tier.id, principal: amount, rate, termWeeks: offer.terms[1],
        interestAmt, owed, takenDate: todayKey, dueDate,
        // Which ISO week this loan last had interest charged for — set to
        // the taking week so the very next Monday job doesn't double-charge
        // a loan taken earlier that same week (or on the Monday itself).
        lastInterestWeek: isoWeekKey(now), status: "active",
        // Marks this loan as taken out under the weekly-compounding model
        // (added after the original "one interest charge at take-out only"
        // version). Loans taken before that change don't have this flag,
        // and processLoanInterest below only compounds flagged loans — so
        // existing loans keep accruing interest exactly the way they did
        // when the student took them out; only loans taken out from now on
        // compound weekly.
        weeklyCompounding: true
      };
      const patch = { balance: balance / 100, loans: existingLoans.concat([loan]) };
      if (!sandbox) {
        const entry = buildLedgerEntry({ type: "loan-taken", to: username, amount,
          note: `Loan taken: ${fmtMoney(owed)} owed so far (${rate}%/week, compounding every Monday until paid off)` });
        Object.assign(patch, reportFieldsForLedger(user, username, cls.txns || [], [entry]));
        t.update(classRef, { txns: appendBudgetLedger(t, classRef, cls, [entry]) });
      }
      t.update(userRef, patch);
      return { ok: true, owed };
    });
  } catch (e) {
    if (e instanceof LendingOfferError) return { ok: false, error: e.message };
    if (e.message === "NOT_FOUND") return { ok: false, error: "Your classroom or account is no longer available." };
    const current = await getUser(username, { fresh: true }).catch(() => null);
    const recorded = current?.classCode === classCode && current.loans?.find(loan => loan?.id === requestId);
    if (recorded && recorded.principal === amount) return { ok: true, owed: recorded.owed };
    return { ok: false, uncertain: true, error: "Couldn’t confirm whether the loan was saved. Check My loans before trying again." };
  }
}

async function repayLoan(username, loanId, amount, reviewedOwed) {
  const paid = loanMoneyCents(amount);
  if (!(paid > 0)) return { ok: false, error: "Enter an amount greater than zero." };
  const userRef = usersCol().doc(username);
  try {
    return await fdb.runTransaction(async (t) => {
      const snap = await t.get(userRef);
      if (!snap.exists) throw new Error("NOT_FOUND");
      const user = snap.data();
      const loans = user.loans || [];
      const loan = loans.find(l => l.id === loanId && l.status === "active");
      if (!loan) throw new Error("NOT_FOUND");
      const balance = loanMoneyCents(user.balance);
      if (!Number.isSafeInteger(balance)) throw new Error("BAD_BALANCE");
      if (balance < paid) throw new Error("BROKE");
      const classRef = classesCol().doc(user.classCode);
      const sandbox = t29SvActive();
      const classSnap = sandbox ? null : await t.get(classRef);
      const cls = sandbox ? null : classSnap.data();
      if (!sandbox && (!classSnap.exists || cls.archived || cls.cvDeletionPending || user.cvDeletionPending)) throw new Error("NOT_FOUND");
      const now = trustedNow(), interest = accrueLoanInterest(loan, isoWeekKey(now));
      const owed = loanMoneyCents(loan.owed);
      if (interest?.unsafe || !(owed > 0)) throw new Error("BAD_BALANCE");
      if (reviewedOwed != null && loanMoneyCents(reviewedOwed) !== owed) throw new Error("STALE");
      if (paid > owed) throw new Error("TOO_MUCH");
      loan.owed = (owed - paid) / 100;
      // paidDate lets report cards judge on-time vs late repayment against
      // dueDate — loans repaid before this field existed simply have no
      // paidDate, and report cards show those as "unknown" rather than
      // guessing.
      const fullyPaid = loan.owed <= 0;
      if (fullyPaid) { loan.status = "paid"; loan.paidDate = nzDateKey(now); }
      const patch = { balance: (balance - paid) / 100, loans };
      if (!sandbox) {
        const entries = [buildLedgerEntry({ type: "loan-repayment", from: username, amount: paid / 100,
          note: fullyPaid ? "Loan fully repaid" : "Loan repayment" })];
        if (interest?.interest > 0) entries.push(loanInterestEntry(username, interest));
        Object.assign(patch, reportFieldsForLedger(user, username, cls.txns || [], entries));
        t.update(classRef, { txns: appendBudgetLedger(t, classRef, cls, entries) });
      }
      t.update(userRef, patch);
      return { ok: true, fullyPaid, owed: loan.owed };
    });
  } catch (e) {
    if (e.message === "BROKE") return { ok: false, error: "You don't have enough cash for that." };
    if (e.message === "BAD_BALANCE") return { ok: false, error: "Ask your teacher to check your cash and loan balances before making a repayment." };
    if (e.message === "STALE") return { ok: false, stale: true, error: "The amount owed changed. Review the new balance before paying." };
    if (e.message === "NOT_FOUND") return { ok: false, error: "That loan couldn't be found." };
    if (e.message === "TOO_MUCH") return { ok: false, error: "That's more than you owe on this loan. Enter an amount up to what's left." };
    return { ok: false, error: "Something went wrong. Please try again." };
  }
}

// Charges compounding interest on every still-active loan for each ISO week that
// has started since the loan was last charged (lastInterestWeek), the first time
// anyone opens a page in a new week. A loan's very first week of interest is
// charged the moment it's taken out (see takeLoan) — this only ever adds the 2nd,
// 3rd, ... week's interest on top of that.
// This used to run on Mondays only, so a Monday nobody opened the site was skipped
// for good — and a student who simply stayed away on Mondays never paid weekly
// interest at all. Now every missed week is made up (capped at a year), and the
// per-loan lastInterestWeek stamp still means (a) re-running it in the same week
// (e.g. the teacher reloading the page) never double-charges, and (b) a loan that is
// fully repaid is status "paid", never matches the active filter, and stops accruing.
// Whole ISO weeks from one isoWeekKey() value to another (null if either is unreadable).
function isoWeeksBetween(fromKey, toKey) {
  const monday = k => {
    const m = /^(\d{4})-W(\d{1,2})$/.exec(String(k || ""));
    if (!m) return null;
    const jan4 = new Date(Date.UTC(Number(m[1]), 0, 4));
    return jan4.getTime() - ((jan4.getUTCDay() + 6) % 7) * 86400000 + (Number(m[2]) - 1) * 7 * 86400000;
  };
  const a = monday(fromKey), b = monday(toKey);
  return a === null || b === null ? null : Math.round((b - a) / (7 * 86400000));
}

function accrueLoanInterest(loan, weekKey) {
  if (loan.status !== "active" || loan.kind === "student" || !loan.weeklyCompounding || loan.lastInterestWeek === weekKey) return null;
  const gap = isoWeeksBetween(loan.lastInterestWeek, weekKey);
  if (gap !== null && gap <= 0) return null;
  const weeks = Math.min(52, gap ?? 1);
  const before = loanMoneyCents(loan.owed), rate = Number(loan.rate);
  if (!(before >= 0) || !Number.isFinite(rate) || rate < 0) return { unsafe: true };
  let owed = before;
  for (let i = 0; i < weeks; i++) {
    owed = loanMoneyCents((owed / 100) * (1 + rate / 100));
    if (!Number.isSafeInteger(owed)) return { unsafe: true };
  }
  loan.owed = owed / 100;
  loan.lastInterestWeek = weekKey;
  return { interest: (owed - before) / 100, owedAfter: loan.owed, weeks };
}

function loanInterestEntry(username, charge) {
  return buildLedgerEntry({ type: "loan-interest", to: username, amount: charge.interest,
    note: (charge.weeks > 1 ? `${charge.weeks} weeks of loan interest` : "Weekly loan interest") + `. Now owe ${fmtMoney(charge.owedAfter)}` });
}

async function processLoanInterest(classCode) {
  const weekKey = isoWeekKey();
  const selfOnly = t29SessionStudent();
  // Once a full pass has finished for this week, nothing more can come due until the
  // next one (a loan taken later this week is stamped with this week already).
  const doneKey = "t29-loanint-" + classCode + "-" + (selfOnly || "teacher") + "-" + weekKey;
  try { if (sessionStorage.getItem(doneKey) === "1") return 0; } catch (e) { /* private mode */ }
  const cls = await getClass(classCode);
  if (!cls || cls.archived) return 0;
  const classRef = classesCol().doc(classCode), sandbox = t29SvActive();
  const students = selfOnly ? [await getUser(selfOnly)].filter(Boolean) : await getClassStudents(classCode);
  let count = 0, failed = false;
  for (const student of students) {
    const loans = student.loans || [];
    const due = loans.filter(l => l.status === "active" && l.weeklyCompounding && l.lastInterestWeek !== weekKey);
    if (due.length === 0) continue;
    const userRef = usersCol().doc(student.username);
    let result;
    try {
      result = await fdb.runTransaction(async (t) => {
        const snap = await t.get(userRef);
        if (!snap.exists) return { count: 0 };
        const user = snap.data();
        const classSnap = sandbox ? null : await t.get(classRef);
        const live = classSnap?.data();
        if (classSnap && (!live || live.archived || live.cvDeletionPending || user.cvDeletionPending || user.classCode !== classCode)) return { count: 0 };
        const liveLoans = user.loans || [];
        const ledger = [];
        let changed = false, unsafe = false;
        liveLoans.forEach(l => {
          const charge = accrueLoanInterest(l, weekKey);
          if (!charge) return;
          if (charge.unsafe) { unsafe = true; return; }
          changed = true;
          if (charge.interest > 0) ledger.push(loanInterestEntry(student.username, charge));
        });
        if (changed) t.update(userRef, { loans: liveLoans });
        if (live && ledger.length) t.update(classRef, { txns: appendBudgetLedger(t, classRef, live, ledger) });
        return { count: ledger.length, unsafe };
      });
    } catch (e) { failed = true; continue; }
    count += result.count;
    failed ||= result.unsafe === true;
  }
  if (!failed) { try { sessionStorage.setItem(doneKey, "1"); } catch (e) { /* private mode */ } }
  return count;
}

/* ---------------- Automatic payments ---------------- */
const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const FREQ_DAYS = { weekly: 7, fortnightly: 14, monthly: 28 };

// Which of the student's accounts an automatic payment comes out of: "cash", "card", "savings" or a bank account id.
// Runs inside the caller's transaction (reads only). Credit cards stay teacher-only.
async function autoResolveSource(t, studentUser, useCard, fromAcct, toUser, cls) {
  if (useCard) { if (toUser !== cls.teacher) throw new Error("CARD_TEACHER_ONLY"); return "card"; }
  if (!fromAcct || fromAcct === "cash") return "cash";
  const us = await t.get(usersCol().doc(studentUser));
  if (!us.exists || us.data().role === "teacher") throw new Error("BAD_ACCT");
  if (fromAcct === "cashacct") { // the real Cash account, when another account is the main one
    const u = us.data();
    if (acctMainId(u) === "cash" || acctDefaultClosed(u, "cash")) throw new Error("BAD_ACCT");
    return "cashacct";
  }
  if (!acctOpenIdsOf(us.data()).includes(fromAcct)) throw new Error("BAD_ACCT");
  return fromAcct;
}
function autoSource(a) { return a && a.useCard ? "card" : ((a && a.fromAcct) || "cash"); }
function autoAmount(value) {
  const cents = Math.round(Number(value) * 100);
  return Number.isSafeInteger(cents) && cents > 0 ? cents / 100 : 0;
}
function autoScheduleError(day, frequency, amount) {
  if (!DAY_NAMES.includes(day) || !Object.prototype.hasOwnProperty.call(FREQ_DAYS, frequency)) return "Pick a valid day and frequency.";
  if (!autoAmount(amount)) return "Enter an amount of at least one cent.";
  return "";
}

async function addAutomation(classCode, studentUser, dayOfWeek, frequency, amount, toUser, note, confirmed = false, useCard = false, fromAcct = "cash") {
  { const g = await t29NoteGate(studentUser, note); if (g) return g; } // school-appropriate reasons only
  if (fromAcct === "card") useCard = true;
  const error = autoScheduleError(dayOfWeek, frequency, amount);
  if (error) return { ok: false, error };
  if (!toUser || toUser === studentUser) return { ok: false, error: "Choose another person to pay." };
  amount = autoAmount(amount);
  if (toUser === AUTOPAY_ALL_STUDENTS) {
    const owner = await getUser(studentUser);
    if (!owner || owner.role !== "teacher") return { ok: false, error: "Only teachers can set up a payment to all students." };
  }
  const classRef = classesCol().doc(classCode);
  let confirmInfo = null;
  try {
    await fdb.runTransaction(async (t) => {
      const snap = await t.get(classRef);
      if (!snap.exists) throw new Error("NO_CLASS");
      const cls = snap.data();
      cls.automations = cls.automations || [];
      if (cls.automations.filter(a => a.studentUser === studentUser).length >= MAX_AUTOMATIONS_PER_STUDENT) {
        throw new Error("TOO_MANY");
      }
      const noteTrimmed = (note || "").trim();
      const src = await autoResolveSource(t, studentUser, useCard, fromAcct, toUser, cls); // which account it comes out of
      // Guards against the classic double-submit bug: a student double-taps
      // "Create automatic payment" (slow connection, no visual feedback yet)
      // and ends up with two — or more — otherwise-identical automations.
      // Each one is a perfectly valid, independently-guarded recurring
      // payment on its own, so the same-day-once guard in processAutomations
      // never catches this: it just looks like the same auto-pay firing
      // more than once in a day, when really several near-identical
      // automations each fired exactly once. Reject an exact duplicate
      // (same payer, payee, day, amount AND reference note) outright rather
      // than silently creating another copy — nobody means to create this
      // one on purpose.
      //
      // BUGFIX: this used to also require `frequency` to match before
      // counting as a duplicate, on BOTH this hard-block check and the soft
      // "are you sure" one below. That meant two automations that look
      // completely identical to a student on the Bank page (same payer,
      // payee, amount, day and reference note) got ZERO warning if they
      // merely differed in "how often" — because unlike the reference note
      // (see comment below), frequency was never meant to be a legitimate
      // way to distinguish one recurring payment from another. In practice
      // that let someone end up with, say, "$35 to Nathan, Iron Shield
      // Insurance Payment, every Tuesday" created three separate times with
      // three different frequencies and no warning at all — each is due
      // for the first time on whatever Tuesday it was created, so all three
      // fire on the SAME day, which looks exactly like one automatic
      // payment charging several times in a row. Frequency is dropped from
      // both checks below so this is now caught like any other duplicate.
      const exactDup = cls.automations.find(a =>
        a.studentUser === studentUser && a.toUser === toUser && a.active && autoSource(a) === src &&
        a.dayOfWeek === dayOfWeek && autoAmount(a.amount) === amount &&
        (a.note || "") === noteTrimmed
      );
      if (exactDup) throw new Error("DUPLICATE");
      // Same amount/recipient/day but a *different* reference note is a
      // legitimate, deliberate case — e.g. "$5 to Alex, chores" and "$5 to
      // Alex, lunch money" both landing on Fridays — so unlike the
      // exact-duplicate case above it isn't rejected outright. But it's
      // also exactly what someone creates by accident if they've simply
      // forgotten they already have one of these running, so it still gets
      // a confirmation step rather than sailing through silently. Skipped
      // once the caller has confirmed and resubmitted.
      if (!confirmed) {
        const softDup = cls.automations.find(a =>
          a.studentUser === studentUser && a.toUser === toUser && a.active && autoSource(a) === src &&
          a.dayOfWeek === dayOfWeek && autoAmount(a.amount) === amount
        );
        if (softDup) { confirmInfo = { note: softDup.note || "" }; throw new Error("CONFIRM"); }
      }
      // Credit cards can pay the teacher (insurance, class costs) but never another student.
      if (useCard && toUser !== cls.teacher) throw new Error("CARD_TEACHER_ONLY");
      cls.automations.push({
        id: uid("auto"), studentUser, dayOfWeek, frequency,
        amount: Number(amount), toUser, note: noteTrimmed, lastRun: null, active: true, fromAcct: src, useCard: !!useCard && toUser === cls.teacher
      });
      t.update(classRef, { automations: cls.automations });
    });
  } catch (e) {
    if (e.message === "TOO_MANY") return { ok: false, error: `You can only have up to ${MAX_AUTOMATIONS_PER_STUDENT} automatic payments set up at once.` };
    if (e.message === "BAD_ACCT") return { ok: false, error: "That account isn't available any more. Pick another one to pay with." };
    if (e.message === "CARD_TEACHER_ONLY") return { ok: false, error: "A credit card can only pay your teacher. Payments to other students have to come out of your cash." };
    if (e.message === "DUPLICATE") return { ok: false, error: "You already have an identical automatic payment set up (same amount, recipient, day and reference message)." };
    if (e.message === "CONFIRM") return { ok: false, needsConfirm: true, existingNote: confirmInfo.note, error: "You already have an automatic payment set up with the same amount, recipient and day." };
    return { ok: false, error: "Class not found." };
  }
  return { ok: true };
}

// A recurring transfer between two of a student's OWN accounts: cash, the Savings Account or any extra bank
// account. Stored distinctly (type: "savings-transfer", the original name) and handled on one user doc.
// `direction` is either the old "toSavings" / "toCash" or { from, to } using the ids "cash", "savings" or a
// bankAccounts id. Old automations only have `direction`; autoEnds() reads both kinds.
function autoNormEnds(d) {
  if (d === "toSavings") return { from: "cash", to: "savings" };
  if (d === "toCash") return { from: "savings", to: "cash" };
  if (d && typeof d === "object" && d.from && d.to && d.from !== d.to) return { from: String(d.from), to: String(d.to) };
  return null;
}
function autoEnds(a) {
  if (a && a.fromAcct && a.toAcct) return { from: a.fromAcct, to: a.toAcct };
  return a && a.direction === "toCash" ? { from: "savings", to: "cash" } : { from: "cash", to: "savings" };
}
// Kept so older code that reads `direction` still makes sense: money leaving cash, entering cash, or neither.
function autoDirectionOf(e) { return e.from === "cash" ? "toSavings" : e.to === "cash" ? "toCash" : "between"; }
async function autoCheckEnds(t, studentUser, ends) {
  const us = await t.get(usersCol().doc(studentUser));
  if (!us.exists) throw new Error("NO_CLASS");
  const ok = new Set(acctOpenIdsOf(us.data()));
  if (!ok.has(ends.from) || !ok.has(ends.to)) throw new Error("BAD_ACCT");
}
async function addSavingsAutomation(classCode, studentUser, dayOfWeek, frequency, amount, direction, note, confirmed = false) {
  { const g = await t29NoteGate(studentUser, note); if (g) return g; } // school-appropriate reasons only
  const error = autoScheduleError(dayOfWeek, frequency, amount);
  if (error) return { ok: false, error };
  amount = autoAmount(amount);
  const ends = autoNormEnds(direction);
  if (!ends) return { ok: false, error: "Pick two different accounts." };
  const classRef = classesCol().doc(classCode);
  let confirmInfo = null;
  try {
    await fdb.runTransaction(async (t) => {
      const snap = await t.get(classRef);
      if (!snap.exists) throw new Error("NO_CLASS");
      const cls = snap.data();
      cls.automations = cls.automations || [];
      if (cls.automations.filter(a => a.studentUser === studentUser).length >= MAX_AUTOMATIONS_PER_STUDENT) throw new Error("TOO_MANY");
      await autoCheckEnds(t, studentUser, ends);
      const noteTrimmed = (note || "").trim();
      // Same two-tier duplicate check as addAutomation(): identical down to the note is blocked, same
      // accounts/day/amount with a different note asks "are you sure" first.
      const same = a => a.studentUser === studentUser && a.type === "savings-transfer" && a.active &&
        autoEnds(a).from === ends.from && autoEnds(a).to === ends.to && a.dayOfWeek === dayOfWeek && autoAmount(a.amount) === amount;
      if (cls.automations.find(a => same(a) && (a.note || "") === noteTrimmed)) throw new Error("DUPLICATE");
      if (!confirmed) {
        const softDup = cls.automations.find(same);
        if (softDup) { confirmInfo = { note: softDup.note || "" }; throw new Error("CONFIRM"); }
      }
      cls.automations.push({
        id: uid("auto"), studentUser, dayOfWeek, frequency, type: "savings-transfer", direction: autoDirectionOf(ends), fromAcct: ends.from, toAcct: ends.to,
        amount: Number(amount), toUser: studentUser, note: noteTrimmed, lastRun: null, active: true
      });
      t.update(classRef, { automations: cls.automations });
    });
  } catch (e) {
    if (e.message === "TOO_MANY") return { ok: false, error: `You can only have up to ${MAX_AUTOMATIONS_PER_STUDENT} automatic payments set up at once.` };
    if (e.message === "BAD_ACCT") return { ok: false, error: "One of those accounts isn't available any more. Pick again." };
    if (e.message === "DUPLICATE") return { ok: false, error: "You already have an identical automatic transfer set up (same amount, accounts, day and note)." };
    if (e.message === "CONFIRM") return { ok: false, needsConfirm: true, existingNote: confirmInfo.note, error: "You already have an automatic transfer set up with the same amount, accounts and day." };
    return { ok: false, error: "Class not found." };
  }
  return { ok: true };
}
async function editAutomation(classCode, id, studentUser, dayOfWeek, frequency, amount, toUser, note, confirmed = false, useCard = false, fromAcct = "cash") {
  { const g = await t29NoteGate(studentUser, note); if (g) return g; } // school-appropriate reasons only
  if (fromAcct === "card") useCard = true;
  const error = autoScheduleError(dayOfWeek, frequency, amount);
  if (error) return { ok: false, error };
  if (!toUser || toUser === studentUser) return { ok: false, error: "Choose another person to pay." };
  amount = autoAmount(amount);
  if (toUser === AUTOPAY_ALL_STUDENTS) {
    const owner = await getUser(studentUser);
    if (!owner || owner.role !== "teacher") return { ok: false, error: "Only teachers can set up a payment to all students." };
  }
  const classRef = classesCol().doc(classCode);
  let confirmInfo = null;
  try {
    await fdb.runTransaction(async (t) => {
      const snap = await t.get(classRef);
      if (!snap.exists) throw new Error("NO_CLASS");
      const cls = snap.data();
      cls.automations = cls.automations || [];
      const idx = cls.automations.findIndex(a => a.id === id && a.studentUser === studentUser);
      if (idx === -1) throw new Error("NOT_FOUND");
      const existing = cls.automations[idx];
      const noteTrimmed = (note || "").trim();
      const src = await autoResolveSource(t, studentUser, useCard, fromAcct, toUser, cls);
      // Same de-dup guard as addAutomation() (including the BUGFIX there
      // dropping `frequency` from the comparison): without this, editing
      // one automation to match another already-active one (same amount,
      // recipient, day AND reference note — frequency doesn't count as a
      // distinguishing feature) silently produces two truly identical
      // payments firing on the same day — indistinguishable from the same
      // automation firing twice.
      const exactDup = cls.automations.find(a =>
        a.id !== id && a.studentUser === studentUser && a.toUser === toUser && a.active && autoSource(a) === src &&
        a.dayOfWeek === dayOfWeek && autoAmount(a.amount) === amount &&
        (a.note || "") === noteTrimmed
      );
      if (exactDup) throw new Error("DUPLICATE");
      // Same amount/recipient/day but a different reference note is
      // allowed (see addAutomation()) but still asks for confirmation
      // first, in case the edit was really meant to update the existing
      // one rather than create a second lookalike.
      if (!confirmed) {
        const softDup = cls.automations.find(a =>
          a.id !== id && a.studentUser === studentUser && a.toUser === toUser && a.active && autoSource(a) === src &&
          a.dayOfWeek === dayOfWeek && autoAmount(a.amount) === amount
        );
        if (softDup) { confirmInfo = { note: softDup.note || "" }; throw new Error("CONFIRM"); }
      }
      if (useCard && toUser !== cls.teacher) throw new Error("CARD_TEACHER_ONLY");
      cls.automations[idx] = {
        ...existing, dayOfWeek, frequency, amount: Number(amount), toUser, note: noteTrimmed, fromAcct: src, useCard: !!useCard && toUser === cls.teacher
      };
      t.update(classRef, { automations: cls.automations });
    });
  } catch (e) {
    if (e.message === "BAD_ACCT") return { ok: false, error: "That account isn't available any more. Pick another one to pay with." };
    if (e.message === "CARD_TEACHER_ONLY") return { ok: false, error: "A credit card can only pay your teacher. Payments to other students have to come out of your cash." };
    if (e.message === "DUPLICATE") return { ok: false, error: "You already have an identical automatic payment set up (same amount, recipient, day and reference message)." };
    if (e.message === "CONFIRM") return { ok: false, needsConfirm: true, existingNote: confirmInfo.note, error: "You already have an automatic payment set up with the same amount, recipient and day." };
    return { ok: false, error: e.message === "NOT_FOUND" ? "Automatic payment not found." : "Class not found." };
  }
  return { ok: true };
}
async function editSavingsAutomation(classCode, id, studentUser, dayOfWeek, frequency, amount, direction, note, confirmed = false) {
  { const g = await t29NoteGate(studentUser, note); if (g) return g; } // school-appropriate reasons only
  const error = autoScheduleError(dayOfWeek, frequency, amount);
  if (error) return { ok: false, error };
  amount = autoAmount(amount);
  const ends = autoNormEnds(direction);
  if (!ends) return { ok: false, error: "Pick two different accounts." };
  const classRef = classesCol().doc(classCode);
  let confirmInfo = null;
  try {
    await fdb.runTransaction(async (t) => {
      const snap = await t.get(classRef);
      if (!snap.exists) throw new Error("NO_CLASS");
      const cls = snap.data();
      cls.automations = cls.automations || [];
      const idx = cls.automations.findIndex(a => a.id === id && a.studentUser === studentUser);
      if (idx === -1) throw new Error("NOT_FOUND");
      await autoCheckEnds(t, studentUser, ends);
      const existing = cls.automations[idx];
      const noteTrimmed = (note || "").trim();
      // Same de-dup guard as addSavingsAutomation(), ignoring the one being edited.
      const same = a => a.id !== id && a.studentUser === studentUser && a.type === "savings-transfer" && a.active &&
        autoEnds(a).from === ends.from && autoEnds(a).to === ends.to && a.dayOfWeek === dayOfWeek && autoAmount(a.amount) === amount;
      if (cls.automations.find(a => same(a) && (a.note || "") === noteTrimmed)) throw new Error("DUPLICATE");
      if (!confirmed) {
        const softDup = cls.automations.find(same);
        if (softDup) { confirmInfo = { note: softDup.note || "" }; throw new Error("CONFIRM"); }
      }
      cls.automations[idx] = {
        ...existing, dayOfWeek, frequency, amount: Number(amount), direction: autoDirectionOf(ends), fromAcct: ends.from, toAcct: ends.to, note: noteTrimmed
      };
      t.update(classRef, { automations: cls.automations });
    });
  } catch (e) {
    if (e.message === "BAD_ACCT") return { ok: false, error: "One of those accounts isn't available any more. Pick again." };
    if (e.message === "DUPLICATE") return { ok: false, error: "You already have an identical automatic transfer set up (same amount, accounts, day and note)." };
    if (e.message === "CONFIRM") return { ok: false, needsConfirm: true, existingNote: confirmInfo.note, error: "You already have an automatic transfer set up with the same amount, accounts and day." };
    return { ok: false, error: e.message === "NOT_FOUND" ? "Automatic transfer not found." : "Class not found." };
  }
  return { ok: true };
}
async function removeAutomation(classCode, id) {
  const classRef = classesCol().doc(classCode);
  await fdb.runTransaction(async (t) => {
    const snap = await t.get(classRef);
    if (!snap.exists) return;
    const cls = snap.data();
    cls.automations = (cls.automations || []).filter(a => a.id !== id);
    t.update(classRef, { automations: cls.automations });
  });
}
async function getStudentAutomations(classCode, studentUser) {
  const cls = await getClass(classCode);
  if (!cls) return [];
  return (cls.automations || []).filter(a => a.studentUser === studentUser);
}

// Key used to detect "exact duplicate" automations — same fields as the
// double-submit guards in addAutomation/addSavingsAutomation/editAutomation/
// editSavingsAutomation above, INCLUDING the reference note. Any automations
// sharing a key are really one recurring payment that got accidentally
// created more than once (double-tap on a slow connection, or a device with
// a drifted clock, before those guards existed) — each copy is independently
// valid and fires on its own schedule, which is what shows up as "the same
// auto-pay running several times a day".
//
// The note is part of the key deliberately: a student can have two active
// automations that share everything else (same amount, recipient and day)
// but carry different reference notes — e.g. "$5 to Alex, chores" and "$5
// to Alex, lunch money", both on Fridays. Those are two genuinely different
// payments that both happen to be due at once, not duplicates of each
// other, so they must NOT be folded together here or treated as "already
// covered" by one another below — each needs to actually fire.
//
// BUGFIX: `frequency` used to be part of this key too, which is what let
// two (or three) automations that a student would see as completely
// identical on the Bank page — same payer, payee, amount, day and note —
// count as separate payments just because "how often" was set differently.
// The first time each was due, none of them showed up as a duplicate here
// (or in the create/edit-time checks — see addAutomation()), so all of
// them fired in full on the same day: exactly the "one automatic payment
// charging several times in a row" symptom. Frequency is dropped from the
// key so any such automations already sitting in a class's data are
// recognised as the same recurring payment from here on — only one of them
// pays out per day, and dedupeAutomations() below will fold the rest away.
function _autoDedupeKey(a) {
  if (a.type === "savings-transfer") { const e = autoEnds(a); return JSON.stringify(["sav", a.studentUser, e.from, e.to, a.dayOfWeek, autoAmount(a.amount), a.note || ""]); }
  return JSON.stringify(["pay", a.studentUser, a.toUser, a.dayOfWeek, autoAmount(a.amount), a.note || "", autoSource(a)]);
}
// Self-healing cleanup for automations created before the double-submit
// guards existed: merges each group of exact duplicates down to a single
// copy. Keeps whichever copy last ran most recently (falling back to the
// first one created if none have run yet) so merging never makes a
// payment due again sooner than it already was. Only opens a transaction
// when a duplicate is actually found — the common case (no duplicates)
// costs nothing beyond the read already done by the caller.
async function dedupeAutomations(classCode, automations) {
  const groups = new Map();
  for (const a of automations) {
    if (!a.active) continue;
    const key = _autoDedupeKey(a);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(a);
  }
  if (![...groups.values()].some(g => g.length > 1)) return false; // nothing to merge

  const classRef = classesCol().doc(classCode);
  try {
    await fdb.runTransaction(async (t) => {
      const snap = await t.get(classRef);
      if (!snap.exists) return;
      const cls = snap.data();
      const list = cls.automations || [];
      const liveGroups = new Map();
      for (const a of list) {
        if (!a.active) continue;
        const key = _autoDedupeKey(a);
        if (!liveGroups.has(key)) liveGroups.set(key, []);
        liveGroups.get(key).push(a);
      }
      const toRemove = new Set();
      for (const group of liveGroups.values()) {
        if (group.length < 2) continue;
        let keep = group[0];
        for (const a of group) if ((a.lastRun || "") > (keep.lastRun || "")) keep = a;
        for (const a of group) if (a !== keep) toRemove.add(a.id);
      }
      if (toRemove.size === 0) return;
      t.update(classRef, { automations: list.filter(a => !toRemove.has(a.id)) });
    });
  } catch (e) { return false; } // best-effort; will retry on the next load
  return true;
}

// Runs on dashboard load: fires any automation whose day-of-week matches
// today and whose frequency interval has elapsed since it last ran.
//
// BUGFIX: the "have I already paid out today?" check used to live ONLY on
// each automation's own `id` (`liveAuto.lastRun === todayKey`). That's a
// correct guard against the SAME automation firing twice, but it does
// nothing for leftover duplicate automations — several separate entries
// with the same payer/payee/day/amount/note (see _autoDedupeKey — note
// `frequency` is deliberately NOT part of this), created by an old
// double-submit before addAutomation()'s DUPLICATE guard existed. Each
// duplicate is independently valid and independently "hasn't run today",
// so the id-based check let every single one of them pay out once, which
// from the student's side looks exactly like "the same automatic payment
// running several times a day" (see screenshot: one "Weekly Expenses"
// automation charging $110 more than a dozen times in under an hour).
//
// dedupeAutomations() above is supposed to merge those duplicates away
// before this loop ever runs — but it's a best-effort cleanup: its own
// transaction can lose a contention retry or hit a transient failure, and
// because it decides whether to even attempt the merge from whatever
// snapshot of `cls.automations` this call happened to see, it can also
// simply miss duplicates that exist live but weren't in that snapshot. In
// either case the loop below used to fall straight back to firing every
// surviving duplicate by id, once each.
//
// Fix: track which PAYMENTS (not which automation ids) have already paid
// out today, keyed by _autoDedupeKey — the same "what is this payment,
// really" signature dedupeAutomations uses to spot duplicates in the
// first place. `firedKeysToday` covers duplicates encountered earlier in
// this same loop; the `alreadyCoveredLive` check inside each transaction
// covers duplicates paid out by a different page load (another tab, a
// second device) since this function started. Either way, once ANY copy
// of a given recurring payment has paid out today, every other copy just
// gets its own lastRun stamped to match — no money moves twice — and sits
// there ready for dedupeAutomations() to fold away for good next time.
// ---- Autopay engine helpers (see processAutomations below) ----
//
// ROOT-CAUSE FIX (the "auto-payments run several times a day" bug):
// processAutomations() used to record the outcome of each payment in
// variables (`didRun`, `paidTo`, `coveredByDuplicate`) that were assigned
// INSIDE the fdb.runTransaction() callback and read AFTER it, and then
// wrote the transaction-log entry in a completely separate transaction.
// Firestore re-runs a transaction callback whenever it loses a contention
// race, and those variables were never reset between attempts. Every page
// of the app runs this job on load, so when a class opens the app together
// many clients race on the same class doc: a client whose FIRST attempt
// reached `didRun = true` but got aborted would retry, find that another
// client had already paid today, return early — yet still see
// `didRun === true` and go on to log (and add to the student's report
// totals) a payment that never happened. Same for `paidTo`, which also
// accumulated duplicate usernames across retries. That is exactly
// "one automatic payment showing up several times in a day".
//
// Fix: (1) the callback now RETURNS what it did, so only the attempt that
// actually committed counts; (2) the log entry is written in the SAME
// transaction as the money movement, so payment + log + lastRun are one
// atomic unit; (3) every entry has a deterministic id
// (auto-<automationId>-<date>[-<student>]) and is checked for inside the
// transaction, so a given automation can never pay the same day twice
// even if `lastRun` were ever overwritten; (4) the transaction re-validates
// the LIVE automation (active, day, frequency elapsed, same payment)
// instead of trusting the copy read before it started.
function _autoIsDue(a, todayName, todayKey) {
  if (!a || !a.active) return false;
  if (a.dayOfWeek !== todayName) return false;
  if (a.lastRun === todayKey) return false;
  if (a.lastRun) {
    const daysSince = daysBetweenKeys(a.lastRun, todayKey);
    const need = FREQ_DAYS[a.frequency] || 7;
    if (daysSince < need) return false;
  }
  return true;
}
function _autoTxnId(a, todayKey, suffix) {
  return "auto-" + a.id + "-" + todayKey + (suffix ? "-" + suffix : "");
}
// Appends already-built log entries to a class doc's `txns` (newest first,
// capped) — same shape logTxn() produces, but done inside the caller's
// own transaction.
const budgetLedgerTypes = new Set((
  "wage life-allowance mortgage home-contribution property-rent property-rent-receive property-rent-pay transport-expense " +
  "card-purchase automation card-interest card-fee loan-repayment card-payment term-deposit-early term-deposit-mature " +
  "stock-sell stock-close kiwisaver-out kiwisaver-refund account-close interest stock-dividend insurance-claim " +
  "side-hustle truck-drive bonus quiz-reward cash-interest welcome store-sell vehicle-sell p2p-sell property-sell " +
  "transfer event life-grant big-event fine store-buy account-fee overdraft-interest card-cashback p2p-buy vehicle-buy truck-licence-buy " +
  "property-buy mortgage-extra property-occupancy insurance-signup-fee gambling-buyin gambling-cashout " +
  "savings-deposit term-deposit-open stock-buy kiwisaver-in savings-withdraw"
).split(" "));

const budgetDateFormatter = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Pacific/Auckland", year: "numeric", month: "2-digit", day: "2-digit"
});

function budgetLedgerMonday(now) {
  const day = new Date(budgetDateFormatter.format(now) + "T00:00:00Z");
  day.setUTCDate(day.getUTCDate() - (day.getUTCDay() + 6) % 7);
  return day.toISOString().slice(0, 10);
}

function budgetLedgerExpiry(week) {
  const next = Date.parse(week + "T00:00:00Z") + 7 * 86400000;
  const summer = next - 13 * 3600000;
  return budgetDateFormatter.format(summer) === new Date(next).toISOString().slice(0, 10)
    ? summer : next - 12 * 3600000;
}

// Persist overflow in the SAME transaction that evicts it. The newest class row
// identifies its archive snapshot. An older client cannot accidentally carry its
// predecessor's completeness claim forward when it prepends an unmarked row.
function appendBudgetLedger(t, classRef, cls, entries, now = typeof trustedNow === "function" ? trustedNow() : new Date(), limit = 250) {
  const old = cls.txns || [];
  if (!entries.length) return old;
  const merged = entries.concat(old);
  if (merged.length < limit) return merged;
  const week = budgetLedgerMonday(now);
  const previous = old[0]?.budgetHistory;
  const oldest = budgetTsMs(old[old.length - 1]);
  const complete = old.length < limit || (Number.isFinite(oldest) && budgetDateFormatter.format(oldest) < week)
    || (previous?.week === week && previous.complete === true);
  // Entries past the limit wait on the class record until there are 40, so each history record holds a
  // full batch. One record per transaction made every history load cost hundreds of reads.
  const keep = merged.length - Math.floor((merged.length - limit) / 40) * 40; // only full batches leave
  const rows = [];
  for (const entry of merged.slice(keep)) {
    const ms = budgetTsMs(entry);
    if (!Number.isFinite(ms) || !budgetLedgerTypes.has(entry.type) || budgetLedgerMonday(ms) !== week) continue;
    const row = { id: reportEntryKey(entry) };
    for (const field of ["ts","type","from","to","amount","note","scheduled","cat","surprise","feeKind",
      "kiwi","principal","costBasisSold","realizedGain","cashDir","cashAmount"]) {
      if (entry[field] !== undefined) row[field] = entry[field];
    }
    rows.push(row);
  }
  const marker = { week, complete, last: previous?.week === week ? previous.last || null : null, blocks: [] };
  // The security rules require every record saved in one commit to stay listed, even across several calls.
  const saved = t.ledgerBlocks || (t.ledgerBlocks = []);
  for (let i = 0; i < rows.length; i += 40) {
    const ref = classRef.firestore.collection("budgetHistory").doc();
    const previousBlock = marker.last;
    saved.push(ref.id);
    marker.last = ref.id;
    t.set(ref, { classCode: classRef.id, run: cls.createdAt || 0, week,
      previous: previousBlock, expiresAt: budgetLedgerExpiry(week), rows: rows.slice(i, i + 40) });
  }
  marker.blocks = saved.slice();
  const kept = merged.slice(0, keep);
  if (old[0]?.budgetHistory && entries.length < keep) {
    kept[entries.length] = { ...old[0] };
    delete kept[entries.length].budgetHistory;
  }
  kept[0] = { ...kept[0], budgetHistory: marker };
  return kept;
}

function _autoAppendTxns(liveCls, entries, t, classRef) {
  liveCls.txns = appendBudgetLedger(t, classRef, liveCls, entries);
}
// The post-commit half of logTxn(): feed each committed entry into the
// rolling per-student report totals. Called exactly once per entry, only
// for entries that really committed.
async function _autoReportCommitted(entries) {
  await Promise.all(entries.map(e =>
    Promise.all([...new Set([e.to, e.from].filter(Boolean))].map(u => recordReportActivity(u, e)))));
}

async function processAutomations(classCode) {
  if (!classCode || t29SvActive()) return 0;
  // Most pages call this without having synced the server clock first
  // (only Bank/Student/Teacher/Property did) — so the "what day is it /
  // has this run today" decision was made from the device's own clock on
  // every other page. No-op once already synced this session.
  try { await syncServerClock(classCode); } catch (e) { /* falls back to device clock */ }

  let cls = await getClass(classCode);
  if (!cls || !cls.automations || cls.automations.length === 0 || cls.archived) return 0;

  // Heal any leftover duplicate automations before processing so a class
  // with old double-submitted entries doesn't keep firing them forever.
  if (await dedupeAutomations(classCode, cls.automations)) {
    cls = await getClass(classCode);
    if (!cls || !cls.automations || cls.automations.length === 0 || cls.archived) return 0;
  }

  const now = trustedNow();
  const todayName = nzDayName(now);
  const todayKey = nzDateKey(now);
  let ran = 0;
  const firedKeysToday = new Set();
  const classRef = classesCol().doc(classCode);

  // A student can initiate their own outgoing payment or account transfer.
  // Incoming scheduled payments run in the payer's session or a teacher's.
  const selfOnly = t29SessionStudent();
  for (const a of cls.automations) {
    if (!a.active) continue;
    if (selfOnly && (a.toUser === AUTOPAY_ALL_STUDENTS || a.studentUser !== selfOnly)) continue;
    if (a.dayOfWeek !== todayName) continue;
    if (a.lastRun === todayKey) { firedKeysToday.add(_autoDedupeKey(a)); continue; }
    if (!_autoIsDue(a, todayName, todayKey)) continue;
    const dedupeKey = _autoDedupeKey(a);
    if (firedKeysToday.has(dedupeKey)) continue; // a duplicate already paid this out today

    // Shared by all three branches, run at the top of each transaction
    // AFTER its reads. Returns a result to bail out with, or null to go on.
    const guard = (liveCls) => {
      const liveAuto = (liveCls.automations || []).find(x => x.id === a.id);
      // Gone, paused, edited to a different payment/day, or already ran.
      if (liveCls.archived || liveCls.cvDeletionPending || !liveAuto || nzDateKey() !== todayKey || !_autoIsDue(liveAuto, todayName, todayKey) || _autoDedupeKey(liveAuto) !== dedupeKey)
        return { status: "skip" };
      const amount = autoAmount(liveAuto.amount);
      if (!amount) return { status: "skip" };
      // Another copy of this exact payment already paid today, or this
      // exact ledger entry already exists: stamp and stop, move no money.
      const covered = (liveCls.automations || []).some(x =>
        x.id !== a.id && x.lastRun === todayKey && _autoDedupeKey(x) === dedupeKey);
      const logged = (liveCls.txns || []).some(x => x.id === _autoTxnId(a, todayKey) ||
        (typeof x.id === "string" && x.id.indexOf(_autoTxnId(a, todayKey) + "-") === 0));
      if (covered || logged) {
        liveAuto.lastRun = todayKey;
        return { status: "covered", liveAuto };
      }
      return { status: "go", liveAuto, amount };
    };

    let outcome = { status: "skip" };
    try {
      if (a.type === "savings-transfer") {
        // Self-to-self: only one user doc involved.
        outcome = await fdb.runTransaction(async (t) => {
          const userRef = usersCol().doc(a.studentUser);
          const classSnap = await t.get(classRef);
          const userSnap = await t.get(userRef);
          if (!classSnap.exists || !userSnap.exists) return { status: "skip" };
          const user = userSnap.data();
          if (user.role !== "student" || user.classCode !== classCode) return { status: "skip" };
          const liveCls = classSnap.data();
          const g = guard(liveCls);
          if (g.status === "skip") return g;
          if (g.status === "covered") { t.update(classRef, { automations: liveCls.automations }); return g; }
          const amt = g.amount;
          const ends = autoEnds(g.liveAuto);
          let mv;
          try { mv = acctApplyMove(user, liveCls, ends.from, ends.to, amt); } // follows each account's own rules
          catch (err) { return { status: "skip" }; } // can't afford it / withdrawal limit / balance cap — tries again next time
          g.liveAuto.lastRun = todayKey;
          const base = _autoTxnId(a, todayKey), who = a.studentUser;
          const label = (g.liveAuto.note ? g.liveAuto.note + ": " : "") + `Automatic transfer (${mv.fromName} → ${mv.toName})`;
          const entries = [];
          const mk = (suffix, e) => buildLedgerEntry({ ...e, id: suffix ? base + "-" + suffix : base });
          const mainL = acctMainId(user);
          if (ends.from !== mainL) entries.push(mk("", { type: "savings-withdraw", to: who, amount: amt, note: label }));
          if (ends.to !== mainL) entries.push(mk(entries.length ? "d" : "", { type: "savings-deposit", from: who, amount: amt, note: label }));
          if (mv.fee > 0) entries.push(mk("fee", { type: "account-fee", from: who, amount: mv.fee, note: `Withdrawal fee: ${mv.feeName}` }));
          t.update(userRef, { ...acctMoveFields(user, mv), ...reportFieldsForLedger(user, who, liveCls.txns, entries) });
          _autoAppendTxns(liveCls, entries, t, classRef);
          t.update(classRef, { automations: liveCls.automations, txns: liveCls.txns });
          return { status: "ran" };
        });
      } else if (a.toUser === AUTOPAY_ALL_STUDENTS) {
        // Teacher "pay all students": one record fans out to every student
        // currently in the class (roster read fresh, in-transaction).
        outcome = await fdb.runTransaction(async (t) => {
          const classSnap = await t.get(classRef);
          if (!classSnap.exists) return { status: "skip" };
          const liveCls = classSnap.data();
          if (a.studentUser !== liveCls.teacher && !(liveCls.coTeachers || []).includes(a.studentUser)) return { status: "skip" };
          const g = guard(liveCls);
          if (g.status === "skip") return g;
          if (g.status === "covered") { t.update(classRef, { automations: liveCls.automations }); return g; }
          const amt = g.amount;
          const usernames = Array.from(new Set(liveCls.students || [])); // no repeated names
          const studentRefs = usernames.map(u => usersCol().doc(u));
          const studentSnaps = await Promise.all(studentRefs.map(r => t.get(r)));
          if (nzDateKey() !== todayKey) return { status: "skip" };
          const entries = [];
          studentSnaps.forEach((snap, i) => {
            if (!snap.exists) return; // stale username, e.g. a removed student
            const student = snap.data();
            if (student.role !== "student" || student.classCode !== classCode) return;
            const entry = buildLedgerEntry({ id: _autoTxnId(a, todayKey, usernames[i]),
              type: "automation", from: a.studentUser, to: usernames[i], amount: amt,
              note: g.liveAuto.note ? g.liveAuto.note : "Automatic payment"
            });
            entries.push(entry);
            t.update(studentRefs[i], { balance: Math.round((student.balance + amt) * 100) / 100,
              ...reportFieldsForLedger(student, usernames[i], liveCls.txns, [entry]) });
          });
          g.liveAuto.lastRun = todayKey;
          _autoAppendTxns(liveCls, entries, t, classRef);
          t.update(classRef, { automations: liveCls.automations, txns: liveCls.txns });
          return { status: "ran" };
        });
      } else {
        // Student/teacher -> one other account.
        outcome = await fdb.runTransaction(async (t) => {
          const fromRef = usersCol().doc(a.studentUser);
          const toRef = usersCol().doc(a.toUser);
          const classSnap = await t.get(classRef);
          const fromSnap = await t.get(fromRef);
          const toSnap = await t.get(toRef);
          if (!classSnap.exists || !fromSnap.exists || !toSnap.exists) return { status: "skip" };
          const from = fromSnap.data(), to = toSnap.data();
          const liveCls = classSnap.data();
          const fromIsTeacher = from.role === "teacher";
          if (a.studentUser === a.toUser || (fromIsTeacher ? a.studentUser !== liveCls.teacher && !(liveCls.coTeachers || []).includes(a.studentUser)
            : from.role !== "student" || from.classCode !== classCode)) return { status: "skip" };
          if (to.role === "teacher" ? a.toUser !== liveCls.teacher : to.role !== "student" || to.classCode !== classCode) return { status: "skip" };
          const g = guard(liveCls);
          if (g.status === "skip") return g;
          if (g.status === "covered") { t.update(classRef, { automations: liveCls.automations }); return g; }
          const amt = g.amount;
          let paidByCard = false, srcName = "", feeEntry = null, fromPatch = null;
          const src = autoSource(g.liveAuto);
          if (src === "card" && (fromIsTeacher || to.role !== "teacher")) return { status: "skip" };
          if (!fromIsTeacher && src === "card" && to.role === "teacher") {
            // Charged to the student's credit card instead of cash. Throws
            // (LIMIT / NOCARD) if the card can't take it — caught below, so
            // nothing moves and it tries again next load, like "can't afford".
            cardPayInTxn(from, liveCls, amt, { useCard: true }); // payments to the teacher earn cashback like any other card spending
            fromPatch = { creditCard: from.creditCard };
            paidByCard = true;
          } else if (!fromIsTeacher && src !== "cash" && src !== "card") {
            // Paid out of the Savings Account or an extra bank account — follows that account's withdrawal rules.
            let mv;
            try { mv = acctApplyMove(from, liveCls, acctSrcToLogical(src), null, amt); } catch (err) { return { status: "skip" }; }
            fromPatch = acctMoveFields(from, mv);
            srcName = mv.fromName;
            if (mv.fee > 0) feeEntry = { type: "account-fee", from: a.studentUser, amount: mv.fee, note: `Withdrawal fee: ${mv.feeName}` };
          } else {
            if (!fromIsTeacher && arrangedCashAvailable(from, liveCls) < amt) return { status: "skip" };
            if (!fromIsTeacher) fromPatch = { balance: Math.round((from.balance - amt) * 100) / 100 };
          }
          g.liveAuto.lastRun = todayKey;
          const entry = buildLedgerEntry({ id: _autoTxnId(a, todayKey),
            type: "automation", from: a.studentUser, to: a.toUser, amount: amt,
            note: (g.liveAuto.note ? g.liveAuto.note : "Automatic payment") + (paidByCard ? " (credit card)" : srcName ? ` (from ${srcName})` : "")
          });
          const entries = [entry];
          if (feeEntry) entries.push(buildLedgerEntry({ ...feeEntry, id: _autoTxnId(a, todayKey, "fee") }));
          if (fromPatch) t.update(fromRef, { ...fromPatch, ...reportFieldsForLedger(from, a.studentUser, liveCls.txns, entries) });
          t.update(toRef, { balance: Math.round((to.balance + amt) * 100) / 100,
            ...(selfOnly ? {} : reportFieldsForLedger(to, a.toUser, liveCls.txns, entries)) });
          _autoAppendTxns(liveCls, entries, t, classRef);
          t.update(classRef, { automations: liveCls.automations, txns: liveCls.txns });
          return { status: "ran" };
        });
      }
    } catch (e) { outcome = { status: "skip" }; /* failed to commit — nothing ran; try again next load */ }

    if (outcome && (outcome.status === "ran" || outcome.status === "covered")) firedKeysToday.add(dedupeKey);
    if (outcome && outcome.status === "ran") ran++;
  }
  return ran;
}

/* ===================== Term deposits ===================== */
function dateKeyPlusDays(key, days) {
  const [y, m, d] = key.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return dt.getUTCFullYear() + "-" + String(dt.getUTCMonth() + 1).padStart(2, "0") + "-" + String(dt.getUTCDate()).padStart(2, "0");
}
function termDepositPlanFor(deposit, cls) {
  const plan = (cls?.termDepositPlans || []).find(p => p.id === deposit.planId);
  const changes = plan?.termsChanges || [];
  // Maturity starts at midnight in New Zealand. An edit on or after that
  // date cannot change a payout merely because it has yet to be collected.
  for (const change of changes) {
    if (deposit.startDate && change.day < deposit.startDate) continue;
    if (deposit.matureDate && change.day >= deposit.matureDate) continue;
    return change;
  }
  return deposit.plan;
}

async function addTermDepositPlan(classCode, plan) {
  const classRef = classesCol().doc(classCode);
  await fdb.runTransaction(async (t) => {
    const snap = await t.get(classRef);
    if (!snap.exists) return;
    const cls = withNewModuleDefaults(snap.data());
    cls.termDepositPlans.push({
      id: uid("td"), name: plan.name, minAmount: Math.max(0, Number(plan.minAmount) || 0),
      days: Math.max(1, Number(plan.days) || 1), rate: Math.max(0, Number(plan.rate) || 0),
      earlyFeePct: Math.min(100, Math.max(0, Number(plan.earlyFeePct) || 0)), active: true
    });
    t.update(classRef, { termDepositPlans: cls.termDepositPlans });
  });
}
async function editTermDepositPlan(classCode, planId, plan) {
  const classRef = classesCol().doc(classCode);
  const notice = await fdb.runTransaction(async (t) => {
    const snap = await t.get(classRef);
    if (!snap.exists) throw new Error("This class is no longer available.");
    const cls = withNewModuleDefaults(snap.data());
    const existing = cls.termDepositPlans.find(p => p.id === planId && p.active);
    if (!existing || cls.archived || cls.cvDeletionPending) throw new Error("This term deposit plan is no longer available.");
    const before = { ...existing };
    existing.name = plan.name;
    existing.minAmount = Math.max(0, Number(plan.minAmount) || 0);
    existing.days = Math.max(1, Number(plan.days) || 1);
    existing.rate = Math.max(0, Number(plan.rate) || 0);
    existing.earlyFeePct = Math.min(100, Math.max(0, Number(plan.earlyFeePct) || 0));
    const { name, days, rate, earlyFeePct } = existing;
    const day = nzDateKey();
    const parts = [];
    if (name !== before.name) parts.push(`renamed to ${name}`);
    if (rate !== before.rate) parts.push(`interest ${before.rate}% → ${rate}%`);
    if (earlyFeePct !== before.earlyFeePct) parts.push(`early withdrawal fee ${before.earlyFeePct}% → ${earlyFeePct}%`);
    if (parts.length) {
      // Store the terms once for the whole class. Settlements read this same
      // document, so Firestore retries if a plan edit overlaps a payout.
      const changes = (existing.termsChanges || []).filter(change => change.day !== day);
      changes.push({ day, name, rate, earlyFeePct });
      existing.termsChanges = changes.sort((a, b) => b.day.localeCompare(a.day));
    }
    if (parts.length || days !== before.days || existing.minAmount !== before.minAmount) {
      t.update(classRef, { termDepositPlans: cls.termDepositPlans });
    }
    return parts.length ? { day, name: before.name, parts } : null;
  });
  if (!notice) return;
  const holders = await t29StudentsWhere(classCode, s => (s.termDeposits || []).some(d =>
    d.planId === planId && (!d.matureDate || d.matureDate > notice.day)));
  await t29NotifyStudents(classCode, { to: holders, icon: "piggy", tone: "gold",
    title: `Your teacher changed the term deposit plan ${notice.name}`,
    body: notice.parts.join("; ") + ". The maturity date stays the same.", href: "termdeposit" });
}
async function removeTermDepositPlan(classCode, planId) {
  const classRef = classesCol().doc(classCode);
  let gone = null;
  await fdb.runTransaction(async (t) => {
    gone = null; // reset every attempt — this callback can be retried
    const snap = await t.get(classRef);
    if (!snap.exists) return;
    const cls = withNewModuleDefaults(snap.data());
    const target = cls.termDepositPlans.find(p => p.id === planId && p.active);
    if (!target || cls.archived || cls.cvDeletionPending) return;
    gone = target.name;
    // An existing deposit may still need its old class plan changes.
    if (target.termsChanges?.length) target.active = false;
    else cls.termDepositPlans = cls.termDepositPlans.filter(p => p.id !== planId);
    t.update(classRef, { termDepositPlans: cls.termDepositPlans });
  });
  if (gone) {
    const holders = await t29StudentsWhere(classCode, s => (s.termDeposits || []).some(d => d.planId === planId));
    await t29NotifyStudents(classCode, { to: holders, icon: "piggy", tone: "gold",
      title: `Your teacher removed the term deposit plan ${gone}`, body: "It is no longer offered, but your existing deposit carries on as normal.", href: "termdeposit" });
  }
}
async function openTermDeposit(username, classCode, planId, amount) {
  amount = cleanAmount(amount);
  if (!Number.isFinite(amount) || amount <= 0) return { ok: false, error: "Enter a deposit amount greater than zero." };
  const userRef = usersCol().doc(username);
  const classRef = classesCol().doc(classCode);
  try {
    await fdb.runTransaction(async (t) => {
      const userSnap = await t.get(userRef);
      const classSnap = await t.get(classRef);
      if (!userSnap.exists || !classSnap.exists) throw new Error("NOT_FOUND");
      const user = userSnap.data();
      const cls = withNewModuleDefaults(classSnap.data());
      if (cls.archived || cls.cvDeletionPending || user.classCode !== classCode) throw new Error("NOT_FOUND");
      const plan = cls.termDepositPlans.find(p => p.id === planId && p.active);
      if (!plan) throw new Error("NOT_FOUND");
      if (!(amount > 0) || amount < plan.minAmount) throw new Error("MIN");
      const isTeacher = user.role === "teacher";
      if (!isTeacher && user.balance < amount) throw new Error("BROKE");
      const todayKey = nzDateKey();
      const matureKey = dateKeyPlusDays(todayKey, plan.days);
      const planSnapshot = { id: plan.id, name: plan.name, days: plan.days, rate: plan.rate, earlyFeePct: plan.earlyFeePct };
      user.termDeposits = user.termDeposits || [];
      user.termDeposits.push({
        id: uid("tdo"), planId: plan.id, plan: planSnapshot, amount,
        startDate: todayKey, matureDate: matureKey,
        // Marks this deposit as opened under the weekly-compounding payout
        // model (rate compounded over days/7 weeks). Deposits opened before
        // that change don't have this flag, and processTermDeposits below
        // falls back to the original flat, non-compounding payout formula
        // for them — so a deposit already sitting in someone's account
        // still matures for exactly the amount it was opened expecting.
        weeklyCompounding: true
      });
      const entry = buildLedgerEntry({ type: "term-deposit-open", from: username, amount, note: `Opened term deposit: ${plan.name}` });
      const patch = { termDeposits: user.termDeposits };
      if (!isTeacher) Object.assign(patch, { balance: Math.round((user.balance - amount) * 100) / 100 },
        reportFieldsForLedger(user, username, cls.txns, [entry]));
      t.update(userRef, patch);
      t.update(classRef, { txns: appendBudgetLedger(t, classRef, cls, [entry]) });
    });
  } catch (e) {
    if (e.message === "MIN") return { ok: false, error: "That's below the minimum amount for this plan." };
    if (e.message === "BROKE") return { ok: false, error: "You don't have enough money for that." };
    return { ok: false, error: "Something went wrong. Please try again." };
  }
  return { ok: true };
}
async function withdrawTermDepositEarly(username, depositId, expectedFeePct) {
  const userRef = usersCol().doc(username);
  try {
    await fdb.runTransaction(async (t) => {
      const snap = await t.get(userRef);
      if (!snap.exists) throw new Error("NOT_FOUND");
      const user = snap.data();
      user.termDeposits = user.termDeposits || [];
      const dep = user.termDeposits.find(d => d.id === depositId);
      if (!dep) throw new Error("NOT_FOUND");
      if (dep.matureDate && dep.matureDate <= nzDateKey()) throw new Error("MATURE");
      const classRef = classesCol().doc(user.classCode);
      const cls = (await t.get(classRef)).data();
      if (!cls || cls.archived || cls.cvDeletionPending) throw new Error("NOT_FOUND");
      const terms = termDepositPlanFor(dep, cls);
      if (!terms) throw new Error("NO_TERMS");
      const feePct = Math.min(100, Math.max(0, Number(terms.earlyFeePct) || 0));
      if (expectedFeePct !== undefined && expectedFeePct !== feePct) throw new Error("FEE_CHANGED");
      const fee = Math.round(dep.amount * (feePct / 100) * 100) / 100;
      const payout = Math.round((dep.amount - fee) * 100) / 100;
      if (!Number.isFinite(payout) || payout < 0) throw new Error("INVALID");
      user.termDeposits = user.termDeposits.filter(d => d.id !== depositId);
      const entry = buildLedgerEntry({ type: "term-deposit-early", to: username, amount: payout, principal: dep.amount, fee, note: `Withdrew early from: ${terms.name}` });
      t.update(userRef, { balance: Math.round(((Number(user.balance) || 0) + payout) * 100) / 100, termDeposits: user.termDeposits,
        ...reportFieldsForLedger(user, username, cls.txns, [entry]) });
      t.update(classRef, { txns: appendBudgetLedger(t, classRef, cls, [entry]) });
    });
  } catch (e) {
    if (e.message === "MATURE") return { ok: false, error: "This deposit has matured. Refresh the page to collect the maturity payout." };
    if (e.message === "NO_TERMS") return { ok: false, error: "This deposit's terms are unavailable. Ask your teacher to check it." };
    if (e.message === "FEE_CHANGED") return { ok: false, feeChanged: true, error: "The early withdrawal fee changed. Review the new fee before confirming again." };
    return { ok: false, error: "Something went wrong. Please try again." };
  }
  return { ok: true };
}
async function processTermDeposits(classCode) {
  const todayKey = nzDateKey();
  const cls = await getClassCached(classCode);
  if (!cls || cls.archived) return 0;
  const selfOnly = t29SessionStudent();
  if (selfOnly) {
    const me = await getUserCached(selfOnly);
    if (!me || !(me.termDeposits || []).some(d => d.matureDate <= todayKey)) return 0;
    return (await _matureTermDepositsFor(classCode, [me], todayKey)).matured;
  }
  if (cls.lastTermDepositCheckDay >= todayKey) return 0;

  // A failed roster read, interrupted sweep or failed payout must leave the day
  // open for another attempt. Each deposit is removed in the payout transaction,
  // so overlapping sweeps can safely check the same student.
  const students = await getClassStudents(classCode, cls);
  const { matured, failed } = await _matureTermDepositsFor(classCode, students, todayKey);
  if (!failed) {
    const classRef = classesCol().doc(classCode);
    await fdb.runTransaction(async t => {
      const live = (await t.get(classRef)).data();
      if (!live || live.archived || live.lastTermDepositCheckDay >= todayKey) return;
      t.update(classRef, { lastTermDepositCheckDay: todayKey });
    });
  }
  return matured;
}

function termDepositPayout(d, terms = d.plan) {
  const rate = terms?.rate;
  if (rate == null || !Number.isFinite(Number(rate))) return NaN;
  if (!d.weeklyCompounding) return Math.round(d.amount * (1 + rate / 100) * 100) / 100;
  const originalDays = d.plan?.days;
  const termDays = d.startDate && d.matureDate ? daysBetweenKeys(d.startDate, d.matureDate) : originalDays;
  const weeks = (termDays > 0 ? termDays : originalDays) / 7;
  return Math.round(d.amount * Math.pow(1 + rate / 100, weeks) * 100) / 100;
}
async function _matureTermDepositsFor(classCode, students, todayKey) {
  const classRef = classesCol().doc(classCode);
  let matured = 0, failed = false;
  for (const student of students) {
    const deposits = student.termDeposits || [];
    const due = deposits.filter(d => d.matureDate <= todayKey);
    if (due.length === 0) continue;
    const userRef = usersCol().doc(student.username);
    try {
      const result = await fdb.runTransaction(async (t) => {
        const snap = await t.get(userRef);
        if (!snap.exists) return;
        const user = snap.data();
        const liveDeposits = user.termDeposits || [];
        const liveDue = liveDeposits.filter(d => d.matureDate <= todayKey);
        if (liveDue.length === 0) return;
        const cls = (await t.get(classRef)).data();
        if (!cls || cls.archived || cls.cvDeletionPending || (user.classCode && user.classCode !== classCode)) return;
        const notes = [], settled = new Set();
        let bal = Number(user.balance) || 0;
        liveDue.forEach(d => {
          // Deposits opened under the weekly-compounding model (flagged at
          // open time — see openTermDeposit) use d.plan.rate as a WEEKLY
          // rate that compounds over the deposit's term (days/7 weeks,
          // which may be fractional) — matches how loan interest works
          // now, and lets a 90-day plan pay noticeably more than a 30-day
          // plan at the same weekly rate. Deposits opened before that
          // change never got the flag, so they fall back to the original
          // flat payout they were promised: rate applied once, not
          // compounded per week.
          const terms = termDepositPlanFor(d, cls);
          const payout = termDepositPayout(d, terms);
          if (!(Number(d.amount) > 0) || !Number.isSafeInteger(Math.round(payout * 100)) || payout < 0) return;
          const interest = Math.round((payout - d.amount) * 100) / 100;
          bal += payout;
          settled.add(d);
          notes.push(buildLedgerEntry({ type: "term-deposit-mature", to: student.username, note: `${terms.name} matured: ${fmtMoney(d.amount)} + ${fmtMoney(interest)} interest`, amount: payout, principal: d.amount, interest }));
        });
        if (notes.length) {
          const balanceCents = Math.round(bal * 100);
          if (!Number.isSafeInteger(balanceCents)) throw new Error("Invalid term deposit balance");
          const remaining = liveDeposits.filter(d => !settled.has(d));
          t.update(userRef, { balance: balanceCents / 100, termDeposits: remaining,
            ...reportFieldsForLedger(user, student.username, cls.txns, notes) });
          t.update(classRef, { txns: appendBudgetLedger(t, classRef, cls, notes.slice().reverse()) });
        }
        return { count: notes.length, skipped: liveDue.length !== notes.length };
      });
      matured += result?.count || 0;
      failed ||= !!result?.skipped;
    } catch (e) {
      failed = true;
      console.warn("Term deposit payout failed:", e);
      continue;
    }
  }
  return { matured, failed };
}

/* ===================== Auto interest ===================== */
async function saveInterestSettings(classCode, settings) {
  const old = (await getClass(classCode).catch(() => null)) || {};
  const now = {
    interestRate: Math.max(0, Number(settings.rate) || 0),
    cashInterestRate: Math.max(0, Number(settings.cashRate) || 0),
    interestAuto: !!settings.auto,
    interestFrequency: settings.frequency || "weekly",
    interestDay: settings.day || "Fri"
  };
  await classesCol().doc(classCode).update(now);
  const out = [];
  if ((old.interestRate || 0) !== now.interestRate) {
    const savers = await t29StudentsWhere(classCode, s => (Number(s.savings) || 0) > 0);
    out.push({ to: savers, icon: "piggy", tone: now.interestRate > (old.interestRate || 0) ? "mint" : "coral",
      title: `Your teacher changed the savings interest rate: ${old.interestRate || 0}% → ${now.interestRate}%`,
      body: "This is the rate your savings account now earns.", href: "bank" });
  }
  const cashParts = [];
  if ((old.cashInterestRate || 0) !== now.cashInterestRate) cashParts.push(`interest on cash ${old.cashInterestRate || 0}% → ${now.cashInterestRate}%`);
  if (!!old.interestAuto !== now.interestAuto) cashParts.push(now.interestAuto ? "interest is now paid automatically" : "interest is no longer paid automatically");
  else if (now.interestAuto && ((old.interestFrequency || "weekly") !== now.interestFrequency || (old.interestDay || "Fri") !== now.interestDay)) cashParts.push(`interest is now paid ${INTEREST_FREQ_LABEL[now.interestFrequency] || now.interestFrequency}${now.interestFrequency === "daily" ? "" : " on " + (DAY_FULL[now.interestDay] || now.interestDay)}`);
  if (cashParts.length) out.push({ to: "all", icon: "piggy", tone: "gold", title: "Your teacher changed how interest works", body: cashParts.join("; ") + ".", href: "bank" });
  await t29NotifyStudents(classCode, out);
}
// The most recent day (today included) that falls on the class's interest
// day — the date the CURRENT round of interest was scheduled for.
function _interestScheduledKey(cls, todayKey) {
  const t = dateKeyToUTC(todayKey);
  const idx = DAY_NAMES.indexOf(cls.interestDay || "Fri");
  const back = idx < 0 ? 0 : (new Date(t).getUTCDay() - idx + 7) % 7;
  return new Date(t - back * 86400000).toISOString().slice(0, 10);
}
// Is it THIS student's turn for interest, going by the class's schedule
// and THEIR OWN lastInterestApplied stamp (not a single class-wide
// flag — see the big comment above applyMyInterestIfDue/
// applyInterestToClassIfDue below for why it has to work this way).
//
// BUGFIX: this used to require that TODAY is exactly the interest day, so
// a weekly "Friday" schedule only ever paid anyone who happened to open the
// site (or whose teacher did) ON a Friday — on every other day nothing ran,
// and the per-student stamp the design was built around never got to do its
// job (a student who missed Friday was never paid for that week). Now a
// scheduled day that has come and gone without this student being paid
// still counts: they're paid on their next visit, whatever day that is,
// exactly once per round. The stamp (lastInterestApplied = the day they
// were paid) is what stops a second payment.
function isInterestDueForUser(cls, user, todayKey) {
  if (!cls || !cls.interestAuto || cls.archived) return false;
  if (!user || user.role !== "student") return false;
  const last = user.lastInterestApplied;
  if (last === todayKey) return false;
  if (cls.interestFrequency === "daily") return true;
  const sched = _interestScheduledKey(cls, todayKey);
  if (last) {
    if (last >= sched) return false; // already paid since the latest scheduled day (date keys sort as text)
    // Fortnightly / every 4 weeks: skip the in-between weekly dates. A late
    // catch-up is at most 6 days after its scheduled day, hence "- 6".
    const need = FREQ_DAYS[cls.interestFrequency] || 7;
    if (daysBetweenKeys(last, sched) < need - 6) return false;
  } else if (typeof user.joinedAt === "number" && nzDateKey(new Date(user.joinedAt)) > sched) {
    return false; // joined after the latest scheduled day, so their first round is the next one
  }
  return true;
}

// ===================== Automatic interest — two entry points =====================
// BACKGROUND: interest used to be gated by ONE flag on the shared class
// doc (lastInterestRun) — whoever's page happened to claim it for the
// day paid the WHOLE class in one go. That doesn't work from a student's
// own session: firestore.rules only lets a TEACHER write more than one
// student's /users doc in a single run (see the big comment above
// isAllowedStudentClassUpdate() in firestore.rules) — crediting interest
// into 20 OTHER accounts isn't something a student's login can ever be
// safely trusted to do, because unlike a peer-to-peer transfer, interest
// isn't conservation-of-money: there's no matching debit anywhere a rule
// could check the credited amount against. So under the old design, a
// student's tab opening always failed the class-doc write silently
// (caught, logged, page kept loading) and only a teacher's visit ever
// actually paid anyone.
//
// Fix: track "was I paid today" PER STUDENT, on their own /users doc
// (lastInterestApplied — a plain self-writable field, exactly like the
// `loans[].lastInterestWeek` stamp processLoanInterest above already
// uses for the same reason). That makes two independent entry points
// both safe AND unable to double-pay anyone, because they both funnel
// through _creditStudentInterest(), which does the credit + the stamp
// as ONE transaction on that one student's own doc — Firestore
// serializes concurrent transactions on the same document, so whichever
// of the two paths below gets there first for a given student "wins",
// and the other's transaction re-reads, sees lastInterestApplied already
// set to today, and does nothing. This holds regardless of how many
// tabs/devices/paths hit the same student at once.
//
//   1. applyMyInterestIfDue(username) — called from student.js and from
//      bank.js when the CURRENT visitor is a student. Pays interest into
//      ONLY that one student's own account, if their own schedule says
//      it's due. This is what makes interest arrive for a student who
//      never happens to share a class with a teacher who's currently
//      online — they get paid on their OWN next visit, whatever day that
//      turns out to be, rather than being stuck waiting for a teacher.
//
//   2. applyInterestToClassIfDue(classCode) — called from teacher.js and
//      from bank.js when the CURRENT visitor is a teacher (this is the
//      direct replacement for the old class-wide autoInterestIfDue). A
//      teacher's session CAN write every student's doc, so this keeps
//      doing what the old auto-run did — walk the whole roster and pay
//      everyone who's due — but the "who's due" and "don't double-pay"
//      checks are now per student, so it correctly SKIPS anyone who
//      already got paid via their own visit (path 1) earlier that day,
//      and only tops up the ones who haven't opened anything yet. This
//      is exactly "runs like right now for students who haven't opened
//      yet" — a teacher's visit is still a full safety-net sweep of the
//      class, it just no longer re-pays people who don't need it.
//
// A class with no teacher visiting for days still pays every student
// exactly on schedule, one by one, as they show up. A class where the
// teacher visits daily behaves exactly like before. Nobody is ever paid
// twice for the same day, from any combination of the two paths.

async function applyMyInterestIfDue(username) {
  const todayKey = nzDateKey();
  const user = await getUser(username);
  if (!user || user.role !== "student") return 0;
  const cls = await getClass(user.classCode);
  // Cheap pre-check against the (slightly-stale-is-fine) plain reads
  // above, so a page load that isn't due today never even opens a
  // transaction. The REAL guard — the one that actually prevents a
  // double payment — is the fresh re-check inside _creditStudentInterest.
  if (!isInterestDueForUser(cls, user, todayKey)) return 0;
  if (!_interestMightBePayable(cls, user)) return 0;
  const credited = await _creditStudentInterest(user.classCode, username, todayKey);
  return credited ? 1 : 0;
}

async function applyInterestToClassIfDue(classCode) {
  const cls = await getClass(classCode);
  if (!cls || !cls.interestAuto || cls.archived) return 0;
  const todayKey = nzDateKey();
  const students = await getClassStudents(classCode, cls);
  let count = 0;
  for (const student of students) {
    if (isInterestDueForUser(cls, student, todayKey) && _interestMightBePayable(cls, student)) {
      if (await _creditStudentInterest(classCode, student.username, todayKey)) count++;
    }
  }
  return count;
}

/* ---------------- Leaderboard ---------------- */
/* Net worth ranking rows (student + teacher pages share this). On a computer
   the breakdown sits inline under the name. On a phone that run-on line is
   hidden and the row becomes tap-to-open instead: the tapped row shows a
   tidy labelled list. A hint line above each list (.lb-hint) tells people. */
function leaderboardParts(row) {
  const p = [["cash", "Cash", row.balance, false]];
  if (row.savings) p.push(["savings", "Savings", row.savings, false]);
  if (row.termDeposits) p.push(["term deposits", "Term deposits", row.termDeposits, false]);
  p.push(["invested", "Invested", row.invested, false]);
  if (row.storeValue) p.push(["items", "Items", row.storeValue, false]);
  if (row.propertyValue) p.push(["property", "Property", row.propertyValue, false]);
  if (row.gamblingBalance) p.push(["gambling account", "Gambling account", row.gamblingBalance, false]);
  if (row.vehicleValue) p.push(["vehicles", "Vehicles", row.vehicleValue, false]);
  if (row.kiwiSaver) p.push(["KiwiSaver", "KiwiSaver", row.kiwiSaver, false]);
  if (row.owed) p.push(["owed", "Owed", row.owed, true]);
  return p;
}
function leaderboardRowHtml(row, index, opts) {
  opts = opts || {};
  const parts = leaderboardParts(row);
  const inline = parts.map((p, i) => (i === 0 ? "" : p[3] ? " - " : " + ") + fmtMoney(p[2]) + " " + p[0]).join("");
  const detail = parts.map(p => `<div class="lb-line${p[3] ? " lb-owed" : ""}"><span>${p[1]}</span><span>${p[3] ? "&minus;" : ""}${fmtMoney(p[2])}</span></div>`).join("")
    + `<div class="lb-line lb-total"><span>Net worth</span><span>${fmtMoney(row.net)}</span></div>`;
  return `
      <span class="rank-pill ${opts.medal || ""}">${index + 1}</span>
      ${avatarBadge(opts.avatarSource || row)}
      <div class="lb-main">
        <div class="leaderboard-name">${escapeHtml(row.name)}${opts.you ? " (you)" : ""}</div>
        <div class="leaderboard-sub lb-inline">${inline}</div>
      </div>
      <div class="leaderboard-net">${fmtMoney(row.net)}</div>
      <span class="lb-chev" aria-hidden="true"></span>
      <div class="lb-detail">${detail}</div>
    `;
}
// One delegated listener per list. Only acts on phones (where the inline
// breakdown is hidden); tapping an avatar still opens the avatar popup.
function leaderboardWireTaps(box) {
  if (!box || box._lbWired) return;
  box._lbWired = true;
  const phone = () => window.matchMedia && window.matchMedia("(max-width: 640px)").matches;
  const toggle = ev => {
    if (!phone()) return;
    const row = ev.target.closest && ev.target.closest(".leaderboard-row");
    if (!row || !box.contains(row)) return;
    if (ev.target.closest(".av-img, .student-avatar, [data-av-user]")) return;
    const open = row.classList.toggle("lb-open");
    row.setAttribute("aria-expanded", open ? "true" : "false");
  };
  box.addEventListener("click", toggle);
  box.addEventListener("keydown", ev => { if ((ev.key === "Enter" || ev.key === " ") && ev.target.classList && ev.target.classList.contains("leaderboard-row")) { ev.preventDefault(); toggle(ev); } });
  box.querySelectorAll(".leaderboard-row").forEach(r => { r.tabIndex = 0; r.setAttribute("aria-expanded", "false"); });
}

async function classLeaderboard(classCode, viewerUsername, precomputedStudents, precomputedClass) {
  const cls = precomputedClass ?? await getClassCached(classCode);
  if (!cls) return [];
  const students = precomputedStudents || await getClassStudents(classCode, cls);
  // Everything needed (share prices, store item prices) is already sitting
  // in `cls`, and each student's own holdings/items came back with them —
  // so this is computed entirely in memory instead of the old approach,
  // which had portfolioValue() and storeItemsValue() each re-fetch the
  // whole class (and, for storeItemsValue, the user too) from the network
  // separately for every single student. That was ~4 extra network
  // round-trips per student just to build the leaderboard.
  const rows = students.map(s => {
    let invested = 0;
    cls.companies.forEach(co => { invested += (co.holders?.[s.username] || 0) * co.price; });
    invested = Math.round(invested * 100) / 100;

    let storeValue = 0;
    (s.storeItems || []).forEach(itemId => {
      const item = cls.storeItems.find(i => i.id === itemId);
      if (item && item.countsNetWorth !== false) storeValue += item.price;
    });
    storeValue = Math.round(storeValue * 100) / 100;

    // Property and vehicles aren't listed on the student doc — ownership
    // lives on the class doc's properties/vehicles arrays (p.owner /
    // v.owners) — so find what this student owns by scanning those.
    let propertyValue = 0, mortgageOwed = 0;
    (cls.properties || []).forEach(p => {
      if (p.owner !== s.username) return;
      propertyValue += p.price;
      if (p.mortgage) mortgageOwed += p.mortgage.principalRemaining != null ? (Number(p.mortgage.principalRemaining) || 0) : (p.mortgage.weeklyPayment || 0) * (p.mortgage.weeksLeft || 0);
    });
    propertyValue = Math.round(propertyValue * 100) / 100;
    mortgageOwed = Math.round(mortgageOwed * 100) / 100;

    let vehicleValue = 0;
    (cls.vehicles || []).forEach(v => { if ((v.owners || []).includes(s.username)) vehicleValue += v.price; });
    vehicleValue = Math.round(vehicleValue * 100) / 100;

    const savings = Math.round(((s.savings || 0) + acctTotalOf(s)) * 100) / 100; // Savings Account + any extra bank accounts
    const owed = (s.loans || []).filter(l => l.status === "active").reduce((sum, l) => sum + l.owed, 0) + mortgageOwed + cardOwed(s);
    const termDeposits = (s.termDeposits || []).reduce((sum, d) => sum + d.amount, 0);
    // Keep the gambling account in both the total and the breakdown.
    const gamblingBalance = gamblingAccountToday(s).balance;
    // KiwiSaver is locked away, but it's still the student's money — real
    // net worth counts retirement savings too.
    const ks = kiwiSaverOf(s);
    const kiwiSaver = ks ? ks.balance : 0;
    return {
      username: s.username, name: s.name,
      balance: s.balance, invested, storeValue, propertyValue, vehicleValue, savings, owed, termDeposits, kiwiSaver, gamblingBalance,
      net: Math.round((s.balance + invested + storeValue + propertyValue + vehicleValue + savings + termDeposits + kiwiSaver + gamblingBalance - owed) * 100) / 100
    };
  });
  // Loan/mortgage debt ("owed") is shown for every student on the
  // leaderboard, not just the viewer's own row — classmates can see each
  // other's debt, same as every other breakdown figure here.
  rows.sort((a, b) => b.net - a.net);
  return rows;
}

// The parts of a student's account that aren't about the class's game —
// who they are, their login, their daily time limit and their family link
// — and so survive "Restart class". Everything else on the account is
// wiped back to how a brand-new student starts (see createStudentAccount).
const RESTART_KEEP_USER_FIELDS = [
  "username", "authUid", "role", "name", "classCode", "joinedAt", "sessionVersion", "password",
  "dailyLimitMinutes", "timeSpentTodaySec", "timeSpentDate",
  "timeExemptionStatus", "timeExemptionDate", "timeExemptionRequestedAt",
  "extraMinutesToday", "extraMinutesDate", "parentViewToken",
  "netWorthLog" // the 3-day net-worth notes — the trend carries on across a restart
];
// (Each student restarts at the class's own welcome grant — see t29WelcomeGrantOf.)

// "Restart class": the class goes back to how a brand-new class with these
// same settings would start. Every setting stays (jobs, store, properties,
// companies, events, tax, quizzes...) and so does every student, but
// everything they did or own is wiped — the same reset a new class made
// from this one as a template gets (see _classDataFromTemplate), except
// prices stay where they are now. Each student goes back to a new
// student's starting point: the welcome grant and nothing else.
// Save closing cards and restart the same roster in one commit.
async function resetClass(classCode, teacherUsername, expectedRun) {
  const classRef = classesCol().doc(classCode);
  const closedAt = trustedNow().getTime();
  let result;
  try {
    result = await fdb.runTransaction(async t => {
      const cs = await t.get(classRef);
      if (!cs.exists) throw new Error("CLASS_NOT_FOUND");
      const cls = withNewModuleDefaults(cs.data());
      if (!t29CanTeachClass(cls, teacherUsername)) throw new Error("CLASS_NOT_FOUND");
      if (cls.cvDeletionPending) throw new Error("CLASS_CLOSING");
      if ((expectedRun !== undefined && (cls.createdAt ?? null) !== expectedRun) || cls.createdAt >= closedAt) throw new Error("CLASS_CHANGED");
      const names = [...new Set(cls.students)];
      const refs = names.map(name => usersCol().doc(name));
      const snaps = await Promise.all(refs.map(ref => t.get(ref)));
      const welcome = t29WelcomeGrantOf(cls);
      const fresh = _classDataFromTemplate(classCode, cls.name, cls.teacher, cls, { keepPrices: true });
      // A class restart keeps its configuration, including settings that
      // are deliberately switched off or reset for a separate template copy.
      fresh.gambling.enabled = !!cls.gambling?.enabled;
      fresh.realStocksEnabled = !!cls.realStocksEnabled;
      if (cls.kiwiSaver) fresh.kiwiSaver = _cloneDoc(cls.kiwiSaver);
      for (const key of ["code", "name", "teacher", "students", "archived", "archivedAt", "templateShareToken", "reportArchives",
        "lastPropertyMarketDayRun", "coTeachers", "coTeacherCode", "coTeacherJoin", "autoArchived"]) delete fresh[key];
      Object.assign(fresh, { createdAt: closedAt, lastActivityAt: closedAt, listings: [], teacherNotices: [], lastTermDepositCheckDay: null, netWorthLogWeek: null });
      const entries = names.map(to => ({ id: uid("t"), type: "welcome", to, amount: welcome,
        note: "Welcome grant (class restarted)", date: nowStr(), ts: closedAt }));
      fresh.txns = appendBudgetLedger(t, classRef, fresh, entries, new Date(closedAt));
      snaps.forEach((snap, i) => {
        const student = snap.exists && snap.data();
        if (!student || student.role !== "student" || student.classCode !== classCode || student.cvDeletionPending) throw new Error("ROSTER_CHANGED");
        const card = buildStudentReportData(student, cls);
        delete card.resetRequests;
        const saved = { periodStart: dateKeyToUTC(nzMonthKey() + "-01"), periodEnd: closedAt, card };
        const update = { balance: welcome, savings: 0, loans: [], jobId: null, jobTierId: null, jobTierSince: null, pendingPromotion: null,
          savedReportCards: [...(student.savedReportCards || []), _cloneDoc(saved)],
          reportAccounting: reportAccountingView({ username: names[i] }, [entries[i]]) };
        for (const key of Object.keys(student)) {
          if (!Object.hasOwn(update, key) && !RESTART_KEEP_USER_FIELDS.includes(key)) update[key] = firebase.firestore.FieldValue.delete();
        }
        t.update(refs[i], update);
      });
      t.update(classRef, fresh);
      return { names, welcome };
    });
  } catch (e) {
    console.warn("Class restart failed:", e);
    const messages = {
      CLASS_NOT_FOUND: "The class is unavailable or you no longer have access to it.",
      CLASS_CLOSING: "This class is being deleted and can't be restarted.",
      CLASS_CHANGED: "The class has already been restarted. Reload to check its current term before trying again.",
      ROSTER_CHANGED: "A student's record is unavailable or being removed. Refresh the class and check its roster before trying again."
    };
    return { ok: false, error: messages[e.message] || "Couldn't finish the restart. Reload and check the class before trying again." };
  }
  await t29NotifyStudents(classCode, { to: result.names, icon: "repeat", tone: "gold", title: "Your teacher restarted the class",
    body: "Your closing report card is available in Reports. Your new term starts with the welcome grant.", href: "reports" });
  return { ok: true, welcomeGrant: result.welcome };
}

async function portfolioValue(username, classCode) {
  const cls = await getClassCached(classCode);
  if (!cls) return 0;
  let total = 0;
  cls.companies.forEach(co => {
    const shares = co.holders[username] || 0;
    total += shares * co.price;
  });
  return Math.round(total * 100) / 100;
}

// Market snapshot gain/loss for CURRENT holdings only: current value minus
// the purchase cost of those shares, using the weighted-average cost pool
// maintained by buyShares/sellShares (or today's cost after a snapshot reset).
// Percentage uses that remaining cost, never cumulative totalBought. Past
// sales and delistings are excluded, so the activity log cannot affect either
// the figures or their completeness. A warning only applies to held shares
// without a recorded purchase cost. Keep realized at zero in the return shape.
async function stockAllTimeGain(username, classCode) {
  const cls = await getClassCached(classCode);
  if (!cls) return { unrealized: 0, realized: 0, total: 0, complete: true, perCompany: {} };

  const perCompany = {};

  let unrealized = 0;
  cls.companies.forEach(co => {
    const shares = co.holders[username] || 0;
    const basis = (co.costBasis && co.costBasis[username]) || null;

    // Older holdings can lack purchase costs. Value only the tracked shares
    // against their corresponding cost instead of inventing a purchase price.
    let complete = true;
    let coUnrealized = 0;
    let totalCost = 0;
    if (shares > 0) {
      if (!basis || !Number.isFinite(basis.shares) || basis.shares <= 0 ||
          !Number.isFinite(basis.totalCost) || basis.totalCost < 0) {
        complete = false;
      } else {
        complete = basis.shares >= shares;
        const trackedShares = Math.min(basis.shares, shares);
        totalCost = basis.totalCost * (trackedShares / basis.shares);
        coUnrealized = trackedShares * co.price - totalCost;
      }
    }
    unrealized += coUnrealized;

    const total = Math.round(coUnrealized * 100) / 100;
    perCompany[co.id] = {
      unrealized: total,
      realized: 0,
      total,
      totalCost: Math.round(totalCost * 100) / 100,
      totalBought: basis && Number.isFinite(basis.totalBought) ? basis.totalBought : 0,
      pct: totalCost > 0 ? Math.round((total / totalCost) * 1000) / 10 : shares > 0 ? null : 0,
      complete
    };
  });

  return {
    unrealized: Math.round(unrealized * 100) / 100,
    realized: 0,
    total: Math.round(unrealized * 100) / 100,
    complete: Object.values(perCompany).every(b => b.complete),
    perCompany
  };
}


// Value of everything a student has bought from the class store, counted
// toward net worth. Looks up each owned item's current listed price by id,
// so this works retroactively for purchases made before this feature
// existed — no need to backfill any data.
async function storeItemsValue(username, classCode) {
  const cls = withNewModuleDefaults(await getClass(classCode));
  const user = await getUser(username);
  if (!cls || !user) return 0;
  let total = 0;
  (user.storeItems || []).forEach(itemId => {
    const item = cls.storeItems.find(i => i.id === itemId);
    if (item && item.countsNetWorth !== false) total += item.price;
  });
  return Math.round(total * 100) / 100;
}

/* ===================== Reports ===================== */
// Net-worth notes kept per student: one every 3 days, so about 10 years' worth.
const NET_WORTH_LOG_MAX = 1220;
// How often a student's net worth is noted, in days.
const NET_WORTH_NOTE_DAYS = 3;
// How much history the report chart shows by default ("Last month").
const NET_WORTH_MONTH_DAYS = 30;

// Maps a transaction to a report-card bucket + human category label.
// Independent from bank.js's own statement rendering (which needs a
// literal +/- sign for every txn, including ones this treats as
// "neutral") — report cards care about WHERE money went (spent vs saved/
// invested vs earned), not just whether a number went up or down.
//
//   income   — money the student actually earned/received this period
//   saved    — money proactively set aside/invested (savings, stocks,
//              term deposits) — the numerator of "savings rate" below
//   spent    — money that left the student on consumption, debt service,
//              or losses — ranked to find the "biggest expense category"
//   borrowed — loan principal received; tracked separately since it's
//              debt, not income, and shouldn't inflate a savings rate
//   (returning null leaves a txn out of every bucket — e.g. a $0
//   store-gift, or a student's own savings-withdraw, which just moves
//   their own money and is neither earned nor spent)
const REPORT_INCOME_TYPES = {
  wage: "Wages", "stock-dividend": "Dividends", interest: "Interest earned", "cash-interest": "Interest earned",
  bonus: "Bonuses", "side-hustle": "Side hustle", "truck-drive": "Side hustle",
  "property-rent": "Rent received", "property-rent-receive": "Rent received", "insurance-claim": "Insurance claims",
  "stock-sell": "Asset sales", "stock-close": "Asset sales", "property-sell": "Asset sales",
  "vehicle-sell": "Asset sales", "store-sell": "Asset sales", "p2p-sell": "Asset sales",
  "quiz-reward": "Bonuses",
  "term-deposit-mature": "Term deposit returns", "term-deposit-early": "Term deposit returns",
  "life-allowance": "Life allowance",
  welcome: "Welcome bonus", "card-cashback": "Card cashback"
};
const REPORT_SAVED_TYPES = {
  "savings-deposit": "Savings account", "stock-buy": "Stocks", "term-deposit-open": "Term deposits",
  "kiwisaver-in": "KiwiSaver"
};
const REPORT_SPENT_TYPES = {
  "store-buy": "Store purchases", "p2p-buy": "Bought from classmates",
  "vehicle-buy": "Transport", "truck-licence-buy": "Transport",
  // The recurring weekly transport charge (vehicle upkeep + public
  // transport fee, see payTransportExpenses) — same "Transport" category
  // as the one-off purchases above, since from the student's point of
  // view it's all money going out on getting around.
  "transport-expense": "Transport",
  "property-buy": "Housing", "mortgage": "Housing", "mortgage-extra": "Housing", "property-rent-pay": "Housing",
  "home-contribution": "Housing", "insurance-buy": "Insurance",
  "insurance-signup-fee": "Insurance", "loan-repayment": "Loan repayments",
  "loan-interest": "Loan interest", fine: "Fines",
  // Card spending counts when it is spent (not when the bill is paid), so
  // "card-payment" is left out on purpose — it would count the same money twice.
  "card-purchase": "Store purchases", "card-interest": "Card interest & fees", "card-fee": "Card interest & fees",
  "account-fee": "Bank fees", "overdraft-interest": "Overdraft interest"
};

function classifyTxnForReport(t, username) {
  const amt = Math.round(Math.abs(Number(t.amount) || 0) * 100) / 100;
  if (!Number.isFinite(amt) || !amt) return null; // $0 or invalid transactions
  // A sale (or an insurance write-off) that left the student owing — the
  // mortgage still to pay off was more than the house fetched — is money
  // out, not income.
  if (t.type === "property-sell" && Number(t.amount) < 0) return { bucket: "spent", category: "Housing", amount: amt };

  if (t.type === "card-purchase" && t.cat) return { bucket: "spent", category: t.cat, amount: amt };
  if (REPORT_INCOME_TYPES[t.type]) return { bucket: "income", category: REPORT_INCOME_TYPES[t.type], amount: amt };
  if (REPORT_SAVED_TYPES[t.type]) return { bucket: "saved", category: REPORT_SAVED_TYPES[t.type], amount: amt };
  if (REPORT_SPENT_TYPES[t.type]) return { bucket: "spent",
    category: t.type === "account-fee" && t.feeKind === "overdraft" ? "Overdraft fees" : REPORT_SPENT_TYPES[t.type], amount: amt };
  if (t.type === "student-loan") return { bucket: "borrowed", category: "Student loans", amount: amt };
  if (t.type === "loan-taken") return { bucket: "borrowed", category: "Loans taken", amount: amt };
  // Cash taken out against the credit card is borrowing too, just like a loan (the fee and interest are card costs).
  if (t.type === "property-occupancy" && t.from === username) return { bucket: "spent", category: "Housing", amount: amt };

  // Gambling always logs `from: username` regardless of outcome (see
  // placeRouletteBet/bjSettle) — win/loss only lives in the note text.
  if (t.type === "gambling") {
    const won = (t.note || "").includes("WON");
    return won ? { bucket: "income", category: "Gambling winnings", amount: amt }
               : { bucket: "spent", category: "Gambling losses", amount: amt };
  }
  // A one-off life-event payment always logs `to: student`, but the
  // teacher can set a NEGATIVE one-off amount (a life event that costs
  // money rather than pays out — see sanitizeLifeBenefits/grantLifeItem),
  // so the sign of `amount` is what says which way it went, exactly like
  // small weekly events just below.
  if (t.type === "life-grant") {
    return t.amount < 0 ? { bucket: "spent", category: "Life events", amount: amt }
                        : { bucket: "income", category: "Life events", amount: amt };
  }
  // Small weekly events always log `to: student`, with the sign of
  // `amount` (not to/from) telling a windfall from a loss.
  if (t.type === "event") {
    return t.amount < 0 ? { bucket: "spent", category: "Random events", amount: amt }
                         : { bucket: "income", category: "Random events", amount: amt };
  }
  // Big events, unlike small ones, DO use to/from to mean windfall vs
  // cost (see processWeeklyBigEvents / resolveBigEvent).
  if (t.type === "big-event") {
    if (t.to === username) return { bucket: "income", category: "Random events", amount: amt };
    if (t.from === username) return { bucket: "spent", category: "Random events", amount: amt };
    return null;
  }
  if (t.type === "transfer" || t.type === "automation") {
    if (t.to === username) return { bucket: "income", category: "Received from classmates", amount: amt };
    if (t.from === username) return { bucket: "spent", category: "Sent to classmates", amount: amt };
    return null;
  }
  // savings-withdraw, gambling-buyin/-cashout and property-occupancy all
  // just move the student's own money between their own pockets, and
  // store-gift/life-revoke are always $0 — none of them is earned, saved
  // or spent, so they stay out of every bucket, same as any future or
  // unknown type.
  return null;
}

// Version 2 reports distinguish earnings from returned capital and measure net
// saving. Separate storage avoids mixing these definitions with old pages'
// cash-flow counters while an update is being rolled out.
function originalReportClassifications(t, username) {
  if (!t || !txnBelongsTo(t, username)) return [];
  const amount = Math.abs(Number(t.amount));
  if (!Number.isFinite(amount)) return [];
  const out = [];
  const add = (bucket, category, value) => {
    value = budgetRound(value);
    if (Number.isFinite(value) && value) out.push({ bucket, category, amount: value });
  };
  const profit = (gain, category) => add(gain >= 0 ? "income" : "spent", category, Math.abs(gain));
  const value = v => v != null && Number.isFinite(Number(v)) ? Number(v) : null;
  if (t.type === "term-deposit-mature" || t.type === "term-deposit-early") {
    const legacy = /matured:.*?([\d,]+\.\d{2})\s*\+/.exec(t.note || "");
    const principal = value(t.principal) ?? (legacy ? Number(legacy[1].replace(/,/g, "")) : null);
    if (principal != null) {
      add("saved", "Term deposits", -principal);
      add("returned", "Term deposit principal", Math.min(principal, amount));
      if (t.type === "term-deposit-mature") profit(amount - principal, "Term deposit interest");
      else add("spent", "Term deposit withdrawal fees", Math.max(0, principal - amount));
    } else {
      add("returned", "Term deposit returns (original amount unknown)", amount);
      add("saved", "Term deposits", -amount);
    }
    return out;
  }
  if (t.type === "stock-sell" || t.type === "stock-close") {
    const basis = value(t.costBasisSold) ?? (value(t.realizedGain) != null ? amount - Number(t.realizedGain) : null);
    add("saved", "Stocks", -(basis ?? amount));
    add("returned", basis == null ? "Share proceeds (original cost unknown)" : "Share capital returned", Math.min(amount, basis ?? amount));
    if (basis != null) profit(amount - basis, "Realised share gains/losses");
    return out;
  }
  if (["property-sell", "vehicle-sell", "store-sell", "p2p-sell"].includes(t.type)) {
    const basis = value(t.costBasisSold);
    if (Number(t.amount) < 0) add("spent", "Asset sale shortfall", amount);
    else if (basis != null) {
      add("returned", "Asset capital returned", Math.min(basis, amount));
      profit(amount - basis, "Asset sale gains/losses");
    } else add("returned", "Asset proceeds (original cost unknown)", amount);
    return out;
  }
  if (t.type === "savings-withdraw") { add("saved", "Savings account", -amount); return out; }
  if (t.type === "account-close") {
    if (t.cashDir === "in") add("saved", "Savings account", -amount);
    else if (t.cashDir === "out") add("saved", "Savings account", amount);
    return out;
  }
  if (t.type === "kiwisaver-out" || t.type === "kiwisaver-refund") {
    add("saved", "KiwiSaver", -amount); add("returned", "KiwiSaver withdrawals", amount); return out;
  }
  const original = classifyTxnForReport(t, username);
  if (original) out.push(original);
  if (t.type === "wage") {
    const legacy = /([\d,]+\.\d{2})\s+to KiwiSaver/.exec(t.note || "");
    const own = value(t.kiwi && t.kiwi.you) ?? (legacy ? Number(legacy[1].replace(/,/g, "")) : 0);
    const extra = (value(t.kiwi && t.kiwi.employerNet) || 0) + (value(t.kiwi && t.kiwi.govt) || 0);
    add("income", "Wages", own);
    add("income", "KiwiSaver employer/government additions", extra);
    add("saved", "KiwiSaver", own + extra);
  }
  return out;
}
function emptyAccountingBucket() {
  return Object.assign(emptyReportBucket(), { returned: {}, returnedTotal: 0 });
}
// Retained v2 entries may already have contributed to stored totals. Apply
// only the difference for these types, once, without rebuilding lost history.
function reportCorrectionLines(t, username) {
  if (!txnBelongsTo(t, username)) return [];
  const amount = budgetRound(Math.abs(Number(t.amount) || 0));
  const line = (bucket, category, amount) => ({ bucket, category, amount });
  if (t.type === "insurance-claim" && Number(t.amount) < 0)
    return [line("income", "Insurance claims", -amount), line("spent", "Insurance shortfall", amount)];
  if (t.type === "insurance-premium") return [line("spent", "Insurance", amount)];
  if (t.type === "property-occupancy" && t.to === username && amount)
    return [line("spent", "Housing", amount)];
  if (t.type === "kiwisaver-in") {
    const match = /\+\$([\d,]+\.\d{2}) from the government/.exec(t.note || "");
    const grant = budgetRound(t.govt ?? (match ? Number(match[1].replace(/,/g, "")) : 0));
    if (grant > 0) return [line("income", "KiwiSaver employer/government additions", grant), line("saved", "KiwiSaver", grant)];
  }
  if (t.type === "property-buy") {
    const match = /\$([\d,]+\.\d{2}) from KiwiSaver/.exec(t.note || "");
    const used = budgetRound(t.fromKiwi ?? (match ? Number(match[1].replace(/,/g, "")) : 0));
    if (used > 0) return [line("saved", "KiwiSaver", -used), line("spent", "Housing", used), line("returned", "KiwiSaver withdrawals", used)];
  }
  return [];
}
function reportClassifications(t, username) {
  if (!t || t.type === "loan-interest") return [];
  return originalReportClassifications(t, username).concat(reportCorrectionLines(t, username));
}
function reportEntryKey(t) {
  return String(t.id || "legacy:" + JSON.stringify([t.type,t.from,t.to,t.amount,t.ts,t.date,t.note]));
}
function reportAccountingApply(accounting, t, username) {
  if (!t || !txnBelongsTo(t, username)) return;
  const key = reportEntryKey(t);
  const seen = accounting.seen.includes(key);
  const lines = seen ? [] : originalReportClassifications(t, username);
  const corrections = reportCorrectionLines(t, username);
  if (corrections.length && !accounting.corrected.includes(key)) {
    lines.push(...corrections);
    accounting.corrected.push(key);
  }
  const stamp = t.ts == null ? NaN : Number(t.ts);
  const inMonth = Number.isFinite(stamp) && Number.isFinite(new Date(stamp).getTime()) && nzMonthKey(new Date(stamp)) === accounting.monthKey;
  for (const line of lines) {
    addClassificationToBucket(accounting.lifetime, line);
    if (inMonth) addClassificationToBucket(accounting.month, line);
  }
  if (!seen) accounting.seen.push(key);
}
function reportAccountingView(student, txns, monthKey = nzMonthKey(), historyLimit = MAX_STORED_TXNS) {
  const stored = student.reportAccounting;
  const fresh = !stored || stored.version !== 2;
  const accounting = fresh ? { version: 2, monthKey, month: emptyAccountingBucket(), lifetime: emptyAccountingBucket(), seen: [], historyComplete: true }
    : JSON.parse(JSON.stringify(stored));
  accounting.corrected = accounting.corrected || [];
  if (accounting.monthKey !== monthKey) { accounting.monthKey = monthKey; accounting.month = emptyAccountingBucket(); }
  const recent = (txns || []).filter(Boolean);
  // Compare old counters with the same old classification of retained history.
  // If an older transaction is gone, its new meaning cannot be reconstructed.
  if (fresh) {
    const oldScan = emptyReportBucket();
    const oldSeen = new Set();
    for (const t of recent) {
      const key = reportEntryKey(t);
      if (!txnBelongsTo(t, student.username) || oldSeen.has(key)) continue;
      oldSeen.add(key);
      const line = classifyTxnForReport(t, student.username);
      if (line) addClassificationToBucket(oldScan, line);
    }
    const old = student.reportLifetime || {};
    accounting.historyComplete = !["incomeTotal","savedTotal","spentTotal","borrowedTotal"].some(k => (Number(old[k]) || 0) > (oldScan[k] || 0) + 0.005)
      && !(recent.length >= historyLimit && !student.reportLifetime);
  }
  // The ledger is newest first. Apply in commit order and retain recent IDs.
  for (const t of recent.slice().reverse()) reportAccountingApply(accounting, t, student.username);
  accounting.seen = accounting.seen.slice(-(historyLimit + 60)); // the log can run 39 over (appendBudgetLedger)
  accounting.corrected = accounting.corrected.filter(id => accounting.seen.includes(id));
  return accounting;
}
function reportAccountingNote(report) {
  if (report.accountingVersion !== 2) return "This archived report uses the earlier cash-flow figures: income includes asset-sale proceeds and returned deposits, and savings counts deposits before withdrawals.";
  return "Income excludes returned capital. Net saving subtracts withdrawals from money put away. Sale proceeds with no recorded original cost are shown separately, without guessing a profit."
    + (report.historyComplete === false ? " Earlier activity is incomplete: only retained transactions and the new earnings records can be verified." : "")
    + (report.earningsComplete === false ? " Income is a verified subtotal, so a savings-rate percentage is not shown." : "");
}

/* ---------------- Report card resets ----------------
   A student can ask to reset any number on their report card (a category such as
   "Wages", a whole section, this month or all time) to 0. It only happens once their
   teacher approves, and they can withdraw the request any time before that.

   A reset only changes what the report card SHOWS. Nothing else moves: balances, savings,
   net worth, transactions and the underlying accounting (reportAccounting) are untouched.
   Approving stores a baseline (the number at that moment) on the student's doc in
   `reportBaselines`, and the card shows the real number minus the baseline, so anything
   earned or spent afterwards counts from 0. Only a teacher can write baselines; students
   only write their own `reportResetRequests`. A "this month" baseline belongs to the month
   it was made in and is ignored once a new month starts (the month's numbers restart then
   anyway). The net worth graph instead stores a restart time and the current
   net worth, hiding earlier points without changing their original records. */
const REPORT_RESET_SECTIONS = { income: "Income", saved: "Saved & invested", spent: "Spent", returned: "Returned money & sale proceeds", borrowed: "Borrowed", netWorthTrend: "Net worth over time" };
const REPORT_RESET_SCOPES = { month: "this month", life: "all time" };
const REPORT_RESET_MAX_PENDING = 20;
function reportResetLabel(r) {
  const what = r.category === "*" ? "everything" : r.category;
  return `${REPORT_RESET_SECTIONS[r.section] || r.section}: ${what} (${REPORT_RESET_SCOPES[r.scope] || r.scope})`;
}
function reportBaselineOf(student, scope, monthKey) {
  const b = student && student.reportBaselines && student.reportBaselines[scope];
  if (!b) return null;
  if (scope === "month" && b.monthKey !== monthKey) return null;
  return b;
}
// A copy of an accounting bucket with each reset category (and section total) reduced by its baseline.
function reportAdjustBucket(bucket, base) {
  const out = _cloneDoc(bucket);
  base = base || {};
  ["income", "saved", "spent", "returned"].forEach(sec => {
    const cats = base[sec] || {};
    out[sec] = out[sec] || {};
    Object.keys(cats).forEach(cat => {
      if (!Object.hasOwn(out[sec], cat)) return;
      const shown = budgetRound(out[sec][cat] - cats[cat]);
      out[sec][cat] = sec === "saved" ? shown : Math.max(0, shown);
    });
    // Interest increases the outstanding loan. Cash spending is recorded
    // at repayment, which includes the interest. Fix evicted entries too.
    if (sec === "spent") delete out.spent["Loan interest"];
    out[sec + "Total"] = budgetRound(Object.values(out[sec]).reduce((sum, n) => sum + n, 0));
  });
  const bOff = Number((base.totals || {}).borrowed) || 0;
  if (bOff) out.borrowedTotal = budgetRound((out.borrowedTotal || 0) - bOff);
  return out;
}
function _reportResetId() { return "rr" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6); }
function validReportTarget(scope, section, category) {
  if (section === "netWorthTrend") return scope === "life" && category === "*";
  return Object.hasOwn(REPORT_RESET_SCOPES, scope) && Object.hasOwn(REPORT_RESET_SECTIONS, section)
    && typeof category === "string" && category.length > 0 && category.length <= 120
    && !Object.hasOwn(Object.prototype, category) && (section !== "borrowed" || category === "*");
}
function reportRequestMonth(r) {
  return r.monthKey || (Number.isFinite(r.ts) ? nzMonthKey(new Date(r.ts)) : "");
}
async function requestReportReset(username, classCode, scope, section, category) {
  category = String(category === undefined || category === null ? "" : category).trim();
  if (!validReportTarget(scope, section, category)) return { ok: false, error: "That can't be reset." };
  if (section === "borrowed") category = "*";
  const userRef = usersCol().doc(username);
  let req = null;
  try {
    await fdb.runTransaction(async (t) => {
      req = null; // reset every attempt: this callback can be retried
      const us = await t.get(userRef);
      if (!us.exists) throw new Error("NOT_FOUND");
      const list = (us.data().reportResetRequests || []).slice();
      const pend = list.filter(r => r.status === "pending" && (r.scope !== "month" || reportRequestMonth(r) === nzMonthKey()));
      if (pend.some(r => r.scope === scope && r.section === section && (category === "*" || r.category === category || r.category === "*"))) throw new Error("DUPLICATE");
      if (pend.length >= REPORT_RESET_MAX_PENDING) throw new Error("TOO_MANY");
      req = { id: _reportResetId(), scope, section, category, status: "pending", ts: Date.now() };
      if (scope === "month") req.monthKey = nzMonthKey();
      // Keep every pending request and only the 10 newest decided ones.
      const decided = list.filter(r => r.status !== "pending").slice(-10);
      t.update(userRef, { reportResetRequests: pend.concat(decided, [req]) });
    });
  } catch (e) {
    return { ok: false, error: e.message === "DUPLICATE" ? "You've already asked to reset that. Your teacher hasn't answered yet."
      : e.message === "TOO_MANY" ? "You have lots of requests waiting. Withdraw some or wait for your teacher to answer them." : "Something went wrong. Please try again." };
  }
  await t29NotifyTeacher(classCode, "reportreset", "req", reportResetLabel(req));
  return { ok: true, request: req };
}
// Only a request still waiting can be withdrawn. If the teacher got there first, say so (never undo an approval).
async function withdrawReportReset(username, classCode, requestId) {
  const userRef = usersCol().doc(username);
  try {
    await fdb.runTransaction(async (t) => {
      const us = await t.get(userRef);
      if (!us.exists) throw new Error("NOT_FOUND");
      const list = us.data().reportResetRequests || [];
      const r = list.find(x => x.id === requestId);
      if (!r) throw new Error("GONE");
      if (r.status !== "pending") throw new Error("DECIDED:" + r.status);
      t.update(userRef, { reportResetRequests: list.filter(x => x.id !== requestId) });
    });
  } catch (e) {
    const m = String(e.message || "");
    if (m.startsWith("DECIDED:")) return { ok: false, error: m === "DECIDED:approved" ? "Your teacher already approved that reset, so it can't be withdrawn." : "Your teacher already answered that request." };
    if (m === "GONE") return { ok: false, error: "That request isn't there any more." };
    return { ok: false, error: "Something went wrong. Please try again." };
  }
  await t29NotifyTeacher(classCode, "reportreset", "cancel", "");
  return { ok: true };
}
// Teacher: approve (sets the baselines so the card shows 0 from now) or decline a request.
async function decideReportReset(classCode, username, requestId, approve, directTarget = null) {
  const userRef = usersCol().doc(username), classRef = classesCol().doc(classCode);
  let decided = null;
  try {
    const teacher = await getSessionUser();
    await fdb.runTransaction(async (t) => {
      decided = null;
      const us = await t.get(userRef), cs = await t.get(classRef);
      if (!us.exists || !cs.exists) throw new Error("NOT_FOUND");
      const user = us.data(), cls = withNewModuleDefaults(cs.data());
      if (teacher?.role !== "teacher" || !t29CanTeachClass(cls, teacher.username) ||
          user.role !== "student" || user.classCode !== classCode || !cls.students.includes(username) || cls.archived)
        throw new Error("WRONG_CLASS");
      const list = (user.reportResetRequests || []).map(r => Object.assign({}, r));
      const req = directTarget || list.find(r => r.id === requestId && r.status === "pending");
      if (!req) throw new Error("NOT_PENDING"); // withdrawn, or already answered
      const upd = {};
      if (approve) {
        if (!validReportTarget(req.scope, req.section, req.category)) throw new Error("INVALID");
        const acc = reportAccountingView(Object.assign({ username }, user), cls.txns || []);
        if (req.scope === "month" && reportRequestMonth(req) !== acc.monthKey) throw new Error("EXPIRED");
        const raw = req.scope === "month" ? acc.month : acc.lifetime;
        const baselines = _cloneDoc(user.reportBaselines || {});
        let b = baselines[req.scope] || {};
        if (req.scope === "month" && b.monthKey !== acc.monthKey) b = { monthKey: acc.monthKey };
        if (req.scope === "month") b.monthKey = acc.monthKey;
        b.totals = b.totals || {};
        if (req.section === "netWorthTrend") {
          // Keep the original notes and saved reports; only restart the displayed trend.
          baselines.netWorthTrend = { t: trustedNow().getTime(), v: buildStudentReportData(Object.assign({ username }, user), cls).netWorth };
        }
        else if (req.section === "borrowed") b.totals.borrowed = budgetRound(raw.borrowedTotal || 0);
        else {
          const rawCats = raw[req.section] || {};
          b[req.section] = b[req.section] || {};
          if (req.category === "*") {
            Object.keys(rawCats).forEach(cat => { b[req.section][cat] = rawCats[cat]; });
            b.totals[req.section] = budgetRound(raw[req.section + "Total"] || 0);
          } else if (Object.hasOwn(rawCats, req.category)) {
            const shown = budgetRound(rawCats[req.category] - (b[req.section][req.category] || 0));
            b[req.section][req.category] = rawCats[req.category];
            b.totals[req.section] = budgetRound((Number(b.totals[req.section]) || 0) + shown);
          } else throw new Error("INVALID");
        }
        baselines[req.scope] = b;
        upd.reportBaselines = baselines;
        upd.reportAccounting = acc;
        if (user.parentViewToken) {
          const ref = parentViewsCol().doc(user.parentViewToken);
          const family = await t.get(ref);
          if (family.exists) {
            const view = _buildParentView(Object.assign({ username }, user, upd), cls, family.data().view?.teacherName || "");
            t.update(ref, { view, updatedAt: Date.now() });
          }
        }
      }
      // A direct reset also answers any outstanding requests it covers.
      for (const item of list) {
        if (item.status !== "pending" || (directTarget
          ? item.scope !== req.scope || item.section !== req.section || (req.category !== "*" && item.category !== req.category)
            || (item.scope === "month" && reportRequestMonth(item) !== req.monthKey)
          : item.id !== requestId)) continue;
        item.status = approve ? "approved" : "declined";
        item.decidedTs = Date.now();
      }
      upd.reportResetRequests = list;
      t.update(userRef, upd);
      decided = Object.assign({}, req);
    });
  } catch (e) {
    return { ok: false, error: e.message === "EXPIRED" ? "That month has ended. The current month already starts from zero."
      : e.message === "NOT_PENDING" ? "That request was withdrawn or already answered. Refresh to see the latest." : "Couldn't save that reset. Refresh and try again." };
  }
  if (decided) {
    await t29NotifyStudents(classCode, { to: username, icon: "chart", tone: approve ? "mint" : "coral",
      title: directTarget ? "Your teacher reset part of your report card" : approve ? "Your teacher approved your report card reset" : "Your teacher declined your report card reset",
      body: `${reportResetLabel(decided)}.${approve ? (decided.section === "netWorthTrend" ? " Your graph now starts again from your current net worth. Nothing else changed." : " That number now starts again from 0 on your report card. Nothing else changed.") : ""}`, href: "reports" });
  }
  return { ok: true };
}

// Builds one student's report-card data. Net worth fields are a live
// snapshot (a point in time). Income/saved/spent fields cover THIS NZ
// CALENDAR MONTH, read from the rolling totals recordReportActivity() keeps
// on the student's own doc (see above) rather than scanning cls.txns —
// that log is shared class-wide and capped, so it can't be trusted to
// still hold a full month's activity. If the stored bucket is from an
// earlier month (or doesn't exist yet, e.g. a student who joined before
// this feature shipped), it's treated as empty rather than shown stale —
// it starts filling in from their next transaction.
function buildStudentReportData(student, cls) {
  const username = student.username;
  const accounting = reportAccountingView(student, cls.txns || []);
  // Approved resets (see "Report card resets") only change what the card shows.
  const month = reportAdjustBucket(accounting.month, reportBaselineOf(student, "month", accounting.monthKey));
  const lifetime = reportAdjustBucket(accounting.lifetime, reportBaselineOf(student, "life", accounting.monthKey));
  const earningsComplete = accounting.historyComplete !== false && !Object.keys(month.returned).some(k => /unknown/.test(k));

  const income = month.income, saved = month.saved, spent = month.spent;
  const incomeTotal = month.incomeTotal, savedTotal = month.savedTotal,
        spentTotal = month.spentTotal, borrowedTotal = month.borrowedTotal;
  const topExpense = Object.entries(spent).filter(([, amount]) => amount > 0).sort((a, b) => b[1] - a[1])[0] || null;

  // Loan history lives permanently on the student doc (never capped like
  // txns), so this is always complete regardless of the txn window above.
  const loans = (student.loans || []).map(l => ({
    id: l.id, kind: l.kind || null, jobTitle: l.jobTitle || null, principal: l.principal, rate: l.rate, termWeeks: l.termWeeks ?? null,
    takenDate: l.takenDate, dueDate: l.dueDate ?? null, status: l.status, owed: l.owed,
    paidDate: l.paidDate || null,
    onTime: l.status === "paid" && l.paidDate && l.dueDate ? l.paidDate <= l.dueDate : null
  }));

  // Current net worth snapshot — same breakdown as classLeaderboard().
  let invested = 0;
  (cls.companies || []).forEach(co => { invested += (co.holders?.[username] || 0) * co.price; });
  let storeValue = 0;
  (student.storeItems || []).forEach(itemId => {
    const item = (cls.storeItems || []).find(i => i.id === itemId);
    if (item && item.countsNetWorth !== false) storeValue += item.price;
  });
  let propertyValue = 0, mortgageOwed = 0;
  (cls.properties || []).forEach(p => {
    if (p.owner !== username) return;
    propertyValue += p.price;
    if (p.mortgage) mortgageOwed += p.mortgage.principalRemaining != null ? (Number(p.mortgage.principalRemaining) || 0) : (p.mortgage.weeklyPayment || 0) * (p.mortgage.weeksLeft || 0);
  });
  let vehicleValue = 0;
  (cls.vehicles || []).forEach(v => { if ((v.owners || []).includes(username)) vehicleValue += v.price; });
  const savings = Math.round(((student.savings || 0) + acctTotalOf(student)) * 100) / 100; // Savings Account + any extra bank accounts
  const termDeposits = (student.termDeposits || []).reduce((s, d) => s + d.amount, 0);
  const activeLoanOwed = loans.filter(l => l.status === "active").reduce((s, l) => s + l.owed, 0);
  const owed = Math.round((activeLoanOwed + mortgageOwed + cardOwed(student)) * 100) / 100;
  // Gambling account balance counts toward net worth (same as
  // classLeaderboard()) but isn't broken out as its own field below.
  const gamblingBalance = gamblingAccountToday(student).balance;
  const ksNow = kiwiSaverOf(student);
  const kiwiSaver = ksNow ? ksNow.balance : 0;
  const netWorth = Math.round((student.balance + invested + storeValue + propertyValue + vehicleValue + savings + termDeposits + kiwiSaver + gamblingBalance - owed) * 100) / 100;

  return {
    username, name: student.name,
    crisisEvents: (cls.crisisLog || []).filter(e => e.day?.slice(0, 7) === accounting.monthKey && e.ts >= (student.joinedAt || 0))
      .map(e => ({ day: e.day, name: e.name, summary: crisisMarketSummary(e) })),
    accountingVersion: 2, historyComplete: accounting.historyComplete, earningsComplete,
    netWorth, balance: Math.round(student.balance * 100) / 100, savings: Math.round(savings * 100) / 100,
    invested: Math.round(invested * 100) / 100, storeValue: Math.round(storeValue * 100) / 100,
    propertyValue: Math.round(propertyValue * 100) / 100, vehicleValue: Math.round(vehicleValue * 100) / 100,
    termDeposits: Math.round(termDeposits * 100) / 100, kiwiSaver, gamblingBalance, owed,
    incomeTotal: Math.round(incomeTotal * 100) / 100,
    savedTotal: Math.round(savedTotal * 100) / 100,
    spentTotal: Math.round(spentTotal * 100) / 100,
    borrowedTotal: Math.round(borrowedTotal * 100) / 100,
    // Percent of income that got saved/invested rather than spent, to 1dp.
    // Null (not 0) when there was no income at all this period, so the UI
    // can show "—" instead of a misleading 0%.
    savingsRate: earningsComplete && incomeTotal > 0 ? Math.round((savedTotal / incomeTotal) * 1000) / 10 : null,
    income, saved, spent,
    returned: month.returned, returnedTotal: month.returnedTotal,
    topExpenseCategory: topExpense ? { category: topExpense[0], amount: topExpense[1] } : null,
    loans,
    // The student's reset requests (waiting or recently answered) for the report-card buttons and the teacher's queue.
    resetRequests: (student.reportResetRequests || []).filter(r => r && validReportTarget(r.scope, r.section, r.category)
      && (r.status !== "pending" || r.scope !== "month" || reportRequestMonth(r) === accounting.monthKey))
      .map(r => ({ id: r.id, scope: r.scope, section: r.section, category: r.category, status: r.status, ts: r.ts || 0 })),
    // Entire history — never reset, see recordReportActivity above.
    lifetimeIncome: lifetime.income, lifetimeSaved: lifetime.saved, lifetimeSpent: lifetime.spent,
    lifetimeReturned: lifetime.returned, lifetimeReturnedTotal: lifetime.returnedTotal,
    lifetimeIncomeTotal: lifetime.incomeTotal, lifetimeSavedTotal: lifetime.savedTotal,
    lifetimeSpentTotal: lifetime.spentTotal, lifetimeBorrowedTotal: lifetime.borrowedTotal,
    // Net worth noted every 3 days (plus any older saved report cards) — see netWorthTrendPoints.
    netWorthTrend: netWorthTrendPoints(student, cls)
  };
}

// Computes a live, unsaved report for the whole class covering the current
// NZ calendar month so far. Safe to call as often as you like — this never
// writes anything, so viewing it doesn't cost a class its "next" period.
async function generateClassReport(classCode, onlyUsername, cached = false) {
  const cls = withNewModuleDefaults(await (cached ? getClassCached(classCode) : getClass(classCode)));
  if (!cls) throw new Error("Class not found");
  const names = onlyUsername ? [onlyUsername] : [...new Set(cls.students)];
  const users = await Promise.all(names.map(async name => {
    try { return await (cached ? getUserCached(name) : getUser(name)); }
    catch (error) {
      // An inaccessible legacy account should not prevent its classmates'
      // reports from loading. Connection errors still keep the Retry state.
      if (!onlyUsername && error.code === "permission-denied") return null;
      throw error;
    }
  }));
  const students = users.filter(s => s && s.classCode === classCode && s.role === "student");
  const archives = new Map();
  function archiveFor(periodStart, periodEnd) {
    if (!archives.has(periodEnd)) archives.set(periodEnd, { periodStart, periodEnd, cards: new Map() });
    return archives.get(periodEnd).cards;
  }
  for (const archive of cls.reportArchives || []) {
    const periodEnd = Number(archive?.periodEnd || archive?.ts);
    if (!Number.isFinite(periodEnd)) continue;
    for (const card of archive.students || []) {
      if (card?.username && (!onlyUsername || card.username === onlyUsername)) {
        archiveFor(archive.periodStart, periodEnd).set(card.username, card);
      }
    }
  }
  for (const student of students) {
    for (const saved of student.savedReportCards || []) {
      if (!saved?.card || !Number.isFinite(saved.periodEnd)) continue;
      archiveFor(saved.periodStart, saved.periodEnd).set(student.username, { ...saved.card, username: student.username });
    }
  }
  return { classCode, className: cls.name, periodStart: dateKeyToUTC(nzMonthKey() + "-01"), periodEnd: trustedNow().getTime(),
    unavailableStudents: names.length - students.length,
    students: students.map(s => buildStudentReportData(s, cls)), archives: [...archives.values()]
      .sort((a,b) => b.periodEnd - a.periodEnd).map(({ cards, ...period }) => ({ ...period, students: [...cards.values()] })) };
}

function reportCoverageNote(report) {
  const count = report.unavailableStudents;
  if (!count) return "";
  return `${count} student ${count === 1 ? "record is" : "records are"} unavailable. This report covers the accessible records.`;
}

/* ---------------- Net worth trend (noted every 3 days) ----------------
   Each student's own doc keeps netWorthLog: one { d, v, t } per 3-day
   period — d the NZ date the period started, v their net worth, t when it
   was actually noted. Periods are fixed 3-day blocks counted from 1 Jan 1970
   (NZ dates), so every student and every device agrees on where one ends and
   the next begins. The first page load in a new period notes it (a teacher's
   visit notes the whole class at once; a student's own visit notes just
   them), so nobody has to save anything. Notes made weekly (on Mondays)
   before this change are still in the log and still drawn. Old report cards
   a teacher saved before this existed (cls.reportArchives) still feed the
   trend as extra points, so the history reaches back as far as possible. */
// The NZ date key on which the current 3-day note period started.
function netWorthPeriodKey(d) {
  const key = nzDateKey(d);
  const dayNo = Math.floor(dateKeyToUTC(key) / 86400000);
  return dateKeyPlusDays(key, -(dayNo % NET_WORTH_NOTE_DAYS));
}
function netWorthTrendPoints(student, cls) {
  const byDay = new Map();
  (cls.reportArchives || []).forEach(a => {
    const me = (a.students || []).find(x => x.username === student.username);
    const t = Number(a.periodEnd || a.ts);
    if (!me || typeof me.netWorth !== "number" || !Number.isFinite(t)) return;
    byDay.set(nzDateKey(new Date(t)), { t, v: me.netWorth, day: nzDateKey(new Date(t)), saved: true });
  });
  for (const saved of student.savedReportCards || []) {
    if (!Number.isFinite(saved.periodEnd) || !Number.isFinite(saved.card?.netWorth)) continue;
    const day = nzDateKey(new Date(saved.periodEnd));
    byDay.set(day, { t: saved.periodEnd, day, v: saved.card.netWorth, saved: true });
  }
  (student.netWorthLog || []).forEach(e => {
    if (!e || typeof e.v !== "number" || !e.d) return;
    const t = Number(e.t) || dateKeyToUTC(e.d);
    if (!Number.isFinite(t) || !Number.isFinite(e.v)) return;
    const day = nzDateKey(new Date(t));
    if ((byDay.get(day)?.t || 0) <= t) byDay.set(day, { t, v: e.v, day });
  });
  const reset = student.reportBaselines?.netWorthTrend;
  let points = Array.from(byDay.values());
  if (reset && Number.isFinite(reset.t) && Number.isFinite(reset.v)) {
    points = points.filter(p => p.t > reset.t);
    points.push({ t: reset.t, v: reset.v, day: nzDateKey(new Date(reset.t)), reset: true });
  }
  return points.sort((x, y) => x.t - y.t);
}

// Every point known for one student's report: everything noted so far,
// then "now" (their live net worth) on the end.
function netWorthSeries(s, asOf = trustedNow().getTime()) {
  const pts = (s.netWorthTrend || []).slice();
  const day = nzDateKey(new Date(asOf));
  const earlier = pts.filter(p => p.t < asOf && nzDateKey(new Date(p.t)) !== day);
  earlier.push({ t: asOf, v: s.netWorth, day, now: true });
  return earlier;
}

// The same points, trimmed to the last month (30 days back from "now").
function netWorthMonthPoints(pts) {
  if (!pts.length) return [];
  const cutoff = pts[pts.length - 1].t - NET_WORTH_MONTH_DAYS * 86400000;
  return pts.filter(p => p.t >= cutoff);
}

// All-time view: the points averaged one Monday-to-Sunday week at a time, so
// a long history stays readable. Each result is { t, v, day, week, n, now? }:
// v the week's average, t the average time of its points, n how many points
// went into it. The week containing "now" is flagged now:true.
function netWorthWeeklyAverages(pts) {
  const weeks = new Map();
  pts.forEach(p => {
    const wk = budgetWeekStartKey(new Date(p.t));
    let w = weeks.get(wk);
    if (!w) { w = { week: wk, sumV: 0, sumT: 0, n: 0, now: false }; weeks.set(wk, w); }
    w.sumV += p.v; w.sumT += p.t; w.n++;
    if (p.now) w.now = true;
  });
  return Array.from(weeks.values()).map(w => ({
    t: Math.round(w.sumT / w.n), v: Math.round((w.sumV / w.n) * 100) / 100,
    day: w.week, week: w.week, n: w.n, now: w.now
  })).sort((a, b) => a.t - b.t);
}

// What the report draws for a range: "month" (default) or "all".
function netWorthView(s, range) {
  const all = netWorthSeries(s);
  return range === "all" ? netWorthWeeklyAverages(all) : netWorthMonthPoints(all);
}

async function _appendNetWorthNote(username, period, value) {
  const ref = usersCol().doc(username);
  await fdb.runTransaction(async (t) => {
    const snap = await t.get(ref);
    if (!snap.exists) return;
    const log = Array.isArray(snap.data().netWorthLog) ? snap.data().netWorthLog.slice() : [];
    if (log.length && log[log.length - 1].d >= period) return; // already noted this period
    log.push({ d: period, v: Math.round(value * 100) / 100, t: Date.now() });
    if (log.length > NET_WORTH_LOG_MAX) log.splice(0, log.length - NET_WORTH_LOG_MAX);
    t.update(ref, { netWorthLog: log });
  });
}

// A student's own session: note their net worth for this 3-day period if it
// hasn't been noted yet.
async function recordMyNetWorthIfDue(username) {
  const me = await getUserCached(username);
  if (!me || me.role === "teacher" || !me.classCode) return;
  await syncServerClock(me.classCode); // the period must come from the server's clock, not a drifted device
  const period = netWorthPeriodKey();
  const lastNote = (me.netWorthLog || [])[(me.netWorthLog || []).length - 1];
  if (lastNote && lastNote.d >= period) return;
  const cls = await getClassCached(me.classCode);
  if (!cls || cls.archived) return;
  await _appendNetWorthNote(username, period, buildStudentReportData(me, withNewModuleDefaults(cls)).netWorth);
}

// A teacher's session: note everyone who hasn't been noted this period yet.
// The class doc remembers which period it last did this for (the field is
// still called netWorthLogWeek from when notes were weekly), so a teacher
// opening pages all day doesn't re-read every student each time.
async function recordClassNetWorthIfDue(classCode) {
  await syncServerClock(classCode);
  const period = netWorthPeriodKey();
  const cls0 = await getClassCached(classCode);
  if (!cls0 || cls0.archived || cls0.netWorthLogWeek === period) return;
  const cls = withNewModuleDefaults(await getClass(classCode));
  const students = await getClassStudents(classCode, cls);
  const due = students.filter(st => { const l = (st.netWorthLog || [])[(st.netWorthLog || []).length - 1]; return !(l && l.d >= period); });
  for (let i = 0; i < due.length; i += 8) {
    await Promise.all(due.slice(i, i + 8).map(st =>
      _appendNetWorthNote(st.username, period, buildStudentReportData(st, cls).netWorth)));
  }
  await classesCol().doc(classCode).update({ netWorthLogWeek: period });
}

/* ---------------- Rolling per-student report totals ----------------
   "This month" and "entire history" can't be built by re-scanning
   cls.txns the way the old "since the last save" report was: that log is
   ONE SHARED list for the whole class, capped at MAX_STORED_TXNS — a busy
   class can push transactions off that cap well within a single month, at
   which point they'd silently vanish from a month-scoped report, and a
   lifetime total would be wrong from day one.

   Instead, every transaction ALSO updates two small totals kept on the
   STUDENT'S OWN doc (not the shared, capped class doc), the instant it
   happens — see recordReportActivity, called from logTxn:
     - reportMonth    — this NZ calendar month only. Lazily reset to zero
                         the first time an txn lands after the month has
                         turned over (same "compare a stored date key,
                         reset if stale" pattern already used for
                         timeExemptionDate/extraMinutesDate elsewhere in
                         this file) — nothing proactively resets it at
                         midnight, and nothing ever auto-saves it.
     - reportLifetime — every month since the student joined, or since
                         the class was last restarted (resetClass starts
                         everyone again like a new student — the term
                         that's ending is saved as a report card first).
   Both reuse the exact same categorisation as classifyTxnForReport/
   txnBelongsTo above, so a txn is counted here if and only if the old
   scan would have counted it too. This is purely additive: cls.txns,
   generateClassReport's net-worth/loan fields, and the whole archive
   feature are unchanged.

   Caveat this can't get around: it only counts forward from the moment
   it ships. A class with existing history won't have it retroactively
   added to "lifetime" — there was nowhere recording it before now. */
function emptyReportBucket() {
  return { income: {}, saved: {}, spent: {}, incomeTotal: 0, savedTotal: 0, spentTotal: 0, borrowedTotal: 0 };
}

// Per-category max of two buckets, with totals recomputed from the merged
// categories (see buildStudentReportData for why max rather than sum).
function mergeReportBuckets(a, b) {
  const out = emptyReportBucket();
  ["income", "saved", "spent"].forEach(k => {
    const keys = new Set([...Object.keys(a[k] || {}), ...Object.keys(b[k] || {})]);
    keys.forEach(cat => { out[k][cat] = Math.max((a[k] || {})[cat] || 0, (b[k] || {})[cat] || 0); });
    const sum = Object.values(out[k]).reduce((s, v) => s + v, 0);
    out[k + "Total"] = Math.round(Math.max(sum, a[k + "Total"] || 0, b[k + "Total"] || 0) * 100) / 100;
  });
  out.borrowedTotal = Math.max(a.borrowedTotal || 0, b.borrowedTotal || 0);
  return out;
}

function addClassificationToBucket(bucket, c) {
  if (c.bucket === "borrowed") {
    bucket.borrowedTotal = Math.round(((bucket.borrowedTotal || 0) + c.amount) * 100) / 100;
    return;
  }
  const map = bucket[c.bucket]; // "income" | "saved" | "spent"
  const previous = Object.prototype.hasOwnProperty.call(map, c.category) ? Number(map[c.category]) || 0 : 0;
  Object.defineProperty(map, c.category, { value: Math.round((previous + c.amount) * 100) / 100,
    enumerable: true, writable: true, configurable: true });
  const totalKey = c.bucket + "Total";
  bucket[totalKey] = Math.round(((bucket[totalKey] || 0) + c.amount) * 100) / 100;
}

// "YYYY-MM" in NZ wall-clock time — the reset key for reportMonth, same
// convention as nzDateKey()'s "YYYY-MM-DD" just above.
function nzMonthKey(d = trustedNow()) {
  return d.toLocaleDateString("sv-SE", { timeZone: "Pacific/Auckland" }).slice(0, 7);
}
if (typeof module !== "undefined") module.exports = { reportAccountingView, appendBudgetLedger, budgetLedgerMonday };

// Applies one txn's effect (if any) to a single student's rolling report
// totals. Safe to call for any (txn, username) pair, including ones the
// txn has nothing to do with — txnBelongsTo/classifyTxnForReport make it a
// no-op unless this leg of the txn actually belongs to this student.
// Wrapped in try/catch and never thrown back to the caller: a reporting
// hiccup here must never surface as a failure of the money action that
// already committed in logTxn before this runs.
async function recordReportActivity(username, txn) {
  if (!username || !txnBelongsTo(txn, username)) return;
  if (!reportClassifications(txn, username).length) return;
  // A peer payment permits the balance transfer, not arbitrary writes to
  // the recipient's account. Their own session (or a teacher) reconciles
  // the shared ledger below without changing the security rules.
  const student = t29SessionStudent();
  if (student && student !== username) return;
  const userRef = usersCol().doc(username);
  try {
    await fdb.runTransaction(async (t) => {
      const snap = await t.get(userRef);
      if (!snap.exists) return; // e.g. student removed mid-flight — nothing to update
      const u = snap.data();
      if (u.role !== "student" || !u.classCode) return;
      const cs = await t.get(classesCol().doc(u.classCode));
      const recent = cs.exists ? cs.data().txns || [] : [];
      const accounting = reportAccountingView(Object.assign({ username }, u), recent);
      reportAccountingApply(accounting, txn, username);
      accounting.seen = accounting.seen.slice(-(MAX_STORED_TXNS + 60));
      if (JSON.stringify(accounting) !== JSON.stringify(u.reportAccounting))
        t.update(userRef, { reportAccounting: accounting });
    });
  } catch (e) {
    console.warn("recordReportActivity failed (rolling report totals only. Money already moved):", e);
  }
}

// Reconcile incoming activity while its owner is online, and on the next
// visit. Teachers cover their roster as well. Reuse the existing class
// listener; clock probes and unrelated students' activity cause no writes.
function watchReportActivity(user) {
  if (!user || !user.classCode || user._studentView) return;
  const signatures = new Map();
  return t29WatchDoc("classes", user.classCode, (cls, info) => {
    if (!cls || cls.archived || info?.error || info?.fromCache || info?.hasPendingWrites) return;
    const names = user.role === "teacher" ? cls.students || [] : [user.username];
    for (const username of names) {
      const entries = (cls.txns || []).filter(t => t && txnBelongsTo(t, username));
      if (!entries.length) continue;
      const signature = JSON.stringify(entries.map(reportEntryKey));
      if (signatures.get(username) === signature) continue;
      signatures.set(username, signature);
      recordReportActivity(username, entries.find(t => reportClassifications(t, username).length) || entries[0]);
    }
  });
}

/* ===================== Tax ===================== */
async function classesColUpdateInsuranceDay(classCode, day) {
  await classesCol().doc(classCode).update({ insuranceDay: day });
}

const TAX_RATE_LABELS = { property: "tax on property", transport: "tax on transport", interest: "tax on interest", gambling: "tax on gambling" };

function storedTaxRate(value) {
  const rate = Number(value);
  return Number.isFinite(rate) ? Math.min(100, Math.max(0, rate)) : 0;
}

function taxSettingsView(cls) {
  const rates = Object.fromEntries(Object.keys(TAX_RATE_LABELS).map(key => [key, storedTaxRate(cls?.taxRates?.[key])]));
  return { rates, brackets: storedWageTaxBrackets(cls) };
}

async function saveTaxRates(classCode, rates, brackets, expected) {
  const ratePatch = Object.fromEntries(Object.keys(TAX_RATE_LABELS).filter(key => Object.hasOwn(rates, key))
    .map(key => [key, parseTaxRate(rates[key])]));
  const cleanBrackets = brackets == null ? null : cleanWageTaxBrackets(brackets);
  const ref = classesCol().doc(classCode);
  const { previous, current } = await fdb.runTransaction(async tx => {
    const cls = (await tx.get(ref)).data();
    if (!cls || cls.archived || cls.cvDeletionPending) throw new Error("This class is no longer available for editing.");
    const previous = taxSettingsView(cls);
    if (expected && JSON.stringify(previous) !== JSON.stringify(expected)) {
      throw Object.assign(new Error("The tax settings changed in another session. Review the current settings before saving again."), {code: "stale-tax-settings"});
    }
    const current = { rates: { ...previous.rates, ...ratePatch }, brackets: cleanBrackets ?? previous.brackets };
    const taxRates = Object.fromEntries(Object.keys(TAX_RATE_LABELS).filter(key => Object.hasOwn(ratePatch, key) || Object.hasOwn(cls.taxRates || {}, key))
      .map(key => [key, current.rates[key]]));
    tx.update(ref, { taxRates, ...(cleanBrackets || cls.taxRates?.wage != null ? {wageTaxBrackets: current.brackets} : {}) });
    return { previous, current };
  });
  try {
    const changes = Object.entries(TAX_RATE_LABELS).filter(([key]) => previous.rates[key] !== current.rates[key]);
    if (changes.length) {
      const parts = changes.map(([key, label]) => `${label} ${previous.rates[key]}% → ${current.rates[key]}%`);
      await t29NotifyStudents(classCode, { to: "all", icon: "percent", tone: "gold", title: "Your teacher changed the tax rates", body: parts.join("; ") + ".", href: "student" });
    }
  } catch (err) { console.warn("Tax rates saved, but the student notice failed.", err); }
  try { await notifyWageTaxChange(classCode, previous.brackets, current.brackets); }
  catch (err) { console.warn("Wage tax brackets saved, but the student notice failed.", err); }
  return current;
}
// For purchases: student pays base cost + tax on top.
function applyTaxToExpense(cls, category, baseAmount) {
  const rate = t29TaxRate(cls, category);
  const gross = Number(baseAmount);
  const cents = roundTaxCents(gross, 100);
  const tax = roundTaxCents(cents / 100, rate);
  return { total: (cents + tax) / 100, taxAmount: tax / 100, rate };
}
// For income: student receives base amount minus tax.
function applyTaxToIncome(cls, category, baseAmount) {
  const rate = t29TaxRate(cls, category);
  const gross = Number(baseAmount);
  const tax = roundTaxCents(gross, rate);
  return { net: (roundTaxCents(gross, 100) - tax) / 100, taxAmount: tax / 100, rate };
}

// A finite number's decimal representation is exact for this calculation,
// including the short exponential notation JavaScript uses for small values.
function taxDecimal(value) {
  const [number, exponent = 0] = String(value).split("e");
  const [whole, fraction = ""] = number.split(".");
  const scale = fraction.length - Number(exponent);
  const coefficient = BigInt(whole + fraction);
  return scale >= 0 ? [coefficient, 10n ** BigInt(scale)] : [coefficient * 10n ** BigInt(-scale), 1n];
}

function roundTaxFraction(numerator, denominator) {
  const adjusted = 2n * numerator + denominator;
  const divisor = 2n * denominator;
  return Number((adjusted >= 0n ? adjusted : adjusted - divisor + 1n) / divisor);
}

function roundTaxCents(amount, rate) {
  if (!Number.isFinite(amount)) return Math.round(amount * rate);
  if (!amount || !rate) return 0;
  const [base, baseUnits] = taxDecimal(amount);
  const [percentage, rateUnits] = taxDecimal(rate);
  return roundTaxFraction(base * percentage, baseUnits * rateUnits);
}
// Wages use marginal tax brackets instead of a single flat rate, same idea
// as real-life progressive income tax: each bracket's rate only applies to
// the slice of the wage that falls within that bracket, not the whole wage.
// Brackets are stored sorted ascending as { upTo, rate }, where upTo is the
// top of that bracket (null/undefined = no upper limit, i.e. the top bracket).
function applyWageTax(cls, wage) {
  const { bands, ...amounts } = calculateWageTax(cls, wage);
  return amounts;
}

function calculateWageTax(cls, wage) {
  const gross = roundTaxCents(Number(wage), 100);
  const bands = [];
  let floor = 0, tax = 0;
  let taxNumerator = 0n, taxUnits = 100n;
  if (Number.isFinite(gross) && gross > 0) {
    for (const bracket of storedWageTaxBrackets(cls)) {
      const cap = bracket.upTo == null ? Infinity : Math.round(bracket.upTo * 100);
      const slice = Math.min(gross, cap) - floor;
      const [rate, rateUnits] = taxDecimal(bracket.rate);
      const units = 100n * rateUnits;
      if (units > taxUnits) {
        taxNumerator *= units / taxUnits;
        taxUnits = units;
      }
      taxNumerator += BigInt(slice) * rate * (taxUnits / units);
      // Allocate each rounded cent at the cumulative boundary. A zero-rate
      // band can never acquire the rounding difference from earlier bands.
      const roundedTax = roundTaxFraction(taxNumerator, taxUnits);
      bands.push({ from: floor / 100, upTo: bracket.upTo, rate: bracket.rate, amount: slice / 100, tax: (roundedTax - tax) / 100 });
      tax = roundedTax;
      if (gross <= cap) break;
      floor = cap;
    }
  }
  return { net: (gross - tax) / 100, taxAmount: tax / 100, rate: gross > 0 ? Math.round(tax / gross * 10000) / 100 : 0, bands };
}
/* ----- Showing tax to students, in the module it applies to -----
   Students have no Tax page. Each rate is shown where it is used (wages on
   Jobs, property / transport on those pages, interest on Bank, winnings on
   Gambling), and only when it is actually applied: a rate of 0% is never
   shown. */
function t29TaxRate(cls, key) {
  return storedTaxRate(cls?.taxRates?.[key]);
}
function t29TaxPct(n) { return (Math.round(Number(n) * 100) / 100).toString() + "%"; }
function t29TaxNoteHtml(html) {
  return html ? `<div class="tax-note">${icon("percent", 15)}<span>${html}</span></div>` : "";
}
// Small "+5% tax" chip for a price line. Empty when there is no tax.
function t29TaxChip(cls, key) {
  const r = t29TaxRate(cls, key);
  return r ? ` <span class="badge navy" title="Tax is added to the price at checkout">+${t29TaxPct(r)} tax</span>` : "";
}
// Wage tax bands, lowest first, ready to show. Empty unless at least one
// band really taxes something (so a class with no wage tax shows nothing).
function t29WageTaxBands(cls) {
  const bands = storedWageTaxBrackets(cls);
  if (!bands.some(b => b.rate > 0)) return [];
  let prev = 0;
  return bands.map(b => { const row = { from: prev, upTo: b.upTo, rate: b.rate }; if (b.upTo != null) prev = b.upTo; return row; });
}

function wageTaxCap(value) {
  if (value == null || value === "") return null;
  const cents = roundTaxCents(Number(value), 100);
  return Number.isSafeInteger(cents) && cents > 0 ? cents / 100 : NaN;
}

function storedWageTaxBrackets(cls) {
  const rows = Array.isArray(cls?.wageTaxBrackets) ? cls.wageTaxBrackets : [];
  const legacy = storedTaxRate(cls?.taxRates?.wage);
  if (!rows.length) return legacy ? [{ upTo: null, rate: legacy }] : [];
  const seen = new Set();
  const brackets = [];
  for (const row of rows) {
    if (!row || typeof row !== "object") continue;
    const upTo = wageTaxCap(row.upTo);
    if (Number.isNaN(upTo) || seen.has(upTo)) continue;
    seen.add(upTo);
    brackets.push({upTo, rate: storedTaxRate(row.rate)});
  }
  return brackets.sort((a, b) => (a.upTo ?? Infinity) - (b.upTo ?? Infinity));
}

function parseTaxRate(value) {
  const rate = value == null || String(value).trim() === "" ? NaN : Number(value);
  if (!Number.isFinite(rate) || rate < 0 || rate > 100) throw new Error("Enter a tax rate between 0 and 100 percent.");
  return rate;
}

function cleanWageTaxBrackets(brackets) {
  let floor = 0;
  return brackets.map((row, i) => {
    const upTo = wageTaxCap(row.upTo);
    if (upTo === null ? i !== brackets.length - 1 : !Number.isFinite(upTo) || upTo <= floor) {
      throw new Error("Enter increasing bracket limits. Only the final limit may be blank.");
    }
    floor = upTo;
    return {upTo, rate: parseTaxRate(row.rate)};
  });
}
async function saveWageTaxBrackets(classCode, brackets) {
  return saveTaxRates(classCode, {}, brackets);
}
async function notifyWageTaxChange(classCode, oldBr, clean) {
  if (JSON.stringify(oldBr) !== JSON.stringify(clean)) {
    const desc = clean.length ? clean.map((b, i) => `${b.upTo == null ? (i ? "above that" : "all wages") : "up to " + fmtMoney(b.upTo)}: ${b.rate}%`).join(", ") : "no wage tax";
    const earners = await t29StudentsWhere(classCode, s => !!s.jobId);
    await t29NotifyStudents(classCode, { to: earners, icon: "percent", tone: "gold",
      title: "Your teacher changed the wage tax brackets", body: `Your wages are now taxed like this: ${desc}.`, href: "jobs" });
  }
}

/* ===================== Budgeting tool =====================
   Every other module in this app is a decision made in the moment: take
   the loan, buy the car, put the money in savings. The budget asks a
   student to look at a whole week (Monday to Sunday) at once and decide in
   advance where their money is going.

   The app already knows almost everything about a student's week, so the
   budget works it out for them rather than asking them to type it in:

     1. Money coming in — wages (after tax and any life-event boost),
        life-event allowances, rent from their tenants, automatic payments
        to them — each on the day it arrives (budgetWeekItems).
     2. Bills — mortgage, rent, transport, loans falling due, their own
        automatic payments — each on its due day, and whether it's been
        paid yet.
     3. What actually happened this week, read from cls.txns: extra money
        in (side hustle, bonuses, sales...), spending, surprise costs, and
        what they put away (budgetWeekActuals).

   The one thing the student decides is how much to save each week
   (user.budget.saveAmount, kept until they change it). Whatever's left
   after bills and saving is their spending money for the week. The page
   then shows how the week is going against that, a day-by-day list, and
   how much they can safely spend right now without a bill bouncing.

   Nothing here moves money or blocks anything — overspending your own
   plan is allowed; being shown that you did is the lesson. Everything
   except saveBudget()/clearBudget() is pure over data the page has already
   loaded, so showing the budget costs no extra reads.
========================================================================= */

// Monday of the current NZ week, as a date key. isoWeekKey() groups
// payments into Mon-Sun weeks, so the budget week starts on the same
// Monday as the mortgage/rent/transport cycles it's built from.
function budgetWeekStartKey(d) {
  const isoIdx = (DAY_NAMES.indexOf(nzDayName(d)) + 6) % 7; // Mon = 0 ... Sun = 6
  return dateKeyPlusDays(nzDateKey(d), -isoIdx);
}
// "Mon".."Sun" -> 0..6 (Monday first), or -1.
function budgetDayIndex(dayName) {
  const i = DAY_NAMES.indexOf(dayName);
  return i < 0 ? -1 : (i + 6) % 7;
}
function budgetRound(n) {
  const v = Number(n);
  return Number.isFinite(v) ? Math.round((v + Math.sign(v) * Number.EPSILON) * 100) / 100 : 0;
}
// All budget history uses the same NZ week and excludes future/invalid records.
// Merge archived rows and any legacy student copy with the current class ledger.
function budgetTransactions(cls, username, startKey, endKey = nzDateKey(), copy) {
  const seen = new Set();
  const keep = t => {
    if (!t || !txnBelongsTo(t, username) || t.ts === null || t.ts === undefined) return false;
    const ms = Number(t.ts);
    if (!Number.isFinite(ms) || !Number.isFinite(new Date(ms).getTime())) return false;
    const key = nzDateKey(new Date(ms));
    if (key < startKey || key > endKey || (t.id && seen.has(t.id))) return false;
    if (t.id) seen.add(t.id);
    return true;
  };
  const kept = (cls.txns || []).filter(keep);
  if (!copy || !copy.length) return kept;
  const inLog = new Set((cls.txns || []).filter(Boolean).map(reportEntryKey));
  const more = copy.filter(t => t && !inLog.has(reportEntryKey(t)) && keep(t));
  if (!more.length) return kept; // nothing to add: exactly what the shared log alone gives
  return kept.concat(more).sort((a, b) => budgetTsMs(b) - budgetTsMs(a)); // newest first, like the shared log
}

// Read legacy weekly copies during the transition to the class archive.
function budgetTsMs(t) {
  const ms = t && t.ts !== null && t.ts !== undefined ? Number(t.ts) : NaN;
  return Number.isFinite(ms) && Number.isFinite(new Date(ms).getTime()) ? ms : NaN;
}

// How far back the shared class log is certain to hold every record. It is newest-first and only ever loses its
// OLDEST records, so its last entry marks the boundary (one wrongly-clocked record elsewhere can't hide a gap).
function budgetLogCoverage(log, weekStartKey) {
  const list = Array.isArray(log) ? log : [];
  let oldest = NaN;
  for (let i = list.length - 1; i >= 0 && !Number.isFinite(oldest); i--) oldest = budgetTsMs(list[i]);
  const complete = list.length < MAX_STORED_TXNS || (Number.isFinite(oldest) && nzDateKey(new Date(oldest)) < weekStartKey);
  return { complete, oldestTs: Number.isFinite(oldest) ? oldest : null };
}

// The student's saved copy for THIS week, or null (none yet, or it is last week's).
function budgetWeekCopyOf(user, weekStartKey = budgetWeekStartKey()) {
  const w = user && user.reportAccounting && user.reportAccounting.week;
  return w && w.wk === weekStartKey && Array.isArray(w.txns) ? w : null;
}

// A prior snapshot covers the gap only if the two class logs overlap.
function budgetCoverageFrom(coverage, log, copy) {
  if (coverage.complete) return 0;
  if (copy && copy.head && Number.isFinite(copy.from) && copy.from >= 0 &&
      log.some(t => t && reportEntryKey(t) === copy.head)) return copy.from;
  return coverage.oldestTs || Date.now();
}

// Read from the server after obtaining the class snapshot. A concurrent append
// can put the same row in both results; budgetTransactions deduplicates by ID.
let budgetArchiveCache = null;
async function classWithBudgetHistory(cls, code) {
  const week = budgetWeekStartKey();
  if (!cls || budgetLogCoverage(cls.txns, week).complete) return cls;
  const marker = cls.txns?.[0]?.budgetHistory;
  if (marker?.week === week && marker.complete && !marker.last) return cls;
  const run = cls.createdAt || 0;
  const key = JSON.stringify([code, run, week, marker?.last]);
  try {
    if (!marker?.last || key !== budgetArchiveCache?.key) {
      const snapshot = await fdb.collection("budgetHistory").where("classCode", "==", code)
        .where("week", "==", week).where("run", "==", run).get({ source: "server" });
      // Follow the exact class snapshot's blocks. A second writer may have
      // committed more activity while the server was answering this query.
      const blocks = new Map(snapshot.docs.map(d => [d.id, d.data()]));
      const rows = [], visited = new Set();
      let id = marker?.last;
      while (id && blocks.has(id) && !visited.has(id)) {
        visited.add(id);
        const block = blocks.get(id);
        rows.push(...block.rows);
        id = block.previous;
      }
      const verified = !!marker?.last && id === null;
      const archive = { week, last: marker?.last, verified,
        rows: marker?.complete ? rows : [...blocks.values()].flatMap(b => b.rows) };
      if (archive.verified) budgetArchiveCache = { key, archive };
      return { ...cls, budgetArchive: archive };
    }
    return { ...cls, budgetArchive: budgetArchiveCache.archive };
  } catch (error) {
    console.warn("Weekly budget history could not be loaded", error);
    return cls;
  }
}

// "Monday".."Sunday" for a date key.
function budgetDayWord(dayKey) { return DAY_FULL[DAY_NAMES[new Date(dateKeyToUTC(dayKey)).getUTCDay()]] || ""; }

// When an automatic payment goes out this week, mirroring _autoIsDue: its
// date key and whether it already has, or null if it doesn't go out this
// week (a fortnightly one in its off week, say).
function budgetAutoThisWeek(a, weekStartKey) {
  const weekEndKey = dateKeyPlusDays(weekStartKey, 6);
  if (a.lastRun && a.lastRun >= weekStartKey && a.lastRun <= weekEndKey) return { dayKey: a.lastRun, done: true };
  if (!a.active) return null;
  const idx = budgetDayIndex(a.dayOfWeek);
  if (idx < 0) return null;
  const dayKey = dateKeyPlusDays(weekStartKey, idx);
  if (a.lastRun && daysBetweenKeys(a.lastRun, dayKey) < (FREQ_DAYS[a.frequency] || 7)) return null;
  return { dayKey, done: false };
}

// Where something on a given day stands right now.
//   done     — already paid / already arrived
//   today    — due today, not yet
//   upcoming — later this week
//   missed   — its day passed and it cannot be collected late (rent,
//              transport, wages or an automatic payment). Excluded from totals.
//   overdue  — still payable: a loan, card statement, or this week's mortgage
//   free     — a move-in/purchase week, when nothing is owed
function budgetStatus(dayKey, todayKey, done) {
  if (done) return "done";
  if (dayKey < todayKey) return "missed";
  return dayKey === todayKey ? "today" : "upcoming";
}
const BUDGET_COUNTED = ["done", "today", "upcoming", "overdue", "daily"];

/* ---------------- The week's schedule ----------------
   Everything that regularly comes in or goes out this week, each as
   { key, dir: "in"|"out"|"save", label, icon, amount, dayKey (null = every
   day), status, note, where }. Built from the same functions that actually
   pay or charge each thing, so the amounts here are what really happens. */
// Money held outside the cash balance: the Savings Account (unless closed) plus every extra account. `total` is all of
// it; `movable` is what they could really move into cash (a withdrawal fee comes off, and an account whose
// withdrawal limit is used up gives nothing).
function budgetOtherMoney(cls, user) {
  const hasBankGoal = Array.isArray(user.savingsGoals) && user.savingsGoals.some(g => g && Number(g.target) > 0);
  const savings = acctDefaultClosed(user, "savings") ? 0 : Math.max(0, Number(user.savings) || 0);
  let total = savings, movable = savings, eligible = hasBankGoal ? 0 : savings;
  const byAccount = new Map([["savings", eligible]]);
  for (const a of acctActiveOf(user)) {
    const balance = Math.max(0, Number(a.balance) || 0);
    const originalCash = a.id === acctMainId(user);
    const plan = originalCash ? null : acctPlanById(cls, a.planId);
    total += balance;
    if (plan && plan.maxWithdrawals > 0 && (a.wd || 0) >= plan.maxWithdrawals) continue;
    const available = Math.max(0, balance - (plan && plan.withdrawFee || 0));
    movable += available;
    if (!hasBankGoal || originalCash || (plan && plan.kind === "everyday")) {
      byAccount.set(originalCash ? "cash" : a.id, available);
      eligible += available;
    }
  }
  return { total: budgetRound(total), movable: budgetRound(movable), eligible: budgetRound(eligible), hasBankGoal, byAccount };
}
// Match the payment engine's duplicate cleanup even during first paint,
// before its database cleanup has finished.
function budgetAutomations(cls) {
  const active = new Map(), paused = [];
  (cls.automations || []).forEach(a => {
    if (!a.active) { paused.push(a); return; }
    const key = _autoDedupeKey(a), previous = active.get(key);
    if (!previous || (a.lastRun || "") > (previous.lastRun || "")) active.set(key, a);
  });
  return [...active.values(), ...paused];
}
function budgetInsuranceInfo(cls, user, username) {
  const premiums = budgetRound((user.insurance || []).reduce((s, id) => {
    const p = (cls.insurancePlans || []).find(x => x.id === id);
    return s + (p ? Math.max(0, Number(p.price) || 0) : 0);
  }, 0));
  const toTeacher = budgetRound(budgetAutomations(cls).filter(a => a.active && a.studentUser === username &&
    a.type !== "savings-transfer" && a.toUser === cls.teacher).reduce((s, a) => s +
      (Number(a.amount) || 0) * 7 / (FREQ_DAYS[a.frequency] || 7), 0));
  return { premiums, toTeacher, gap: budgetRound(Math.max(0, premiums - toTeacher)) };
}
/* ---------------- Missed payments (teacher's morning notice) ----------------
   Which bills a student had due on `dayKey` and didn't pay. It reads the same schedule the student's own
   budget shows, looked at as it stood at the end of that day, so "missed" means exactly what the student sees.
   Rent, transport and automatic payments (which is how insurance is paid) can only happen on their day, so
   unpaid by midnight is missed. A loan counts from its due date; a mortgage can be paid until Sunday, so it
   counts once that week has ended. A payment the student couldn't have made (their teacher switched the module
   off, or they joined that day or later) is never counted. Returns [{ kind, label }]. */
const MISSED_PAY_MODULE = { rent: "property", mortgage: "property", transport: "transport", loan: "loan" };
function missedPaymentsOn(cls, user, username, dayKey) {
  if (!cls || !user || !username || !dayKey) return [];
  const joined = Number(user.joinedAt) || 0;
  if (joined && nzDateKey(new Date(joined)) >= dayKey) return [];
  const asOf = new Date(nzTimeToMs(dayKey, 12 * 60));
  const view = budgetWeekItems(cls, user, username, undefined, asOf);
  const off = cls.moduleOff || {};
  const out = [];
  view.items.forEach(i => {
    if (i.dir !== "out" || typeof i.key !== "string") return;
    let kind = "", label = "";
    if (i.key.startsWith("rent-") && i.dayKey === dayKey && i.status === "today") { kind = "rent"; label = "Rent"; }
    else if (i.key === "transport" && i.dayKey === dayKey && i.status === "today") { kind = "transport"; label = "Transport"; }
    else if (i.key.startsWith("auto-") && i.dayKey === dayKey && i.status === "today") { kind = "auto"; label = String(i.label || "Automatic payment"); }
    else if (i.key.startsWith("loan-") && i.dayKey === dayKey && i.status === "today") { kind = "loan"; label = "Loan repayment"; }
    else if (i.key.startsWith("mortgage-") && dayKey === view.weekEndKey && (i.status === "overdue" || i.status === "today")) { kind = "mortgage"; label = "Mortgage"; }
    if (!kind || off[MISSED_PAY_MODULE[kind]]) return;
    out.push({ kind, label });
  });
  return out;
}
function budgetWeekItems(cls, user, username, records, asOf) {
  // asOf (a Date) is only for looking back at an earlier day; everything else uses the present moment.
  const items = [];
  const weekKey = isoWeekKey(asOf);
  const weekStartKey = budgetWeekStartKey(asOf);
  const weekEndKey = dateKeyPlusDays(weekStartKey, 6);
  const todayKey = nzDateKey(asOf);
  const inWeek = k => !!k && k >= weekStartKey && k <= weekEndKey;
  const dayOf = dayName => {
    const idx = budgetDayIndex(dayName || "Fri");
    return dateKeyPlusDays(weekStartKey, idx < 0 ? 4 : idx);
  };
  const dayWord = budgetDayWord;
  const me = Object.assign({}, user, { username });
  const automations = budgetAutomations(cls);

  /* ---- Money coming in ---- */
  const job = user.jobId ? (cls.jobs || []).find(j => j.id === user.jobId) : null;
  const paidSlips = (user.payslips || []).filter(p => p && inWeek(p.dateKey) && p.dateKey <= todayKey);
  if (job && cls.payDay) {
    const att = wageAttendance(cls, user);
    const credit = wageCreditEstimate(cls, user, att);
    const dayKey = dayOf(cls.payDay);
    const paid = user.lastWagePaid === dayKey || paidSlips.some(p => p.dateKey === dayKey);
    const status = budgetStatus(dayKey, todayKey, paid);
    const approved = isJobTaskApprovedThisWeek(user, cls);
    // Once this week's pay has gone in, use its payslip — exactly what was
    // paid — rather than a fresh estimate (they may have changed their
    // KiwiSaver rate, or been promoted, since).
    const slip = paidSlips.find(p => p.dateKey === dayKey);
    const pay = slip
      ? { net: slip.net, tax: budgetRound((slip.tax || 0) - (slip.taxRefund || 0)), tier: slip.tier || credit.tierLabel, kiwi: slip.kiwi, studentLoan: slip.studentLoan }
      : { net: credit.net, tax: credit.taxAmount, tier: credit.tierLabel, kiwi: credit.kiwi, studentLoan: credit.studentLoan.amount };
    const k = pay.kiwi;
    const off = [pay.tax > 0 ? `${fmtMoney(pay.tax)} tax` : "", k && k.you > 0 ? `${fmtMoney(k.you)} KiwiSaver` : "",
      pay.studentLoan > 0 ? `${fmtMoney(pay.studentLoan)} student loan` : ""].filter(Boolean).join(", ");
    const ksLine = (kk, gross) => kk ? { rate: kk.rate, paused: !!kk.paused, you: kk.you || 0, employerNet: kk.employerNet || 0, govt: kk.govt || 0, gross: Number(gross) || 0 } : null;
    if (pay.net > 0 || (k && k.you > 0)) {
      items.push({
        key: "wage", dir: "in", icon: "briefcase", label: "Wages: " + pay.tier, amount: pay.net, dayKey, status, conditional: !approved && !paid,
        // KiwiSaver from this week's pay (already left out of `amount`), and
        // from their next pay with the choices they have now.
        kiwi: ksLine(k, slip ? slip.gross : credit.gross),
        kiwiNext: ksLine(credit.kiwi, credit.gross),
        note: status === "done" ? "Paid" + (off ? ` (${off} taken off)` : "")
          : status === "missed" ? (att ? "Not paid this week. No days were logged" : "Not paid this week. Your job task wasn't approved by pay day")
          : (att && att.expected > 0 ? `Pay day. Paid automatically: ${att.done} of ${att.expected} logged so far = ${att.done}/${att.expected} of your wage`
             : att ? "Pay day. No check-in is due this cycle, so paid in full"
             : approved ? "Pay day" : "Pay day, only once your teacher approves this week's job task")
            + (off ? ` (${off} already taken off)` : "")
      });
    }
  }
  const weeklyAllowance = getLifeAllowanceByFrequency(user, "weekly");
  if (weeklyAllowance > 0 && cls.payDay) {
    const dayKey = dayOf(cls.payDay);
    const status = budgetStatus(dayKey, todayKey, user.lastLifeAllowanceWeeklyPaid === dayKey);
    items.push({ key: "allowance-weekly", dir: "in", icon: "trophy", label: "Life event allowance", amount: weeklyAllowance, dayKey, status,
      note: status === "done" ? "Paid" : status === "missed" ? "Not paid this week" : "Paid on pay day" });
  }
  const dailyAllowance = getLifeAllowanceByFrequency(user, "daily");
  if (dailyAllowance > 0) {
    for (let d = 0; d < 7; d++) {
      const dayKey = dateKeyPlusDays(weekStartKey, d);
      items.push({ key: "allowance-daily-" + dayKey, dir: "in", icon: "trophy", label: "Daily life event allowance", amount: dailyAllowance, dayKey,
        status: budgetStatus(dayKey, todayKey, user.lastLifeAllowanceDailyPaid === dayKey), note: "Paid on a visit that day; missed days are not back-paid" });
    }
  }
  (cls.properties || []).forEach(p => {
    if (p.owner !== username) return;
    if (p.occupancy === "rented" && p.rentPerWeek > 0) {
      const dayKey = dayOf(p.rentDay);
      const status = budgetStatus(dayKey, todayKey, p.rentLastWeekPaid === weekKey);
      items.push({ key: "rent-in-" + p.id, dir: "in", icon: "house", label: "Rent from " + p.name, amount: budgetRound(p.rentPerWeek), dayKey, status,
        note: status === "done" ? "Paid" : status === "missed" ? "Not paid this week" : "Paid to you automatically" });
    }
    if (p.sublet && p.sublet.tenant && p.sublet.price > 0) {
      const dayKey = dayOf(p.rentDay);
      const free = p.sublet.leaseStartWeekKey === weekKey;
      const status = free ? "free" : budgetStatus(dayKey, todayKey, p.sublet.rentLastWeekPaid === weekKey);
      items.push({ key: "sublet-in-" + p.id, dir: "in", icon: "house", label: "Rent from your tenant: " + p.name, amount: budgetRound(p.sublet.price), dayKey, status, conditional: true,
        note: free ? "Their first week is free" : status === "done" ? "Paid" : status === "missed" ? "Your tenant didn't pay this week" : "Your tenant pays this on " + dayWord(dayKey) });
    }
  });
  automations.forEach(a => {
    if (!a.active && !a.lastRun) return;
    if (a.type === "savings-transfer" || a.studentUser === username) return;
    const fromTeacher = a.studentUser === cls.teacher;
    if (a.toUser !== username && !(a.toUser === AUTOPAY_ALL_STUDENTS && fromTeacher)) return;
    const when = budgetAutoThisWeek(a, weekStartKey);
    if (!when || !(Number(a.amount) > 0)) return;
    const status = budgetStatus(when.dayKey, todayKey, when.done);
    items.push({ key: "auto-in-" + a.id, dir: "in", icon: "repeat", label: a.note || "Automatic payment", amount: budgetRound(a.amount), dayKey: when.dayKey, status, conditional: !fromTeacher,
      note: (fromTeacher ? "From your teacher" : "From a classmate (if they have the money)") + (status === "missed" ? ". Didn't arrive this week" : "") });
  });

  /* ---- Bills ---- */
  const contribution = homeContributionOf(cls, username);
  const friday = dayOf("Fri");
  const housingStart = Math.max(Number(user.joinedAt) || 0, Number(cls.createdAt) || 0);
  if (contribution > 0 && (!housingStart || nzDateKey(new Date(housingStart)) <= friday)) {
    const paid = user.homeContributionLastPaid === friday;
    items.push({ key: "home-contribution", dir: "out", icon: "house", label: "Living at home contribution",
      amount: contribution, dayKey: friday, status: !paid && friday < todayKey ? "overdue" : budgetStatus(friday, todayKey, paid),
      where: "Property", note: paid ? "Paid" : "Charged automatically from Friday through Sunday when you visit and have enough cash" });
  }
  (cls.properties || []).forEach(p => {
    if (p.owner !== username || !p.mortgage || !(p.mortgage.weeksLeft > 0)) return;
    const forced = cls.mortgageForceDueWeek === weekKey;
    const done = p.mortgage.lastWeekPaid === weekKey;
    const free = p.mortgage.purchaseWeekKey === weekKey;
    const dueKey = dayOf(cls.mortgageDay);
    const dayKey = !done && (forced || dueKey < todayKey) ? todayKey : dueKey;
    const status = free ? "free" : !done && dueKey < todayKey ? "overdue" : budgetStatus(dayKey, todayKey, done);
    items.push({ key: "mortgage-" + p.id, dir: "out", icon: "house", label: "Mortgage: " + p.name, amount: mortgageWeekAmount(p.mortgage).total, dayKey, status,
      where: "Property", cardable: false /* mortgages are cash-only */,
      note: free ? "The week you bought it is free" : status === "done" ? "Paid"
        : status === "overdue" ? "Still payable on the Property page until Sunday"
        : (forced ? "Your teacher has made it due now" : "Pay on the Property page, from the due day until Sunday") });
    // A floating-rate bill can change from week to week — say so on any unpaid bill.
    if (isVariableMortgage(p.mortgage) && !free && status !== "done") {
      items[items.length - 1].note += `. Variable rate (${p.mortgage.interestRate}%/wk), so it can change if the rate moves`;
    }
  });
  const tenancies = [];
  (cls.properties || []).forEach(p => {
    if (p.sublet && p.sublet.tenant === username) tenancies.push({ id: p.id, name: p.name, amount: p.sublet.price, rentDay: p.rentDay, start: p.sublet.leaseStartWeekKey, paid: p.sublet.rentLastWeekPaid, npc: false });
  });
  (cls.npcProperties || []).forEach(u => {
    if (u.tenant === username) tenancies.push({ id: u.id, name: u.name, amount: u.rentPerWeek, rentDay: u.rentDay, start: u.leaseStartWeekKey, paid: u.rentLastWeekPaid, npc: true });
  });
  tenancies.forEach(r => {
    if (!(r.amount > 0)) return;
    const dayKey = dayOf(r.rentDay);
    const free = r.start === weekKey;
    const status = free ? "free" : budgetStatus(dayKey, todayKey, r.paid === weekKey);
    items.push({ key: "rent-" + r.id, dir: "out", icon: "house", label: "Rent: " + r.name, amount: budgetRound(r.amount), dayKey, status, where: "Property", cardable: !!r.npc, // rent to a classmate can't go on a card
      note: free ? "The week you moved in is free" : status === "done" ? "Paid"
        : status === "missed" ? "Missed. Rent can only be paid on its day" : "You pay it on the Property page" });
  });
  const transport = transportWeeklyAmount(cls, me);
  if (transport.total > 0) {
    const dayKey = dayOf(cls.transportDay);
    const status = budgetStatus(dayKey, todayKey, user.transportLastWeekPaid === weekKey);
    items.push({ key: "transport", dir: "out", icon: "car", label: "Transport", amount: transport.total, dayKey, status, where: "Transport", cardable: true,
      note: status === "done" ? "Paid" : status === "missed" ? "Missed. It can only be paid on its day" : "You pay it on the Transport page" });
  }
  (user.loans || []).forEach(l => {
    if (l.status !== "active" || !l.dueDate || l.dueDate > weekEndKey || !(l.owed > 0)) return;
    const overdue = l.dueDate < todayKey;
    items.push({ key: "loan-" + l.id, dir: "out", icon: "loan", label: "Loan to repay", amount: budgetRound(l.owed),
      dayKey: overdue ? todayKey : l.dueDate, status: overdue ? "overdue" : budgetStatus(l.dueDate, todayKey, false), where: "Loans",
      note: overdue ? "Overdue. Repay it on the Loans page" : "Due " + (l.dueDate === todayKey ? "today" : dayWord(l.dueDate)) + ". Repay it on the Loans page" });
  });
  automations.forEach(a => {
    if (a.studentUser !== username || a.type === "savings-transfer") return;
    const when = budgetAutoThisWeek(a, weekStartKey);
    if (!when || !(Number(a.amount) > 0)) return;
    const status = budgetStatus(when.dayKey, todayKey, when.done);
    const autoCard = autoSource(a) === "card" && a.toUser === cls.teacher && cardIsActive(user);
    const srcId = autoSource(a), sourceOther = srcId !== "cash" && srcId !== "card" && acctSrcToLogical(srcId) !== acctMainId(user);
    const viaAcct = !autoCard && sourceOther ? acctSrcName(cls, user, srcId) : "";
    items.push({ key: "auto-" + a.id, dir: "out", icon: "repeat", label: a.note || "Automatic payment", amount: budgetRound(a.amount), dayKey: when.dayKey, status,
      viaCard: autoSource(a) === "card" && a.toUser === cls.teacher, fromOther: sourceOther, sourceId: srcId,
      note: status === "done" ? "Paid" : status === "missed" ? (autoCard ? "Didn't go out, not enough room on your credit card" : viaAcct ? `Didn't go out, not enough in your ${viaAcct}` : "Didn't go out, not enough cash on the day")
        : "Goes out by itself" + (a.toUser === cls.teacher ? ", to your teacher" : "") + (autoCard ? ", on your credit card" : viaAcct ? `, from your ${viaAcct}` : "") });
  });

  /* ---- Automatic saving (not bills: it's their own money, moved) ---- */
  const insurance = budgetInsuranceInfo(cls, user, username);
  if (insurance.gap > 0) {
    const dueKey = dayOf(cls.insuranceDay);
    items.push({ key: "insurance-gap", dir: "out", icon: "shield", label: "Insurance payment still to arrange", amount: insurance.gap,
      dayKey: dueKey < todayKey ? todayKey : dueKey, status: dueKey < todayKey ? "overdue" : budgetStatus(dueKey, todayKey, false),
      note: "Reserved for the weekly premium not covered by your automatic payments to your teacher. Set it up on the Bank page" });
  }
  automations.forEach(a => {
    if (a.studentUser !== username || a.type !== "savings-transfer") return;
    const when = budgetAutoThisWeek(a, weekStartKey);
    if (!when || !(Number(a.amount) > 0)) return;
    const status = budgetStatus(when.dayKey, todayKey, when.done);
    const ends = autoEnds(a);
    const mainL = acctMainId(user); // the account payments come out of
    const internal = ends.from !== mainL && ends.to !== mainL;
    const toSavings = ends.from === mainL;
    const other = toSavings ? ends.to : ends.from, otherName = other === "savings" ? "savings" : acctNameOf(cls, user, other) || "closed account";
    items.push({ key: "save-" + a.id, dir: internal ? "move" : toSavings ? "save" : "unsave", icon: "piggy",
      label: internal ? `${acctNameOf(cls, user, ends.from)} → ${acctNameOf(cls, user, ends.to)}` : toSavings ? `Automatic transfer to ${otherName}` : `Automatic transfer from ${otherName}`, amount: budgetRound(a.amount), dayKey: when.dayKey, status,
      fromAccount: ends.from, toAccount: ends.to,
      note: status === "done" ? "Done" : status === "missed" ? "Didn't happen, not enough money on the day" : "Happens by itself" });
  });

  (user.termDeposits || []).filter(d => d.matureDate && d.matureDate <= weekEndKey).forEach(d => {
    const terms = termDepositPlanFor(d, cls);
    const payout = termDepositPayout(d, terms);
    if (!Number.isSafeInteger(Math.round(payout * 100)) || payout < 0) return;
    const name = terms?.name || "Term deposit";
    const dayKey = d.matureDate < todayKey ? todayKey : d.matureDate;
    const status = budgetStatus(dayKey, todayKey, false);
    items.push({ key: "deposit-return-" + d.id, dir: "unsave", icon: "sprout", label: "Term deposit returned: " + name,
      amount: budgetRound(d.amount), dayKey, status, liquidReturn: true, note: "Your principal returning, not new income" });
    const interest = budgetRound(payout - d.amount);
    if (interest > 0) items.push({ key: "deposit-interest-" + d.id, dir: "in", icon: "sprout", label: "Term deposit interest: " + name,
      amount: interest, dayKey, status, note: "Interest when the deposit matures" });
  });

  for (const event of cls.bigEventLog || []) {
    if (event.studentUser !== username || event.status !== "pending" || !(event.cost > 0)) continue;
    items.push({ key: "big-event-" + event.id, dir: "out", icon: "bolt", label: event.name || "Big event",
      amount: budgetRound(event.cost), dayKey: todayKey, status: "today", cashReserveOnly: true,
      note: "Full cost reserved until you choose how to handle this event. The actual cost appears after you decide." });
  }
  const heldCards = cardsActive(user);
  for (const card of heldCards) {
    const primary = card === user.creditCard;
    const suffix = primary ? "" : "-" + card.planId;
    const plan = cardPlanById(cls, card.planId);
    const name = heldCards.length > 1 && plan ? plan.name + " card" : "Credit card";
    const due = card.stmt && card.stmt.dueKey;
    const owe = cardStmtRemaining(card);
    if (due && due <= weekEndKey && owe > 0) {
      const overdue = cardMinimumOverdue(card, todayKey);
      items.push({ key: "card-stmt" + suffix, dir: "out", repay: true, icon: "creditcard", label: name + " statement",
        amount: owe, primaryStatement: primary, dayKey: due < todayKey ? todayKey : due,
        status: overdue ? "overdue" : due < todayKey ? "today" : budgetStatus(due, todayKey, false),
        where: "Bank", note: overdue ? `Minimum overdue: ${fmtMoney(cardMinimumRemaining(card.stmt))}. The amount shown is the full balance.`
          : "Full statement balance. Pay on the Bank page." });
    }
    budgetAddCardForecast(cls, card, primary, suffix, name, items, todayKey, weekEndKey);
  }
  budgetReconcileItems(cls, user, username, items, weekStartKey, records);
  return { items, weekKey, weekStartKey, weekEndKey, todayKey };
}

// A short interest-free period can make a statement that has NOT closed yet
// payable this very week. Reserve it too, using the real statement calculator.
function budgetAddCardForecast(cls, held, primary, suffix, name, items, todayKey, weekEndKey) {
  const plan = cardPlanById(cls, held.planId), closeKey = held.nextCloseKey;
  if (!plan || !closeKey || closeKey < todayKey || closeKey > weekEndKey) return;
  const dueKey = dateKeyPlusDays(closeKey, plan.freeDays || 0);
  const card = JSON.parse(JSON.stringify(held));
  const projected = { creditCard: card, balance: 0 };
  // This week's existing statement is already reserved separately. Model it
  // paid on time, so its principal is not included a second time at closing.
  if (card.stmt && card.stmt.dueKey <= closeKey) {
    const paid = cardStmtRemaining(card);
    card.balance = cardRound(Math.max(0, card.balance - paid));
    card.stmt.paid = cardRound((card.stmt.paid || 0) + paid);
  }
  items.filter(i => primary && i.viaCard && ["today", "upcoming"].includes(i.status) && i.dayKey <= closeKey)
    .sort((a, b) => a.dayKey.localeCompare(b.dayKey)).forEach(i => {
      // Do not assume paying the old statement frees room before an autopay.
      // Its funding check below still uses the card's available credit now.
      if (i.amount <= cardAvailable(card, plan) + 0.005) cardChargeInTxn(projected, cls, i.amount);
    });
  const logs = [];
  cardCloseStatement(projected, card, Object.assign({}, plan, { vouchers: [] }), closeKey, logs);
  if (card.stmt.amount > 0 && dueKey <= weekEndKey) items.push({ key: "card-next-stmt" + suffix, dir: "out", repay: true, icon: "creditcard", label: name + " next statement (estimate)",
    amount: card.stmt.amount, dayKey: dueKey, status: budgetStatus(dueKey, todayKey, false), where: "Bank",
    note: "Closes this week and is also due this week. Includes current unbilled spending, scheduled card payments, fees and cashback; assumes the existing statement is paid on time" });
  logs.filter(t => t.type === "card-fee" || t.type === "card-interest").forEach((t, n) => {
    items.push({ key: "card-projected-fee-" + n + suffix, dir: "out", icon: "creditcard", label: t.note, amount: t.amount,
      dayKey: closeKey, status: budgetStatus(closeKey, todayKey, false), chargedToCard: true, note: "Expected when the statement closes. Cash is due on the statement payment date." });
  });
}

// Paid amounts are history, not estimates at today's settings. Replace matching
// paid rows with ledger amounts, and keep payments for assets/jobs since removed.
function budgetReconcileItems(cls, user, username, items, startKey, records = budgetTransactions(cls, username, startKey)) {
  const used = new Set();
  const groupOf = i => i.key === "wage" ? "wage" : i.key.startsWith("allowance-weekly") ? "weekly"
    : i.key.startsWith("allowance-daily") ? "daily" : i.key.startsWith("mortgage-") ? "mortgage"
    : i.key.startsWith("rent-in-") ? "rent-in" : i.key.startsWith("sublet-in-") ? "sublet-in"
    : i.key.startsWith("rent-") ? "rent-out" : i.key === "transport" ? "transport"
    : i.key === "home-contribution" ? "home-contribution"
    : i.key.startsWith("auto-in-") ? "auto-in" : i.key.startsWith("auto-") ? "auto-out" : "";
  const groups = new Map();
  records.forEach(t => {
    let group;
    switch (t.type) {
      case "wage": group = "wage"; break;
      case "life-allowance": group = /daily/.test(t.note || "") ? "daily" : "weekly"; break;
      case "mortgage": group = "mortgage"; break;
      case "property-rent": group = "rent-in"; break;
      case "property-rent-receive": group = "sublet-in"; break;
      case "property-rent-pay": group = "rent-out"; break;
      case "home-contribution": group = "home-contribution"; break;
      case "transport-expense": group = "transport"; break;
      case "card-purchase":
        if (t.scheduled && t.cat === "Housing") group = "rent-out";
        else if (t.scheduled || /^Weekly transport expenses/.test(t.note || "")) group = "transport";
        break;
      case "automation": group = t.to === username ? "auto-in" : "auto-out"; break;
      case "card-interest": case "card-fee": group = "card-cost"; break;
      case "loan-repayment": group = "loan-paid"; break;
      case "card-payment": group = "card-paid"; break;
    }
    if (!group || !(Number(t.amount) > 0)) return;
    if (!groups.has(group)) groups.set(group, []);
    groups.get(group).push(t);
  });
  groups.forEach((txns, group) => {
    const old = items.filter(i => groupOf(i) === group);
    txns.forEach((t, n) => {
      const dayKey = nzDateKey(new Date(Number(t.ts)));
      const candidates = old.filter(i => !used.has(i));
      let match;
      if (group.startsWith("auto-")) {
        match = candidates.find(i => String(t.id || "").startsWith(i.key.replace("auto-in-", "auto-") + "-" + dayKey));
      } else if (group === "mortgage" || group.includes("rent")) {
        const name = (t.note || "").split(": ").slice(1).join(": ").replace(/\. Paid off!$/, "").replace(/ \(credit card\)$/, "").replace(/ \(school rental\)$/, "");
        match = candidates.find(i => (i.label.split(": ").slice(1).join(": ") || i.label.replace("Rent from ", "")) === name);
      } else if (group === "transport" || group === "home-contribution") {
        match = candidates[0]; // one charge per week, even when split between cash and card
      } else {
        match = candidates.find(i => i.dayKey === dayKey);
      }
      if (!match) match = candidates.find(i => i.status === "done" && i.dayKey === dayKey);
      if (match) used.add(match);
      const incoming = ["wage", "weekly", "daily", "rent-in", "sublet-in", "auto-in"].includes(group);
      const slip = group === "wage" ? (user.payslips || []).find(p => p && p.dateKey === dayKey) : null;
      // Multiple ledger legs (cash + card) are separate amounts and sum exactly once.
      items.push(Object.assign({}, match || {}, { key: "recorded-" + group + "-" + (t.id || n), dir: incoming ? "in" : "out",
        icon: match ? match.icon : incoming ? "coin" : "repeat", label: match ? match.label : t.note || t.type,
        amount: budgetRound(t.amount), dayKey, status: "done", repay: group === "card-paid", note: "Recorded payment",
        kiwi: slip ? slip.kiwi : t.kiwi || (match ? match.kiwi : null) }));
    });
  });
  for (let n = items.length - 1; n >= 0; n--) if (used.has(items[n])) items.splice(n, 1);
  // The payment stamp also gets set when a teacher waives a bill. Without a
  // matching payment record, today's price is no evidence that cash moved.
  for (const item of items) {
    if (item.status !== "done" || !["mortgage", "transport", "rent-out", "sublet-in", "home-contribution"].includes(groupOf(item))) continue;
    item.status = "settled";
    item.amount = 0;
    item.note = "This week is settled. No payment amount appears in the available activity history.";
  }
  // Payslips survive the shared activity log rolling over or a job being removed.
  (user.payslips || []).filter(p => p && p.dateKey >= startKey && p.dateKey <= nzDateKey()).forEach((p, n) => {
    if (items.some(i => i.dir === "in" && (i.key === "wage" || i.key.startsWith("recorded-wage-")) && i.dayKey === p.dateKey)) return;
    items.push({ key: "payslip-" + n, dir: "in", icon: "briefcase", label: "Wages: " + (p.tier || "Job"), amount: budgetRound(p.net), dayKey: p.dateKey,
      status: "done", kiwi: p.kiwi || null, note: "From your payslip" });
  });
}

/* ---------------- What actually happened this week ----------------
   This week's transactions, sorted into what the plan cares about:
     extra     — money in that isn't part of the schedule above (side
                 hustle, bonuses, selling things, refunds, winnings...)
     purchases — spending the student chose (store, trades, vehicles,
                 property deposits, sending money, gambling buy-ins...)
     surprises — costs they didn't choose (fines, random events, big events)
     saved     — put into savings, term deposits, shares or KiwiSaver (extra
                 money, on top of what comes off their pay), minus anything
                 taken back out (so moving money in and out again isn't
                 "saving")
   Scheduled things (wages, rent, bills, automatic payments) are left out
   here — their status in the schedule already says whether they happened. */
const BUDGET_EXTRA_LABELS = {
  "side-hustle": "Side hustle", "truck-drive": "Truck driving", bonus: "Bonuses", "quiz-reward": "Quiz rewards",
  "insurance-claim": "Insurance claims", "cash-interest": "Interest", welcome: "Welcome grant",
  "store-sell": "Things you sold", "vehicle-sell": "Things you sold", "p2p-sell": "Things you sold", "property-sell": "Things you sold",
  transfer: "Money from others", event: "Random events", "big-event": "Big events", "life-grant": "Life events",
};
function budgetWeekActuals(cls, username, weekStartKey, records = budgetTransactions(cls, username, weekStartKey)) {
  const extra = {}, purchases = {}, surprises = {};
  let saved = 0, gambleIn = 0, gambleOut = 0, count = 0;
  const add = (map, label, amt) => { map[label] = budgetRound((map[label] || 0) + amt); };
  records.forEach(t => {
    const amt = budgetRound(Math.abs(Number(t.amount) || 0));
    if (["term-deposit-early", "term-deposit-mature", "stock-sell", "stock-close", "kiwisaver-out", "kiwisaver-refund", "account-close"].includes(t.type)) {
      for (const line of reportClassifications(t, username)) {
        if (line.bucket === "saved") saved += line.amount;
        if (line.bucket === "income") add(extra, line.category, line.amount);
        if (line.bucket === "spent") add(surprises, line.category, line.amount);
      }
      count++;
      return;
    }
    if (!amt) return;
    const neg = Number(t.amount) < 0;
    const out = t.from === username;
    count++;
    switch (t.type) {
      case "interest": add(extra, "Account interest", amt); break;
      case "stock-dividend": add(extra, "Dividends", amt); break;
      case "insurance-claim": if (neg) add(surprises, "Insurance shortfall", amt); else add(extra, "Insurance claims", amt); break;
      case "side-hustle": case "truck-drive": case "bonus": case "quiz-reward":
      case "cash-interest": case "welcome": case "store-sell": case "vehicle-sell": case "p2p-sell":
        add(extra, BUDGET_EXTRA_LABELS[t.type], amt); break;
      case "property-sell":
        // A sale that left them owing (big mortgage) is money out.
        if (neg) add(purchases, "Housing", amt); else add(extra, BUDGET_EXTRA_LABELS[t.type], amt);
        break;
      case "transfer":
        if (out) add(purchases, "Money you sent", amt); else if (t.to === username) add(extra, BUDGET_EXTRA_LABELS.transfer, amt);
        break;
      case "event": case "life-grant":
        if (neg) add(surprises, BUDGET_EXTRA_LABELS[t.type], amt); else add(extra, BUDGET_EXTRA_LABELS[t.type], amt);
        break;
      case "big-event":
        if (out) add(surprises, "Big events", amt); else if (t.to === username) add(extra, "Big events", amt);
        break;
      case "fine": add(surprises, "Fines", amt); break;
      case "store-buy": add(purchases, "Store", amt); break;
      case "card-purchase":
        // The weekly transport bill is already a scheduled bill in the week's plan.
        if (t.scheduled || /^Weekly transport expenses/.test(t.note || "")) break;
        add(t.surprise ? surprises : purchases, (t.cat || "Store") + " (card)", amt); break;
      case "account-fee": add(surprises, t.feeKind === "overdraft" || /^Overdraft fee:/.test(t.note || "") ? "Overdraft fees" : "Bank fees", amt); break;
      case "overdraft-interest": add(surprises, "Overdraft interest", amt); break;
      case "card-cashback": {
        const cash = t.cashAmount == null ? amt : budgetRound(t.cashAmount);
        if (cash > 0) add(extra, "Card cashback", cash);
        break;
      }
      case "p2p-buy": add(purchases, "Trade Centre", amt); break;
      case "vehicle-buy": case "truck-licence-buy": add(purchases, "Transport", amt); break;
      case "property-buy": add(purchases, "Housing", amt); break;
      // Extra repayments on a variable mortgage: optional money out, unlike the weekly payment (a scheduled bill, not counted here).
      case "mortgage-extra": add(purchases, "Extra mortgage repayments", amt); break;
      case "property-occupancy": if (out) add(purchases, "Moving house", amt); break;
      case "insurance-signup-fee": add(purchases, "Insurance sign-up", amt); break;
      // Bets happen inside the gambling account — what counts for cash is
      // what went in and what came back out.
      case "gambling-buyin": gambleIn += amt; break;
      case "gambling-cashout": gambleOut += amt; break;
      case "savings-deposit": case "term-deposit-open": case "stock-buy": case "kiwisaver-in": saved += amt; break;
      case "savings-withdraw": saved -= amt; break;
      default: count--; // scheduled (wages, rent, bills...) or not money at all
    }
  });
  const gambleNet = budgetRound(gambleIn - gambleOut);
  if (gambleNet > 0) add(purchases, "Gambling", gambleNet);
  else if (gambleNet < 0) add(extra, "Gambling", -gambleNet);
  const sum = map => budgetRound(Object.values(map).reduce((s, v) => s + v, 0));
  const list = map => Object.entries(map).map(([label, amount]) => ({ label, amount })).sort((a, b) => b.amount - a.amount);
  return {
    extra: list(extra), extraTotal: sum(extra),
    purchases: list(purchases), purchasesTotal: sum(purchases),
    surprises: list(surprises), surprisesTotal: sum(surprises),
    saved: budgetRound(saved), count
  };
}

/* ---------------- The saved plan ----------------
   Just how much the student means to save each week. It keeps applying
   every week until they change it. Plans saved by the old three-box
   version of this tool carry over using their Savings box. */
function normalizeBudgetPlan(raw) {
  if (!raw) return { hasPlan: false, saveAmount: 0, updatedAt: null };
  let save = Number(raw.saveAmount);
  if ((raw.saveAmount === undefined || raw.saveAmount === null || raw.saveAmount === "") && raw.allocations) save = Number(raw.allocations.savings);
  if ((raw.saveAmount === null || raw.saveAmount === "") && !raw.allocations) save = NaN;
  if (!Number.isFinite(save) || save < 0) return { hasPlan: false, saveAmount: 0, updatedAt: null };
  return { hasPlan: true, saveAmount: budgetRound(save), updatedAt: raw.updatedAt || null };
}

/* ---------------- Editing the day-by-day list ----------------
   A student can take regular items out of their week and add their own (pocket money, a
   lunch budget, a planned saving...). Edits are saved either for THIS WEEK ONLY or for this
   week AND FUTURE weeks, and the totals, the "how this week is going" rows and safe-to-spend
   all follow the edited list. Nothing here moves money: a bill that is taken out of the plan
   still counts towards safe spending until it is paid.

   Stored on user.budget.edits (so it travels with the existing `budget` field):
     { rule:  { from: "<Monday>", removed: [item keys], added: [custom items] } | null,   // this and future weeks
       weeks: { "<Monday>": { removed: [...], added: [...] } } }                          // one week only
   A custom item is { id, label, amount, dir: "in" | "out" | "save", day: 0-6 (Monday = 0) }.
   For a week, its own saved entry wins; otherwise the "this and future" rule applies from the
   week it was saved; otherwise the list is automatic. Each saved entry is the WHOLE edited
   state for the weeks it covers, so saving again replaces it. */
const BUDGET_MAX_CUSTOM = 25, BUDGET_MAX_LABEL = 40, BUDGET_MAX_ITEM = 1000000;
function budgetEditsFor(raw, weekStartKey) {
  const e = raw && raw.edits;
  if (!e) return null;
  const w = e.weeks && e.weeks[weekStartKey];
  if (w) return { ...w, source: "week", removed: w.removed || [], added: w.added || [] };
  if (e.rule && e.rule.from <= weekStartKey) return { ...e.rule, source: "rule", removed: e.rule.removed || [], added: e.rule.added || [] };
  return null;
}
function budgetCustomItem(c, weekStartKey, todayKey) {
  const dayKey = dateKeyPlusDays(weekStartKey, Math.min(6, Math.max(0, Number(c.day) || 0)));
  // Personal items are assumed on their chosen date and never post a bank transaction.
  const status = dayKey <= todayKey ? "done" : "upcoming";
  return { key: "custom-" + c.id, custom: true, customId: c.id, category: c.category || budgetCategory(c), dir: c.dir, icon: c.dir === "in" ? "coin" : c.dir === "save" ? "piggy" : "cart",
    label: c.label, amount: budgetRound(c.amount), dayKey, status, conditional: c.dir === "in",
    note: status === "done" ? "Assumed on the date you chose. No bank transaction is created." : "Personal estimate. Counts on the date you chose." };
}
const BUD_CATEGORIES = { need: "Need", want: "Want", savings: "Savings", income: "Income", move: "Transfer", unsave: "Savings withdrawal" };
function budgetCategory(i) { return i.category || ({ in: "income", out: "need", save: "savings", move: "move", unsave: "unsave" })[i.dir]; }
function budgetCategoryDir(c) { return ({ need: "out", want: "out", savings: "save", income: "in", move: "move", unsave: "unsave" })[c]; }
// A recurring allowance keeps its identity when next week's calendar dates change.
function budgetBoardKey(i) {
  const m = /^allowance-daily-(\d{4}-\d{2}-\d{2})$/.exec(i.key);
  return m ? "allowance-weekday-" + new Date(dateKeyToUTC(m[1])).getUTCDay() : i.key;
}
function budgetBoardItems(base, draft, week, today) {
  const rm = new Set(draft.removed), overrides = new Map((draft.changes || []).map(p => [p.key, p]));
  const rank = new Map((draft.order || []).map((key, n) => [key, n]));
  return base.filter(i => !rm.has(i.key)).map(i => {
    const p = overrides.get(budgetBoardKey(i));
    if (!p) return i;
    const category = p.category || budgetCategory(i), dir = budgetCategoryDir(category);
    const dayKey = p.day == null ? i.dayKey : dateKeyPlusDays(week, p.day);
    const status = p.day == null || dayKey === i.dayKey || i.status === "done" ? i.status
      : dayKey < today ? "missed" : dayKey === today ? "today" : "upcoming";
    return { ...i, amount: p.amount ?? i.amount, category, dir, dayKey, status, adjusted: true,
      repay: dir === i.dir && i.repay, cashReserveOnly: dir === i.dir && i.cashReserveOnly,
      note: "Your plan estimate. Bank amounts and payment dates stay the same." };
  }).concat(draft.added.map(c => budgetCustomItem(c, week, today))).sort((a,b) =>
    (rank.get(budgetBoardKey(a)) ?? Infinity) - (rank.get(budgetBoardKey(b)) ?? Infinity) ||
    ["in","unsave","out","save","move"].indexOf(a.dir) - ["in","unsave","out","save","move"].indexOf(b.dir));
}
// Applies the student's saved edits to the week's automatic list (changes sched.items) and says what was changed.
function budgetApplyEdits(user, sched) {
  const base = sched.items.slice();
  const eff = budgetEditsFor(user.budget, sched.weekStartKey);
  if (!eff) return { baseItems: base, removedItems: [], removedKeys: [], customAdded: [], editSource: "auto" };
  const removed = eff.removed.map(key => {
    const daily = /^allowance-daily-(\d{4}-\d{2}-\d{2})$/.exec(key);
    if (!daily || eff.source !== "rule") return key;
    const day = (new Date(dateKeyToUTC(daily[1])).getUTCDay() + 6) % 7;
    return "allowance-daily-" + dateKeyPlusDays(sched.weekStartKey, day);
  });
  const rm = new Set(removed);
  sched.items = budgetBoardItems(base, { ...eff, removed }, sched.weekStartKey, sched.todayKey);
  return { baseItems: base, removedItems: base.filter(i => rm.has(i.key)), removedKeys: removed, customAdded: eff.added.map(c => Object.assign({}, c)), editSource: eff.source };
}
function budgetCleanDraft(draft) {
  const removed = Array.from(new Set((draft && draft.removed || []).map(String)));
  const added = ((draft && draft.added) || []).map(c => ({
    id: String(c.id), label: String(c.label || "").trim(), amount: budgetRound(c.amount),
    dir: c.dir === "in" || c.dir === "save" ? c.dir : "out", ...(c.category === "want" && c.dir === "out" ? { category: "want" } : {}), day: Math.floor(Number(c.day))
  }));
  const changes = (draft?.changes || []).map(p => ({ key: String(p.key),
    ...(p.amount == null ? {} : { amount: budgetRound(p.amount) }),
    ...(p.category ? { category: p.category } : {}), ...(p.day == null ? {} : { day: p.day }) }));
  const order = Array.from(new Set(draft?.order || []));
  return { removed, added, ...(changes.length ? { changes } : {}), ...(order.length ? { order } : {}) };
}
// Everything that stops a set of edits being saved, each one specific, plus notes that don't block it.
// `view` is buildBudgetView's result (it carries the automatic list), `draft` the edited state, `scope` "week" | "future".
function budgetValidateEdits(view, user, draft, scope) {
  const errors = [], notes = [];
  const d = budgetCleanDraft(draft);
  if (d.changes?.some(p => (p.amount != null && !(p.amount >= 0 && p.amount <= BUDGET_MAX_ITEM)) ||
    (p.category && !Object.hasOwn(BUD_CATEGORIES, p.category)) || (p.day != null && !(Number.isInteger(p.day) && p.day >= 0 && p.day <= 6))))
    errors.push("Choose a valid amount, category and day.");
  const prevRemoved = new Set(view.removedKeys || []);
  const dirWord = x => x === "in" ? "money in" : x === "save" ? "saving" : "bill or spending";
  // 1. Taking out regular items
  d.removed.forEach(key => {
    const it = (view.baseItems || []).find(i => i.key === key);
    if (!it || prevRemoved.has(key)) return;
    if (it.dir === "out" && ["today", "upcoming", "overdue"].includes(it.status)) {
      notes.push(`"${it.label}" still counts towards safe spending while the payment is due, even if you leave it out of your weekly plan.`);
    }
  });
  // 2. Items they added
  const seen = new Map();
  (view.baseItems || []).filter(i => !d.removed.includes(i.key)).forEach(i => {
    if (i.dayKey) seen.set(`${i.dir}|${i.label.trim().toLowerCase()}|${Math.round(daysBetweenKeys(view.weekStartKey, i.dayKey))}`, "a regular item");
  });
  if (d.added.length > BUDGET_MAX_CUSTOM) errors.push(`You have ${d.added.length} items of your own. The most is ${BUDGET_MAX_CUSTOM}. Remove ${d.added.length - BUDGET_MAX_CUSTOM} to save.`);
  d.added.forEach(c => {
    const nm = c.label ? `"${c.label}"` : "An item you added";
    if (!c.label) { errors.push("One of your items has no name. Give it a name or remove it."); return; }
    if (c.label.length > BUDGET_MAX_LABEL) errors.push(`${nm} has a name longer than ${BUDGET_MAX_LABEL} characters. Shorten it.`);
    if (!(c.amount > 0) || c.amount > BUDGET_MAX_ITEM) errors.push(`${nm} needs an amount between $0.01 and ${fmtMoney(BUDGET_MAX_ITEM)}.`);
    if (!(c.day >= 0 && c.day <= 6)) { errors.push(`${nm} needs a day of the week.`); return; }
    const k = `${c.dir}|${c.label.toLowerCase()}|${c.day}`;
    if (seen.has(k)) errors.push(`${nm} on ${budgetDayWord(dateKeyPlusDays(view.weekStartKey, c.day))} is already in your plan as ${seen.get(k)} (${dirWord(c.dir)}). Change its name, day or type, or remove one of them.`);
    else seen.set(k, "another item you added");
  });
  // 3. Saving for this week AND future weeks
  const edits = (user && user.budget && user.budget.edits) || {};
  if (scope === "future") {
    Object.keys(edits.weeks || {}).filter(k => k > view.weekStartKey).forEach(k => {
      errors.push(`The week of ${budDateLabelSafe(k)} already has its own saved changes, and they would override this. Reset that week to automatic first.`);
    });
    const own = (edits.weeks || {})[view.weekStartKey];
    if (own) {
      const oneOff = (own.added || []).filter(c => d.added.some(x => x.id === c.id)).map(c => `"${c.label}"`);
      if (oneOff.length) notes.push(`${oneOff.join(", ")} ${oneOff.length === 1 ? "was" : "were"} only for this week. Saving for this and future weeks makes ${oneOff.length === 1 ? "it" : "them"} repeat every week.`);
    }
  }
  return { errors, notes };
}
function budDateLabelSafe(key) {
  const [y, m, dd] = key.split("-").map(Number);
  return new Intl.DateTimeFormat("en-NZ", { timeZone: "UTC", day: "numeric", month: "short" }).format(new Date(Date.UTC(y, m - 1, dd)));
}
function _budgetPrune(edits, weekStartKey) {
  edits.weeks = edits.weeks || {};
  Object.keys(edits.weeks).forEach(k => { if (k < weekStartKey) delete edits.weeks[k]; }); // weeks that are over aren't shown again
  if (!Object.keys(edits.weeks).length) delete edits.weeks;
  if (!edits.rule) delete edits.rule;
  return Object.keys(edits).length ? edits : null;
}
function budgetEditSnapshot(raw, week) {
  return { week: raw?.edits?.weeks?.[week] || null, rule: raw?.edits?.rule || null };
}
function budgetSameSnapshot(a, b) {
  const canonical = v => Array.isArray(v) ? v.map(canonical) : v && typeof v === "object"
    ? Object.fromEntries(Object.keys(v).sort().map(k => [k, canonical(v[k])])) : v;
  return JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
}
async function saveBudgetEdits(username, scope, draft, weekStartKey, session) {
  const d = budgetCleanDraft(draft);
  const ref = usersCol().doc(username);
  try {
    const budget = await fdb.runTransaction(async (t) => {
      const us = await t.get(ref);
      if (!us.exists) throw new Error("NOT_FOUND");
      if (scope !== "cancel" && weekStartKey !== budgetWeekStartKey()) throw new Error("WEEK_CHANGED");
      const raw = us.data().budget || {};
      const edits = _cloneDoc(raw.edits || {});
      edits.weeks = edits.weeks || {};
      if (session) {
        if (!budgetSameSnapshot(budgetEditSnapshot(raw, weekStartKey), session.expected)) throw new Error("STALE");
        // Start each revision from the opening scope. Switching back to week-only
        // or cancelling restores the original rule, without touching the savings target.
        if (session.original.rule) edits.rule = session.original.rule; else delete edits.rule;
        if (session.original.week) edits.weeks[weekStartKey] = session.original.week; else delete edits.weeks[weekStartKey];
      }
      if (scope === "future") {
        const later = Object.keys(edits.weeks).filter(k => k > weekStartKey);
        if (later.length) throw new Error("CLASH:" + budDateLabelSafe(later[0]));
        delete edits.weeks[weekStartKey]; // the new rule covers this week too
        edits.rule = { from: weekStartKey, ...d };
      } else if (scope !== "cancel") {
        const rule = edits.rule && edits.rule.from <= weekStartKey;
        if (!d.removed.length && !d.added.length && !d.changes && !d.order && !rule) delete edits.weeks[weekStartKey];
        else edits.weeks[weekStartKey] = d;
      }
      const clean = _budgetPrune(edits, weekStartKey), next = Object.assign({}, raw);
      if (clean) next.edits = clean; else delete next.edits;
      const value = Object.keys(next).length ? next : null;
      t.update(ref, { budget: value });
      return value;
    });
    return { ok: true, budget };
  } catch (e) {
    const m = String(e.message || "");
    if (m === "WEEK_CHANGED") return { ok: false, weekChanged: true };
    if (m === "STALE") return { ok: false, conflict: true, errors: ["Your plan changed in another tab. Reopen the latest plan to continue."] };
    if (m.startsWith("CLASH:")) return { ok: false, errors: [`The week of ${m.slice(6)} already has its own saved changes, and they would override this. Reset that week to automatic first.`] };
    return { ok: false, errors: ["Your changes couldn't be saved. Check your connection and try again."] };
  }
}
// Back to the automatic list. scope "week": just this week (a "this and future" rule keeps going for other weeks).
// scope "future": this week and every week after.
async function resetBudgetEdits(username, scope, weekStartKey, expectedEdits) {
  const ref = usersCol().doc(username);
  try {
    const budget = await fdb.runTransaction(async (t) => {
      const us = await t.get(ref);
      if (!us.exists) throw new Error("NOT_FOUND");
      if (weekStartKey !== budgetWeekStartKey()) throw new Error("WEEK_CHANGED");
      const raw = us.data().budget || {};
      if (expectedEdits !== undefined && !budgetSameSnapshot(raw.edits || null, expectedEdits)) throw new Error("STALE");
      const edits = _cloneDoc(raw.edits || {});
      edits.weeks = edits.weeks || {};
      if (scope === "future") {
        edits.rule = null;
        Object.keys(edits.weeks).forEach(k => { if (k >= weekStartKey) delete edits.weeks[k]; });
      } else if (edits.rule && edits.rule.from <= weekStartKey) edits.weeks[weekStartKey] = { removed: [], added: [] }; // automatic this week, rule still runs after
      else delete edits.weeks[weekStartKey];
      const clean = _budgetPrune(edits, weekStartKey), next = Object.assign({}, raw);
      if (clean) next.edits = clean; else delete next.edits;
      const value = Object.keys(next).length ? next : null;
      t.update(ref, { budget: value });
      return value;
    });
    return { ok: true, budget };
  } catch (e) {
    if (e.message === "WEEK_CHANGED") return { ok: false, review: true, error: "A new week has started. Review this week's plan before resetting it." };
    if (e.message === "STALE") return { ok: false, review: true, error: "Your plan changed in another tab. Review the latest plan before resetting it." };
    return { ok: false, error: "Couldn't reset. Check your connection and try again." };
  }
}

const MAX_BUDGET_SAVE = 1000000;
async function saveBudget(username, saveAmount) {
  const raw = String(saveAmount === undefined || saveAmount === null ? "" : saveAmount).trim();
  const save = budgetRound(raw);
  if (raw === "" || !Number.isFinite(Number(raw)) || Number(raw) < 0) return { ok: false, error: "Enter how much you'll save each week: 0 or more." };
  if (save > MAX_BUDGET_SAVE) return { ok: false, error: `That's more than ${fmtMoney(MAX_BUDGET_SAVE)}. Try a smaller amount.` };
  // Preserve edits written by another tab when the transaction retries.
  const ref = usersCol().doc(username);
  const budget = await fdb.runTransaction(async (t) => {
    const us = await t.get(ref);
    const old = (us.exists && us.data().budget) || {};
    const next = { saveAmount: save, weekKey: isoWeekKey(), updatedAt: Date.now() };
    if (old.edits) next.edits = old.edits;
    t.update(ref, { budget: next });
    return next;
  });
  return { ok: true, budget };
}

// Clears how much they planned to save. Their day-by-day edits stay (reset those with resetBudgetEdits).
async function clearBudget(username) {
  const ref = usersCol().doc(username);
  const budget = await fdb.runTransaction(async (t) => {
    const us = await t.get(ref);
    const old = (us.exists && us.data().budget) || {};
    const next = old.edits ? { edits: old.edits } : null;
    t.update(ref, { budget: next });
    return next;
  });
  return { ok: true, budget };
}

// Project the balances in date order. Keep today’s spending limit at the lowest
// available balance, including the starting balance before any future receipts.
function budgetCashForecast(cls, user, items, week, other, card, saveTarget, saved) {
  const main = acctMainId(user), paymentIssues = [];
  const assumedOut = budgetRound(items.filter(i => i.custom && i.status === "done" && i.dir !== "in")
    .reduce((sum, i) => sum + i.amount, 0));
  let balances = Object.assign({}, user, { balance: budgetRound(budgetRound(user.balance) - assumedOut) });
  let cardRoom = card ? card.available : 0;
  let restIn = 0, restBills = 0, restReturns = 0, futureSaving = 0;
  let lowestCash = balances.balance, lowestDay = null, firstShort = null;
  let protectedReleased = 0;
  const reserved = new Map();
  const sourceFloors = new Map(other.byAccount);
  const available = () => budgetRound(balances.balance + budgetOtherMoney(cls, balances).eligible
    - overdraftBalances(balances, cls).accounts.reduce((sum, a) => sum + (a.id === main ? 0 : Math.max(0, -a.balance)), 0)
    - [...reserved.values()].reduce((a, b) => a + b, 0) - protectedReleased);
  let lowestLiquid = available();
  const pending = items.filter(i => ["today", "upcoming", "overdue"].includes(i.status));
  for (let day = week.todayKey; day <= week.weekEndKey; day = dateKeyPlusDays(day, 1)) {
    const rows = pending.filter(i => i.dayKey === day);
    // Receipt jobs run before the student can spend. Conditional receipts stay in the plan only.
    for (const i of rows.filter(i => i.dir === "in" || i.liquidReturn)) {
      if (i.conditional) continue;
      balances.balance = budgetRound(balances.balance + i.amount);
      if (i.liquidReturn) { restReturns += i.amount; futureSaving -= i.amount; }
      else restIn += i.amount;
    }
    let dayCashBills = 0;
    for (const i of rows.filter(i => i.dir !== "in" && !i.liquidReturn)) {
      const transfer = !!i.fromAccount;
      let mainCost = 0;
      if (i.primaryStatement && card) cardRoom = Math.min(card.limit, budgetRound(cardRoom + i.amount));
      if (i.viaCard || i.cardable) {
        i.cardOk = !!card && i.amount <= cardRoom + 0.005;
        if (i.viaCard) {
          if (i.cardOk) cardRoom = budgetRound(cardRoom - i.amount);
          else paymentIssues.push(i.label + " needs " + fmtMoney(i.amount) + " of available credit. Check the payment source on Bank.");
          continue;
        }
      }
      if (i.chargedToCard) continue;
      if (transfer || (i.sourceId && !["cash", "card"].includes(i.sourceId))) {
        const from = transfer ? i.fromAccount : acctSrcToLogical(i.sourceId);
        const before = budgetOtherMoney(cls, balances).eligible;
        const beforeCash = balances.balance;
        try {
          const move = acctApplyMove(balances, cls, from, transfer ? i.toAccount : null, i.amount);
          balances = Object.assign({}, balances, acctMoveFields(balances, move));
          const after = budgetOtherMoney(cls, balances);
          const change = budgetRound(after.eligible - before);
          if (sourceFloors.has(from)) sourceFloors.set(from, Math.min(sourceFloors.get(from), after.byAccount.get(from) || 0));
          if (from !== main && reserved.has(from)) {
            reserved.set(from, Math.max(0, budgetRound(reserved.get(from) + Math.min(0, change))));
          }
          if (transfer && i.dir === "save") {
            reserved.set(i.toAccount, budgetRound((reserved.get(i.toAccount) || 0) + Math.max(0, change)));
            futureSaving += i.amount;
          } else if (transfer && i.dir === "move") {
            if (other.hasBankGoal && change > 0) protectedReleased += change;
          } else if (transfer) {
            futureSaving -= i.amount;
            if (other.hasBankGoal && change === 0) protectedReleased += i.amount;
          } else {
            mainCost = budgetRound(beforeCash - balances.balance);
            restBills += i.amount + move.fee;
          }
        } catch (e) {
          paymentIssues.push(i.label + " cannot run on " + budgetDayWord(day) + ". Check its account balance, fees and limits on Bank.");
          if (!transfer) restBills += i.amount;
        }
      } else {
        balances.balance = budgetRound(balances.balance - i.amount);
        if (i.dir === "save") futureSaving += i.amount;
        else { mainCost = i.amount; restBills += i.amount; }
      }
      dayCashBills += mainCost;
    }
    if (!firstShort && dayCashBills > 0 && balances.balance < -0.005) {
      firstShort = { dayKey: day, need: budgetRound(dayCashBills), have: budgetRound(balances.balance + dayCashBills) };
    }
    if (balances.balance < lowestCash) { lowestCash = balances.balance; lowestDay = day; }
    lowestLiquid = Math.min(lowestLiquid, available());
  }
  const remainingTarget = saveTarget > 0 ? budgetRound(Math.max(0, saveTarget - saved - futureSaving)) : 0;
  const safeTotal = budgetRound(available() - remainingTarget);
  const availableFromSources = budgetRound([...sourceFloors.values()].reduce((a, b) => a + b, 0));
  const sourceLimit = budgetRound(budgetRound(user.balance) - assumedOut + availableFromSources);
  const safeTimed = Math.max(0, Math.min(lowestLiquid, safeTotal, sourceLimit));
  const gap = Math.max(0, -lowestCash);
  const uncovered = Math.max(0, -lowestLiquid, budgetRound(gap - availableFromSources));
  const shortfall = firstShort && Object.assign(firstShort, { gap, fromSavings: Math.min(gap, availableFromSources),
    uncovered, covered: uncovered <= 0.005, moveDue: firstShort.dayKey <= dateKeyPlusDays(week.todayKey, 1) });
  return { safeTimed, safeTotal, lowestDay, shortfall, paymentIssues, savingsSpare: availableFromSources,
    restIn: budgetRound(restIn), restBills: budgetRound(restBills), restReturns: budgetRound(restReturns),
    assumedOut, remainingTarget, eligibleOther: other.eligible, protectedSavings: budgetRound(other.movable - other.eligible),
    hasBankGoal: other.hasBankGoal };
}

/* ---------------- Everything the page needs, in one pass ---------------- */
function buildBudgetView(cls, user, username) {
  const weekStart = budgetWeekStartKey();
  // New records come from the live ledger and its weekly overflow. A legacy
  // student copy can still contribute retained records during the upgrade.
  const logCover = budgetLogCoverage(cls.txns, weekStart);
  const weekCopy = logCover.complete ? null : budgetWeekCopyOf(user, weekStart);
  const archive = cls.budgetArchive?.week === weekStart ? cls.budgetArchive : null;
  const marker = cls.txns?.[0]?.budgetHistory;
  const archiveComplete = marker?.week === weekStart && marker.complete === true &&
    (!marker.last || (archive?.verified && archive.last === marker.last));
  const records = budgetTransactions(cls, username, weekStart, undefined, [...(archive?.rows || []), ...(weekCopy?.txns || [])]);
  const sched = budgetWeekItems(cls, user, username, records);
  const { weekStartKey, todayKey } = sched;
  const actual = budgetWeekActuals(cls, username, weekStartKey, records);
  sched.items.push(...actual.extra.map(e => ({ ...e, key: "extra-" + e.label, dir: "in", status: "done", dayKey: null, icon: "star" })));
  const edited = budgetApplyEdits(user, sched);
  const items = sched.items;
  actual.assumedSaving = budgetRound(items.filter(i => i.custom && i.dir === "save" && i.status === "done").reduce((total, i) => total + i.amount, 0));
  actual.saved = budgetRound(actual.saved + actual.assumedSaving);
  // Incomplete only when the shared log has lost part of the week AND the student's own copy can't fill the gap.
  const historyIncomplete = !archiveComplete && budgetCoverageFrom(logCover, cls.txns || [], weekCopy) !== 0;
  const plan = normalizeBudgetPlan(user.budget);
  const counted = i => BUDGET_COUNTED.includes(i.status);
  const sum = list => budgetRound(list.reduce((s, i) => s + i.amount, 0));

  const inItems = items.filter(i => i.dir === "in");
  // Bills for the week's plan. The card statement is left out on purpose: it pays off
  // card spending that was already counted as spending when it was swiped.
  const outItems = items.filter(i => i.dir === "out" && budgetCategory(i) !== "want" && !i.repay && !i.cashReserveOnly);
  const scheduledIn = sum(inItems.filter(counted));
  const inTotal = scheduledIn;
  const received = sum(edited.baseItems.filter(i => i.dir === "in" && i.status === "done"));
  const billsTotal = sum(outItems.filter(counted));
  // A larger planning estimate on a recorded card cannot increase the payment on record.
  const recordedBills = new Map(edited.baseItems.filter(i => i.dir === "out" && i.status === "done").map(i => [i.key, i.amount]));
  const billsPaid = budgetRound(outItems.filter(i => i.status === "done").reduce((n,i) =>
    n + (i.custom ? i.amount : Math.min(i.amount, recordedBills.get(i.key) || 0)), 0));
  const billsLeft = budgetRound(billsTotal - billsPaid);
  const assumedBills = sum(outItems.filter(i => i.custom && i.status === "done"));
  const left = budgetRound(inTotal - billsTotal);
  const autoSave = Math.max(0, budgetRound(sum(items.filter(i => i.dir === "save" && counted(i)))
    - sum(items.filter(i => i.dir === "unsave" && !i.liquidReturn && counted(i)))));

  const saveTarget = plan.saveAmount;
  const spendAllowed = budgetRound(Math.max(0, left - Math.max(autoSave, saveTarget)));
  const assumedWants = sum(items.filter(i => budgetCategory(i) === "want" && i.status === "done"));
  const plannedWants = sum(items.filter(i => budgetCategory(i) === "want" && counted(i)));
  const spent = budgetRound(actual.purchasesTotal + actual.surprisesTotal + assumedWants);
  const spendLeft = budgetRound(spendAllowed - spent);

  const other = budgetOtherMoney(cls, user);
  const cash = budgetRound(user.balance), savings = other.total;
  const hasExtras = acctActiveOf(user).length > 0;
  const savWord = hasExtras ? "other accounts" : "savings";
  const cashClosed = acctMainClosed(user);
  const cardNow = cardBudgetInfo(cls, user);

  // Removing a line edits the weekly plan. The bank still processes real obligations.
  const obligations = edited.removedItems.filter(i => i.dir !== "in" && !i.liquidReturn);
  // Forecast real payment sources, credit limits and due dates from the bank schedule,
  // even if a student moves a card or changes its amount in their personal plan.
  const forecastItems = edited.baseItems.filter(i => !edited.removedKeys.includes(i.key) || obligations.includes(i) || i.status === "done")
    .concat(items.filter(i => i.custom));
  const forecast = budgetCashForecast(cls, user, forecastItems, sched, other, cardNow, saveTarget, actual.saved);
  const { safeTimed, safeTotal, lowestDay, shortfall, savingsSpare, paymentIssues, restIn, restBills, restReturns } = forecast;
  const safeNow = historyIncomplete || cashClosed || paymentIssues.length ? 0
    : budgetRound(Math.min(safeTimed, plan.hasPlan ? Math.max(0, spendLeft) : safeTimed));

  /* ---- The one-line verdict ---- */
  const dayWord = budgetDayWord;
  let verdict;
  if (historyIncomplete) {
    verdict = { tone: "warn", icon: "history", text: "This week's activity history is incomplete. Safe to spend is held at $0 because the full plan cannot be verified." };
  } else if (paymentIssues.length) {
    verdict = { tone: "bad", icon: "shield", text: paymentIssues[0] };
  } else if (shortfall && (!shortfall.covered || shortfall.moveDue)) {
    const when = shortfall.dayKey === todayKey ? "today" : "on " + dayWord(shortfall.dayKey);
    const start = `${when === "today" ? "Today" : "On " + dayWord(shortfall.dayKey)} you'll need ${fmtMoney(shortfall.need)} for bills, but you'll only have about ${fmtMoney(Math.max(0, shortfall.have))} in cash.`;
    verdict = shortfall.covered
      ? { tone: "warn", icon: "piggy", text: `${start} Move ${fmtMoney(shortfall.gap)} from your ${savWord} into cash ${when === "today" ? "now" : "before then"} to cover this week's bills (you have ${fmtMoney(savings)} in ${hasExtras ? "them" : "savings"}).` }
      : { tone: "bad", icon: "shield", text: `Heads up: ${start} ${savingsSpare > 0 ? `Even with the ${fmtMoney(savingsSpare)} in your ${savWord}, you'll be` : `With the money available for bills, you'll be`} ${fmtMoney(shortfall.uncovered)} short this week. Spend as little as you can, and look for ways to earn extra.` };
  } else if (billsTotal > inTotal + 0.005 && !shortfall) {
    verdict = { tone: "bad", icon: "shield", text: `This week's bills (${fmtMoney(billsTotal)}) are more than the money coming in (${fmtMoney(inTotal)}). The other ${fmtMoney(budgetRound(billsTotal - inTotal))} has to come from cash you already have or your ${savWord}.` };
  } else if (plan.hasPlan && spendLeft < -0.005) {
    verdict = { tone: "bad", icon: "cart", text: `You've spent ${fmtMoney(-spendLeft)} more than your plan's spending money this week.` };
  } else if (plan.hasPlan && saveTarget > Math.max(0, left) + 0.005) {
    verdict = { tone: "warn", icon: "piggy", text: `Your savings target is ${fmtMoney(saveTarget - Math.max(0, left))} more than this week's income can cover after bills. Lower it or use money you already have.` };
  } else if (forecast.remainingTarget > 0 && safeTotal < 0) {
    verdict = { tone: "warn", icon: "piggy", text: `You still need ${fmtMoney(-safeTotal)} to cover your savings plan with confirmed money. Check your expected income or adjust the target.` };
  } else if (!plan.hasPlan) {
    verdict = inTotal <= 0 && billsTotal <= 0
      ? { tone: "warn", icon: "calendar", text: "Nothing is coming in or going out this week yet. A job or a side hustle gets money coming in, then come back and plan it." }
      : { tone: "warn", icon: "calendar", text: `You have ${fmtMoney(Math.max(0, left))} left after this week's bills. Choose how much of it to save below.` };
  } else {
    verdict = { tone: "good", icon: "trophy", text: billsTotal > 0
      ? "You're on track: your bills are covered and you're inside your plan."
      : "You're on track: no bills this week, and you're inside your plan." };
  }

  /* ---- A few short tips (only the ones that matter right now) ---- */
  const notes = [];
  for (const message of paymentIssues.slice(1)) notes.push({ tone: "bad", icon: "shield", text: message });
  const conditional = inItems.filter(i => i.conditional && ["today", "upcoming"].includes(i.status));
  if (conditional.length) notes.push({ tone: "warn", icon: "coin", text: `${fmtMoney(sum(conditional))} of expected income is conditional. It counts towards your weekly estimate. Safe spending uses money you can rely on.` });
  if (savings > other.movable + 0.005) notes.push({ tone: "warn", icon: "piggy", text: `${fmtMoney(savings)} is in your other accounts, but only ${fmtMoney(other.movable)} is currently withdrawable after fees and limits.` });
  // Insurance premiums aren't taken automatically — students are meant to
  // pay them with an automatic payment to their teacher (see
  // processInsurancePayments). Not having done so is the most common way a
  // budget here quietly goes wrong.
  const { premiums, toTeacher } = budgetInsuranceInfo(cls, user, username);
  if (premiums > 0) {
    if (toTeacher + 0.005 < premiums) {
      notes.push({ tone: "bad", icon: "shield", text: toTeacher <= 0
        ? `Your insurance costs ${fmtMoney(premiums)} a week, and nothing is set up to pay it. The budget reserves this money, but you still need to set up an automatic payment to your teacher on the Bank page.`
        : `Your insurance costs ${fmtMoney(premiums)} a week, but your automatic payments to your teacher only cover ${fmtMoney(toTeacher)} of it.` });
    }
  }
  const missed = outItems.filter(i => i.status === "missed");
  if (missed.length) {
    notes.push({ tone: "warn", icon: "calendar", text: `You missed ${missed.map(i => i.label).join(", ")} this week. It can't be paid late, and your teacher can see it's overdue.` });
  }
  let loanGrowth = 0;
  (user.loans || []).forEach(l => {
    if (l.status === "active" && l.weeklyCompounding) loanGrowth += (l.owed || 0) * ((l.rate || 0) / 100);
  });
  loanGrowth = budgetRound(loanGrowth);
  if (loanGrowth > 0) {
    notes.push({ tone: "warn", icon: "loan", text: `Your loans grow by about ${fmtMoney(loanGrowth)} in interest every Monday until you pay them off.` });
  }
  const overdraft = cardSettings(cls), unarranged = creditOverdrawnBy(user, cls);
  if (unarranged > 0 && overdraft.overdraftOn && overdraft.overdraftFee > 0) {
    const h = creditHistoryOf(user), last = h.odFeeKey || h.odSince;
    const due = last ? dateKeyPlusDays(last, 7) : todayKey;
    notes.push({ tone: "warn", icon: "coin", text: `You have ${fmtMoney(unarranged)} in unarranged overdraft debt. A ${fmtMoney(overdraft.overdraftFee)} fee is due ${due <= todayKey ? "today" : "on " + dayWord(due)} if it is still outstanding.` });
  }
  items.filter(i => i.cardOk && !i.viaCard && i.status === "today").forEach(i => {
    notes.push({ tone: "warn", icon: "creditcard", text: `Today is the day to pay ${i.label} (${fmtMoney(i.amount)}) on the ${i.where} page. You can put it on your credit card or pay cash.` });
  });
  const cardInfo = cardNow;
  if (cardInfo) {
    const wk0 = budgetWeekStartKey(), wk1 = dateKeyPlusDays(wk0, 6);
    const allCards = [cardInfo].concat(cardInfo.others || []), manyCards = allCards.length > 1;
    allCards.forEach(ci => {
      const nm = manyCards ? `${ci.plan.name} card` : "credit card";
      if (ci.stmtRemaining > 0 && ci.dueKey > wk1) {
        notes.push({ tone: "warn", icon: "creditcard", text: `Your ${nm} statement (${fmtMoney(ci.stmtRemaining)}) is due ${cardDateLabel(ci.dueKey)}. Pay all of it by then and there's no interest.` });
      }
      if (ci.unbilled > 0 && ci.nextCloseKey >= wk0 && ci.nextCloseKey <= wk1) {
        notes.push({ tone: "warn", icon: "creditcard", text: `Your ${manyCards ? ci.plan.name + " card" : "card"} statement closes ${cardDateLabel(ci.nextCloseKey)}. The ${fmtMoney(ci.unbilled)} on ${manyCards ? "that" : "your"} card so far becomes the closing balance you'll need to pay.` });
      }
    });
  }
  // KiwiSaver comes off the pay before it arrives; the tracker explains it in its own row.
  const wageItems = items.filter(i => (i.key === "wage" || i.key.startsWith("recorded-wage-") || i.key.startsWith("payslip-")) && i.status !== "missed" && i.kiwi);
  const kiwi = wageItems.length ? Object.assign({}, wageItems[0].kiwi, {
    status: wageItems.every(i => i.status === "done") ? "done" : wageItems[0].status,
    you: budgetRound(wageItems.reduce((s, i) => s + (i.kiwi.you || 0), 0)),
    employerNet: budgetRound(wageItems.reduce((s, i) => s + (i.kiwi.employerNet || 0), 0)),
    govt: budgetRound(wageItems.reduce((s, i) => s + (i.kiwi.govt || 0), 0))
  }) : null;
  const maturing = (user.termDeposits || []).filter(d => d.matureDate >= todayKey && d.matureDate <= sched.weekEndKey);
  if (maturing.length) {
    const total = budgetRound(maturing.reduce((s, d) => s + d.amount, 0));
    notes.push({ tone: "good", icon: "piggy", text: `Your term deposit${maturing.length > 1 ? "s" : ""} (${fmtMoney(total)} plus interest) pay${maturing.length > 1 ? "" : "s"} back into your cash this week. That's your savings coming back, so think before you spend it.` });
  }
  // Most payments on the site (rent, transport, the mortgage, store checkouts) come out of the cash balance, which is
  // empty while it's closed.
  if (cashClosed) {
    notes.push({ tone: "warn", icon: "piggy", text: "Your Cash balance account is closed. Rent, transport, mortgage and store payments come out of cash, so open it again on the Bank page and move some money in before you need to pay." });
  }

  return {
    ...sched, ...edited, ...forecast, actual, plan,
    inItems, outItems, scheduledIn, inTotal, received, billsTotal, billsPaid, assumedBills, billsLeft, left,
    saveTarget, autoSave, spendAllowed, spent, spendLeft, assumedWants, plannedWants,
    cash, savings, savingsSpare, restIn, restBills, restReturns, safeTotal, safeNow, safeTimed, lowestDay, shortfall, verdict, notes, kiwi,
    mainLabel: acctSrcName(cls, user, "cash") || "Main account",
    otherLabel: hasExtras ? "Other accounts" : "Savings", cashClosed,
    card: cardInfo, paymentIssues, historyIncomplete
  };
}

// Teacher's at-a-glance view: one line per student. Takes the roster the
// page has already loaded, so it costs nothing extra to show.
function classBudgetOverviewFromData(cls, students) {
  return students.map(s => {
    const v = buildBudgetView(cls, s, s.username);
    let status;
    if (v.historyIncomplete) status = "unknown";
    else if (v.paymentIssues.length || (v.shortfall && !v.shortfall.covered)) status = "bounce";
    else if (v.shortfall) status = "move";
    else if (v.billsTotal > v.inTotal + 0.005) status = "short";
    else if (v.plan.hasPlan && (v.spendLeft < -0.005 || v.saveTarget > Math.max(0, v.left) + 0.005)) status = "over";
    else if (v.remainingTarget > 0 && v.safeTotal < 0) status = "saving";
    else if (!v.plan.hasPlan) status = "none";
    else status = "ok";
    return {
      username: s.username, name: s.name || s.username,
      inTotal: v.inTotal, billsTotal: v.billsTotal, left: v.left,
      planned: v.plan.hasPlan, saveTarget: v.saveTarget, saved: v.actual.saved,
      spent: v.spent, spendAllowed: v.spendAllowed, safeNow: v.safeNow, status
    };
  }).sort((a, b) => BUDGET_STATUS_ORDER[a.status] - BUDGET_STATUS_ORDER[b.status] || a.name.localeCompare(b.name));
}
// Who the teacher should look at first.
const BUDGET_STATUS_ORDER = { unknown: 0, bounce: 1, move: 2, short: 3, over: 4, saving: 4, none: 5, ok: 6 };

// Whether a transaction belongs in a particular student's own activity
// feed. Most types have exactly one participant on each side, so matching
// "from" or "to" against them is enough. Peer-to-peer marketplace trades
// are the one exception: a single trade logs TWO records — a p2p-buy leg
// for the buyer and a p2p-sell leg for the seller — and both legs carry
// the same buyer/seller pair (so each note can still name the other
// person). Filtering on "from or to" alone means each side would also
// pick up the OTHER side's leg of their own trade — a buyer would see a
// phantom "Sold to a classmate" entry for the thing they just bought, and
// the seller would see a phantom "Bought from a classmate" for the thing
// they just sold. Each leg only belongs to the one participant it's
// actually about.
function txnBelongsTo(t, username) {
  if (t.type === "p2p-buy") return t.from === username;
  if (t.type === "p2p-sell") return t.to === username;
  // BUGFIX: payClassmateRent() logs this as a PAIR of txns (like p2p-buy/
  // p2p-sell above) — "property-rent-pay" and "property-rent-receive" —
  // but both entries carry BOTH `to` (owner) and `from` (tenant), since
  // that's what the note text on each side needs. Without this guard the
  // generic to/from check below matched both students on both txns, so
  // classifyTxnForReport (which doesn't re-check direction for these
  // types) gave the tenant a phantom "Rent received" income entry and the
  // owner a phantom "Housing" expense entry, on top of their real one —
  // corrupting reportMonth/reportLifetime for both students on every
  // classmate rent payment.
  if (t.type === "property-rent-pay") return t.from === username;
  if (t.type === "property-rent-receive") return t.to === username;
  return t.to === username || t.from === username;
}

/* ---------------- Which way a transaction moved money ----------------
   One answer for every page that lists transactions (My account, Bank,
   the teacher's activity log), so money coming in is always shown green
   with a "+", money going out red with a "−", and anything that only
   moved a student's own money around without a cash change (or a $0
   note) is left plain. Returns { sign: "+" | "-" | "", amount } from
   `username`'s point of view, with amount always positive. */
const TXN_MONEY_IN = new Set([
  "stock-sell", "stock-close", "stock-dividend", "wage", "interest", "cash-interest", "bonus", "welcome", "property-sell", "vehicle-sell",
  "store-sell", "term-deposit-mature", "term-deposit-early", "insurance-claim", "side-hustle", "truck-drive", "property-rent",
  "property-rent-receive", "quiz-reward", "p2p-sell", "gambling-cashout", "life-allowance", "savings-withdraw", "loan-taken",
  "kiwisaver-out", "kiwisaver-refund"
]);
const TXN_MONEY_OUT = new Set([
  "fine", "insurance-buy", "store-buy", "mortgage", "mortgage-extra", "property-buy", "property-rent-pay", "home-contribution", "vehicle-buy", "transport-expense",
  "term-deposit-open", "insurance-premium", "insurance-signup-fee", "savings-deposit", "loan-repayment", "loan-interest",
  "p2p-buy", "truck-licence-buy", "gambling-buyin", "stock-buy", "kiwisaver-in", "card-payment", "account-fee", "overdraft-interest"
]);
function txnDirection(t, username) {
  const raw = Number(t.amount) || 0;
  let amount = Math.abs(raw);
  let sign = "";
  if (t.type === "transfer" || t.type === "automation") sign = t.from === username ? "-" : t.to === username ? "+" : "";
  else if (t.type === "event" || t.type === "life-grant") sign = raw < 0 ? "-" : raw > 0 ? "+" : "";
  else if (t.type === "gambling") sign = (t.note || "").includes("WON") ? "+" : "-";
  else if (t.type === "big-event") sign = t.to === username ? "+" : t.from === username ? "-" : "";
  // Closing an account: only a move into cash from another account changes the cash balance.
  else if (t.type === "account-close") sign = t.cashDir === "in" ? "+" : t.cashDir === "out" ? "-" : "";
  // Only the "moved in and paid a moving cost" entries carry an amount.
  else if (t.type === "property-occupancy") sign = raw > 0 ? (t.from === username ? "-" : "+") : "";
  else if (TXN_MONEY_IN.has(t.type)) sign = raw < 0 ? "-" : "+"; // a sale can go negative when the mortgage left was more than the house fetched
  else if (TXN_MONEY_OUT.has(t.type)) sign = "-";
  if (!amount) sign = "";
  return { sign, amount };
}
// CSS class for a sign from txnDirection (see "Money colours" in style.css).
function moneyClass(sign) { return sign === "+" ? "money-in" : sign === "-" ? "money-out" : ""; }
function fmtSignedMoney(sign, amount) { return (sign === "-" ? "−" : sign) + fmtMoney(amount); }

/* ===================== Savings goals =====================
   A student can set up to MAX_SAVINGS_GOALS things they're saving for
   ("New bike — $120"). Goals live on the student's own doc as
   `savingsGoals` (a short array, in the student's own priority order) —
   nothing about them moves any money. Progress is simply the student's
   Savings account balance, poured into the goals top-down: the first goal
   fills first, then whatever's left over starts on the second, and so on.
   That keeps one savings balance from being "counted" towards several
   goals at once, and gives the student a reason to put money into
   Savings rather than leaving it as cash. */
const MAX_SAVINGS_GOALS = 5;
const MAX_SAVINGS_GOAL_AMOUNT = 1000000;

function savingsGoalCents(value) {
  if (typeof value !== "string" && typeof value !== "number") return 0;
  const cents = Math.round(Number(value) * 100);
  return Number.isSafeInteger(cents) && cents > 0 ? cents : 0;
}

function validSavingsGoals(goals) {
  return (Array.isArray(goals) ? goals : []).filter(goal =>
    typeof goal?.id === "string" && goal.id && savingsGoalCents(goal.target) > 0);
}

// Pure — no reads. Returns the goals with how much of the Savings balance
// is going towards each one.
function savingsGoalProgress(user) {
  let left = savingsGoalCents(user?.savings);
  return validSavingsGoals(user?.savingsGoals).map(g => {
    const target = savingsGoalCents(g.target);
    const saved = Math.min(left, target);
    left -= saved;
    return {
      id: g.id, name: typeof g.name === "string" && g.name.trim() ? g.name : "Savings goal",
      target: target / 100, saved: saved / 100,
      pct: Math.floor((saved / target) * 100), reached: saved === target
    };
  });
}

// Read-modify-write of the student's own goal list in one transaction, so
// two quick clicks can't clobber each other. `change` gets a copy of the
// current list and returns the new one (or throws an Error whose message
// is shown to the student).
async function _updateSavingsGoals(username, change) {
  const ref = usersCol().doc(username);
  try {
    await fdb.runTransaction(async (t) => {
      const snap = await t.get(ref);
      if (!snap.exists) throw new Error("Account not found.");
      const saved = snap.data().savingsGoals;
      const goals = change(Array.isArray(saved) ? saved.slice() : []);
      if (goals) t.update(ref, { savingsGoals: goals });
    });
    return { ok: true };
  } catch (e) {
    if (e && !e.code && e.message) return { ok: false, error: e.message };
    console.error("Saving savings goals failed:", e);
    return { ok: false, error: t29IsConnectionError(e)
      ? "Couldn't save. Check your internet connection and try again."
      : "Couldn't save your goal. Please try again." };
  }
}

async function addSavingsGoal(username, name, target) {
  const cleanName = sanitizeUserText(name, 40);
  const amount = savingsGoalCents(target) / 100;
  if (!cleanName) return { ok: false, error: "Give your goal a name." };
  if (!(amount > 0)) return { ok: false, error: "Enter how much you need, more than $0." };
  if (amount > MAX_SAVINGS_GOAL_AMOUNT) return { ok: false, error: `That's a bit much. Keep it under ${fmtMoney(MAX_SAVINGS_GOAL_AMOUNT)}.` };
  return _updateSavingsGoals(username, goals => {
    if (validSavingsGoals(goals).length >= MAX_SAVINGS_GOALS) throw new Error(`You can have up to ${MAX_SAVINGS_GOALS} goals at a time. Remove one first.`);
    goals.push({ id: uid("goal"), name: cleanName, target: amount, createdAt: Date.now() });
    return goals;
  });
}

async function removeSavingsGoal(username, goalId) {
  return _updateSavingsGoals(username, goals => {
    const remaining = goals.filter(g => g?.id !== goalId);
    return remaining.length !== goals.length ? remaining : null;
  });
}

// Moves a goal one place up the list, so it gets filled before the one
// that was above it.
async function moveSavingsGoalUp(username, goalId) {
  return _updateSavingsGoals(username, goals => {
    const visible = validSavingsGoals(goals);
    const position = visible.findIndex(g => g.id === goalId);
    if (position <= 0) return null;
    const i = goals.indexOf(visible[position]);
    const previous = goals.indexOf(visible[position - 1]);
    [goals[previous], goals[i]] = [goals[i], goals[previous]];
    return goals;
  });
}

/* ===================== Parent view =====================
   A read-only link a student (or their teacher) can give to the student's
   family: parent.html?t=<token> shows that student's report card without
   anyone having to log in.

   Parents don't have accounts, and firestore.rules only lets signed-in
   class members read /users and /classes — so the parent page never reads
   those. Instead, a small ready-made summary is copied into
   /parentViews/{token}, which anyone holding the (long, random,
   unguessable) token can read, and nothing else. The copy is refreshed
   whenever the student or their teacher is using the site (at most every
   couple of hours per device — see PARENT_VIEW_REFRESH_MS), so it's
   "as of" that time, which the parent page says.

   The student's own doc remembers its current token as `parentViewToken`.
   Turning the link off deletes the summary, so the old link stops working
   straight away; making a new one afterwards gives a different link. */
const PARENT_VIEW_REFRESH_MS = 2 * 3600000;

function parentViewsCol() { return fdb.collection("parentViews"); }

function parentViewUrl(token) {
  return new URL("parent?t=" + encodeURIComponent(token), window.location.href).href;
}

// The summary a parent sees. Built from exactly the same numbers as the
// report card (buildStudentReportData), plus savings goals and job.
function _buildParentView(student, cls, teacherName) {
  const r = buildStudentReportData(student, cls);
  const job = (cls.jobs || []).find(j => j.id === student.jobId);
  const tier = job ? getStudentTier(job, student) : null;
  const activeLoans = (r.loans || []).filter(l => l.status === "active");
  const p = nzParts();
  const monthLabel = new Date(Date.UTC(Number(p.year), Number(p.month) - 1, 15))
    .toLocaleDateString("en-NZ", { month: "long", year: "numeric", timeZone: "UTC" });
  return {
    name: student.name || student.username,
    className: cls.name || "",
    teacherName: teacherName || "",
    monthLabel, crisisEvents: r.crisisEvents,
    accountingVersion: r.accountingVersion, historyComplete: r.historyComplete, earningsComplete: r.earningsComplete,
    job: job ? (tier ? tier.name : job.title) : null,
    netWorth: r.netWorth, balance: r.balance, savings: r.savings,
    termDeposits: r.termDeposits, kiwiSaver: r.kiwiSaver || 0, gamblingBalance: r.gamblingBalance || 0, invested: r.invested,
    propertyValue: r.propertyValue, vehicleValue: r.vehicleValue, storeValue: r.storeValue,
    owed: r.owed,
    incomeTotal: r.incomeTotal, savedTotal: r.savedTotal, spentTotal: r.spentTotal,
    savingsRate: r.savingsRate,
    income: r.income, saved: r.saved, spent: r.spent, returned: r.returned, returnedTotal: r.returnedTotal,
    topExpenseCategory: r.topExpenseCategory,
    lifetimeIncomeTotal: r.lifetimeIncomeTotal, lifetimeSavedTotal: r.lifetimeSavedTotal,
    lifetimeSpentTotal: r.lifetimeSpentTotal, lifetimeReturnedTotal: r.lifetimeReturnedTotal,
    borrowedTotal: r.borrowedTotal, lifetimeBorrowedTotal: r.lifetimeBorrowedTotal,
    activeLoanCount: activeLoans.length,
    goals: savingsGoalProgress(student).map(g => ({ name: g.name, target: g.target, saved: g.saved, reached: g.reached }))
  };
}

// Read the live token and source documents in the same commit as the
// public summary. A concurrent revocation cannot resurrect an old link.
async function writeParentView(username, classCode, expectedToken, makeLink) {
  const userRef = usersCol().doc(username), classRef = classesCol().doc(classCode);
  const teacher = await getClassTeacherDisplay(await getClassCached(classCode));
  const candidate = makeLink ? genShareToken() : null;
  const token = await fdb.runTransaction(async t => {
    const us = await t.get(userRef), cs = await t.get(classRef);
    if (!us.exists || !cs.exists) throw new Error("Student or class unavailable");
    const user = us.data(), cls = withNewModuleDefaults(cs.data());
    if (user.role !== "student" || user.classCode !== classCode || user.cvDeletionPending || cls.cvDeletionPending) throw new Error("Student or class unavailable");
    if (!makeLink && user.parentViewToken !== expectedToken) return null;
    const token = user.parentViewToken || candidate;
    if (!token) return null;
    t.set(parentViewsCol().doc(token), { username, classCode, updatedAt: Date.now(), view: _buildParentView(user, cls, teacher?.name || "") });
    if (!user.parentViewToken) t.update(userRef, { parentViewToken: token });
    return token;
  });
  if (token) {
    try { localStorage.setItem("t29_pv_refreshed_" + token, String(Date.now())); } catch (e) {}
  }
  return token;
}

// Makes a family link for this student (or returns the one they already
// have, freshly updated). Works for the student themselves and for their
// teacher.
async function createParentLink(username) {
  try {
    const student = await getUser(username);
    if (!student || student.role !== "student") return { ok: false, error: "Student not found." };
    const token = await writeParentView(username, student.classCode, null, true);
    return { ok: true, token, url: parentViewUrl(token) };
  } catch (e) {
    console.error("Creating family link failed:", e);
    return { ok: false, error: t29IsConnectionError(e)
      ? "Couldn't make the link. Check your internet connection and try again."
      : "Couldn't make the link right now. Please try again in a moment." };
  }
}

// Turns the family link off: the old link stops working at once.
async function turnOffParentLink(username) {
  try {
    const ref = usersCol().doc(username);
    await fdb.runTransaction(async t => {
      const snap = await t.get(ref);
      if (!snap.exists) throw new Error("Student not found");
      const token = snap.data().parentViewToken;
      if (!token) return;
      t.delete(parentViewsCol().doc(token));
      t.update(ref, { parentViewToken: null });
    });
    return { ok: true };
  } catch (e) {
    console.error("Turning off family link failed:", e);
    return { ok: false, error: "Couldn't turn the link off. Please try again." };
  }
}

// Background refresh — never throws, never shows anything. `student` and
// `cls` are docs the page has already read. Skips the write if this device
// already refreshed this link recently.
async function refreshParentViewIfStale(student, cls) {
  try {
    const token = student && student.parentViewToken;
    if (!token || !cls) return false;
    let last = 0;
    try { last = Number(localStorage.getItem("t29_pv_refreshed_" + token)) || 0; } catch (e) { /* ignore */ }
    if (Date.now() - last < PARENT_VIEW_REFRESH_MS && last >= (cls.crisisLog?.[0]?.ts || 0) && last >= (cls.createdAt || 0)) return false;
    return !!await writeParentView(student.username, student.classCode, token, false);
  } catch (e) {
    console.warn("Family link refresh skipped:", e);
    return false;
  }
}

// Teacher's Reports page: refresh every student's family link that's due.
async function refreshParentViewsForClass(classCode) {
  try {
    const cls = await getClassCached(classCode);
    if (!cls) return;
    const students = await getClassStudents(classCode, cls);
    for (const s of students) {
      if (s.parentViewToken) await refreshParentViewIfStale(s, cls);
    }
  } catch (e) {
    console.warn("Family link refresh skipped:", e);
  }
}


/* ===================== Credit cards =====================
   Modelled on how a New Zealand credit card works:

   - The teacher sets up PLANS (credit limit, interest rate, monthly fee,
     interest-free days, minimum lifestyle rating, benefits) and decides
     whether a student gets a card instantly or needs approval.
   - Spending goes on the card, up to the plan's limit, and nothing leaves
     the student's cash until they pay the card.
   - Every 2 weeks, on the teacher's chosen weekday, the student's
     STATEMENT closes. That freezes the CLOSING BALANCE (everything owed at
     that moment) and starts the plan's interest-free days to pay it.
   - Pay the closing balance IN FULL by the due date and no interest is
     charged. If not, interest (a % per 2 weeks) is added to what is owed
     at the next statement. Missing the minimum payment also costs a late fee.
   - Payments can be made ANYTIME, not just after a statement closes. They
     go to the closed statement first (it has the due date), then the rest
     comes straight off spending that hasn't been billed yet, so the next
     statement is smaller.
   - The monthly fee is charged every 4 weeks (every second statement).
   - Benefits: cashback on spending (a % of what's spent, credited at each
     statement), an optional spend-and-earn reward ("$X back for every $Y
     spent", also credited at each statement), a store
     discount when the card is used at the class store, and vouchers (a
     fixed $ credit or a % off) issued each statement.
   - Teacher can dock lifestyle points for the closing balance still unpaid
     from the last statement (see cardOwedForPenalty / lifestyleRatingFromData).

   Everything lives on the student's own doc as `creditCard`, the plans and
   settings on the class doc as `cardPlans` / `cardSettings`. A student's
   session only ever closes THEIR OWN statement (same rule as loan
   interest — see t29SessionStudent), so the teacher's session is the
   class-wide safety net. Statements catch up if nobody opened the site. */
const CARD_CYCLE_DAYS = 14;
const CARD_MAX_FREE_DAYS = 13; // must end before the next statement closes
const CARD_DEFAULT_SETTINGS = { enabled: true, approval: "teacher", statementDay: "Fri", splitMin: 100, maxCards: 2,
  overdraftOn: true, overdraftFee: 5 }; // splitMin: smallest purchase that may be split between card and cash; maxCards: most cards a student may hold (or have applied for) at once

function cardRound(n) { return Math.round((Number(n) || 0) * 100) / 100; }
function cardSettings(cls) { return Object.assign({}, CARD_DEFAULT_SETTINGS, (cls && cls.cardSettings) || {}); }
function cardPlansOf(cls) { return ((cls && cls.cardPlans) || []).filter(p => !p.archived); }
function cardPlanById(cls, id) { return ((cls && cls.cardPlans) || []).find(p => p.id === id) || null; }
function cardIsActive(user) { return !!(user && user.creditCard && user.creditCard.status === "active"); }
/* A student can hold several cards at once (up to the teacher's cardSettings.maxCards).
   `creditCard` is always the card used for spending (the Store, events, rentals and so on), an
   active one whenever the student has any. Every other card they hold or have applied for sits in
   `extraCards`, with exactly the same shape, and gets its own statements, interest and payments.
   Applications are identified by their plan, and a student can't hold the same plan twice. */
const CARD_MAX_ALLOWED = 10;
function cardMaxFor(cls) {
  const n = Math.floor(Number(cardSettings(cls).maxCards));
  return Number.isFinite(n) && n >= 1 ? Math.min(CARD_MAX_ALLOWED, n) : 2;
}
function cardIsLive(c) { return !!c && (c.status === "active" || c.status === "pending"); }
function cardsHeld(user) {
  const out = [];
  if (user && cardIsLive(user.creditCard)) out.push(user.creditCard);
  ((user && user.extraCards) || []).forEach(c => { if (cardIsLive(c)) out.push(c); });
  return out;
}
function cardsActive(user) { return cardsHeld(user).filter(c => c.status === "active"); }
function cardHeldByPlan(user, planId) { return cardsHeld(user).find(c => c.planId === planId) || null; }
// Puts the cards back in order: creditCard = the spending card (an active one if there is any); extraCards =
// every other live card. A "denied" note is only kept when nothing else is held.
function cardTidy(user) {
  const all = [user.creditCard].concat(user.extraCards || []).filter(Boolean);
  const live = all.filter(cardIsLive);
  let main = null;
  if (live.length) {
    const cur = user.creditCard;
    main = cardIsLive(cur) && cur.status === "active" ? cur
      : live.find(c => c.status === "active") || (cardIsLive(cur) ? cur : live[0]);
  } else main = all.find(c => c && c.status === "denied") || null;
  user.creditCard = main;
  user.extraCards = live.filter(c => c !== main);
  return user;
}
function cardRemove(user, card) {
  const rest = [user.creditCard].concat(user.extraCards || []).filter(c => c && c !== card && cardIsLive(c));
  user.creditCard = rest[0] || null;
  user.extraCards = rest.slice(1);
  return cardTidy(user);
}
function cardWriteFields(user) { return { creditCard: user.creditCard || null, extraCards: user.extraCards || [] }; }
// What is still unpaid of the last statement's closing balance.
function cardStmtRemaining(card) {
  if (!card || !card.stmt) return 0;
  return cardRound(Math.max(0, (card.stmt.amount || 0) - (card.stmt.paid || 0)));
}
function cardMinimumRemaining(statement) {
  return statement ? cardRound(Math.max(0, (statement.minDue || 0) - (statement.paid || 0))) : 0;
}
function cardMinimumMissed(statement) {
  return (statement.paidOnTime || 0) < (statement.minDue || 0) - 0.004;
}
function cardMinimumOverdue(card, today = nzDateKey()) {
  return !!card.stmt && today > card.stmt.dueKey && cardMinimumRemaining(card.stmt) > 0.004;
}
// The amount that costs lifestyle points: last period's closing balance
// that is still unpaid — counted from the day it closes, free days included.
function cardOwedForPenalty(user) { return cardRound(cardsActive(user).reduce((s, c) => s + cardStmtRemaining(c), 0)); }
// Running totals behind the Bank page's "Cashback & rewards" and "Interest & fees"
// boxes, split by where the money came from: cashbackPct, rewardFixed, voucherSaved,
// monthlyFees, lateFees (interest and the fees total are kept directly on lifetime).
// trackedFrom marks when this started, so older cards can tell what came before it.
function cardLifetimeAdd(card, field, amount) {
  amount = cardRound(amount);
  if (!card || !(amount > 0)) return;
  const lt = card.lifetime = card.lifetime || { cashback: 0, interest: 0, fees: 0 };
  if (!lt.trackedFrom) lt.trackedFrom = Date.now();
  lt[field] = cardRound((lt[field] || 0) + amount);
}
function cardAvailable(card, plan) { return cardRound(Math.max(0, (plan ? plan.limit : 0) - ((card && card.balance) || 0))); }
// What a statement period's spending earns on this plan. Spend-and-earn is
// paid in WHOLE steps ($5 per $100: $199 earns $5, $200 earns $10) and counted
// in cents so $33.33-style steps never drift. Total can't exceed the spend.
function cardRewardOf(plan, spend) {
  spend = cardRound(spend);
  const pct = plan && plan.cashbackPct > 0 ? cardRound(spend * plan.cashbackPct / 100) : 0;
  const everyC = Math.round(((plan && plan.rewardEvery) || 0) * 100), back = (plan && plan.rewardBack) || 0;
  const steps = everyC > 0 && back > 0 ? Math.floor(Math.round(spend * 100) / everyC) : 0;
  const fixed = cardRound(steps * back);
  const total = cardRound(Math.min(spend, pct + fixed));
  return { pct, steps, fixed, total, every: everyC / 100, back };
}
// Spend-and-earn is judged ONE PURCHASE AT A TIME: a single charge must reach
// $rewardEvery to earn, each whole step earns $rewardBack, and the leftover
// never rolls into the next purchase. Called once per charge (cardChargeInTxn).
function cardPurchaseReward(plan, amount) {
  const everyC = Math.round(((plan && plan.rewardEvery) || 0) * 100), back = (plan && plan.rewardBack) || 0;
  const steps = everyC > 0 && back > 0 ? Math.floor(Math.round(cardRound(amount) * 100) / everyC) : 0;
  return { steps, fixed: cardRound(Math.min(cardRound(amount), steps * back)) };
}
// What this statement period has earned so far: % cashback on all spend, plus
// the per-purchase spend-and-earn total banked on the card (periodFixed). A
// card with no periodFixed yet (opened before this rule) keeps the old maths
// for that one period; its first new charge converts it.
function cardPeriodReward(plan, card) {
  const spend = cardRound((card && card.periodSpend) || 0), base = cardRewardOf(plan, spend);
  if (!card || card.periodFixed === undefined || !(base.every > 0 && base.back > 0)) return base;
  const fixed = cardRound(card.periodFixed);
  return Object.assign({}, base, { steps: card.periodSteps || 0, fixed, total: cardRound(Math.min(spend, base.pct + fixed)) });
}
function cardHasRewards(plan) { return !!plan && (plan.cashbackPct > 0 || (plan.rewardEvery > 0 && plan.rewardBack > 0)); }
function cardLast4(username) { return "0029"; } // every card ends in 0029
function cardWeekdayOfKey(key) { return DAY_NAMES[new Date(dateKeyToUTC(key)).getUTCDay()]; }
// First statement closes on the teacher's chosen weekday, 7–13 days after
// the card starts; after that every 14 days.
function cardFirstCloseKey(startKey, dayName) {
  for (let i = 7; i <= 13; i++) {
    const k = dateKeyPlusDays(startKey, i);
    if (cardWeekdayOfKey(k) === dayName) return k;
  }
  return dateKeyPlusDays(startKey, 14);
}
function cardIssueVouchers(plan, expiryKey) {
  return (plan.vouchers || []).map(v => ({
    id: uid("cv"), kind: v.kind, value: v.value, left: v.kind === "credit" ? v.value : null,
    expiryKey, planName: plan.name
  }));
}
function cardMakeActive(plan, cls, todayKey) {
  const nextCloseKey = cardFirstCloseKey(todayKey, cardSettings(cls).statementDay);
  return {
    status: "active", planId: plan.id, appliedTs: Date.now(), startKey: todayKey,
    balance: 0, periodSpend: 0, periodFixed: 0, periodSteps: 0, cycles: 0, nextCloseKey, stmt: null,
    vouchers: [], // none on signup: the first voucher batch is issued when the first statement closes (stops sign-up/cancel farming)
    lifetime: { cashback: 0, interest: 0, fees: 0 }
  };
}
// Card colour themes a teacher can pick (the colours themselves live in creditcard.js)
const CARD_THEME_IDS = ["ocean", "violet", "midnight", "emerald", "ruby", "sunset", "gold", "rose", "forest", "teal", "slate", "plum"];
function cardCleanReward(p) {
  const every = cardRound(Math.min(1000000, Math.max(0, Number(p.rewardEvery) || 0)));
  let back = cardRound(Math.min(1000000, Math.max(0, Number(p.rewardBack) || 0)));
  if (!(every >= 0.01) || !(back >= 0.01)) return { every: 0, back: 0 };
  return { every, back: Math.min(back, every) };
}
function cardCleanPlan(p) {
  const num = (v, min, max, dflt) => { let n = Number(v); if (!isFinite(n)) n = dflt; return Math.min(max, Math.max(min, n)); };
  const vouchers = (p.vouchers || [])
    .filter(v => (v.kind === "credit" || v.kind === "percent") && Number(v.value) > 0).slice(0, 3)
    .map(v => ({ kind: v.kind, value: v.kind === "percent" ? cardRound(num(v.value, 1, 100, 10)) : cardRound(num(v.value, 0.01, 100000, 5)) }));
  return {
    id: p.id || uid("cp"),
    name: String(p.name || "").trim().slice(0, 40) || "Credit card",
    limit: cardRound(num(p.limit, 1, 1000000, 500)),
    rate: cardRound(num(p.rate, 0, 100, 0)),
    monthlyFee: cardRound(num(p.monthlyFee, 0, 10000, 0)),
    freeDays: Math.floor(num(p.freeDays, 0, CARD_MAX_FREE_DAYS, 7)),
    minLifestyle: Math.floor(num(p.minLifestyle, 0, 100000, 0)),
    minCreditScore: lendingMinScore(p.minCreditScore),
    checkAffordability: p.checkAffordability === true,
    minPct: cardRound(num(p.minPct, 0, 100, 5)),
    lateFee: cardRound(num(p.lateFee, 0, 10000, 5)),
    cashbackPct: cardRound(num(p.cashbackPct, 0, 100, 0)),
    // Spend-and-earn reward: $rewardBack back for every $rewardEvery spent (both or neither).
    // The reward can never be bigger than the spend that earns it.
    rewardEvery: cardCleanReward(p).every, rewardBack: cardCleanReward(p).back,
    storeDiscountPct: cardRound(num(p.storeDiscountPct, 0, 100, 0)),
    vouchers, archived: !!p.archived,
    theme: CARD_THEME_IDS.includes(p.theme) ? p.theme : ""
  };
}

/* ---------------- Teacher: settings, plans, penalty ---------------- */
// A teacher-typed number setting: blank or invalid falls back to the default; otherwise 0 up to `max`.
function cardNumSetting(v, dflt, max) {
  if (v === undefined || v === null || v === "" || !Number.isFinite(Number(v))) return dflt;
  return Math.min(max, Math.max(0, cardRound(v)));
}
async function saveCardSettings(classCode, s) {
  const clean = {
    enabled: !!s.enabled,
    approval: s.approval === "instant" ? "instant" : "teacher",
    statementDay: DAY_NAMES.includes(s.statementDay) ? s.statementDay : "Fri",
    splitMin: s.splitMin === undefined || s.splitMin === "" ? CARD_DEFAULT_SETTINGS.splitMin : Math.max(0, cardRound(s.splitMin)),
    maxCards: (() => { const n = Math.floor(Number(s.maxCards)); return Number.isFinite(n) && n >= 1 ? Math.min(CARD_MAX_ALLOWED, n) : CARD_DEFAULT_SETTINGS.maxCards; })(),
    // Overdrafts (see "Overdrafts and the credit score" below).
    overdraftOn: s.overdraftOn === undefined ? CARD_DEFAULT_SETTINGS.overdraftOn : !!s.overdraftOn,
    overdraftFee: cardNumSetting(s.overdraftFee, CARD_DEFAULT_SETTINGS.overdraftFee, 1000)
  };
  const oldCls = await getClass(classCode).catch(() => null);
  const old = cardSettings(oldCls);
  await classesCol().doc(classCode).update(Object.fromEntries(
    Object.entries(clean).map(([key, value]) => ["cardSettings." + key, value])
  ));
  // Tell students what changed. On/off and how cards are approved matter to
  // anyone who might apply; the statement day and split minimum only to people
  // who already hold (or have applied for) a card.
  const everyone = [], holdersOnly = [];
  if (old.enabled !== clean.enabled) everyone.push(clean.enabled ? "credit cards are now switched on" : "credit cards are now switched off");
  if (old.maxCards !== clean.maxCards) everyone.push(`you can now hold up to ${clean.maxCards} credit card${clean.maxCards === 1 ? "" : "s"} at once (was ${old.maxCards})`);
  if (old.approval !== clean.approval) everyone.push(clean.approval === "instant" ? "new cards are now approved instantly" : "new cards now need teacher approval");
  if (old.statementDay !== clean.statementDay) holdersOnly.push(`your statement now closes on ${clean.statementDay} (was ${old.statementDay})`);
  if (old.splitMin !== clean.splitMin) holdersOnly.push(`only purchases of ${fmtMoney(clean.splitMin)} or more can be split between card and cash (was ${fmtMoney(old.splitMin)})`);
  if (old.overdraftOn !== clean.overdraftOn || (clean.overdraftOn && old.overdraftFee !== clean.overdraftFee))
    everyone.push(clean.overdraftOn ? `the unarranged overdraft fee is now ${fmtMoney(clean.overdraftFee)}, charged when it starts and weekly while it remains unpaid` : "overdraft fees are now switched off");
  const out = [];
  if (everyone.length) out.push({ to: "all", icon: "creditcard", tone: "gold", title: "Your teacher changed the credit card settings", body: everyone.join("; ") + ".", href: "bank#cardCard" });
  if (holdersOnly.length) {
    const holders = await t29StudentsWhere(classCode, s => cardsHeld(s).length > 0);
    out.push({ to: holders, icon: "creditcard", tone: "gold", title: "Your teacher changed your credit card settings", body: holdersOnly.join("; ") + ".", href: "bank#cardCard" });
  }
  await t29NotifyStudents(classCode, out);
  return clean;
}

// Plain-English list of what differs between two versions of a card plan.
function cardPlanChangeParts(o, n) {
  const m = fmtMoney, parts = [];
  const rw = p => p.rewardEvery > 0 && p.rewardBack > 0 ? `${m(p.rewardBack)} back for every ${m(p.rewardEvery)} spent` : "no spend reward";
  const vl = v => v.kind === "percent" ? `${v.value}% off` : `${m(v.value)} credit`;
  const num = (a, b) => (Number(a) || 0) !== (Number(b) || 0);
  if (o.name !== n.name) parts.push(`renamed to ${n.name}`);
  if (num(o.limit, n.limit)) parts.push(`limit ${m(o.limit)} → ${m(n.limit)}`);
  if (num(o.rate, n.rate)) parts.push(`interest ${o.rate || 0}% → ${n.rate}%`);
  if (num(o.monthlyFee, n.monthlyFee)) parts.push(`fee ${m(o.monthlyFee || 0)} → ${m(n.monthlyFee)}`);
  if (num(o.freeDays, n.freeDays)) parts.push(`interest-free days ${o.freeDays || 0} → ${n.freeDays}`);
  if (num(o.minPct, n.minPct)) parts.push(`minimum payment ${o.minPct || 0}% → ${n.minPct}%`);
  if (num(o.lateFee, n.lateFee)) parts.push(`late fee ${m(o.lateFee || 0)} → ${m(n.lateFee)}`);
  if (num(o.cashbackPct, n.cashbackPct)) parts.push(`cashback ${o.cashbackPct || 0}% → ${n.cashbackPct}%`);
  if (num(o.rewardEvery, n.rewardEvery) || num(o.rewardBack, n.rewardBack)) parts.push(`rewards: ${rw(o)} → ${rw(n)}`);
  if (num(o.storeDiscountPct, n.storeDiscountPct)) parts.push(`store discount ${o.storeDiscountPct || 0}% → ${n.storeDiscountPct}%`);
  if (JSON.stringify(o.vouchers || []) !== JSON.stringify(n.vouchers || [])) {
    parts.push(`statement vouchers: ${(n.vouchers || []).length ? n.vouchers.map(vl).join(", ") : "none"}`);
  }
  if (num(o.minLifestyle, n.minLifestyle)) parts.push(`lifestyle rating needed ${o.minLifestyle || 0} → ${n.minLifestyle}`);
  return parts;
}
async function saveCardPlan(classCode, raw) {
  const classRef = classesCol().doc(classCode);
  const clean = cardCleanPlan(raw);
  let before = null, isNew = false;
  await fdb.runTransaction(async (t) => {
    before = null; isNew = false; // reset every attempt — this callback can be retried
    const snap = await t.get(classRef);
    if (!snap.exists) throw new Error("NO_CLASS");
    const plans = (snap.data().cardPlans || []).slice();
    const i = plans.findIndex(p => p.id === clean.id);
    if (i >= 0) { before = plans[i]; plans[i] = clean; } else { isNew = true; plans.push(clean); }
    t.update(classRef, { cardPlans: plans });
  });
  if (isNew) {
    if (!clean.archived) {
      await t29NotifyStudents(classCode, { to: "all", icon: "creditcard", tone: "navy",
        title: `Your teacher added a new credit card: ${clean.name}`,
        body: `Limit ${fmtMoney(clean.limit)}${cardHasRewards(clean) ? ", with rewards" : ""}. You can apply for it on the Bank page.`, href: "bank#cardCard" });
    }
  } else if (before) {
    const parts = cardPlanChangeParts(before, clean);
    if (parts.length) {
      const holders = await t29StudentsWhere(classCode, s => cardHeldByPlan(s, clean.id));
      await t29NotifyStudents(classCode, { to: holders, icon: "creditcard", tone: "gold",
        title: `Your teacher changed your ${clean.name} card`,
        body: parts.join("; ") + ". Changes apply to your card from your next statement, and in the store straight away.", href: "bank#cardCard" });
    }
  }
  return clean;
}
// A plan someone still holds is hidden from new applicants (archived)
// instead of deleted, so existing cards keep working.
async function removeCardPlan(classCode, planId, archiveOnly) {
  const classRef = classesCol().doc(classCode);
  let gone = null;
  await fdb.runTransaction(async (t) => {
    gone = null; // reset every attempt — this callback can be retried
    const snap = await t.get(classRef);
    if (!snap.exists) throw new Error("NO_CLASS");
    let plans = (snap.data().cardPlans || []).slice();
    const target = plans.find(p => p.id === planId);
    if (target) gone = { name: target.name, archived: !!archiveOnly };
    plans = archiveOnly ? plans.map(p => p.id === planId ? Object.assign({}, p, { archived: true }) : p) : plans.filter(p => p.id !== planId);
    t.update(classRef, { cardPlans: plans });
  });
  if (gone && gone.archived) {
    const holders = await t29StudentsWhere(classCode, s => cardHeldByPlan(s, planId));
    await t29NotifyStudents(classCode, { to: holders, icon: "creditcard", tone: "gold",
      title: `Your teacher retired the ${gone.name} card`,
      body: "It is no longer offered to new students. Your own card keeps working.", href: "bank#cardCard" });
  }
}
async function setCardLifestylePenalty(classCode, { enabled, perAmount, points }) {
  const clean = { enabled: !!enabled, perAmount: Math.max(0, Number(perAmount) || 0), points: Math.max(0, Number(points) || 0) };
  const oldCls = await getClass(classCode).catch(() => null);
  const old = (oldCls && oldCls.lifestyleConfig && oldCls.lifestyleConfig.creditCard) || { enabled: false, perAmount: 0, points: 0 };
  await classesCol().doc(classCode).update({ "lifestyleConfig.creditCard": clean });
  const desc = p => p.enabled && p.perAmount > 0 && p.points > 0 ? `lose ${p.points} lifestyle ${p.points === 1 ? "point" : "points"} for every ${fmtMoney(p.perAmount)} left unpaid` : "no lifestyle penalty";
  if (!!old.enabled !== clean.enabled || (clean.enabled && (Number(old.perAmount) !== clean.perAmount || Number(old.points) !== clean.points))) {
    const holders = await t29StudentsWhere(classCode, s => cardsHeld(s).length > 0);
    await t29NotifyStudents(classCode, { to: holders, icon: "creditcard", tone: "gold",
      title: "Your teacher changed the credit card lifestyle penalty",
      body: `Now: ${desc(clean)} (was: ${desc(old)}).`, href: "bank#cardCard" });
  }
  return clean;
}

/* ---------------- Applying, approving, closing ---------------- */
function cardLendingCheck(cls, user, plan, username, budget, score = creditScoreOf(cls, user).score) {
  const minimum = lendingMinScore(plan.minCreditScore);
  if (!lendingCreditCheck(minimum, score)) {
    return `Needs a credit score of ${minimum} or higher. ${score === null ? "No credit history yet." : `Current score: ${score}.`}`;
  }
  if (plan.checkAffordability === true) {
    const weekly = cardWeeklyCommitment(plan);
    const spare = (budget || lendingWeeklyBudget(cls, user, username)).spare;
    if (weekly > spare) return `Estimated repayments and fees of ${fmtMoney(weekly)} a week are above the available budget.`;
  }
  return "";
}

async function applyForCreditCard(username, classCode, planId) {
  const userRef = usersCol().doc(username), classRef = classesCol().doc(classCode);
  let status = "pending", planName = "", maxN = 2;
  try {
    await fdb.runTransaction(async (t) => {
      const us = await t.get(userRef), cs = await t.get(classRef);
      if (!us.exists || !cs.exists) throw new Error("NOT_FOUND");
      const user = us.data(), cls = withNewModuleDefaults(cs.data());
      if (user.role === "teacher") throw new Error("TEACHER");
      const st = cardSettings(cls);
      if (!st.enabled) throw new Error("OFF");
      const plan = cardPlanById(cls, planId);
      if (!plan || plan.archived) throw new Error("NOT_FOUND");
      planName = plan.name || "";
      maxN = cardMaxFor(cls);
      const held = cardsHeld(user);
      if (held.some(c => c.planId === planId)) throw new Error("HAS_PLAN");
      if (held.length >= maxN) throw new Error("MAX");
      if (lifestyleRatingFromData(cls, user, username) < plan.minLifestyle) throw new Error("LIFESTYLE");
      const reason = cardLendingCheck(cls, user, plan, username);
      if (reason) throw new LendingOfferError(reason);
      const fresh = st.approval === "instant" ? cardMakeActive(plan, cls, nzDateKey()) : { status: "pending", planId, appliedTs: Date.now() };
      status = fresh.status;
      user.extraCards = (user.extraCards || []).concat([fresh]);
      cardTidy(user); // decides which card is used for spending
      t.update(userRef, cardWriteFields(user));
    });
  } catch (e) {
    if (e instanceof LendingOfferError) return { ok: false, error: e.message };
    const m = { OFF: "Credit cards aren't switched on for this class.",
      HAS_PLAN: "You already have that card (or an application for it).",
      MAX: `You already have the most cards your teacher allows (${maxN}). Cancel or withdraw one before you apply for another.`,
      LIFESTYLE: "Your lifestyle rating isn't high enough for that card yet.", NOT_FOUND: "That card isn't available any more." };
    return { ok: false, error: m[e.message] || "Something went wrong. Please try again." };
  }
  if (status === "pending") await t29NotifyTeacher(classCode, "card", "req", planName);
  return { ok: true, status };
}
async function approveCreditCard(classCode, username, planId) {
  const userRef = usersCol().doc(username), classRef = classesCol().doc(classCode);
  let approvedPlan = null, forSpending = true;
  try {
    await fdb.runTransaction(async (t) => {
      approvedPlan = null; forSpending = true; // reset every attempt: this callback can be retried
      const us = await t.get(userRef), cs = await t.get(classRef);
      if (!us.exists || !cs.exists) throw new Error("NOT_FOUND");
      const user = us.data(), cls = withNewModuleDefaults(cs.data());
      const pend = cardsHeld(user).find(c => c.status === "pending" && (!planId || c.planId === planId));
      if (!pend) throw new Error("NOT_PENDING");
      const plan = cardPlanById(cls, pend.planId);
      if (!plan || plan.archived || !cardSettings(cls).enabled) throw new Error("NOT_FOUND");
      const reason = cardLendingCheck(cls, user, plan, username);
      if (reason) throw new LendingOfferError(reason);
      const active = cardMakeActive(plan, cls, nzDateKey());
      if (user.creditCard === pend) user.creditCard = active;
      else user.extraCards = (user.extraCards || []).map(c => c === pend ? active : c);
      cardTidy(user);
      forSpending = user.creditCard === active;
      t.update(userRef, cardWriteFields(user));
      approvedPlan = plan;
    });
  } catch (e) {
    return { ok: false, error: e instanceof LendingOfferError ? e.message : "Couldn't approve that card. It may have changed. Refresh and try again." };
  }
  if (approvedPlan) {
    await t29NotifyStudents(classCode, { to: username, icon: "creditcard", tone: "mint",
      title: `Your teacher approved your ${approvedPlan.name} card`,
      body: `You can spend up to ${fmtMoney(approvedPlan.limit)} on it. Find it on the Bank page.${forSpending ? "" : " Your other card is still the one used for purchases until you switch."}`, href: "bank#cardCard" });
  }
  return { ok: true };
}
async function declineCreditCard(classCode, username, planId) {
  const userRef = usersCol().doc(username);
  try {
    await fdb.runTransaction(async (t) => {
      const us = await t.get(userRef);
      if (!us.exists) throw new Error("NOT_FOUND");
      const user = us.data();
      const pend = cardsHeld(user).find(c => c.status === "pending" && (!planId || c.planId === planId));
      if (!pend) throw new Error("NOT_PENDING");
      cardRemove(user, pend);
      // Nothing else held: leave the "not approved" note the student sees on their Bank page.
      if (!cardsHeld(user).length) user.creditCard = { status: "denied", planId: pend.planId, deniedTs: Date.now() };
      cardTidy(user);
      t.update(userRef, cardWriteFields(user));
    });
  } catch (e) { return { ok: false, error: "Couldn't decline that. It may have changed. Refresh and try again." }; }
  await t29NotifyStudents(classCode, { to: username, icon: "creditcard", tone: "coral",
    title: "Your teacher declined your credit card application",
    body: "You can ask your teacher why, or apply again later.", href: "bank#cardCard" });
  return { ok: true };
}
// planId picks which card (a pending application is withdrawn, an active card is closed); without it, the spending card.
async function cancelCreditCard(username, classCode, planId) {
  const userRef = usersCol().doc(username);
  let wasPending = false;
  try {
    await fdb.runTransaction(async (t) => {
      wasPending = false; // reset every attempt: this callback can be retried
      const us = await t.get(userRef);
      if (!us.exists) throw new Error("NOT_FOUND");
      const user = us.data();
      const c = planId ? cardHeldByPlan(user, planId) : (cardIsLive(user.creditCard) ? user.creditCard : null);
      if (!c) {
        // Nothing live: just clear a leftover "not approved" note.
        if (!planId && user.creditCard && !cardIsLive(user.creditCard)) t.update(userRef, { creditCard: null });
        return;
      }
      if (c.status === "active" && (c.balance || 0) > 0.004) throw new Error("OWING");
      wasPending = c.status === "pending";
      creditArchiveCard(user, c); // its late payments stay on the student's credit history
      cardRemove(user, c);
      t.update(userRef, Object.assign(cardWriteFields(user), user.creditHistory ? { creditHistory: user.creditHistory } : {}));
    });
  } catch (e) {
    return { ok: false, error: e.message === "OWING" ? "You can only close a card once you owe nothing on it. Pay off everything you owe on that card (you can pay any time), then close it." : "Something went wrong. Please try again." };
  }
  if (wasPending) await t29NotifyTeacher(classCode, "card", "cancel", "");
  return { ok: true };
}
// Makes a card you hold the one used for purchases (Store, events, rentals...). Nothing about either card changes.
async function setPrimaryCard(username, planId) {
  const userRef = usersCol().doc(username);
  try {
    await fdb.runTransaction(async (t) => {
      const us = await t.get(userRef);
      if (!us.exists) throw new Error("NOT_FOUND");
      const user = us.data();
      const c = cardsActive(user).find(x => x.planId === planId);
      if (!c) throw new Error("NOCARD");
      if (user.creditCard === c) return;
      user.extraCards = (user.extraCards || []).map(x => x === c ? user.creditCard : x);
      user.creditCard = c;
      cardTidy(user);
      t.update(userRef, cardWriteFields(user));
    });
  } catch (e) { return { ok: false, error: "Couldn't switch cards. Refresh and try again." }; }
  return { ok: true };
}

/* ---------------- Paying the card ---------------- */
async function payCreditCard(username, classCode, amount, planId, planName) {
  amount = cardRound(amount);
  if (!(amount > 0) || !Number.isSafeInteger(Math.round(amount * 100))) return { ok: false, error: "Enter an amount greater than zero." };
  const userRef = usersCol().doc(username);
  const classRef = classesCol().doc(classCode);
  const sandbox = t29SvActive();
  let owingAfter = 0, clearedStmt = false, toStmt = 0, toNew = 0;
  try {
    await fdb.runTransaction(async (t) => {
      clearedStmt = false; toStmt = 0; toNew = 0; // reset every attempt: this callback can be retried
      const us = await t.get(userRef);
      if (!us.exists) throw new Error("NOT_FOUND");
      const user = us.data();
      const cs = await t.get(classRef);
      const cls = cs.exists ? cs.data() : null;
      if (!cls || cls.archived || cls.cvDeletionPending || user.classCode !== classCode) throw new Error("NOT_FOUND");
      const today = nzDateKey();
      const logs = [];
      cardRunAll(user, cls, today, logs);
      const card = planId ? cardsActive(user).find(c => c.planId === planId) : (cardIsActive(user) ? user.creditCard : null);
      if (!card) throw new Error("NOCARD");
      // Payments can be made any time, up to everything owed on the card.
      // They go to the CLOSED statement first (it has a due date); whatever
      // is left comes off spending that hasn't been billed yet, which makes
      // the next statement smaller.
      const owing = cardRound(card.balance || 0), rem = cardStmtRemaining(card);
      if (owing <= 0.004) throw new Error("NOOWING");
      if (amount > owing + 0.004) throw new Error("OVER_OWING");
      if ((user.balance || 0) < amount) throw new Error("BROKE");
      toStmt = Math.min(amount, rem, owing);
      if (card.stmt && toStmt > 0.004) {
        card.stmt.paid = cardRound((card.stmt.paid || 0) + toStmt);
        // Only money in by the due date counts as "on time" — it's what
        // decides interest and the late fee at the next statement.
        if (today <= card.stmt.dueKey) card.stmt.paidOnTime = cardRound((card.stmt.paidOnTime || 0) + toStmt);
        clearedStmt = cardStmtRemaining(card) <= 0.004;
      } else toStmt = 0;
      toNew = cardRound(amount - toStmt);
      card.balance = cardRound(Math.max(0, owing - amount));
      owingAfter = card.balance;
      const patch = { balance: cardRound(user.balance - amount), ...cardWriteFields(user) };
      if (!sandbox) {
        const name = cardPlanById(cls, card.planId)?.name || planName;
        const which = name ? ` (${name})` : "";
        logs.push({ type: "card-payment", amount,
          note: owingAfter <= 0.004 ? `Credit card${which} paid off` : `Credit card${which} payment: ${fmtMoney(owingAfter)} still owing` });
        const entries = cardLedgerEntries(username, logs);
        Object.assign(patch, reportFieldsForLedger(user, username, cls.txns, entries));
        t.update(classRef, { txns: appendBudgetLedger(t, classRef, cls, entries.reverse()) });
      }
      t.update(userRef, patch);
    });
  } catch (e) {
    const m = { NOCARD: "You don't have an active credit card.", NOOWING: "You don't owe anything on that card right now.", OVER_OWING: "You can only pay up to what you owe on the card.", BROKE: "You don't have enough cash for that payment." };
    return { ok: false, error: m[e.message] || "Something went wrong. Please try again." };
  }
  return { ok: true, owingAfter, clearedStmt, toStmt, toNew };
}

/* ---------------- Spending on the card ---------------- */
// Runs INSIDE the caller's transaction (see buyStoreItem). Mutates and
// returns user.creditCard; the caller writes it back.
function cardChargeInTxn(user, cls, amount, noReward) {
  if (!cardIsActive(user)) throw new Error("NOCARD");
  const card = user.creditCard, plan = cardPlanById(cls, card.planId);
  if (!plan) throw new Error("NOCARD");
  if ((card.balance || 0) + amount > plan.limit + 0.004) throw new Error("LIMIT");
  card.balance = cardRound((card.balance || 0) + amount);
  // noReward: moving money to another student isn't shopping, so it can't earn cashback.
  if (!noReward) {
    if (card.periodFixed === undefined) { const old = cardRewardOf(plan, card.periodSpend || 0); card.periodFixed = old.fixed; card.periodSteps = old.steps; } // keep what a pre-rule period already earned
    const r = cardPurchaseReward(plan, amount); // this one charge only; nothing carries over
    card.periodFixed = cardRound((card.periodFixed || 0) + r.fixed);
    card.periodSteps = (card.periodSteps || 0) + r.steps;
    card.periodSpend = cardRound((card.periodSpend || 0) + amount);
  }
  return card;
}
/* ---------------- Paying with the card: whole, split, or events ----------------
   Every student purchase that a real card could pay for goes through
   cardPayInTxn(). It decides how much lands on the card and how much comes
   out of cash. A purchase can be SPLIT ("card covers up to $X, cash pays
   the rest") when it is a big one (at least the teacher's splitMin) or when
   the card can't cover it all by itself. Perks that need the whole bill on
   the card (the class-store discount) don't apply to a split; cashback still
   comes from whatever landed on the card (periodSpend). */
function cardSplitAllowed(user, cls, total) {
  if (!cardIsActive(user)) return false;
  const plan = cardPlanById(cls, user.creditCard.planId);
  if (!plan) return false;
  const avail = cardAvailable(user.creditCard, plan);
  return avail > 0.004 && (total >= cardSettings(cls).splitMin - 0.004 || total > avail + 0.004);
}
// The account the Store pre-selects for a student ("cash" or "card").
async function setStorePayDefault(username, useCard) {
  await usersCol().doc(username).update({ storePayDefault: useCard ? "card" : "cash" });
  return { ok: true };
}
// Runs INSIDE the caller's transaction. Mutates user.creditCard (the caller
// writes it back when card > 0) and returns { card, cash }; the caller
// takes `cash` off user.balance. Only eligible purchases opt into the overdraft.
function cardPayInTxn(user, cls, total, opts, allowOverdraft = false) {
  total = cardRound(total);
  opts = opts || {};
  const cashAvailable = allowOverdraft ? arrangedCashAvailable(user, cls) : (user.balance || 0);
  if (!opts.useCard) {
    if (cashAvailable < total) throw new Error("BROKE");
    return { card: 0, cash: total };
  }
  if (!cardIsActive(user)) throw new Error("NOCARD");
  const plan = cardPlanById(cls, user.creditCard.planId);
  if (!plan) throw new Error("NOCARD");
  const avail = cardAvailable(user.creditCard, plan);
  let card = total;
  if (opts.split) {
    if (!cardSplitAllowed(user, cls, total)) throw new Error(opts.expectedCard === undefined ? "NO_SPLIT" : "SPLIT_CHANGED");
    const want = opts.cardMax === undefined || opts.cardMax === null || opts.cardMax === "" ? total : Math.max(0, cardRound(opts.cardMax));
    card = cardRound(Math.min(total, want, avail));
    // The checkout dialog gives the student a fixed card and cash breakdown.
    if (opts.expectedCard !== undefined && card !== opts.expectedCard) throw new Error("SPLIT_CHANGED");
  } else if (total > avail + 0.004) throw new Error("LIMIT");
  const cash = cardRound(total - card);
  if (cashAvailable < cash) throw new Error("BROKE");
  if (card > 0) cardChargeInTxn(user, cls, card, !!opts.noReward);
  return { card, cash };
}
// Messages for the errors only the card can raise (BROKE keeps each caller's own wording).
// Small "Pay with credit card" tick box shown next to a pay button when the
// signed-in student has an active card. `id` just has to be unique per button.
function cardPayToggleHtml(id, me, cls) {
  if (!cardIsActive(me)) return "";
  const plan = cardPlanById(cls, me.creditCard.planId);
  if (!plan) return "";
  return `<label class="cc-paytoggle"><input type="checkbox" id="ccPay-${id}"> Pay with credit card <span class="muted-small">(${fmtMoney(cardAvailable(me.creditCard, plan))} available)</span></label>`;
}
function cardPayToggleOn(id) { const el = document.getElementById("ccPay-" + id); return !!(el && el.checked); }

function cardPayError(e) {
  const m = { LIMIT: "That would go over your credit card limit.", NOCARD: "Your credit card isn't available. Pay with cash instead.",
    SPLIT_CHANGED: "The available card amount changed. Review your card and cash amounts before trying again.",
    NO_SPLIT: "Part-payments only work on bigger purchases (or when your card can't cover it all). Pay it all by card or all by cash.", NOCARD_ITEM: "That can't be paid for with a credit card." };
  return (e && m[e.message]) || null;
}
// Unexpected costs (bad random events). If the student switched on "put
// unexpected costs on my card", as much as fits goes on the card; the rest
// comes out of cash, which may go negative like any event. Mutates
// user.creditCard. Returns { card, cash }.
function cardEventsOn(user) { return cardIsActive(user) && !!user.creditCard.eventsOnCard; }
function cardRoomNow(user, cls) {
  if (!cardIsActive(user)) return 0;
  const plan = cardPlanById(cls, user.creditCard.planId);
  return plan ? cardAvailable(user.creditCard, plan) : 0;
}
function cardEventRoom(user, cls) {
  if (!cardEventsOn(user)) return 0;
  const plan = cardPlanById(cls, user.creditCard.planId);
  return plan ? cardAvailable(user.creditCard, plan) : 0;
}
function cardTakeEventCost(user, cls, loss, force) {
  loss = cardRound(loss);
  const room = force ? cardRoomNow(user, cls) : cardEventRoom(user, cls); // force: the student picked the card for this one
  const card = cardRound(Math.min(loss, room));
  if (!(card > 0)) return { card: 0, cash: loss };
  cardChargeInTxn(user, cls, card);
  return { card, cash: cardRound(loss - card) };
}
// What the student still owes on the card — counts against net worth like a loan.
function cardOwed(user) { return cardRound(cardsActive(user).reduce((s, c) => s + (c.balance || 0), 0)); }
// Charges a bad random event's cost (see revealWeeklyEvent). Teachers pay nothing.
async function takeEventCost(username, classCode, loss) {
  loss = cardRound(loss);
  const userRef = usersCol().doc(username), classRef = classesCol().doc(classCode);
  let res = { card: 0, cash: loss };
  try {
    await fdb.runTransaction(async (t) => {
      const us = await t.get(userRef), cs = await t.get(classRef);
      if (!us.exists || !cs.exists) throw new Error("NOT_FOUND");
      const user = us.data();
      if (user.role === "teacher") { res = { card: 0, cash: 0 }; return; }
      res = cardTakeEventCost(user, withNewModuleDefaults(cs.data()), loss);
      const upd = { balance: cardRound((user.balance || 0) - res.cash) };
      if (res.card > 0) upd.creditCard = user.creditCard;
      t.update(userRef, upd);
    });
  } catch (e) { return { card: 0, cash: 0, failed: true }; }
  return res;
}
// The student's own switch (Bank page): put unexpected costs on the card first.
async function setCardEventsPref(username, on) {
  await usersCol().doc(username).update({ "creditCard.eventsOnCard": !!on });
  return { ok: true };
}
// Logs a purchase that may be part or all on the card. The cash part keeps
// its normal type (so cash-flow views stay right); the card part is a
// "card-purchase" tagged with its category (cat) so budgets and reports
// still file it under Transport, Insurance, etc.
function purchaseTxnParts(username, pay, cat, txn) {
  const card = pay?.card || 0, cash = pay ? pay.cash : (Number(txn.amount) || 0);
  const cashEntry = Object.assign({ from: username }, txn, { amount: cash });
  if (!(card > 0.004)) return [cashEntry];
  const split = cash > 0.004;
  const entries = [];
  if (split) {
    cashEntry.note += ' (cash part: ' + fmtMoney(card) + ' went on the credit card)';
    entries.push(cashEntry);
  }
  entries.push({ type: "card-purchase", cat, surprise: !!txn.surprise, scheduled: !!txn.scheduled, from: username, amount: card,
    note: txn.note + ' (credit card' + (split ? ', ' + fmtMoney(cash) + ' paid in cash' : '') + ')' });
  return entries;
}

async function logPurchaseTxn(classCode, username, pay, cat, txn) {
  for (const part of purchaseTxnParts(username, pay, cat, txn)) await logTxn(classCode, part);
}
function cardVouchersOf(card, todayKey) {
  if (!card || card.status !== "active") return [];
  return (card.vouchers || []).filter(v => v.expiryKey >= todayKey && (v.kind === "percent" || (v.left || 0) > 0.004));
}
// Vouchers on the card used for spending (the one the Store charges).
function cardUsableVouchers(user, todayKey) {
  return cardIsActive(user) ? cardVouchersOf(user.creditCard, todayKey) : [];
}
function cardVoucherLabel(v) { return v.kind === "percent" ? `${v.value}% off` : `${fmtMoney(v.left !== null && v.left !== undefined ? v.left : v.value)} credit`; }
// One place that works out a class-store price, used by the checkout and
// by the price shown on the Buy button so the two can never disagree.
function cardStorePricing(user, cls, basePrice, qty, useCard, voucherId, todayKey, lifeVoucherId) {
  const lv = lifeFindVoucher(user, "store", lifeVoucherId);
  let unit = applyLifeDiscount(user, "store", basePrice, lifeVoucherId), cardPct = 0;
  if (useCard && cardIsActive(user)) {
    const plan = cardPlanById(cls, user.creditCard.planId);
    if (plan) cardPct = plan.storeDiscountPct || 0;
  }
  if (cardPct > 0) unit = unit * (1 - cardPct / 100);
  let total = cardRound(unit * qty);
  const beforeVoucher = total;
  let voucher = null;
  if (voucherId) {
    const v = cardUsableVouchers(user, todayKey).find(x => x.id === voucherId);
    if (v) {
      const saves = v.kind === "percent" ? cardRound(total * v.value / 100) : cardRound(Math.min(v.left, total));
      if (saves > 0) { voucher = { id: v.id, kind: v.kind, saves, label: cardVoucherLabel(v) }; total = cardRound(total - saves); }
    }
  }
  return { unit: cardRound(unit), total, beforeVoucher, cardPct, voucher, lifeVoucher: lv ? { id: lv.id, pct: lv.pct, name: lv.itemName } : null };
}
function cardConsumeVoucher(card, voucher) {
  if (!card || !voucher) return;
  const i = (card.vouchers || []).findIndex(v => v.id === voucher.id);
  if (i < 0) return;
  const v = card.vouchers[i];
  cardLifetimeAdd(card, "voucherSaved", voucher.saves); // counts towards "Cashback & rewards" on the Bank page
  if (v.kind === "credit") { v.left = cardRound((v.left || 0) - voucher.saves); if (v.left <= 0.004) card.vouchers.splice(i, 1); }
  else card.vouchers.splice(i, 1);
}

/* ---------------- Statements, interest, fees, cashback ---------------- */
// Late fee: once a statement's due date has passed, the minimum payment had
// to be made by then. `asOfKey` is the day we're checking from.
function cardLateCheck(card, plan, asOfKey, logs) {
  const s = card.stmt;
  if (!s || s.lateChecked || !(asOfKey > s.dueKey)) return false;
  s.lateChecked = true;
  // Tallies for the credit score: a statement is "on time" when at least the minimum is in by the due date.
  const missed = cardMinimumMissed(s);
  if (missed) { card.lateCount = cardLateTally(card, plan) + 1; card.lastLateKey = s.dueKey; }
  else if ((s.minDue || s.paidOnTime || 0) > 0.004) card.onTimeCount = (card.onTimeCount || 0) + 1;
  if (missed && plan.lateFee > 0) {
    card.balance = cardRound(card.balance + plan.lateFee);
    card.lifetime.fees = cardRound((card.lifetime.fees || 0) + plan.lateFee);
    s.lateFee = plan.lateFee;
    const lateNote = `Late payment fee. The ${fmtMoney(s.minDue)} minimum wasn't paid by ${cardDateLabel(s.dueKey)}`;
    logs.push({ type: "card-fee", amount: plan.lateFee, note: lateNote });
    cardLifetimeAdd(card, "lateFees", plan.lateFee);
  }
  return true;
}
function cardCloseStatement(user, card, plan, closeKey, logs) {
  card.lifetime = card.lifetime || { cashback: 0, interest: 0, fees: 0 };
  const prev = card.stmt;
  // Interest: charged ONLY on the part of the last statement that is still
  // unpaid right now (its closing balance minus everything paid towards it,
  // which already includes anything unpaid from earlier statements, as that
  // rolled into it). Spending made since the statement closed is never charged
  // interest, and neither is anything already paid off.
  const unpaidFromLast = prev ? cardStmtRemaining(card) : 0;
  let interest = 0, interestBase = 0;
  if (unpaidFromLast > 0.004 && plan.rate > 0 && card.balance > 0) {
    interestBase = Math.min(unpaidFromLast, card.balance);
    interest = cardRound(interestBase * plan.rate / 100);
    card.balance = cardRound(card.balance + interest);
    card.lifetime.interest = cardRound((Number(card.lifetime.interest) || 0) + interest);
    const intNote = `Interest on unpaid statement (${fmtMoney(interestBase)} still owing): ${plan.rate}% for 2 weeks`;
    logs.push({ type: "card-interest", amount: interest, note: intNote });
  }
  card.cycles = (card.cycles || 0) + 1;
  let fee = 0;
  if (plan.monthlyFee > 0 && card.cycles % 2 === 1) {
    fee = plan.monthlyFee;
    card.balance = cardRound(card.balance + fee);
    card.lifetime.fees = cardRound((Number(card.lifetime.fees) || 0) + fee);
    logs.push({ type: "card-fee", amount: fee, note: `Monthly card fee: ${plan.name}` });
    cardLifetimeAdd(card, "monthlyFees", fee);
  }
  // Cashback + spend-and-earn reward for the period just ended. It is a
  // STATEMENT CREDIT: it comes straight off the closing balance below. Only
  // if the student owes less than they earned does the rest land in cash.
  let cashback = 0, cashLeft = 0;
  const rw = cardPeriodReward(plan, card);
  if (rw.total > 0) {
    cashback = rw.total;
    const applied = Math.min(cashback, card.balance);
    cashLeft = cardRound(cashback - applied);
    card.balance = cardRound(card.balance - applied);
    card.lifetime.cashback = cardRound((Number(card.lifetime.cashback) || 0) + cashback);
    const parts = [];
    if (rw.pct > 0) parts.push(`${plan.cashbackPct}% cashback ${fmtMoney(rw.pct)}`);
    if (rw.fixed > 0) parts.push(`${fmtMoney(rw.back)} back for every ${fmtMoney(rw.every)} in a single purchase × ${rw.steps} = ${fmtMoney(rw.fixed)}`);
    const cbNote = `Cashback ${fmtMoney(cashback)} on ${fmtMoney(card.periodSpend)} spent: ${parts.join(" + ")}`;
    logs.push({ type: "card-cashback", amount: cashback, cashAmount: cashLeft, note: cbNote });
    const pctPart = Math.min(rw.pct || 0, cashback);
    cardLifetimeAdd(card, "cashbackPct", pctPart);
    cardLifetimeAdd(card, "rewardFixed", cashback - pctPart);
  }
  const nextClose = dateKeyPlusDays(closeKey, CARD_CYCLE_DAYS);
  card.vouchers = (card.vouchers || []).filter(v => v.expiryKey > closeKey).concat(cardIssueVouchers(plan, nextClose));
  const amount = cardRound(card.balance);
  card.stmt = {
    closeKey, closeTs: trustedNow().getTime(), dueKey: dateKeyPlusDays(closeKey, plan.freeDays), amount, paid: 0, paidOnTime: 0,
    minDue: cardRound(amount * plan.minPct / 100), lateChecked: amount <= 0.004,
    interest, fee, cashback, cashbackPct: rw.pct, rewardFixed: rw.fixed, rewardSteps: rw.steps, rewardBack: rw.back, rewardEvery: rw.every,
    spend: cardRound(card.periodSpend || 0), rate: plan.rate
  };
  logs.push({ type: "card-statement", amount,
    note: amount > 0.004 ? `Statement closed. Pay ${fmtMoney(amount)} by ${cardDateLabel(card.stmt.dueKey)} to avoid interest` : "Statement closed. Nothing to pay" });
  card.periodSpend = 0; card.periodFixed = 0; card.periodSteps = 0;
  card.nextCloseKey = nextClose;
  user.balance = cardRound((user.balance || 0) + cashLeft);
  return cashLeft;
}
// Brings one student's card up to date: closes every statement that's due
// (catching up if nobody opened the site) and applies a late fee when due.
function cardRunCycle(user, cls, today, logs) {
  const card = user.creditCard;
  if (!card || card.status !== "active") return false;
  const planBase = cardPlanById(cls, card.planId);
  if (!planBase) return false;
  const plan = planBase;
  card.lifetime = card.lifetime || { cashback: 0, interest: 0, fees: 0 };
  let changed = false, guard = 0;
  while (card.nextCloseKey && today >= card.nextCloseKey && guard++ < 8) {
    cardLateCheck(card, plan, card.nextCloseKey, logs);
    cardCloseStatement(user, card, plan, card.nextCloseKey, logs);
    changed = true;
  }
  if (cardLateCheck(card, plan, today, logs)) changed = true;
  return changed;
}
// Runs the statement cycle for EVERY active card the student holds. cardRunCycle() works on user.creditCard,
// so each card is put there for its turn and the spending card is put back afterwards.
function cardRunAll(user, cls, today, logs) {
  let changed = false;
  const main = user.creditCard, all = [main].concat(user.extraCards || []);
  const many = all.filter(c => c && c.status === "active").length > 1;
  all.forEach(c => {
    if (!c || c.status !== "active") return;
    const before = logs.length;
    user.creditCard = c;
    try { if (cardRunCycle(user, cls, today, logs)) changed = true; } finally { user.creditCard = main; }
    if (many) {
      const plan = cardPlanById(cls, c.planId);
      for (let i = before; i < logs.length; i++) if (plan && logs[i] && logs[i].note) logs[i].note = `${logs[i].note} (${plan.name} card)`;
    }
  });
  return changed;
}

function cardLedgerEntries(username, logs) {
  return logs.map(log => buildLedgerEntry({ ...log,
    ...((log.type === "card-cashback" || log.type === "card-statement") ? { to: username } : { from: username }) }));
}
// The credit side of the class for whoever is looking (a student: only themselves; a teacher: everyone): card
// statements first, then overdraft fees. Each part runs on its own, so a problem in one never stops the other.
async function processCreditCards(classCode) {
  let count = 0, failure = null;
  try { count += await _processCardStatements(classCode); } catch (e) { failure = e; }
  try { count += await processOverdrafts(classCode); } catch (e) { failure = failure || e; }
  if (failure) throw failure;
  return count;
}
async function _processCardStatements(classCode) {
  const cls = await getClass(classCode);
  if (!cls || cls.archived || !(cls.cardPlans || []).length) return 0;
  const selfOnly = t29SessionStudent();
  const students = selfOnly ? [await getUser(selfOnly)].filter(Boolean) : await getClassStudents(classCode, cls);
  const today = nzDateKey();
  const classRef = classesCol().doc(classCode);
  const sandbox = t29SvActive();
  let count = 0;
  for (const s of students) {
    const due = cardsActive(s).some(c => (c.nextCloseKey && today >= c.nextCloseKey) || (c.stmt && !c.stmt.lateChecked && today > c.stmt.dueKey));
    if (!due) continue;
    const ref = usersCol().doc(s.username);
    try {
      count += await fdb.runTransaction(async (t) => {
        const [snap, classSnap] = await Promise.all([t.get(ref), t.get(classRef)]);
        if (!snap.exists || !classSnap.exists) return 0;
        const user = snap.data();
        const live = classSnap.data();
        if (live.archived || live.cvDeletionPending || user.classCode !== classCode || (user.role !== "student" && !sandbox)) return 0;
        const logs = [];
        if (!cardRunAll(user, live, today, logs)) return 0;
        const patch = { balance: user.balance, ...cardWriteFields(user) };
        if (logs.length && !sandbox) {
          const entries = cardLedgerEntries(s.username, logs);
          Object.assign(patch, reportFieldsForLedger(user, s.username, live.txns, entries));
          t.update(classRef, { txns: appendBudgetLedger(t, classRef, live, entries.reverse()) });
        }
        t.update(ref, patch);
        return sandbox ? 0 : logs.length;
      });
    } catch (e) { continue; }
  }
  return count;
}

/* ===================== Overdrafts and the credit score =====================
   Two connected pieces, modelled on how a New Zealand bank treats them:

   - OVERDRAFTS. Cash (or an everyday account) can drop below $0, for example after an unexpected cost.
     Everyday accounts share the limit chosen at signup. Debt beyond that combined limit or in a
     savings account triggers the teacher's overdraft fee and credit score penalties.
     The fee is charged when an unarranged overdraft starts and again weekly. It is logged as a normal
     "account-fee", so reports, budgets and the activity list already know how to show it. Overdrafts are
     remembered on the student's doc as `creditHistory` and count against their credit score, even
     when the teacher sets the fee to $0 or switches fees off.
   - CREDIT SCORE (Centrix-style scale, 1 to 1,000). Worked out from the stored data each time (creditScoreOf), never
     stored, so it can never drift out of date. It rewards statements paid on time and a low card balance, and
     costs points for late payments and overdrafts. The teacher's dashboard shows the class average.

   The teacher's settings live inside `cardSettings` (overdraftOn, overdraftFee), so they travel with class
   templates like every other card setting. */
const CREDIT_BASE = 700, CREDIT_MIN = 1, CREDIT_MAX = 1000;
// Centrix bands (New Zealand), score out of 1,000.
const CREDIT_BANDS = [
  { min: 819, label: "Excellent", tone: "mint", overdraft: 150 },
  { min: 760, label: "Very good", tone: "lilac", overdraft: 100 },
  { min: 669, label: "Good", tone: "navy", overdraft: 50 },
  { min: 513, label: "Fair", tone: "yellow" },
  { min: 0, label: "Poor", tone: "coral" }
];
function creditBandOf(score) { return CREDIT_BANDS.find(b => score >= b.min) || CREDIT_BANDS[CREDIT_BANDS.length - 1]; }
function creditHistoryOf(user) { return (user && user.creditHistory) || {}; }

function arrangedOverdraftOffers(cls) {
  const saved = cardSettings(cls).arrangedOverdraftOffers;
  const offers = Array.isArray(saved) ? saved : CREDIT_BANDS.filter(b => b.overdraft).reverse();
  return offers.map(offer => ({
    min: lendingMinScore(offer?.min),
    overdraft: Math.round(cardNumSetting(offer?.overdraft, 0, 1000))
  }));
}

async function saveArrangedOverdraftOffers(classCode, offers) {
  const clean = arrangedOverdraftOffers({ cardSettings: { arrangedOverdraftOffers: offers } });
  await classesCol().doc(classCode).update({
    "cardSettings.arrangedOverdraftOffers": clean,
    "cardSettings.arrangedOverdraftLimits": [...new Set(clean.map(o => o.overdraft).filter(Boolean))]
  });
}

function arrangedOverdraftLimit(user) {
  const limit = user && user.role === "student" && user.arrangedOverdraftLimit;
  return Number.isInteger(limit) && limit > 0 && limit <= 1000 ? limit : 0;
}

function overdraftBalances(user, cls) {
  const logical = acctLogical(user);
  const accounts = [
    { id: "cash", balance: Number(logical.balance) || 0, everyday: true },
    { id: "savings", balance: Number(logical.savings) || 0, everyday: false },
    ...acctActiveOf(logical).map(a => ({
      id: a.id, balance: Number(a.balance) || 0, everyday: acctPlanById(cls, a.planId)?.kind === "everyday"
    }))
  ];
  let everyday = 0, other = 0;
  for (const account of accounts) {
    if (account.balance >= 0) continue;
    if (account.everyday) everyday -= account.balance;
    else other -= account.balance;
  }
  return { accounts, everyday: cardRound(everyday), other: cardRound(other) };
}

// All everyday accounts draw on the same unused credit. Positive balances
// remain available even when there is no borrowing room left.
function arrangedCashAvailable(user, cls, accountId = acctMainId(user)) {
  const { accounts, everyday } = overdraftBalances(user, cls);
  const account = accounts.find(a => a.id === accountId);
  if (!account) return 0;
  const ownMoney = Math.max(0, account.balance);
  const room = account.everyday && !acctDefaultClosed(user, accountId)
    ? Math.max(0, arrangedOverdraftLimit(user) - everyday) : 0;
  return cardRound(ownMoney + room);
}

async function setArrangedOverdraft(username, classCode, limit) {
  const userRef = usersCol().doc(username), classRef = classesCol().doc(classCode);
  try {
    await fdb.runTransaction(async t => {
      const [us, cs] = await Promise.all([t.get(userRef), t.get(classRef)]);
      if (!us.exists || !cs.exists) throw new Error("UNAVAILABLE");
      const user = us.data(), cls = cs.data();
      if (user.role !== "student" || user.classCode !== classCode || cls.archived) throw new Error("UNAVAILABLE");
      const active = arrangedOverdraftLimit(user);
      if (limit === active) return;
      if (active && limit > 0) throw new Error("ALREADY_OPEN");
      const debts = overdraftBalances(user, cls);
      if (limit === 0 && (debts.everyday > 0 || user.balance < 0)) throw new Error("OWING");
      if (limit !== 0) {
        if (!debts.accounts.some(a => a.everyday && acctOpenIdsOf(user).includes(a.id))) throw new Error("CLOSED");
        if (debts.everyday > 0 || user.balance < 0) throw new Error("OVERDRAWN");
        const score = creditScoreOf(cls, user).score;
        if (!arrangedOverdraftOffers(cls).some(b => b.overdraft === limit && limit > 0 && lendingCreditCheck(b.min, score))) throw new Error("INELIGIBLE");
      }
      t.update(userRef, { arrangedOverdraftLimit: limit });
    });
  } catch (e) {
    const errors = {
      UNAVAILABLE: "Arranged overdrafts are unavailable for this account.",
      ALREADY_OPEN: "You already have an arranged overdraft. Close it before choosing another limit.",
      OWING: "Bring your everyday accounts back to $0 before closing your overdraft.",
      CLOSED: "Open a main everyday account before signing up.",
      OVERDRAWN: "Bring your everyday accounts back to $0 before signing up.",
      INELIGIBLE: "Your current credit score doesn't qualify for that limit. Refresh Bank to see your options."
    };
    return { ok: false, error: errors[e.message] || "Couldn't save your overdraft. Refresh and try again." };
  }
  return { ok: true };
}

// Only everyday debt outside the shared limit and other account debt count here.
function creditOverdrawnBy(user, cls) {
  if (!user || user.role === "teacher") return 0;
  const { everyday, other } = overdraftBalances(user, cls);
  return cardRound(Math.max(0, everyday - arrangedOverdraftLimit(user)) + other);
}

// A card being closed takes its record with it, so its late payments are folded
// into the student's own credit history first. Runs inside the caller's transaction.
function creditArchiveCard(user, card) {
  if (!card || card.status !== "active") return;
  const h = Object.assign({}, user.creditHistory || {});
  const p = Object.assign({ late: 0, onTime: 0 }, h.past || {});
  const tally = creditCardTally(card, null, nzDateKey(), true);
  p.late += tally.late;
  p.onTime += tally.onTime;
  if (tally.lastLateKey > (p.lastLateKey || "")) p.lastLateKey = tally.lastLateKey;
  h.past = p; user.creditHistory = h;
}
// Late-payment count for a card. Cards from before this was tracked fall back on the late fees they paid.
function cardLateTally(card, plan) {
  if (card.lateCount !== undefined) return card.lateCount;
  const f = (card.lifetime && card.lifetime.lateFees) || 0;
  return f > 0 ? Math.max(1, Math.round(f / ((plan && plan.lateFee) || f))) : 0;
}
function creditCardTally(card, plan, today, closing = false) {
  let late = cardLateTally(card, plan), onTime = card.onTimeCount || 0;
  let lastLateKey = card.lastLateKey || "";
  const statement = card.stmt;
  // A read can happen before the statement job. Include the result now, then
  // let the job's stored tally take over once it has checked the statement.
  if (statement && !statement.lateChecked && statement.amount > 0.004) {
    if (today > statement.dueKey && cardMinimumMissed(statement)) {
      late++;
      lastLateKey = statement.dueKey;
    } else if ((today > statement.dueKey || closing) && (statement.minDue || statement.paidOnTime || 0) > 0.004 && !cardMinimumMissed(statement)) {
      onTime++;
    }
  }
  return { late, onTime, lastLateKey };
}

/* ---------------- Overdrafts ---------------- */
// Brings one student's overdraft record and balances up to date. Returns true
// when something changed so the caller can commit the fee and its ledger entry together.
function overdraftRun(user, cls, today, logs) {
  const st = cardSettings(cls), old = user.creditHistory || {}, h = Object.assign({}, old);
  const owed = creditOverdrawnBy(user, cls);
  if (owed > 0.004) {
    h.odWorst = Math.max(Number(h.odWorst) || 0, owed);
    let charge = false, repeat = false;
    if (!h.odSince) { h.odSince = today; h.odEvents = (h.odEvents || 0) + 1; charge = true; }
    else if (daysBetweenKeys(h.odFeeKey || h.odSince, today) >= 7) { charge = true; repeat = true; }
    h.odLastKey = today;
    if (charge) {
      h.odFeeKey = today;
      const amt = st.overdraftOn ? cardRound(Math.max(0, Number(st.overdraftFee) || 0)) : 0;
      if (amt > 0) {
        const { accounts } = overdraftBalances(user, cls);
        // Charge an account that is already overdrawn, preferring debt ineligible for the arrangement.
        const account = accounts.find(a => !a.everyday && a.balance < 0) || accounts.find(a => a.balance < 0);
        const logical = acctLogical(user), nextBalance = cardRound(account.balance - amt);
        const fields = account.id === "cash" ? { balance: nextBalance } : account.id === "savings" ? { savings: nextBalance }
          : { bankAccounts: logical.bankAccounts.map(a => a.id === account.id ? Object.assign({}, a, {
            balance: nextBalance, lifetime: Object.assign({}, a.lifetime, { fees: cardRound((a.lifetime?.fees || 0) + amt) })
          }) : a) };
        Object.assign(user, acctStoreFields(user, fields));
        h.odFees = cardRound((h.odFees || 0) + amt);
        logs.push({ type: "account-fee", feeKind: "overdraft", amount: amt,
          note: `Overdraft fee: ${acctNameOf(cls, logical, account.id) || "Cash balance"} · ${fmtMoney(owed)} unarranged${repeat ? ", still overdrawn after a week" : ""}` });
      }
    }
  } else if (h.odSince) {
    h.odDays = (h.odDays || 0) + Math.max(1, daysBetweenKeys(h.odSince, today));
    h.odClearedKey = today; h.odSince = null;
  } else return false;
  user.creditHistory = h;
  return JSON.stringify(h) !== JSON.stringify(old);
}
async function processOverdrafts(classCode) {
  const cls = await getClass(classCode);
  if (!cls || cls.archived) return 0;
  const selfOnly = t29SessionStudent();
  const students = selfOnly ? [await getUser(selfOnly)].filter(Boolean) : await getClassStudents(classCode, cls);
  const today = nzDateKey();
  const classRef = classesCol().doc(classCode);
  let count = 0;
  for (const s of students) {
    if (!s || s.role !== "student") continue;
    if (!(creditOverdrawnBy(s, cls) > 0.004) && !(s.creditHistory && s.creditHistory.odSince)) continue;
    const ref = usersCol().doc(s.username);
    try {
      count += await fdb.runTransaction(async (t) => {
        const snap = await t.get(ref);
        const cs = await t.get(classRef);
        if (!snap.exists || !cs.exists) return 0;
        const user = snap.data();
        const liveCls = cs.data(), logs = [];
        if (user.role !== "student" || user.classCode !== classCode || liveCls.archived) return 0;
        if (!overdraftRun(user, liveCls, today, logs)) return 0;
        const fields = { creditHistory: user.creditHistory };
        if (logs.length) {
          const entries = logs.map(log => Object.assign({ id: uid("t"), from: s.username, date: nowStr(), ts: trustedNow().getTime() }, log));
          _autoAppendTxns(liveCls, entries, t, classRef);
          fields.balance = user.balance;
          fields.savings = user.savings || 0;
          if (Array.isArray(user.bankAccounts)) fields.bankAccounts = user.bankAccounts;
          fields.reportAccounting = reportAccountingView(Object.assign({ username: s.username }, user), liveCls.txns);
          t.update(classRef, { txns: liveCls.txns });
        }
        t.update(ref, fields);
        return logs.length;
      });
    } catch (e) { continue; }
  }
  return count;
}

/* ---------------- The credit score ---------------- */
// Returns { score, band, factors: [{ id, label, pts, detail }], tips, stats }. Starts at 700 ("Good"); a clean
// record with every statement paid on time and a low balance can reach 1,000.
function creditScoreOf(cls, user) {
  const h = creditHistoryOf(user), today = nzDateKey(), cards = cardsActive(user), past = h.past || {};
  const factors = [], tips = [];
  let score = CREDIT_BASE, lastBad = "";
  const bump = k => { if (k && k > lastBad) lastBad = k; };
  const add = (id, label, pts, detail) => { pts = Math.round(pts); score += pts; factors.push({ id, label, pts, detail }); };
  const n = (c, w) => `${c} ${w}${c === 1 ? "" : "s"}`;

  let onTime = past.onTime || 0, late = past.late || 0;
  let limit = 0, owing = 0, overdueNow = false, hasCardPaymentHistory = false;
  bump(past.lastLateKey);
  cards.forEach(c => {
    const plan = cardPlanById(cls, c.planId);
    const tally = creditCardTally(c, plan, today);
    late += tally.late; onTime += tally.onTime;
    bump(tally.lastLateKey);
    if (cardMinimumOverdue(c, today)) overdueNow = true;
    const hasHistory = tally.onTime > 0 || tally.late > 0;
    if (hasHistory) hasCardPaymentHistory = true;
    if (plan && (hasHistory || c.balance > 0.004)) limit += plan.limit;
    owing += c.balance || 0;
  });

  // 1. Paying the card on time (a statement counts as on time when at least the minimum is in by the due date)
  if (onTime > 0) add("ontime", "Statements paid on time", Math.min(200, onTime * 20), `${n(onTime, "statement")} paid on time (up to +200)`);
  if (late > 0) add("late", "Late card payments", -Math.min(330, late * 110), `${n(late, "statement")} without the minimum paid by the due date`);
  if (overdueNow) add("overdue", "Card minimum overdue", -80, "A required minimum payment is still owing");

  // 2. How much of the card limit is in use
  const util = limit > 0 ? owing / limit : 0;
  if (limit > 0) {
    const pct = Math.round(util * 100);
    if (util <= 0.1 && hasCardPaymentHistory) add("util", "Low card balance", 80, `${pct}% of the limit on cards with activity`);
    else if (util <= 0.3 && hasCardPaymentHistory) add("util", "Card balance", 60, `${pct}% of the limit on cards with activity`);
    else if (util <= 0.5) add("util", "Card balance", 0, `${pct}% of the limit on cards with activity`);
    else if (util <= 0.75) add("util", "High card balance", -70, `${pct}% of your limit in use`);
    else add("util", "Very high card balance", -140, `${pct}% of your limit in use`);
  }

  // 3. Overdrafts
  const oweNow = creditOverdrawnBy(user, cls);
  const odEvents = h.odEvents || 0;
  const odDays = (h.odDays || 0) + (h.odSince ? Math.max(0, daysBetweenKeys(h.odSince, today)) : 0);
  bump(h.odLastKey); bump(h.odClearedKey);
  if (oweNow > 0.004) { bump(today); add("odnow", "Unarranged overdraft", -140, `${fmtMoney(oweNow)} outside your arranged limit`); }
  if (odEvents > 0) add("odhist", "Past unarranged overdrafts", -Math.min(180, odEvents * 36), `Overdrawn ${n(odEvents, "time")}`);
  if (odDays >= 14) add("oddays", "Long overdrafts", -40, `${n(odDays, "day")} overdrawn in total`);

  // Loans already record their agreed due date and the date they were fully paid.
  const onTimeLoanDates = [];
  let loansLate = 0, loanOverdue = false;
  for (const loan of user?.loans || []) {
    if (loan.kind === "student" || !loan.dueDate) continue;
    if (loan.status === "paid" && loan.paidDate) {
      if (loan.paidDate <= loan.dueDate) onTimeLoanDates.push(loan.paidDate);
      else { loansLate++; bump(loan.paidDate); }
    } else if (loan.status === "active" && loan.owed > 0 && today > loan.dueDate) {
      loansLate++;
      loanOverdue = true;
    }
  }
  let loansOnTime = 0, lastCountedPayoff = "";
  // Count a completed payoff even if it was early. Leave a full seven days
  // between points so a repeat payoff over a weekend does not count twice.
  for (const date of onTimeLoanDates.sort()) {
    if (!lastCountedPayoff || daysBetweenKeys(lastCountedPayoff, date) >= 7) {
      loansOnTime++;
      lastCountedPayoff = date;
    }
  }
  if (loansOnTime) add("loans-paid", "Bank loans repaid on time", Math.min(100, loansOnTime * 25), `${n(loansOnTime, "payoff")} counted. Only one counts in seven days.`);
  if (loansLate) add("loans-late", "Late bank loans", -Math.min(180, loansLate * 60), `${n(loansLate, "loan")} past the agreed date`);

  // 4. A clean record earns a bonus; after a slip, every clean week wins some points back
  const anyBad = late > 0 || loansLate > 0 || odEvents > 0 || oweNow > 0.004;
  const bad = oweNow > 0.004 || overdueNow || loanOverdue;
  if (!anyBad && onTime + loansOnTime >= 2) add("clean", "Clean borrowing record", 60, "No late payments or overdrafts");
  else if (anyBad && !bad && lastBad) {
    const weeks = Math.floor(daysBetweenKeys(lastBad, today) / 7);
    if (weeks > 0) add("streak", "Recovering", Math.min(80, weeks * 16), `${n(weeks, "week")} with no new problems (up to +80)`);
  }

  const hasHistory = onTime > 0 || loansOnTime > 0 || anyBad;
  score = hasHistory ? Math.max(CREDIT_MIN, Math.min(CREDIT_MAX, score)) : null;

  if (oweNow > 0.004) tips.push("Pay back the unarranged amount to stop the overdraft fees. Move money from savings or put your next pay towards it.");
  if (overdueNow) tips.push("Pay the part of your card minimum that's still overdue.");
  if (loanOverdue) tips.push("Pay off any bank loan that is past its agreed date.");
  if (limit > 0 && util > 0.3) tips.push("Pay your card down to under 30% of its limit.");
  if (!tips.length) tips.push(!hasHistory
    ? "Pay the minimum on an existing card statement on time, or repay a bank loan by its due date, to build a record."
    : cards.length
    ? "Keep paying your statements on time. Each one adds points, up to +200."
    : "A credit card can help your score if you pay it on time and keep the balance low. Unarranged overdrafts cost points.");
  return { score, band: hasHistory ? creditBandOf(score) : null, factors: hasHistory ? factors : [], tips,
    stats: { onTime, late, loansLate, util, oweNow, odEvents, limit, owing: cardRound(owing), hasCard: cards.length > 0 } };
}
// The whole class at a glance: { avg, n, band } (avg is null when there are no students yet).
function creditClassAverage(cls, students) {
  const list = (students || []).filter(s => s && s.role !== "teacher")
    .map(s => creditScoreOf(cls, s).score).filter(score => score !== null);
  if (!list.length) return { avg: null, n: 0, band: null };
  const avg = Math.round(list.reduce((sum, score) => sum + score, 0) / list.length);
  return { avg, n: list.length, band: creditBandOf(avg) };
}

// What the budget needs to know about a student's card (null = no card).
function cardBudgetInfoOf(cls, c) {
  if (!c || c.status !== "active") return null;
  const plan = cardPlanById(cls, c.planId);
  if (!plan) return null;
  const stmtRemaining = cardStmtRemaining(c);
  return {
    plan, limit: plan.limit, balance: cardRound(c.balance || 0), available: cardAvailable(c, plan),
    stmtRemaining, unbilled: cardRound(Math.max(0, (c.balance || 0) - stmtRemaining)),
    dueKey: c.stmt ? c.stmt.dueKey : null, nextCloseKey: c.nextCloseKey, periodSpend: cardRound(c.periodSpend || 0),
    cashbackSoFar: cardPeriodReward(plan, c).total, cashbackLifetime: cardRound((c.lifetime && c.lifetime.cashback) || 0)
  };
}

// The spending card's numbers, plus `others` (the same for every other active card the student holds).
function cardBudgetInfo(cls, user) {
  if (!cardIsActive(user)) return null;
  const main = cardBudgetInfoOf(cls, user.creditCard);
  if (!main) return null;
  main.others = (user.extraCards || []).map(c => cardBudgetInfoOf(cls, c)).filter(Boolean);
  return main;
}

const CARD_MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
function cardDateLabel(key) {
  if (!key) return "";
  const d = new Date(dateKeyToUTC(key));
  return `${DAY_NAMES[d.getUTCDay()]} ${d.getUTCDate()} ${CARD_MONTHS[d.getUTCMonth()]}`;
}


/* ===================== Bank accounts (extra everyday + savings accounts) =====================
   The class always has the two original accounts: the cash balance (`balance`,
   what the rest of the site spends from) and the Savings Account (`savings`,
   paid at cls.interestRate). On top of those a teacher can offer any number of
   account PLANS (class doc: `accountPlans`, `accountSettings`) and a student
   opens the ones they like (their own doc: `bankAccounts`). Money moves between
   the cash balance and any account with moveBankMoney().

   Each plan is either "everyday" or "savings" and can set: an interest rate
   (% every time interest is paid, on the class's normal interest schedule), a
   bonus rate for a period with no withdrawals, a minimum balance to earn
   interest, an account fee (with a balance that waives it), a fee per
   withdrawal, a cap on withdrawals per interest period, a balance cap, and a
   minimum lifestyle tier. Interest and fees are worked out inside
   computeInterestCredit(), so every path that pays interest handles accounts
   too. Screens: accounts.js. */
const ACCT_DEFAULT_SETTINGS = { enabled: true, approval: "instant", maxEveryday: 2, maxSavings: 3 };
const ACCT_KINDS = ["everyday", "savings"];

function acctRound(n) { return Math.round((Number(n) || 0) * 100) / 100; }
function acctSettings(cls) { return Object.assign({}, ACCT_DEFAULT_SETTINGS, (cls && cls.accountSettings) || {}); }
function acctPlansOf(cls) { return ((cls && cls.accountPlans) || []).filter(p => !p.archived); }
function acctPlanById(cls, id) { return ((cls && cls.accountPlans) || []).find(p => p.id === id) || null; }
function acctListOf(user) { return Array.isArray(user && user.bankAccounts) ? user.bankAccounts : []; }
function acctActiveOf(user) { return acctListOf(user).filter(a => a.status === "active"); }
function acctTotalOf(user) { return acctRound(acctActiveOf(user).reduce((s, a) => s + (Number(a.balance) || 0), 0)); }

/* ---- The two original accounts can be closed too ----
   Every student starts with a Cash balance (id "cash", the everyday account the rest of the site pays into and
   spends from) and a Savings Account (id "savings"). Closing either one sets a flag in `closedDefaults`
   ({ cash: true } / { savings: true }) and moves its money to another open account.
   A flagged account only counts as closed while it is EMPTY. The rest of the site pays wages, refunds and
   classmates' payments straight into `balance` and spends straight out of it, so if money ever lands in a
   closed account it simply counts as open again: nothing is ever hidden from the student, and no other page
   needs to know about any of this. (acctReviveDefaults() tidies the flag the next time the Bank page loads.) */
function acctClosedMap(user) { const c = user && user.closedDefaults; return c && typeof c === "object" ? c : {}; }
function acctDefaultClosed(user, id) {
  if (id !== "cash" && id !== "savings") return false;
  if (!acctClosedMap(user)[id]) return false;
  const L = acctLogical(user); // the Cash account's own money (see "Main account" below)
  return !((Number(id === "cash" ? L.balance : L.savings) || 0) > 0.004);
}
// True when the account that payments come out of (the main account) is the original Cash balance AND that is closed.
function acctMainClosed(user) { return acctMainId(user) === "cash" && acctDefaultClosed(user, "cash"); }

/* ---- Main account ----
   Each student can pick one of their open EVERYDAY accounts as their "main" account (user.mainAccount: "cash" or an
   extra account's id; Cash is the default). Everything on the site that pays or spends reads and writes the user's
   plain `balance` field, so rather than touch every one of those, picking a main account makes `balance` hold the
   MAIN account's money. The original Cash account's money then lives in the chosen account's entry in bankAccounts,
   and the two swap places. Pay, purchases, refunds and classmates' payments therefore all use the main account with no
   other change. Only the account screens and moves need to know: they work on the "logical" view from acctLogical()
   (balance = real Cash, each account entry = that account's own money) and save with acctStoreFields().
   If the main account is closed or can't be found, mainAccount is ignored and Cash is main again. */
function acctMainId(user) {
  const id = user && user.mainAccount;
  if (!id || id === "cash") return "cash";
  return acctActiveOf(user).some(a => a.id === id) ? id : "cash";
}
function _acctSwap(user) { // swapping twice puts everything back
  const m = acctMainId(user);
  if (m === "cash") return user;
  const out = Object.assign({}, user);
  const list = acctListOf(user).map(a => Object.assign({}, a));
  const e = list.find(a => a.id === m);
  out.balance = e.balance || 0;
  e.balance = user.balance || 0;
  out.bankAccounts = list;
  return out;
}
// The user as the account screens see it: balance = the real Cash account, every bankAccounts entry = its own money.
// Safe to call on something that is already a logical view.
function acctLogical(user) {
  if (!user || user.__logical) return user;
  const out = _acctSwap(user);
  const res = out === user ? Object.assign({}, user) : out;
  Object.defineProperty(res, "__logical", { value: true, enumerable: false });
  return res;
}
// Turns fields worked out on the logical view (balance / savings / bankAccounts / closedDefaults …) into what to write
// to the stored doc. `raw` is the stored user. Unchanged when Cash is the main account.
function acctStoreFields(raw, upd) {
  if (acctMainId(raw) === "cash") return upd;
  const next = Object.assign({}, raw.__logical ? raw : acctLogical(raw), upd, { mainAccount: raw.mainAccount });
  const stored = _acctSwap(next);
  const out = Object.assign({}, upd, { balance: stored.balance, bankAccounts: stored.bankAccounts });
  if (acctMainId(next) === "cash") out.mainAccount = "cash"; // the main account was closed: Cash is main again
  return out;
}
// Which account a payment option means. "cash" has always meant "the account payments come out of", which is now the
// main account. "cashacct" is the real Cash account when another account is main.
function acctPaySources(me, cls) {
  const main = acctMainId(me), out = [];
  anwOpenAccounts(me, cls).forEach(c => {
    if (c.id === main) out.unshift(Object.assign({}, c, { id: "cash", isMain: true }));
    else if (c.id === "cash") out.push(Object.assign({}, c, { id: "cashacct" }));
    else out.push(c);
  });
  return out;
}
function acctSrcToLogical(id) { return id === "cashacct" ? "cash" : id; }
// Name of whatever a payment-source id points at ("cash" = the main account).
function acctSrcName(cls, user, id) {
  if (id === "cash") { const m = acctMainId(user); return m === "cash" ? (acctMainClosed(user) ? "" : "Cash balance") : acctNameOf(cls, user, m); }
  if (id === "cashacct") return acctDefaultClosed(user, "cash") ? "" : "Cash balance";
  return acctNameOf(cls, user, id);
}
// True when a closed original account has since had money land in it, so its closed flag is out of date.
function acctNeedsRevive(user) { const m = acctClosedMap(user); return ["cash", "savings"].some(id => m[id] && !acctDefaultClosed(user, id)); }
// Ids of every account the student can use right now: "cash", "savings" (unless closed) and each active extra account.
function acctOpenIdsOf(user) {
  const ids = [];
  if (!acctDefaultClosed(user, "cash")) ids.push("cash");
  if (!acctDefaultClosed(user, "savings")) ids.push("savings");
  acctActiveOf(user).forEach(a => ids.push(a.id));
  return ids;
}
function acctLast4(a) { // a stable, made-up last 4 digits from the account id
  let h = 0; String((a && a.id) || "0").split("").forEach(c => { h = (h * 31 + c.charCodeAt(0)) % 10000; });
  return String(h).padStart(4, "0");
}
function acctCleanPlan(p) {
  const num = (v, min, max, dflt) => { let n = Number(v); if (!isFinite(n)) n = dflt; return Math.min(max, Math.max(min, n)); };
  const kind = ACCT_KINDS.includes(p.kind) ? p.kind : "everyday";
  const sav = kind === "savings";
  return {
    id: p.id || uid("ac"),
    name: String(p.name || "").trim().slice(0, 40) || (sav ? "Savings account" : "Everyday account"),
    kind,
    blurb: String(p.blurb || "").trim().slice(0, 90),
    theme: CARD_THEME_IDS.includes(p.theme) ? p.theme : "",
    rate: acctRound(num(p.rate, 0, 100, 0)),
    bonusRate: sav ? acctRound(num(p.bonusRate, 0, 100, 0)) : 0,
    minBalance: acctRound(num(p.minBalance, 0, 1000000, 0)),
    fee: acctRound(num(p.fee, 0, 10000, 0)),
    feeWaiveAt: acctRound(num(p.feeWaiveAt, 0, 10000000, 0)),
    withdrawFee: acctRound(num(p.withdrawFee, 0, 10000, 0)),
    maxWithdrawals: sav ? Math.floor(num(p.maxWithdrawals, 0, 100, 0)) : 0,
    maxBalance: acctRound(num(p.maxBalance, 0, 100000000, 0)),
    minLifestyle: Math.floor(num(p.minLifestyle, 0, 100000, 0)),
    archived: !!p.archived
  };
}
function acctPlanChangeParts(o, n) {
  const m = fmtMoney, parts = [];
  const num = (a, b) => (Number(a) || 0) !== (Number(b) || 0);
  if (o.name !== n.name) parts.push(`renamed to ${n.name}`);
  if (num(o.rate, n.rate)) parts.push(`interest ${o.rate || 0}% → ${n.rate}%`);
  if (num(o.bonusRate, n.bonusRate)) parts.push(`no-withdrawal bonus ${o.bonusRate || 0}% → ${n.bonusRate}%`);
  if (num(o.minBalance, n.minBalance)) parts.push(`balance needed to earn interest ${m(o.minBalance || 0)} → ${m(n.minBalance)}`);
  if (num(o.fee, n.fee)) parts.push(`account fee ${m(o.fee || 0)} → ${m(n.fee)}`);
  if (num(o.feeWaiveAt, n.feeWaiveAt)) parts.push(n.feeWaiveAt > 0 ? `fee waived from ${m(n.feeWaiveAt)}` : "fee is no longer waived");
  if (num(o.withdrawFee, n.withdrawFee)) parts.push(`withdrawal fee ${m(o.withdrawFee || 0)} → ${m(n.withdrawFee)}`);
  if (num(o.maxWithdrawals, n.maxWithdrawals)) parts.push(`withdrawals per interest period ${o.maxWithdrawals || "unlimited"} → ${n.maxWithdrawals || "unlimited"}`);
  if (num(o.maxBalance, n.maxBalance)) parts.push(`balance cap ${o.maxBalance ? m(o.maxBalance) : "none"} → ${n.maxBalance ? m(n.maxBalance) : "none"}`);
  return parts;
}

/* ---------------- Teacher: settings + plans ---------------- */
async function saveAccountSettings(classCode, s) {
  const lim = v => Math.min(10, Math.max(0, Math.floor(Number(v) || 0)));
  const clean = {
    enabled: !!s.enabled,
    approval: s.approval === "teacher" ? "teacher" : "instant",
    maxEveryday: lim(s.maxEveryday),
    maxSavings: lim(s.maxSavings)
  };
  const oldCls = await getClass(classCode).catch(() => null);
  const old = acctSettings(oldCls);
  await classesCol().doc(classCode).update({ accountSettings: clean });
  const msgs = [];
  if (old.enabled !== clean.enabled) msgs.push(clean.enabled ? "extra bank accounts are now switched on" : "extra bank accounts are now switched off");
  if (old.approval !== clean.approval) msgs.push(clean.approval === "instant" ? "new accounts are now opened instantly" : "new accounts now need teacher approval");
  if (old.maxEveryday !== clean.maxEveryday) msgs.push(`you can hold up to ${clean.maxEveryday} extra everyday account${clean.maxEveryday === 1 ? "" : "s"}`);
  if (old.maxSavings !== clean.maxSavings) msgs.push(`you can hold up to ${clean.maxSavings} extra savings account${clean.maxSavings === 1 ? "" : "s"}`);
  if (msgs.length) {
    await t29NotifyStudents(classCode, { to: "all", icon: "piggy", tone: "gold",
      title: "Your teacher changed the bank account settings", body: msgs.join("; ") + ".", href: "bank#acctCard" });
  }
  return clean;
}
async function saveAccountPlan(classCode, raw, { ifMissing = false } = {}) {
  const classRef = classesCol().doc(classCode);
  const clean = acctCleanPlan(raw);
  let before = null, isNew = false;
  const saved = await fdb.runTransaction(async (t) => {
    before = null; isNew = false; // reset every attempt — this callback can be retried
    const snap = await t.get(classRef);
    if (!snap.exists) throw new Error("NO_CLASS");
    const plans = (snap.data().accountPlans || []).slice();
    if (ifMissing && plans.some(p => !p.archived && p.name.toLowerCase() === clean.name.toLowerCase())) return false;
    const i = plans.findIndex(p => p.id === clean.id);
    if (i >= 0) { before = plans[i]; plans[i] = clean; } else { isNew = true; plans.push(clean); }
    t.update(classRef, { accountPlans: plans });
    return true;
  });
  if (!saved) return null;
  if (isNew) {
    if (!clean.archived) {
      await t29NotifyStudents(classCode, { to: "all", icon: "piggy", tone: "navy",
        title: `Your teacher added a new account: ${clean.name}`,
        body: `${clean.kind === "savings" ? "A savings account" : "An everyday account"}${clean.rate > 0 ? ` paying ${clean.rate}% interest` : ""}. You can open it on the Bank page.`, href: "bank#acctCard" });
    }
  } else if (before) {
    const parts = acctPlanChangeParts(before, clean);
    if (parts.length) {
      const holders = await t29StudentsWhere(classCode, s => acctListOf(s).some(a => a.planId === clean.id && (a.status === "active" || a.status === "pending")));
      await t29NotifyStudents(classCode, { to: holders, icon: "piggy", tone: "gold",
        title: `Your teacher changed the ${clean.name} account`,
        body: parts.join("; ") + ". Changes apply from the next interest payment (withdrawal and balance rules apply straight away).", href: "bank#acctCard" });
    }
  }
  return clean;
}
// A plan someone holds is hidden from new students (archived) instead of deleted, so existing accounts keep working.
async function removeAccountPlan(classCode, planId, archiveOnly) {
  const classRef = classesCol().doc(classCode);
  const gone = await fdb.runTransaction(async (t) => {
    const snap = await t.get(classRef);
    if (!snap.exists) throw new Error("NO_CLASS");
    const cls = snap.data();
    const plans = cls.accountPlans || [];
    const target = plans.find(p => p.id === planId);
    if (!target) return null;
    // An account can be opened between the roster render and this click.
    // Reading the roster accounts here makes deletion retry against the
    // new holder before it can remove the terms of an active plan.
    let archived = !!archiveOnly;
    if (!archived) {
      const students = await Promise.all([...new Set(cls.students || [])].map(name => t.get(usersCol().doc(name))));
      archived = students.some(student => student.exists && acctListOf(student.data()).some(a =>
        a.planId === planId && (a.status === "active" || a.status === "pending")));
    }
    const next = archived ? plans.map(p => p.id === planId ? { ...p, archived: true } : p) : plans.filter(p => p.id !== planId);
    t.update(classRef, { accountPlans: next });
    return { name: target.name, archived };
  });
  if (gone && gone.archived) {
    const holders = await t29StudentsWhere(classCode, s => acctListOf(s).some(a => a.planId === planId && (a.status === "active" || a.status === "pending")));
    await t29NotifyStudents(classCode, { to: holders, icon: "piggy", tone: "gold",
      title: `Your teacher retired the ${gone.name} account`,
      body: "It is no longer offered to new students. Your own account keeps working.", href: "bank#acctCard" });
  }
  return gone;
}

/* ---------------- Student: open, approve, close ---------------- */
async function openBankAccount(username, classCode, planId) {
  const userRef = usersCol().doc(username), classRef = classesCol().doc(classCode);
  let status = "pending", planName = "";
  try {
    await fdb.runTransaction(async (t) => {
      const us = await t.get(userRef), cs = await t.get(classRef);
      if (!us.exists || !cs.exists) throw new Error("NOT_FOUND");
      const user = us.data(), cls = withNewModuleDefaults(cs.data());
      if (user.role === "teacher") throw new Error("TEACHER");
      const st = acctSettings(cls);
      if (!st.enabled) throw new Error("OFF");
      const plan = acctPlanById(cls, planId);
      if (!plan || plan.archived) throw new Error("NOT_FOUND");
      planName = plan.name || "";
      const list = acctListOf(user).slice();
      if (list.some(a => a.planId === planId && (a.status === "active" || a.status === "pending"))) throw new Error("HAS_IT");
      const sameKind = list.filter(a => (a.status === "active" || a.status === "pending") && (acctPlanById(cls, a.planId) || {}).kind === plan.kind).length;
      if (sameKind >= (plan.kind === "savings" ? st.maxSavings : st.maxEveryday)) throw new Error("MAX");
      if (lifestyleRatingFromData(cls, user, username) < plan.minLifestyle) throw new Error("LIFESTYLE");
      const base = { id: uid("ac"), planId, appliedTs: Date.now(), balance: 0, wd: 0, lifetime: { interest: 0, fees: 0 } };
      if (st.approval === "instant") { status = "active"; list.push(Object.assign(base, { status: "active", openedKey: nzDateKey() })); }
      else { status = "pending"; list.push(Object.assign(base, { status: "pending" })); }
      t.update(userRef, { bankAccounts: list });
    });
  } catch (e) {
    const m = { OFF: "Extra bank accounts aren't switched on for this class.", HAS_IT: "You already have that account.",
      MAX: "You've reached the limit for that kind of account. Close one you don't use first.",
      LIFESTYLE: "Your lifestyle rating isn't high enough for that account yet.", NOT_FOUND: "That account isn't available any more." };
    return { ok: false, error: m[e.message] || "Something went wrong. Please try again." };
  }
  if (status === "pending") await t29NotifyTeacher(classCode, "account", "req", planName);
  return { ok: true, status };
}
async function approveBankAccount(classCode, username, accountId) {
  const userRef = usersCol().doc(username), classRef = classesCol().doc(classCode);
  let plan = null;
  try {
    await fdb.runTransaction(async (t) => {
      plan = null;
      const us = await t.get(userRef), cs = await t.get(classRef);
      if (!us.exists || !cs.exists) throw new Error("NOT_FOUND");
      const cls = withNewModuleDefaults(cs.data());
      const list = acctListOf(us.data()).map(a => Object.assign({}, a));
      const a = list.find(x => x.id === accountId && x.status === "pending");
      if (!a) throw new Error("NOT_PENDING");
      plan = acctPlanById(cls, a.planId);
      if (!plan) throw new Error("NOT_FOUND");
      a.status = "active"; a.openedKey = nzDateKey();
      t.update(userRef, { bankAccounts: list });
    });
  } catch (e) { return { ok: false, error: "Couldn't approve that account. It may have changed. Refresh and try again." }; }
  if (plan) await t29NotifyStudents(classCode, { to: username, icon: "piggy", tone: "mint",
    title: `Your teacher approved your ${plan.name} account`, body: "It's open now. Find it on the Bank page and move some money in.", href: "bank#acctCard" });
  return { ok: true };
}
async function declineBankAccount(classCode, username, accountId) {
  const userRef = usersCol().doc(username);
  let name = "account";
  try {
    await fdb.runTransaction(async (t) => {
      const us = await t.get(userRef);
      if (!us.exists) throw new Error("NOT_FOUND");
      const list = acctListOf(us.data());
      if (!list.some(x => x.id === accountId && x.status === "pending")) throw new Error("NOT_PENDING");
      t.update(userRef, { bankAccounts: list.filter(x => x.id !== accountId) });
    });
  } catch (e) { return { ok: false, error: "Couldn't decline that. It may have changed. Refresh and try again." }; }
  await t29NotifyStudents(classCode, { to: username, icon: "piggy", tone: "coral",
    title: "Your teacher declined an account application", body: "You can ask your teacher why, or apply for a different account.", href: "bank#acctCard" });
  return { ok: true };
}
// Withdraw a waiting application (balance is always $0 while pending).
async function cancelBankAccountApplication(username, accountId) {
  const userRef = usersCol().doc(username);
  let wasPending = false, ccode = null;
  try {
    await fdb.runTransaction(async (t) => {
      wasPending = false; // reset every attempt: this callback can be retried
      const us = await t.get(userRef);
      if (!us.exists) return;
      const list = acctListOf(us.data());
      wasPending = list.some(x => x.id === accountId && x.status === "pending");
      ccode = us.data().classCode;
      t.update(userRef, { bankAccounts: list.filter(x => !(x.id === accountId && x.status === "pending")) });
    });
  } catch (e) { return { ok: false, error: "Something went wrong. Please try again." }; }
  if (wasPending) await t29NotifyTeacher(ccode, "account", "cancel", "");
  return { ok: true };
}
// Closing an account moves whatever is left in it to another open account the student picks (cash by default).
// accountId can be an extra account's id or one of the two original accounts, "cash" / "savings".
// A student always keeps at least one account open, so there is somewhere for their money to be.
async function closeBankAccount(username, classCode, accountId, destId, expectedBalance) {
  const userRef = usersCol().doc(username), classRef = classesCol().doc(classCode);
  let moved = 0, srcName = "", destName = "", cashDir = "";
  try {
    await fdb.runTransaction(async (t) => {
      moved = 0; srcName = ""; destName = ""; cashDir = "";
      const us = await t.get(userRef), cs = await t.get(classRef);
      if (!us.exists || !cs.exists) throw new Error("NOT_FOUND");
      const raw = us.data(), cls = withNewModuleDefaults(cs.data());
      if (raw.role === "teacher" || raw.classCode !== classCode || cls.archived || cls.cvDeletionPending) throw new Error("NOT_FOUND");
      const user = acctLogical(raw), mainL = acctMainId(raw);
      if (accountId === mainL && arrangedOverdraftLimit(raw)) throw new Error("ARRANGED");
      const list = acctListOf(user).map(a => Object.assign({}, a));
      const isDefault = accountId === "cash" || accountId === "savings";
      const src = isDefault ? null : list.find(x => x.id === accountId && x.status === "active");
      if (isDefault ? acctDefaultClosed(user, accountId) : !src) throw new Error("NOT_FOUND");
      const open = acctOpenIdsOf(user).filter(id => id !== accountId);
      if (!open.length) throw new Error("LAST");
      let bal = acctRound(user.balance || 0), sav = acctRound(user.savings || 0);
      moved = accountId === "cash" ? bal : accountId === "savings" ? sav : acctRound(src.balance || 0);
      if (moved < 0) throw new Error("NEGATIVE");
      if (expectedBalance != null && expectedBalance !== moved) throw new Error("BALANCE_CHANGED");
      srcName = accountId === "cash" ? "Cash balance" : accountId === "savings" ? "Savings Account" : ((acctPlanById(cls, src.planId) || {}).name || "account");
      if (moved > 0) {
        // Where the money goes: the one picked, otherwise cash, then an everyday account, then whatever is open.
        if (destId && !open.includes(destId)) throw new Error("DEST_CLOSED");
        let to = destId;
        if (!to) {
          const everyday = open.find(id => id !== "cash" && id !== "savings" && ((acctPlanById(cls, (list.find(a => a.id === id) || {}).planId) || {}).kind !== "savings"));
          to = open.includes(mainL) ? mainL : open.includes("cash") ? "cash" : everyday || open[0];
        }
        if (to === "cash") bal = acctRound(bal + moved);
        else if (to === "savings") sav = acctRound(sav + moved);
        else {
          const d = list.find(a => a.id === to), dp = acctPlanById(cls, d.planId);
          if (dp && dp.maxBalance > 0 && (d.balance || 0) + moved > dp.maxBalance + 0.001) throw new Error("CAP:" + acctRound(Math.max(0, dp.maxBalance - (d.balance || 0))));
          d.balance = acctRound((d.balance || 0) + moved);
        }
        destName = to === "cash" ? "Cash balance" : to === "savings" ? "Savings Account" : ((acctPlanById(cls, (list.find(a => a.id === to) || {}).planId) || {}).name || "account");
        const nextMain = accountId === mainL ? "cash" : mainL;
        cashDir = accountId !== mainL && to === nextMain ? "in" : accountId === mainL && to !== nextMain ? "out" : "";
      }
      const upd = {};
      if (accountId === "cash") bal = 0;
      if (accountId === "savings") sav = 0;
      upd.balance = bal; upd.savings = sav;
      let nextList = list;
      if (!isDefault) nextList = list.filter(x => x.id !== accountId);
      if (acctListOf(user).length) upd.bankAccounts = nextList;
      if (isDefault) upd.closedDefaults = Object.assign({}, acctClosedMap(user), { [accountId]: true });
      if (moved > 0) {
        const entry = buildLedgerEntry({ type: "account-close", to: username, amount: moved, cashDir,
          note: `Closed ${srcName}: ${fmtMoney(moved)} moved to ${destName}` });
        Object.assign(upd, reportFieldsForLedger(raw, username, cls.txns, [entry]));
        t.update(classRef, { txns: appendBudgetLedger(t, classRef, cls, [entry]) });
      }
      t.update(userRef, acctStoreFields(raw, upd));
    });
  } catch (e) {
    const m = String((e && e.message) || "").split(":");
    if (m[0] === "LAST") return { ok: false, error: "You need at least one account open to keep your money in. Open another one first, then close this one." };
    if (m[0] === "CAP") return { ok: false, error: `That account can only hold up to its balance cap. It has room for ${fmtMoney(Number(m[1]) || 0)} more. Pick another account to move the money to.` };
    if (m[0] === "NEGATIVE") return { ok: false, error: "You can't close an account that is overdrawn." };
    if (m[0] === "ARRANGED") return { ok: false, error: "Close your arranged overdraft before closing your main account." };
    if (m[0] === "BALANCE_CHANGED") return { ok: false, error: "The balance changed. Check the account and confirm where its money should go." };
    if (m[0] === "DEST_CLOSED") return { ok: false, error: "The account you chose is closed. Choose another destination." };
    return { ok: false, error: "Couldn't close that account. Refresh and try again." };
  }
  return { ok: true, moved, srcName, destName };
}
// Opens one of the two original accounts again. Free and instant — they are included for everyone in the class.
async function reopenDefaultAccount(username, id) {
  if (id !== "cash" && id !== "savings") return { ok: false, error: "That account isn't available any more." };
  const userRef = usersCol().doc(username);
  try {
    await fdb.runTransaction(async (t) => {
      const us = await t.get(userRef);
      if (!us.exists) throw new Error("NOT_FOUND");
      const user = us.data();
      if (user.role === "teacher") throw new Error("NOT_FOUND");
      if (!acctClosedMap(user)[id]) return;
      const next = Object.assign({}, acctClosedMap(user)); delete next[id];
      t.update(userRef, { closedDefaults: next });
    });
  } catch (e) { return { ok: false, error: "Something went wrong. Please try again." }; }
  return { ok: true };
}
// Picks the student's MAIN account: the everyday account their pay comes into and all their payments come out of.
// accountId is "cash" (the default) or the id of one of their open extra everyday accounts. No money is created or
// lost: the two accounts just swap which one the site's `balance` field stands for (see "Main account" above).
async function setMainAccount(username, accountId) {
  accountId = accountId || "cash";
  const userRef = usersCol().doc(username);
  let classRef = null;
  try {
    const u0 = await getUser(username);
    if (!u0 || !u0.classCode) return { ok: false, error: "Couldn't find your account. Refresh and try again." };
    classRef = classesCol().doc(u0.classCode);
  } catch (e) { return { ok: false, error: "Something went wrong. Please try again." }; }
  let name = "";
  try {
    await fdb.runTransaction(async (t) => {
      const us = await t.get(userRef), cs = await t.get(classRef);
      if (!us.exists || !cs.exists) throw new Error("NOT_FOUND");
      const user = us.data(), cls = withNewModuleDefaults(cs.data());
      if (user.role === "teacher") throw new Error("TEACHER");
      if (acctMainId(user) === accountId) { name = acctSrcName(cls, user, "cash"); return; } // already main: nothing to change
      if (accountId === "cash") {
        if (acctDefaultClosed(user, "cash")) throw new Error("CASH_CLOSED");
        name = "Cash balance";
      } else {
        const a = acctActiveOf(user).find(x => x.id === accountId), p = a && acctPlanById(cls, a.planId);
        if (!a || !p) throw new Error("NOT_FOUND");
        if (p.kind !== "everyday") throw new Error("NOT_EVERYDAY");
        if (p.maxBalance > 0) throw new Error("HAS_CAP");
        name = p.name;
      }
      const L = acctLogical(user);                                   // the real Cash account's balance + each account's own
      const next = Object.assign({}, L, { mainAccount: accountId }); // same money, new main
      const stored = _acctSwap(next);                                // what `balance` and the entries must hold now
      const upd = { mainAccount: accountId, balance: stored.balance };
      if (acctListOf(user).length) upd.bankAccounts = stored.bankAccounts;
      t.update(userRef, upd);
    });
  } catch (e) {
    const m = { CASH_CLOSED: "Your Cash balance is closed. Open it again first, or pick another account.",
      NOT_FOUND: "That account isn't available any more.", NOT_EVERYDAY: "Only an everyday account can be your main account.",
      HAS_CAP: "That account has a balance limit, so it can't take your pay and payments. Pick one without a limit.",
      TEACHER: "Teachers don't need a main account." };
    return { ok: false, error: m[e.message] || "Something went wrong. Please try again." };
  }
  return { ok: true, name };
}
// A closed original account that money has since landed in (a wage, a refund, a classmate's payment) counts as open
// again — see acctDefaultClosed() — so this just clears its flag. Returns the ids it re-opened, e.g. ["cash"].
async function acctReviveDefaults(username) {
  const userRef = usersCol().doc(username);
  let revived = [];
  try {
    await fdb.runTransaction(async (t) => {
      revived = [];
      const us = await t.get(userRef);
      if (!us.exists) return;
      const user = us.data(), map = acctClosedMap(user), L = acctLogical(user);
      const next = Object.assign({}, map);
      ["cash", "savings"].forEach(id => { if (map[id] && (Number(id === "cash" ? L.balance : L.savings) || 0) > 0.004) { delete next[id]; revived.push(id); } });
      if (revived.length) t.update(userRef, { closedDefaults: next });
    });
  } catch (e) { return []; }
  return revived;
}

/* ---------------- Moving money ---------------- */
// ids: "cash", "savings" (the original Savings Account) or a bankAccounts id.
// Withdrawing from an account follows its plan: withdrawal cap, withdrawal fee.
// Paying into one follows its balance cap.
// Pure: works out what one move does to a copy of the student's balances — nothing is written.
// toId may be null, meaning the money leaves the student (a payment to someone else).
// Throws Error("CODE[:arg]"); acctMoveError() turns the code into words.
function acctApplyMove(user, cls, fromId, toId, amount) {
  user = acctLogical(user); // ids here are the logical ones: "cash" is always the original Cash account
  let bal = user.balance || 0, sav = user.savings || 0;
  const list = acctListOf(user).map(a => Object.assign({}, a));
  const find = id => list.find(a => a.id === id && a.status === "active");
  if ((fromId === "cash" || fromId === "savings") && acctDefaultClosed(user, fromId)) throw new Error("NOT_FOUND");
  if ((toId === "cash" || toId === "savings") && acctDefaultClosed(user, toId)) throw new Error("NOT_FOUND");
  const nameOf = id => id === "cash" ? "Cash" : id === "savings" ? "Savings Account" : ((acctPlanById(cls, (find(id) || {}).planId) || {}).name || "account");
  let fee = 0, feeName = "";
  // --- take it out of the source ---
  if (fromId === "cash") {
    const available = toId ? bal : arrangedCashAvailable(user, cls, fromId);
    if (available < amount) throw new Error("BROKE_CASH");
    bal -= amount;
  }
  else if (fromId === "savings") { if (sav < amount) throw new Error("BROKE_SAV"); sav -= amount; }
  else {
    const a = find(fromId); if (!a) throw new Error("NOT_FOUND");
    const plan = acctPlanById(cls, a.planId);
    if (plan && plan.maxWithdrawals > 0 && (a.wd || 0) >= plan.maxWithdrawals) throw new Error("LIMIT:" + plan.maxWithdrawals);
    fee = plan ? plan.withdrawFee || 0 : 0; feeName = plan ? plan.name : "";
    const available = !toId && plan?.kind === "everyday" ? arrangedCashAvailable(user, cls, fromId) : a.balance || 0;
    if (available < acctRound(amount + fee)) throw new Error(fee > 0 && available >= amount ? "BROKE_FEE:" + fee : "BROKE_ACCT");
    a.balance = acctRound((a.balance || 0) - amount - fee);
    a.wd = (a.wd || 0) + 1;
    if (fee > 0) a.lifetime = Object.assign({}, a.lifetime, { fees: acctRound(((a.lifetime || {}).fees || 0) + fee) });
  }
  // --- put it into the destination ---
  if (!toId) { /* paid out to someone else */ }
  else if (toId === "cash") bal += amount;
  else if (toId === "savings") sav += amount;
  else {
    const a = find(toId); if (!a) throw new Error("NOT_FOUND");
    const plan = acctPlanById(cls, a.planId);
    if (plan && plan.maxBalance > 0 && (a.balance || 0) + amount > plan.maxBalance + 0.001) throw new Error("CAP:" + acctRound(Math.max(0, plan.maxBalance - (a.balance || 0))));
    a.balance = acctRound((a.balance || 0) + amount);
  }
  return { bal: acctRound(bal), sav: acctRound(sav), list, fee, feeName, fromName: nameOf(fromId), toName: toId ? nameOf(toId) : "" };
}
// The user-doc fields to write after acctApplyMove() (bankAccounts only when they have any).
function acctMoveFields(user, mv) { // `user` = the stored user the move was worked out from
  const f = { balance: mv.bal, savings: mv.sav };
  if (acctListOf(user).length) f.bankAccounts = mv.list;
  return acctStoreFields(user, f);
}
function acctMoveError(e) {
  const [code, arg] = String((e && e.message) || "").split(":");
  const m = {
    BROKE_CASH: "You don't have enough cash for that.", BROKE_SAV: "You don't have that much in your Savings Account.",
    BROKE_ACCT: "There isn't that much in that account.",
    BROKE_FEE: `That account charges a ${fmtMoney(Number(arg) || 0)} withdrawal fee, so it needs a little more than that in it.`,
    LIMIT: `That account allows ${arg} withdrawal${arg === "1" ? "" : "s"} each interest period, and you've used ${arg === "1" ? "it" : "them"} up. It resets when interest is next paid.`,
    CAP: `That account can only hold up to its balance cap. You can add ${fmtMoney(Number(arg) || 0)} more.`,
    NOT_FOUND: "That account isn't available any more."
  };
  return m[code] || null;
}
// "Savings Account", "Bills Account", "Cash" — for any account id (used by the budget and the bank page).
function acctNameOf(cls, user, id) {
  if (id === "cash") return acctDefaultClosed(user, "cash") ? "" : "Cash";
  if (id === "savings") return acctDefaultClosed(user, "savings") ? "" : "Savings Account";
  const a = acctListOf(user).find(x => x.id === id);
  return a ? ((acctPlanById(cls, a.planId) || {}).name || "account") : "";
}
async function moveBankMoney(username, classCode, fromId, toId, amount) {
  amount = cleanAmount(amount);
  if (!(amount > 0)) return { ok: false, error: "Enter an amount greater than zero." };
  if (!fromId || !toId || fromId === toId) return { ok: false, error: "Pick two different accounts." };
  const userRef = usersCol().doc(username), classRef = classesCol().doc(classCode);
  try {
    await fdb.runTransaction(async (t) => {
      const logs = [];
      const us = await t.get(userRef), cs = await t.get(classRef);
      if (!us.exists || !cs.exists) throw new Error("NOT_FOUND");
      const user = us.data(), cls = withNewModuleDefaults(cs.data());
      if (user.classCode !== classCode || cls.archived || cls.cvDeletionPending) throw new Error("NOT_FOUND");
      const mv = acctApplyMove(user, cls, fromId, toId, amount);
      // --- what shows in the activity list ---
      const note = `Moved from ${mv.fromName} to ${mv.toName}`;
      const mainL = acctMainId(user);
      if (fromId !== mainL) logs.push({ type: "savings-withdraw", to: username, amount, note });
      if (toId !== mainL) logs.push({ type: "savings-deposit", from: username, amount, note });
      if (mv.fee > 0) logs.push({ type: "account-fee", from: username, amount: mv.fee, note: `Withdrawal fee: ${mv.feeName}` });
      const patch = acctMoveFields(user, mv);
      if (logs.length && !t29SvActive()) {
        const entries = logs.map(buildLedgerEntry);
        Object.assign(patch, reportFieldsForLedger(user, username, cls.txns, entries));
        t.update(classRef, { txns: appendBudgetLedger(t, classRef, cls, entries.reverse()) });
      }
      t.update(userRef, patch);
    });
  } catch (e) {
    return { ok: false, error: acctMoveError(e) || "Something went wrong. Please try again." };
  }
  return { ok: true };
}

/* ---------------- Sending money from a chosen account ----------------
   sourceId: "cash" (same as transferMoney), "savings", a bankAccounts id, or "card" (a credit card, which can
   only ever pay the teacher). Paying from an account follows that account's rules: withdrawal cap and fee. */
async function sendMoneyFrom(fromUser, toUser, amount, note, sourceId) {
  { const g = await t29NoteGate(fromUser, note); if (g) return g; } // school-appropriate reasons only (teachers aren't filtered)
  if (!sourceId || sourceId === "cash") return transferMoney(fromUser, toUser, amount, note, { allowOverdraft: true });
  if (t29UseServerTransfers()) {
    const res = await t29ServerTransfer(fromUser, toUser, amount, note, { sourceId, allowOverdraft: true });
    return res.ok ? { ok: true, fee: res.fee || 0, fromName: res.fromName || "" } : { ok: false, error: t29TransferErrorMessage(res) };
  }
  amount = acctRound(amount);
  if (!(amount > 0) || !isFinite(amount)) return { ok: false, error: "Enter an amount greater than zero." };
  if (fromUser === toUser) return { ok: false, error: "You can't send money to yourself." };
  const fromRef = usersCol().doc(fromUser), toRef = usersCol().doc(toUser);
  let classCode = "", via = "", fee = 0, feeName = "", fromName = "";
  let entries;
  try {
    await fdb.runTransaction(async (t) => {
      fee = 0;
      const fs = await t.get(fromRef), ts = await t.get(toRef);
      if (!fs.exists || !ts.exists) throw new Error("NO_USER");
      const from = fs.data(), to = ts.data();
      if (from.role === "teacher") throw new Error("NO_USER"); // teachers only ever pay from their unlimited balance
      classCode = from.classCode;
      const classRef = classesCol().doc(classCode);
      const cs = await t.get(classRef);
      if (!cs.exists) throw new Error("NO_USER");
      const cls = withNewModuleDefaults(cs.data());
      if (to.role === "teacher" ? toUser !== cls.teacher : from.classCode !== to.classCode) throw new Error("OTHER_CLASS");
      if (sourceId === "card") {
        if (toUser !== cls.teacher) throw new Error("CARD_TEACHER_ONLY");
        cardPayInTxn(from, cls, amount, { useCard: true });
        t.update(fromRef, { creditCard: from.creditCard });
        via = "on credit card"; fromName = "Credit card";
      } else {
        const mv = acctApplyMove(from, cls, acctSrcToLogical(sourceId), null, amount);
        t.update(fromRef, acctMoveFields(from, mv));
        via = "from " + mv.fromName; fee = mv.fee; feeName = mv.feeName; fromName = mv.fromName;
      }
      t.update(toRef, { balance: acctRound((to.balance || 0) + amount) });
      entries = [buildLedgerEntry({ type: "transfer", from: fromUser, to: toUser, amount, note: (note ? note + " " : "") + `(paid ${via})` })];
      if (fee > 0) entries.push(buildLedgerEntry({ type: "account-fee", from: fromUser, amount: fee, note: `Withdrawal fee: ${feeName}` }));
      t.update(classRef, { txns: appendBudgetLedger(t, classRef, cls, entries) });
    });
  } catch (e) {
    const m = acctMoveError(e) || cardPayError(e);
    if (m) return { ok: false, error: m };
    if (e.message === "CARD_TEACHER_ONLY") return { ok: false, error: "A credit card can only pay your teacher. Payments to other students have to come out of your accounts." };
    if (e.message === "OTHER_CLASS") return { ok: false, error: "You can only send money within your own class." };
    return { ok: false, error: "Something went wrong. Please try again." };
  }
  await _autoReportCommitted(entries);
  return { ok: true, fee, fromName };
}

/* ---------------- Interest + fees (called from computeInterestCredit) ---------------- */
function acctInterest(cls, balance, baseRate, plan, withdrawals = 0) {
  const rate = Number(baseRate) || 0;
  // Minimum balances and no-withdrawal bonuses only apply to interest earned.
  if (balance < 0) {
    const cents = rate > 0 ? roundTaxCents(-balance, rate) : 0;
    return { net: cents ? -cents / 100 : 0, taxAmount: 0, bonus: false };
  }
  const bonusRate = withdrawals === 0 && plan?.bonusRate > 0 ? Number(plan.bonusRate) : 0;
  const totalRate = rate + bonusRate;
  let gross = 0;
  if (balance > 0 && balance >= (plan?.minBalance || 0) && totalRate > 0) {
    gross = plan ? acctRound(balance * totalRate / 100) : acctRound(balance * (totalRate / 100));
  }
  return gross > 0 ? { ...applyTaxToIncome(cls, "interest", gross), bonus: bonusRate > 0 }
    : { net: 0, taxAmount: 0, bonus: false };
}

// Works out, for every active account: interest (with tax), the account fee,
// and the reset of the withdrawal counter. Pure — nothing is written here.
function acctComputeInterest(cls, user) {
  const out = { accounts: null, lines: [], net: 0, tax: 0, fees: 0, changed: false };
  const list = acctListOf(user);
  if (!list.length) return out;
  out.accounts = list.map(a => {
    if (a.status !== "active") return a;
    const plan = acctPlanById(cls, a.planId);
    const bal = acctRound(a.balance || 0), wd = a.wd || 0;
    if (!plan) return a;
    const tx = acctInterest(cls, bal, plan.rate, plan, wd);
    let nb = acctRound(bal + tx.net), fee = 0;
    if (plan.fee > 0 && nb > 0 && !(plan.feeWaiveAt > 0 && bal >= plan.feeWaiveAt)) fee = acctRound(Math.min(plan.fee, nb));
    nb = acctRound(nb - fee);
    if (tx.net !== 0 || fee > 0 || wd > 0) out.changed = true;
    if (tx.net !== 0) out.lines.push({ kind: "interest", name: plan.name, net: tx.net, tax: tx.taxAmount, bonus: tx.bonus });
    if (fee > 0) out.lines.push({ kind: "fee", name: plan.name, amount: fee });
    out.net = acctRound(out.net + tx.net); out.tax = acctRound(out.tax + tx.taxAmount); out.fees = acctRound(out.fees + fee);
    const lt = a.lifetime || {};
    return Object.assign({}, a, { balance: nb, wd: 0, lifetime: { interest: acctRound((lt.interest || 0) + Math.max(0, tx.net)), fees: acctRound((lt.fees || 0) + fee) } });
  });
  return out;
}
