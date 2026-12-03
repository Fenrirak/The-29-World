const { randomUUID } = require("node:crypto");
const { marketDay, isQuoteRefreshRequested, publishQuotes } = require("./refresh.cjs");
const { syncIssuers } = require("./issuer-dividends.cjs");
const { processDividends } = require("./dividends.cjs");
const { reportFailure } = require("./job-errors.cjs");
const { dividendCutoff } = require("../dividends.js");

const jobs = { issuers: syncIssuers, dividends: processDividends, quotes: publishQuotes };
const retryDelayMs = 60 * 60000;
const dailyAttemptLimit = 3;

function scheduledDay(now) {
  // The normal overnight run is due at 12:13 am NZ time.
  return marketDay(new Date(now.getTime() - 13 * 60000), "Pacific/Auckland", 0);
}

function usClosePollDue(run, now) {
  const poll = new Date(now);
  poll.setUTCHours(1, 13, 0, 0);
  // Tuesday through Saturday UTC follows the Monday through Friday US sessions.
  // This gives the daily feed time to publish after the New York market closes.
  return poll.getUTCDay() >= 2 && now >= poll && (run?.lastSuccessAt || 0) < poll.getTime();
}

function stockJobPlan(state, now, force = false, finMindEnabled = process.env.FINMIND_DISPLAY_ALLOWED === "true") {
  if (force) return { issuers: true, dividends: true, quotes: true };
  const day = scheduledDay(now);
  const runs = state.stockJobs || {};
  const startedAt = now.getTime();
  const ready = run => (run?.activeUntil || 0) <= startedAt && (run?.attemptDay !== day ||
    ((run.attempts || 0) < dailyAttemptLimit && (run.retryAt || 0) <= startedAt));
  const due = run => run?.completedDay !== day;
  const issuers = ready(runs.issuers) && due(runs.issuers);
  // A retry can import more declarations after today's settlement ran.
  // A partial or interrupted import may also have saved declarations.
  const issuerRanSinceSettlement = (runs.issuers?.startedAt || 0) > (runs.dividends?.lastSuccessAt || 0);
  // The NZ overnight run is still in the previous US trading date. Recheck
  // issuer entitlements at the first regular poll after New York midnight.
  const usDate = marketDay(now, "America/New_York", 0);
  const lastSettlement = runs.dividends?.lastSuccessAt;
  const usSettlementDue = lastSettlement > 0 && lastSettlement < dividendCutoff(usDate, "America/New_York");
  return {
    issuers,
    dividends: ready(runs.dividends) && (due(runs.dividends) || issuers || issuerRanSinceSettlement || usSettlementDue),
    quotes: ready(runs.quotes) && (due(runs.quotes) || isQuoteRefreshRequested(state, now) ||
      (finMindEnabled && usClosePollDue(runs.quotes, now)))
  };
}

async function runStockJob(db, name, now = new Date(), run = jobs[name], {force = false, finMindEnabled} = {}) {
  if (!Object.hasOwn(jobs, name)) throw new Error("Unknown stock job: " + name);
  const ref = db.collection("marketRefresh").doc("global");
  const day = scheduledDay(now);
  const startedAt = now.getTime();
  const id = randomUUID();
  const save = (tx, fields) => tx.set(ref, {stockJobs: {[name]: fields}}, {merge: true});
  const claimed = await db.runTransaction(async tx => {
    const state = (await tx.get(ref)).data() || {};
    const prior = state.stockJobs?.[name];
    if ((prior?.activeUntil || 0) > startedAt || (prior?.startedAt || 0) > startedAt ||
        !stockJobPlan(state, now, force, finMindEnabled)[name]) return false;
    // Reserve the attempt before provider calls. An interrupted run keeps the
    // claim until the retry time, including if a second runner starts directly.
    save(tx, {id, startedAt, activeUntil: startedAt + retryDelayMs, retryAt: startedAt + retryDelayMs,
      attemptDay: day, attempts: prior?.attemptDay === day ? (prior.attempts || 0) + 1 : 1});
    return true;
  });
  if (!claimed) return false;

  const finish = fields => db.runTransaction(async tx => {
    const active = (await tx.get(ref)).data()?.stockJobs?.[name];
    if (active?.id === id) save(tx, {activeUntil: 0, ...fields});
  });
  try {
    await run(db, now);
  } catch (error) {
    // When a failure is reported, a manual retry can start as soon as it is
    // needed. A scheduled retry still waits for the stored backoff.
    await finish({}).catch(() => {});
    throw error;
  }
  await finish({completedDay: day, lastSuccessAt: startedAt, attempts: 0, retryAt: 0});
  return true;
}

async function main(db, args) {
  const force = args.includes("--force") || process.env.T29_STOCK_FORCE === "true";
  if (args[0] === "--plan") {
    const state = (await db.collection("marketRefresh").doc("global").get()).data() || {};
    const plan = stockJobPlan(state, new Date(), force);
    for (const [name, due] of Object.entries(plan)) console.log(name + "=" + due);
    return;
  }
  await runStockJob(db, args[0], undefined, undefined, {force});
}

if (require.main === module) {
  const { Firestore } = require("@google-cloud/firestore");
  main(new Firestore({projectId: process.env.GOOGLE_CLOUD_PROJECT}), process.argv.slice(2))
    .catch(error => reportFailure(error, "Stock job failed"));
}

module.exports = { stockJobPlan, runStockJob };
