const {REAL_STOCKS, validRealQuote, applyRealQuote} = require("../real-stocks.js");
const {finMindListings, nasdaqQuote, nzQuote, etfQuote} = require("./providers.cjs");
const {StockJobError, jobFailure, reportFailure} = require("./job-errors.cjs");

const HOUR = 60 * 60 * 1000;

function marketDay(now, zone, closeHour) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-CA", {
    timeZone: zone, year:"numeric", month:"2-digit", day:"2-digit", hour:"2-digit", hourCycle:"h23"
  }).formatToParts(now).map(p => [p.type, p.value]));
  const day = [parts.year, parts.month, parts.day].join("-");
  if (Number(parts.hour) >= closeHour) return day;
  return new Date(Date.parse(day) - 86400000).toISOString().slice(0, 10);
}

function quoteDays(now) {
  return {
    day: marketDay(now, "Pacific/Auckland", 0),
    nz: marketDay(now, "Pacific/Auckland", 18),
    us: marketDay(now, "America/New_York", 17)
  };
}

function nextQuoteCheck(now) {
  const current = quoteDays(now);
  let next = (Math.floor(now.getTime() / HOUR) + 1) * HOUR;
  for (;;) {
    const {day, nz, us} = quoteDays(new Date(next));
    if (day !== current.day || nz !== current.nz || us !== current.us) return next;
    next += HOUR;
  }
}

async function refresh(db, now = new Date()) {
  const {day, nz, us} = quoteDays(now);
  const prices = new Map();
  const errors = [];
  const finMindEnabled = process.env.FINMIND_DISPLAY_ALLOWED === "true";
  let usListings;
  if (!finMindEnabled) {
    console.warn("::warning::FinMind is disabled for AAPL, MSFT, GOOGL and ANT. Set FINMIND_DISPLAY_ALLOWED=true after confirming display rights. Keeping saved U.S. company quotes.");
  }
  for (const s of REAL_STOCKS) {
    let prior;
    try {
      const ref = db.collection("marketQuotes").doc(s.symbol);
      let existing;
      try { existing = (await ref.get()).data(); }
      catch (error) { throw new StockJobError(jobFailure("Quote read failed", error)); }
      if (validRealQuote(existing) && existing.symbol === s.symbol) prior = existing;
      let q;
      const local = s.exchange === "NZX";
      const cutoff = local ? nz : us;
      if (!finMindEnabled && s.exchange === "Nasdaq") {
        if (prior) prices.set(s.symbol, prior);
        continue;
      }
      if (s.kind === "etf") {
        q = await etfQuote(s, cutoff);
      } else if (local) {
        q = await nzQuote(s, prior, cutoff);
      } else {
        usListings ||= finMindListings();
        q = await nasdaqQuote(s, prior, cutoff, await usListings);
      }
      if (!validRealQuote(q) || q.sharesDate > day || (prior && (q.date < prior.date || q.sharesDate < prior.sharesDate))) {
        throw new Error("Incomplete or older market data");
      }
      if (!prior || Object.keys(q).some(k => q[k] !== prior[k])) {
        try { await ref.set(q); }
        catch (error) { throw new StockJobError(jobFailure("Quote write failed", error)); }
      }
      prices.set(s.symbol, q);
    } catch (e) {
      if (prior) prices.set(s.symbol, prior);
      errors.push(s.symbol + ": " + e.message);
    }
  }
  const classes = db.collection("classes").where("realStocksEnabled", "==", true).select();
  for await (const snapshot of classes.stream()) {
    try {
      const rejected = await db.runTransaction(async t => {
        const cls = (await t.get(snapshot.ref)).data();
        if (!cls?.realStocksEnabled || cls.archived || cls.cvDeletionPending) return [];
        let changed = false;
        const invalidListings = [];
        for (const co of cls.companies || []) {
          const q = prices.get(co.realSymbol);
          if (!q) continue;
          try {
            if (applyRealQuote(co, q, day)) changed = true;
          } catch (error) {
            if (error.message !== "Reported supply is below classroom holdings") throw error;
            invalidListings.push(co.realSymbol);
          }
        }
        if (changed) t.update(snapshot.ref, {companies: cls.companies});
        return invalidListings;
      });
      for (const symbol of rejected) errors.push(symbol + ": reported supply is below classroom holdings");
    } catch (error) {
      errors.push(jobFailure("Class quote update failed", error));
    }
  }
  if (errors.length) throw new StockJobError(errors.join("\n"));
}

function isQuoteRefreshRequested(state, now) {
  return (state.nextCheckAt || 0) <= now.getTime() &&
    (state.requestedAt?.toMillis() || 0) > (state.checkedAt || 0);
}

async function quoteRefreshRequested(db, now = new Date()) {
  const state = (await db.collection("marketRefresh").doc("global").get()).data() || {};
  return isQuoteRefreshRequested(state, now);
}

async function publishQuotes(db, now = new Date()) {
  const ref = db.collection("marketRefresh").doc("global");
  const checkedAt = now.getTime();
  try {
    await refresh(db, now);
  } catch (error) {
    // Keep the pending request so the next eligible run can retry it.
    await ref.set({nextCheckAt: checkedAt + HOUR}, {merge: true});
    throw error;
  }
  // A request that arrived after this run started remains pending.
  await ref.set({checkedAt, nextCheckAt: nextQuoteCheck(now)}, {merge: true});
}

if (require.main === module) {
  const {Firestore} = require("@google-cloud/firestore");
  const db = new Firestore({projectId: process.env.GOOGLE_CLOUD_PROJECT});
  const run = process.argv.includes("--check-request")
    ? quoteRefreshRequested(db).then(due => console.log("due=" + due))
    : publishQuotes(db);
  run.catch(error => reportFailure(error, "Quote refresh failed"));
}
module.exports = {marketDay, refresh, nextQuoteCheck, isQuoteRefreshRequested, quoteRefreshRequested, publishQuotes};
