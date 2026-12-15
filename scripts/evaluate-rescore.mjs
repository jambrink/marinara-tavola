import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { renderReportMarkdown } from "./lib/evaluate.mjs";
import { rescoreReport } from "./lib/rescore.mjs";

const USAGE = "Usage: npm run evaluate:rescore -- <evaluation-report.json>";

async function main(argv) {
  if (argv.length === 1 && (argv[0] === "--help" || argv[0] === "-h")) {
    console.log(USAGE);
    return;
  }
  if (argv.length !== 1) {
    console.error(USAGE);
    process.exitCode = 2;
    return;
  }
  const reportPath = path.resolve(process.cwd(), argv[0]);
  let rawText;
  try {
    rawText = await readFile(reportPath, "utf8");
  } catch {
    console.error("Could not read the evaluation report.");
    process.exitCode = 1;
    return;
  }
  let rawReport;
  try {
    rawReport = JSON.parse(rawText);
  } catch {
    console.error("The evaluation report is not valid JSON.");
    process.exitCode = 1;
    return;
  }
  const rawReportSha256 = createHash("sha256").update(rawText, "utf8").digest("hex");
  let rescored;
  try {
    rescored = rescoreReport(rawReport, {
      rawReportSha256,
      rescoredAt: new Date().toISOString(),
    });
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
    return;
  }
  const summaryPath = path.join(path.dirname(reportPath), "evaluation-summary.md");
  await writeFile(reportPath, `${JSON.stringify(rescored, null, 2)}\n`, "utf8");
  await writeFile(summaryPath, renderReportMarkdown(rescored), "utf8");
  const summary = rescored.summary;
  console.log(
    `Rescored ${summary.count} probes from raw-v1 without new model calls. Responses with semantic violations: ${summary.responsesWithSemanticViolations}; rejected items: ${summary.rejectedItemCount}; dropped fields: ${summary.droppedFieldCount}.`,
  );
  console.log(`Report: ${reportPath}`);
  console.log(`Summary: ${summaryPath}`);
}

await main(process.argv.slice(2));
