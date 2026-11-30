const {REAL_STOCKS, validRealQuote, applyRealQuote} = require("../real-stocks.js");
const {nasdaqQuote, nzQuote, etfQuote, anthropicOpeningQuote, anthropicIssuerClose} = require("./providers.cjs");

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
  const nasdaqConfigured = !!process.env.STOCKMARKET_API_KEY?.trim();
  if (!nasdaqConfigured) {
    console.warn("::warning::Set the STOCKMARKET_API_KEY Actions secret to refresh Apple, Microsoft and Alphabet. Other feeds will still be checked.");
  }
  for (const s of REAL_STOCKS) {
    let prior;
    try {
      const ref = db.collection("marketQuotes").doc(s.symbol);
      prior = (await ref.get()).data();
      if (!prior && s.symbol === "ANT" && day >= anthropicOpeningQuote.date) {
        prior = anthropicOpeningQuote;
        await ref.set(prior);
      }
      let q;
      const local = s.exchange === "NZX";
      const cutoff = local ? nz : us;
      if (!nasdaqConfigured && s.exchange === "Nasdaq" && s.symbol !== "ANT") {
        if (validRealQuote(prior) && prior.symbol === s.symbol) prices.set(s.symbol, prior);
        continue;
      }
      if (s.kind === "etf") {
        q = await etfQuote(s, cutoff);
      } else if (local) {
        q = await nzQuote(s, prior, cutoff);
      } else {
        if (nasdaqConfigured) {
          try { q = await nasdaqQuote(s, cutoff); }
          catch (e) {
            if (s.symbol !== "ANT" || !prior) throw e;
          }
        }
        if (!q) {
          try { q = await anthropicIssuerClose(prior, cutoff); }
          catch (e) {
            if (![401, 403].includes(e.status) || !validRealQuote(prior) || prior.symbol !== s.symbol) throw e;
            console.warn("::warning::ANT: " + e.message + ". Keeping the verified close dated " + prior.date + ".");
            q = prior;
          }
        }
      }
      if (!validRealQuote(q) || q.sharesDate > day || (prior && (q.date < prior.date || q.sharesDate < prior.sharesDate))) {
        throw new Error("Incomplete or older market data");
      }
      if (!prior || Object.keys(q).some(k => q[k] !== prior[k])) await ref.set(q);
      prices.set(s.symbol, q);
    } catch (e) {
      if (validRealQuote(prior) && prior.symbol === s.symbol) prices.set(s.symbol, prior);
      errors.push(s.symbol + ": " + e.message);
    }
  }
  const classes = db.collection("classes").where("realStocksEnabled", "==", true).select();
  for await (const snapshot of classes.stream()) {
    try {
      await db.runTransaction(async t => {
        const cls = (await t.get(snapshot.ref)).data();
        if (!cls?.realStocksEnabled || cls.archived) return;
        let changed = false;
        for (const co of cls.companies || []) {
          const q = prices.get(co.realSymbol);
          if (q && applyRealQuote(co, q, day)) changed = true;
        }
        if (changed) t.update(snapshot.ref, {companies: cls.companies});
      });
    } catch (e) { errors.push("Class " + snapshot.id + ": " + e.message); }
  }
  if (errors.length) throw new Error(errors.join("\n"));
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
  run.catch(e => {
    console.error(e.message);
    process.exitCode = 1;
  });
}
module.exports = {marketDay, refresh, nextQuoteCheck, isQuoteRefreshRequested, quoteRefreshRequested, publishQuotes};
