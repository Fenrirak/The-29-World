const { settleDividend } = require("../dividends.js");
const { reportAccountingView } = require("../data-money.js");
const { openingIssuerHolders } = require("./issuer-dividends.cjs");
const { StockJobError, jobFailure, reportFailure } = require("./job-errors.cjs");

async function processDividends(db, now = new Date()) {
  const today = now.toLocaleDateString("sv-SE", {timeZone: "Pacific/Auckland"});
  const active = db.collection("classes").where("dividendsActive", "==", true)
    .select("dividendPlans", "archived", "cvDeletionPending");
  const failures = [];
  for await (const snapshot of active.stream()) {
    const cls = snapshot.data();
    if (cls.archived || cls.cvDeletionPending) continue;
    for (const [id, plan] of Object.entries(cls.dividendPlans || {})) {
      if (today < plan.ex) continue;
      try {
        await settleDividend(db, snapshot.ref, u => db.collection("users").doc(u), id, today, now,
          (user, username, entry, ledger) => ({reportAccounting:
            reportAccountingView({...user, username}, [entry, ...ledger], today.slice(0, 7), 250)}), openingIssuerHolders);
      } catch (error) {
        failures.push(jobFailure("Class dividend settlement failed", error));
      }
    }
  }
  if (failures.length) throw new StockJobError(failures.join("\n"));
}

if (require.main === module) {
  const {Firestore} = require("@google-cloud/firestore");
  processDividends(new Firestore({projectId: process.env.GOOGLE_CLOUD_PROJECT}))
    .catch(error => reportFailure(error, "Dividend settlement failed"));
}
module.exports = {processDividends};
