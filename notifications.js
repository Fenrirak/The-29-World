/* ===================== 29 World™ — To-do feed (bell icon) =====================
   A single place a student can see everything that needs them to DO
   something — a loan due, a mortgage payment, a decision waiting (a big
   event, a job promotion offer), a quiz standing between them and a
   module, an offer on something they listed, a side hustle change stuck
   waiting on the teacher (or denied) — plus how the shares they hold
   moved today.

   Deliberately NOT a record of what they've already done: pay day,
   interest, purchases and transfers all live in "My recent activity" on
   the dashboard and in the Bank's history. Repeating them here buried the
   handful of items that actually need attention, which is the whole point
   of the bell.

   The important design decision here is that this file adds NO new game
   state and writes NOTHING to Firestore (the one exception, below, is read
   here but written by the teacher's pages). Every notification is derived,
   live, from data the rest of the app already generates — the class
   transaction log, the student's loans/term deposits, company price
   history, the event logs, listings and quiz results. Adding a new kind of
   notification means writing one more builder below that reads existing
   data; it never means another field to migrate or another write on a hot
   path.

   "Read" state is the one thing that has to be remembered. It is a single
   watermark timestamp per student, stored in TWO places: localStorage (so
   this device/tab responds instantly and works offline) and
   users/{username}.notifLastRead (so every other device/tab sees it too
   and can't show the same notifications as unread again). The effective
   watermark is always the LARGER of the two, so it can only move forward.
   The Firestore write is skipped when nothing was actually unread, so
   re-opening the panel doesn't cost a write.

   DEVICE ALERTS (opt-in, per device): a student can switch on alerts for
   the device/browser they're using (bell panel, and the settings menu via
   notifDeviceControl()). That choice lives ONLY in localStorage, never on
   the account, so a phone can be on while the school laptop is off. While
   on, new unread items raise an OS notification even if the tab is in the
   background. It needs the site open in a tab or installed app: there is no
   server to push to a closed browser (see the notes by notifDeviceAlertNew).

   TEACHERS get the same bell, fed by the class's request inbox (t29NotifyTeacher in
   data-core.js) instead of the derived builders below; see notifTeacherInboxItems.
   They also get a notice each morning for any student who missed a payment the day before (see
   notifMissedPayItems), which each teacher can switch off from their Class settings.

   Loaded on every page (after the data-*.js files). It injects its own bell button
   into .topbar-actions, so pages don't need any markup for it — and it
   calls fitTopbar() straight after inserting, so the nav re-measures with
   the bell included and the top bar still fits on ONE line.
================================================================================ */

const NOTIF_MAX = 60;
// Keeping the feed fresh. Normally a live listener on this student's own document does the work:
// it fires the moment something about them changes (a payment, a teacher's decision, an event)
// and costs nothing while nothing does. A slow timer still re-reads the class document now and
// then (events, module locks, rates) and re-checks anything that depends on the clock.
// NOTIF_POLL_MS is the old 2-minute re-read, kept only as the fallback when a listener can't be
// used: the student has a daily time limit (the time tracker rewrites their document every ~10s,
// which would bill a read each time) or the listener failed.
const NOTIF_POLL_MS = 120000;
const NOTIF_CLASS_REFRESH_MS = 4 * 60000;
const NOTIF_LIVE_DEBOUNCE_MS = 500;
const NOTIF_HOUR_MS = 3600000;

/* ---------------- Read-state (per device, per student) ---------------- */
function notifReadKey(username) { return "t29-notif-read-" + username; }

// Latest watermark known to be on the user doc (users/{username}.notifLastRead).
let NOTIF_REMOTE_READ = 0;
let NOTIF_REMOTE_WRITE_OK = true;
let NOTIF_REMOTE_PENDING = false;
let NOTIF_PAGE_READ = 0;

// A watermark in the future can only come from a wrong clock. Because the
// watermark never moves backwards and is shared via Firestore, one such value
// would mark every new notification as already read on every device until
// that future time arrives. So anything ahead of the trusted clock is ignored.
function notifSaneTs(ts) {
  ts = Number(ts);
  let now;
  try { now = trustedNow().getTime(); } catch (e) { now = Date.now(); }
  return Number.isFinite(ts) && ts > 0 && ts <= now + 60000 ? ts : 0;
}
// What "mark read" stamps: when the list on screen was built, NOT "now", so
// anything that arrived since the last refresh isn't silently marked read.
let NOTIF_BUILT_AT = 0;
function notifReadStamp() {
  let now;
  try { now = trustedNow().getTime(); } catch (e) { now = Date.now(); }
  return NOTIF_BUILT_AT ? Math.min(NOTIF_BUILT_AT, now) : now;
}

function notifGetLocalRead(username) {
  const page = username === NOTIF_USER ? NOTIF_PAGE_READ : 0;
  try {
    const raw = localStorage.getItem(notifReadKey(username));
    return Math.max(page, notifSaneTs(raw));
  } catch { return page; }
}
// Effective watermark = newest of this device's copy and the shared one.
function notifGetLastRead(username) {
  return Math.max(notifGetLocalRead(username), username === NOTIF_USER ? NOTIF_REMOTE_READ : 0);
}
function notifPushRemoteRead(username, ts) {
  if (!NOTIF_REMOTE_WRITE_OK || NOTIF_REMOTE_PENDING || typeof fdb === "undefined" || ts <= NOTIF_REMOTE_READ) return;
  NOTIF_REMOTE_PENDING = true;
  return Promise.resolve().then(() => {
    const ref = usersCol().doc(username);
    return fdb.runTransaction(async tx => {
      const user = await tx.get(ref);
      if (!user.exists) return null;
      const current = notifSaneTs(user.data().notifLastRead);
      if (current >= ts) return current;
      tx.update(ref, { notifLastRead: ts });
      return ts;
    });
  }).then(committed => {
    NOTIF_REMOTE_PENDING = false;
    if (committed === null || username !== NOTIF_USER) return;
    NOTIF_REMOTE_READ = Math.max(NOTIF_REMOTE_READ, committed);
    const latest = notifGetLocalRead(username);
    if (latest > NOTIF_REMOTE_READ) notifPushRemoteRead(username, latest);
  }).catch(err => {
    NOTIF_REMOTE_PENDING = false;
    // Transient failures can retry on the next refresh or reconnect.
    if (err?.code === "permission-denied") NOTIF_REMOTE_WRITE_OK = false;
  });
}
function notifSetLastRead(username, ts) {
  const prev = notifGetLastRead(username);
  if (ts <= prev || !NOTIF_ITEMS.some(n => n.ts > prev && n.ts <= ts)) return;
  if (username === NOTIF_USER) NOTIF_PAGE_READ = ts;
  try { localStorage.setItem(notifReadKey(username), String(ts)); } catch (e) { /* private mode — fine */ }
  notifPushRemoteRead(username, ts);
}

/* ---------------- Time helpers ----------------
   Reminder-style notifications ("loan due in 2 days") aren't events that
   happened at an instant — they're true for a whole day. Stamping them
   with the start of the current NZ day means each one counts as unread
   once per day and then goes quiet, instead of either nagging forever or
   never showing up at all. */
let NOTIF_DAY_START = { key: "", ms: 0 };
function notifTodayStartMs(today = nzDateKey()) {
  if (NOTIF_DAY_START.key !== today) NOTIF_DAY_START = { key: today, ms: nzTimeToMs(today, 0) };
  return NOTIF_DAY_START.ms;
}

function notifDaysUntil(today, due) {
  if (typeof due !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(due)) return NaN;
  const date = new Date(dateKeyToUTC(due));
  return date.toISOString().slice(0, 10) === due ? daysBetweenKeys(today, due) : NaN;
}

function notifRelativeTime(ts) {
  if (!ts) return "";
  const diff = trustedNow().getTime() - ts;
  if (diff < 60000) return "just now";
  const mins = Math.floor(diff / 60000);
  if (mins < 60) return mins + (mins === 1 ? " min ago" : " mins ago");
  const hours = Math.floor(mins / 60);
  if (hours < 24) return hours + (hours === 1 ? " hour ago" : " hours ago");
  const days = Math.floor(hours / 24);
  if (days === 1) return "yesterday";
  return days + " days ago";
}

/* ---------------- The builders ----------------
   Each one takes the already-loaded user + class and returns notifications.
   They're plain functions with no I/O so they're cheap to call and easy to
   reason about; buildNotifications() below just concatenates them. */

function notifLoanItems(me) {
  const today = nzDateKey();
  const dayStart = notifTodayStartMs();
  const out = [];
  (me.loans || []).filter(l => l.status === "active").forEach(l => {
    if (!l.dueDate) return;
    const days = notifDaysUntil(today, l.dueDate);
    if (!Number.isFinite(days) || days > 3) return;
    let title, tone;
    if (days < 0) { tone = "coral"; title = `Loan overdue by ${Math.abs(days)} ${Math.abs(days) === 1 ? "day" : "days"}`; }
    else if (days === 0) { tone = "coral"; title = "Loan due today"; }
    else { tone = "gold"; title = `Loan due in ${days} ${days === 1 ? "day" : "days"}`; }
    out.push({
      id: "loan-" + l.id + "-" + today, ts: dayStart, icon: "loan", tone,
      title, body: `${fmtMoney(l.owed)} still owing. Interest keeps compounding every Monday until it's paid off.`,
      href: "loan", action: true
    });
  });
  return out;
}

// The credit card statement: from the day it closes until it's paid in full.
// `action: true` puts it above the informational stock moves.
function notifCardItems(me, cls) {
  // One reminder per card with an unpaid statement (a student can hold several cards).
  const out = [], active = cardsActive(me), many = active.length > 1;
  active.forEach(c => {
    const plan = many ? cardPlanById(cls, c.planId) : null;
    const item = notifCardItem(me, cls, c, c === me.creditCard ? "" : "-" + c.planId, plan ? plan.name + " card" : "Credit card");
    if (item) out.push(item);
  });
  return out;
}
function notifCardItem(me, cls, card, idSuffix, cardName) {
  if (!card || !card.stmt) return null;
  const s = card.stmt, owe = cardStmtRemaining(card);
  if (!(owe > 0)) return null;
  const today = nzDateKey();
  const days = notifDaysUntil(today, s.dueKey);
  if (!Number.isFinite(days)) return null;
  const pen = cls && cls.lifestyleConfig && cls.lifestyleConfig.creditCard;
  const penNote = pen && pen.enabled && pen.perAmount > 0 && pen.points > 0 ? " Until it's paid it costs you lifestyle points." : "";
  let title, tone, body, id, ts;
  if (days < 0) {
    tone = "coral"; id = `card-stmt-${s.closeKey}-late${idSuffix}`; ts = notifTodayStartMs();
    title = `${cardName} overdue by ${Math.abs(days)} ${Math.abs(days) === 1 ? "day" : "days"}`;
    body = `${fmtMoney(owe)} is still unpaid, so interest will be added at your next statement.${penNote}`;
  } else {
    tone = days <= 2 ? "coral" : "gold"; id = `card-stmt-${s.closeKey}${idSuffix}`; ts = s.closeTs || notifTodayStartMs();
    title = days === 0 ? `${cardName} payment due today` : `${cardName} statement closed: ${fmtMoney(s.amount)}`;
    body = `Pay ${fmtMoney(owe)} by ${cardDateLabel(s.dueKey)} (${days} ${days === 1 ? "day" : "days"} left) to avoid interest.${penNote}`;
  }
  return { id, ts, icon: "creditcard", tone, title, body, href: "bank#cardCard", action: true };
}

function notifMortgageItems(me, cls) {
  const now = trustedNow();
  const today = nzDateKey(now);
  const week = isoWeekKey(now);
  const dayStart = notifTodayStartMs(today);
  const onDueDay = (cls.mortgageDay || "Fri") === nzDayName(now);
  const payable = isMortgagePayableNow(cls) || cls.mortgageForceDueWeek === week;
  const out = [];
  (cls.properties || []).forEach(p => {
    if (p.owner !== me.username || !p.mortgage || p.mortgage.weeksLeft <= 0) return;
    if (p.mortgage.purchaseWeekKey === week || p.mortgage.lastWeekPaid === week) return;
    if (!payable && !isMortgagePaymentOverdue(p, cls)) return;
    out.push(payable ? {
      id: "mortgage-" + p.id + "-" + today, ts: dayStart, icon: "house", tone: "coral",
      title: `${onDueDay ? "Mortgage payment due today" : "Mortgage payment due this week"}: ${p.name}`,
      body: `${fmtMoney(mortgageWeekAmount(p.mortgage).total)}. You can pay until the end of Sunday, New Zealand time.`,
      href: "property", action: true
    } : {
      id: "mortgage-missed-" + p.id + "-" + today, ts: dayStart, icon: "house", tone: "coral",
      title: "Missed mortgage payment: " + p.name,
      body: "Last week's payment window has closed. Your teacher can see the missed payment.",
      href: "property"
    });
  });
  return out;
}

function notifRentTiming(lease, rentDay, overdue) {
  const now = trustedNow();
  const week = isoWeekKey(now);
  if (propertyLeaseStartWeek(lease) === week || lease.rentLastWeekPaid === week) return null;
  if ((rentDay || "Fri") === nzDayName(now)) return "due";
  return overdue() ? "missed" : null;
}

// Covers both sides of a classmate rental: a tenant with rent due/overdue,
// and an owner whose listing is pending approval or was just declined —
// same idea (and same three states) as notifMarketplaceItems below, just
// for a lease instead of a one-off sale.
function notifPropertyRentalItems(me, cls) {
  const dayStart = notifTodayStartMs();
  const out = [];
  (cls.properties || []).forEach(p => {
    if (p.sublet && p.sublet.tenant === me.username) {
      const timing = notifRentTiming(p.sublet, p.rentDay, () => isSubletRentOverdue(p, cls));
      if (timing) {
        out.push(timing === "due" ? {
          id: "rent-" + p.id + "-" + nzDateKey(), ts: dayStart, icon: "house", tone: "coral",
          title: "Rent due today: " + p.name,
          body: `${fmtMoney(p.sublet.price)} this week, renting from a classmate.`,
          href: "property", action: true
        } : {
          id: "rent-missed-" + p.id + "-" + nzDateKey(), ts: dayStart, icon: "house", tone: "coral",
          title: "Missed rent: " + p.name,
          body: `It could only be paid on ${DAY_FULL[p.rentDay || "Fri"]}.`,
          href: "property"
        });
      }
    }
    if (p.sublet && p.owner === me.username) {
      if (p.sublet.status === "pending") {
        out.push({
          id: "sublet-pending-" + p.id, ts: p.sublet.createdTs || dayStart, quiet: true, icon: "house", tone: "navy",
          title: `${p.name} is waiting for teacher approval`,
          body: `Listed at ${fmtMoney(p.sublet.price)}/week. It's visible to classmates once your teacher approves it.`,
          href: "property"
        });
      }
      if (p.sublet.status === "rejected" && trustedNow().getTime() - (p.sublet.createdTs || 0) < 3 * 86400000) {
        out.push({
          id: "sublet-rejected-" + p.id, ts: p.sublet.createdTs || dayStart, icon: "house", tone: "coral",
          title: `Your rental listing for ${p.name} was declined`,
          body: p.sublet.rejectReason || "Your teacher didn't approve this listing.",
          href: "property"
        });
      }
    }
  });
  return out;
}

// A student renting a teacher-listed (NPC) property with this week's rent
// due/overdue — same trigger (isNpcRentOverdue fires from the due day
// onward, until paid) and same "button where the rented house is" pattern
// as notifPropertyRentalItems above, just for a school rental instead of a
// classmate's. There's no pending/rejected state to cover here, since a
// teacher's own listing needs no approval from anyone.
function notifNpcRentalItems(me, cls) {
  const dayStart = notifTodayStartMs();
  const out = [];
  (cls.npcProperties || []).forEach(p => {
    if (p.tenant !== me.username) return;
    const timing = notifRentTiming(p, p.rentDay, () => isNpcRentOverdue(p));
    if (!timing) return;
    out.push(timing === "due" ? {
      id: "npc-rent-" + p.id + "-" + nzDateKey(), ts: dayStart, icon: "building", tone: "coral",
      title: "Rent due today: " + p.name,
      body: `${fmtMoney(p.rentPerWeek)} this week, renting from the school.`,
      href: "property", action: true
    } : {
      id: "npc-rent-missed-" + p.id + "-" + nzDateKey(), ts: dayStart, icon: "building", tone: "coral",
      title: "Missed rent: " + p.name,
      body: `It could only be paid on ${DAY_FULL[p.rentDay || "Fri"]}.`,
      href: "property"
    });
  });
  return out;
}

function notifTermDepositItems(me, cls) {
  const today = nzDateKey();
  const dayStart = notifTodayStartMs();
  return (me.termDeposits || []).map(d => {
    const days = notifDaysUntil(today, d.matureDate);
    if (!Number.isFinite(days) || days < 0 || days > 2) return null;
    const terms = termDepositPlanFor(d, cls);
    return {
      id: "td-" + d.id + "-" + today, ts: dayStart, icon: "sprout", tone: "lilac",
      title: days === 0 ? "Term deposit matures today" : `Term deposit matures in ${days} ${days === 1 ? "day" : "days"}`,
      body: `${terms?.name || "Term deposit"}: ${fmtMoney(d.amount)}.${Number.isFinite(terms?.rate) ? ` Interest rate is ${terms.rate}%.` : ""}`,
      href: "termdeposit"
    };
  }).filter(Boolean);
}

function notifMarketItems(me, cls) {
  const today = nzDateKey();
  const stamps = new Map([[today, notifTodayStartMs(today)]]);
  const out = [];
  const moves = (cls.companies || []).map(co => {
    const h = co.history || [];
    const date = co.realSymbol ? co.quoteDate : Array.isArray(co.historyDates) && co.historyDates.at(-1);
    if (!Array.isArray(h) || h.length < 2) return null;
    if (co.realSymbol) {
      // An overseas close can arrive on the following NZ day. Keep one row per
      // actual closing date, including over the weekend, and label it with that date.
      const age = -notifDaysUntil(today, date);
      if (!(age >= 0 && age <= 3)) return null;
    } else if (date !== today) return null;
    const prev = h[h.length - 2], now = h[h.length - 1];
    if (!(prev > 0) || !Number.isFinite(now)) return null;
    const pct = ((now - prev) / prev) * 100;
    if (!stamps.has(date)) stamps.set(date, notifTodayStartMs(date));
    return { co, date, ts: stamps.get(date), pct, shares: (co.holders || {})[me.username] || 0 };
  }).filter(Boolean);

  const mine = moves.filter(m => m.shares > 0 && Math.abs(m.pct) >= 1);
  // Every company they hold that moved gets its own row — not just the
  // biggest few. Sorted by size of move so the ones most worth a look
  // still land first if the "Show more" cutoff or the panel scroll splits
  // them across a click.
  mine.sort((a, b) => Math.abs(b.pct) - Math.abs(a.pct));
  mine.forEach(m => {
    const up = m.pct > 0;
    out.push({
      id: "mkt-" + m.co.id + "-" + m.date, ts: m.ts, quiet: true, icon: "chart", tone: up ? "mint" : "coral",
      title: `${m.co.name} share price ${up ? "rose" : "fell"} ${Math.abs(m.pct).toFixed(1)}%`,
      body: `${m.co.realSymbol ? `${cardDateLabel(m.date)} close` : "Now"} ${fmtMoney(m.co.price)} a share. You hold ${m.shares} ${m.shares === 1 ? "share" : "shares"}: ${fmtMoney(m.shares * m.co.price)}.`,
      href: "market"
    });
  });

  // Hold nothing? Still worth knowing what the market did today — that's
  // often exactly the nudge that gets a student to look at it.
  if (mine.length === 0 && moves.length) {
    const top = moves.slice().sort((a, b) => Math.abs(b.pct) - Math.abs(a.pct))[0];
    if (Math.abs(top.pct) >= 2) {
      const up = top.pct > 0;
      out.push({
        id: "mkt-top-" + top.co.id + "-" + top.date, ts: top.ts, quiet: true, icon: "chart", tone: up ? "mint" : "coral",
        title: `${top.co.name} ${up ? "rose" : "fell"} ${Math.abs(top.pct).toFixed(1)}%${top.co.realSymbol ? "" : " today"}`,
        body: top.co.realSymbol ? `${cardDateLabel(top.date)} close: ${fmtMoney(top.co.price)} a share.`
          : `Today's biggest mover on the class market. Now ${fmtMoney(top.co.price)} a share.`,
        href: "market"
      });
    }
  }
  return out;
}

// This week's transport expenses can only be paid on the class's transport
// day (see payTransportExpenses), so on that day, until it's paid, it's a
// job for today.
function notifTransportItems(me, cls) {
  const now = trustedNow();
  if (transportDueDay(cls) !== nzDayName(now)) return [];
  if ((me.transportLastWeekPaid || null) === isoWeekKey(now)) return [];
  const amount = transportWeeklyAmount(cls, me).total;
  if (!(amount > 0) || !Number.isSafeInteger(Math.round(amount * 100))) return [];
  const today = nzDateKey(now);
  return [{
    id: "transport-" + today, ts: notifTodayStartMs(today), icon: "car", tone: "coral",
    title: "Transport payment due today",
    body: `${fmtMoney(amount)} for this week. It can only be paid today.`,
    href: "transport", action: true
  }];
}

// Only surfaces the (separate, rarer) big-events feature — notifications
// for the regular weekly random events (decision pending / insurance
// claim available) have been removed intentionally.
function notifEventItems(me, cls) {
  const dayStart = notifTodayStartMs();
  const out = [];
  (cls.bigEventLog || []).forEach(e => {
    if (e.studentUser !== me.username || e.status !== "pending") return;
    out.push({
      id: "bigev-" + e.id, ts: dayStart, icon: "bolt", tone: "coral",
      title: "Big event needs a decision",
      body: `${e.name}: ${fmtMoney(e.cost)}. ${e.takesAsset === false ? "Pay it or claim on insurance." : "Pay it, claim on insurance, or lose the asset."}`,
      href: "events", action: true
    });
  });
  return out;
}

// A job promotion (auto-triggered after enough weeks in a tier, or
// offered manually by the teacher) sits on the user doc as an unresolved
// offer until the student explicitly accepts or declines it — see
// respondToPromotion in data-life.js. That's exactly a "decision waiting on
// you", the same category as a big event, but it had no builder here at
// all: the only place it previously surfaced was a one-off popup on page
// load (checkPromotionNotification), which is easy to miss or click past
// without noticing, and never comes back once dismissed.
function notifPromotionItems(me) {
  const promo = me.pendingPromotion;
  if (!promo) return [];
  return [{
    id: "promo-" + promo.jobId + "-" + promo.tierId, ts: notifTodayStartMs(), icon: "briefcase", tone: "gold",
    title: `Promotion offer: ${promo.tierName}`,
    body: `${promo.jobTitle}. Accept to move up to ${fmtMoney(promo.wage)} a week.`,
    href: "student", action: true
  }];
}

function notifSideHustleItems(me, cls) {
  const sh = me.sideHustle;
  if (!sh || !sh.hustleId) return [];
  const hustle = (cls.sideHustles || []).find(h => h.id === sh.hustleId);
  if (!hustle) return [];
  const now = trustedNow();
  const today = nzDateKey(now);
  if (sh.lastCheckin === today) return [];
  const { hour, minute } = nzHourMinute(now);
  if (hour !== sh.checkinHour || minute > 15) return [];
  if (cls.lifestyleLock?.modules?.includes("sidehustle") && isModuleLockedForStudentFromData(cls, me, me.username, "sidehustle")) return [];
  const quote = sideHustleCheckinQuote(hustle, hour, sideHustleStreakAfterCheckin(sh, today), me);
  if (!quote) return [];
  return [{
    id: "sh-" + today, ts: Math.floor(now.getTime() / NOTIF_HOUR_MS) * NOTIF_HOUR_MS,
    icon: "briefcase", tone: "mint", directDeviceAlert: true,
    title: "Side hustle check-in is open right now",
    // e.g. "until 4:15pm" (hourLabel gives "4pm", so the minutes go in the middle)
    body: `${hustle.name}. You have until ${(hour % 12) || 12}:15${hour < 12 ? "am" : "pm"} to check in and get paid ${fmtMoney(quote.amount)}${quote.bonus > 0 ? `, including a ${fmtMoney(quote.bonus)} streak bonus` : ""}.`,
    href: "student#sideHustleCard", action: true
  }];
}

// A student who already has a side hustle running needs the teacher's
// sign-off to switch to a different one or a different check-in hour
// (requestSideHustleChange in data-life.js) — the exact same "pending, then
// approved or denied" shape as a marketplace listing or a classmate
// sublet above, just for the hustle itself. Denial carries a note
// (sideHustleDenialNote) that otherwise just sits on the user doc with
// nothing pointing the student at it.
function notifSideHustleRequestItems(me, cls) {
  const dayStart = notifTodayStartMs();
  const out = [];
  const req = me.sideHustleRequest;
  if (req && req.status === "pending") {
    const hustle = (cls.sideHustles || []).find(h => h.id === req.hustleId);
    out.push({
      id: "sh-request-" + req.hustleId + "-" + req.checkinHour, ts: dayStart, quiet: true, icon: "briefcase", tone: "navy",
      title: "Side hustle change waiting for approval",
      body: `Switching to ${hustle ? hustle.name : "a new hustle"}, checking in at ${hourLabel(req.checkinHour)}. It applies once your teacher approves it.`,
      href: "student"
    });
  }
  // No timestamp is stored on the denial itself (the data-*.js files only clear it
  // when the student submits a fresh request), so — like the loan/mortgage
  // reminders above — this is stamped with today's start and keeps showing
  // once per day for as long as it sits unaddressed, rather than vanishing
  // after a fixed window the way a resolved listing rejection does.
  if (me.sideHustleDenialNote) {
    out.push({
      id: "sh-denied-" + nzDateKey(), ts: dayStart, icon: "briefcase", tone: "coral",
      title: "Your side hustle change was denied",
      body: me.sideHustleDenialNote,
      href: "student"
    });
  }
  return out;
}

function notifQuizItems(me, cls) {
  const dayStart = notifTodayStartMs();
  const today = nzDateKey();
  const rank = { overdue: 0, today: 1, upcoming: 2 };
  return (cls.quizzes || []).filter(q => {
    if (!q.active || (!quizModuleKey(q) && !q.deadline)) return false;
    const r = quizResultFor(me, q.id);
    return !r || !r.passed;
  }).sort((a, b) => (rank[quizDeadlineState(a, today)] ?? 3) - (rank[quizDeadlineState(b, today)] ?? 3)
    || (a.deadline || "").localeCompare(b.deadline || "")).slice(0, 5).map(q => {
    const st = quizDeadlineState(q, today);
    const module = LIFESTYLE_LOCKABLE_MODULES.find(m => m.key === quizModuleKey(q));
    const due = st === "overdue" ? ` It was due ${quizDeadlineLabel(q.deadline)}.`
      : st === "today" ? " It's due today."
      : st === "upcoming" ? ` Due ${quizDeadlineLabel(q.deadline)}.` : "";
    return {
    id: "quiz-" + q.id + "-" + today, ts: dayStart, icon: "quiz", tone: st === "overdue" || st === "today" ? "coral" : "gold",
    title: st === "overdue" ? `Overdue quiz: ${q.title}` : `Quiz to pass: ${q.title}`,
    body: `${module ? `Required for ${module.label}. ` : ""}You need ${q.passMark}% or better.${due}`,
    ...(module ? { onClick: `t29OpenQuizForModule(${JSON.stringify(module.key)}, ${JSON.stringify(q.id)})` }
      : { href: "student#practiceQuizzes" }), action: true
    };
  });
}

// Teachers: students who haven't passed a quiz whose deadline has gone by. Derived from the class
// and its students (nothing is written), and re-read at most every 10 minutes because it needs the
// whole class's results. The count is part of the id, so one more late student shows as new.
let NOTIF_TQ = { key: "", expires: 0, items: [], pending: null };
async function notifTeacherQuizItems(classCode) {
  const today = nzDateKey();
  const key = classCode + ":" + today;
  const now = Date.now();
  if (NOTIF_TQ.key === key && NOTIF_TQ.pending) return NOTIF_TQ.pending;
  if (NOTIF_TQ.key === key && now < NOTIF_TQ.expires) return NOTIF_TQ.items;
  const cache = { key, expires: 0, items: NOTIF_TQ.key === key ? NOTIF_TQ.items : [], pending: null };
  NOTIF_TQ = cache;
  cache.pending = notifLoadTeacherQuizItems(classCode, today).then(items => {
    cache.items = items;
    cache.expires = now + 10 * 60 * 1000;
    return items;
  }).catch(() => cache.items).finally(() => { cache.pending = null; });
  return cache.pending;
}

async function notifLoadTeacherQuizItems(classCode, today) {
  const cls = withNewModuleDefaults(await getClassCached(classCode));
  if (!cls || !(cls.quizzes || []).some(q => q.active && q.deadline && q.deadline < today)) return [];
  const rows = quizOverdueRows(cls, await getClassStudents(classCode, cls), today);
  return rows.map(r => {
    const n = r.students.length, names = r.students.slice(0, 4).map(s => s.name).join(", ");
    return {
      id: "tq-" + r.quiz.id + "-" + today + "-" + n, ts: notifTodayStartMs(today), icon: "quiz", tone: "coral",
      title: `${n} ${n === 1 ? "student hasn't" : "students haven't"} passed "${r.quiz.title}"`,
      body: `Due ${quizDeadlineLabel(r.quiz.deadline)}. ${names}${n > 4 ? ` and ${n - 4} more` : ""}.`,
      href: "quizzes#overdueWrap"
    };
  });
}

function notifMarketplaceItems(me, cls) {
  if (!cls.marketplace || !cls.marketplace.enabled) return [];
  const dayStart = notifTodayStartMs();
  const out = [];
  (cls.listings || []).forEach(l => {
    if (l.seller === me.username && l.status === "active") {
      // One item per offer (not one per listing), so every new offer — even a lower one, or one
      // that arrives after another was declined — is its own unread item and its own device alert.
      (l.offers || []).filter(o => o.status === "open").forEach(o => {
        const q = Math.max(1, Math.floor(Number(o.quantity) || 1));
        const who = String(o.buyerName || "").trim() || "A classmate";
        const total = Math.round(o.amount * q * 100) / 100;
        out.push({
          id: "offer-" + l.id + "-" + o.id,
          ts: Math.max(dayStart, o.ts || 0), icon: "swap", tone: "gold",
          title: `${who} offered ${fmtMoney(o.amount)}${q > 1 ? " each" : ""} for ${q > 1 ? q + " × " : ""}${l.name}`,
          body: (q > 1 ? `${fmtMoney(total)} in total. ` : "") + `Your asking price is ${fmtMoney(l.price)}${q > 1 ? " each" : ""}. Open the Trade Centre to accept or decline.` + (o.note ? ` “${String(o.note).slice(0, 80)}”` : ""),
          href: "marketplace", action: true
        });
      });
    }
    // Buyer side: the seller turned an offer down, or answered it with a counter-offer.
    (l.offers || []).filter(o => o.buyer === me.username).forEach(o => {
      const q = Math.max(1, Math.floor(Number(o.quantity) || 1));
      if (o.status === "declined" && o.declinedBy === "seller" && trustedNow().getTime() - (o.respondedTs || 0) < 3 * 86400000) {
        out.push({
          id: "offer-declined-" + l.id + "-" + o.id, ts: o.respondedTs || dayStart, icon: "swap", tone: "coral",
          title: `Your offer on ${l.name} was declined`,
          body: `The seller didn't accept ${fmtMoney(o.amount)}${q > 1 ? " each for " + q : ""}. You can send a new offer or buy it at the asking price.`,
          href: "marketplace"
        });
      }
      if (o.status === "countered" && o.counter && l.status === "active") {
        out.push({
          id: "offer-counter-" + l.id + "-" + o.id, ts: Math.max(dayStart, o.counter.ts || 0), icon: "swap", tone: "gold",
          title: `Counter-offer on ${l.name}: ${fmtMoney(o.counter.amount)}${q > 1 ? " each" : ""}`,
          body: `You offered ${fmtMoney(o.amount)}. Open the Trade Centre to accept or decline.` + (o.counter.note ? ` “${String(o.counter.note).slice(0, 80)}”` : ""),
          href: "marketplace", action: true
        });
      }
    });
    if (l.seller === me.username && l.status === "pending") {
      out.push({
        id: "pending-" + l.id, ts: l.ts || dayStart, quiet: true, icon: "swap", tone: "navy",
        title: `${l.name}${listingQuantity(l) > 1 ? " ×" + listingQuantity(l) : ""} ${listingQuantity(l) > 1 ? "are" : "is"} waiting for teacher approval`,
        body: `Listed at ${fmtMoney(l.price)}. It goes live once your teacher approves it.`,
        href: "marketplace"
      });
    }
    if (l.seller === me.username && l.status === "rejected" && trustedNow().getTime() - (l.ts || 0) < 3 * 86400000) {
      out.push({
        id: "rejected-" + l.id, ts: l.ts || dayStart, icon: "swap", tone: "coral",
        title: `Your listing for ${l.name} was taken down`,
        body: l.rejectReason || "Your teacher removed this listing.",
        href: "marketplace"
      });
    }
  });
  return out;
}

/* ---- Trade Centre: "tell me when something new is listed" (opt-in) ----
   Per student, per device, kept in localStorage like device alerts. The stored value is
   when they switched it on, so only listings that go live AFTER that are announced.
   Items are ordinary bell items, so device alerts (if on) cover them too. */
function notifMktNewKey(u) { return "t29-mkt-new-" + u; }
function notifMktNewGet(u) { try { return Number(localStorage.getItem(notifMktNewKey(u))) || 0; } catch (e) { return 0; } }
function notifMktNewSet(u, on) {
  try { if (on) localStorage.setItem(notifMktNewKey(u), String(Date.now())); else localStorage.removeItem(notifMktNewKey(u)); } catch (e) { /* private mode */ }
}
function notifMarketplaceNewListingItems(me, cls) {
  const since = notifMktNewGet(me.username);
  if (!since || !cls.marketplace || !cls.marketplace.enabled) return [];
  const cutoff = Math.max(since, trustedNow().getTime() - 3 * 86400000);
  return (cls.listings || []).filter(l => l.status === "active" && l.seller !== me.username && (l.liveTs || l.ts || 0) > cutoff).map(l => {
    const q = listingQuantity(l);
    return {
      id: "newlisting-" + l.id, ts: l.liveTs || l.ts, icon: "swap", tone: "gold",
      title: `New in the Trade Centre: ${l.name}${q > 1 ? " ×" + q : ""}`,
      body: `A classmate listed ${q > 1 ? "these" : "it"} at ${fmtMoney(l.price)}${q > 1 ? " each" : ""}. Open the Trade Centre to take a look.`,
      href: "marketplace"
    };
  });
}

// ---- Teachers: requests from students (see t29NotifyTeacher in data-core.js) ----
// Where each kind of request is dealt with, and its icon. These are fixed here, never taken
// from the stored notice, because that text is written by students.
const NOTIF_INBOX_TTL_MS = 14 * 24 * 3600 * 1000;
const NOTIF_INBOX_KINDS = {
  time:    { icon: "hourglass", href: "teacher#timeExemptionBanner" },
  hustle:  { icon: "briefcase", href: "jobs#applicationsCard" },
  job:     { icon: "briefcase", href: "jobs#applicationsCard" },
  card:    { icon: "wallet",    href: "bank#cardTeacherCard" },
  account: { icon: "piggy",     href: "bank#acctTeacherCard" },
  listing: { icon: "swap",      href: "marketplace#approvalCard" },
  sublet:  { icon: "house",     href: "property#pane-classmates" },
  tick:    { icon: "briefcase", href: "jobs#logTrackerCard" },
  reportreset: { icon: "chart", href: "reports#resetRequestsCard" }
};
function notifTeacherInboxItems(inbox) {
  const cutoff = trustedNow().getTime() - NOTIF_INBOX_TTL_MS;
  const out = [];
  (Array.isArray(inbox) ? inbox : []).forEach(n => {
    const k = n && NOTIF_INBOX_KINDS[n.kind];
    if (!k || !n.title || (n.ts || 0) < cutoff) return;
    out.push({
      id: "ti-" + n.user + "-" + n.kind + "-" + n.ts, ts: n.ts, icon: k.icon,
      tone: n.st === "cancel" ? "coral" : "gold", title: n.title, body: n.body || "", href: k.href
    });
  });
  out.sort((a, b) => b.ts - a.ts);
  return out;
}

// ---- Teachers: students who missed a payment (see missedPaymentsOn in data-money.js) ----
// Nothing is written anywhere. Each morning the bell works out, from the students' own schedules, who didn't
// pay a bill that fell due on an earlier day, and stamps that day's notice at the start of the NEXT day: a
// rent missed on Sunday is in the bell from Monday morning. The last few days stay in the bell so a teacher
// who didn't open the site on Monday still sees it on Tuesday. The result is kept on this device for the
// rest of the day, so it costs one read of the class's students per day rather than one per refresh.
// Each teacher chooses for themselves (users/{teacher}.notifMissedPayOff, set from the teacher page).
const NOTIF_MISSED_DAYS = 7;
let NOTIF_MISSED_OFF = null;      // this session's choice, until the saved one is read back
let NOTIF_MISSED_INFLIGHT = null;
function notifMissedPayKey(classCode, today) { return "t29-missed-pay:" + classCode + ":" + today; }
function notifMissedPayOff(me) {
  return NOTIF_MISSED_OFF !== null ? NOTIF_MISSED_OFF : !!(me && me.notifMissedPayOff === true);
}
// Called by the teacher page after the switch is saved, so the bell changes straight away.
function notifSetMissedPayOff(off) {
  NOTIF_MISSED_OFF = !!off;
  if (NOTIF_USER && NOTIF_CLASS && NOTIF_IS_TEACHER) notifRefresh(NOTIF_USER, NOTIF_CLASS).catch(() => {});
}
async function notifMissedPayDays(classCode, today) {
  const key = notifMissedPayKey(classCode, today);
  try {
    const saved = JSON.parse(localStorage.getItem(key) || "null");
    if (Array.isArray(saved)) return saved;
  } catch (e) { /* unreadable: work it out again */ }
  const cls = await getClassCached(classCode);
  if (!cls || cls.archived || typeof missedPaymentsOn !== "function") return [];
  withNewModuleDefaults(cls);
  const students = (await getClassStudents(classCode, cls)).filter(s => s && s.username && s.role !== "teacher");
  const first = cls.createdAt ? nzDateKey(new Date(cls.createdAt)) : "";
  const days = [];
  for (let back = 1; back <= NOTIF_MISSED_DAYS; back++) {
    const day = dateKeyPlusDays(today, -back);
    if (first && day < first) break;
    const who = [];
    students.forEach(s => {
      let missed = [];
      try { missed = missedPaymentsOn(cls, s, s.username, day); } catch (e) { /* one odd record shouldn't hide the rest */ }
      if (missed.length) who.push({ name: String(s.name || s.username), what: Array.from(new Set(missed.map(m => m.label))) });
    });
    if (who.length) days.push({ day, who });
  }
  try {
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const k = localStorage.key(i);
      if (k && k.startsWith("t29-missed-pay:") && k !== key) localStorage.removeItem(k);
    }
    localStorage.setItem(key, JSON.stringify(days));
  } catch (e) { /* private mode: it is just worked out again next time */ }
  return days;
}
async function notifMissedPayItems(classCode, me) {
  if (notifMissedPayOff(me)) return [];
  const today = nzDateKey();
  let days = [];
  try {
    if (!NOTIF_MISSED_INFLIGHT || NOTIF_MISSED_INFLIGHT.today !== today) {
      const task = { today, p: notifMissedPayDays(classCode, today) };
      NOTIF_MISSED_INFLIGHT = task;
      task.p.finally(() => { if (NOTIF_MISSED_INFLIGHT === task) NOTIF_MISSED_INFLIGHT = null; }).catch(() => {});
    }
    days = await NOTIF_MISSED_INFLIGHT.p;
  } catch (e) { return []; }
  const now = trustedNow().getTime();
  return days.map(d => {
    const ts = nzTimeToMs(dateKeyPlusDays(d.day, 1), 0); // the start of the day after
    if (!(ts <= now)) return null;
    const n = d.who.length, weekday = budgetDayWord(d.day);
    const lines = d.who.map(w => n === 1 ? w.what.join(", ") : w.name + ": " + w.what.join(", "));
    return {
      id: "missed-" + d.day, ts, icon: "wallet", tone: "coral",
      title: (n === 1 ? d.who[0].name : n + " students") + " missed a payment on " + weekday,
      body: n === 1 ? lines[0] + "." : lines.join(". ") + ".", href: "teacher"
    };
  }).filter(Boolean);
}

/* Builds the whole feed. `action: true` items — the things that actually
   need the student to do something — always sort above the informational
   market moves, and within each group it's newest first. */
// Things the TEACHER changed that touch this student (a price they own, a
// card's rewards, a manual market run ...). Unlike every other builder these
// are read from class.teacherNotices, which the teacher's pages write via
// t29NotifyStudents() (data-core.js) — a teacher's edit leaves no other trace.
const NOTIF_TEACHER_TTL_MS = 7 * 24 * 3600 * 1000;
// Teacher notices sit on the class doc, which every classmate's client is allowed
// to write to (student actions post notices too), so nothing in one can be trusted
// as markup: tone/icon become class names and href becomes a link target.
function notifSafeTone(t) { return /^[a-z]{2,12}$/.test(String(t || "")) ? t : "gold"; }
function notifSafeIcon(i) { return /^[a-z0-9_-]{1,30}$/i.test(String(i || "")) ? i : "bell"; }
function notifSafeHref(h) {
  h = String(h || "");
  if (!h || !/^(?![a-z][a-z0-9+.-]*:|\/\/)[\w\-./]*(\?[\w\-=&%.]*)?(#[\w\-]*)?$/i.test(h)) return "";
  const base = new URL(".", location.href);
  const target = new URL(h, location.href);
  return target.origin === base.origin && target.pathname.startsWith(base.pathname) ? h : "";
}
function notifRecentCrises(me, cls, cutoff) {
  return (cls?.crisisLog || []).filter(e => e.ts >= cutoff && e.ts >= (me.joinedAt || 0));
}
function notifTeacherChangeItems(me, cls) {
  const list = cls && Array.isArray(cls.teacherNotices) ? cls.teacherNotices : [];
  const cutoff = trustedNow().getTime() - NOTIF_TEACHER_TTL_MS;
  const out = notifRecentCrises(me, cls, cutoff).map(e => ({
    id: "crisis-" + e.id, ts: e.ts, icon: "chart", tone: "gold",
    title: "Classroom crisis: " + e.name, body: crisisMarketSummary(e), href: "events#history"
  }));
  list.forEach(n => {
    if (!n || !n.id || !n.title || (n.ts || 0) < cutoff) return;
    const mine = n.to === "all" || (Array.isArray(n.to) && n.to.indexOf(me.username) !== -1);
    if (!mine) return;
    out.push({
      id: "tch-" + n.id, ts: n.ts, icon: notifSafeIcon(n.icon), tone: notifSafeTone(n.tone),
      title: String(n.title), body: String(n.body || ""), href: notifSafeHref(n.href)
    });
  });
  return out;
}

function notifAnimateCrisis(dialog) {
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return [];

  const slamDuration = 180;
  const shake = [
    { translate: "-16px 12px", offset: 0 },
    { translate: "15px -9px", offset: .06 },
    { translate: "-12px 7px", offset: .12 },
    { translate: "9px -5px", offset: .18 },
    { translate: "-11px 8px", offset: .24 },
    { translate: "8px -6px", offset: .31 },
    { translate: "-6px 4px", offset: .39 },
    { translate: "5px -3px", offset: .48 },
    { translate: "-3px 2px", offset: .58 },
    { translate: "2px -2px", offset: .69 },
    { translate: "-1px 1px", offset: .81 },
    { translate: "0px", offset: 1 }
  ];
  // Animate the page's rendered sections individually so the body stays untransformed
  // and viewport-fixed widgets and the sidebar keep their positioning on scrolled pages.
  const targets = Array.from(document.body.children).filter(el => el.getClientRects().length);
  const slam = dialog.animate([
    { opacity: 0, transform: "translateY(-96px) scale(1.18)" },
    { opacity: 1, offset: .35 },
    { opacity: 1, transform: "none" }
  ], { id: "crisis-alert-slam", duration: slamDuration, easing: "cubic-bezier(.55,.05,.85,.55)" });
  const shakes = targets.map(el => el.animate(shake, {
    id: "crisis-alert-shake", delay: slamDuration, duration: 1600
  }));
  // Give the popup its own recoil on top of the page's shared movement.
  const landing = dialog.animate([
    { transform: "rotate(-1deg) scale(.99,.94)" },
    { transform: "rotate(.85deg) scale(1.012,1.025)", offset: .175 },
    { transform: "rotate(-.6deg) scale(.998,.985)", offset: .35 },
    { transform: "rotate(.45deg)", offset: .53 },
    { transform: "rotate(-.3deg)", offset: .7 },
    { transform: "none" }
  ], { id: "crisis-alert-landing", delay: slamDuration, duration: 550 });
  return [slam, ...shakes, landing];
}

function notifShowCrisis(event, onClose) {
  if (!document.getElementById("t29CrisisAlertCss")) {
    const style = document.createElement("style");
    style.id = "t29CrisisAlertCss";
    style.textContent = `
      .crisis-alert {
        width: calc(100% - 2rem);
        border: 1px solid var(--line);
        color: var(--ink);
      }
      .crisis-alert::backdrop { background: var(--modal-scrim,rgba(31,43,68,.55)); }
      .crisis-alert .crisis-alert-impact { display: block; background: var(--surface-2); }
      .crisis-alert-impact h3 { margin: 0 0 4px; font-size: var(--fs-sm); }
      .crisis-alert-impact dl { margin: 0; }
      .crisis-alert-market { display: flex; align-items: baseline; justify-content: space-between; gap: 12px; padding: 6px 0; }
      .crisis-alert-market + .crisis-alert-market { border-top: 1px solid var(--line); }
      .crisis-alert-market:last-child { padding-bottom: 0; }
      .crisis-alert-market dd { margin: 0; font-weight: 800; font-variant-numeric: tabular-nums; white-space: nowrap; }
      @media (prefers-reduced-motion: reduce) {
        .crisis-alert button.btn { transition: none; transform: none; }
      }`;
    document.head.appendChild(style);
  }
  const markets = crisisMarketChanges(event);
  const dialog = document.createElement("dialog");
  dialog.className = "anw-modal-card be-card crisis-alert";
  dialog.setAttribute("role", "alertdialog");
  dialog.setAttribute("aria-modal", "true");
  dialog.setAttribute("aria-labelledby", "crisisAlertLabel crisisAlertTitle");
  dialog.setAttribute("aria-describedby", "crisisAlertBody");
  dialog.innerHTML = `
    <div class="be-heading">
      <span class="badge coral" id="crisisAlertLabel">Classroom crisis</span>
      <h2 class="be-title" id="crisisAlertTitle">${escapeHtml(event.name)}</h2>
      <p id="crisisAlertBody">Prices in your classroom economy have changed.</p>
    </div>
    ${markets.length ? `<section class="be-summary crisis-alert-impact" aria-labelledby="crisisAlertImpactTitle">
      <h3 id="crisisAlertImpactTitle">Average price changes</h3>
      <dl>${markets.map(({ label, change }) => `<div class="crisis-alert-market">
        <dt>${escapeHtml(label)}</dt><dd>${escapeHtml(change)}</dd>
      </div>`).join("")}</dl>
    </section>` : ""}
    <form method="dialog"><button class="btn coral be-full" autofocus>Got it</button></form>`;
  document.body.appendChild(dialog);
  dialog.showModal();
  const animations = notifAnimateCrisis(dialog);
  dialog.addEventListener("close", () => {
    animations.forEach(animation => animation.cancel());
    dialog.remove();
    onClose();
  }, { once: true });
}

let NOTIF_CRISIS_REFRESH = null;
function notifWatchCrises(student) {
  const { username, classCode } = student;
  const key = `t29-crisis-seen:${classCode}:${username}`;
  const seen = new Set();
  let latestClass, retry, unwatch;
  let showing = false;

  function readSeen() {
    try {
      const saved = JSON.parse(localStorage.getItem(key));
      if (Array.isArray(saved)) saved.forEach(id => seen.add(id));
    } catch (e) { /* the in-memory set still covers this visit */ }
  }

  function showNext() {
    clearTimeout(retry);
    if (document.hidden || showing || !latestClass) return;
    readSeen();
    const cutoff = trustedNow().getTime() - NOTIF_TEACHER_TTL_MS;
    // The class log is newest first. Present missed crises in the order they happened.
    const event = notifRecentCrises(student, latestClass, cutoff).reverse().find(e => e.id && !seen.has(e.id));
    if (!event) return;
    const openDialogs = document.querySelectorAll('dialog[open], [aria-modal="true"], .anw-modal-overlay, .t29-modal-backdrop, #t29LevelupOverlay');
    if (Array.from(openDialogs).some(el => el.getClientRects().length)) {
      retry = setTimeout(showNext, 750);
      return;
    }
    notifShowCrisis(event, () => {
      readSeen();
      seen.add(event.id);
      try { localStorage.setItem(key, JSON.stringify([...seen].slice(-100))); } catch (e) { /* optional storage */ }
      showing = false;
      showNext();
    });
    showing = true;
  }

  function update(cls) {
    latestClass = cls;
    showNext();
  }

  function syncWatch() {
    if (document.hidden) {
      unwatch?.();
      unwatch = null;
      clearTimeout(retry);
      return;
    }
    if (!unwatch && typeof t29WatchDoc === "function") {
      unwatch = t29WatchDoc("classes", classCode, (cls, info) => {
        if (info?.error) { unwatch?.(); unwatch = null; return; }
        if (!info?.fromCache && !info?.hasPendingWrites) update(cls);
      });
    }
    showNext();
  }

  document.addEventListener("visibilitychange", syncWatch);
  syncWatch();
  return cls => {
    if (!unwatch || latestClass === undefined) latestClass = cls;
    showNext();
  };
}

/* ---- Dismissing to-do items ----
   A student can dismiss any item (X on every row of the dashboard's
   "To do today" and of the bell; only the password-lock notice stays). Remembered per device by item id.
   Most ids carry today's date, so a dismissed reminder for something still
   unresolved (a loan, rent, transport) comes back tomorrow; one-off items stay gone.
   "Show dismissed" on the dashboard brings them all back. */
function notifTodoKey(u) { return "t29-todo-dismissed-" + u; }
const NOTIF_TODO_PAGE = new Map();
function notifTodoMap(u) {
  let saved;
  try { saved = JSON.parse(localStorage.getItem(notifTodoKey(u)) || "{}"); } catch { /* Storage is optional. */ }
  return { ...(saved && !Array.isArray(saved) && typeof saved === "object" ? saved : {}), ...NOTIF_TODO_PAGE.get(u) };
}
function notifTodoDismiss(u, id) {
  if (!u || !id) return;
  const m = { ...notifTodoMap(u), [id]: Date.now() }, cutoff = Date.now() - 14 * 86400000;
  const keep = Object.create(null);
  Object.keys(m).filter(k => m[k] > cutoff).sort((a, b) => m[b] - m[a]).slice(0, 200).forEach(k => { keep[k] = m[k]; });
  try {
    localStorage.setItem(notifTodoKey(u), JSON.stringify(keep));
    NOTIF_TODO_PAGE.delete(u);
  } catch { NOTIF_TODO_PAGE.set(u, keep); }
  notifDropItem(id);
}
function notifTodoRestoreAll(u) {
  NOTIF_TODO_PAGE.delete(u);
  try { localStorage.removeItem(notifTodoKey(u)); } catch { /* Cleared for this visit. */ }
}
function notifDropItem(id) {
  NOTIF_ITEMS = NOTIF_ITEMS.filter(n => n.id !== id);
  if (typeof notifPaint === "function") notifPaint();
}
function notifDismissFromBell(ev, btn) {
  ev.preventDefault(); ev.stopPropagation();
  notifTodoDismiss(NOTIF_USER, btn.getAttribute("data-nid"));
  if (typeof refreshTodo === "function") refreshTodo();
}

/* ---- Swipe to delete (phones and tablets) ----
   Drag a bell row sideways: a red "Delete" strip opens behind it. Let go past ~40% of the
   width (or flick it) and the row slides away and is dismissed; otherwise it springs back.
   Touch and pen only, so a mouse can still select text and click links; vertical drags still scroll.
   "Delete" here means the same as the X on a student's row: hidden on this device (notifTodoDismiss).
   Teachers use it too, so the class's request inbox itself is never touched. */
let NOTIF_SWIPE_ACTIVE = false, NOTIF_SWIPE_PENDING = false, NOTIF_SWIPE_CLICK_BLOCK = 0;
function notifSwipePaint(s, dx) {
  s.row.style.transform = dx ? "translate3d(" + dx + "px,0,0)" : "";
  s.bg.style.width = Math.abs(dx) + "px";
  s.bg.classList.toggle("from-left", dx > 0);
  s.bg.classList.toggle("show-label", Math.abs(dx) > 70);
}
function notifSwipeEnd() {
  NOTIF_SWIPE_ACTIVE = false;
  if (NOTIF_SWIPE_PENDING) { NOTIF_SWIPE_PENDING = false; notifRenderList(); }
}
function notifSwipeOut(s) {
  const w = s.wrap.offsetWidth, dir = s.dx < 0 ? -1 : 1;
  const finish = () => { NOTIF_SWIPE_ACTIVE = false; NOTIF_SWIPE_PENDING = false; notifTodoDismiss(NOTIF_USER, s.id); if (typeof refreshTodo === "function") refreshTodo(); };
  s.wrap.classList.add("leaving");
  notifSwipePaint(s, dir * w);
  if (window.matchMedia && matchMedia("(prefers-reduced-motion: reduce)").matches) return finish();
  setTimeout(() => {
    s.wrap.style.height = s.wrap.offsetHeight + "px";
    void s.wrap.offsetHeight;
    s.wrap.classList.add("collapse");
    s.wrap.style.height = "0px";
    setTimeout(finish, 190);
  }, 170);
}
function notifInitSwipe(list) {
  let s = null;
  list.addEventListener("pointerdown", ev => {
    if (ev.pointerType === "mouse" || !ev.isPrimary || NOTIF_SWIPE_ACTIVE) return;
    const wrap = ev.target.closest && ev.target.closest(".notif-swipe");
    if (!wrap) return;
    s = { wrap, row: wrap.querySelector(".notif-row"), bg: wrap.querySelector(".notif-swipe-bg"), id: wrap.getAttribute("data-nid"),
      x: ev.clientX, y: ev.clientY, dx: 0, t: Date.now(), drag: false, pid: ev.pointerId };
  });
  list.addEventListener("pointermove", ev => {
    if (!s || ev.pointerId !== s.pid) return;
    const dx = ev.clientX - s.x, dy = ev.clientY - s.y;
    if (!s.drag) {
      if (Math.abs(dy) > 8 && Math.abs(dy) >= Math.abs(dx)) { s = null; return; } // it's a scroll, not a swipe
      if (Math.abs(dx) < 10) return;
      s.drag = true; NOTIF_SWIPE_ACTIVE = true; s.wrap.classList.add("dragging");
      try { list.setPointerCapture(ev.pointerId); } catch (e) {}
    }
    s.dx = dx;
    notifSwipePaint(s, dx);
  });
  const release = (ev, cancelled) => {
    if (!s || ev.pointerId !== s.pid) return;
    const cur = s; s = null;
    if (!cur.drag) return;
    NOTIF_SWIPE_CLICK_BLOCK = Date.now();
    cur.wrap.classList.remove("dragging");
    const dist = Math.abs(cur.dx), speed = dist / Math.max(1, Date.now() - cur.t);
    if (!cancelled && (dist > cur.wrap.offsetWidth * 0.4 || (dist > 60 && speed > 0.5))) return notifSwipeOut(cur);
    notifSwipePaint(cur, 0); // spring back
    setTimeout(notifSwipeEnd, 200);
  };
  list.addEventListener("pointerup", ev => release(ev, false));
  list.addEventListener("pointercancel", ev => release(ev, true));
  // The tap that ends a drag must not open the notification underneath.
  list.addEventListener("click", ev => {
    if (Date.now() - NOTIF_SWIPE_CLICK_BLOCK < 400) { ev.preventDefault(); ev.stopPropagation(); }
  }, true);
}

function buildNotifications(me, cls, opts) {
  let items = [].concat(
    notifLoanItems(me),
    notifCardItems(me, cls),
    notifMortgageItems(me, cls),
    notifPropertyRentalItems(me, cls),
    notifNpcRentalItems(me, cls),
    notifTransportItems(me, cls),
    notifTermDepositItems(me, cls),
    notifMarketItems(me, cls),
    notifEventItems(me, cls),
    notifPromotionItems(me),
    notifSideHustleItems(me, cls),
    notifSideHustleRequestItems(me, cls),
    notifQuizItems(me, cls),
    notifMarketplaceItems(me, cls),
    notifMarketplaceNewListingItems(me, cls),
    notifTeacherChangeItems(me, cls)
  );
  if (!(opts && opts.keepDismissed)) {
    const dismissed = notifTodoMap(me.username);
    items = items.filter(n => !Object.hasOwn(dismissed, n.id));
  }
  // Order: needs-action first, then unread-over-read, then newest first.
  // The unread tiebreaker matters because several builders (term deposits,
  // marketplace listings) carry timestamps that don't reset day to day —
  // without this, an already-read informational item can keep outranking
  // something the student genuinely hasn't seen yet.
  const lastRead = notifGetLastRead(me.username);
  items.sort((a, b) => {
    if (!!b.action !== !!a.action) return a.action ? -1 : 1;
    const aUnread = (a.ts || 0) > lastRead, bUnread = (b.ts || 0) > lastRead;
    if (aUnread !== bUnread) return aUnread ? -1 : 1;
    return (b.ts || 0) - (a.ts || 0);
  });
  return items.slice(0, NOTIF_MAX);
}

/* ===================== Urgent: wrong-password lockout notice =====================
   When someone enters the wrong password for this account 5 times, logging
   in is locked for 30 minutes (see "Login lockout" in data-core.js). The
   account's owner is told here, as an URGENT bell item (students) and a
   red banner at the top of the page (students and teachers), with a
   shortcut to change their password.

   Like everything else in this file, nothing is written for this: it's
   derived from /loginLocks/{email}.lastLockAt, which only the lock itself
   can set. "Dismissed" is remembered per device in localStorage (by the
   lock's timestamp) so a NEW lock always shows again. An active lock can't
   be dismissed out of the bell. */
const NOTIF_LOCK_SHOW_MS = 3 * 24 * 3600 * 1000;
let NOTIF_LOCK_CURRENT = null; // { username, ts }

function notifLockSeenKey(u) { return "t29-lock-seen-" + u; }
function notifLockIsSeen(u, ts) {
  try { return Number(localStorage.getItem(notifLockSeenKey(u)) || 0) >= ts; } catch (e) { return false; }
}
function notifLockMarkSeen(u, ts) {
  try { localStorage.setItem(notifLockSeenKey(u), String(ts)); } catch (e) { /* ignore */ }
}
async function notifLockNotice(username) {
  if (typeof t29LoginLockStatus !== "function") return null;
  const st = await t29LoginLockStatus(username);
  if (!st.lastLockAt) return null;
  const recent = Date.now() - st.lastLockAt < NOTIF_LOCK_SHOW_MS;
  if (!st.locked && (!recent || notifLockIsSeen(username, st.lastLockAt))) return null;
  return st;
}
function notifLockTime(ms) {
  return new Date(ms).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}
function notifLockText(st) {
  return st.locked
    ? `Someone entered the wrong password for your account 5 times, so logging in is locked until ${notifLockTime(st.lockedUntil)}. Please change your password now.`
    : `Someone entered the wrong password for your account 5 times (${notifRelativeTime(st.lastLockAt)}), so logging in was locked for 30 minutes. If that wasn't you, change your password.`;
}
function notifLockItem(username, st) {
  NOTIF_LOCK_CURRENT = { username, ts: st.lastLockAt };
  return {
    id: "lock-" + st.lastLockAt, ts: st.lastLockAt, icon: "lock", tone: "coral",
    title: "Urgent: password tried incorrectly 5 times", body: notifLockText(st),
    onClick: "notifLockChangePassword()", action: true, urgent: true
  };
}
function notifLockChangePassword() {
  if (NOTIF_LOCK_CURRENT) notifLockMarkSeen(NOTIF_LOCK_CURRENT.username, NOTIF_LOCK_CURRENT.ts);
  const b = document.getElementById("t29LockBanner");
  if (b) b.remove();
  if (typeof openPasswordModal === "function") openPasswordModal();
}
function notifLockDismissBanner() {
  if (NOTIF_LOCK_CURRENT) notifLockMarkSeen(NOTIF_LOCK_CURRENT.username, NOTIF_LOCK_CURRENT.ts);
  const b = document.getElementById("t29LockBanner");
  if (b) b.remove();
}
function notifInjectLockCss() {
  if (document.getElementById("t29LockCss")) return;
  const st = document.createElement("style");
  st.id = "t29LockCss";
  st.textContent = `
.t29-lock-banner{display:flex;align-items:center;gap:12px;flex-wrap:wrap;background:var(--pastel-coral-bg);border:2px solid var(--pastel-coral-border-strong);color:var(--pastel-coral-text-deep);border-radius:14px;padding:12px 16px;margin:0 0 16px;font-weight:600;line-height:1.45;}
.t29-lock-banner .t29-lock-msg{flex:1 1 260px;min-width:0;}
.t29-lock-banner .t29-lock-actions{display:flex;gap:8px;flex-wrap:wrap;}
.notif-row.urgent{background:var(--pastel-coral-bg);border-left:4px solid var(--pastel-coral-border-strong);}
.notif-row.urgent .notif-title{color:var(--pastel-coral-text-deep);}
.notif-row.urgent .notif-time{color:var(--pastel-coral-text);font-weight:800;letter-spacing:.03em;}`;
  document.head.appendChild(st);
}
function notifShowLockBanner(username, st) {
  if (notifLockIsSeen(username, st.lastLockAt)) return;
  notifInjectLockCss();
  NOTIF_LOCK_CURRENT = { username, ts: st.lastLockAt };
  let b = document.getElementById("t29LockBanner");
  if (!b) {
    const host = document.querySelector("main") || document.body;
    b = document.createElement("div");
    b.id = "t29LockBanner";
    b.className = "t29-lock-banner";
    b.setAttribute("role", "alert");
    host.insertBefore(b, host.firstChild);
  }
  b.innerHTML = `<span class="t29-lock-msg"><strong>Urgent:</strong> ${escapeHtml(notifLockText(st))}</span>
    <span class="t29-lock-actions"><button type="button" class="btn small gold" onclick="notifLockChangePassword()">Change password</button>
    <button type="button" class="btn small secondary" onclick="notifLockDismissBanner()">Dismiss</button></span>`;
}
// Teachers have no bell, so they just get the banner.
async function notifLockBootTeacher(u) {
  const st = await notifLockNotice(u.username);
  if (st) notifShowLockBanner(u.username, st);
}

/* ===================== Device alerts (per device, opt-in) =====================
   The on/off choice is a localStorage flag keyed by username, so two
   students sharing a school computer never inherit each other's choice, and
   nothing about it goes near Firestore. "On" also needs the browser's own
   permission, which is per browser and which a page can't revoke.

   LIMIT (by design of this app, which has no server code): alerts are raised
   by this page's own poll, so they work while the site is open in a tab or
   the installed app, including a background tab, but not after the browser
   is fully closed. True closed-browser push needs a server (Firebase Cloud
   Messaging or Web Push plus a Cloud Function), which this app doesn't use.
   iOS/iPadOS (16.4+) only allows notifications for a site ADDED TO THE HOME
   SCREEN (needs manifest.json, display: standalone). In an ordinary
   Safari or Chrome tab `Notification` does not exist, so the control just
   tells the student how to install it. Without a server, iOS also freezes
   a backgrounded app, so alerts only fire while it is still running.

   Which items alert: unread (newer than the shared read watermark, so
   anything read on another device stays quiet), not alerted on this device
   before, and not `quiet` (share moves and "waiting for approval" statuses).
   The bell covers most items when the page is in front of the student.
   Side hustle check-ins have a short window and always get a direct alert. */
function notifPrefKey(u) { return "t29-notif-device-" + u; }
function notifAlertedKey(u) { return "t29-notif-alerted-" + u; }
function notifGetDevicePref(u) { try { return localStorage.getItem(notifPrefKey(u)) === "1"; } catch (e) { return false; } }
function notifSetDevicePref(u, on) {
  try { if (on) localStorage.setItem(notifPrefKey(u), "1"); else localStorage.removeItem(notifPrefKey(u)); } catch (e) { /* private mode */ }
}
function notifPushSupported() {
  return typeof Notification !== "undefined" && window.isSecureContext !== false;
}
function notifIsIos() {
  return /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
}
function notifIsStandalone() {
  try { return navigator.standalone === true || window.matchMedia("(display-mode: standalone)").matches; } catch (e) { return false; }
}
// A phone or tablet. There the page being open is no reason to stay quiet (the bell is behind a menu), so alerts are not held back
// while it is in front; see notifDeviceAlertNew.
function notifIsMobile() {
  try {
    return notifIsIos() || /Android|Mobi/i.test(navigator.userAgent) ||
      (window.matchMedia("(pointer: coarse)").matches && !window.matchMedia("(hover: hover)").matches);
  } catch (e) { return false; }
}

// Gives iOS the manifest it needs to treat Add to Home Screen as a web app.
// Better still: put <link rel="manifest" href="manifest.json"> in each page's <head>.
function notifEnsureManifest() {
  if (document.querySelector('link[rel="manifest"]')) return;
  const l = document.createElement("link");
  l.rel = "manifest"; l.href = "manifest.json";
  document.head.appendChild(l);
}

function notifDeviceAlertsOn() {
  return !!NOTIF_USER && notifPushSupported() && Notification.permission === "granted" && notifGetDevicePref(NOTIF_USER);
}

function notifAlertedSet() {
  try { return new Set(JSON.parse(localStorage.getItem(notifAlertedKey(NOTIF_USER)) || "[]")); } catch (e) { return new Set(); }
}
function notifSaveAlerted(set) {
  try { localStorage.setItem(notifAlertedKey(NOTIF_USER), JSON.stringify(Array.from(set).slice(-200))); } catch (e) { /* fine */ }
}

// Registering the same URL and scope reuses the site's worker.
async function notifGetSwReg() {
  if (!("serviceWorker" in navigator)) return null;
  try {
    const reg = await navigator.serviceWorker.register("notif-sw.js?v=d7e09862");
    if (!reg.active) await Promise.race([navigator.serviceWorker.ready, new Promise(r => setTimeout(r, 4000))]);
    return reg;
  } catch (e) { return null; }
}

async function notifShowDeviceAlert(a) {
  // renotify: showing a tag again (a second test, an updated "N new notifications") sounds again instead of silently replacing the
  // old one. It is only valid together with a tag.
  const opts = { body: a.body || "", tag: a.tag, data: { url: a.url || "" }, renotify: !!a.tag, vibrate: [200, 100, 200] };
  const reg = await notifGetSwReg();
  if (reg && reg.showNotification) {
    try { await reg.showNotification(a.title, opts); return true; } catch (e) { /* fall through */ }
  }
  try {
    const n = new Notification(a.title, opts);
    n.onclick = () => { window.focus(); if (a.url) location.href = a.url; n.close(); };
    return true;
  } catch (e) { return false; }
}

const NOTIF_ALERTING = new Set();
// True from page open, and again each time the page comes back to the front, until the next look at the list: whatever is already
// waiting then is what the bell badge shows, so it isn't announced a second time. Alerts are for what arrives after that.
let NOTIF_ALERT_QUIET_SYNC = true;
function notifDeviceAlertNew() {
  if (!notifDeviceAlertsOn()) return;
  const visible = document.visibilityState === "visible";
  const quiet = visible && NOTIF_ALERT_QUIET_SYNC;
  if (visible) NOTIF_ALERT_QUIET_SYNC = false;
  const lastRead = notifGetLastRead(NOTIF_USER);
  const seen = notifAlertedSet();
  let fresh = NOTIF_ITEMS.filter(n => !n.quiet && (n.ts || 0) > lastRead && !seen.has(n.id) && !NOTIF_ALERTING.has(n.id));
  if (!fresh.length) return;
  // Computer: the bell is in view while the page is in front, so it covers new items. Phone: only the items already waiting
  // when the page opened or came back are left to the bell; anything that arrives while it is open still alerts, like the test.
  const bellCovers = notifIsMobile() ? quiet : visible && document.hasFocus();
  if (bellCovers) {
    fresh.filter(n => !n.directDeviceAlert).forEach(n => seen.add(n.id));
    notifSaveAlerted(seen);
    fresh = fresh.filter(n => n.directDeviceAlert);
  }
  function deliver(items, alert) {
    items.forEach(n => NOTIF_ALERTING.add(n.id));
    notifShowDeviceAlert(alert).then(shown => {
      if (!shown) return;
      const saved = notifAlertedSet();
      items.forEach(n => saved.add(n.id));
      notifSaveAlerted(saved);
    }).catch(() => {}).finally(() => items.forEach(n => NOTIF_ALERTING.delete(n.id)));
  }
  const clip = t => (t || "").length > 140 ? t.slice(0, 137) + "…" : (t || "");
  const deliverOne = n => deliver([n], {
    title: n.title, body: clip(n.body), tag: "t29-" + n.id,
    url: n.href ? new URL(n.href, location.href).href : ""
  });
  fresh.filter(n => n.directDeviceAlert).forEach(deliverOne);
  fresh = fresh.filter(n => !n.directDeviceAlert);
  if (fresh.length > 3) {
    deliver(fresh, {
      title: `${fresh.length} new notifications`,
      body: clip(fresh.slice(0, 2).map(n => n.title).join(" · ") + ` and ${fresh.length - 2} more`),
      tag: "t29-notif-summary"
    });
  } else {
    fresh.forEach(deliverOne);
  }
}

// Tab title "(3) …" and the installed-app icon badge, only while alerts are on.
function notifSyncTabBadge(n) {
  const on = notifDeviceAlertsOn();
  const base = document.title.replace(/^\(\d+\)\s*/, "");
  const want = on && n > 0 ? `(${n}) ${base}` : base;
  if (document.title !== want) document.title = want;
  try {
    if (on && n > 0 && navigator.setAppBadge) navigator.setAppBadge(n)?.catch(() => {});
    else if (navigator.clearAppBadge) navigator.clearAppBadge()?.catch(() => {});
  } catch (e) { /* badge API is optional */ }
}

// Alerts need the poll to keep running in a background tab.
let NOTIF_CLASS = null;
function notifSyncPolling() {
  if (!NOTIF_USER || !NOTIF_CLASS) return;
  if (document.hidden && !notifDeviceAlertsOn()) notifStopPoll();
  else notifStartPoll(NOTIF_USER, NOTIF_CLASS);
}

async function notifDeviceEnable() {
  if (!notifPushSupported()) return false;
  let perm = Notification.permission;
  if (perm === "default") {
    try {
      perm = await new Promise((resolve, reject) => Notification.requestPermission(resolve)?.then(resolve, reject));
    } catch { return false; }
  }
  if (perm !== "granted") { notifDeviceRepaintAll(); return false; }
  notifSetDevicePref(NOTIF_USER, true);
  // Don't flood them with everything already sitting in the bell.
  const seen = notifAlertedSet();
  NOTIF_ITEMS.forEach(n => seen.add(n.id));
  notifSaveAlerted(seen);
  notifSyncPolling();
  notifUpdateBadge();
  notifDeviceRepaintAll();
  notifShowDeviceAlert({ title: "Alerts are on for this device", body: "You'll get a ping here when something new needs you.", tag: "t29-test" });
  return true;
}
function notifDeviceDisable() {
  notifSetDevicePref(NOTIF_USER, false);
  notifSyncPolling();
  notifUpdateBadge();
  notifDeviceRepaintAll();
}

/* ---- The on/off control. notifDeviceControl(hostElement) renders it into
   any container (the bell panel uses it; settings-menu.js can call it too)
   and keeps it in sync across every place it's shown. ---- */
const NOTIF_DEVICE_HOSTS = new Set();
function notifInjectDeviceCss() {
  if (document.getElementById("t29DeviceCss")) return;
  const st = document.createElement("style");
  st.id = "t29DeviceCss";
  // Reuses the settings popover's own row + switch classes (so dark mode and
  // spacing come from style.css); this only adds the bar it sits in inside
  // the bell panel, and the inline "Send a test" link.
  st.textContent = `
.t29-da{flex-shrink:0;padding:11px 16px;border-bottom:1.5px solid var(--line);background:var(--bg);}
.settings-popover-desc button[data-da]{all:unset;cursor:pointer;text-decoration:underline;font-weight:700;color:inherit;}
.settings-popover-desc button[data-da]:focus-visible{outline:2px solid var(--gold);outline-offset:2px;}`;
  document.head.appendChild(st);
}
function notifDeviceControl(host) {
  if (!host) return false;
  notifInjectDeviceCss();
  NOTIF_DEVICE_HOSTS.add(host);
  notifDeviceRender(host);
  return !!NOTIF_USER;
}
function notifDeviceRepaintAll() {
  NOTIF_DEVICE_HOSTS.forEach(h => { if (!h.isConnected) NOTIF_DEVICE_HOSTS.delete(h); else notifDeviceRender(h); });
}
// One markup for both places it appears. data-style="row" (settings menu)
// renders the bare row; otherwise (bell panel) it's wrapped in a bar.
function notifDeviceRender(host) {
  if (!NOTIF_USER) { host.innerHTML = ""; return; } // teachers / not ready yet
  const supported = notifPushSupported();
  const blocked = supported && Notification.permission === "denied";
  const on = notifDeviceAlertsOn();
  let desc;
  if (!supported) {
    desc = notifIsIos()
      ? (notifIsStandalone()
          ? "Alerts need iOS or iPadOS 16.4 or newer. Update your device, then reopen the app."
          : "iPhone and iPad only allow alerts for sites added to the Home Screen. Tap Share, then Add to Home Screen, open 29 World™ from its new icon, and switch this on there.")
      : window.isSecureContext === false ? "Alerts need a secure (https) connection."
      : "Not available in this browser. Try Chrome, Edge, Firefox or Safari.";
  } else if (blocked) {
    desc = "Blocked in your browser. Allow notifications for this site in your browser's site settings, then reopen this menu.";
  } else if (on) {
    desc = `Alerts you to new notifications on this device only. Needs the site open in a tab or app. <button type="button" data-da="test">Send a test</button>`;
  } else {
    desc = "Get an alert on this device when you have a new notification. This device only.";
  }
  const row = `<div class="settings-popover-row">
      <div class="settings-popover-text">
        <div class="settings-popover-title">Notification alerts</div>
        <div class="settings-popover-desc">${desc}</div>
      </div>
      <label class="lg-switch">
        <input type="checkbox" aria-label="Notification alerts on this device"${on ? " checked" : ""}${!supported || blocked ? " disabled" : ""}>
        <span class="lg-switch-track"><span class="lg-switch-thumb"></span></span>
      </label>
    </div>`;
  host.innerHTML = host.dataset.style === "row" ? row : `<div class="t29-da">${row}</div>`;
  const cb = host.querySelector("input");
  cb.addEventListener("change", async () => {
    cb.disabled = true; // one tap = one change, even while the permission prompt is up
    if (cb.checked) await notifDeviceEnable(); else notifDeviceDisable();
    notifDeviceRepaintAll();
  });
  const test = host.querySelector('[data-da="test"]');
  if (test) test.addEventListener("click", async e => {
    e.stopPropagation();
    test.textContent = (await notifShowDeviceAlert({ title: "Test alert", body: "If you can see this, alerts work on this device.", tag: "t29-test" })) ? "Sent" : "Couldn't show it";
  });
}

/* ================= UI ================= */
let NOTIF_USER = null;
let NOTIF_ITEMS = [];
// Teachers get the same bell, fed by the class's request inbox instead (see notifTeacherInboxItems).
let NOTIF_IS_TEACHER = false;
let NOTIF_INBOX = null; // parsed inbox; null until the listener's first snapshot
let NOTIF_POLL_TIMER = null;

// The panel opens showing the top NOTIF_INITIAL_SHOW rows — since
// buildNotifications() already sorts action-needed and unread items to
// the top, this means a student always sees whatever needs them first,
// with a "Show more" row to reveal the rest instead of everything being
// visible all at once. Raised from 10 now that every held company's move
// gets its own row (see notifMarketItems) instead of just the top 4, so a
// student holding several companies isn't immediately funnelled into an
// extra click just to see all of them. NOTIF_EXPANDED resets on every
// open so it never carries a stale "expanded" state into the next visit.
const NOTIF_INITIAL_SHOW = 15;
let NOTIF_EXPANDED = false;

function notifIconFor(name, size) {
  return typeof icon === "function" ? icon(name, size || 16) : "";
}

// The bell lives inside .topbar-actions (next to Settings and Log out) so
// fitTopbar() measures it as part of the trailing block and shrinks the
// nav to match — that's what keeps the top bar on a single line.
function notifBuildBell() {
  if (document.getElementById("notifBell")) return document.getElementById("notifBell");
  const actions = document.querySelector(".topbar-actions");
  if (!actions) return null;

  const btn = document.createElement("button");
  btn.type = "button";
  btn.id = "notifBell";
  btn.className = "btn-icon-topbar notif-bell";
  btn.setAttribute("aria-haspopup", "dialog");
  btn.setAttribute("aria-controls", "notifPanel");
  btn.setAttribute("aria-expanded", "false");
  btn.setAttribute("aria-label", "Notifications");
  btn.title = "Notifications";
  btn.innerHTML = `<span class="icon-slot">${notifIconFor("bell", 18)}</span><span class="notif-dot hidden" id="notifDot">0</span>`;
  document.documentElement.classList.remove("nav-bell-pre"); // real bell replaces the reserved placeholder
  actions.insertBefore(btn, actions.firstChild);

  btn.addEventListener("click", e => {
    e.stopPropagation();
    const panel = document.getElementById("notifPanel");
    if (panel && !panel.classList.contains("hidden")) notifClose(true);
    else notifOpen();
  });

  // The nav was measured before the bell existed — re-run the fit so the
  // row still comes out to exactly one line with it included.
  if (typeof fitTopbar === "function") fitTopbar();
  return btn;
}

function notifBuildPanel() {
  let panel = document.getElementById("notifPanel");
  if (panel) return panel;
  panel = document.createElement("div");
  panel.id = "notifPanel";
  panel.className = "notif-panel hidden";
  panel.setAttribute("role", "dialog");
  panel.setAttribute("aria-label", "Notifications");
  panel.innerHTML = `
    <div class="notif-head">
      <div class="notif-head-title">${notifIconFor("bell", 15)}<span>Notifications</span></div>
      <button type="button" class="notif-markread" id="notifMarkRead">Mark all read</button>
    </div>
    <div class="notif-device" id="notifDevice"></div>
    <div class="notif-list" id="notifList"></div>
    <div class="notif-foot"><a href="bank">See my full account history ›</a></div>
  `;
  document.body.appendChild(panel);
  notifDeviceControl(panel.querySelector("#notifDevice"));
  panel.addEventListener("click", e => { e.stopPropagation(); notifHandleDeepLink(e); });
  panel.addEventListener("keydown", e => {
    if (e.key === "Escape") { e.stopPropagation(); notifClose(true); }
  });
  panel.querySelector("#notifMarkRead").addEventListener("click", () => {
    notifSetLastRead(NOTIF_USER, notifReadStamp());
    notifPaint();
  });
  return panel;
}

/* Places the panel relative to the bell, which lives in .topbar-actions —
   and .topbar-actions is in a very different place depending on the
   layout the student has chosen:
     - normal top bar : actions sit top-right, so drop the panel below and
                        right-align it to the button (the default)
     - sidebar, wide   : actions sit at the BOTTOM of a fixed left rail, so
                        "below and to the left" would put the panel
                        half-off-screen and underneath the rail itself.
                        Open to the RIGHT of the rail instead.
     - sidebar, phone  : actions are pinned to the bottom of the slide-in
                         drawer, so stack the panel directly above them.
   Everything is clamped into the viewport at the end regardless, so no
   route through this can leave the panel hanging off an edge. */
function notifPositionPanel(panel, btn) {
  const rect = btn.getBoundingClientRect();
  const margin = 10;
  panel.classList.remove("hidden");
  panel.style.maxHeight = "";
  const pr = panel.getBoundingClientRect();

  const sidebar = document.documentElement.classList.contains("sidebar-nav");
  const wideRail = sidebar && window.matchMedia("(min-width: 901px)").matches;

  let left, top;
  if (wideRail) {
    const rail = document.querySelector(".topbar");
    const railRight = rail ? rail.getBoundingClientRect().right : rect.right;
    left = railRight + 8;
    top = rect.top; // line the panel up with the bell rather than under it
  } else if (sidebar) {
    // Phone drawer: the actions bar is pinned to the bottom of the drawer,
    // so the panel gets the space above it — and is capped to that space
    // so a long list scrolls internally instead of growing back down over
    // the very buttons it is supposed to sit on top of.
    const actions = document.querySelector(".topbar-actions");
    const actionsTop = actions ? actions.getBoundingClientRect().top : window.innerHeight;
    panel.style.maxHeight = Math.max(160, actionsTop - (margin * 2) - 8) + "px";
    left = margin;
    top = actionsTop - panel.getBoundingClientRect().height - 8;
  } else {
    left = rect.right - pr.width;
    top = rect.bottom + 8;
  }

  left = Math.max(margin, Math.min(left, window.innerWidth - pr.width - margin));
  top = Math.max(margin, Math.min(top, window.innerHeight - panel.getBoundingClientRect().height - margin));
  panel.style.left = left + "px";
  panel.style.top = top + "px";
}

function notifOpen() {
  const btn = document.getElementById("notifBell");
  if (!btn) return;
  if (typeof smClosePopover === "function") smClosePopover();
  const panel = notifBuildPanel();
  NOTIF_EXPANDED = false;
  notifRenderList();
  notifDeviceRepaintAll(); // the browser permission may have changed since last time
  notifPositionPanel(panel, btn);
  btn.setAttribute("aria-expanded", "true");
  btn.classList.add("active");
  // Opening the panel is what marks things read — but the badge only
  // clears once the list has actually been rendered, so nothing can be
  // marked read without having been shown.
  // BUGFIX: was Date.now() — the device's own, possibly-wrong clock. Every
  // item's ts is derived from the trusted clock (see notifTodayStartMs),
  // so stamping "read" from a different, uncorrected clock could leave a
  // slow device's last-read watermark behind the items it was just shown,
  // and they'd reappear as unread the moment the badge repainted.
  const lastRead = notifGetLastRead(NOTIF_USER);
  if (!NOTIF_ITEMS.slice(NOTIF_INITIAL_SHOW).some(n => n.ts > lastRead)) notifSetLastRead(NOTIF_USER, notifReadStamp());
  notifUpdateBadge();
  panel.querySelector("#notifMarkRead").focus({ preventScroll: true });
}

function notifClose(restoreFocus = false) {
  const panel = document.getElementById("notifPanel");
  const btn = document.getElementById("notifBell");
  if (panel) panel.classList.add("hidden");
  if (btn) {
    btn.setAttribute("aria-expanded", "false");
    btn.classList.remove("active");
    if (restoreFocus && btn.getClientRects().length) btn.focus({ preventScroll: true });
  }
}

function notifUnreadCount() {
  const lastRead = notifGetLastRead(NOTIF_USER);
  return NOTIF_ITEMS.filter(n => (n.ts || 0) > lastRead).length;
}

function notifUpdateBadge() {
  const dot = document.getElementById("notifDot");
  if (!dot) return;
  const n = notifUnreadCount();
  dot.textContent = n > 9 ? "9+" : String(n);
  dot.classList.toggle("hidden", n === 0);
  const bell = document.getElementById("notifBell");
  if (bell) bell.setAttribute("aria-label", n ? `Notifications (${n} new)` : "Notifications");
  // Phone menu button (sidebar-nav.js) shows a dot too, since the bell is
  // hidden inside the closed menu there.
  if (typeof sbSyncUnreadDot === "function") sbSyncUnreadDot();
  notifSyncTabBadge(n);
}

function notifRenderList() {
  const list = document.getElementById("notifList");
  if (!list) return;
  if (NOTIF_SWIPE_ACTIVE) { NOTIF_SWIPE_PENDING = true; return; } // a swipe is mid-gesture: redraw when it ends
  if (!list._t29Swipe) { list._t29Swipe = true; notifInitSwipe(list); }
  const lastRead = notifGetLastRead(NOTIF_USER);
  if (!NOTIF_ITEMS.length) {
    const movedFocus = list.contains(document.activeElement);
    if (NOTIF_IS_TEACHER) {
      list.innerHTML = `<div class="notif-empty"><p>No requests from students.</p><p class="muted-small">When a student asks for something (more time, a job, a side hustle change, a card or bank account, a Trade Centre listing or a rental) it will show up here, as will any student who misses a payment.</p></div>`;
    } else {
      list.innerHTML = `<div class="notif-empty"><p>You're all caught up.</p><p class="muted-small">Anything due, any decision waiting on you, and how your shares moved will show up here.</p></div>`;
    }
    if (movedFocus) document.getElementById("notifMarkRead")?.focus({ preventScroll: true });
    return;
  }
  const showCount = NOTIF_EXPANDED ? NOTIF_ITEMS.length : Math.min(NOTIF_INITIAL_SHOW, NOTIF_ITEMS.length);
  const visible = NOTIF_ITEMS.slice(0, showCount);
  const remaining = NOTIF_ITEMS.length - visible.length;

  const focused = list.contains(document.activeElement) ? document.activeElement : null;
  const focusedId = focused?.closest(".notif-row[data-nid]")?.dataset.nid;
  const focusedDismiss = focused?.matches(".notif-dismiss");
  const rows = visible.map(n => {
    const unread = (n.ts || 0) > lastRead;
    // A row is a link when it goes somewhere, and a button when it opens
    // something in place (a quiz popup) — never a dead <div> that looks
    // tappable but isn't.
    const tag = n.href ? "a" : n.onClick ? "button" : "div";
    const attrs = n.href ? ` href="${escapeHtml(n.href)}"`
      : n.onClick ? ` type="button" onclick="${escapeHtml(`notifClose(true);${n.onClick}`)}"` : "";
    const rowHtml = `<div data-nid="${escapeHtml(n.id)}" class="notif-row${unread ? " unread" : ""}${n.action ? " action" : ""}${n.urgent ? " urgent" : ""}">
      <${tag}${attrs} class="notif-row-action">
      <span class="notif-ic ${escapeHtml(n.tone)}">${notifIconFor(n.icon, 15)}</span>
      <span class="notif-body">
        <span class="notif-title">${escapeHtml(n.title)}</span>
        ${n.body ? `<span class="notif-sub">${escapeHtml(n.body)}</span>` : ""}
        <span class="notif-time">${n.urgent ? "URGENT · " : n.action ? "Needs your attention · " : ""}${notifRelativeTime(n.ts)}</span>
      </span>
      </${tag}>
      ${!/^lock-/.test(n.id) ? `<button type="button" class="notif-dismiss" data-nid="${escapeHtml(n.id)}" aria-label="Dismiss: ${escapeHtml(n.title)}" title="Dismiss" onclick="notifDismissFromBell(event,this)">&times;</button>` : ""}
    </div>`;
    // Everything except the password-lock notice can be swiped away (touch screens; see notifInitSwipe).
    return /^lock-/.test(n.id) ? rowHtml : `<div class="notif-swipe" data-nid="${escapeHtml(n.id)}"><span class="notif-swipe-bg" aria-hidden="true">${notifIconFor("trash", 16)}<span>Delete</span></span>${rowHtml}</div>`;
  }).join("");

  const moreRow = remaining > 0
    ? `<button type="button" class="notif-row notif-showmore" id="notifShowMore">Show ${remaining} more</button>`
    : "";

  list.innerHTML = rows + moreRow;

  const moreBtn = document.getElementById("notifShowMore");
  if (moreBtn) {
    moreBtn.addEventListener("click", e => {
      e.stopPropagation();
      NOTIF_EXPANDED = true;
      notifRenderList();
      notifSetLastRead(NOTIF_USER, notifReadStamp());
      notifUpdateBadge();
      list.querySelectorAll(".notif-row[data-nid]")[NOTIF_INITIAL_SHOW]?.querySelector("a, button")?.focus();
    });
  }
  if (focusedId) {
    const row = [...list.querySelectorAll(".notif-row[data-nid]")].find(el => el.dataset.nid === focusedId);
    (row?.querySelector(focusedDismiss ? ".notif-dismiss" : ".notif-row-action") || document.getElementById("notifMarkRead"))?.focus({ preventScroll: true });
  }
}

function notifPaint() {
  notifUpdateBadge();
  const panel = document.getElementById("notifPanel");
  if (panel && !panel.classList.contains("hidden")) notifRenderList();
}

let NOTIF_REFRESH_SEQ = 0;
async function notifRefreshTeacher(username, classCode) {
  const seq = ++NOTIF_REFRESH_SEQ;
  try { if (typeof syncServerClock === "function") await syncServerClock(classCode); } catch (e) {}
  const [me, quizzes] = await Promise.all([getUserCached(username), notifTeacherQuizItems(classCode)]);
  if (!me || seq !== NOTIF_REFRESH_SEQ) return;
  const missed = await notifMissedPayItems(classCode, me);
  if (seq !== NOTIF_REFRESH_SEQ) return;
  const remoteRead = notifSaneTs(me.notifLastRead);
  if (remoteRead > NOTIF_REMOTE_READ) NOTIF_REMOTE_READ = remoteRead;
  const localRead = notifGetLocalRead(username);
  if (localRead > NOTIF_REMOTE_READ) notifPushRemoteRead(username, localRead);
  const dismissed = notifTodoMap(username);
  NOTIF_ITEMS = quizzes.concat(notifTeacherInboxItems(NOTIF_INBOX).concat(missed).sort((a, b) => b.ts - a.ts)).filter(n => !Object.hasOwn(dismissed, n.id));
  NOTIF_BUILT_AT = trustedNow().getTime();
  notifPaint();
  notifDeviceAlertNew();
}

function notifStartTeacherWatch(username, classCode, generation) {
  let pollInbox = typeof t29WatchTeacherInbox !== "function";
  const active = () => generation === NOTIF_POLL_GENERATION;
  async function refresh() {
    if (pollInbox && typeof t29LoadTeacherInbox === "function") {
      const items = await t29LoadTeacherInbox(classCode);
      if (active() && items) NOTIF_INBOX = items;
    }
    if (active()) await notifRefreshTeacher(username, classCode);
  }
  if (!pollInbox) {
    NOTIF_UNWATCH = t29WatchTeacherInbox(classCode, (inbox, info) => {
      if (!active()) return;
      if (info?.error) pollInbox = info.error.code !== "permission-denied";
      else NOTIF_INBOX = inbox;
      refresh().catch(() => {});
    });
  } else refresh().catch(() => {});
  // Quiz deadlines and completed attempts can change without an inbox write.
  NOTIF_POLL_TIMER = setInterval(() => refresh().catch(() => {}), NOTIF_CLASS_REFRESH_MS);
}

async function notifRefresh(username, classCode) {
  if (NOTIF_IS_TEACHER) return notifRefreshTeacher(username, classCode);
  const seq = ++NOTIF_REFRESH_SEQ;
  // A new week's variable mortgage rate must be in place before any payment amount is quoted.
  // Every timestamp here comes from trustedNow(); until the server clock is synced it is just the
  // device clock, which on a wrong-clocked device stamps a future "read" time that then sticks.
  try { if (typeof syncServerClock === "function") await syncServerClock(classCode); } catch (e) {}
  try { if (window.T29_RATES_READY) await window.T29_RATES_READY; } catch (e) {}
  const [me, cls] = await Promise.all([getUserCached(username), getClassCached(classCode)]);
  if (!me || !cls || seq !== NOTIF_REFRESH_SEQ) return;
  withNewModuleDefaults(cls);
  // Pick up a "mark read" done on another device/tab, and (one-off) push up
  // a watermark that so far only exists in this device's localStorage.
  const remoteRead = notifSaneTs(me.notifLastRead);
  if (remoteRead > NOTIF_REMOTE_READ) NOTIF_REMOTE_READ = remoteRead;
  const localRead = notifGetLocalRead(username);
  if (localRead > NOTIF_REMOTE_READ) notifPushRemoteRead(username, localRead);
  notifScheduleSideHustleOpening(username, classCode, me);
  const items = buildNotifications(Object.assign({ username }, me), cls);
  const built = trustedNow().getTime();
  const lock = await notifLockNotice(username).catch(() => null);
  if (seq !== NOTIF_REFRESH_SEQ) return;
  if (lock) {
    items.unshift(notifLockItem(username, lock));
    notifShowLockBanner(username, lock);
  }
  NOTIF_ITEMS = items;
  NOTIF_BUILT_AT = built;
  notifPaint();
  notifDeviceAlertNew();

  // Every page now gets the module locks applied to its nav, not just the
  // three that happened to call this themselves — this file is the only
  // thing loaded absolutely everywhere that already has `cls` and `me`.
  if (t29EffRole(me) === "student" && typeof applyNavModuleLocks === "function") {
    applyNavModuleLocks(getModuleLockReasonsFromData(cls, Object.assign({ username }, me), username));
  }
  // A big event handed out while this page was already open still has to
  // be answered before anything else (see checkBigEventPopup).
  if (t29EffRole(me) === "student") {
    if (typeof checkBigEventPopup === "function") await checkBigEventPopup(username, classCode, true).catch(() => {});
    NOTIF_CRISIS_REFRESH?.(cls);
  }
}

let NOTIF_UNWATCH = null;
let NOTIF_LIVE_DEBOUNCE = null;
let NOTIF_SIDE_HUSTLE_TIMER = null;
let NOTIF_POLL_GENERATION = 0;
let NOTIF_POLL_STARTING = false;

function notifScheduleSideHustleOpening(username, classCode, me) {
  clearTimeout(NOTIF_SIDE_HUSTLE_TIMER);
  NOTIF_SIDE_HUSTLE_TIMER = null;
  if (!me.sideHustle?.hustleId || t29EffRole(me) !== "student") return;
  // Regular refreshes handle later hours. Check the next real hour boundary
  // in NZ time so a repeated or skipped daylight-saving hour works naturally.
  const now = trustedNow().getTime();
  const nextHour = (Math.floor(now / NOTIF_HOUR_MS) + 1) * NOTIF_HOUR_MS;
  if (nzHourMinute(new Date(nextHour)).hour !== me.sideHustle.checkinHour) return;
  NOTIF_SIDE_HUSTLE_TIMER = setTimeout(() => {
    NOTIF_SIDE_HUSTLE_TIMER = null;
    if (!document.hidden || notifDeviceAlertsOn()) notifRefresh(username, classCode).catch(() => {});
  }, nextHour - now);
}

function notifStartTimer(username, classCode, ms) {
  NOTIF_POLL_TIMER = setInterval(() => {
    notifRefresh(username, classCode).catch(() => {});
  }, ms);
}
// Time-limited students: the tracker writes to their document constantly, so poll instead.
function notifLiveOk(doc) { return !(doc && doc.dailyLimitMinutes > 0); }

function notifStartPoll(username, classCode) {
  if (NOTIF_POLL_TIMER || NOTIF_UNWATCH || NOTIF_POLL_STARTING || (document.hidden && !notifDeviceAlertsOn())) return;
  const generation = ++NOTIF_POLL_GENERATION;
  if (NOTIF_IS_TEACHER) { notifStartTeacherWatch(username, classCode, generation); return; }
  NOTIF_POLL_STARTING = true;
  getUserCached(username).then(me => {
    if (generation !== NOTIF_POLL_GENERATION) return;
    NOTIF_POLL_STARTING = false;
    if (typeof t29WatchDoc !== "function" || !notifLiveOk(me)) { notifStartTimer(username, classCode, NOTIF_POLL_MS); return; }
    let first = true; // the opening snapshot is what notifInit/visibility just refreshed from
    const stop = t29WatchDoc("users", username, (doc, info) => {
      if (generation !== NOTIF_POLL_GENERATION) return;
      if (info?.error || !notifLiveOk(doc)) {
        notifStopPoll();
        if (!document.hidden || notifDeviceAlertsOn()) notifStartTimer(username, classCode, NOTIF_POLL_MS);
        return;
      }
      if (first) { first = false; return; }
      clearTimeout(NOTIF_LIVE_DEBOUNCE);
      NOTIF_LIVE_DEBOUNCE = setTimeout(() => notifRefresh(username, classCode).catch(() => {}), NOTIF_LIVE_DEBOUNCE_MS);
    });
    if (generation !== NOTIF_POLL_GENERATION) stop?.();
    else {
      NOTIF_UNWATCH = stop;
      notifStartTimer(username, classCode, NOTIF_CLASS_REFRESH_MS);
    }
  }).catch(() => {
    if (generation !== NOTIF_POLL_GENERATION) return;
    NOTIF_POLL_STARTING = false;
    notifStartTimer(username, classCode, NOTIF_POLL_MS);
  });
}
function notifStopPoll() {
  NOTIF_POLL_GENERATION++;
  NOTIF_POLL_STARTING = false;
  if (NOTIF_UNWATCH) { try { NOTIF_UNWATCH(); } catch (e) { /* already stopped */ } NOTIF_UNWATCH = null; }
  clearTimeout(NOTIF_LIVE_DEBOUNCE);
  if (!NOTIF_POLL_TIMER) return;
  clearInterval(NOTIF_POLL_TIMER);
  NOTIF_POLL_TIMER = null;
}

async function notifInit() {
  notifEnsureManifest();
  let u = null;
  try { u = await getSessionUser(); } catch (e) { return; }
  // Teachers get the lock banner, plus the same bell for requests from their students.
  const isTeacher = !!u && u.role === "teacher";
  if (isTeacher) { notifInjectLockCss(); notifLockBootTeacher(u).catch(() => {}); }
  if (!u || (u.role !== "student" && !isTeacher) || !u.classCode) return;
  NOTIF_IS_TEACHER = isTeacher;
  NOTIF_USER = u.username;
  NOTIF_CLASS = u.classCode;
  notifDeviceRepaintAll(); // a settings control may have been drawn before we knew who this was

  if (!notifBuildBell()) return;
  if (!isTeacher) NOTIF_CRISIS_REFRESH = notifWatchCrises(u);

  // Another tab on this device marked read: repaint right away.
  window.addEventListener("storage", e => {
    if (e.key === notifReadKey(NOTIF_USER)) notifPaint();
    if (e.key === notifPrefKey(NOTIF_USER)) { notifDeviceRepaintAll(); notifSyncPolling(); notifUpdateBadge(); }
  });
  document.addEventListener("click", () => notifClose());
  document.addEventListener("keydown", e => { if (e.key === "Escape") notifClose(); });
  window.addEventListener("resize", () => {
    const panel = document.getElementById("notifPanel");
    const btn = document.getElementById("notifBell");
    if (panel && btn && !panel.classList.contains("hidden")) notifPositionPanel(panel, btn);
  });
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) notifSyncPolling(); // keeps polling only if this device has alerts on
    else { NOTIF_ALERT_QUIET_SYNC = true; notifRefresh(u.username, u.classCode).catch(() => {}); notifStartPoll(u.username, u.classCode); }
  });
  window.addEventListener("online", () => {
    if (!document.hidden || notifDeviceAlertsOn()) notifRefresh(u.username, u.classCode).catch(() => {});
  });

  await notifRefresh(u.username, u.classCode).catch(() => {});
  if (!document.hidden || notifDeviceAlertsOn()) notifStartPoll(u.username, u.classCode);
}

// The bell is never why someone opened the page, so let the page's own
// first render have the main thread and the connection to itself, then
// build the feed in the first idle moment after. requestIdleCallback
// isn't on every mobile browser, hence the timeout fallback.
function notifBoot() {
  const start = () => notifInit().catch(() => {});
  if (typeof requestIdleCallback === "function") requestIdleCallback(start, { timeout: 2500 });
  else setTimeout(start, 400);
}
document.addEventListener("DOMContentLoaded", notifBoot);

/* ---- Teacher notification deep links ----
   A teacher's notification opens the page AND the section where the request is dealt with
   (e.g. jobs.html#applicationsCard). The sections are drawn after the page's data loads, and
   some start hidden, so the browser's own #hash jump can't be relied on: wait for the section
   to appear, scroll it into view and flash it so it's obvious where to act. Only the ids
   below are handled, so no other page's hashes are touched. */
const NOTIF_DEEP_IDS = ["timeExemptionBanner", "applicationsCard", "logTrackerCard",
  "cardCard", "cardTeacherCard", "acctTeacherCard", "approvalCard", "pane-classmates", "overdueWrap",
  "practiceQuizzes", "sideHustleCard", "resetRequestsCard"];
let NOTIF_DEEP_RUN = 0;
function notifDeepScroll(hash, moveFocus = false) {
  const id = String(hash || "").replace(/^#/, "");
  if (!NOTIF_DEEP_IDS.includes(id)) return;
  const run = ++NOTIF_DEEP_RUN; // a newer click cancels an older wait
  const t0 = Date.now();
  (function look() {
    if (run !== NOTIF_DEEP_RUN) return;
    const el = document.getElementById(id);
    if (el && el.offsetHeight > 0 && !el.closest(".hidden")) {
      if (!document.getElementById("notifDeepCss")) {
        const st = document.createElement("style");
        st.id = "notifDeepCss";
        st.textContent = "@keyframes notifDeepFlash{0%,60%{box-shadow:0 0 0 3px var(--gold)}100%{box-shadow:0 0 0 3px transparent}}" +
          ".notif-deep-flash{animation:notifDeepFlash 2.4s ease-out 1;border-radius:12px}";
        document.head.appendChild(st);
      }
      el.style.scrollMarginTop = "84px";
      const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;
      if (moveFocus) {
        if (!el.hasAttribute("tabindex")) {
          el.tabIndex = -1;
          el.addEventListener("blur", () => el.removeAttribute("tabindex"), { once: true });
        }
        el.focus({ preventScroll: true });
      }
      el.scrollIntoView({ behavior: reducedMotion ? "instant" : "smooth", block: "start" });
      if (!reducedMotion) {
        el.classList.remove("notif-deep-flash"); void el.offsetWidth; el.classList.add("notif-deep-flash");
        setTimeout(() => el.classList.remove("notif-deep-flash"), 2600);
      }
      return;
    }
    if (Date.now() - t0 < 12000) setTimeout(look, 250); // data still loading
  })();
}
document.addEventListener("DOMContentLoaded", () => { if (location.hash) notifDeepScroll(location.hash); });
window.addEventListener("hashchange", () => notifDeepScroll(location.hash));
// Already on the right page: the browser won't navigate, so scroll to the section ourselves.
function notifHandleDeepLink(e) {
  if (e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
  const a = e.target.closest && e.target.closest("#notifList a.notif-row-action[href]");
  if (!a) return;
  const url = new URL(a.getAttribute("href"), location.href);
  if (url.pathname.replace(/\.html$/, "") !== location.pathname.replace(/\.html$/, "") || url.search !== location.search || !url.hash || !NOTIF_DEEP_IDS.includes(url.hash.slice(1))) return;
  e.preventDefault();
  notifClose();
  if (location.hash !== url.hash) history.replaceState(null, "", url.hash);
  // The request may have arrived after this page last loaded, so check for anything new first.
  notifRefreshPageData().then(() => notifDeepScroll(url.hash, true));
}

/* Clicking a notification for the page you're already on: nothing reloads, so what's on screen can be
   older than the request the notification is about. Drop the cached class (and its students') so the
   next read goes to the database, then run the page's own render() to redraw from fresh data.
   Waits at most 5 seconds, and if anything fails the page simply keeps what it had. */
let NOTIF_PAGE_REFRESH = null;
function notifRefreshPageData() {
  if (!NOTIF_PAGE_REFRESH) {
    NOTIF_PAGE_REFRESH = (async () => {
      try {
        const code = NOTIF_CLASS;
        if (code && typeof window._rcDel === "function") {
          const cached = typeof window._rcGet === "function" ? window._rcGet("classes", code) : null;
          ((cached && cached.students) || []).forEach(u => window._rcDel("users", u));
          window._rcDel("classes", code);
        }
        if (typeof render === "function") await render();
      } catch (e) { /* keep what the page already shows */ }
    })().finally(() => { NOTIF_PAGE_REFRESH = null; });
  }
  return Promise.race([NOTIF_PAGE_REFRESH, new Promise(r => setTimeout(r, 5000))]);
}
