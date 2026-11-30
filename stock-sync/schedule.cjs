const { marketDay, isQuoteRefreshRequested, publishQuotes } = require("./refresh.cjs");
const { syncIssuers } = require("./issuer-dividends.cjs");
const { processDividends } = require("./dividends.cjs");

const jobs = { issuers: syncIssuers, dividends: processDividends, quotes: publishQuotes };
const retryDelayMs = 60 * 60000;
const dailyAttemptLimit = 3;

function scheduledDay(now) {
  // The normal overnight run is due at 12:13 am NZ time.
  return marketDay(new Date(now.getTime() - 13 * 60000), "Pacific/Auckland", 0);
}

function stockJobPlan(state, now, force = false) {
  if (force) return { issuers: true, dividends: true, quotes: true };
  const day = scheduledDay(now);
  const runs = state.stockJobs || {};
  const ready = run => run?.attemptDay !== day
    || (run.attempts < dailyAttemptLimit && run.retryAt <= now.getTime());
  const due = run => run?.completedDay !== day;
  const issuers = ready(runs.issuers) && due(runs.issuers);
  // A retry can import more declarations after today's settlement ran.
  // A partial or interrupted import may also have saved declarations.
  const issuerRanSinceSettlement = (runs.issuers?.startedAt || 0) > (runs.dividends?.lastSuccessAt || 0);
  return {
    issuers,
    dividends: ready(runs.dividends) && (due(runs.dividends) || issuers || issuerRanSinceSettlement),
    quotes: ready(runs.quotes) && (due(runs.quotes) || isQuoteRefreshRequested(state, now))
  };
}

async function runStockJob(db, name, now = new Date(), run = jobs[name]) {
  if (!Object.hasOwn(jobs, name)) throw new Error("Unknown stock job: " + name);
  const ref = db.collection("marketRefresh").doc("global");
  const prior = (await ref.get()).data()?.stockJobs?.[name];
  const day = scheduledDay(now);
  const startedAt = now.getTime();
  // A runner can stop without reporting an error. Reserve the attempt before
  // calling the job so that a cancelled run observes the same retry limits.
  const attempt = {
    attemptDay: day,
    attempts: prior?.attemptDay === day ? prior.attempts + 1 : 1,
    retryAt: startedAt + retryDelayMs,
    startedAt
  };
  const save = fields => ref.set({stockJobs: {[name]: fields}}, {merge: true});
  await save(attempt);
  await run(db, now);
  await save({completedDay: day, lastSuccessAt: startedAt, attempts: 0, retryAt: 0});
}

async function main(db, args) {
  if (args[0] === "--plan") {
    const state = (await db.collection("marketRefresh").doc("global").get()).data() || {};
    const plan = stockJobPlan(state, new Date(), args.includes("--force"));
    for (const [name, due] of Object.entries(plan)) console.log(name + "=" + due);
    return;
  }
  await runStockJob(db, args[0]);
}

if (require.main === module) {
  const { Firestore } = require("@google-cloud/firestore");
  main(new Firestore({projectId: process.env.GOOGLE_CLOUD_PROJECT}), process.argv.slice(2)).catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

module.exports = { stockJobPlan, runStockJob };
