class StockJobError extends Error {}

function jobFailure(label, error) {
  return label + (Number.isInteger(error?.code) ? " (Firestore status " + error.code + ")" : "");
}

function reportFailure(error, label) {
  console.error(error instanceof StockJobError ? error.message : jobFailure(label, error));
  process.exitCode = 1;
}

module.exports = { StockJobError, jobFailure, reportFailure };
