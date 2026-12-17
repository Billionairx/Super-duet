import fs from "node:fs";
import path from "node:path";

const fresh = (title = "") => ({ title, spentUsd: 0, calls: 0, startedAt: new Date().toISOString() });

// Write to a temp file in the same folder, then rename it into place,
// so a crash mid-write can never leave a half-written ledger.
function write(file, ledger) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(ledger, null, 2));
    fs.renameSync(tmp, file);
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    throw e;
  }
  return ledger;
}

export function readLedger(file) {
  try {
    const l = JSON.parse(fs.readFileSync(file, "utf8"));
    if (l && typeof l.spentUsd === "number" && Number.isFinite(l.spentUsd)) {
      return {
        title: typeof l.title === "string" ? l.title : "",
        spentUsd: l.spentUsd,
        calls: Number.isInteger(l.calls) ? l.calls : 0,
        startedAt: typeof l.startedAt === "string" ? l.startedAt : new Date().toISOString(),
      };
    }
  } catch {
    // missing, empty or invalid file: start a fresh job
  }
  return fresh();
}

export function startJob(file, title = "") {
  return write(file, fresh(title));
}

export function recordCall(file, costUsd) {
  const l = readLedger(file);
  l.spentUsd += costUsd;
  l.calls += 1;
  return write(file, l);
}
