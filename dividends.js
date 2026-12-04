/* Classroom cash dividends. The market page and the nightly job use the same settlement transaction. */
function dividendDate(key, days) {
  return new Date(Date.parse(key + "T00:00:00Z") + days * 86400000).toISOString().slice(0, 10);
}

function dividendCashCents(shares, rate) {
  // Exchange declarations can carry fractional cents. Round once per holding.
  const scaled = Math.round(rate * 100000000);
  if (!Number.isSafeInteger(scaled)) return Math.round(shares * rate);
  return Number((BigInt(shares) * BigInt(scaled) + 50000000n) / 100000000n);
}

function dividendRate(cents) {
  return "$" + (cents / 100).toLocaleString("en-NZ", { minimumFractionDigits: 2, maximumFractionDigits: 8 });
}

function dividendCutoff(key, zone = "Pacific/Auckland") {
  const utc = Date.parse(key + "T00:00:00Z");
  if (zone === "America/New_York") {
    const hour = Number(new Intl.DateTimeFormat("en-US", {timeZone:zone,hour:"2-digit",hourCycle:"h23"}).format(utc + 5 * 3600000));
    return utc + (hour === 1 ? 4 : 5) * 3600000;
  }
  const hour = Number(new Intl.DateTimeFormat("en-NZ", {timeZone:"Pacific/Auckland", hour:"2-digit", hourCycle:"h23"}).format(utc - 12 * 3600000));
  return utc - (hour === 1 ? 13 : 12) * 3600000;
}

function validDividendDate(key) {
  return /^\d{4}-\d{2}-\d{2}$/.test(key) && Number.isFinite(Date.parse(key)) && dividendDate(key, 0) === key;
}

function dividendTerms(rate, ex, pay, interval, today, company) {
  const cents = Math.round(Number(rate) * 100);
  const shares = Number(company?.totalShares);
  if (!Number.isSafeInteger(shares) || shares < 1) throw new Error("This company does not have a valid share count.");
  if (!(cents > 0) || cents / 100 !== Number(rate) || !Number.isSafeInteger(cents * shares))
    throw new Error("Enter a positive amount per share in whole cents.");
  if (!validDividendDate(ex) || ex <= today) throw new Error("Choose an ex-dividend date after today (NZ time).");
  if (!validDividendDate(pay) || pay < ex) throw new Error("Payment must be on or after the ex-dividend date.");
  if (![0, 28, 91].includes(interval) || (interval && pay >= dividendDate(ex, interval)))
    throw new Error("Payment must fall before the next dividend period.");
  return { cents, ex, pay, interval, cutoff: dividendCutoff(ex) };
}

async function saveDividendPlan(code, id, terms, expected, expectedBeforeCutoff) {
  const ref = classesCol().doc(code);
  await fdb.runTransaction(async t => {
    const cls = (await t.get(ref)).data();
    const co = cls?.companies?.find(item => item.id === id);
    if (!co || cls.archived || cls.cvDeletionPending) throw new Error("This listing is no longer active.");
    if (co.realSymbol) throw new Error("Real listings follow published issuer dividends automatically.");
    const plans = cls.dividendPlans || {};
    const plan = plans[id];
    const matches = typeof expected === "string" ? (plan?.ex || "") === expected
      : ["ex", "pay", "cents", "interval", "cutoff"].every(key => plan?.[key] === expected?.[key]);
    const today = nzDateKey();
    const beforeCutoff = plan && today < plan.ex;
    if (!matches || (plan && expectedBeforeCutoff !== undefined && beforeCutoff !== expectedBeforeCutoff)) {
      throw new Error("The dividend schedule changed. Reopen it to review the current terms.");
    }
    if (terms) {
      if (plan) throw new Error("This company already has a declared dividend.");
      plans[id] = { ...dividendTerms(terms.rate, terms.ex, terms.pay, terms.interval, today, co), name: co.name };
    } else if (beforeCutoff) {
      delete plans[id];
    } else if (plan) {
      plan.interval = 0; // The recorded payment is still owed.
    }
    t.update(ref, { dividendPlans: plans, dividendsActive: Object.keys(plans).length > 0 });
  });
}

async function settleDividend(db, classRef, userRef, id, today, now, reportUpdate, issuerRegister) {
  return db.runTransaction(async t => {
    const classSnap = await t.get(classRef);
    const cls = classSnap.data();
    const plan = cls?.dividendPlans?.[id];
    const co = cls?.companies?.find(item => item.id === id);
    if (!plan || cls.archived || cls.cvDeletionPending) return;
    const day = plan.issuer ? now.toLocaleDateString("sv-SE", {timeZone:plan.zone}) : today;
    if (day < plan.ex) return;
    const registers = cls.dividendRegisters || {};
    if (!registers[id]) {
      if (plan.issuer) {
        if (!issuerRegister) return; // The browser cannot reconstruct exchange-date ownership.
        registers[id] = await issuerRegister(t, classRef, id, plan.cutoff, co);
      } else {
        if (!co) throw new Error("Missing dividend register for delisted company.");
        registers[id] = { ...co.holders };
      }
    } else if (day < plan.pay) return;
    if (day < plan.pay) {
      t.update(classRef, { dividendRegisters: registers });
      return;
    }
    const holders = registers[id];
    const students = [...new Set(cls.students || [])].filter(u => typeof u === "string" && !u.includes("/") && Number.isSafeInteger(holders[u]) && holders[u] > 0);
    const refs = students.map(userRef);
    const snaps = await Promise.all(refs.map(ref => t.get(ref)));
    const entries = [];
    students.forEach((username, i) => {
      const user = snaps[i].data();
      if (!user || user.classCode !== classSnap.id || user.role !== "student") return;
      const shares = holders[username], cents = dividendCashCents(shares, plan.cents);
      if (cents === 0) return; // A split can produce a sub-cent dividend.
      const balance = Math.round(Number(user.balance ?? 0) * 100) + cents;
      if (!Number.isSafeInteger(cents) || cents <= 0 || !Number.isSafeInteger(balance)) throw new Error("Invalid dividend balance.");
      const paymentKey = plan.issuer && plan.key ? plan.key.replaceAll("/", "-") : plan.ex;
      const entry = { id: "div-" + id + "-" + paymentKey + "-" + username, type: "stock-dividend", companyId: id,
        to: username, amount: cents / 100, shares, pricePerShare: Number((plan.cents / 100).toFixed(10)), ts: now.getTime(),
        ...(plan.issuer ? {currency:plan.currency, exDate:plan.ex, paymentDate:plan.pay} : {}),
        date: now.toLocaleString("en-NZ", { timeZone: "Pacific/Auckland" }),
        note: (plan.name || co?.name || "Company") + " dividend · " + shares + " × " + dividendRate(plan.cents) + (plan.issuer ? " " + plan.currency : "") };
      entries.push(entry);
      t.update(refs[i], { balance: balance / 100, ...reportUpdate?.(user, username, entry, cls.txns || []) });
    });
    const issuerUpdate = {};
    if (plan.issuer) {
      const item = cls.issuerBook?.[id];
      if (!item) throw new Error("Issuer listing missing during settlement.");
      const key = plan.key || plan.ex;
      item.paid = [...new Set([...(item.paid || []),key])];
      if (key === plan.ex) item.paidOn = {...item.paidOn, [plan.ex]: plan.pay};
      issuerUpdate.issuerBook = cls.issuerBook;
    }
    if (co) co.lastDividend = { pay: plan.pay, cents: plan.cents, ...(plan.issuer ? {currency:plan.currency} : {}) };
    delete registers[id];
    if (plan.interval) {
      // Announce the next future cutoff. Never infer ownership for missed periods.
      const periods = Math.floor((Date.parse(day) - Date.parse(plan.ex)) / (86400000 * plan.interval)) + 1;
      plan.ex = dividendDate(plan.ex, periods * plan.interval);
      plan.pay = dividendDate(plan.pay, periods * plan.interval);
      plan.cutoff = dividendCutoff(plan.ex);
      plan.cents = plan.nextCents ?? plan.cents;
      delete plan.nextCents;
    } else delete cls.dividendPlans[id];
    const append = typeof module !== "undefined" ? require("./data-money.js").appendBudgetLedger : appendBudgetLedger;
    t.update(classRef, { ...issuerUpdate, companies: cls.companies, dividendPlans: cls.dividendPlans, dividendRegisters: registers,
      dividendsActive: Object.keys(cls.dividendPlans).length > 0, txns: append(t, classRef, cls, entries, now) });
  });
}

if (typeof module !== "undefined") module.exports = { settleDividend, dividendTerms, dividendCutoff };
