const { budgetLedgerMonday } = require("../data-money.js");
const { StockJobError, jobFailure, reportFailure } = require("./job-errors.cjs");

async function expireBudgetHistory(db, deleteField, now = new Date()) {
  const week = budgetLedgerMonday(now);
  const expired = db.collection("budgetHistory").where("expiresAt", "<=", now.getTime()).limit(200);
  for (;;) {
    const page = await expired.get();
    if (page.empty) break;
    const batch = db.batch();
    for (const doc of page.docs) batch.delete(doc.ref);
    await batch.commit();
  }

  // Earlier releases kept a copy inside reportAccounting. Remove just the
  // expired field, including for students who never sign in again.
  const legacy = db.collection("users").where("reportAccounting.week.wk", "<", week).select();
  const failures = [];
  for await (const doc of legacy.stream()) {
    try {
      await db.runTransaction(async t => {
        const current = await t.get(doc.ref);
        const stored = current.get("reportAccounting.week.wk");
        if (stored && stored < week) t.update(doc.ref, { "reportAccounting.week": deleteField });
      });
    } catch (error) {
      failures.push(jobFailure("Legacy budget cleanup failed", error));
    }
  }
  if (failures.length) throw new StockJobError(failures.join("\n"));
}

if (require.main === module) {
  const { Firestore, FieldValue } = require("@google-cloud/firestore");
  expireBudgetHistory(new Firestore({ projectId: process.env.GOOGLE_CLOUD_PROJECT }), FieldValue.delete())
    .catch(error => reportFailure(error, "Budget cleanup failed"));
}
module.exports = { expireBudgetHistory };
