import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as browserProof from "./browser-proof.mjs";
import { M1_ARTIFACT_BYTES, M1_ARTIFACT_SHA256, resolveM1Fixture } from "./m1-fixture.mjs";
import { scanForSecrets } from "./secrets-scan.mjs";
import {
  SCRIPTED_HISTORY_REGENERATE_CHECK,
  SCRIPTED_MARKERS,
  SCRIPTED_MODEL_ID,
  SCRIPTED_RESPONSES,
  SCRIPTED_TRY_ROLL_OFFERS,
  startScriptedProvider,
} from "./scripted-provider.mjs";
import { canonicalJson } from "../../src/core/canonical.ts";
import { bandForTotal, checkIdFor, publicCheckView, rollCheck } from "../../src/core/check.ts";
import { deliveredMoveForTurn } from "../../src/core/moves.ts";
import { rulesForVersion, RULES_VERSION } from "../../src/core/rules.ts";
import { deriveRngKey } from "../../src/server/identity.ts";
import { DEFAULT_RELEASE_BRANCH, DEFAULT_RELEASE_OWNER, DEFAULT_RELEASE_REPO } from "../lib/release.mjs";
import {
  apiFetch,
  auditTlsVerificationEnv,
  buildEngineEnv,
  buildNoProxy,
  CATALOG_BASE_PATH,
  CATALOG_BASE_URL,
  CATALOG_URL,
  createEngineProcess,
  delay,
  findFreePort,
  findLanIPv4,
  generateCertificates,
  jsonPretty,
  OFFICIAL_CATALOG_URL,
  OFFICIAL_HISTORY_CATALOG_URL,
  PACKAGE_ID,
  PINNED_ENGINE_COMMIT,
  platformBuildDir,
  randomCredential,
  readGitCommit,
  readGitStatus,
  RELEASE_HOSTNAMES,
  restartEngine,
  runCommand,
  sha256Hex,
  startCatalogServer,
  stopEngine,
  TEST_HOSTNAME,
  waitForHealth,
} from "./support.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

const PROOF_STEPS = [
  { id: "catalog", title: "Catalog lists Tavola and unchanged mirrored entries" },
  { id: "install", title: "Install Tavola through the Engine API, restart, and confirm activation" },
  { id: "home_ui", title: "Real browser: Home tab, create two campaigns, edit and save" },
  { id: "revision_conflict", title: "Stale UI save shows a conflict and keeps newer data" },
  { id: "reload_persistence", title: "Reload and Engine restart keep campaigns and revisions" },
  {
    id: "unauthorized_remote",
    title:
      "Same-host non-loopback access check (browser context and unsigned request from this machine's LAN address)",
  },
  {
    id: "mirrored_official_package",
    title:
      "Install an older mirrored official package, detect and apply its update, and check downgrade protection",
  },
  {
    id: "uninstall_reinstall",
    title: "Uninstall removes routes but keeps campaign documents; reinstall restores access",
  },
  {
    id: "m1_upgrade",
    title:
      "Install the released M1 0.1.0 artifact, create an M1 campaign, update to the current build, and prove M3 CP1 lazy schema 3 migration",
  },
  {
    id: "scripted_opening",
    title:
      "Scripted OpenAI-compatible provider: durable opening, reload rejoin, replay, restart, cancel, failure, and screenshots",
  },
  {
    id: "scripted_turns",
    title:
      "Scripted provider: two Acts, correction, GM notes, request identity, restart persistence, and screenshots",
  },
  {
    id: "scripted_checks",
    title:
      "Scripted provider: Try offers, pending blocking, correction copy, Roll reveal and replay, second offer Back off, and screenshots",
  },
  {
    id: "scripted_world_moves",
    title:
      "Scripted provider: unrequested world moves, deferred and shown acknowledgements, full-clock trigger, correction copy, replay, and navigation purity",
  },
  {
    id: "scripted_history",
    title:
      "Scripted provider: regeneration, Previous version, Branch, save points, revealed guard, replay, and screenshots",
  },
  {
    id: "scripted_backup",
    title:
      "Scripted provider: backup export, invalid and oversize import refusal, hidden import, and post-import behavior",
  },
  {
    id: "github_release_urls",
    title: "GitHub Release URL acceptance for catalog, artifact, and derived URLs",
  },
  {
    id: "release_asset_interception",
    title: "Release-prepared catalog and ZIP served at exact planned GitHub URLs through proxy interception",
  },
  {
    id: "responsive_accessibility",
    title:
      "Browser width restriction at 390px and 200% host text size accessibility checks (not physical phone)",
  },
  { id: "secrets_scan", title: "Secret scan of platform evidence and repository files" },
];

function abortedStepNumber(results) {
  const failed = results.steps.find((step) => step.status === "failed");
  if (!failed) return null;
  const index = PROOF_STEPS.findIndex((entry) => entry.id === failed.id);
  return index >= 0 ? index + 1 : null;
}

function stepNotRunText(results) {
  return `not run (harness aborted at step ${abortedStepNumber(results) ?? "unknown"})`;
}

function pushSectionStatus(lines, heading, step, results) {
  lines.push(heading, "");
  if (!step) {
    lines.push(`${stepNotRunText(results)}.`, "");
    return false;
  }
  if (step.status === "failed") {
    const detail = step.details?.summary ?? step.details?.error ?? "";
    lines.push(`Status: failed.${detail ? ` ${detail}` : ""}`, "");
    return false;
  }
  if (step.status === "not_run") {
    lines.push(`Status: not_run. ${step.details?.reason ?? ""}`.trim(), "");
    return false;
  }
  return true;
}

function summaryMarkdown(results) {
  const lines = [];
  lines.push("# Tavola Milestone 3 Checkpoint 1 (0.2.1): stock-Engine platform proof", "");
  lines.push(`Date: ${results.generatedAt.slice(0, 10)}`, "");
  lines.push(`Status: ${results.status}`, "");
  lines.push(
    `Run start time: ${results.localConcurrency?.runStartTime ?? results.generatedAt}. No concurrent local Tavola harness, evaluation, or Engine processes were active at run start: ${results.localConcurrency?.noConcurrentLocalTavolaModelRunsActive === true}.`,
    "",
  );
  const engine = results.engine ?? {};
  const tavola = results.tavola ?? {};
  lines.push(
    `Engine: ${engine.version ?? "unknown"}, commit \`${engine.commit ?? "unknown"}\`, Capability API ${engine.capabilityApi ? `${engine.capabilityApi.major}.${engine.capabilityApi.minor}` : "unknown"}`,
    "",
  );
  lines.push(
    `Tavola: ${tavola.version ?? "unknown"}, archive sha256 \`${tavola.artifactSha256 ?? "unknown"}\`, ${tavola.artifactBytes ?? "unknown"} bytes`,
    "",
  );
  lines.push("## Mechanism", "");
  lines.push(
    "- Built `catalog.json` and the Tavola ZIP in fresh platform build directories under the work directory with `--base-url https://example.com/tavola-catalog` and `--mirror` of the official catalog that the pinned Engine derives.",
    `- Platform-built ZIP sha256 \`${results.tavola?.platformBuiltZipSha256 ?? "unknown"}\`. The working tree \`dist\` directory hash is unchanged by the platform run: ${results.outputIsolation?.workingTreeDistUnchangedByRun === true}.`,
    `- Served the catalog and ZIP from a local Node HTTPS server using a per-run test CA. The Engine trusted only that CA through \`NODE_EXTRA_CA_CERTS\`. TLS verification stayed enabled: ${results.preparation?.tlsVerificationAudit?.ok === true}.`,
    "- Ran a local CONNECT proxy for Engine outbound HTTPS with `NODE_USE_ENV_PROXY=1` and `HTTPS_PROXY`. The proxy sends `example.com:443` to the local HTTPS server and tunnels all other hosts to the internet, so mirrored official artifacts come from their real upstream URLs.",
    "- `example.com` resolves to public addresses because the Engine refuses a hostname that resolves to no address before its environment proxy can handle it.",
    "- Ran the isolated stock Engine checkout at the pinned commit with a fresh `DATA_DIR`, bound to `0.0.0.0` on a free port.",
    "- Ran a small loopback OpenAI-compatible scripted provider for the durable opening, act, and check proof and pointed real saved Engine Connections at it. The provider selects canned responses from the current resolution instruction or the last scripted marker in the prompt and makes no external network calls. For the first Try offer, the harness chooses one fixed canned offer using the deterministic check rules so the real dice produce a Miss; the provider never sets dice, total, or band.",
    "",
  );
  const stepsById = new Map(results.steps.map((step) => [step.id, step]));
  lines.push("## Proof steps", "");
  for (const planned of PROOF_STEPS) {
    const step = stepsById.get(planned.id);
    if (!step) {
      lines.push(`### ${planned.id}. ${planned.title}`, "");
      lines.push(`Status: not_run. ${stepNotRunText(results)}.`, "");
      continue;
    }
    lines.push(`### ${step.id}. ${step.title}`, "");
    lines.push(`Status: ${step.status}. Time: ${step.durationMs} ms.`, "");
    if (step.details && typeof step.details.summary === "string") lines.push(step.details.summary, "");
    if (step.status === "failed" && step.details?.error) lines.push(`Error: ${step.details.error}`, "");
  }
  for (const step of results.steps) {
    if (PROOF_STEPS.some((planned) => planned.id === step.id)) continue;
    lines.push(`### ${step.id}. ${step.title}`, "");
    lines.push(`Status: ${step.status}. Time: ${step.durationMs} ms.`, "");
    if (step.details && typeof step.details.summary === "string") lines.push(step.details.summary, "");
  }
  const remoteStep = stepsById.get("unauthorized_remote");
  if (pushSectionStatus(lines, "## Same-host non-loopback access check (step 6)", remoteStep, results)) {
    const unsignedStatus = results.remoteAccess?.unsignedRemote?.status ?? "unknown";
    const loopbackStatus = results.remoteAccess?.loopbackStatus ?? "unknown";
    const signedStatus = results.remoteAccess?.signedInRemote?.status ?? "unknown";
    const signedCount = results.remoteAccess?.signedInRemote?.campaignCount ?? "unknown";
    lines.push(
      "- The isolated Engine listened on `0.0.0.0` and used Basic Auth with random per-run credentials held only in memory. The credentials are not written to this directory or to the Engine log.",
      "- This check uses this machine's LAN address on the same host. It does not use a remote device.",
      `- An unsigned request to \`/api/tavola/campaigns\` from this machine's LAN address returned HTTP ${unsignedStatus} and no campaign data (loopback returned HTTP ${loopbackStatus}).`,
      `- A browser signed in through the real \`/login\` form from this machine's LAN address received HTTP ${signedStatus} and ${signedCount} campaigns from \`/api/tavola/campaigns\`.`,
      "- No admin secret was configured. The package route gate accepts a signed-in browser session, so the signed-in same-host non-loopback read works without a secret.",
      `- Real physical-device model probe through the owner's remote path: ${results.realDeviceRemoteModelProbe?.status ?? "pending"} (not run by this harness).`,
      "",
    );
  }
  const mirrorStep = stepsById.get("mirrored_official_package");
  if (pushSectionStatus(lines, "## Mirrored official package (step 7)", mirrorStep, results)) {
    lines.push(
      "- The mirror kept every official catalog entry equal to the source entry, including artifact URL, sha256, and bytes.",
      "- The official package install used its original upstream URL and hash while the custom catalog was active.",
    );
    const updatePath = results.officialMirror?.updatePath;
    if (updatePath?.exercised) {
      lines.push(
        `- Update path exercised for ${updatePath.id}: installed ${updatePath.installedVersion} from the historical official catalog, switched the served catalog to the current mirror with the same catalog URL, saw the update in updates/pending, and updated to ${updatePath.version}.`,
        `- Historical catalog URL: ${updatePath.historicalCatalogUrl}. Historical entry stayed byte-equal to the source entry. Old artifact: ${updatePath.oldArtifactUrl} sha256 \`${updatePath.oldArtifactSha256}\`. New artifact: ${updatePath.newArtifactUrl} sha256 \`${updatePath.newArtifactSha256}\`.`,
      );
    } else {
      lines.push(
        "- Update path: not exercised. The dispatch allows an install-only check only when no older official version is available.",
      );
    }
    lines.push(
      "- Engine downgrade behavior: a catalog version equal to or older than the installed version is not offered in updates/pending (package-manager.service.ts:784) and install refuses a downgrade (package-manager.service.ts:367-375, 1122).",
      "",
    );
  }
  const githubStep = stepsById.get("github_release_urls");
  if (
    pushSectionStatus(lines, "## GitHub Release URL acceptance (step 16)", githubStep, results) &&
    results.githubRelease
  ) {
    lines.push(
      "- A GitHub Release asset URL for `catalog.json` is refused: GitHub serves release assets as `application/octet-stream` after a 302 to `release-assets.githubusercontent.com`, and the catalog reader allows only `application/json`, `text/plain`, or a missing Content-Type.",
      "- A GitHub Release asset URL for the package ZIP is accepted: the artifact download follows HTTPS redirects within the limit, has no Content-Type allowlist, and enforces the response size cap.",
      "- Derived URLs for a catalog URL ending in `/catalog.json`: `notes.json` and `store.json` sidecar URLs on the same base (optional; 404 is ignored), no preview overlay URL when an override is set, `docs.json` for documentation (redirect refused with `maxRedirects: 0`), and no rewriting of artifact, icon, or documentation URLs because the host is not the official raw host.",
      `- The harness computes \`documentationSidecarUrl\` and \`isOfficialCatalogUrl\` locally. Note: ${results.githubRelease.localDerivation?.note ?? "computed by the harness from Engine source rules, not returned by the Engine"}.`,
      "- Smallest workaround: publish `catalog.json` through `raw.githubusercontent.com` on a branch, tag, or commit (serves `text/plain`, no redirect), and keep the ZIP as a GitHub Release asset.",
      "",
    );
    const citations = results.githubRelease.citations ?? [];
    if (citations.length > 0) {
      lines.push("| File | Line | Rule |", "| --- | --- | --- |");
      for (const citation of citations)
        lines.push(`| \`${citation.file}\` | ${citation.line} | ${citation.rule} |`);
      lines.push("");
    }
  }
  const releaseStep = stepsById.get("release_asset_interception");
  if (
    pushSectionStatus(lines, "## Release asset interception proof (step 17)", releaseStep, results) &&
    releaseStep?.status === "passed"
  ) {
    lines.push(
      "- The release-prepared catalog and ZIP were served through local proxy interception at the exact planned GitHub URLs, including a 302 to a local release-assets host path with application/octet-stream.",
      "",
    );
    lines.push(
      "- This is an interception proof only. The published v0.1.0 release and catalog passed their separate post-publish check. This run tests an unpublished local build, so no post-publish check applies to it.",
      "",
    );
  }
  const m1UpgradeStep = stepsById.get("m1_upgrade");
  if (pushSectionStatus(lines, "## M1 Campaign upgrade (step 9)", m1UpgradeStep, results)) {
    const details = m1UpgradeStep.details ?? {};
    if (details.releaseArtifact) {
      lines.push(
        `- Downloaded the published Tavola ${details.releaseArtifact.version} artifact from the GitHub Release URL and verified the pinned sha256 and byte count. Installed it through the local HTTPS catalog and the Engine install API. Artifact sha256 \`${details.releaseArtifact.sha256}\`, ${details.releaseArtifact.bytes} bytes; active client bundle matched the release manifest.`,
      );
    }
    if (details.m1Campaign) {
      lines.push(
        `- Created campaign ${details.m1Campaign.id} through the released 0.1.0 routes as Campaign schema 1, then set its Narrator Connection to a real saved scripted-provider Connection. Revision ${details.m1Campaign.revision}, narratorConnectionId ${details.m1Campaign.narratorConnectionId}.`,
      );
    }
    if (details.currentUpdate) {
      lines.push(
        `- Switched the served catalog back to the current build. updates/pending offered the Tavola ${details.currentUpdate.pendingUpdatesInstalledVersion} to ${details.currentUpdate.pendingUpdatesOfferedVersion} upgrade with the current artifact sha256 (${details.currentUpdate.pendingUpdatesOfferedArtifactSha256}), and no pending entry offered a version older than or equal to its installed version. The harness installed the tested current artifact directly through the Engine install API. Current artifact sha256 \`${details.currentUpdate.sha256}\`.`,
      );
    }
    if (details.preInstallUninstall) {
      lines.push(
        `- Removed the installed current package before the historical 0.1.0 install because the Engine refuses an older catalog version over a newer installed version. Uninstall returned restartRequired (${details.preInstallUninstall.restartRequired}), the restart changed bootId, and the installed list no longer contained Tavola. Uninstall keeps campaign documents, as checked in step 8.`,
      );
    }
    if (details.reads) {
      lines.push(
        `- After ${details.reads.listReads} list reads and ${details.reads.detailReads} detail reads, the M1 campaign stayed draft with route id unchanged and revision ${details.reads.revision}. The detail view has schemaVersion 3, empty writingDirections/contentBoundaries/openingPlan and null recordsConnectionId defaults, the same narratorConnectionId and createdAt, and no \`seed\` key. The stored document still had schemaVersion 1 after the reads, so reads did not write.`,
      );
    }
    if (details.firstMutation) {
      lines.push(
        `- The first mutation was a Connection-only PATCH with expectedRevision. It returned revision ${details.firstMutation.revision}, kept the M1 fields and createdAt, set the new Connection, and persisted Campaign schema 3 with a 32-hex-character seed on disk.`,
      );
    }
    if (details.opening) {
      lines.push(
        `- An opening started on the migrated campaign with the scripted \`[tavola-scripted:opening]\` marker committed one root Turn (${details.opening.turnId}) with the same campaign id ${details.opening.campaignId}. Campaign revision stayed ${details.opening.revisionAfterCommit}.`,
      );
    }
    lines.push("");
  }
  const scriptedStep = stepsById.get("scripted_opening");
  if (pushSectionStatus(lines, "## Scripted opening provider (step 10)", scriptedStep, results)) {
    const details = scriptedStep.details ?? {};
    lines.push(
      "- A loopback OpenAI-compatible scripted provider served `POST /v1/chat/completions` and `GET /v1/models` with Node `http` only. The Engine used a real saved `custom` Connection with a per-run dummy API key and the real host provider facade.",
      "- The campaign premise carries a public marker that selects a canned response: valid opening JSON with a recoverable defect, a delayed valid opening, or invalid-then-invalid responses for one repair.",
    );
    if (details.connection) {
      lines.push(
        `- Connection: display name ${details.connection.displayName}; model \`${details.connection.model}\`; loopback host ${details.connection.host}; max context ${details.connection.maxContext}.`,
      );
    }
    if (details.scriptedProvider) {
      const summary = details.scriptedProvider;
      lines.push(
        `- Provider calls through step 10: ${summary.totalCalls}. Opening scenario: ${summary.byScenario?.opening?.calls ?? 0} calls. Delay scenario: ${summary.byScenario?.delay?.calls ?? 0} calls (${summary.byScenario?.delay?.completed ?? 0} completed, ${summary.byScenario?.delay?.aborted ?? 0} disconnected on cancel). Invalid scenario: ${summary.byScenario?.invalid?.calls ?? 0} calls.`,
      );
    }
    if (details.opening) {
      lines.push(
        `- Opening commit: one Progress node, state active, story point ${details.opening.storyPoint}, RNG key 32 hex characters, NPCs ${details.opening.npcIds.join(", ")}, quest ${details.opening.questId} (main, active, linked pressure ${details.opening.questPressureId}), pressures ${details.opening.pressureIds.join(", ")} with four-segment empty clocks and cadence ${details.opening.cadences.join(", ")}. The Settings PATCH during the running opening changed the campaign revision from ${details.opening.revisionAfterCreate} to ${details.opening.revisionAfterSettingsPatch}; the opening commit left the revision at ${details.opening.revisionAfterCommit}.`,
      );
      lines.push(
        `- Recovered defect notice codes: ${details.opening.noticeCodes.join(", ") || "none"}. The browser showed the beats and notices after reload rejoin.`,
      );
    }
    if (details.replay) {
      lines.push(
        "- Re-posting the committed request ID returned HTTP 200 with the same turn ID and no new provider call, both before and after an Engine restart. Reload after restart kept the same beats and the Active campaign state.",
      );
    }
    if (details.cancel) {
      lines.push(
        "- Cancel scenario: the browser showed Cancel, the provider connection closed, the job stopped as cancelled, no Turn was written, and the setup text and Connection stayed. Retry and Change connection were visible.",
      );
    }
    if (details.failure) {
      lines.push(
        `- Failure scenario: invalid-then-invalid made ${details.failure.providerCalls} provider calls, the job failed, no Turn was written, and the setup text and Connection stayed. Retry and Change connection were visible.`,
      );
    }
    lines.push("");
  }
  const scriptedTurnsStep = stepsById.get("scripted_turns");
  if (
    pushSectionStatus(
      lines,
      "## Scripted turns, corrections, and replay (step 11)",
      scriptedTurnsStep,
      results,
    )
  ) {
    const details = scriptedTurnsStep.details ?? {};
    lines.push(
      `- Campaign ${details.campaignId} opened through the real Home UI with the saved scripted Connection. The provider chose each canned response from the last scripted marker in the prompt.`,
    );
    if (details.act1) {
      const a = details.act1;
      lines.push(
        `- Act 1 (Say) used the UI composer after a choice button filled the composer without sending (provider calls unchanged, no turn request, head unchanged). Request ${a.requestId} committed Turn ${a.turnId} with story point ${a.storyPoint}, parent ${a.parentId}, and a new rngKey equal to its Progress node versionKey and different from the opening key. Counters ${JSON.stringify(a.counters)}, NPCs ${a.npcIds.join(", ")}, quests ${a.questIds.join(", ")}, facts ${a.factIds.join(", ")}, pressures ${a.pressureIds.join(", ")}. Rejected operations are absent and did not consume counters. Persisted notices: ${a.notices.map((entry) => `${entry.code}@${entry.path}`).join(", ")}. The UI showed ${a.ui.beatsCount} beats, the action line, and ${a.ui.noticesCount} notices.`,
      );
    }
    if (details.act2) {
      const a = details.act2;
      lines.push(
        `- Act 2 (Do) committed Turn ${a.turnId} (request ${a.requestId}) with story point ${a.storyPoint}, parent ${a.parentId}, and a new rngKey. Counters ${JSON.stringify(a.counters)}. Closed facts ${a.closedFactIds.join(", ") || "none"}; quest statuses ${a.questStatuses.join(", ")}. The UI showed ${a.ui.beatsCount} beats and the Do action line.`,
      );
    }
    if (details.plans) {
      const p = details.plans;
      lines.push(
        `- People hid GM notes before the toggle (plans route calls before: ${p.plansRouteCallsBeforeShow}, after: ${p.plansRouteCallsAfterShow}). The normal list, detail, turn, and job responses (${p.hiddenKeysScan.responses} responses) contained no ${p.hiddenKeysScan.keys.join(", ")} key. GM notes revealed NPC want and nextAction in the People view. The browser proof inspects NPC plans only; the pressure plan projection is covered by the host tests in tests/turns-host.test.mjs.`,
      );
    }
    if (details.correction) {
      const c = details.correction;
      lines.push(
        `- UI correction ${c.turnId} edited ${c.edits.join(", ")} with zero provider calls during the correction. It inherited the Act 2 rngKey and story point ${c.storyPoint}, has model null, changed only the edited fields, and moved the head. After reload the People view showed the corrected summary and want.`,
      );
    }
    if (details.identity) {
      const i = details.identity;
      lines.push(
        `- Request identity: replaying Act 1's request ID returned HTTP ${i.replayStatus} with Turn ${i.act1TurnId} and no provider call. The same request ID with different action text returned HTTP ${i.mismatchStatus} ${i.mismatchError}. A stale expectedHeadRequestId returned HTTP ${i.staleHeadStatus} ${i.staleHeadError}. After an Engine restart (new bootId: ${i.restartBootIdChanged}), the same Act 1 replay returned HTTP ${i.replayAfterRestartStatus} with the same Turn and no provider call.`,
      );
    }
    if (details.persistence) {
      const p = details.persistence;
      lines.push(
        `- After the restart and a page reload, Play showed the correction head "${p.correctionHeading}" with edits ${p.correctionEdits.join("; ")} and the Act 2 recap. Campaign tabs kept the corrected People row, the updated quests, the scene and three pressures on World, and the closed fact on Facts. Campaigns showed ${p.campaignsRow.label} with the same latest recap.`,
      );
    }
    if (details.turnDocumentListCalls) {
      lines.push(
        `- Zero Turn-document list calls: ${details.turnDocumentListCalls.verifiedByHarness ? "verified by the harness" : "not directly observable in the pinned Engine; covered by host tests"}. ${details.turnDocumentListCalls.reason} ${details.turnDocumentListCalls.coveredByHostTests.join("; ")}.`,
      );
    }
    if (details.providerCalls) {
      const p = details.providerCalls;
      lines.push(
        `- Scripted provider calls through step 11: ${p.totalCalls} total (${Object.entries(
          p.byScenario ?? {},
        )
          .map(([name, entry]) => `${name}: ${entry.calls}`)
          .join(", ")}).`,
      );
    }
    lines.push("");
  }
  const scriptedChecksStep = stepsById.get("scripted_checks");
  if (
    pushSectionStatus(lines, "## Scripted checks, Roll, and Back off (step 12)", scriptedChecksStep, results)
  ) {
    const details = scriptedChecksStep.details ?? {};
    lines.push(
      `- Campaign ${details.campaignId} continued through the real Home UI from the Checkpoint 2 correction head. All output stayed in the per-run work and evidence directories.`,
    );
    if (details.tryOffer) {
      const t = details.tryOffer;
      lines.push(
        `- Try offer (request ${t.requestId}, Turn ${t.turnId}, story point ${t.storyPoint}): the Play composer sent action kind \`try\`. The raw stored Turn holds pending check ${t.checkId} with offer ${t.offer.count}d${t.offer.sides}, success at ${t.offer.successAt}, cost at ${t.offer.costAt}, stake, onCost, onMiss, and linked pressure ${t.offer.pressureId}. The deterministic rules roll produced the stored Miss band; the model set no result field.`,
        `- Public offer display: public check view ${JSON.stringify(t.publicCheck)}. The UI showed the title ${t.ui.title}, ${t.ui.action}, stake, and band rows ${t.ui.bands.map((entry) => `${entry.label} ${entry.percent}`).join(", ")} with cost and miss text. The tier row was omitted for an offer that matches no tier (${t.ui.tierOmitted}). The normal panel had no formula, thresholds, or linked pressure. Composer Send, text, and action radios were disabled and the blocked notice was visible.`,
      );
    }
    if (details.pendingRedaction) {
      const r = details.pendingRedaction;
      lines.push(
        `- Pending redaction: recursive key scans of ${r.responses.length} normal responses (${r.responses.join(", ")}) found no ${r.hiddenKeys.join(", ")} keys while the raw stored offering Turn kept the dice, total, and band.`,
      );
    }
    if (details.blocking) {
      lines.push(
        `- Pending check blocking: ordinary Say, Do, and Try API requests each returned HTTP ${details.blocking.attempts[0]?.status ?? 409} \`check_pending\` with the pending check id. No provider call, Progress node, or head move happened.`,
      );
    }
    if (details.pendingCorrection) {
      const c = details.pendingCorrection;
      lines.push(
        `- Pending correction: a UI correction (Turn ${c.turnId}, request ${c.requestId}) edited npc:2 summary with zero provider calls. The raw stored correction \`stateAfter.pendingCheck\` is deep and byte identical to the offering pending check, and public correction views stayed redacted. The correction became the head and Play rolled from it.`,
      );
    }
    if (details.roll) {
      const r = details.roll;
      lines.push(
        `- Roll through Home (request ${r.requestId}, Turn ${r.turnId}, story point ${r.storyPoint}, parent the correction Turn): the local Roll control was keyboard activated. The revealed dice ${r.revealed.dice.join(", ")}, total ${r.revealed.total}, and band ${r.revealed.bandLabel} match the stored raw result. \`pendingCheck\` cleared, the Roll Turn and reload showed the same values, and the next provider prompt carried the revealed result as the Roll summary. Linked pressure ${r.linkedPressure.id} advanced from ${r.linkedPressure.clockBefore.filled}/${r.linkedPressure.clockBefore.segments} to ${r.linkedPressure.clockAfter.filled}/${r.linkedPressure.clockAfter.segments} with cause \`${r.causeLogEntry.cause}\`, ref ${r.causeLogEntry.ref}, and story point ${r.causeLogEntry.storyPoint}.`,
        `- Full-clock Miss trigger: this Checkpoint 3 Try/Roll flow does not fill the clock through its Miss. Pure and host tests cover the full-clock Miss trigger and carried consequence: ${r.fullClockTriggerCoveredByHostTests.join("; ")}. The Checkpoint 4 \`scripted_world_moves\` browser step covers full-clock world moves and carried consequences.`,
      );
    }
    if (details.rollReplay) {
      const r = details.rollReplay;
      lines.push(
        `- Roll replay after an Engine restart (bootId changed: ${r.bootIdChanged}) returned HTTP ${r.status} with the same Turn and no provider call, no reroll, no extra Progress node, and a byte-identical raw Roll Turn.`,
      );
    }
    if (details.secondOffer) {
      const s = details.secondOffer;
      lines.push(
        `- Second Try offer (request ${s.requestId}, Turn ${s.turnId}, story point ${s.storyPoint}, check ${s.checkId}): distinct check id and distinct hidden result from the first offer, with public check view ${JSON.stringify(s.publicCheck)}. Its prompt observed the first revealed Roll summary.`,
      );
    }
    if (details.backOff) {
      const b = details.backOff;
      lines.push(
        `- Back off through Home (request ${b.requestId}, Turn ${b.turnId}, story point ${b.storyPoint}): \`pendingCheck\` cleared, the withdrawal narration and Backed off panel appeared, the composer unlocked, and no dice, total, or band rows appeared. Recursive scans of the raw stored Turn and ${b.publicResponsesScanned.length} public responses (${b.publicResponsesScanned.join(", ")}) found no abandoned result keys. The Back off provider prompt held only the earlier revealed Roll summary and no revealed dice block. Raw immutable offering and correction Turns still keep their hidden results. Reload kept the Back off head.`,
      );
    }
    if (details.backOffReplay) {
      const r = details.backOffReplay;
      lines.push(
        `- Back off replay after an Engine restart (bootId changed: ${r.bootIdChanged}) returned HTTP ${r.status} with the same Turn and no provider call, and the raw Turn stayed byte-identical.`,
      );
    }
    if (details.cp1HiddenState) {
      const h = details.cp1HiddenState;
      lines.push(
        `- CP1 Done 8 hidden state: with GM notes off, the browser captured Setup, Play with a pending check, World, and People with a correction open. The visible page text contained no GM state: no pressure name, goal, sign, consequence, or move text and no NPC want or next action (${h.gmValuesChecked} hidden values checked), no \`pressure:N\` value, and no check threshold. The World tab showed the GM notes hint and no pressure records.`,
      );
    }
    if (details.screenshotChecks) {
      lines.push(
        `- Screenshots: ${details.screenshotChecks.map((entry) => `\`${entry.name}\` (${entry.viewport.width}x${entry.viewport.height})`).join(", ")}. The 390px views reported no horizontal overflow.`,
      );
    }
    if (details.providerCalls) {
      const p = details.providerCalls;
      lines.push(
        `- Scripted provider calls through step 12: ${p.totalCalls} total (${Object.entries(
          p.byScenario ?? {},
        )
          .map(([name, entry]) => `${name}: ${entry.calls}`)
          .join(", ")}).`,
      );
    }
    lines.push("");
  }
  const scriptedWorldStep = stepsById.get("scripted_world_moves");
  if (pushSectionStatus(lines, "## Scripted world moves (step 13)", scriptedWorldStep, results)) {
    const details = scriptedWorldStep.details ?? {};
    lines.push(
      `- Fresh campaign ${details.campaignId} opened through the real Home UI with the saved scripted Connection. Opening pressure ${details.opening?.pressureId} had cadence ${details.opening?.cadence}, an empty four-segment clock, and the stored consequence used in the trigger carry (${details.opening?.consequenceUsedInCarry}).`,
    );
    if (details.act2) {
      const a = details.act2;
      lines.push(
        `- Unrequested code-selected move (Act 2, request ${a.requestId}, Turn ${a.turnId}, story point ${a.storyPoint}): the raw Turn move was ${JSON.stringify(a.rawMove)} and matched the deterministic core selection from the seed, parent rngKey, and rules version. The raw snapshot kept pendingMove ${JSON.stringify(a.rawPendingMove)}. The public head hid pendingMove (${a.publicPendingMoveHidden}), the Turn move (${a.publicMoveHidden}), and pressures (${a.publicPressuresHidden}), and hid the pending text (${a.publicTextHidden}). Provider prompt move ids: ${JSON.stringify(a.providerMoveIds)}.`,
      );
    }
    if (details.act3) {
      const a = details.act3;
      lines.push(
        `- Deferred then shown acknowledgment: Act 3 (Turn ${a.turnId}, story point ${a.storyPoint}) delivered the same move id a second time with a shown ack. Pressure pressure:1 advanced from ${a.clockBefore.filled}/${a.clockBefore.segments} to ${a.clockAfter.filled}/${a.clockAfter.segments} with exact cause ${JSON.stringify(a.causeEntry)}, cleared pendingMove (${JSON.stringify(a.pendingMove)}), and kept the provider prompt move id ${JSON.stringify(a.providerMoveIds)}.`,
      );
    }
    if (details.act4 && details.act5) {
      lines.push(
        `- Nudged no-move Turn Act 4 (Turn ${details.act4.turnId}, story point ${details.act4.storyPoint}) kept pressure:1 at ${details.act4.clock.filled}/${details.act4.clock.segments} and set nudge ${details.act4.nudgedStoryPoint}; Act 5 (Turn ${details.act5.turnId}, story point ${details.act5.storyPoint}) advanced pressure:1 to ${details.act5.clock.filled}/${details.act5.clock.segments} with cause ${JSON.stringify(details.act5.causeEntry)}.`,
      );
    }
    if (details.act6 && details.act7) {
      lines.push(
        `- Nudged no-move Turn Act 6 (Turn ${details.act6.turnId}, story point ${details.act6.storyPoint}) kept pressure:1 at ${details.act6.clock.filled}/${details.act6.clock.segments} and set nudge ${details.act6.nudgedStoryPoint}; Act 7 (Turn ${details.act7.turnId}, story point ${details.act7.storyPoint}) advanced pressure:1 to ${details.act7.clock.filled}/${details.act7.clock.segments} with cause ${JSON.stringify(details.act7.causeEntry)}.`,
      );
    }
    if (details.act8 && details.act9) {
      lines.push(
        `- Nudged no-move Turn Act 8 (Turn ${details.act8.turnId}, story point ${details.act8.storyPoint}) kept pressure:1 at ${details.act8.clock.filled}/${details.act8.clock.segments} and set nudge ${details.act8.nudgedStoryPoint}; Act 9 (Turn ${details.act9.turnId}, story point ${details.act9.storyPoint}) filled pressure:1 to ${details.act9.clock.filled}/${details.act9.clock.segments}, set status ${details.act9.status}, recorded exact cause ${JSON.stringify(details.act9.causeEntry)}, and carried ${JSON.stringify(details.act9.carriedEvent)}. The public head hid the triggered consequence (${details.act9.publicHidesTriggeredConsequence}). Play kept no normal move or trigger panels (${details.act9.play.normalViewHidesMoveAndTrigger}).`,
      );
    }
    if (details.correction1) {
      const c = details.correction1;
      lines.push(
        `- No-model UI correction 1 (Turn ${c.turnId}, request ${c.requestId}, story point ${c.storyPoint}, provider calls ${c.providerCalls}) copied pendingMove, clocks, causeLog, and carriedEvents byte-for-byte (${JSON.stringify(c.copied)}), with ${c.carriedEventsCount} carried event(s) and inherited rngKey ${c.rngKeyInherited}.`,
      );
    }
    if (details.act10) {
      const a = details.act10;
      lines.push(
        `- Next model Turn Act 10 (Turn ${a.turnId}, story point ${a.storyPoint}) selected ${JSON.stringify(a.rawMove)} and deferred it to pendingMove ${JSON.stringify(a.pendingMove)}. Its snapshot cleared the carried event (${JSON.stringify(a.carriedEventsAfter)}) and kept the cause log unchanged (${a.causeLogUnchanged}). The provider prompt recorded move ids ${JSON.stringify(a.providerMoveIds)} and ${a.providerTriggeredConsequenceCount} stored consequence signal (${a.providerTriggeredConsequenceMatchesStored}).`,
      );
    }
    if (details.correction2) {
      const c = details.correction2;
      lines.push(
        `- No-model UI correction 2 (Turn ${c.turnId}, request ${c.requestId}, story point ${c.storyPoint}, provider calls ${c.providerCalls}) copied the non-null pendingMove ${c.pendingMoveId}, clocks, causeLog, and empty carriedEvents byte-for-byte (${JSON.stringify(c.copied)}), with inherited rngKey ${c.rngKeyInherited}.`,
      );
    }
    if (details.replay) {
      const r = details.replay;
      lines.push(
        `- Same-ID replay after an Engine restart (bootId changed: ${r.bootIdChanged}) returned HTTP ${r.status} with the same Turn and no provider call, no extra Progress node, byte-identical head snapshot and replayed Turn, and no extra cause entry (${r.causeLogLengthBefore} to ${r.causeLogLengthAfter}).`,
      );
    }
    if (details.navigation) {
      const n = details.navigation;
      lines.push(
        `- Navigation purity: visiting ${n.visited.join(", ")} made ${n.tavolaPosts} Tavola POST requests and no provider call, and raw Progress and head Turn bytes stayed byte-identical at head ${n.headTurnId} with ${n.nodeCount} Progress nodes.`,
      );
    }
    if (details.worldUi) {
      const w = details.worldUi;
      lines.push(
        `- World view showed the GM notes hint while GM notes were off (${w.gmNotesOffHintMatches}) and hid the pending move text (${w.pendingTextHiddenByDefault}). GM notes on revealed the pending move text (${w.plansRevealedText}) with ${w.plansRouteGetCalls} GET plans call, matched the full clock and stored consequence (${w.triggeredClockMatchesFull}, ${w.triggeredConsequenceMatchesStored}), and listed the exact causes newest first (${w.causesNewestFirstExact}): ${JSON.stringify(w.causeEntriesNewestFirst)}.`,
      );
    }
    if (details.screenshotChecks) {
      lines.push(
        `- Screenshots: ${details.screenshotChecks.map((entry) => `\`${entry.name}\` (${entry.viewport.width}x${entry.viewport.height})`).join(", ")}. The 390px World view reported no horizontal overflow.`,
      );
    }
    if (details.providerCalls) {
      const p = details.providerCalls;
      lines.push(
        `- Scripted provider calls through step 13: ${p.totalCalls} total (${Object.entries(
          p.byScenario ?? {},
        )
          .map(([name, entry]) => `${name}: ${entry.calls}`)
          .join(", ")}).`,
      );
    }
    lines.push("");
  }
  const scriptedHistoryStep = stepsById.get("scripted_history");
  if (
    pushSectionStatus(
      lines,
      "## Scripted history, versions, branches, and save points (step 14)",
      scriptedHistoryStep,
      results,
    )
  ) {
    const details = scriptedHistoryStep.details ?? {};
    lines.push(
      `- Fresh campaign ${details.campaignId} opened through the real Home UI with the saved scripted Connection. The Act nudged pressure:1 with cadence ${details.opening?.cadence} and kept its clock at ${details.opening?.clock?.filled}/${details.opening?.clock?.segments}. The Try target (Turn ${details.target?.turnId}, request ${details.target?.requestId}, story point ${details.target?.storyPoint}) offered canned check ${details.target?.pendingCheck?.formula} with raw stored result ${JSON.stringify({ dice: details.target?.pendingCheck?.dice, total: details.target?.pendingCheck?.total, band: details.target?.pendingCheck?.band })} and stored the shown move ${details.target?.move?.id}. Pressure pressure:1 advanced from ${details.target?.clockBefore?.filled}/${details.target?.clockBefore?.segments} to ${details.target?.clockAfter?.filled}/${details.target?.clockAfter?.segments} with cause ${JSON.stringify(details.target?.causeEntry)}.`,
    );
    if (details.correction) {
      const c = details.correction;
      lines.push(
        `- No-model UI correction (Turn ${c.turnId}, request ${c.requestId}, provider calls ${c.providerCalls}) copied pendingCheck, pendingMove, clocks, causes, and carried events byte-for-byte (${JSON.stringify(c.copied)}) and inherited rngKey ${c.rngKeyInherited}. A named save point (${details.savePoint?.id}, "${details.savePoint?.name}") was added through History at that correction head.`,
      );
    }
    if (details.regeneration) {
      const g = details.regeneration;
      lines.push(
        `- History regeneration (Turn ${g.turnId}, request ${g.requestId}, target ${g.targetTurnId}): while the held provider call was running, raw Progress showed head ${g.rewindDuringJob?.headTurnId} equal to the parent (${g.rewindDuringJob?.headIsParent}) with inflight regenerate target ${g.rewindDuringJob?.inflight?.regenerateTargetId} and guard ${g.rewindDuringJob?.inflight?.guardHeadTurnId}. The committed sibling has parent ${g.parentId}, story point ${g.storyPoint}, rules version ${g.rulesVersion}, matching action ${g.actionMatches}, rngKey equal to the target (${g.rngKeyEqual}), versionKey equal to the target (${g.versionKeyEqual}), raw-identical pendingCheck (${g.pendingCheckRawEqual}), identical Turn.move (${g.moveEqual}), and equal full snapshot (${g.fullSnapshotEqual}). Clocks, causeLog, carried events, and pendingMove match the target exactly without doubling (${JSON.stringify(g.effectNotDoubled)}).`,
      );
      lines.push(
        `- Regeneration provider prompt observations: scenario ${g.providerPrompt?.scenario}, copied check ${g.providerPrompt?.copiedCheckFormula} matches stored (${g.providerPrompt?.copiedCheckMatchesStored}), copied move ${g.providerPrompt?.copiedMoveId} outcome ${g.providerPrompt?.copiedMoveOutcome} acknowledgement ${g.providerPrompt?.copiedMoveAck} matches stored (${g.providerPrompt?.copiedMoveMatchesStored}). The scripted different model check (${g.modelConflictCheckFormula}) and conflicting moveAck produced notices ${g.notices?.codes?.join(", ")}; the sibling kept the copied check offer (${g.responseCheckCopied}) and ignored the different model check (${g.modelConflictCheckIgnored}). The old target and its correction remain indexed (${g.oldTargetIndexed}, ${g.correctionIndexed}), readable (${g.targetTurnReadable}, ${g.correctionTurnReadable}), and the old correction is a branch tip (${g.correctionIsBranchTip}).`,
      );
    }
    if (details.previousVersion) {
      const p = details.previousVersion;
      lines.push(
        `- Previous version moved the head to the old target ${p.toHead}: provider calls ${p.providerCalls}, Progress nodes byte-identical (${p.nodesByteIdentical}), only headTurnId changed in raw Progress (${p.onlyHeadChanged}) with revision ${p.progressRevisionBefore} to ${p.progressRevisionAfter}, and no Turn document created or changed (${p.rawTurnBytesEqual}). Branch from the parent Act moved the head to ${details.branch?.toHead}: provider calls ${details.branch?.providerCalls}, Progress nodes byte-identical (${details.branch?.nodesByteIdentical}), only headTurnId changed (${details.branch?.onlyHeadChanged}) with revision ${details.branch?.progressRevisionBefore} to ${details.branch?.progressRevisionAfter}, and no Turn document created or changed (${details.branch?.rawTurnBytesEqual}).`,
      );
    }
    if (details.freshAct) {
      const f = details.freshAct;
      lines.push(
        `- A new ordinary Act (${f.action?.kind}) on the branch committed Turn ${f.turnId} (request ${f.requestId}) with parent ${f.parentId}, story point ${f.storyPoint}, fresh rngKey ${f.rngKey}, and versionKey ${f.versionKey}. The rngKey differs from the target (${f.rngKeyDiffersFromTarget}), the versionKey differs from the target (${f.versionKeyDiffersFromTarget}), the rngKey derives from the new turn id (${f.rngKeyDerivedFromTurnId}), and the Act used ${f.providerCalls} provider call.`,
      );
    }
    if (details.savePointLoad) {
      const s = details.savePointLoad;
      lines.push(
        `- Loading save point ${s.savePointId} returned the head to the correction Turn ${s.toHead} as a head-only write: provider calls ${s.providerCalls}, Progress nodes byte-identical (${s.nodesByteIdentical}), only headTurnId changed (${s.onlyHeadChanged}) with revision ${s.progressRevisionBefore} to ${s.progressRevisionAfter}, and no Turn document created or changed (${s.rawTurnBytesEqual}). Renaming the save point changed the Campaign revision from ${details.savePoint?.campaignRevisionBeforeRename} to ${details.savePoint?.campaignRevisionAfterRename} (${details.savePoint?.campaignRevisionChanged}) and kept the Progress revision at ${details.savePoint?.progressRevisionAfterRename} (unchanged: ${details.savePoint?.progressRevisionUnchanged}).`,
      );
    }
    if (details.roll) {
      const r = details.roll;
      lines.push(
        `- After Branch to the regenerated sibling ${details.branchToSibling?.toHead} (head-only: ${details.branchToSibling?.onlyHeadChanged}, provider calls ${details.branchToSibling?.providerCalls}), Roll committed Turn ${r.turnId} (request ${r.requestId}) and revealed dice ${r.revealed?.dice?.join(", ")}, total ${r.revealed?.total}, and band ${r.revealed?.band}, equal to the original target stored result (${r.matchesTargetStored}) shown in the UI as "${r.ui?.rollDice}", ${r.ui?.rollTotal}, ${r.ui?.rollBand}.`,
      );
      lines.push(
        `- Regenerate API on the old target with head ${r.turnId} returned HTTP ${details.revealedGuard?.status} ${details.revealedGuard?.error}. The old target was off the current head path (${details.revealedGuard?.targetOnCurrentPath === false}) and raw Progress stayed byte-identical (${details.revealedGuard?.progressByteIdentical}) with revision ${details.revealedGuard?.progressRevisionBefore} to ${details.revealedGuard?.progressRevisionAfter} and no provider call (${details.revealedGuard?.providerCallsUnchanged}).`,
      );
    }
    if (details.replay) {
      const r = details.replay;
      lines.push(
        `- Same-ID regenerate replay after an Engine restart (bootId changed: ${r.bootIdChanged}) returned HTTP ${r.status} with status ${r.body?.status} and Turn ${r.body?.turnId}. The head stayed at ${r.headTurnId} (${r.headUnchanged}), provider calls did not change (${r.providerCallsUnchanged}), raw Progress bytes were byte-identical (${r.progressByteIdentical}, revision ${r.progressRevisionBefore} to ${r.progressRevisionAfter}), the head Turn bytes were byte-identical (${r.headTurnByteIdentical}), and no Turn document changed (${r.turnsUnchanged}).`,
      );
    }
    if (details.navigation) {
      const n = details.navigation;
      lines.push(
        `- Navigation through ${n.visited?.join(", ")} made ${n.tavolaPosts} Tavola POST requests and no provider call (${n.providerCallsUnchanged}). Raw Progress bytes (${n.progressByteIdentical}) and head Turn bytes (${n.headTurnByteIdentical}) stayed identical at head ${n.headTurnId} with ${n.nodeCount} Progress nodes.`,
      );
    }
    if (details.screenshotChecks) {
      lines.push(
        `- Screenshots: ${details.screenshotChecks
          .map((entry) => {
            const size =
              entry.imageWidth && entry.imageHeight
                ? `${entry.imageWidth}x${entry.imageHeight} full-height image at ${entry.designViewport?.width ?? entry.viewport.width}px width`
                : `${entry.viewport.width}x${entry.viewport.height}`;
            return `\`${entry.name}\` (${size})`;
          })
          .join(
            ", ",
          )}. The 390px History view reported no horizontal overflow (${details.historyUi?.narrowOverflowOk}).`,
      );
    }
    if (details.providerCalls) {
      const p = details.providerCalls;
      lines.push(
        `- Scripted provider calls through step 14: ${p.totalCalls} total (${Object.entries(
          p.byScenario ?? {},
        )
          .map(([name, entry]) => `${name}: ${entry.calls}`)
          .join(", ")}).`,
      );
    }
    lines.push("");
  }
  const scriptedBackupStep = stepsById.get("scripted_backup");
  if (
    pushSectionStatus(
      lines,
      "## Scripted backup export and hidden import (step 15)",
      scriptedBackupStep,
      results,
    ) &&
    scriptedBackupStep?.status === "passed"
  ) {
    const details = scriptedBackupStep.details ?? {};
    lines.push(
      `- Exported campaign ${details.campaignId} through the real Settings tab download. The file \`${details.export?.suggestedFileName}\` was saved as \`${details.export?.evidenceFile}\` (${details.export?.bytes} bytes). The raw envelope had format \`${details.export?.format}\` version ${details.export?.formatVersion}, a 32-hex seed matching the source (${details.export?.seedMatchesSource}), a null Narrator connection id (${details.export?.narratorConnectionIdNull}), no inflight, interrupted, or turnLost fields (${details.export?.noInflightInterruptedTurnLost}), ${details.export?.nodeCount} Progress nodes and ${details.export?.turnCount} Turns matching the source raw Progress (${details.export?.sourceNodeCount} nodes, head matched: ${details.export?.sourceHeadMatches}, nodes equal: ${details.export?.nodesEqualSource}, turns equal: ${details.export?.turnsEqualSource}), and no connection id (${details.export?.connectionIdAbsent}), prompt text (${details.export?.promptTextAbsent}), or provider key (${details.export?.providerKeyAbsent}).`,
      `- Re-exported the imported campaign through its Settings tab download as \`${details.reexport?.evidenceFile}\` (${details.reexport?.bytes} bytes). The second export had format \`${details.reexport?.format}\` version ${details.reexport?.formatVersion}, the source seed (${details.reexport?.seedMatchesSource}), a null Narrator connection id (${details.reexport?.narratorConnectionIdNull}), ${details.reexport?.nodeCount} Progress nodes and ${details.reexport?.turnCount} Turns matching the first export (${details.reexport?.firstExportNodeCount}/${details.reexport?.firstExportTurnCount}), the imported raw Progress head (${details.reexport?.headMatchesImportedHead}), equal request ids, request hashes, rngKeys and versionKeys, snapshots, and save points (${details.reexport?.requestIdsRequestHashesKeysAndSnapshotsEqual}, ${details.reexport?.savePointsEqual}), and canonical equality with the first export after mapping imported ids back to source ids (${details.reexport?.equalsFirstExportAfterIdMapping}).`,
      `- Invalid import through the real Campaigns form used \`${details.invalidImport?.fileName}\` with one stored die changed consistently. The server returned HTTP ${details.invalidImport?.status} \`${details.invalidImport?.error}\` with issue codes ${JSON.stringify(details.invalidImport?.issueCodes)} (stored dice mismatch reported: ${details.invalidImport?.storedDiceErrorReported}). The UI showed the bounded \`import-error\` box with reason \`${details.invalidImport?.errorReason}\`, kept the form open and the file selection (${JSON.stringify(details.invalidImport?.fileSelectionStays)}), and raw Tavola documents were unchanged (${details.invalidImport?.rawDocumentsUnchanged}) with counts ${JSON.stringify(details.invalidImport?.rawCountsBefore)} to ${JSON.stringify(details.invalidImport?.rawCountsAfter)}.`,
      `- Oversize raw import POST: a body of ${details.oversizeImport?.declaredBytes} bytes returned HTTP ${details.oversizeImport?.status} and wrote no Tavola document (${details.oversizeImport?.rawDocumentsUnchanged}), kept counts ${JSON.stringify(details.oversizeImport?.rawCountsBefore)} to ${JSON.stringify(details.oversizeImport?.rawCountsAfter)}, and made no provider call (${details.oversizeImport?.providerCallsUnchanged}).`,
      `- Valid import of the downloaded file through the Campaigns form returned HTTP ${details.validImport?.status} with new campaign id ${details.validImport?.importedCampaignId} (revision ${details.validImport?.revision}). The UI showed \`import-success\` (${details.validImport?.importSuccessVisible}) and listed the imported campaign (${details.validImport?.campaignListShowsImported}). Raw documents showed lifecycle ready (${details.validImport?.lifecycleReady}), null Narrator connection id (${details.validImport?.narratorConnectionIdNull}), ${details.validImport?.nodeCount} mapped Progress nodes and ${details.validImport?.turnCount} Turns equal to the source after id remap (${details.validImport?.turnBodiesEqualAfterRemap}), ${details.validImport?.savePointCount} save points remapped (${details.validImport?.savePointsRemapped}), no source turn ids (${details.validImport?.noSourceTurnIds}), and no source campaign id (${details.validImport?.noSourceCampaignId}).`,
      `- Second-generation raw import of the re-export returned HTTP ${details.secondImport?.status} with new campaign id ${details.secondImport?.secondCampaignId} (revision ${details.secondImport?.revision}). Raw document counts moved ${JSON.stringify(details.secondImport?.rawCountsBefore)} to ${JSON.stringify(details.secondImport?.rawCountsAfter)}, adding exactly one campaign's documents (${details.secondImport?.addedDocuments} of ${details.secondImport?.expectedAddedDocuments}). Raw campaign fields, Progress nodes, save points, and Turn bodies equaled the first import after id mapping (${details.secondImport?.rawEqualsFirstImportAfterIdMapping}, ${details.secondImport?.progressNodesEqualAfterMapping}, ${details.secondImport?.turnsEqualAfterRemap}), with no first-import turn ids (${details.secondImport?.noFirstImportTurnIds}) and no provider call (${details.secondImport?.providerCallsUnchanged}).`,
      `- Imported no-Connection state: Play showed \`play-no-connection\` (${details.noConnection?.noticeVisible}) with Send disabled (${details.noConnection?.sendDisabled}); History Regenerate was disabled (${details.noConnection?.regenerateDisabled}); after loading the correction save point, Roll and Back off were disabled (${details.noConnection?.rollDisabled}, ${details.noConnection?.backOffDisabled}). A raw model turn POST returned HTTP ${details.noConnection?.rawModelTurn?.status} \`${details.noConnection?.rawModelTurn?.error}\` with no raw write (${details.noConnection?.rawModelTurn?.rawDocumentsUnchanged}), unchanged Progress revision ${details.noConnection?.rawModelTurn?.progressRevisionBefore} (${details.noConnection?.rawModelTurn?.progressRevisionAfter}), and no provider call (${details.noConnection?.rawModelTurn?.providerCallsUnchanged}).`,
      `- Settings field save edited tone through the fields form and sent a PATCH with only ${JSON.stringify(details.fieldSave?.requestKeys)} (expectedRevision ${details.fieldSave?.expectedRevision}, tone "${details.fieldSave?.value}"), returning HTTP ${details.fieldSave?.status} and raising the campaign revision from ${details.fieldSave?.revisionBefore} to ${details.fieldSave?.revisionAfter}. The \`settings-fields-notice\` read "${details.fieldSave?.noticeText}", other fields and the null Narrator connection stayed unchanged (${details.fieldSave?.otherFieldsUnchanged}, ${details.fieldSave?.narratorConnectionIdNull}), and the raw stored tone matched (${details.fieldSave?.rawStored}). The Settings picker then selected the scripted Connection and Save connection sent only ${JSON.stringify(details.connectionSave?.requestKeys)} with expectedRevision ${details.connectionSave?.expectedRevision}, returned HTTP ${details.connectionSave?.status}, raised the campaign revision from ${details.connectionSave?.revisionBefore} to ${details.connectionSave?.revisionAfter}, and stored the connection id in the raw campaign (${details.connectionSave?.rawStored}). Regenerating the imported revealed regeneration target returned HTTP ${details.revealedGuard?.status} \`${details.revealedGuard?.error}\` with no raw write (${details.revealedGuard?.rawDocumentsUnchanged}) and no provider call (${details.revealedGuard?.providerCallsUnchanged}).`,
      `- Regenerating the imported fresh-key branch Act through History committed Turn ${details.freshActRegeneration?.newSiblingTurnId} (request ${details.freshActRegeneration?.requestId}, target ${details.freshActRegeneration?.targetTurnId}). The new sibling has mapped parent ${details.freshActRegeneration?.parentId}, story point ${details.freshActRegeneration?.storyPoint} (source ${details.freshActRegeneration?.sourceStoryPoint}), rngKey and versionKey equal to the source Act (${details.freshActRegeneration?.keyEqualsSource}, ${details.freshActRegeneration?.versionKey}), check policy none (${details.freshActRegeneration?.checkPolicyNone}), the same move outcome ${JSON.stringify(details.freshActRegeneration?.move)} (${details.freshActRegeneration?.moveOutcomeMatches}), and snapshot equal to the source Act (${details.freshActRegeneration?.snapshotEqualsSource}). The key was preserved through import and not re-derived from the new Turn id (${details.freshActRegeneration?.importedKeyPreserved}, ${details.freshActRegeneration?.keyNotDerivedFromNewTurnId}). The provider used scenario \`${details.freshActRegeneration?.providerScenario}\` (${details.freshActRegeneration?.providerCallOutcome}) and copied the source move facts ${JSON.stringify(details.freshActRegeneration?.copiedMoveFactsMatch)}.`,
      `- Same-request-ID replay of source Act request ${details.replay?.requestId} returned HTTP ${details.replay?.status} with ${JSON.stringify(details.replay?.body)} (imported Turn: ${details.replay?.returnsImportedTurn}), wrote no raw document (${details.replay?.rawDocumentsUnchanged}), and made no provider call (${details.replay?.providerCallsUnchanged}).`,
    );
    if (details.screenshotChecks) {
      lines.push(
        `- Screenshots: ${details.screenshotChecks.map((entry) => `\`${entry.name}\` (${entry.viewport.width}x${entry.viewport.height})`).join(", ")}.`,
      );
    }
    if (details.providerCalls) {
      const p = details.providerCalls;
      lines.push(
        `- Scripted provider calls through step 15: ${p.totalCalls} total (${Object.entries(
          p.byScenario ?? {},
        )
          .map(([name, entry]) => `${name}: ${entry.calls}`)
          .join(", ")}).`,
      );
    }
    lines.push("");
  }
  const responsiveStep = stepsById.get("responsive_accessibility");
  if (
    pushSectionStatus(
      lines,
      "## Browser width restriction and 200% host text size (step 18)",
      responsiveStep,
      results,
    ) &&
    responsiveStep?.status === "passed"
  ) {
    const details = responsiveStep.details ?? {};
    const summarizeMeasurement = (entry) => {
      const focus = entry.focus
        ? {
            focusableCount: entry.focus.focusableCount,
            expectedTabStopCount: entry.focus.expectedTabStopCount,
            visitedCount: entry.focus.visitedCount,
            keyboardTabCount: entry.focus.keyboardTabCount,
            indicatorCount: entry.focus.indicatorCount,
            exceptions: entry.focus.exceptions,
            skipped: entry.focus.skipped,
            stoppedOn: entry.focus.stoppedOn,
            missing: entry.focus.missing,
            withoutVisibleStyle: entry.focus.withoutVisibleStyle,
            visited: entry.focus.visited,
          }
        : null;
      return { ...entry, focus };
    };
    lines.push(
      `- Label: browser width restriction, not physical phone. Viewport checks used Chrome at 390x844 CSS px, with 390x600 CSS px only for the focused-textarea scroll checks. Physical keyboard, touch, sleep/resume, and remote-path checks remain pending on a real phone.`,
      `- 200% host text size method: ${details.zoom?.method}`,
      `- Browser default-font preference only text metrics: ${JSON.stringify(details.zoom?.browserPreferenceOnly)}`,
      `- Host persisted font size storage write: ${JSON.stringify(details.zoom?.fontSizeStorageWrite)}`,
      `- Engine storage coupling: ${JSON.stringify(details.zoom?.coupling)}`,
      `- Baseline text metrics: ${JSON.stringify(details.zoom?.baseline)}`,
      `- Zoomed text metrics: ${JSON.stringify(details.zoom?.zoomed)}`,
      `- Default font size preference proof on a blank page: ${JSON.stringify(details.zoom?.defaultFontSizeProof)}`,
      `- Host text size ratios: root font-size ${details.zoom?.rootFontSizeRatio}, heading font-size ${details.zoom?.headingFontSizeRatio}, paragraph font-size ${details.zoom?.paragraphFontSizeRatio}, button font-size (Play) ${details.zoom?.buttonFontSizeRatio}, textarea font-size (Play) ${details.zoom?.textareaFontSizeRatio}. Limits: ${details.zoom?.limits}`,
      `- Play baseline text metrics for button and textarea: ${JSON.stringify(details.zoom?.playBaseline)}`,
      `- Play zoomed text metrics for button and textarea: ${JSON.stringify(details.zoom?.playZoomed)}`,
      `- Import form: ${JSON.stringify(details.importForm)}`,
      `- Open Correct forms: ${JSON.stringify(details.correctionForms)}`,
      `- Long unbroken fact text: ${JSON.stringify(details.longTextWrap ?? details.longText)}`,
      `- Play screenshots: ${JSON.stringify(details.playScreenshotTargets)}`,
      `- Keyboard operability: ${JSON.stringify(details.keyboard)}`,
      `- Focused textarea scroll at 390x600: ${JSON.stringify(details.textareaScroll)}`,
      `- Local drafts: ${JSON.stringify(details.drafts)}`,
    );
    for (const entry of details.measurements ?? []) {
      lines.push(`- 390px measurement ${entry.screen}: ${JSON.stringify(summarizeMeasurement(entry))}`);
    }
    for (const entry of details.zoom?.measurements ?? []) {
      lines.push(
        `- 200% host text size measurement ${entry.screen}: ${JSON.stringify(summarizeMeasurement(entry))}`,
      );
    }
    if (details.screenshotChecks) {
      lines.push(
        `- Screenshots: ${details.screenshotChecks
          .map((entry) => `\`${entry.name}\` (${entry.viewport.width}x${entry.viewport.height})`)
          .join(", ")}.`,
      );
    }
    if (details.notes) {
      for (const note of details.notes) lines.push(`- Note: ${note}`);
    }
    lines.push("");
  }
  lines.push("## Secrets and cleanup (step 19)", "");
  const scan = results.secretsScan;
  lines.push(
    `- Secret scan of platform evidence and repository files: ${scan?.passed ? "passed" : "failed"} over ${scan?.scannedFiles ?? 0} files.`,
    `- Engine checkout status is clean: ${results.cleanup?.engineStatusClean === true}.`,
    `- Engine process stopped and health unreachable: ${results.cleanup?.engineStopped === true && results.cleanup?.healthUnreachable === true}.`,
    `- Local HTTPS server, proxy, and scripted provider closed: ${results.cleanup?.serversClosed === true}.`,
    "",
  );
  const screenshots = results.evidenceFiles ?? [];
  lines.push("## Evidence files", "");
  for (const file of screenshots) lines.push(`- \`${file}\``);
  lines.push("");
  return `${lines.join("\n")}\n`;
}

async function waitForCondition(check, timeoutMs, message) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await delay(200);
  }
  throw new Error(message);
}

function compareDottedVersions(left, right) {
  const leftParts = String(left)
    .split(".")
    .map((part) => Number(part));
  const rightParts = String(right)
    .split(".")
    .map((part) => Number(part));
  for (let index = 0; index < Math.max(leftParts.length, rightParts.length); index += 1) {
    const difference = (leftParts[index] ?? 0) - (rightParts[index] ?? 0);
    if (difference !== 0) return difference;
  }
  return 0;
}

async function ensureSetupOpen(page, title) {
  const state = await browserProof.waitForTavolaScreen(page);
  if (state.screen === "setup") return "setup";
  if (state.screen === "campaigns") {
    await browserProof.openCampaignViaUi(page, title);
    await browserProof.waitForSetup(page);
    return "list-then-open";
  }
  await browserProof.backToCampaigns(page);
  await browserProof.openCampaignViaUi(page, title);
  await browserProof.waitForSetup(page);
  return "navigated-then-open";
}

function extractErrorField(text) {
  try {
    const parsed = JSON.parse(text);
    return typeof parsed?.error === "string" ? parsed.error : null;
  } catch {
    return null;
  }
}

function classifyTavolaProcessRole(commandLine) {
  const roles = [];
  if (/run-platform\.mjs/iu.test(commandLine)) roles.push("platform-proof");
  if (/eval-engine\.mjs|evaluate-model\.mjs|evaluate-rescore\.mjs/iu.test(commandLine))
    roles.push("evaluation");
  if (/packages[\\/]server[\\/]dist[\\/]index\.js|scripts[\\/]run-server\.mjs/iu.test(commandLine)) {
    roles.push("engine");
  }
  return roles;
}

async function auditLocalTavolaProcesses() {
  let entries = [];
  if (process.platform === "win32") {
    const result = await runCommand(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "Get-CimInstance Win32_Process -Filter \"Name='node.exe'\" | Select-Object ProcessId,CommandLine | ConvertTo-Json -Compress",
      ],
      { cwd: ROOT, timeoutMs: 30_000 },
    );
    if (result.code !== 0) return { checked: false, count: 0, roles: [] };
    const text = result.stdout.trim();
    if (text) {
      const parsed = JSON.parse(text);
      entries = Array.isArray(parsed) ? parsed : [parsed];
    }
  } else {
    const result = await runCommand("ps", ["-eo", "pid=,args="], { cwd: ROOT, timeoutMs: 30_000 });
    if (result.code !== 0) return { checked: false, count: 0, roles: [] };
    entries = result.stdout
      .split(/\r?\n/u)
      .map((line) => line.trim().match(/^(\d+)\s+(.*)$/u))
      .filter(Boolean)
      .map((match) => ({ ProcessId: Number(match[1]), CommandLine: match[2] }));
  }
  const roles = new Set();
  let count = 0;
  for (const entry of entries) {
    if (Number(entry?.ProcessId) === process.pid) continue;
    const commandLine = typeof entry?.CommandLine === "string" ? entry.CommandLine : "";
    const matched = classifyTavolaProcessRole(commandLine);
    if (matched.length === 0) continue;
    count += 1;
    for (const role of matched) roles.add(role);
  }
  return { checked: true, count, roles: [...roles].sort() };
}

async function directorySha256(directory) {
  const files = [];
  const walk = async (current, prefix) => {
    let entries;
    try {
      entries = await readdir(current, { withFileTypes: true });
    } catch {
      return false;
    }
    for (const entry of entries) {
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) await walk(full, relative);
      else if (entry.isFile()) files.push(relative);
    }
    return true;
  };
  if (!(await walk(directory, ""))) return null;
  files.sort();
  const hash = createHash("sha256");
  for (const relative of files) {
    hash.update(relative);
    hash.update("\0");
    hash.update(await readFile(path.join(directory, ...relative.split("/"))));
    hash.update("\0");
  }
  return hash.digest("hex");
}

async function main() {
  const startedAt = new Date().toISOString();
  const engineDir = process.env.TAVOLA_ENGINE_DIR ? path.resolve(process.env.TAVOLA_ENGINE_DIR) : null;
  const stamp = Date.now();
  const workDir = path.resolve(
    process.env.TAVOLA_PLATFORM_WORK_DIR || path.join(os.tmpdir(), `tavola-platform-${stamp}`),
  );
  const evidenceDir = path.resolve(
    process.env.TAVOLA_PLATFORM_EVIDENCE_DIR || path.join(workDir, "evidence"),
  );
  await mkdir(workDir, { recursive: true });
  await mkdir(evidenceDir, { recursive: true });

  const credentials = {
    username: randomCredential(6, "tavola-"),
    password: randomCredential(24),
  };
  const scriptedApiKey = randomCredential(12, "tavola-scripted-key-");
  const redactionSecrets = [credentials.username, credentials.password, scriptedApiKey].filter(Boolean);

  const results = {
    schemaVersion: 1,
    generatedAt: startedAt,
    status: "failed",
    engine: {
      commit: null,
      version: null,
      capabilityApi: null,
    },
    tavola: {
      id: PACKAGE_ID,
      version: null,
      catalogBaseUrl: CATALOG_BASE_URL,
      catalogUrl: CATALOG_URL,
      artifactUrl: null,
      artifactSha256: null,
      artifactBytes: null,
    },
    officialMirror: {
      catalogUrl: OFFICIAL_CATALOG_URL,
      packageCount: null,
      entriesUnchanged: false,
      installed: null,
      updatePathExercised: false,
    },
    remoteAccess: {
      scope:
        "Same-host non-loopback access check from this machine's LAN address. Not a separate remote device.",
      configuration:
        "Basic Auth with random per-run credentials not recorded; Engine bound to 0.0.0.0; no admin secret",
    },
    realDeviceRemoteModelProbe: {
      status: "pending",
      summary: "Real physical-device model probe through the owner's remote path is not run by this harness.",
    },
    localConcurrency: {
      runStartTime: startedAt,
      checked: false,
      noConcurrentLocalTavolaModelRunsActive: null,
    },
    outputIsolation: {},
    steps: [],
    secretsScan: { status: "pending" },
    cleanup: {},
    evidenceFiles: [],
    preparation: {},
  };
  const workingTreeDistPath = path.join(ROOT, "dist");
  const workingTreeDistBefore = await directorySha256(workingTreeDistPath);
  results.outputIsolation = {
    workingTreeDistBeforeSha256: workingTreeDistBefore,
  };

  const browserState = { browser: null, context: null, page: null, label: null, version: null };
  let catalogServer = null;
  let engineProcess = null;
  let engineBase = null;
  let engineInfo = null;
  let officialDocument = null;
  let officialCatalogPath = null;
  let historicalDocument = null;
  let historicalCatalogUrl = null;
  let historicalCatalogPath = null;
  let builtHistoryCatalogPath = null;
  let currentCatalogPath = null;
  let historicalEntry = null;
  let currentOfficialEntry = null;
  let builtCatalog = null;
  let tavolaEntry = null;
  let manifest = null;
  const officialPackageId = process.env.TAVOLA_PLATFORM_OFFICIAL_PACKAGE?.trim() || "3d-avatars";
  let lanIp = null;
  let serversClosedFlag = false;
  let engineStatusBefore = "";
  let currentStep = null;
  let campaignA = null;
  let campaignB = null;
  let githubProbe = null;
  let scriptedProvider = null;
  let scriptedConnection = null;

  async function runStep(id, title, fn) {
    const started = Date.now();
    currentStep = { id, title, status: "failed", durationMs: 0, details: {} };
    results.steps.push(currentStep);
    try {
      const details = (await fn()) ?? {};
      const notRun = details.notRun === true;
      const { notRun: _notRun, ...cleanDetails } = details;
      currentStep.status = notRun ? "not_run" : "passed";
      currentStep.details = cleanDetails;
      currentStep.durationMs = Date.now() - started;
      return details;
    } catch (error) {
      currentStep.status = "failed";
      const extraDetails =
        error && typeof error === "object" && error.details && typeof error.details === "object"
          ? error.details
          : {};
      currentStep.details = {
        ...extraDetails,
        error: error instanceof Error ? error.message : String(error),
      };
      currentStep.durationMs = Date.now() - started;
      throw error;
    }
  }

  async function requireHealthy() {
    return waitForHealth(engineBase, 90_000);
  }

  async function engineSourceLine(relativePath, pattern) {
    if (!engineDir) return null;
    const source = await readFile(path.join(engineDir, relativePath), "utf8");
    const index = source.split(/\r?\n/u).findIndex((line) => pattern.test(line));
    return index >= 0 ? index + 1 : null;
  }

  function hasKeyDeep(value, key) {
    if (Array.isArray(value)) return value.some((entry) => hasKeyDeep(entry, key));
    if (value && typeof value === "object") {
      if (Object.prototype.hasOwnProperty.call(value, key)) return true;
      return Object.values(value).some((entry) => hasKeyDeep(entry, key));
    }
    return false;
  }

  function findKeysDeep(value, keys, path = "") {
    const found = [];
    if (Array.isArray(value)) {
      value.forEach((entry, index) => {
        found.push(...findKeysDeep(entry, keys, `${path}[${index}]`));
      });
      return found;
    }
    if (value && typeof value === "object") {
      for (const [key, entry] of Object.entries(value)) {
        const next = path ? `${path}.${key}` : key;
        if (keys.includes(key)) found.push(next);
        found.push(...findKeysDeep(entry, keys, next));
      }
    }
    return found;
  }

  const storedDocumentsDir = path.join(workDir, "data", "storage", "tables", "capability_documents");
  const parseStoredData = (row) => (typeof row?.data === "string" ? JSON.parse(row.data) : row?.data);
  async function readStoredDocument(kind, id) {
    const names = (await readdir(storedDocumentsDir).catch(() => [])).filter((name) =>
      /^[^.].*\.json$/u.test(name),
    );
    for (const name of names) {
      let parsed;
      try {
        parsed = JSON.parse(await readFile(path.join(storedDocumentsDir, name), "utf8"));
      } catch {
        continue;
      }
      const rows = Array.isArray(parsed) ? parsed : [parsed];
      const row = rows.find(
        (entry) => entry?.id === id && entry?.packageId === PACKAGE_ID && entry?.kind === kind,
      );
      if (row) return row;
    }
    return null;
  }

  const HIDDEN_PENDING_CHECK_RESULT_KEYS = [
    "dice",
    "total",
    "band",
    "result",
    "formula",
    "denominator",
    "successAt",
    "costAt",
    "count",
    "sides",
    "probabilities",
  ];
  const HIDDEN_TURN_VIEW_KEYS = [
    "rngKey",
    "want",
    "nextAction",
    "goal",
    "nextMove",
    "consequence",
    "operations",
    "seed",
    "counters",
    "carriedEvents",
    "pressures",
    "pendingMove",
    "causeLog",
    "pressureId",
  ];

  function assertPublicOpeningTurnView(turn, label) {
    const snapshot = turn?.stateAfter;
    assert.ok(snapshot && typeof snapshot === "object", `${label}: public snapshot present`);
    assert.equal(snapshot.schemaVersion, 1, `${label}: public snapshot schema version`);
    assert.equal(snapshot.rulesVersion, 1, `${label}: public snapshot rules version`);
    assert.equal(snapshot.storyPoint, 1, `${label}: public snapshot story point`);
    assert.deepEqual(
      snapshot.npcs?.map((entry) => entry.id),
      ["npc:1", "npc:2", "npc:3"],
      `${label}: public NPC ids`,
    );
    assert.deepEqual(
      snapshot.npcs?.map((entry) => entry.name),
      ["Nerissa Vale", "Bram Ostrin", "Tessa Quill"],
      `${label}: public NPC names`,
    );
    assert.deepEqual(
      snapshot.npcs?.map((entry) => entry.status),
      ["active", "active", "active"],
      `${label}: public NPC statuses`,
    );
    assert.equal(snapshot.quests?.length, 1, `${label}: public quest count`);
    const quest = snapshot.quests?.[0] ?? {};
    assert.equal(quest.id, "quest:1", `${label}: public quest id`);
    assert.equal(quest.kind, "main", `${label}: public quest kind`);
    assert.equal(quest.status, "active", `${label}: public quest status`);
    assert.ok(typeof quest.title === "string" && quest.title.length > 0, `${label}: public quest title`);
    assert.ok(
      typeof quest.objective === "string" && quest.objective.length > 0,
      `${label}: public quest objective`,
    );
    assert.deepEqual(quest.involvedIds, ["npc:1", "npc:2"], `${label}: public quest involved ids`);
    assert.equal(quest.giverId, "npc:1", `${label}: public quest giver`);
    assert.equal(snapshot.facts?.length, 2, `${label}: public fact count`);
    assert.deepEqual(
      snapshot.facts?.map((entry) => entry.id),
      ["fact:1", "fact:2"],
      `${label}: public fact ids`,
    );
    assert.deepEqual(
      snapshot.facts?.map((entry) => entry.status),
      ["active", "active"],
      `${label}: public fact statuses`,
    );
    assert.deepEqual(
      snapshot.scene,
      {
        location: "The Lantern Tide harbor at low moon",
        presentIds: ["npc:1", "npc:2", "npc:3", "player"],
      },
      `${label}: public scene`,
    );
    assert.equal(snapshot.pendingCheck, null, `${label}: opening view has no pending check`);
    assert.equal(Object.hasOwn(snapshot, "pressures"), false, `${label}: public snapshot hides pressures`);
    assert.equal(
      Object.hasOwn(snapshot, "pendingMove"),
      false,
      `${label}: public snapshot hides pendingMove`,
    );
    assert.equal(Object.hasOwn(snapshot, "causeLog"), false, `${label}: public snapshot hides causeLog`);
    assert.deepEqual(
      findKeysDeep(turn, HIDDEN_PENDING_CHECK_RESULT_KEYS),
      [],
      `${label}: client view hides pending check result and mechanic fields`,
    );
    for (const key of HIDDEN_TURN_VIEW_KEYS) {
      assert.equal(hasKeyDeep(turn, key), false, `${label}: client view hides ${key}`);
    }
    assert.equal(
      /pressure:\d+/u.test(JSON.stringify(turn)),
      false,
      `${label}: client view hides pressure ids`,
    );
  }

  async function assertStoredOpeningDocuments(campaignId, turnId, label) {
    const progressId = campaignId.replace("tavola:campaign:", "tavola:progress:");
    let storedTurn = null;
    let storedProgress = null;
    await waitForCondition(
      async () => {
        storedTurn = await readStoredDocument("turn", turnId);
        storedProgress = await readStoredDocument("progress", progressId);
        return Boolean(storedTurn && storedProgress);
      },
      10_000,
      `${label}: stored opening documents were not found on disk.`,
    );
    const turnData = parseStoredData(storedTurn);
    const snapshot = turnData?.stateAfter;
    assert.ok(snapshot && typeof snapshot === "object", `${label}: stored turn stateAfter present`);
    assert.match(snapshot.rngKey ?? "", /^[0-9a-f]{32}$/u, `${label}: stored rngKey is 32 hex characters`);
    assert.deepEqual(
      snapshot.counters,
      { npc: 3, quest: 1, pressure: 3, fact: 2 },
      `${label}: stored counters`,
    );
    assert.equal(snapshot.npcs?.length, 3, `${label}: stored NPC count`);
    for (const npc of snapshot.npcs ?? []) {
      assert.ok(typeof npc.want === "string" && npc.want.length > 0, `${label}: stored ${npc.id} want`);
      assert.ok(
        typeof npc.nextAction === "string" && npc.nextAction.length > 0,
        `${label}: stored ${npc.id} nextAction`,
      );
    }
    assert.equal(snapshot.pressures?.length, 3, `${label}: stored pressure count`);
    for (const pressure of snapshot.pressures ?? []) {
      for (const field of ["goal", "nextMove", "consequence"]) {
        assert.ok(
          typeof pressure[field] === "string" && pressure[field].length > 0,
          `${label}: stored ${pressure.id} ${field}`,
        );
      }
    }
    const progressData = parseStoredData(storedProgress);
    assert.equal(progressData?.headTurnId, turnId, `${label}: stored head turn`);
    const node = (progressData?.nodes ?? []).find((entry) => entry.turnId === turnId);
    assert.ok(node, `${label}: stored Progress node`);
    assert.equal(node.versionKey, snapshot.rngKey, `${label}: stored versionKey equals rngKey`);
    assert.equal(progressData?.inflight, null, `${label}: stored inflight cleared`);
    return { turnData, snapshot, progressData };
  }

  async function createSavedScriptedConnection(displayName) {
    assert.ok(scriptedProvider, "scripted provider is running");
    const connectionResponse = await apiFetch(engineBase, "/api/connections", {
      method: "POST",
      body: {
        name: displayName,
        provider: "custom",
        baseUrl: `${scriptedProvider.baseUrl}/v1`,
        apiKey: scriptedApiKey,
        model: SCRIPTED_MODEL_ID,
        maxContext: 32768,
        treatAsLocalEndpoint: true,
      },
      timeoutMs: 30_000,
    });
    assert.ok(
      connectionResponse.status === 200 || connectionResponse.status === 201,
      `scripted connection create HTTP status: ${connectionResponse.status}`,
    );
    const connectionId = connectionResponse.json?.id;
    assert.ok(typeof connectionId === "string" && connectionId.length > 0, "scripted connection id returned");
    assert.equal(connectionResponse.json?.name, displayName, "scripted connection display name saved");
    return {
      id: connectionId,
      displayName,
      model: SCRIPTED_MODEL_ID,
      host: scriptedProvider.host,
      port: scriptedProvider.port,
      maxContext: 32768,
    };
  }

  async function ensureScriptedProviderAndConnection() {
    if (!scriptedProvider) {
      scriptedProvider = await startScriptedProvider({ delayMs: 10_000 });
    }
    if (!scriptedConnection) {
      scriptedConnection = await createSavedScriptedConnection("Tavola scripted provider");
    }
    return scriptedConnection;
  }

  try {
    const concurrencyAudit = await auditLocalTavolaProcesses();
    results.localConcurrency = {
      runStartTime: startedAt,
      checkedAt: new Date().toISOString(),
      auditMethod: "node process command line check before the run",
      checked: concurrencyAudit.checked,
      activeTavolaProcessCount: concurrencyAudit.count,
      activeRoles: concurrencyAudit.roles,
      noConcurrentLocalTavolaModelRunsActive: concurrencyAudit.checked ? concurrencyAudit.count === 0 : null,
    };
    if (concurrencyAudit.count > 0) {
      throw new Error(
        `Another local Tavola harness, evaluation, or Engine process was active at run start (${concurrencyAudit.count}). Stop it before the platform proof starts.`,
      );
    }
    if (!engineDir) {
      throw new Error(
        "Set TAVOLA_ENGINE_DIR to a built Engine checkout at commit c5a55b0e430a8a80b68fce284edc54a90cfdc7ac.",
      );
    }
    const prepStarted = Date.now();
    if (!existsSync(engineDir)) throw new Error("TAVOLA_ENGINE_DIR does not exist.");
    const serverEntry = path.join(engineDir, "packages", "server", "dist", "index.js");
    const clientEntry = path.join(engineDir, "packages", "client", "dist", "index.html");
    if (!existsSync(serverEntry) || !existsSync(clientEntry)) {
      throw new Error(
        "The Engine checkout is not built. In the Engine directory run: corepack pnpm install --frozen-lockfile; corepack pnpm build",
      );
    }
    const engineCommit = readGitCommit(engineDir);
    if (engineCommit !== PINNED_ENGINE_COMMIT) {
      throw new Error(
        `Engine HEAD is ${engineCommit}; expected pinned commit ${PINNED_ENGINE_COMMIT}. Check out the pinned commit before running test:platform.`,
      );
    }
    engineStatusBefore = readGitStatus(engineDir);

    const engineMetaScript = `const m = await import(${JSON.stringify(
      pathToFileURL(path.join(engineDir, "packages", "shared", "dist", "index.js")).href,
    )}); console.log(JSON.stringify({ version: m.APP_VERSION, capabilityApi: m.supportedCapabilityApi }));`;
    const metaResult = await runCommand(process.execPath, ["--input-type=module", "-e", engineMetaScript], {
      cwd: engineDir,
      env: {
        ...process.env,
        DATA_DIR: path.join(workDir, "meta-data"),
        MARINARA_ENV_FILE: path.join(workDir, "meta-data", ".env"),
      },
      timeoutMs: 30_000,
    });
    if (metaResult.code !== 0)
      throw new Error("Could not read Engine version and Capability API from its built shared package.");
    const engineMeta = JSON.parse(metaResult.stdout.trim().split(/\r?\n/u).pop());
    engineInfo = { version: engineMeta.version, capabilityApi: engineMeta.capabilityApi };
    results.engine = {
      commit: engineCommit,
      version: engineInfo.version,
      capabilityApi: engineInfo.capabilityApi,
      cleanBefore: engineStatusBefore === "",
    };

    const officialResponse = await fetch(OFFICIAL_CATALOG_URL, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(30_000),
    });
    if (!officialResponse.ok) {
      throw new Error(`Official catalog request failed with HTTP ${officialResponse.status}.`);
    }
    const officialText = await officialResponse.text();
    officialDocument = JSON.parse(officialText);
    if (officialDocument.schemaVersion !== 1 || !Array.isArray(officialDocument.packages)) {
      throw new Error("The official catalog does not have the expected shape.");
    }
    officialCatalogPath = path.join(workDir, "official-catalog.json");
    await writeFile(officialCatalogPath, officialText, "utf8");

    historicalCatalogUrl =
      process.env.TAVOLA_PLATFORM_OFFICIAL_HISTORY_CATALOG_URL?.trim() || OFFICIAL_HISTORY_CATALOG_URL;
    if (!/^https:\/\//u.test(historicalCatalogUrl)) {
      throw new Error("TAVOLA_PLATFORM_OFFICIAL_HISTORY_CATALOG_URL must use https://.");
    }
    const historicalResponse = await fetch(historicalCatalogUrl, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(30_000),
    });
    if (!historicalResponse.ok) {
      throw new Error(`Historical official catalog request failed with HTTP ${historicalResponse.status}.`);
    }
    const historicalText = await historicalResponse.text();
    historicalDocument = JSON.parse(historicalText);
    if (historicalDocument.schemaVersion !== 1 || !Array.isArray(historicalDocument.packages)) {
      throw new Error("The historical official catalog does not have the expected shape.");
    }
    historicalCatalogPath = path.join(workDir, "official-history-catalog.json");
    await writeFile(historicalCatalogPath, historicalText, "utf8");
    historicalEntry = historicalDocument.packages.find((entry) => entry?.manifest?.id === officialPackageId);
    currentOfficialEntry = officialDocument.packages.find(
      (entry) => entry?.manifest?.id === officialPackageId,
    );
    if (!historicalEntry || !currentOfficialEntry) {
      throw new Error(
        `Official package ${officialPackageId} is missing from the current or historical catalog.`,
      );
    }
    assert.notEqual(
      historicalEntry.manifest.version,
      currentOfficialEntry.manifest.version,
      "historical catalog entry version differs from current version",
    );
    const oldArtifactResponse = await fetch(historicalEntry.artifact.url, {
      signal: AbortSignal.timeout(60_000),
    });
    if (!oldArtifactResponse.ok) {
      throw new Error(`Historical official artifact request failed with HTTP ${oldArtifactResponse.status}.`);
    }
    const oldArtifactBytes = Buffer.from(await oldArtifactResponse.arrayBuffer());
    const oldArtifactSha = sha256Hex(oldArtifactBytes);
    assert.equal(oldArtifactBytes.length, historicalEntry.artifact.bytes, "historical artifact bytes");
    assert.equal(oldArtifactSha, historicalEntry.artifact.sha256, "historical artifact sha256");

    const historyDistDir = platformBuildDir(workDir, "history");
    const historyBuild = await runCommand(
      process.execPath,
      [
        "scripts/build.mjs",
        "--base-url",
        CATALOG_BASE_URL,
        "--mirror",
        historicalCatalogPath,
        "--out",
        historyDistDir,
      ],
      { cwd: ROOT, timeoutMs: 120_000 },
    );
    if (historyBuild.code !== 0) {
      throw new Error(`Historical mirror build failed: ${historyBuild.stderr.trim().slice(0, 400)}`);
    }
    const historicalCatalogBytes = await readFile(path.join(historyDistDir, "catalog.json"));
    const historicalCatalogBuilt = JSON.parse(historicalCatalogBytes.toString("utf8"));
    builtHistoryCatalogPath = path.join(workDir, "catalog-history.json");
    await writeFile(builtHistoryCatalogPath, historicalCatalogBytes);
    const historicalMirrorEntries = historicalCatalogBuilt.packages.filter(
      (entry) => entry?.manifest?.id !== PACKAGE_ID,
    );
    assert.equal(
      historicalMirrorEntries.length,
      historicalDocument.packages.length,
      "historical mirror entry count",
    );
    for (let index = 0; index < historicalDocument.packages.length; index += 1) {
      assert.deepStrictEqual(
        historicalMirrorEntries[index],
        historicalDocument.packages[index],
        `historical mirror entry ${index}`,
      );
      assert.equal(
        JSON.stringify(historicalMirrorEntries[index]),
        JSON.stringify(historicalDocument.packages[index]),
        `historical mirror entry ${index} JSON bytes`,
      );
    }
    const historicalBuiltEntry = historicalMirrorEntries.find(
      (entry) => entry?.manifest?.id === officialPackageId,
    );
    assert.equal(
      JSON.stringify(historicalBuiltEntry),
      JSON.stringify(historicalEntry),
      "historical package entry byte-equal in built catalog",
    );

    const currentDistDir = platformBuildDir(workDir, "current");
    const buildResult = await runCommand(
      process.execPath,
      [
        "scripts/build.mjs",
        "--base-url",
        CATALOG_BASE_URL,
        "--mirror",
        officialCatalogPath,
        "--out",
        currentDistDir,
      ],
      { cwd: ROOT, timeoutMs: 120_000 },
    );
    if (buildResult.code !== 0) {
      throw new Error(`Tavola build failed: ${buildResult.stderr.trim().slice(0, 400)}`);
    }
    const workingTreeDistAfterBuilds = await directorySha256(workingTreeDistPath);
    assert.equal(
      workingTreeDistAfterBuilds,
      workingTreeDistBefore,
      "platform builds must not change the working tree dist directory",
    );
    results.outputIsolation = {
      ...results.outputIsolation,
      workingTreeDistAfterBuildsSha256: workingTreeDistAfterBuilds,
      workingTreeDistUnchangedByBuilds: true,
    };
    const currentCatalogBytes = await readFile(path.join(currentDistDir, "catalog.json"));
    builtCatalog = JSON.parse(currentCatalogBytes.toString("utf8"));
    currentCatalogPath = path.join(workDir, "catalog-current.json");
    await writeFile(currentCatalogPath, currentCatalogBytes);
    manifest = JSON.parse(await readFile(path.join(currentDistDir, "package", "manifest.json"), "utf8"));
    tavolaEntry = builtCatalog.packages.find((entry) => entry?.manifest?.id === PACKAGE_ID);
    if (!tavolaEntry) throw new Error("The built catalog has no tavola entry.");
    const artifactName = `${manifest.id}-${manifest.version}.zip`;
    const artifactBytes = await readFile(path.join(currentDistDir, artifactName));
    const artifactSha = sha256Hex(artifactBytes);
    assert.equal(tavolaEntry.artifact.url, `${CATALOG_BASE_URL}/${artifactName}`, "catalog artifact URL");
    assert.equal(tavolaEntry.artifact.sha256, artifactSha, "catalog artifact sha256");
    assert.equal(tavolaEntry.artifact.bytes, artifactBytes.length, "catalog artifact byte length");
    results.tavola = {
      id: manifest.id,
      version: manifest.version,
      catalogBaseUrl: CATALOG_BASE_URL,
      catalogUrl: CATALOG_URL,
      artifactUrl: tavolaEntry.artifact.url,
      artifactSha256: artifactSha,
      artifactBytes: artifactBytes.length,
      platformBuiltZipSha256: artifactSha,
      manifestCapabilityApi: manifest.capabilityApi,
    };
    results.officialMirror.packageCount = officialDocument.packages.length;
    results.officialMirror.historicalCatalogUrl = historicalCatalogUrl;
    results.officialMirror.historicalCatalogSha256 = sha256Hex(Buffer.from(historicalText, "utf8"));

    const mirrorSourceEntries = officialDocument.packages;
    const builtMirrorEntries = builtCatalog.packages.filter((entry) => entry?.manifest?.id !== PACKAGE_ID);
    assert.equal(builtMirrorEntries.length, mirrorSourceEntries.length, "mirror entry count");
    for (let index = 0; index < mirrorSourceEntries.length; index += 1) {
      assert.deepStrictEqual(builtMirrorEntries[index], mirrorSourceEntries[index], `mirror entry ${index}`);
      assert.equal(
        JSON.stringify(builtMirrorEntries[index]),
        JSON.stringify(mirrorSourceEntries[index]),
        `mirror entry ${index} JSON bytes`,
      );
    }
    results.officialMirror.entriesUnchanged = true;

    const certs = await generateCertificates(path.join(workDir, "certs"));
    catalogServer = await startCatalogServer({ distDir: currentDistDir, certs, artifactName });
    catalogServer.setCatalogFile(currentCatalogPath);
    lanIp = findLanIPv4();
    if (!lanIp) {
      throw new Error(
        "No private non-loopback IPv4 interface was found, so the same-host non-loopback access check cannot run.",
      );
    }
    const port = await findFreePort();
    engineBase = `http://127.0.0.1:${port}`;
    const env = buildEngineEnv({
      workDir,
      port,
      proxyPort: catalogServer.proxyPort,
      caCert: certs.caCert,
      catalogUrl: CATALOG_URL,
      lanIp,
      modelHost: null,
      credentials,
      providerLocalUrlsEnabled: true,
    });
    const tlsAudit = auditTlsVerificationEnv(env, certs.caCert);
    if (!tlsAudit.ok) {
      throw new Error(`TLS verification environment audit failed: ${tlsAudit.problems.join("; ")}`);
    }
    await mkdir(path.join(workDir, "data"), { recursive: true });
    const engineStarted = Date.now();
    engineProcess = await createEngineProcess({
      engineDir,
      workDir,
      env,
      secrets: redactionSecrets,
    });
    await requireHealthy();
    results.preparation = {
      durationMs: Date.now() - prepStarted,
      engineStartupMs: Date.now() - engineStarted,
      officialCatalogPackages: officialDocument.packages.length,
      officialCatalogSha256: sha256Hex(Buffer.from(officialText, "utf8")),
      historicalCatalogUrl,
      historicalCatalogPackages: historicalDocument.packages.length,
      historicalCatalogSha256: sha256Hex(Buffer.from(historicalText, "utf8")),
      historicalPackage: {
        id: officialPackageId,
        version: historicalEntry.manifest.version,
        artifactUrl: historicalEntry.artifact.url,
        artifactSha256: historicalEntry.artifact.sha256,
        artifactBytes: historicalEntry.artifact.bytes,
        artifactVerified: true,
      },
      mirrorEntriesByteEqual: true,
      testHost: "example.com",
      noProxyEntries: buildNoProxy({ lanIp, modelHost: null }).split(",").length,
      tlsVerification: tlsAudit.ok ? "enabled; test CA trusted with NODE_EXTRA_CA_CERTS" : "failed",
      tlsVerificationAudit: tlsAudit,
      envProxy: "NODE_USE_ENV_PROXY=1 with HTTPS_PROXY to local CONNECT proxy",
    };

    await runStep("catalog", "Catalog lists Tavola and unchanged mirrored entries", async () => {
      const catalogResponse = await apiFetch(engineBase, "/api/capability-packages/catalog", {
        timeoutMs: 30_000,
      });
      assert.equal(catalogResponse.status, 200, `catalog HTTP status: ${catalogResponse.status}`);
      const catalog = catalogResponse.json;
      assert.equal(catalog.provenance?.kind, "custom", "catalog provenance kind");
      assert.equal(catalog.provenance?.url, CATALOG_URL, "catalog provenance URL");
      assert.equal(catalog.packages.length, officialDocument.packages.length + 1, "catalog package count");
      const engineTavola = catalog.packages.find((entry) => entry?.manifest?.id === PACKAGE_ID);
      assert.ok(engineTavola, "tavola entry present in catalog");
      assert.equal(engineTavola.manifest.version, manifest.version, "tavola version");
      assert.equal(engineTavola.artifact.url, tavolaEntry.artifact.url, "tavola artifact URL");
      assert.equal(engineTavola.artifact.sha256, artifactSha, "tavola artifact sha256");
      assert.equal(engineTavola.artifact.bytes, artifactBytes.length, "tavola artifact bytes");
      assert.deepStrictEqual(engineTavola.manifest, manifest, "tavola manifest matches build");
      assert.equal(manifest.capabilityApi.major, 1, "manifest capability API major");
      assert.equal(manifest.capabilityApi.minor, 341, "manifest capability API minor");
      for (const officialEntry of officialDocument.packages) {
        const engineEntry = catalog.packages.find(
          (entry) => entry?.manifest?.id === officialEntry.manifest.id,
        );
        assert.ok(engineEntry, `mirrored entry ${officialEntry.manifest.id} present`);
        assert.deepStrictEqual(
          engineEntry,
          officialEntry,
          `mirrored entry ${officialEntry.manifest.id} unchanged through Engine catalog response`,
        );
      }
      const catalogHits = catalogServer.requestLog.filter(
        (entry) => entry.path === `${CATALOG_BASE_PATH}/catalog.json` && entry.status === 200,
      );
      assert.ok(catalogHits.length > 0, "Engine fetched catalog through the HTTPS server");
      const uniqueRequests = [
        ...new Set(catalogServer.requestLog.map((entry) => `${entry.method} ${entry.path} ${entry.status}`)),
      ];
      return {
        summary: `Catalog returned ${catalog.packages.length} entries: Tavola plus ${officialDocument.packages.length} official mirror entries. Every non-Tavola entry equals the official catalog entry.`,
        catalogUrl: CATALOG_URL,
        provenanceKind: catalog.provenance.kind,
        packageCount: catalog.packages.length,
        officialPackageCount: officialDocument.packages.length,
        tavola: {
          manifestId: engineTavola.manifest.id,
          version: engineTavola.manifest.version,
          artifactUrl: engineTavola.artifact.url,
          artifactSha256: engineTavola.artifact.sha256,
          artifactBytes: engineTavola.artifact.bytes,
          capabilityApi: engineTavola.manifest.capabilityApi,
        },
        mirrorEntriesEqual: true,
        catalogRequestHits: catalogHits.length,
        httpsServerRequests: uniqueRequests,
      };
    });

    await runStep(
      "install",
      "Install Tavola through the Engine API, restart, and confirm activation",
      async () => {
        const install = await apiFetch(engineBase, `/api/capability-packages/${PACKAGE_ID}/install`, {
          method: "POST",
          body: { expectedVersion: manifest.version, expectedArtifactSha256: artifactSha, locale: "en" },
          timeoutMs: 60_000,
        });
        assert.equal(
          install.status,
          200,
          `install HTTP status: ${install.status} ${install.text.slice(0, 200)}`,
        );
        assert.equal(install.json?.id, PACKAGE_ID, "install response id");
        assert.equal(install.json?.version, manifest.version, "install response version");
        assert.equal(install.json?.status, "restart-required", "install status before restart");
        const artifactHits = catalogServer.requestLog.filter(
          (entry) => entry.path === `${CATALOG_BASE_PATH}/${artifactName}` && entry.status === 200,
        );
        assert.ok(artifactHits.length > 0, "Engine downloaded the ZIP from the HTTPS catalog server");

        const restart = await restartEngine(engineBase, engineProcess);
        assert.equal(restart.bootIdChanged, true, "Engine bootId changed after restart");
        delete restart.bootIdBefore;
        delete restart.bootIdAfter;

        const installedResponse = await apiFetch(engineBase, "/api/capability-packages/installed");
        assert.equal(installedResponse.status, 200, "installed list status");
        const installedTavola = installedResponse.json.find((entry) => entry.id === PACKAGE_ID);
        assert.ok(installedTavola, "tavola in installed list");
        assert.equal(installedTavola.status, "active", "installed status");
        assert.equal(installedTavola.readiness, "ready", "installed readiness");
        assert.equal(installedTavola.error, null, "installed error");
        assert.equal(installedTavola.version, manifest.version, "installed version");

        const health = await apiFetch(engineBase, "/api/health");
        assert.equal(health.status, 200, "health status");
        assert.equal(health.json?.capabilityPackages?.status, "ok", "health capability packages status");
        const diagnostic = health.json.capabilityPackages.packages.find((entry) => entry.id === PACKAGE_ID);
        assert.ok(diagnostic, "health diagnostic for tavola");
        assert.equal(diagnostic.status, "active", "health diagnostic status");
        assert.equal(diagnostic.readiness, "ready", "health diagnostic readiness");
        assert.equal(diagnostic.ready, true, "health diagnostic ready");
        assert.equal(diagnostic.hasServer, true, "health diagnostic has server");
        assert.equal(diagnostic.hasClient, true, "health diagnostic has client");

        const clientResponse = await fetch(`${engineBase}/api/capability-packages/${PACKAGE_ID}/client`, {
          signal: AbortSignal.timeout(15_000),
        });
        assert.equal(clientResponse.status, 200, "client bundle status");
        assert.match(clientResponse.headers.get("content-type") ?? "", /text\/javascript/iu);
        const clientBytes = Buffer.from(await clientResponse.arrayBuffer());
        const clientManifest = manifest.files.find((file) => file.path === manifest.entrypoints.client);
        assert.equal(clientBytes.length, clientManifest.bytes, "client bundle byte length");
        assert.equal(sha256Hex(clientBytes), clientManifest.sha256, "client bundle sha256");
        assert.ok(
          clientBytes.toString("utf8").includes("marinara-capability-tavola"),
          "client bundle registers tag",
        );

        const assetPath = manifest.contributions.homeBrowserTab.iconPaths[0];
        const assetResponse = await fetch(
          `${engineBase}/api/capability-packages/${PACKAGE_ID}/assets/${assetPath}`,
          { signal: AbortSignal.timeout(15_000) },
        );
        assert.equal(assetResponse.status, 200, "icon asset status");
        assert.equal(assetResponse.headers.get("content-type"), "image/png", "icon asset content type");
        const assetBytes = Buffer.from(await assetResponse.arrayBuffer());
        const assetManifest = manifest.files.find((file) => file.path === assetPath);
        assert.equal(sha256Hex(assetBytes), assetManifest.sha256, "icon asset sha256");

        const routeResponse = await apiFetch(engineBase, `/api/${PACKAGE_ID}/campaigns`);
        assert.equal(
          routeResponse.status,
          200,
          `Tavola route status after activation: ${routeResponse.status}`,
        );
        assert.deepEqual(routeResponse.json, { campaigns: [] }, "Tavola campaign list initially empty");

        return {
          summary:
            "Install returned restart-required. After the Engine restart, Tavola was active and ready, its server routes answered 200, and the client bundle and icon were served with matching hashes.",
          installStatus: install.json.status,
          restart,
          installed: {
            status: installedTavola.status,
            readiness: installedTavola.readiness,
            version: installedTavola.version,
            error: installedTavola.error,
          },
          health: {
            version: health.json.version,
            commit: health.json.commit,
            capabilityPackagesStatus: health.json.capabilityPackages.status,
            tavola: diagnostic,
          },
          clientBundle: {
            status: clientResponse.status,
            contentType: clientResponse.headers.get("content-type"),
            bytes: clientBytes.length,
            sha256: sha256Hex(clientBytes),
          },
          iconAsset: {
            status: assetResponse.status,
            contentType: assetResponse.headers.get("content-type"),
            bytes: assetBytes.length,
            sha256: sha256Hex(assetBytes),
          },
          routeStatus: routeResponse.status,
          artifactRequestHits: artifactHits.length,
        };
      },
    );

    await runStep("home_ui", "Real browser: Home tab, create two campaigns, edit and save", async () => {
      const launched = await browserProof.launchBrowser(process.env.TAVOLA_PLATFORM_BROWSER_CHANNEL);
      browserState.browser = launched.browser;
      browserState.label = launched.label;
      browserState.version = launched.version;
      browserState.context = await browserState.browser.newContext({
        viewport: { width: 1440, height: 900 },
      });
      browserState.page = await browserState.context.newPage();
      const page = browserState.page;
      const uiStarted = Date.now();
      const element = await browserProof.openHomeAndTavola(page, engineBase);
      const tabMounted = await element.evaluate((node) =>
        Boolean(node.shadowRoot && node.shadowRoot.querySelector(".tavola")),
      );
      assert.equal(tabMounted, true, "Tavola custom element mounted in Home");

      const fieldsA = {
        title: "The Flooded City",
        premise: "A river city wakes under rising water.",
        tone: "tense and hopeful",
        playerName: "Mara",
        playerDescription: "A ferry pilot with a borrowed lantern.",
      };
      const createdA = await browserProof.createCampaignViaUi(page, fieldsA);
      assert.equal(createdA.body.revision, 1, "campaign A revision after create");
      assert.match(createdA.body.campaign.id, /^tavola:campaign:/u);
      campaignA = {
        id: createdA.body.campaign.id,
        title: fieldsA.title,
        premise: fieldsA.premise,
        tone: fieldsA.tone,
        playerName: fieldsA.playerName,
        playerDescription: fieldsA.playerDescription,
        revision: createdA.body.revision,
      };
      await browserProof.backToCampaigns(page);

      const fieldsB = {
        title: "Salt Road",
        premise: "A caravan crosses a white desert with one sealed crate.",
        tone: "wry and dangerous",
        playerName: "Ivo",
        playerDescription: "A cartographer who distrusts maps.",
      };
      const createdB = await browserProof.createCampaignViaUi(page, fieldsB);
      assert.equal(createdB.body.revision, 1, "campaign B revision after create");
      campaignB = {
        id: createdB.body.campaign.id,
        title: fieldsB.title,
        premise: fieldsB.premise,
        tone: fieldsB.tone,
        playerName: fieldsB.playerName,
        playerDescription: fieldsB.playerDescription,
        revision: createdB.body.revision,
      };
      assert.notEqual(campaignA.id, campaignB.id, "campaign ids differ");
      await browserProof.backToCampaigns(page);
      const listTitles = await browserProof.listTitlesViaUi(page);
      assert.ok(listTitles.includes(campaignA.title), "campaign A listed");
      assert.ok(listTitles.includes(campaignB.title), "campaign B listed");

      const screenshotChecks = [];
      const listShot = "platform-tavola-list-wide.png";
      const listSelector = '[data-testid="campaign-list"]';
      const listCheck = await browserProof.captureTavolaScreenshot(
        page,
        path.join(evidenceDir, listShot),
        listSelector,
        { block: "center" },
      );
      screenshotChecks.push({ name: listShot, selector: listSelector, ...listCheck });

      const opened = await browserProof.openCampaignViaUi(page, campaignA.title);
      assert.equal(opened.screen, "setup", "draft campaign opens in Setup");
      assert.match(opened.label, /^Resume setup: /u, "draft row action label");
      const edited = await browserProof.editCampaignViaUi(page, {
        premise: "A river city wakes under rising water and a broken lock.",
        tone: "tense and urgent",
      });
      assert.equal(edited.status, 200, "UI save status");
      assert.equal(edited.body.revision, 2, "revision after UI edit");
      campaignA.premise = "A river city wakes under rising water and a broken lock.";
      campaignA.tone = "tense and urgent";
      campaignA.revision = edited.body.revision;
      const apiCheck = await apiFetch(
        engineBase,
        `/api/tavola/campaigns/${encodeURIComponent(campaignA.id)}`,
      );
      assert.equal(apiCheck.status, 200);
      assert.equal(apiCheck.json.revision, 2, "API revision after UI save");
      assert.equal(apiCheck.json.campaign.premise, campaignA.premise, "API premise after UI save");
      assert.equal(apiCheck.json.campaign.tone, campaignA.tone, "API tone after UI save");

      const detailShot = "platform-tavola-campaign-wide.png";
      const detailSelector = '[data-testid="setup-screen"]';
      const detailCheck = await browserProof.captureTavolaScreenshot(
        page,
        path.join(evidenceDir, detailShot),
        detailSelector,
        {
          block: "center",
          mustBeVisible: ['[data-testid="setup-screen"] .tavola-form'],
        },
      );
      screenshotChecks.push({ name: detailShot, selector: detailSelector, ...detailCheck });
      await page.setViewportSize({ width: 390, height: 844 });
      await delay(400);
      await browserProof.closeMobileSidebar(page);
      const narrowShot = "platform-tavola-390.png";
      const narrowCheck = await browserProof.captureTavolaScreenshot(
        page,
        path.join(evidenceDir, narrowShot),
        detailSelector,
        {
          block: "center",
          mustBeVisible: [`${detailSelector} .tavola-form`],
        },
      );
      screenshotChecks.push({ name: narrowShot, selector: detailSelector, ...narrowCheck });
      await page.setViewportSize({ width: 1440, height: 900 });
      await delay(300);

      return {
        summary: `Home opened the Tavola tab, dismissed the first-run tutorial, the custom element mounted, two campaigns were created through Setup, and an edit saved with revision ${edited.body.revision}. Campaigns list, Setup, and 390px screenshots were captured with visibility assertions.`,
        browser: { label: launched.label, version: launched.version },
        uiOpenMs: Date.now() - uiStarted,
        tabMounted,
        campaigns: [
          { id: campaignA.id, title: campaignA.title, revision: 1 },
          { id: campaignB.id, title: campaignB.title, revision: 1 },
        ],
        listTitles,
        savedEdit: { status: edited.status, revision: edited.body.revision },
        screenshotChecks,
        screenshots: [listShot, detailShot, narrowShot],
      };
    });

    await runStep("revision_conflict", "Stale UI save shows a conflict and keeps newer data", async () => {
      const page = browserState.page;
      assert.ok(page, "browser page is open");
      const apiUpdate = await apiFetch(
        engineBase,
        `/api/tavola/campaigns/${encodeURIComponent(campaignA.id)}`,
        {
          method: "PATCH",
          body: { expectedRevision: campaignA.revision, tone: "API newer tone" },
        },
      );
      assert.equal(apiUpdate.status, 200, `API update status: ${apiUpdate.status}`);
      assert.equal(apiUpdate.json.revision, campaignA.revision + 1, "API bumped revision");
      campaignA.tone = "API newer tone";
      campaignA.revision = apiUpdate.json.revision;
      const stale = await browserProof.saveStaleEditViaUi(page, { title: "Stale edit from the UI" });
      assert.equal(stale.status, 409, "stale UI save returned 409");
      assert.equal(stale.body?.error, "conflict", "conflict error body");
      assert.equal(stale.body?.currentRevision, campaignA.revision, "conflict current revision");
      assert.equal(stale.saveDisabled, true, "save disabled while conflict is shown");
      const shot = "platform-tavola-conflict.png";
      const conflictSelector = '[data-testid="setup-conflict"]';
      const conflictCheck = await browserProof.captureTavolaScreenshot(
        page,
        path.join(evidenceDir, shot),
        conflictSelector,
        { block: "center" },
      );
      await browserProof.reloadLatestViaUi(page);
      const reloadedTitle = await browserProof.waitForFieldValue(page, "Campaign title", campaignA.title);
      const reloadedTone = await browserProof.waitForFieldValue(page, "Tone", "API newer tone");
      const apiAfter = await apiFetch(
        engineBase,
        `/api/tavola/campaigns/${encodeURIComponent(campaignA.id)}`,
      );
      assert.equal(apiAfter.status, 200);
      assert.equal(apiAfter.json.revision, campaignA.revision, "revision unchanged by stale save");
      assert.equal(apiAfter.json.campaign.title, campaignA.title, "newer title intact");
      assert.equal(apiAfter.json.campaign.tone, "API newer tone", "newer tone intact");
      assert.equal(apiAfter.json.campaign.premise, campaignA.premise, "newer premise intact");
      return {
        summary: `A loopback API update bumped campaign A to revision ${apiUpdate.json.revision}. A stale UI save returned ${stale.status}, showed the conflict notice and current revision, disabled Save, and did not overwrite the newer data. Reload latest restored the newer title and tone in Setup.`,
        apiUpdateBumpedTo: campaignA.revision,
        staleUiSaveStatus: stale.status,
        conflictBody: stale.body,
        conflictNoticeVisible: conflictCheck.ok,
        reloadedLatest: { title: reloadedTitle, tone: reloadedTone },
        screenshotChecks: [{ name: shot, selector: conflictSelector, ...conflictCheck }],
        saveDisabled: stale.saveDisabled,
        newerData: {
          revision: apiAfter.json.revision,
          title: apiAfter.json.campaign.title,
          tone: apiAfter.json.campaign.tone,
        },
        screenshots: [shot],
      };
    });

    await runStep(
      "reload_persistence",
      "Reload and Engine restart keep campaigns and revisions",
      async () => {
        const page = browserState.page;
        assert.ok(page, "browser page is open");
        await browserProof.reloadTavola(page);
        const viewAfterReload = await browserProof.waitForTavolaScreen(page);
        assert.equal(viewAfterReload.screen, "setup", "reload restores the campaign Setup view");
        const reloadDetail = {
          title: await browserProof.readFieldValue(page, "Campaign title"),
          tone: await browserProof.readFieldValue(page, "Tone"),
        };
        assert.equal(reloadDetail.title, campaignA.title, "reload title");
        assert.equal(reloadDetail.tone, "API newer tone", "reload tone");
        const reloadShot = "platform-tavola-reload-detail.png";
        const reloadCheck = await browserProof.captureTavolaScreenshot(
          page,
          path.join(evidenceDir, reloadShot),
          '[data-testid="setup-screen"]',
          { block: "center" },
        );
        await browserProof.backToCampaigns(page);
        const titlesAfterReload = await browserProof.listTitlesViaUi(page);
        assert.ok(titlesAfterReload.includes(campaignA.title), "campaign A after reload");
        assert.ok(titlesAfterReload.includes(campaignB.title), "campaign B after reload");
        const listAfterReload = await apiFetch(engineBase, "/api/tavola/campaigns");
        const byId = new Map((listAfterReload.json?.campaigns ?? []).map((entry) => [entry.id, entry]));
        assert.equal(
          byId.get(campaignA.id)?.revision,
          campaignA.revision,
          "campaign A revision after reload",
        );
        assert.equal(
          byId.get(campaignB.id)?.revision,
          campaignB.revision,
          "campaign B revision after reload",
        );

        const restart = await restartEngine(engineBase, engineProcess);
        assert.equal(restart.bootIdChanged, true, "Engine restart changed bootId");
        delete restart.bootIdBefore;
        delete restart.bootIdAfter;
        const listAfterRestart = await apiFetch(engineBase, "/api/tavola/campaigns");
        assert.equal(listAfterRestart.status, 200, "campaign list after Engine restart");
        const afterMap = new Map((listAfterRestart.json?.campaigns ?? []).map((entry) => [entry.id, entry]));
        assert.equal(afterMap.size, 2, "two campaigns after Engine restart");
        assert.equal(
          afterMap.get(campaignA.id)?.revision,
          campaignA.revision,
          "campaign A revision after restart",
        );
        assert.equal(afterMap.get(campaignA.id)?.title, campaignA.title, "campaign A title after restart");
        assert.equal(
          afterMap.get(campaignB.id)?.revision,
          campaignB.revision,
          "campaign B revision after restart",
        );
        assert.equal(afterMap.get(campaignB.id)?.title, campaignB.title, "campaign B title after restart");
        const detailAfterRestart = await apiFetch(
          engineBase,
          `/api/tavola/campaigns/${encodeURIComponent(campaignA.id)}`,
        );
        assert.equal(detailAfterRestart.status, 200);
        assert.equal(detailAfterRestart.json.revision, campaignA.revision, "detail revision after restart");
        assert.equal(detailAfterRestart.json.campaign.tone, "API newer tone", "detail tone after restart");
        assert.equal(
          detailAfterRestart.json.campaign.premise,
          campaignA.premise,
          "detail premise after restart",
        );

        await browserProof.reloadTavola(page);
        await ensureSetupOpen(page, campaignA.title);
        const uiTitleAfterRestart = await browserProof.readFieldValue(page, "Campaign title");
        const uiToneAfterRestart = await browserProof.readFieldValue(page, "Tone");
        assert.equal(uiTitleAfterRestart, campaignA.title, "UI title after restart");
        assert.equal(uiToneAfterRestart, "API newer tone", "UI tone after restart");
        const restartShot = "platform-tavola-restart.png";
        const restartCheck = await browserProof.captureTavolaScreenshot(
          page,
          path.join(evidenceDir, restartShot),
          '[data-testid="setup-screen"]',
          { block: "center" },
        );
        return {
          summary: `A full page reload and an Engine process restart (new bootId) kept both campaigns, their fields, and revisions ${campaignA.revision} and ${campaignB.revision} in the API and in the UI. The reload restored the Setup view.`,
          pageReload: {
            screenShown: viewAfterReload.screen,
            detail: reloadDetail,
            listTitles: titlesAfterReload,
            apiRevisions: {
              [campaignA.id]: campaignA.revision,
              [campaignB.id]: campaignB.revision,
            },
          },
          screenshotChecks: [
            {
              name: reloadShot,
              selector: '[data-testid="setup-screen"]',
              ...reloadCheck,
            },
            {
              name: restartShot,
              selector: '[data-testid="setup-screen"]',
              ...restartCheck,
            },
          ],
          engineRestart: {
            bootIdChanged: restart.bootIdChanged,
            durationMs: restart.durationMs,
            apiCampaignCount: afterMap.size,
            campaignARevision: afterMap.get(campaignA.id)?.revision,
            campaignATitle: afterMap.get(campaignA.id)?.title,
            campaignBRevision: afterMap.get(campaignB.id)?.revision,
            campaignBTitle: afterMap.get(campaignB.id)?.title,
            detailTone: detailAfterRestart.json.campaign.tone,
            uiViewAfterReload: "setup",
            uiTitleAfterRestart,
            uiToneAfterRestart,
          },
          screenshots: [
            ...(viewAfterReload.screen === "setup" ? ["platform-tavola-reload-detail.png"] : []),
            restartShot,
          ],
        };
      },
    );

    await runStep(
      "unauthorized_remote",
      "Same-host non-loopback access check (browser context and unsigned request from this machine's LAN address)",
      async () => {
        assert.ok(lanIp, "non-loopback IPv4 interface available");
        const lanUrl = `http://${lanIp}:${new URL(engineBase).port}`;
        const unsigned = await fetch(`${lanUrl}/api/tavola/campaigns`, {
          headers: { Accept: "application/json" },
          signal: AbortSignal.timeout(15_000),
        });
        const unsignedText = await unsigned.text();
        assert.ok(
          unsigned.status === 401 || unsigned.status === 403,
          `unsigned same-host non-loopback status was ${unsigned.status}`,
        );
        assert.equal(unsignedText.includes("tavola:campaign:"), false, "no campaign id in unsigned body");
        assert.equal(unsignedText.includes(campaignA.title), false, "no campaign title in unsigned body");
        assert.equal(unsignedText.includes(campaignB.title), false, "no campaign title in unsigned body");
        const loopback = await apiFetch(engineBase, "/api/tavola/campaigns");
        assert.equal(loopback.status, 200, "loopback access remains allowed");

        const signed = await browserProof.remoteSignInProof({
          browser: browserState.browser,
          lanUrl,
          username: credentials.username,
          password: credentials.password,
          campaignTitle: campaignA.title,
        });
        assert.equal(signed.status, 200, `signed-in same-host non-loopback status was ${signed.status}`);
        assert.equal(signed.campaignCount, 2, "signed-in same-host non-loopback sees both campaigns");
        assert.equal(signed.hasCampaign, true, "signed-in same-host non-loopback sees campaign A");
        results.remoteAccess = {
          scope:
            "Same-host non-loopback access check from this machine's LAN address. Not a separate remote device.",
          configuration:
            "Basic Auth with random per-run credentials held in memory only; Engine bound to 0.0.0.0; no admin secret; no IP allowlist",
          unsignedRemote: {
            status: unsigned.status,
            wwwAuthenticate: unsigned.headers.has("www-authenticate"),
            error: extractErrorField(unsignedText),
            containsCampaignData: false,
          },
          loopbackStatus: loopback.status,
          signedInRemote: {
            status: signed.status,
            campaignCount: signed.campaignCount,
            hasCampaign: signed.hasCampaign,
          },
          sameHostNonLoopback: true,
          remoteDevice: false,
        };
        return {
          summary: `An unsigned request from this machine's LAN address on the same host (not a separate remote device) returned ${unsigned.status} with no campaign data (loopback returned ${loopback.status}). Signing in through /login in a browser from the same LAN address returned ${signed.status} and both campaigns. Real physical-device model probe through the owner's remote path is pending and not run by this harness.`,
          ...results.remoteAccess,
          realDeviceRemoteModelProbe: results.realDeviceRemoteModelProbe,
        };
      },
    );

    await runStep(
      "mirrored_official_package",
      "Install an older mirrored official package, detect and apply its update, and check downgrade protection",
      async () => {
        assert.ok(historicalEntry && currentOfficialEntry);
        const oldVersion = historicalEntry.manifest.version;
        const newVersion = currentOfficialEntry.manifest.version;
        assert.equal(historicalEntry.manifest.id, officialPackageId);
        assert.equal(currentOfficialEntry.manifest.id, officialPackageId);

        catalogServer.setCatalogFile(builtHistoryCatalogPath);
        const phase1CatalogResponse = await apiFetch(engineBase, "/api/capability-packages/catalog");
        assert.equal(phase1CatalogResponse.status, 200, "historical catalog HTTP status");
        const historicalEngineEntry = phase1CatalogResponse.json?.packages?.find(
          (entry) => entry?.manifest?.id === officialPackageId,
        );
        assert.ok(historicalEngineEntry, "historical official package in engine catalog");
        assert.deepStrictEqual(
          historicalEngineEntry,
          historicalEntry,
          "historical entry unchanged through Engine catalog response",
        );
        assert.equal(historicalEngineEntry.manifest.version, oldVersion, "historical version served");
        assert.equal(
          historicalEngineEntry.artifact.url,
          historicalEntry.artifact.url,
          "historical artifact URL unchanged",
        );
        assert.equal(
          historicalEngineEntry.artifact.sha256,
          historicalEntry.artifact.sha256,
          "historical artifact hash unchanged",
        );
        const installOld = await apiFetch(
          engineBase,
          `/api/capability-packages/${encodeURIComponent(officialPackageId)}/install`,
          {
            method: "POST",
            body: {
              expectedVersion: oldVersion,
              expectedArtifactSha256: historicalEntry.artifact.sha256,
              locale: "en",
            },
            timeoutMs: 90_000,
          },
        );
        assert.equal(
          installOld.status,
          200,
          `old version install HTTP status: ${installOld.status} ${installOld.text.slice(0, 200)}`,
        );
        assert.equal(installOld.json?.id, officialPackageId, "installed old id");
        assert.equal(installOld.json?.version, oldVersion, "installed old version");
        let oldRestarted = false;
        let oldInstalled = installOld.json;
        if (oldInstalled?.status !== "active" || oldInstalled?.readiness !== "ready") {
          await restartEngine(engineBase, engineProcess);
          oldRestarted = true;
          const installedResponse = await apiFetch(engineBase, "/api/capability-packages/installed");
          oldInstalled = installedResponse.json?.find((entry) => entry.id === officialPackageId);
        }
        assert.equal(oldInstalled?.status, "active", "old version active");
        assert.equal(oldInstalled?.readiness, "ready", "old version ready");
        assert.equal(oldInstalled?.version, oldVersion, "old version in installed list");

        catalogServer.setCatalogFile(currentCatalogPath);
        const phase2CatalogResponse = await apiFetch(engineBase, "/api/capability-packages/catalog");
        assert.equal(phase2CatalogResponse.status, 200, "current catalog HTTP status");
        const currentEngineEntry = phase2CatalogResponse.json?.packages?.find(
          (entry) => entry?.manifest?.id === officialPackageId,
        );
        assert.ok(currentEngineEntry, "current official package in engine catalog");
        assert.deepStrictEqual(
          currentEngineEntry,
          currentOfficialEntry,
          "current official entry unchanged through Engine catalog response",
        );
        assert.equal(currentEngineEntry.manifest.version, newVersion, "current version served");

        const pendingResponse = await apiFetch(engineBase, "/api/capability-packages/updates/pending");
        assert.equal(pendingResponse.status, 200, "pending updates HTTP status");
        assert.ok(Array.isArray(pendingResponse.json), "pending updates is an array");
        const pendingUpdate = pendingResponse.json.find((entry) => entry.id === officialPackageId);
        assert.ok(pendingUpdate, "pending update reported for official package");
        assert.equal(pendingUpdate.installedVersion, oldVersion, "pending update installed version");
        assert.equal(pendingUpdate.version, newVersion, "pending update target version");
        assert.equal(
          pendingUpdate.artifactSha256,
          currentOfficialEntry.artifact.sha256,
          "pending update artifact sha256",
        );

        const updateInstall = await apiFetch(
          engineBase,
          `/api/capability-packages/${encodeURIComponent(officialPackageId)}/install`,
          {
            method: "POST",
            body: {
              expectedVersion: newVersion,
              expectedArtifactSha256: currentOfficialEntry.artifact.sha256,
              locale: "en",
            },
            timeoutMs: 90_000,
          },
        );
        assert.equal(
          updateInstall.status,
          200,
          `update install HTTP status: ${updateInstall.status} ${updateInstall.text.slice(0, 200)}`,
        );
        assert.equal(updateInstall.json?.id, officialPackageId, "updated official id");
        assert.equal(updateInstall.json?.version, newVersion, "updated official version");
        let updateRestarted = false;
        let updatedInstalled = updateInstall.json;
        if (updatedInstalled?.status !== "active" || updatedInstalled?.readiness !== "ready") {
          await restartEngine(engineBase, engineProcess);
          updateRestarted = true;
          const installedResponse = await apiFetch(engineBase, "/api/capability-packages/installed");
          updatedInstalled = installedResponse.json?.find((entry) => entry.id === officialPackageId);
        }
        assert.equal(updatedInstalled?.status, "active", "updated package active");
        assert.equal(updatedInstalled?.readiness, "ready", "updated package ready");
        assert.equal(updatedInstalled?.version, newVersion, "updated package version");
        const pendingAfterUpdate = await apiFetch(engineBase, "/api/capability-packages/updates/pending");
        assert.equal(pendingAfterUpdate.status, 200, "pending updates after update HTTP status");
        assert.equal(
          pendingAfterUpdate.json.some((entry) => entry.id === officialPackageId),
          false,
          "updated package no longer listed as pending",
        );

        catalogServer.setCatalogFile(builtHistoryCatalogPath);
        const downgradeCatalogResponse = await apiFetch(engineBase, "/api/capability-packages/catalog");
        assert.equal(downgradeCatalogResponse.status, 200);
        const downgradeEngineEntry = downgradeCatalogResponse.json?.packages?.find(
          (entry) => entry?.manifest?.id === officialPackageId,
        );
        assert.equal(
          downgradeEngineEntry?.manifest?.version,
          oldVersion,
          "older catalog entry is served for the downgrade check",
        );
        const pendingWithOlderCatalog = await apiFetch(
          engineBase,
          "/api/capability-packages/updates/pending",
        );
        assert.equal(pendingWithOlderCatalog.status, 200, "pending updates with older catalog HTTP status");
        const downgradeOffered = pendingWithOlderCatalog.json.some((entry) => entry.id === officialPackageId);
        assert.equal(downgradeOffered, false, "older catalog version is not offered as an update");
        catalogServer.setCatalogFile(currentCatalogPath);

        const packageManagerPath =
          "packages/server/src/services/capability-packages/package-manager.service.ts";
        const downgradeCitations = {
          pendingUpdateFilter: {
            file: packageManagerPath,
            line: await engineSourceLine(
              packageManagerPath,
              /if \(compareCapabilityPackageVersions\(entry\.manifest\.version, installed\.version\) <= 0\) return \[\];/u,
            ),
            rule: "A catalog entry equal to or older than the installed version is not offered as a pending update.",
          },
          downgradeRefusal: {
            file: packageManagerPath,
            line: await engineSourceLine(packageManagerPath, /function assertNotDowngrade\(/u),
            rule: "Install refuses a catalog version older than the installed version.",
          },
          installCall: {
            file: packageManagerPath,
            line: await engineSourceLine(
              packageManagerPath,
              /assertNotDowngrade\(initiallyInstalled, manifest\.version\);/u,
            ),
            rule: "The catalog install path calls the downgrade refusal before downloading an artifact.",
          },
        };
        assert.ok(
          Object.values(downgradeCitations).every((entry) => Number.isInteger(entry.line)),
          "downgrade source citations resolved",
        );

        results.officialMirror.installed = {
          id: officialPackageId,
          version: newVersion,
          previousVersion: oldVersion,
          mode: "install-update",
          sourceUrl: currentOfficialEntry.artifact.url,
          sha256: currentOfficialEntry.artifact.sha256,
        };
        results.officialMirror.updatePathExercised = true;
        results.officialMirror.updatePath = {
          exercised: true,
          id: officialPackageId,
          installedVersion: oldVersion,
          version: newVersion,
          historicalCatalogUrl,
          historicalCatalogSha256: results.preparation.historicalCatalogSha256,
          oldArtifactUrl: historicalEntry.artifact.url,
          oldArtifactSha256: historicalEntry.artifact.sha256,
          oldArtifactBytes: historicalEntry.artifact.bytes,
          newArtifactUrl: currentOfficialEntry.artifact.url,
          newArtifactSha256: currentOfficialEntry.artifact.sha256,
          newArtifactBytes: currentOfficialEntry.artifact.bytes,
          pendingUpdate,
          downgradeOfferedWhenOlderCatalogServed: downgradeOffered,
          downgradeCitations,
        };
        return {
          summary: `${officialPackageId} ${oldVersion} installed from the historical mirrored catalog (entry byte-equal to the source). The served catalog changed to the current mirror without changing MARINARA_AGENT_CATALOG_URL. updates/pending reported ${oldVersion} to ${newVersion}, the install API applied ${newVersion}, and an older catalog entry was not offered as a downgrade.`,
          id: officialPackageId,
          oldVersion,
          newVersion,
          historicalCatalogUrl,
          historicalCatalogEntryEqual: true,
          oldArtifact: {
            url: historicalEntry.artifact.url,
            sha256: historicalEntry.artifact.sha256,
            bytes: historicalEntry.artifact.bytes,
          },
          currentCatalogEntryEqual: true,
          newArtifact: {
            url: currentOfficialEntry.artifact.url,
            sha256: currentOfficialEntry.artifact.sha256,
            bytes: currentOfficialEntry.artifact.bytes,
          },
          installOld: {
            status: installOld.status,
            version: installOld.json.version,
            initialStatus: installOld.json.status,
            finalStatus: oldInstalled.status,
            finalReadiness: oldInstalled.readiness,
            restarted: oldRestarted,
          },
          pendingUpdate,
          updateInstall: {
            status: updateInstall.status,
            version: updateInstall.json.version,
            initialStatus: updateInstall.json.status,
            finalStatus: updatedInstalled.status,
            finalReadiness: updatedInstalled.readiness,
            restarted: updateRestarted,
          },
          pendingAfterUpdateOffersPackage: false,
          downgradeCheck: {
            olderCatalogEntryVersion: downgradeEngineEntry.manifest.version,
            pendingOffersPackage: downgradeOffered,
          },
          downgradeCitations,
        };
      },
    );

    await runStep(
      "uninstall_reinstall",
      "Uninstall removes routes but keeps campaign documents; reinstall restores access",
      async () => {
        const removed = await apiFetch(engineBase, `/api/capability-packages/${PACKAGE_ID}`, {
          method: "DELETE",
        });
        assert.equal(
          removed.status,
          200,
          `uninstall HTTP status: ${removed.status} ${removed.text.slice(0, 200)}`,
        );
        assert.equal(removed.json?.restartRequired, true, "uninstall reports restartRequired");
        const immediateRoute = await apiFetch(engineBase, `/api/${PACKAGE_ID}/campaigns`);
        assert.equal(immediateRoute.status, 404, `route after uninstall was ${immediateRoute.status}`);

        const restart = await restartEngine(engineBase, engineProcess);
        assert.equal(restart.bootIdChanged, true, "restart after uninstall changed bootId");
        delete restart.bootIdBefore;
        delete restart.bootIdAfter;
        const routeAfterRestart = await apiFetch(engineBase, `/api/${PACKAGE_ID}/campaigns`);
        assert.equal(routeAfterRestart.status, 404, "route absent after restart");
        const installedAfterRemove = await apiFetch(engineBase, "/api/capability-packages/installed");
        assert.equal(
          installedAfterRemove.json.some((entry) => entry.id === PACKAGE_ID),
          false,
          "tavola removed from installed list",
        );

        const storageRoot = path.join(workDir, "data", "storage");
        const documentsDir = path.join(storageRoot, "tables", "capability_documents");
        const shardFiles = (await readdir(documentsDir).catch(() => [])).filter((name) =>
          /^[^.].*\.json$/u.test(name),
        );
        assert.ok(shardFiles.length > 0, "capability_documents shard files exist on disk");
        const rows = [];
        for (const name of shardFiles) {
          const shard = JSON.parse(await readFile(path.join(documentsDir, name), "utf8"));
          assert.ok(Array.isArray(shard), `shard ${name} is an array`);
          rows.push(...shard);
        }
        const campaignRows = rows.filter((row) => row.packageId === PACKAGE_ID && row.kind === "campaign");
        assert.equal(campaignRows.length, 2, "two campaign document rows remain");
        const rowsById = new Map(campaignRows.map((row) => [row.id, row]));
        assert.equal(rowsById.get(campaignA.id)?.revision, campaignA.revision, "campaign A row revision");
        assert.equal(rowsById.get(campaignB.id)?.revision, campaignB.revision, "campaign B row revision");
        assert.equal(rowsById.get(campaignA.id)?.name, campaignA.title, "campaign A row name");
        assert.ok(
          rowsById.get(campaignA.id)?.data.includes(campaignA.premise),
          "campaign A document data remains on disk",
        );

        const reinstall = await apiFetch(engineBase, `/api/capability-packages/${PACKAGE_ID}/install`, {
          method: "POST",
          body: { expectedVersion: manifest.version, expectedArtifactSha256: artifactSha, locale: "en" },
          timeoutMs: 60_000,
        });
        assert.equal(reinstall.status, 200, `reinstall HTTP status: ${reinstall.status}`);
        assert.equal(reinstall.json?.status, "restart-required", "reinstall status before restart");
        const restartAgain = await restartEngine(engineBase, engineProcess);
        assert.equal(restartAgain.bootIdChanged, true, "restart after reinstall changed bootId");
        delete restartAgain.bootIdBefore;
        delete restartAgain.bootIdAfter;
        const installedAfterReinstall = await apiFetch(engineBase, "/api/capability-packages/installed");
        const reinstalled = installedAfterReinstall.json.find((entry) => entry.id === PACKAGE_ID);
        assert.equal(reinstalled?.status, "active", "reinstalled active");
        assert.equal(reinstalled?.readiness, "ready", "reinstalled ready");
        const campaignsAfter = await apiFetch(engineBase, `/api/${PACKAGE_ID}/campaigns`);
        assert.equal(campaignsAfter.status, 200, "campaign list after reinstall");
        assert.equal(campaignsAfter.json.campaigns.length, 2, "campaign count after reinstall");
        const restored = new Map(campaignsAfter.json.campaigns.map((entry) => [entry.id, entry]));
        assert.equal(
          restored.get(campaignA.id)?.revision,
          campaignA.revision,
          "campaign A revision restored",
        );
        assert.equal(restored.get(campaignA.id)?.title, campaignA.title, "campaign A title restored");
        assert.equal(
          restored.get(campaignB.id)?.revision,
          campaignB.revision,
          "campaign B revision restored",
        );
        assert.equal(restored.get(campaignB.id)?.title, campaignB.title, "campaign B title restored");
        const detailRestored = await apiFetch(
          engineBase,
          `/api/${PACKAGE_ID}/campaigns/${encodeURIComponent(campaignA.id)}`,
        );
        assert.equal(detailRestored.status, 200);
        assert.equal(detailRestored.json.revision, campaignA.revision, "campaign A detail revision restored");
        assert.equal(detailRestored.json.campaign.premise, campaignA.premise, "campaign A premise restored");

        await browserProof.reloadTavola(browserState.page);
        await ensureSetupOpen(browserState.page, campaignA.title);
        const uiTitle = await browserProof.readFieldValue(browserState.page, "Campaign title");
        const uiPremise = await browserProof.readFieldValue(browserState.page, "Premise");
        assert.equal(uiTitle, campaignA.title, "UI title restored after reinstall");
        assert.equal(uiPremise, campaignA.premise, "UI premise restored after reinstall");
        const restoredShot = "platform-tavola-reinstalled.png";
        const restoredCheck = await browserProof.captureTavolaScreenshot(
          browserState.page,
          path.join(evidenceDir, restoredShot),
          '[data-testid="setup-screen"]',
          { block: "center" },
        );

        return {
          summary:
            "Uninstall returned restartRequired and the Tavola routes returned 404 immediately and after restart. The capability_documents table on disk still held both campaign rows with their revisions and data. Reinstall plus restart restored API and UI access to the same campaigns.",
          screenshotChecks: [
            {
              name: restoredShot,
              selector: '[data-testid="setup-screen"]',
              ...restoredCheck,
            },
          ],
          uninstall: {
            status: removed.status,
            restartRequired: removed.json.restartRequired,
            immediateRouteStatus: immediateRoute.status,
            afterRestartRouteStatus: routeAfterRestart.status,
            removedFromInstalledList: true,
          },
          documentStore: {
            directory: "storage/tables/capability_documents",
            shardFiles: shardFiles.length,
            packageId: PACKAGE_ID,
            kind: "campaign",
            rowCount: campaignRows.length,
            revisions: campaignRows.map((row) => ({ id: row.id, revision: row.revision, name: row.name })),
            campaignDataPresent: true,
          },
          reinstall: {
            status: reinstall.status,
            restartRequired: reinstall.json.restartRequired,
            restarted: true,
            finalStatus: reinstalled.status,
            finalReadiness: reinstalled.readiness,
            apiCampaignCount: campaignsAfter.json.campaigns.length,
            campaignARevision: detailRestored.json.revision,
            campaignAPremise: detailRestored.json.campaign.premise,
            uiRestored: true,
          },
          screenshots: [restoredShot],
        };
      },
    );

    await runStep(
      "m1_upgrade",
      "Install the released M1 0.1.0 artifact, create an M1 campaign, update to the current build, and prove M3 CP1 lazy schema 3 migration",
      async () => {
        const m1Fixture = await resolveM1Fixture({ workDir });
        const releasedZipSha = m1Fixture.sha256;
        const releasedEntry = m1Fixture.entry;
        assert.equal(releasedZipSha, M1_ARTIFACT_SHA256, "pinned M1 artifact sha256");
        assert.equal(m1Fixture.bytes, M1_ARTIFACT_BYTES, "pinned M1 artifact byte count");
        assert.equal(releasedEntry.manifest?.id, PACKAGE_ID, "released manifest id");
        assert.equal(releasedEntry.manifest?.version, "0.1.0", "released manifest version");
        assert.equal(releasedEntry.artifact.sha256, releasedZipSha, "released catalog artifact sha256");
        assert.equal(releasedEntry.artifact.bytes, m1Fixture.bytes, "released catalog artifact bytes");
        assert.notEqual(
          releasedZipSha,
          artifactSha,
          "released artifact differs from the current build artifact",
        );
        const releasedClientFile = releasedEntry.manifest.files?.find(
          (file) => file.path === releasedEntry.manifest.entrypoints?.client,
        );
        const currentClientFile = manifest.files.find((file) => file.path === manifest.entrypoints.client);
        assert.ok(releasedClientFile && currentClientFile, "client bundle entries resolved");
        assert.notEqual(
          releasedClientFile.sha256,
          currentClientFile.sha256,
          "released and current client bundles differ",
        );

        // Earlier steps installed the current build, which is newer than the historical 0.1.0
        // artifact. The Engine refuses to install an older catalog version over a newer installed
        // version, so remove the current package first. Uninstall keeps campaign documents, and
        // this step creates its own M1 campaign.
        const m1Uninstall = await apiFetch(engineBase, `/api/capability-packages/${PACKAGE_ID}`, {
          method: "DELETE",
        });
        assert.equal(
          m1Uninstall.status,
          200,
          `uninstall before the M1 install HTTP status: ${m1Uninstall.status} ${m1Uninstall.text.slice(0, 200)}`,
        );
        assert.equal(
          m1Uninstall.json?.restartRequired,
          true,
          "uninstall before the M1 install reports restartRequired",
        );
        const m1UninstallRestart = await restartEngine(engineBase, engineProcess);
        assert.equal(
          m1UninstallRestart.bootIdChanged,
          true,
          "restart after uninstall before the M1 install changed bootId",
        );
        delete m1UninstallRestart.bootIdBefore;
        delete m1UninstallRestart.bootIdAfter;
        const installedBeforeM1 = await apiFetch(engineBase, "/api/capability-packages/installed");
        assert.equal(
          installedBeforeM1.json.some((entry) => entry.id === PACKAGE_ID),
          false,
          "tavola is absent from the installed list before the historical 0.1.0 install",
        );

        const m1TavolaEntry = {
          ...releasedEntry,
          artifact: { ...releasedEntry.artifact, url: `${CATALOG_BASE_URL}/${artifactName}` },
        };
        const m1Catalog = {
          ...builtCatalog,
          packages: builtCatalog.packages.map((entry) =>
            entry?.manifest?.id === PACKAGE_ID ? m1TavolaEntry : entry,
          ),
        };
        const m1CatalogPath = path.join(workDir, "catalog-m1-upgrade.json");
        await writeFile(m1CatalogPath, jsonPretty(m1Catalog), "utf8");
        catalogServer.setCatalogFile(m1CatalogPath);
        catalogServer.setRoute(TEST_HOSTNAME, `${CATALOG_BASE_PATH}/${artifactName}`, {
          file: m1Fixture.artifactPath,
          contentType: "application/zip",
        });

        const m1CatalogResponse = await apiFetch(engineBase, "/api/capability-packages/catalog", {
          timeoutMs: 30_000,
        });
        assert.equal(m1CatalogResponse.status, 200, "M1 catalog HTTP status");
        const servedM1Entry = m1CatalogResponse.json?.packages?.find(
          (entry) => entry?.manifest?.id === PACKAGE_ID,
        );
        assert.ok(servedM1Entry, "M1 catalog has Tavola");
        assert.deepStrictEqual(servedM1Entry.manifest, releasedEntry.manifest, "M1 manifest equals release");
        assert.equal(servedM1Entry.artifact.sha256, releasedEntry.artifact.sha256, "M1 artifact sha256");
        assert.equal(servedM1Entry.artifact.bytes, releasedEntry.artifact.bytes, "M1 artifact bytes");

        const oldInstallLogStart = catalogServer.requestLog.length;
        const installM1 = await apiFetch(engineBase, `/api/capability-packages/${PACKAGE_ID}/install`, {
          method: "POST",
          body: {
            expectedVersion: releasedEntry.manifest.version,
            expectedArtifactSha256: releasedEntry.artifact.sha256,
            locale: "en",
          },
          timeoutMs: 60_000,
        });
        assert.equal(
          installM1.status,
          200,
          `released 0.1.0 install HTTP status: ${installM1.status} ${installM1.text.slice(0, 200)}`,
        );
        assert.equal(installM1.json?.id, PACKAGE_ID, "released install id");
        assert.equal(installM1.json?.version, releasedEntry.manifest.version, "released install version");
        assert.equal(installM1.json?.status, "restart-required", "released install status");
        const oldArtifactHits = catalogServer.requestLog
          .slice(oldInstallLogStart)
          .filter(
            (entry) =>
              entry.path === `${CATALOG_BASE_PATH}/${artifactName}` &&
              entry.status === 200 &&
              entry.local === true,
          );
        assert.ok(
          oldArtifactHits.some((entry) => entry.bytes === m1Fixture.bytes),
          "Engine downloaded the released 0.1.0 artifact from the local catalog",
        );
        const oldRestart = await restartEngine(engineBase, engineProcess);
        assert.equal(oldRestart.bootIdChanged, true, "restart after released 0.1.0 install changed bootId");
        delete oldRestart.bootIdBefore;
        delete oldRestart.bootIdAfter;
        const installedM1Response = await apiFetch(engineBase, "/api/capability-packages/installed");
        const installedM1 = installedM1Response.json?.find((entry) => entry.id === PACKAGE_ID);
        assert.equal(installedM1?.status, "active", "released 0.1.0 active");
        assert.equal(installedM1?.readiness, "ready", "released 0.1.0 ready");
        assert.equal(
          installedM1?.version,
          releasedEntry.manifest.version,
          "released 0.1.0 installed version",
        );
        const oldClientResponse = await fetch(`${engineBase}/api/capability-packages/${PACKAGE_ID}/client`, {
          signal: AbortSignal.timeout(15_000),
        });
        assert.equal(oldClientResponse.status, 200, "released client bundle status");
        const oldClientBytes = Buffer.from(await oldClientResponse.arrayBuffer());
        assert.equal(
          sha256Hex(oldClientBytes),
          releasedClientFile.sha256,
          "active client bundle matches the released 0.1.0 manifest",
        );
        const oldRouteCheck = await apiFetch(engineBase, `/api/${PACKAGE_ID}/campaigns`);
        assert.equal(oldRouteCheck.status, 200, "released 0.1.0 route status");

        const m1Connection = await ensureScriptedProviderAndConnection();
        const m1Title = "M1 Harbor Bell Campaign";
        const m1Premise = `A harbor town wakes under a quiet bell. ${SCRIPTED_MARKERS.opening}`;
        const m1Fields = {
          title: m1Title,
          premise: m1Premise,
          tone: "calm and observant",
          playerName: "Nell",
          playerDescription: "A harbor clerk with a brass key.",
        };
        const m1Create = await apiFetch(engineBase, "/api/tavola/campaigns", {
          method: "POST",
          body: m1Fields,
        });
        assert.equal(
          m1Create.status,
          201,
          `released 0.1.0 create status: ${m1Create.status} ${m1Create.text.slice(0, 200)}`,
        );
        const m1CampaignId = m1Create.json?.campaign?.id;
        assert.match(m1CampaignId ?? "", /^tavola:campaign:/u, "M1 campaign id");
        assert.equal(m1Create.json?.revision, 1, "M1 campaign create revision");
        assert.equal(m1Create.json?.campaign?.schemaVersion, 1, "released 0.1.0 creates schema version 1");
        const m1CreatedAt = m1Create.json.campaign.createdAt;
        assert.equal(
          m1Create.json.campaign.narratorConnectionId,
          null,
          "M1 campaign starts without Connection",
        );
        const m1SetConnection = await apiFetch(
          engineBase,
          `/api/tavola/campaigns/${encodeURIComponent(m1CampaignId)}`,
          {
            method: "PATCH",
            body: { expectedRevision: 1, narratorConnectionId: m1Connection.id },
          },
        );
        assert.equal(
          m1SetConnection.status,
          200,
          `released 0.1.0 connection PATCH status: ${m1SetConnection.status}`,
        );
        assert.equal(m1SetConnection.json?.revision, 2, "M1 Connection PATCH revision");
        assert.equal(m1SetConnection.json?.campaign?.schemaVersion, 1, "M1 PATCH keeps schema version 1");
        assert.equal(
          m1SetConnection.json?.campaign?.narratorConnectionId,
          m1Connection.id,
          "M1 campaign stores the scripted Connection id",
        );
        const m1InitialRevision = m1SetConnection.json.revision;
        const m1OldRead = await apiFetch(
          engineBase,
          `/api/tavola/campaigns/${encodeURIComponent(m1CampaignId)}`,
        );
        assert.equal(m1OldRead.status, 200, "released 0.1.0 campaign GET");
        assert.equal(m1OldRead.json?.revision, m1InitialRevision, "M1 old detail revision");
        assert.equal(m1OldRead.json?.campaign?.schemaVersion, 1, "M1 old detail schema version");
        assert.equal(m1OldRead.json?.campaign?.createdAt, m1CreatedAt, "M1 old createdAt");

        catalogServer.setCatalogFile(currentCatalogPath);
        catalogServer.setRoute(TEST_HOSTNAME, `${CATALOG_BASE_PATH}/${artifactName}`, {
          file: path.join(currentDistDir, artifactName),
          contentType: "application/zip",
        });
        const currentCatalogResponse = await apiFetch(engineBase, "/api/capability-packages/catalog", {
          timeoutMs: 30_000,
        });
        assert.equal(currentCatalogResponse.status, 200, "current catalog after M1 phase");
        const servedCurrentEntry = currentCatalogResponse.json?.packages?.find(
          (entry) => entry?.manifest?.id === PACKAGE_ID,
        );
        assert.ok(servedCurrentEntry, "current catalog has Tavola");
        assert.deepStrictEqual(
          servedCurrentEntry.manifest,
          manifest,
          "current catalog serves current manifest",
        );
        assert.equal(
          servedCurrentEntry.artifact.sha256,
          artifactSha,
          "current catalog serves current sha256",
        );
        // The served catalog now holds the current build, which is newer than the installed 0.1.0
        // artifact. updates/pending must offer the 0.1.0 to current upgrade and no downgrade.
        const pendingBeforeUpdate = await apiFetch(engineBase, "/api/capability-packages/updates/pending");
        assert.equal(pendingBeforeUpdate.status, 200, "updates/pending HTTP status");
        assert.ok(Array.isArray(pendingBeforeUpdate.json), "updates/pending is an array");
        const pendingTavolaEntries = pendingBeforeUpdate.json.filter((entry) => entry?.id === PACKAGE_ID);
        assert.equal(pendingTavolaEntries.length, 1, "updates/pending lists exactly one tavola entry");
        const pendingTavolaUpdate = pendingTavolaEntries[0];
        assert.equal(
          pendingTavolaUpdate.installedVersion,
          releasedEntry.manifest.version,
          "pending tavola update installed version is the released 0.1.0 version",
        );
        assert.equal(
          pendingTavolaUpdate.version,
          manifest.version,
          "pending tavola update offers the current manifest version",
        );
        assert.equal(
          pendingTavolaUpdate.artifactSha256,
          artifactSha,
          "pending tavola update artifact sha256 matches the current build artifact",
        );
        for (const entry of pendingBeforeUpdate.json) {
          assert.ok(
            compareDottedVersions(entry.version, entry.installedVersion) > 0,
            `pending update for ${entry.id} offers a version newer than the installed version`,
          );
        }
        // The pending list proves the 0.1.0 to current upgrade is offered. Install the tested
        // current artifact directly through the install API to pin the exact artifact bytes under
        // test, then confirm the active client bundle matches the current build manifest.
        const currentInstallLogStart = catalogServer.requestLog.length;
        const updateInstall = await apiFetch(engineBase, `/api/capability-packages/${PACKAGE_ID}/install`, {
          method: "POST",
          body: {
            expectedVersion: manifest.version,
            expectedArtifactSha256: artifactSha,
            locale: "en",
          },
          timeoutMs: 60_000,
        });
        assert.equal(
          updateInstall.status,
          200,
          `current build install HTTP status: ${updateInstall.status} ${updateInstall.text.slice(0, 200)}`,
        );
        assert.equal(updateInstall.json?.id, PACKAGE_ID, "current build install id");
        assert.equal(updateInstall.json?.version, manifest.version, "current build install version");
        assert.equal(updateInstall.json?.status, "restart-required", "current build install status");
        const currentArtifactHits = catalogServer.requestLog
          .slice(currentInstallLogStart)
          .filter(
            (entry) =>
              entry.path === `${CATALOG_BASE_PATH}/${artifactName}` &&
              entry.status === 200 &&
              entry.local === true,
          );
        assert.ok(
          currentArtifactHits.some((entry) => entry.bytes === artifactBytes.length),
          "Engine downloaded the current build artifact after the M1 install",
        );
        const currentRestart = await restartEngine(engineBase, engineProcess);
        assert.equal(
          currentRestart.bootIdChanged,
          true,
          "restart after current build install changed bootId",
        );
        delete currentRestart.bootIdBefore;
        delete currentRestart.bootIdAfter;
        const installedCurrentResponse = await apiFetch(engineBase, "/api/capability-packages/installed");
        const installedCurrent = installedCurrentResponse.json?.find((entry) => entry.id === PACKAGE_ID);
        assert.equal(installedCurrent?.status, "active", "current build active after update");
        assert.equal(installedCurrent?.readiness, "ready", "current build ready after update");
        assert.equal(installedCurrent?.version, manifest.version, "current build installed version");
        const currentClientResponse = await fetch(
          `${engineBase}/api/capability-packages/${PACKAGE_ID}/client`,
          { signal: AbortSignal.timeout(15_000) },
        );
        assert.equal(currentClientResponse.status, 200, "current client bundle status");
        const currentClientBytes = Buffer.from(await currentClientResponse.arrayBuffer());
        assert.equal(
          sha256Hex(currentClientBytes),
          currentClientFile.sha256,
          "active client bundle matches the current build manifest",
        );

        const assertNoSeed = (response, label) => {
          assert.equal(hasKeyDeep(response.json, "seed"), false, `${label}: no seed field`);
          assert.equal(response.text.includes('"seed"'), false, `${label}: no seed text`);
        };
        const readStoredCampaignRecord = (campaignId) => readStoredDocument("campaign", campaignId);

        let lastListResponse = null;
        let lastDetailResponse = null;
        let listReads = 0;
        let detailReads = 0;
        for (let readIndex = 0; readIndex < 3; readIndex += 1) {
          lastListResponse = await apiFetch(engineBase, "/api/tavola/campaigns");
          listReads += 1;
          assert.equal(lastListResponse.status, 200, `list read ${readIndex + 1} status`);
          assertNoSeed(lastListResponse, `list read ${readIndex + 1}`);
          const row = (lastListResponse.json?.campaigns ?? []).find((entry) => entry.id === m1CampaignId);
          assert.ok(row, `M1 campaign row present in list read ${readIndex + 1}`);
          assert.equal(row.state, "draft", `M1 campaign row draft in list read ${readIndex + 1}`);
          assert.equal(row.revision, m1InitialRevision, `list read ${readIndex + 1} keeps revision`);
          assert.equal(row.title, m1Title, `list read ${readIndex + 1} keeps title`);

          lastDetailResponse = await apiFetch(
            engineBase,
            `/api/tavola/campaigns/${encodeURIComponent(m1CampaignId)}`,
          );
          detailReads += 1;
          assert.equal(lastDetailResponse.status, 200, `detail read ${readIndex + 1} status`);
          assertNoSeed(lastDetailResponse, `detail read ${readIndex + 1}`);
          assert.equal(lastDetailResponse.json?.state, "draft", `detail read ${readIndex + 1} state draft`);
          assert.equal(
            lastDetailResponse.json?.revision,
            m1InitialRevision,
            `detail read ${readIndex + 1} keeps revision`,
          );
          assert.equal(lastDetailResponse.json?.headTurn, null, "migrated draft has no head turn");
          assert.equal(lastDetailResponse.json?.progress?.headTurnId ?? null, null, "no head turn id");
          assert.equal(lastDetailResponse.json?.progress?.nodeCount ?? 0, 0, "no progress nodes");
          assert.equal(lastDetailResponse.json?.progress?.inflightJobId ?? null, null, "no inflight job");
          assert.equal(lastDetailResponse.json?.progress?.turnLost ?? null, null, "no turn lost");
          const migrated = lastDetailResponse.json?.campaign;
          assert.ok(migrated, `detail read ${readIndex + 1} campaign view`);
          assert.equal(migrated.id, m1CampaignId, "migrated campaign id");
          assert.equal(migrated.schemaVersion, 3, "migrated campaign schema version 3");
          assert.equal(migrated.title, m1Title, "migrated title");
          assert.equal(migrated.premise, m1Premise, "migrated premise");
          assert.equal(migrated.tone, m1Fields.tone, "migrated tone");
          assert.equal(migrated.playerName, m1Fields.playerName, "migrated player name");
          assert.equal(migrated.playerDescription, m1Fields.playerDescription, "migrated player description");
          assert.equal(migrated.writingDirections, "", "default writingDirections");
          assert.equal(migrated.contentBoundaries, "", "default contentBoundaries");
          assert.equal(migrated.recordsConnectionId, null, "default recordsConnectionId");
          assert.equal(migrated.openingPlan, "", "default openingPlan");
          assert.equal(migrated.narratorConnectionId, m1Connection.id, "migrated narratorConnectionId");
          assert.equal(migrated.createdAt, m1CreatedAt, "migrated createdAt");
          assert.equal(migrated.rulesVersion, 1, "migrated rulesVersion");
          assert.equal(migrated.lifecycle, "ready", "migrated lifecycle");
          assert.deepEqual(migrated.savePoints, [], "migrated savePoints default");
        }
        const storedAfterReads = await readStoredCampaignRecord(m1CampaignId);
        assert.ok(storedAfterReads, "M1 campaign document on disk after reads");
        assert.equal(storedAfterReads.revision, m1InitialRevision, "stored revision unchanged by reads");
        const storedDataAfterReads = parseStoredData(storedAfterReads);
        assert.equal(
          storedDataAfterReads.schemaVersion,
          1,
          "reads do not persist the M3 CP1 schema 3 migration",
        );

        const alternateConnection = await createSavedScriptedConnection("Tavola scripted alternate");
        const firstMutation = await apiFetch(
          engineBase,
          `/api/tavola/campaigns/${encodeURIComponent(m1CampaignId)}`,
          {
            method: "PATCH",
            body: { expectedRevision: m1InitialRevision, narratorConnectionId: alternateConnection.id },
          },
        );
        assert.equal(firstMutation.status, 200, `first mutation HTTP status: ${firstMutation.status}`);
        assert.equal(firstMutation.json?.revision, m1InitialRevision + 1, "first mutation bumps revision");
        assertNoSeed(firstMutation, "first mutation response");
        const mutated = firstMutation.json?.campaign;
        assert.equal(mutated?.schemaVersion, 3, "first mutation returns schema version 3 view");
        assert.equal(mutated?.id, m1CampaignId, "first mutation keeps id");
        assert.equal(mutated?.title, m1Title, "first mutation keeps title");
        assert.equal(mutated?.premise, m1Premise, "first mutation keeps premise");
        assert.equal(mutated?.tone, m1Fields.tone, "first mutation keeps tone");
        assert.equal(mutated?.playerName, m1Fields.playerName, "first mutation keeps player name");
        assert.equal(
          mutated?.playerDescription,
          m1Fields.playerDescription,
          "first mutation keeps player description",
        );
        assert.equal(mutated?.writingDirections, "", "first mutation keeps empty writingDirections");
        assert.equal(mutated?.contentBoundaries, "", "first mutation keeps empty contentBoundaries");
        assert.equal(mutated?.recordsConnectionId, null, "first mutation keeps null recordsConnectionId");
        assert.equal(mutated?.openingPlan, "", "first mutation keeps empty openingPlan");
        assert.equal(mutated?.narratorConnectionId, alternateConnection.id, "first mutation sets Connection");
        assert.equal(mutated?.createdAt, m1CreatedAt, "first mutation keeps createdAt");
        const m1MutatedRevision = firstMutation.json.revision;
        let storedAfterMutation = null;
        await waitForCondition(
          async () => {
            const row = await readStoredCampaignRecord(m1CampaignId);
            if (!row || row.revision !== m1MutatedRevision) return false;
            storedAfterMutation = row;
            return true;
          },
          5_000,
          "The stored M1 campaign row did not persist the first mutation.",
        );
        assert.ok(storedAfterMutation, "M1 campaign document on disk after mutation");
        assert.equal(storedAfterMutation.revision, m1MutatedRevision, "stored revision after mutation");
        const storedDataAfterMutation = parseStoredData(storedAfterMutation);
        assert.equal(storedDataAfterMutation.schemaVersion, 3, "first mutation persists schema version 3");
        assert.match(storedDataAfterMutation.seed ?? "", /^[0-9a-f]{32}$/u, "first mutation persists a seed");
        assert.equal(storedDataAfterMutation.id, m1CampaignId, "persisted id");
        assert.equal(storedDataAfterMutation.createdAt, m1CreatedAt, "persisted createdAt");
        assert.equal(
          storedDataAfterMutation.narratorConnectionId,
          alternateConnection.id,
          "persisted Connection",
        );
        assert.equal(storedDataAfterMutation.lifecycle, "ready", "persisted lifecycle");
        assert.equal(storedDataAfterMutation.rulesVersion, 1, "persisted rulesVersion");

        const m1OpeningRequestId = randomCredential(8, "m1-opening-");
        const m1OpeningStart = await apiFetch(
          engineBase,
          `/api/tavola/campaigns/${encodeURIComponent(m1CampaignId)}/opening`,
          {
            method: "POST",
            body: { requestId: m1OpeningRequestId, expectedHeadRequestId: null },
            timeoutMs: 30_000,
          },
        );
        assert.equal(
          m1OpeningStart.status,
          202,
          `migrated opening start status: ${m1OpeningStart.status} ${m1OpeningStart.text.slice(0, 200)}`,
        );
        const m1JobId = m1OpeningStart.json?.jobId;
        const m1TurnId = m1OpeningStart.json?.turnId;
        assert.ok(typeof m1JobId === "string" && m1JobId.length > 0, "migrated opening job id");
        assert.ok(typeof m1TurnId === "string" && m1TurnId.length > 0, "migrated opening turn id");
        let m1JobView = null;
        const m1Deadline = Date.now() + 30_000;
        while (Date.now() < m1Deadline) {
          const polled = await apiFetch(engineBase, `/api/tavola/jobs/${encodeURIComponent(m1JobId)}`);
          if (polled.status === 200 && ["committed", "failed", "cancelled"].includes(polled.json?.status)) {
            m1JobView = polled.json;
            break;
          }
          await delay(250);
        }
        assert.ok(m1JobView, "migrated opening job reached a terminal state");
        assert.equal(
          m1JobView.status,
          "committed",
          `migrated opening job status: ${m1JobView.status} ${m1JobView.error?.code ?? ""}`.trim(),
        );
        const detailAfterM1Opening = await apiFetch(
          engineBase,
          `/api/tavola/campaigns/${encodeURIComponent(m1CampaignId)}`,
        );
        assert.equal(detailAfterM1Opening.status, 200, "migrated campaign detail after opening");
        assert.equal(detailAfterM1Opening.json?.state, "active", "migrated campaign active after opening");
        assert.equal(
          detailAfterM1Opening.json?.revision,
          m1MutatedRevision,
          "opening commit does not change campaign revision",
        );
        assert.equal(detailAfterM1Opening.json?.progress?.nodeCount, 1, "migrated opening writes one node");
        assert.equal(detailAfterM1Opening.json?.progress?.headTurnId, m1TurnId, "migrated opening head turn");
        assert.equal(detailAfterM1Opening.json?.headTurn?.campaignId, m1CampaignId, "head turn campaign id");
        const m1TurnResponse = await apiFetch(
          engineBase,
          `/api/tavola/campaigns/${encodeURIComponent(m1CampaignId)}/turns/${encodeURIComponent(m1TurnId)}`,
        );
        assert.equal(m1TurnResponse.status, 200, "migrated opening GET turn");
        const m1Turn = m1TurnResponse.json?.turn;
        assert.equal(m1Turn?.id, m1TurnId, "migrated opening turn id");
        assert.equal(m1Turn?.campaignId, m1CampaignId, "migrated opening turn campaign id");
        assert.equal(m1Turn?.parentId, null, "migrated opening is a root turn");
        assert.equal(m1Turn?.kind, "opening", "migrated opening turn kind");
        assert.equal(m1Turn?.storyPoint, 1, "migrated opening story point");
        assertPublicOpeningTurnView(m1Turn, "migrated opening");
        assertPublicOpeningTurnView(detailAfterM1Opening.json?.headTurn, "migrated campaign headTurn");
        await assertStoredOpeningDocuments(m1CampaignId, m1TurnId, "migrated opening");
        const m1OpeningCalls = scriptedProvider.callsForScenario("opening");
        assert.ok(
          m1OpeningCalls.some((call) => call.outcome === "completed"),
          "scripted provider served the migrated opening",
        );

        return {
          summary:
            "The current package was removed first because the Engine refuses to downgrade to the published 0.1.0 artifact. The published 0.1.0 artifact was downloaded from the GitHub Release URL, verified by pinned sha256 and byte count, and installed through the local HTTPS catalog and Engine install API. An M1 campaign and its real saved scripted Connection were created through the 0.1.0 routes. After the served catalog returned the current build, updates/pending offered the 0.1.0 to current upgrade and no downgrade, and the harness installed the tested current artifact through the Engine install API. Reads listed the campaign as draft with the same id and revision and returned schemaVersion 3 defaults with no seed key; the stored document stayed schemaVersion 1. The first Connection-only mutation bumped the revision and persisted schemaVersion 3 with a seed. An opening on the migrated campaign committed one root Turn with the same campaign id.",
          releaseArtifact: {
            version: releasedEntry.manifest.version,
            file: `m1-fixture/${m1Fixture.artifactName}`,
            sha256: releasedZipSha,
            bytes: m1Fixture.bytes,
            clientSha256: releasedClientFile.sha256,
            installedStatus: installedM1.status,
            installedReadiness: installedM1.readiness,
            routeStatus: oldRouteCheck.status,
          },
          preInstallUninstall: {
            status: m1Uninstall.status,
            restartRequired: m1Uninstall.json.restartRequired,
            restartBootIdChanged: true,
            removedFromInstalledList: true,
          },
          m1Campaign: {
            id: m1CampaignId,
            revision: m1InitialRevision,
            createdAt: m1CreatedAt,
            narratorConnectionId: m1Connection.id,
          },
          currentUpdate: {
            version: manifest.version,
            sha256: artifactSha,
            bytes: artifactBytes.length,
            clientSha256: currentClientFile.sha256,
            pendingUpdatesInstalledVersion: pendingTavolaUpdate.installedVersion,
            pendingUpdatesOfferedVersion: pendingTavolaUpdate.version,
            pendingUpdatesOfferedArtifactSha256: pendingTavolaUpdate.artifactSha256,
            installStatus: updateInstall.status,
            installedStatus: installedCurrent.status,
            installedReadiness: installedCurrent.readiness,
          },
          reads: {
            listReads,
            detailReads,
            revision: lastDetailResponse?.json?.revision,
            listState: lastListResponse?.json?.campaigns?.find((entry) => entry.id === m1CampaignId)?.state,
            schemaVersion: lastDetailResponse?.json?.campaign?.schemaVersion,
            defaults: {
              writingDirections: lastDetailResponse?.json?.campaign?.writingDirections,
              contentBoundaries: lastDetailResponse?.json?.campaign?.contentBoundaries,
              recordsConnectionId: lastDetailResponse?.json?.campaign?.recordsConnectionId,
              openingPlan: lastDetailResponse?.json?.campaign?.openingPlan,
            },
            narratorConnectionId: lastDetailResponse?.json?.campaign?.narratorConnectionId,
            createdAt: lastDetailResponse?.json?.campaign?.createdAt,
            seedKeyAbsent: true,
            storedSchemaVersionAfterReads: storedDataAfterReads.schemaVersion,
            storedRevisionAfterReads: storedAfterReads.revision,
          },
          firstMutation: {
            revision: m1MutatedRevision,
            narratorConnectionId: mutated.narratorConnectionId,
            schemaVersion: mutated.schemaVersion,
            fieldsPreserved: true,
            createdAt: mutated.createdAt,
            persistedSchemaVersion: storedDataAfterMutation.schemaVersion,
            seedPersisted32Hex: true,
          },
          opening: {
            campaignId: m1CampaignId,
            jobId: m1JobId,
            turnId: m1TurnId,
            requestId: m1OpeningRequestId,
            jobStatus: m1JobView.status,
            state: detailAfterM1Opening.json.state,
            nodeCount: detailAfterM1Opening.json.progress.nodeCount,
            turnCampaignId: m1Turn.campaignId,
            parentId: m1Turn.parentId,
            kind: m1Turn.kind,
            storyPoint: m1Turn.storyPoint,
            rngKey32Hex: true,
            revisionAfterCommit: detailAfterM1Opening.json.revision,
            providerOpeningCalls: m1OpeningCalls.length,
          },
        };
      },
    );

    await runStep(
      "scripted_opening",
      "Scripted OpenAI-compatible provider: durable opening, reload rejoin, replay, restart, cancel, failure, and screenshots",
      async () => {
        const page = browserState.page;
        assert.ok(page, "browser page is open");
        const element = page.locator("marinara-capability-tavola").first();
        const connection = await ensureScriptedProviderAndConnection();
        const connectionId = connection.id;
        const connectionDisplayName = connection.displayName;

        const screenshotChecks = [];
        const screenshots = [];
        const capture = async (name, selector, options = {}) => {
          const check = await browserProof.captureTavolaScreenshot(
            page,
            path.join(evidenceDir, name),
            selector,
            options,
          );
          screenshotChecks.push({ name, selector, ...check });
          screenshots.push(name);
          return check;
        };
        const setNarrow = async () => {
          await page.setViewportSize({ width: 390, height: 844 });
          await delay(400);
          await browserProof.closeMobileSidebar(page);
        };
        const setWide = async () => {
          await page.setViewportSize({ width: 1440, height: 900 });
          await delay(300);
        };

        await browserProof.reloadTavola(page);
        await browserProof.waitForTavolaScreen(page);
        await browserProof.backToCampaigns(page);
        await browserProof.newCampaignViaUi(page);
        const openingTitle = "The Lantern Tide";
        const openingPremise = `A fogbound harbor wakes beneath a dark lantern tower. ${SCRIPTED_MARKERS.delay}`;
        const openingFields = {
          title: openingTitle,
          premise: openingPremise,
          tone: "tense and hopeful",
          writingDirections: "Keep the pace quick and use the harbor details.",
          playerName: "Mara",
          playerDescription: "A ferry pilot with a brass harbor key and a steady hand.",
          contentBoundaries: "Stormbound harbor mystery.\n\nNo graphic injury.",
        };
        await browserProof.fillSetupFields(page, openingFields);
        const picked = await browserProof.selectConnectionViaUi(page, connectionDisplayName);
        assert.equal(
          picked.connectionText,
          SCRIPTED_MODEL_ID,
          "host picker selected the scripted Connection and shows its model name",
        );

        const setupWide = "platform-tavola-setup-wide.png";
        await capture(setupWide, '[data-testid="setup-screen"]', {
          block: "center",
          mustBeVisible: ['[data-testid="setup-screen"] .tavola-form'],
        });
        await setNarrow();
        const setupNarrow = "platform-tavola-setup-390.png";
        await capture(setupNarrow, '[data-testid="setup-screen"]', {
          block: "center",
          mustBeVisible: ['[data-testid="setup-screen"] .tavola-form'],
        });
        await setWide();

        const providerCallsBeforeStart = scriptedProvider.totalCalls();
        const started = await browserProof.startCampaignViaUi(page);
        const openingCampaignId = started.createBody.campaign.id;
        const revisionAfterCreate = started.createBody.revision;
        const openingJobId = started.openingBody.jobId;
        const openingTurnId = started.openingBody.turnId;
        const openingRequestId = started.openingBody.requestId;
        assert.match(openingCampaignId, /^tavola:campaign:/u, "opening campaign id");
        assert.equal(revisionAfterCreate, 1, "opening campaign revision after create");
        assert.ok(typeof openingJobId === "string" && openingJobId.length > 0, "opening job id");
        assert.ok(typeof openingTurnId === "string" && openingTurnId.length > 0, "opening turn id");
        assert.ok(typeof openingRequestId === "string" && openingRequestId.length > 0, "opening request id");

        const running = element.locator('[data-testid="play-running"]');
        await running.waitFor({ state: "visible", timeout: 15_000 });
        const elapsedLocator = element.locator('[data-testid="play-elapsed"]');
        await elapsedLocator.waitFor({ state: "visible", timeout: 15_000 });
        const elapsedBeforeReload = ((await elapsedLocator.textContent()) ?? "").trim();
        assert.match(elapsedBeforeReload, /^\d+:\d{2}$/u, "play elapsed time is formatted");
        const jobWhileRunning = await apiFetch(
          engineBase,
          `/api/tavola/jobs/${encodeURIComponent(openingJobId)}`,
        );
        assert.equal(jobWhileRunning.status, 200, "opening job view while running");
        assert.equal(jobWhileRunning.json?.status, "running", "opening job running before settings patch");

        const settingsPatch = await apiFetch(
          engineBase,
          `/api/tavola/campaigns/${encodeURIComponent(openingCampaignId)}`,
          {
            method: "PATCH",
            body: {
              expectedRevision: revisionAfterCreate,
              writingDirections: "Keep the pace quick, use the harbor details, and end on a clear hook.",
            },
          },
        );
        assert.equal(settingsPatch.status, 200, `settings PATCH during running: ${settingsPatch.status}`);
        assert.equal(settingsPatch.json?.revision, revisionAfterCreate + 1, "settings PATCH bumped revision");
        assert.equal(
          settingsPatch.json?.campaign?.narratorConnectionId,
          connectionId,
          "settings PATCH kept the Narrator Connection",
        );
        const revisionAfterSettingsPatch = settingsPatch.json.revision;

        await browserProof.reloadTavola(page);
        await browserProof.waitForPlay(page);
        await element.locator('[data-testid="play-running"]').waitFor({ state: "visible", timeout: 15_000 });
        await elapsedLocator.waitFor({ state: "visible", timeout: 15_000 });
        const elapsedAfterReload = ((await elapsedLocator.textContent()) ?? "").trim();
        assert.match(elapsedAfterReload, /^\d+:\d{2}$/u, "play elapsed time after reload");

        const turnLocator = element.locator('[data-testid="play-turn"]');
        await turnLocator.waitFor({ state: "visible", timeout: 40_000 });
        await element.locator('[data-testid="beats"]').waitFor({ state: "visible", timeout: 10_000 });
        const beatTexts = await element.locator('[data-testid="beats"] li').allTextContents();
        assert.ok(beatTexts.length >= 1, "UI shows at least one beat after commit");
        const recapText = ((await element.locator('[data-testid="play-recap"]').textContent()) ?? "").trim();
        assert.ok(recapText.length > 0, "UI shows the recap after commit");
        const noticeTexts = await element.locator('[data-testid="notice"]').allTextContents();
        const recoveredNoticeShown = noticeTexts.some((text) => /invalid optional expression/iu.test(text));
        assert.ok(recoveredNoticeShown, "UI shows the recovered expression notice");

        const detailAfter = await apiFetch(
          engineBase,
          `/api/tavola/campaigns/${encodeURIComponent(openingCampaignId)}`,
        );
        assert.equal(detailAfter.status, 200, "campaign detail after commit");
        assert.equal(detailAfter.json?.state, "active", "campaign active after opening commit");
        assert.equal(
          detailAfter.json?.revision,
          revisionAfterSettingsPatch,
          "opening commit did not change the campaign revision",
        );
        assert.equal(
          detailAfter.json?.campaign?.narratorConnectionId,
          connectionId,
          "campaign kept the scripted Connection",
        );
        assert.equal(detailAfter.json?.progress?.nodeCount, 1, "exactly one Progress node");
        assert.equal(detailAfter.json?.progress?.headTurnId, openingTurnId, "Progress head is the new Turn");
        assert.equal(detailAfter.json?.progress?.inflightJobId, null, "no inflight job after commit");
        assert.equal(detailAfter.json?.progress?.turnLost, null, "no turn-lost notice");
        assert.equal(detailAfter.json?.headTurn?.id, openingTurnId, "head turn id");

        const turnResponse = await apiFetch(
          engineBase,
          `/api/tavola/campaigns/${encodeURIComponent(openingCampaignId)}/turns/${encodeURIComponent(openingTurnId)}`,
        );
        assert.equal(turnResponse.status, 200, "GET head turn");
        const turn = turnResponse.json?.turn;
        assert.equal(turn?.id, openingTurnId, "turn id");
        assert.equal(turn?.kind, "opening", "turn kind");
        assert.equal(turn?.storyPoint, 1, "opening story point");
        assert.equal(turn?.requestId, openingRequestId, "turn request id");
        assert.equal(turn?.model?.modelName, SCRIPTED_MODEL_ID, "turn model name");
        assert.equal(turn?.model?.finishReason, "stop", "turn finish reason");
        assert.equal(turn?.model?.repairAttempted, false, "recoverable defect did not trigger repair");
        assert.ok(
          Array.isArray(turn?.notices) && turn.notices.some((entry) => entry.code === "expression_dropped"),
          "turn notices include the recovered expression defect",
        );
        const snapshot = turn?.stateAfter;
        assertPublicOpeningTurnView(turn, "opening");
        assertPublicOpeningTurnView(detailAfter.json?.headTurn, "opening headTurn");
        const openingStored = await assertStoredOpeningDocuments(openingCampaignId, openingTurnId, "opening");
        const storedOpeningSnapshot = openingStored.snapshot;

        const callsAfterCommit = scriptedProvider.totalCalls();
        assert.equal(callsAfterCommit, providerCallsBeforeStart + 1, "one provider call for the opening");
        const replayBody = { requestId: openingRequestId, expectedHeadRequestId: null };
        const replay = await apiFetch(
          engineBase,
          `/api/tavola/campaigns/${encodeURIComponent(openingCampaignId)}/opening`,
          { method: "POST", body: replayBody },
        );
        assert.equal(replay.status, 200, "replay returns HTTP 200");
        assert.equal(replay.json?.status, "committed", "replay status committed");
        assert.equal(replay.json?.turnId, openingTurnId, "replay returns the same turn id");
        const replayBeforeRestartCallsUnchanged = scriptedProvider.totalCalls() === callsAfterCommit;
        assert.equal(replayBeforeRestartCallsUnchanged, true, "replay made no provider call");

        const restart = await restartEngine(engineBase, engineProcess);
        assert.equal(restart.bootIdChanged, true, "Engine restart after opening changed bootId");
        delete restart.bootIdBefore;
        delete restart.bootIdAfter;
        const replayAfterRestart = await apiFetch(
          engineBase,
          `/api/tavola/campaigns/${encodeURIComponent(openingCampaignId)}/opening`,
          { method: "POST", body: replayBody },
        );
        assert.equal(replayAfterRestart.status, 200, "replay after restart returns HTTP 200");
        assert.equal(replayAfterRestart.json?.status, "committed", "replay after restart status committed");
        assert.equal(replayAfterRestart.json?.turnId, openingTurnId, "replay after restart same turn id");
        const replayAfterRestartCallsUnchanged = scriptedProvider.totalCalls() === callsAfterCommit;
        assert.equal(replayAfterRestartCallsUnchanged, true, "replay after restart made no provider call");
        const detailAfterRestart = await apiFetch(
          engineBase,
          `/api/tavola/campaigns/${encodeURIComponent(openingCampaignId)}`,
        );
        assert.equal(detailAfterRestart.status, 200, "campaign detail after restart");
        assert.equal(detailAfterRestart.json?.state, "active", "campaign active after restart");
        assert.equal(detailAfterRestart.json?.progress?.nodeCount, 1, "one Progress node after restart");
        assert.equal(detailAfterRestart.json?.progress?.headTurnId, openingTurnId, "head after restart");
        assert.equal(detailAfterRestart.json?.revision, revisionAfterSettingsPatch, "revision after restart");

        await browserProof.reloadTavola(page);
        await browserProof.waitForPlay(page);
        await element.locator('[data-testid="play-turn"]').waitFor({ state: "visible", timeout: 40_000 });
        const beatTextsAfterRestart = await element.locator('[data-testid="beats"] li').allTextContents();
        const beatsUnchangedAfterRestart =
          JSON.stringify(beatTextsAfterRestart) === JSON.stringify(beatTexts);
        assert.equal(beatsUnchangedAfterRestart, true, "same beats after restart and reload");

        const playWide = "platform-tavola-play-wide.png";
        await capture(playWide, '[data-testid="play-turn"]', {
          block: "center",
          mustBeVisible: ['[data-testid="beats"]'],
        });
        await setNarrow();
        const playNarrow = "platform-tavola-play-390.png";
        await capture(playNarrow, '[data-testid="beats"]', { block: "center" });
        await setWide();

        await browserProof.backToCampaigns(page);
        const activeRow = element.locator(
          `[data-testid="campaign-row"][data-campaign-id="${openingCampaignId}"]`,
        );
        await activeRow.waitFor({ state: "visible", timeout: 15_000 });
        assert.equal(await activeRow.getAttribute("data-state"), "active", "active row state");
        const activeStateLabel = (
          (await activeRow.locator('[data-testid="campaign-state"]').textContent()) ?? ""
        ).trim();
        assert.equal(activeStateLabel, "Active", "active row label");
        const activeRecap = (
          (await activeRow.locator('[data-testid="campaign-recap"]').textContent()) ?? ""
        ).trim();
        assert.equal(activeRecap, recapText, "campaign row keeps the same recap after restart");
        const campaignsWide = "platform-tavola-campaigns-wide.png";
        await capture(campaignsWide, '[data-testid="campaign-list"]', {
          block: "center",
          mustBeVisible: ['[data-testid="campaign-row"]'],
        });
        await setNarrow();
        const campaignsNarrow = "platform-tavola-campaigns-390.png";
        await capture(campaignsNarrow, '[data-testid="campaign-list"]', { block: "center" });
        await setWide();

        await browserProof.newCampaignViaUi(page);
        const cancelTitle = "Tavola Cancel Proof";
        const cancelPremise = `A stormbound ferry waits at the pier. ${SCRIPTED_MARKERS.delay}`;
        await browserProof.fillSetupFields(page, {
          title: cancelTitle,
          premise: cancelPremise,
          tone: "quiet and tense",
          playerName: "Ivo",
          playerDescription: "A ferry hand with a steady lamp.",
        });
        await browserProof.selectConnectionViaUi(page, connectionDisplayName);
        const cancelStart = await browserProof.startCampaignViaUi(page);
        const cancelCampaignId = cancelStart.createBody.campaign.id;
        const cancelJobId = cancelStart.openingBody.jobId;
        const cancelRequestId = cancelStart.openingBody.requestId;
        const cancelButton = element.locator('[data-testid="play-cancel"]');
        await cancelButton.waitFor({ state: "visible", timeout: 15_000 });
        await cancelButton.click();
        const cancelError = element.locator('[data-testid="play-error"]');
        await cancelError.waitFor({ state: "visible", timeout: 15_000 });
        assert.equal(await cancelError.getAttribute("data-reason"), "cancelled", "cancel error reason");
        const cancelRetryVisible = await element.locator('[data-testid="play-retry"]').isVisible();
        const cancelChangeVisible = await element
          .locator('[data-testid="play-change-connection"]')
          .isVisible();
        assert.equal(cancelRetryVisible, true, "Retry visible after cancel");
        assert.equal(cancelChangeVisible, true, "Change connection visible after cancel");
        await waitForCondition(
          () => scriptedProvider.callsForScenario("delay").some((call) => call.outcome === "aborted"),
          15_000,
          "The scripted provider did not observe the cancelled connection.",
        );
        const delayCallsAfterCancel = scriptedProvider.callsForScenario("delay");
        assert.equal(delayCallsAfterCancel.length, 2, "delay scenario made two calls after cancel");
        assert.equal(
          delayCallsAfterCancel.filter((call) => call.outcome === "aborted").length,
          1,
          "cancelled delayed call disconnected",
        );
        const detailCancel = await apiFetch(
          engineBase,
          `/api/tavola/campaigns/${encodeURIComponent(cancelCampaignId)}`,
        );
        assert.equal(detailCancel.status, 200, "cancel campaign detail");
        assert.equal(detailCancel.json?.state, "draft", "cancelled campaign remains draft");
        assert.equal(detailCancel.json?.headTurn, null, "no Turn after cancel");
        assert.equal(detailCancel.json?.progress?.nodeCount ?? 0, 0, "no Progress nodes after cancel");
        assert.equal(detailCancel.json?.progress?.headTurnId ?? null, null, "no head turn after cancel");
        assert.equal(detailCancel.json?.campaign?.title, cancelTitle, "cancel campaign title kept");
        assert.equal(
          detailCancel.json?.campaign?.narratorConnectionId,
          connectionId,
          "cancel campaign Connection kept",
        );
        await element.locator('[data-testid="play-change-connection"]').click();
        await browserProof.waitForSetup(page);
        assert.equal(
          await browserProof.readFieldValue(page, "Campaign title"),
          cancelTitle,
          "cancel setup title kept",
        );
        assert.equal(
          await browserProof.readFieldValue(page, "Premise"),
          cancelPremise,
          "cancel setup premise kept",
        );
        const cancelConnectionValue = element.locator('[data-testid="setup-connection-value"]');
        await waitForCondition(
          async () => ((await cancelConnectionValue.textContent()) ?? "").trim() === SCRIPTED_MODEL_ID,
          10_000,
          "cancel setup did not show the selected Connection model name",
        );
        const cancelConnectionText = ((await cancelConnectionValue.textContent()) ?? "").trim();
        assert.equal(cancelConnectionText, SCRIPTED_MODEL_ID, "cancel setup Connection kept with model name");
        assert.notEqual(cancelConnectionText, connectionId, "cancel setup hides the raw connection id");

        await browserProof.backToCampaigns(page);
        await browserProof.newCampaignViaUi(page);
        const failTitle = "Tavola Invalid Opening Proof";
        const failPremise = `A quiet harbor morning with a broken lamp. ${SCRIPTED_MARKERS.invalid}`;
        await browserProof.fillSetupFields(page, {
          title: failTitle,
          premise: failPremise,
          tone: "gentle mystery",
          playerName: "Tessa",
          playerDescription: "A dockhand with a lantern.",
        });
        await browserProof.selectConnectionViaUi(page, connectionDisplayName);
        const failStart = await browserProof.startCampaignViaUi(page);
        const failCampaignId = failStart.createBody.campaign.id;
        const failJobId = failStart.openingBody.jobId;
        const failRequestId = failStart.openingBody.requestId;
        const failError = element.locator('[data-testid="play-error"]');
        await failError.waitFor({ state: "visible", timeout: 20_000 });
        assert.equal(await failError.getAttribute("data-reason"), "failed", "failure error reason");
        const failRetryVisible = await element.locator('[data-testid="play-retry"]').isVisible();
        const failChangeVisible = await element.locator('[data-testid="play-change-connection"]').isVisible();
        assert.equal(failRetryVisible, true, "Retry visible after failure");
        assert.equal(failChangeVisible, true, "Change connection visible after failure");
        const invalidCalls = scriptedProvider.callsForScenario("invalid");
        assert.equal(invalidCalls.length, 2, "invalid-then-invalid made two provider calls");
        assert.equal(
          invalidCalls.filter((call) => call.outcome === "completed").length,
          2,
          "both invalid provider calls completed",
        );
        const failedJob = await apiFetch(engineBase, `/api/tavola/jobs/${encodeURIComponent(failJobId)}`);
        assert.equal(failedJob.status, 200, "failed job view");
        assert.equal(failedJob.json?.status, "failed", "failed job status");
        assert.equal(failedJob.json?.error?.code, "format_invalid", "failed job error code");
        const detailFail = await apiFetch(
          engineBase,
          `/api/tavola/campaigns/${encodeURIComponent(failCampaignId)}`,
        );
        assert.equal(detailFail.status, 200, "failure campaign detail");
        assert.equal(detailFail.json?.state, "draft", "failed campaign remains draft");
        assert.equal(detailFail.json?.headTurn, null, "no Turn after failure");
        assert.equal(detailFail.json?.progress?.nodeCount ?? 0, 0, "no Progress nodes after failure");
        assert.equal(detailFail.json?.progress?.headTurnId ?? null, null, "no head turn after failure");
        await element.locator('[data-testid="play-change-connection"]').click();
        await browserProof.waitForSetup(page);
        assert.equal(
          await browserProof.readFieldValue(page, "Campaign title"),
          failTitle,
          "failure setup title kept",
        );
        assert.equal(
          await browserProof.readFieldValue(page, "Premise"),
          failPremise,
          "failure setup premise kept",
        );
        const failConnectionValue = element.locator('[data-testid="setup-connection-value"]');
        await waitForCondition(
          async () => ((await failConnectionValue.textContent()) ?? "").trim() === SCRIPTED_MODEL_ID,
          10_000,
          "failure setup did not show the selected Connection model name",
        );
        const failConnectionText = ((await failConnectionValue.textContent()) ?? "").trim();
        assert.equal(failConnectionText, SCRIPTED_MODEL_ID, "failure setup Connection kept with model name");
        assert.notEqual(failConnectionText, connectionId, "failure setup hides the raw connection id");

        const providerSummary = scriptedProvider.summary();
        assert.equal(providerSummary.totalCalls, 5, "scripted provider total call count");
        assert.equal(providerSummary.byScenario?.opening?.calls, 1, "M1 upgrade opening scenario calls");
        assert.equal(providerSummary.byScenario?.delay?.calls, 2, "delay scenario call count");
        assert.equal(providerSummary.byScenario?.delay?.completed, 1, "delay completed calls");
        assert.equal(providerSummary.byScenario?.delay?.aborted, 1, "delay aborted calls");
        assert.equal(providerSummary.byScenario?.invalid?.calls, 2, "invalid scenario call count");

        return {
          summary:
            "The stock Engine used a real saved Connection to the loopback scripted provider. Setup filled all text fields, the host picker selected the Connection, Start created the campaign and opened the job, the browser reloaded mid-run and rejoined, the commit wrote one Progress node and one opening Turn with NPCs, main quest, three pressures, facts, and scene, and the recovered expression defect appeared as a notice. Replay before and after an Engine restart returned the same Turn with no new provider call. Cancel and failure wrote no Turn and kept the setup. Screenshots covered Campaigns, Setup, and Play at desktop and 390px widths.",
          connection: {
            id: connectionId,
            displayName: connectionDisplayName,
            provider: "custom",
            model: SCRIPTED_MODEL_ID,
            host: scriptedProvider.host,
            port: scriptedProvider.port,
            maxContext: 32768,
          },
          scriptedProvider: providerSummary,
          opening: {
            campaignId: openingCampaignId,
            revisionAfterCreate,
            revisionAfterSettingsPatch,
            revisionAfterCommit: detailAfter.json.revision,
            jobId: openingJobId,
            turnId: openingTurnId,
            requestId: openingRequestId,
            reloadRejoin: {
              elapsedBeforeReload,
              elapsedAfterReload,
              screen: "play",
            },
            nodeCount: detailAfter.json.progress.nodeCount,
            state: detailAfter.json.state,
            storyPoint: turn.storyPoint,
            rngKey32Hex: true,
            npcIds: snapshot.npcs.map((entry) => entry.id),
            questId: snapshot.quests[0].id,
            questKind: snapshot.quests[0].kind,
            questStatus: snapshot.quests[0].status,
            questPressureId: storedOpeningSnapshot.quests[0].pressureId,
            pressureIds: storedOpeningSnapshot.pressures.map((entry) => entry.id),
            cadences: storedOpeningSnapshot.pressures.map((entry) => entry.cadence),
            clock: storedOpeningSnapshot.pressures[0].clock,
            factCount: snapshot.facts.length,
            sceneLocationPresent: true,
            noticeCodes: turn.notices.map((entry) => entry.code),
            model: {
              modelName: turn.model.modelName,
              finishReason: turn.model.finishReason,
              repairAttempted: turn.model.repairAttempted,
            },
            ui: {
              beatsCount: beatTexts.length,
              noticesCount: noticeTexts.length,
              recoveredNoticeShown,
              beatsUnchangedAfterRestart,
            },
          },
          replay: {
            beforeRestart: {
              status: replay.status,
              committed: replay.json.status === "committed",
              sameTurnId: replay.json.turnId === openingTurnId,
              providerCallsUnchanged: replayBeforeRestartCallsUnchanged,
            },
            afterRestart: {
              bootIdChanged: restart.bootIdChanged,
              status: replayAfterRestart.status,
              committed: replayAfterRestart.json.status === "committed",
              sameTurnId: replayAfterRestart.json.turnId === openingTurnId,
              providerCallsUnchanged: replayAfterRestartCallsUnchanged,
              state: detailAfterRestart.json.state,
              nodeCount: detailAfterRestart.json.progress.nodeCount,
            },
            activeRowAfterRestart: {
              state: "active",
              label: activeStateLabel,
              recapSame: activeRecap === recapText,
            },
          },
          cancel: {
            campaignId: cancelCampaignId,
            jobId: cancelJobId,
            requestId: cancelRequestId,
            status: "cancelled",
            providerDelayCalls: delayCallsAfterCancel.length,
            providerAbortedCalls: delayCallsAfterCancel.filter((call) => call.outcome === "aborted").length,
            headTurn: detailCancel.json.headTurn,
            nodeCount: detailCancel.json.progress?.nodeCount ?? 0,
            setupPreserved: true,
            retryVisible: cancelRetryVisible,
            changeConnectionVisible: cancelChangeVisible,
          },
          failure: {
            campaignId: failCampaignId,
            jobId: failJobId,
            requestId: failRequestId,
            status: "failed",
            errorCode: failedJob.json.error.code,
            providerCalls: invalidCalls.length,
            headTurn: detailFail.json.headTurn,
            nodeCount: detailFail.json.progress?.nodeCount ?? 0,
            setupPreserved: true,
            retryVisible: failRetryVisible,
            changeConnectionVisible: failChangeVisible,
          },
          screenshotChecks,
          screenshots,
        };
      },
    );

    const scriptedTurnsResult = await runStep(
      "scripted_turns",
      "Scripted provider: two Acts, correction, GM notes, request identity, restart persistence, and screenshots",
      async () => {
        const page = browserState.page;
        assert.ok(page, "browser page is open");
        const element = page.locator("marinara-capability-tavola").first();
        const connection = await ensureScriptedProviderAndConnection();
        const connectionId = connection.id;
        const connectionDisplayName = connection.displayName;

        const screenshotChecks = [];
        const screenshots = [];
        const capture = async (name, selector, options = {}) => {
          const check = await browserProof.captureTavolaScreenshot(
            page,
            path.join(evidenceDir, name),
            selector,
            options,
          );
          screenshotChecks.push({ name, selector, ...check });
          screenshots.push(name);
          return check;
        };
        const setNarrow = async () => {
          await page.setViewportSize({ width: 390, height: 844 });
          await delay(400);
          await browserProof.closeMobileSidebar(page);
        };
        const setWide = async () => {
          await page.setViewportSize({ width: 1440, height: 900 });
          await delay(300);
        };
        await setWide();

        const pageRequests = [];
        const onPageRequest = (request) => {
          try {
            const url = new URL(request.url());
            if (url.protocol === "http:" || url.protocol === "https:") {
              pageRequests.push({ method: request.method(), path: url.pathname });
            }
          } catch {
            // Ignore non-HTTP requests.
          }
        };
        page.on("request", onPageRequest);
        const turnsPathPattern = /^\/api\/tavola\/campaigns\/[^/]+\/turns$/u;
        const plansPathPattern = /^\/api\/tavola\/campaigns\/[^/]+\/plans$/u;
        const countPageRequests = (method, pattern) =>
          pageRequests.filter((entry) => entry.method === method && pattern.test(entry.path)).length;

        await browserProof.reloadTavola(page);
        await browserProof.waitForTavolaScreen(page);
        await browserProof.backToCampaigns(page);
        await browserProof.newCampaignViaUi(page);

        const campaignTitle = "The Lantern Tower Replay";
        const campaignPremise = `A fogbound harbor wakes beneath a dark lantern tower. ${SCRIPTED_MARKERS.opening}`;
        await browserProof.fillSetupFields(page, {
          title: campaignTitle,
          premise: campaignPremise,
          tone: "tense and hopeful",
          writingDirections: "Keep the harbor details clear and end on a hook.",
          playerName: "Mara",
          playerDescription: "A ferry pilot with a brass harbor key and a steady hand.",
          contentBoundaries: "Stormbound harbor mystery.\n\nNo graphic injury.",
        });
        const picked = await browserProof.selectConnectionViaUi(page, connectionDisplayName);
        assert.equal(picked.connectionText, SCRIPTED_MODEL_ID, "scripted turns Connection model selected");
        const started = await browserProof.startCampaignViaUi(page);
        const campaignId = started.createBody.campaign.id;
        const openingTurnId = started.openingBody.turnId;
        const openingRequestId = started.openingBody.requestId;
        const openingJobId = started.openingBody.jobId;
        assert.match(campaignId, /^tavola:campaign:/u, "scripted turns campaign id");
        assert.ok(
          typeof openingTurnId === "string" && openingTurnId.length > 0,
          "scripted turns opening turn id",
        );
        assert.ok(
          typeof openingRequestId === "string" && openingRequestId.length > 0,
          "scripted turns opening request id",
        );
        await browserProof.waitForPlay(page);
        await element.locator('[data-testid="choice-0"]').waitFor({ state: "visible", timeout: 30_000 });

        const readCampaignDetail = async () => {
          const response = await apiFetch(
            engineBase,
            `/api/tavola/campaigns/${encodeURIComponent(campaignId)}`,
          );
          assert.equal(response.status, 200, `scripted turns detail status: ${response.status}`);
          return response.json;
        };
        const waitForDetail = async (predicate, label, timeoutMs = 25_000) => {
          const deadline = Date.now() + timeoutMs;
          let last = null;
          while (Date.now() < deadline) {
            last = await readCampaignDetail();
            if (predicate(last)) return last;
            await delay(200);
          }
          throw new Error(
            `Campaign detail did not reach ${label}; head ${last?.progress?.headTurnId}, nodes ${last?.progress?.nodeCount}`,
          );
        };
        const readStoredTurn = async (turnId, label) => {
          let row = null;
          await waitForCondition(
            async () => {
              row = await readStoredDocument("turn", turnId);
              return Boolean(row);
            },
            10_000,
            `${label}: stored turn was not found on disk`,
          );
          return parseStoredData(row);
        };
        const readStoredProgress = async (label) => {
          const progressId = campaignId.replace("tavola:campaign:", "tavola:progress:");
          let row = null;
          await waitForCondition(
            async () => {
              row = await readStoredDocument("progress", progressId);
              return Boolean(row);
            },
            10_000,
            `${label}: stored progress was not found on disk`,
          );
          return parseStoredData(row);
        };

        const openingDetail = await waitForDetail(
          (detail) =>
            detail.progress?.headTurnId === openingTurnId &&
            detail.headTurn?.id === openingTurnId &&
            detail.progress?.inflightJobId === null,
          "opening head",
        );
        assert.equal(openingDetail.state, "active", "scripted turns campaign active after opening");
        const openingStored = await readStoredTurn(openingTurnId, "scripted turns opening");
        assert.equal(openingStored.storyPoint, 1, "opening story point");
        assert.deepEqual(openingStored.stateAfter.counters, { npc: 3, quest: 1, pressure: 3, fact: 2 });

        // Act 1: a choice fills the composer and never sends.
        const providerCallsBeforeChoice = scriptedProvider.totalCalls();
        const turnRequestsBeforeChoice = countPageRequests("POST", turnsPathPattern);
        await browserProof.clickChoiceButton(page, 0);
        await delay(600);
        const composerAfterChoice = await browserProof.composerState(page);
        assert.equal(composerAfterChoice.sayChecked, true, "choice filled the Say action type");
        assert.equal(composerAfterChoice.doChecked, false, "choice did not select Do");
        assert.equal(
          composerAfterChoice.text,
          "Ask Nerissa what she saw at the tower.",
          "choice filled the composer text",
        );
        assert.equal(
          scriptedProvider.totalCalls(),
          providerCallsBeforeChoice,
          "choice fill made no provider call",
        );
        assert.equal(
          countPageRequests("POST", turnsPathPattern),
          turnRequestsBeforeChoice,
          "choice fill sent no turn request",
        );
        const detailAfterChoice = await readCampaignDetail();
        assert.equal(detailAfterChoice.progress?.headTurnId, openingTurnId, "choice fill kept the head");
        assert.equal(detailAfterChoice.progress?.nodeCount, 1, "choice fill wrote no node");
        assert.equal(detailAfterChoice.progress?.inflightJobId, null, "choice fill started no job");

        const act1ActionText = `Ask Nerissa what she saw at the tower. ${SCRIPTED_MARKERS.act1}`;
        const act1Ui = await browserProof.sendActViaUi(page, { kind: "say", text: act1ActionText });
        const act1TurnId = act1Ui.body.turnId;
        const act1JobId = act1Ui.body.jobId;
        const act1RequestId = act1Ui.body.requestId;
        assert.equal(act1Ui.requestBody?.requestId, act1RequestId, "Act 1 UI request id");
        assert.equal(
          act1Ui.requestBody?.expectedHeadRequestId,
          openingRequestId,
          "Act 1 expected head is the opening request id",
        );
        assert.deepEqual(
          act1Ui.requestBody?.action,
          { kind: "say", text: act1ActionText },
          "Act 1 UI action payload",
        );
        await browserProof.waitForPlayAction(page, act1ActionText, 40_000);
        await element.locator('[data-testid="beats"]').waitFor({ state: "visible", timeout: 15_000 });
        const act1Detail = await waitForDetail(
          (detail) =>
            detail.progress?.headTurnId === act1TurnId &&
            detail.progress?.headRequestId === act1RequestId &&
            detail.progress?.inflightJobId === null,
          "Act 1 head",
        );
        assert.equal(act1Detail.progress.nodeCount, 2, "Act 1 created the second Progress node");
        assert.equal(act1Detail.headTurn?.kind, "act", "Act 1 head kind");
        assert.equal(act1Detail.headTurn?.storyPoint, 2, "Act 1 head story point");
        assert.deepEqual(act1Detail.headTurn?.action, { kind: "say", text: act1ActionText });

        const act1BeatTexts = await element.locator('[data-testid="beats"] li').allTextContents();
        assert.equal(act1BeatTexts.length, 3, "Act 1 UI beat count");
        for (const beat of SCRIPTED_RESPONSES.act1.beats) {
          assert.ok(
            act1BeatTexts.some((text) => text.includes(beat.text)),
            `Act 1 UI shows beat: ${beat.text}`,
          );
        }
        const act1ActionLine = (
          (await element.locator('[data-testid="turn-action"]').textContent()) ?? ""
        ).trim();
        assert.equal(act1ActionLine, `You say: ${act1ActionText}`, "Act 1 UI action line");
        const act1NoticeTexts = await element.locator('[data-testid="notice"]').allTextContents();
        for (const expectedNotice of [
          "An invalid optional expression was removed.",
          "An unknown optional reference was removed.",
          "An update with an unknown target was rejected.",
        ]) {
          assert.ok(
            act1NoticeTexts.some((text) => text.includes(expectedNotice)),
            `Act 1 UI notice: ${expectedNotice}`,
          );
        }
        assert.equal(
          act1NoticeTexts.some((text) => text.includes("Pressure creation is allowed only")),
          false,
          "Act 1 UI hides the pressure notice",
        );

        const act1TurnResponse = await apiFetch(
          engineBase,
          `/api/tavola/campaigns/${encodeURIComponent(campaignId)}/turns/${encodeURIComponent(act1TurnId)}`,
        );
        assert.equal(act1TurnResponse.status, 200, "Act 1 GET turn status");
        const act1TurnView = act1TurnResponse.json?.turn;
        assert.equal(act1TurnView?.kind, "act");
        assert.equal(act1TurnView?.storyPoint, 2);
        assert.equal(act1TurnView?.parentId, openingTurnId);
        assert.deepEqual(act1TurnView?.action, { kind: "say", text: act1ActionText });

        const act1Stored = await readStoredTurn(act1TurnId, "Act 1");
        const act1Snapshot = act1Stored.stateAfter;
        const openingRngKey = openingStored.stateAfter.rngKey;
        assert.match(act1Snapshot.rngKey ?? "", /^[0-9a-f]{32}$/u, "Act 1 rngKey is 32 hex characters");
        assert.notEqual(act1Snapshot.rngKey, openingRngKey, "Act 1 rngKey differs from the opening key");
        assert.equal(act1Stored.storyPoint, 2, "Act 1 stored story point");
        assert.equal(act1Stored.parentId, openingTurnId, "Act 1 parent is the opening turn");
        assert.equal(act1Stored.kind, "act", "Act 1 stored kind");
        assert.equal(act1Stored.model?.modelName, SCRIPTED_MODEL_ID, "Act 1 model name");
        assert.equal(act1Stored.model?.repairAttempted, false, "Act 1 recoverable mistakes did not repair");
        const progressAfterAct1 = await readStoredProgress("Act 1");
        assert.equal(progressAfterAct1.headTurnId, act1TurnId, "Progress head after Act 1");
        assert.equal(progressAfterAct1.nodes.length, 2, "Progress node count after Act 1");
        const act1Node = progressAfterAct1.nodes.find((node) => node.turnId === act1TurnId);
        assert.ok(act1Node, "Act 1 Progress node");
        assert.equal(act1Node.versionKey, act1Snapshot.rngKey, "Act 1 node versionKey equals rngKey");
        assert.equal(act1Node.parentId, openingTurnId, "Act 1 node parent");
        assert.equal(act1Node.storyPoint, 2, "Act 1 node story point");
        assert.equal(progressAfterAct1.inflight, null, "Progress inflight cleared after Act 1");
        assert.deepEqual(
          act1Snapshot.counters,
          { npc: 4, quest: 2, pressure: 3, fact: 3 },
          "Act 1 counters consume only accepted creates",
        );
        assert.deepEqual(
          act1Snapshot.npcs.map((entry) => entry.id),
          ["npc:1", "npc:2", "npc:3", "npc:4"],
          "Act 1 NPC ids",
        );
        assert.equal(act1Snapshot.npcs[3].name, "Sister Halden", "Act 1 new NPC name");
        assert.equal(
          act1Snapshot.npcs[0].summary,
          "Keeps the harbor log and saw a hooded lantern climb the tower.",
          "Act 1 existing NPC summary updated",
        );
        assert.equal(
          act1Snapshot.npcs[0].nextAction,
          "Hold the lantern at the tower stair.",
          "Act 1 existing NPC nextAction updated",
        );
        assert.equal(act1Snapshot.quests.length, 2, "Act 1 quest count");
        assert.equal(
          act1Snapshot.quests[0].objective,
          "Reach the lantern tower stair and speak with its keeper before dusk.",
          "Act 1 existing quest objective updated",
        );
        assert.equal(act1Snapshot.quests[1].id, "quest:2", "Act 1 new quest id");
        assert.equal(act1Snapshot.quests[1].title, "Inspect the Lock Chain", "Act 1 new quest title");
        assert.equal(act1Snapshot.quests[1].kind, "side", "Act 1 new quest kind");
        assert.equal(act1Snapshot.quests[1].status, "offered", "Act 1 new quest starts offered");
        assert.equal(act1Snapshot.quests[1].giverId, "npc:4", "Act 1 new quest giver resolves new:npc:0");
        assert.deepEqual(
          act1Snapshot.quests[1].involvedIds,
          ["npc:4"],
          "Act 1 new quest involved keeps new:npc:0 and drops the unknown ref",
        );
        assert.equal(act1Snapshot.quests[1].pressureId, "pressure:1", "Act 1 new quest links pressure:1");
        assert.equal(act1Snapshot.facts.length, 3, "Act 1 fact count");
        assert.equal(act1Snapshot.facts[2].id, "fact:3", "Act 1 new fact id");
        assert.equal(
          act1Snapshot.facts[2].text,
          "Sister Halden keeps the spare key to the lantern tower door.",
          "Act 1 new fact text",
        );
        assert.equal(act1Snapshot.facts[2].aboutId, "npc:1", "Act 1 new fact about");
        assert.deepEqual(
          act1Snapshot.pressures.map((entry) => entry.id),
          ["pressure:1", "pressure:2", "pressure:3"],
          "Act 1 rejected pressure create is absent",
        );
        assert.deepEqual(
          act1Snapshot.scene,
          { location: "The Lantern Tower stair", presentIds: ["npc:1", "npc:4", "player"] },
          "Act 1 scene change",
        );
        assert.equal(
          act1Snapshot.npcs.some((entry) => entry.id === "npc:5"),
          false,
          "Act 1 rejected update did not create a record",
        );
        assert.equal(
          act1Snapshot.quests.some((entry) => entry.id === "quest:3"),
          false,
          "Act 1 has no extra quest",
        );
        assert.equal(
          act1Snapshot.facts.some((entry) => entry.id === "fact:4"),
          false,
          "Act 1 has no extra fact",
        );
        const act1NoticeSummary = (act1Stored.notices ?? []).map((entry) => ({
          code: entry.code,
          path: entry.path,
        }));
        for (const expectedNotice of [
          { code: "expression_dropped", path: "beats[0].expression" },
          { code: "optional_ref_dropped", path: "changes.quests[0].involved[1]" },
          { code: "operation_rejected", path: "changes.npcs[2]" },
          { code: "operation_rejected", path: "changes.pressures[0]" },
        ]) {
          assert.ok(
            act1NoticeSummary.some(
              (entry) => entry.code === expectedNotice.code && entry.path === expectedNotice.path,
            ),
            `Act 1 stored notice ${expectedNotice.code}@${expectedNotice.path}`,
          );
        }
        const providerCallsAfterAct1 = scriptedProvider.totalCalls();
        const act1Calls = scriptedProvider.callsForScenario("act1");
        assert.equal(act1Calls.length, 1, "Act 1 made one provider call");
        assert.equal(act1Calls[0].outcome, "completed", "Act 1 provider call completed");

        await capture("platform-m2-play-act1-wide.png", '[data-testid="play-turn"]', {
          block: "center",
          mustBeVisible: ['[data-testid="beats"]'],
        });
        await setNarrow();
        await capture("platform-m2-play-act1-390.png", '[data-testid="beats"]', { block: "center" });
        await setWide();

        // Act 2: Do action with a fact close and a quest status transition.
        const act2ActionText = `Check the lock chain with Sister Halden. ${SCRIPTED_MARKERS.act2}`;
        const act2Ui = await browserProof.sendActViaUi(page, { kind: "do", text: act2ActionText });
        const act2TurnId = act2Ui.body.turnId;
        const act2JobId = act2Ui.body.jobId;
        const act2RequestId = act2Ui.body.requestId;
        assert.equal(act2Ui.requestBody?.requestId, act2RequestId, "Act 2 UI request id");
        assert.equal(act2Ui.requestBody?.expectedHeadRequestId, act1RequestId, "Act 2 expected head");
        assert.deepEqual(act2Ui.requestBody?.action, { kind: "do", text: act2ActionText });
        await browserProof.waitForPlayAction(page, act2ActionText, 40_000);
        await element.locator('[data-testid="beats"]').waitFor({ state: "visible", timeout: 15_000 });
        const act2Detail = await waitForDetail(
          (detail) =>
            detail.progress?.headTurnId === act2TurnId &&
            detail.progress?.headRequestId === act2RequestId &&
            detail.progress?.inflightJobId === null,
          "Act 2 head",
        );
        assert.equal(act2Detail.progress.nodeCount, 3, "Act 2 created the third Progress node");
        assert.equal(act2Detail.headTurn?.kind, "act", "Act 2 head kind");
        assert.equal(act2Detail.headTurn?.storyPoint, 3, "Act 2 head story point");
        const act2BeatTexts = await element.locator('[data-testid="beats"] li').allTextContents();
        assert.equal(act2BeatTexts.length, 2, "Act 2 UI beat count");
        for (const beat of SCRIPTED_RESPONSES.act2.beats) {
          assert.ok(
            act2BeatTexts.some((text) => text.includes(beat.text)),
            `Act 2 UI shows beat: ${beat.text}`,
          );
        }
        const act2ActionLine = (
          (await element.locator('[data-testid="turn-action"]').textContent()) ?? ""
        ).trim();
        assert.equal(act2ActionLine, `You do: ${act2ActionText}`, "Act 2 UI action line");
        assert.equal(await element.locator('[data-testid="notice"]').count(), 0, "Act 2 UI has no notices");
        const act2TurnResponse = await apiFetch(
          engineBase,
          `/api/tavola/campaigns/${encodeURIComponent(campaignId)}/turns/${encodeURIComponent(act2TurnId)}`,
        );
        assert.equal(act2TurnResponse.status, 200, "Act 2 GET turn status");
        const act2TurnView = act2TurnResponse.json?.turn;
        assert.equal(act2TurnView?.kind, "act");
        assert.equal(act2TurnView?.storyPoint, 3);
        assert.equal(act2TurnView?.parentId, act1TurnId);
        assert.deepEqual(act2TurnView?.action, { kind: "do", text: act2ActionText });
        const act2Stored = await readStoredTurn(act2TurnId, "Act 2");
        const act2Snapshot = act2Stored.stateAfter;
        assert.equal(act2Stored.storyPoint, 3, "Act 2 stored story point");
        assert.equal(act2Stored.parentId, act1TurnId, "Act 2 parent is Act 1");
        assert.equal(act2Stored.kind, "act", "Act 2 stored kind");
        assert.equal(act2Stored.model?.modelName, SCRIPTED_MODEL_ID, "Act 2 model name");
        assert.equal(act2Stored.model?.repairAttempted, false, "Act 2 did not repair");
        assert.match(act2Snapshot.rngKey ?? "", /^[0-9a-f]{32}$/u, "Act 2 rngKey is 32 hex");
        assert.notEqual(act2Snapshot.rngKey, act1Snapshot.rngKey, "Act 2 rngKey differs from Act 1");
        const progressAfterAct2 = await readStoredProgress("Act 2");
        assert.equal(progressAfterAct2.headTurnId, act2TurnId, "Progress head after Act 2");
        assert.equal(progressAfterAct2.nodes.length, 3, "Progress node count after Act 2");
        const act2Node = progressAfterAct2.nodes.find((node) => node.turnId === act2TurnId);
        assert.ok(act2Node, "Act 2 Progress node");
        assert.equal(act2Node.versionKey, act2Snapshot.rngKey, "Act 2 node versionKey equals rngKey");
        assert.equal(act2Node.parentId, act1TurnId, "Act 2 node parent");
        assert.equal(act2Node.storyPoint, 3, "Act 2 node story point");
        assert.equal(progressAfterAct2.inflight, null, "Progress inflight cleared after Act 2");
        assert.deepEqual(
          act2Snapshot.counters,
          { npc: 4, quest: 2, pressure: 3, fact: 3 },
          "Act 2 counters unchanged",
        );
        assert.deepEqual(
          act2Snapshot.npcs.map((entry) => entry.id),
          ["npc:1", "npc:2", "npc:3", "npc:4"],
          "Act 2 NPC ids unchanged",
        );
        assert.equal(
          act2Snapshot.quests[0].objective,
          "Reach the lantern tower stair and speak with its keeper before dusk.",
          "Act 2 keeps the Act 1 quest objective",
        );
        assert.equal(act2Snapshot.quests[1].status, "active", "Act 2 moves quest:2 to active");
        assert.equal(act2Snapshot.facts[0].id, "fact:1", "First fact is still fact:1");
        assert.equal(act2Snapshot.facts[0].status, "closed", "Act 2 closes fact:1");
        assert.equal(act2Snapshot.facts[1].status, "active", "Act 2 keeps fact:2 active");
        assert.equal(act2Snapshot.facts[2].status, "active", "Act 2 keeps fact:3 active");
        assert.deepEqual(
          act2Snapshot.scene,
          { location: "The Lantern Tower stair", presentIds: ["npc:1", "npc:4", "player"] },
          "Act 2 keeps the Act 1 scene",
        );
        assert.deepEqual(act2Stored.notices ?? [], [], "Act 2 has no stored notices");
        const act2Calls = scriptedProvider.callsForScenario("act2");
        assert.equal(act2Calls.length, 1, "Act 2 made one provider call");
        assert.equal(act2Calls[0].outcome, "completed", "Act 2 provider call completed");

        await capture("platform-m2-play-act2-wide.png", '[data-testid="play-turn"]', {
          block: "center",
          mustBeVisible: ['[data-testid="beats"]'],
        });
        await setNarrow();
        await capture("platform-m2-play-act2-390.png", '[data-testid="beats"]', { block: "center" });
        await setWide();

        // Campaign People: GM notes stay hidden until the toggle is on, and
        // normal API responses never carry plan, pressure, move, key, counter,
        // or operation fields.
        await browserProof.openCampaignTab(page, "people");
        const plansCallsBeforeShow = countPageRequests("GET", plansPathPattern);
        assert.equal(plansCallsBeforeShow, 0, "plans route not called before GM notes");
        assert.equal(await element.locator('[data-testid="npc-plan"]').count(), 0, "plans hidden by default");
        assert.equal(
          await element.locator('[data-testid="correction-field-npc-1-want"]').count(),
          0,
          "plan field hidden before GM notes",
        );
        const peopleTextBefore = await element.locator('[data-testid="campaign-people"]').innerText();
        assert.equal(
          peopleTextBefore.includes("Find out why the tower light failed."),
          false,
          "want value absent before GM notes",
        );
        assert.equal(
          peopleTextBefore.includes("Keep the tower door sealed until dawn."),
          false,
          "new NPC want absent before GM notes",
        );
        assert.equal(
          await element.locator('[data-testid="gm-notes-toggle"]').getAttribute("aria-pressed"),
          "false",
          "GM notes starts unpressed",
        );

        const hiddenKeys = [
          "want",
          "nextAction",
          "goal",
          "nextMove",
          "consequence",
          "rngKey",
          "seed",
          "operations",
          "counters",
          "pressures",
          "pendingMove",
          "causeLog",
          "pressureId",
        ];
        const hiddenKeyResponses = [
          ["list", await apiFetch(engineBase, "/api/tavola/campaigns")],
          ["detail", await apiFetch(engineBase, `/api/tavola/campaigns/${encodeURIComponent(campaignId)}`)],
          [
            "act1 turn",
            await apiFetch(
              engineBase,
              `/api/tavola/campaigns/${encodeURIComponent(campaignId)}/turns/${encodeURIComponent(act1TurnId)}`,
            ),
          ],
          [
            "act2 turn",
            await apiFetch(
              engineBase,
              `/api/tavola/campaigns/${encodeURIComponent(campaignId)}/turns/${encodeURIComponent(act2TurnId)}`,
            ),
          ],
          ["act1 job", await apiFetch(engineBase, `/api/tavola/jobs/${encodeURIComponent(act1JobId)}`)],
          ["act2 job", await apiFetch(engineBase, `/api/tavola/jobs/${encodeURIComponent(act2JobId)}`)],
        ];
        const hiddenKeyFindings = [];
        for (const [label, response] of hiddenKeyResponses) {
          assert.equal(response.status, 200, `${label} response status: ${response.status}`);
          const found = findKeysDeep(response.json, hiddenKeys);
          assert.deepEqual(found, [], `${label} response has no hidden keys`);
          assert.equal(response.text.includes('"rngKey"'), false, `${label} response text has no rngKey`);
          assert.equal(response.text.includes('"seed"'), false, `${label} response text has no seed`);
          hiddenKeyFindings.push({ label, foundPaths: found });
        }

        const showPlansButton = element.locator('[data-testid="gm-notes-toggle"]');
        await showPlansButton.click();
        await element
          .locator('[data-testid="npc-plan"]')
          .first()
          .waitFor({ state: "visible", timeout: 15_000 });
        assert.equal(
          await showPlansButton.getAttribute("aria-pressed"),
          "true",
          "GM notes is pressed after click",
        );
        assert.equal(((await showPlansButton.textContent()) ?? "").trim(), "Hide GM notes");
        const plansCallsAfterShow = countPageRequests("GET", plansPathPattern);
        assert.equal(plansCallsAfterShow, 1, "GM notes called the plans route once");
        assert.equal(
          await element.locator('[data-testid="correction-field-npc-1-want"]').count(),
          1,
          "plan field appears after GM notes on",
        );
        const npc1PlanText = (
          (await element
            .locator('[data-testid="npc-record"][data-record-id="npc:1"] [data-testid="npc-plan"]')
            .textContent()) ?? ""
        ).trim();
        assert.ok(npc1PlanText.includes("Find out why the tower light failed."), "npc:1 plan shows want");
        assert.ok(
          npc1PlanText.includes("Hold the lantern at the tower stair."),
          "npc:1 plan shows the Act 1 nextAction",
        );
        const npc4PlanText = (
          (await element
            .locator('[data-testid="npc-record"][data-record-id="npc:4"] [data-testid="npc-plan"]')
            .textContent()) ?? ""
        ).trim();
        assert.ok(npc4PlanText.includes("Keep the tower door sealed until dawn."), "npc:4 plan want");
        assert.ok(npc4PlanText.includes("Check the lock chain at the tower foot."), "npc:4 plan nextAction");

        const npc1Details = element.locator('[data-testid="correction-details-npc-1"]');
        await npc1Details.locator("summary").click();
        const summaryField = element.locator('[data-testid="correction-field-npc-1-summary"]');
        await summaryField.waitFor({ state: "visible", timeout: 10_000 });
        const wantField = element.locator('[data-testid="correction-field-npc-1-want"]');
        await wantField.waitFor({ state: "visible", timeout: 10_000 });
        const editedSummary = "Keeps the harbor log, saw the hooded lantern, and now trusts the player.";
        const editedWant = "Protect the harbor ledger until the tower is lit.";
        await summaryField.fill(editedSummary);
        await wantField.fill(editedWant);

        await capture(
          "platform-m2-people-plans-wide.png",
          '[data-testid="npc-record"][data-record-id="npc:1"]',
          {
            block: "start",
            mustBeVisible: ['[data-testid="npc-plan"]', '[data-testid="correction-details-npc-1"]'],
          },
        );
        await setNarrow();
        await capture(
          "platform-m2-people-plans-390.png",
          '[data-testid="npc-record"][data-record-id="npc:1"]',
          {
            block: "start",
            mustBeVisible: ['[data-testid="npc-plan"]', '[data-testid="correction-details-npc-1"]'],
          },
        );
        await setWide();

        // Save the correction through the UI. No model call is allowed.
        const callsBeforeCorrection = scriptedProvider.totalCalls();
        const scenarioCallsBeforeCorrection = {
          opening: scriptedProvider.callsForScenario("opening").length,
          act1: scriptedProvider.callsForScenario("act1").length,
          act2: scriptedProvider.callsForScenario("act2").length,
        };
        const correctionResponsePromise = page.waitForResponse(
          (candidate) => {
            const pathname = new URL(candidate.url()).pathname;
            return (
              candidate.request().method() === "POST" &&
              /^\/api\/tavola\/campaigns\/[^/]+\/corrections$/u.test(pathname)
            );
          },
          { timeout: 30_000 },
        );
        await element.locator('[data-testid="correction-save-npc-1"]').click();
        const correctionResponse = await correctionResponsePromise;
        const correctionBody = await correctionResponse.json();
        const correctionRequestBody = correctionResponse.request().postDataJSON();
        assert.equal(
          correctionResponse.status(),
          200,
          `UI correction status: ${correctionResponse.status()} ${JSON.stringify(correctionBody)}`,
        );
        assert.equal(correctionBody?.status, "committed", "UI correction committed");
        const correctionTurnId = correctionBody.turnId;
        const correctionRequestId = correctionRequestBody?.requestId;
        assert.ok(typeof correctionTurnId === "string" && correctionTurnId.length > 0, "correction turn id");
        assert.ok(
          typeof correctionRequestId === "string" && correctionRequestId.length > 0,
          "correction request id",
        );
        assert.equal(
          correctionRequestBody?.expectedHeadRequestId,
          act2RequestId,
          "correction expected head is Act 2",
        );
        assert.deepEqual(
          correctionRequestBody?.edits,
          [{ kind: "npc", id: "npc:1", changes: { summary: editedSummary, want: editedWant } }],
          "correction payload sends only the two changed fields",
        );
        assert.equal(
          scriptedProvider.totalCalls(),
          callsBeforeCorrection,
          "correction made no provider call",
        );
        assert.equal(
          scriptedProvider.callsForScenario("opening").length,
          scenarioCallsBeforeCorrection.opening,
          "opening calls unchanged",
        );
        assert.equal(
          scriptedProvider.callsForScenario("act1").length,
          scenarioCallsBeforeCorrection.act1,
          "act1 calls unchanged",
        );
        assert.equal(
          scriptedProvider.callsForScenario("act2").length,
          scenarioCallsBeforeCorrection.act2,
          "act2 calls unchanged",
        );
        const correctionDetail = await waitForDetail(
          (detail) =>
            detail.progress?.headTurnId === correctionTurnId &&
            detail.headTurn?.id === correctionTurnId &&
            detail.progress?.headRequestId === correctionRequestId,
          "correction head",
        );
        assert.equal(correctionDetail.progress.nodeCount, 4, "correction added the fourth Progress node");
        assert.equal(correctionDetail.state, "active", "campaign stays active after correction");
        await waitForCondition(
          async () => {
            const card = element.locator('[data-testid="npc-record"][data-record-id="npc:1"]');
            if ((await card.count()) === 0) return false;
            const text = (await card.first().textContent()) ?? "";
            return text.includes(editedSummary);
          },
          10_000,
          "People showed the corrected summary after save",
        );
        const correctionTurnResponse = await apiFetch(
          engineBase,
          `/api/tavola/campaigns/${encodeURIComponent(campaignId)}/turns/${encodeURIComponent(correctionTurnId)}`,
        );
        assert.equal(correctionTurnResponse.status, 200, "correction GET turn status");
        const correctionTurnView = correctionTurnResponse.json?.turn;
        assert.equal(correctionTurnView?.kind, "correction");
        assert.equal(correctionTurnView?.storyPoint, 3);
        assert.equal(correctionTurnView?.model, null, "correction model is null");
        assert.equal(correctionTurnView?.action, null, "correction has no action");
        assert.equal(correctionTurnView?.parentId, act2TurnId);
        assert.deepEqual(correctionTurnView?.beats, []);
        assert.deepEqual(correctionTurnView?.choices, []);
        assert.equal(
          correctionTurnView?.recap,
          act2Stored.response.recap,
          "correction inherits the Act 2 recap",
        );
        assert.deepEqual(correctionTurnView?.correction, {
          edits: [{ kind: "npc", id: "npc:1", fields: ["summary"] }],
        });
        assert.ok(
          (correctionTurnView?.notices ?? []).some((entry) => entry.code === "correction_applied"),
          "correction notice present",
        );
        assert.equal(
          findKeysDeep(correctionTurnView, hiddenKeys).length,
          0,
          "correction turn view hides internal keys",
        );
        const correctionStored = await readStoredTurn(correctionTurnId, "correction");
        const correctionSnapshot = correctionStored.stateAfter;
        assert.equal(correctionStored.kind, "correction", "stored correction kind");
        assert.equal(correctionStored.parentId, act2TurnId, "stored correction parent");
        assert.equal(correctionStored.storyPoint, 3, "stored correction story point");
        assert.equal(correctionStored.model, null, "stored correction model null");
        assert.equal(correctionSnapshot.rngKey, act2Snapshot.rngKey, "correction inherits Act 2 rngKey");
        assert.equal(correctionSnapshot.storyPoint, 3, "correction snapshot story point");
        assert.deepEqual(correctionSnapshot.counters, act2Snapshot.counters, "correction counters unchanged");
        const expectedCorrectionSnapshot = JSON.parse(JSON.stringify(act2Snapshot));
        const expectedNpc1 = expectedCorrectionSnapshot.npcs.find((entry) => entry.id === "npc:1");
        expectedNpc1.summary = editedSummary;
        expectedNpc1.want = editedWant;
        assert.deepEqual(
          correctionSnapshot,
          expectedCorrectionSnapshot,
          "correction snapshot changed only the edited fields",
        );
        const progressAfterCorrection = await readStoredProgress("correction");
        assert.equal(progressAfterCorrection.headTurnId, correctionTurnId, "Progress head after correction");
        assert.equal(progressAfterCorrection.nodes.length, 4, "Progress node count after correction");
        const correctionNode = progressAfterCorrection.nodes.find((node) => node.turnId === correctionTurnId);
        assert.ok(correctionNode, "correction Progress node");
        assert.equal(correctionNode.kind, "correction", "correction node kind");
        assert.equal(correctionNode.parentId, act2TurnId, "correction node parent");
        assert.equal(correctionNode.versionKey, act2Snapshot.rngKey, "correction node versionKey");
        assert.equal(correctionNode.storyPoint, 3, "correction node story point");
        assert.equal(correctionNode.requestId, correctionRequestId, "correction node request id");
        assert.equal(progressAfterCorrection.inflight, null, "Progress inflight cleared after correction");

        // Request identity via the API.
        const callsAfterCorrection = scriptedProvider.totalCalls();
        const replayAct1 = await apiFetch(
          engineBase,
          `/api/tavola/campaigns/${encodeURIComponent(campaignId)}/turns`,
          { method: "POST", body: act1Ui.requestBody },
        );
        assert.equal(replayAct1.status, 200, `Act 1 replay status: ${replayAct1.status}`);
        assert.deepEqual(replayAct1.json, { status: "committed", turnId: act1TurnId });
        const replayProviderCallsUnchanged = scriptedProvider.totalCalls() === callsAfterCorrection;
        assert.equal(replayProviderCallsUnchanged, true, "Act 1 replay made no provider call");
        const mismatch = await apiFetch(
          engineBase,
          `/api/tavola/campaigns/${encodeURIComponent(campaignId)}/turns`,
          {
            method: "POST",
            body: {
              ...act1Ui.requestBody,
              action: { kind: "say", text: "A different action with the committed request id." },
            },
          },
        );
        assert.equal(mismatch.status, 409, `mismatch status: ${mismatch.status}`);
        assert.equal(mismatch.json?.error, "request_mismatch", "mismatch error code");
        assert.equal(
          scriptedProvider.totalCalls(),
          callsAfterCorrection,
          "request mismatch made no provider call",
        );
        const staleHeadRequestId = randomCredential(8, "stale-head-");
        const staleHead = await apiFetch(
          engineBase,
          `/api/tavola/campaigns/${encodeURIComponent(campaignId)}/turns`,
          {
            method: "POST",
            body: {
              requestId: staleHeadRequestId,
              expectedHeadRequestId: act1RequestId,
              action: { kind: "do", text: "Walk to the tower with a stale head id." },
            },
          },
        );
        assert.equal(staleHead.status, 409, `stale head status: ${staleHead.status}`);
        assert.equal(staleHead.json?.error, "head_conflict", "stale head error code");
        assert.equal(staleHead.json?.headTurnId, correctionTurnId, "stale head reports correction head");
        assert.equal(
          staleHead.json?.headRequestId,
          correctionRequestId,
          "stale head reports correction head request id",
        );
        assert.equal(scriptedProvider.totalCalls(), callsAfterCorrection, "stale head made no provider call");
        const detailAfterReplays = await readCampaignDetail();
        assert.equal(detailAfterReplays.progress.headTurnId, correctionTurnId, "head stayed on correction");
        assert.equal(detailAfterReplays.progress.nodeCount, 4, "replays added no Progress node");

        const restart = await restartEngine(engineBase, engineProcess);
        assert.equal(restart.bootIdChanged, true, "Engine restart after correction changed bootId");
        delete restart.bootIdBefore;
        delete restart.bootIdAfter;
        const replayAfterRestart = await apiFetch(
          engineBase,
          `/api/tavola/campaigns/${encodeURIComponent(campaignId)}/turns`,
          { method: "POST", body: act1Ui.requestBody },
        );
        assert.equal(
          replayAfterRestart.status,
          200,
          `post-restart replay status: ${replayAfterRestart.status}`,
        );
        assert.deepEqual(replayAfterRestart.json, { status: "committed", turnId: act1TurnId });
        const replayAfterRestartProviderCallsUnchanged =
          scriptedProvider.totalCalls() === callsAfterCorrection;
        assert.equal(
          replayAfterRestartProviderCallsUnchanged,
          true,
          "post-restart replay made no provider call",
        );
        const detailAfterRestart = await readCampaignDetail();
        assert.equal(detailAfterRestart.state, "active", "campaign active after restart");
        assert.equal(
          detailAfterRestart.progress.headTurnId,
          correctionTurnId,
          "correction head persisted across restart",
        );
        assert.equal(detailAfterRestart.progress.nodeCount, 4, "node count persisted across restart");

        // Reload the page and check the correction head, campaign tabs, and list.
        await browserProof.reloadTavola(page);
        const reloadedScreen = await browserProof.waitForTavolaScreen(page);
        assert.equal(reloadedScreen.screen, "play", "reload restored the Play screen");
        await browserProof.waitForPlay(page);
        await element.locator('[data-testid="play-turn"]').waitFor({ state: "visible", timeout: 30_000 });
        const correctionHeadLocator = element.locator('[data-testid="correction-turn"]');
        await correctionHeadLocator.waitFor({ state: "visible", timeout: 15_000 });
        const correctionHeading = ((await correctionHeadLocator.locator("h3").textContent()) ?? "").trim();
        assert.equal(correctionHeading, "Records corrected", "correction head heading");
        const correctionEditTexts = await element
          .locator('[data-testid="correction-edits"] li')
          .allTextContents();
        assert.equal(correctionEditTexts.length, 1, "correction head lists one edit");
        assert.ok(
          correctionEditTexts[0].includes("npc npc:1") && correctionEditTexts[0].includes("summary"),
          `correction head edit text: ${correctionEditTexts[0]}`,
        );
        assert.equal(
          correctionEditTexts[0].includes("want"),
          false,
          "correction head edit text hides plan field names",
        );
        assert.equal(await element.locator('[data-testid="beats"]').count(), 0, "correction shows no beats");
        assert.equal(
          await element.locator('[data-testid="turn-action"]').count(),
          0,
          "correction shows no action line",
        );
        const reloadedRecap = (
          (await element.locator('[data-testid="play-recap"]').textContent()) ?? ""
        ).trim();
        assert.equal(reloadedRecap, act2Stored.response.recap, "reloaded Play shows the Act 2 recap");

        await browserProof.openCampaignTab(page, "people");
        const peopleAfterReloadText = await element.locator('[data-testid="campaign-people"]').innerText();
        assert.ok(
          peopleAfterReloadText.includes(editedSummary),
          "People shows the corrected summary after reload",
        );
        await element
          .locator('[data-testid="npc-plan"]')
          .first()
          .waitFor({ state: "visible", timeout: 15_000 });
        assert.equal(
          await element.locator('[data-testid="gm-notes-toggle"]').getAttribute("aria-pressed"),
          "true",
          "GM notes stays on after reload for the session",
        );
        const planAfterReloadText = (
          (await element
            .locator('[data-testid="npc-record"][data-record-id="npc:1"] [data-testid="npc-plan"]')
            .textContent()) ?? ""
        ).trim();
        assert.ok(
          planAfterReloadText.includes(editedWant),
          "People plan shows the corrected want after reload",
        );
        await element.locator('[data-testid="gm-notes-toggle"]').click();
        await waitForCondition(
          async () => (await element.locator('[data-testid="npc-plan"]').count()) === 0,
          10_000,
          "Hide GM notes removed plan blocks after reload",
        );
        const peopleHiddenAfterToggleOff = await element
          .locator('[data-testid="campaign-people"]')
          .innerText();
        assert.equal(
          peopleHiddenAfterToggleOff.includes(editedWant),
          false,
          "People hides plan values after GM notes off",
        );
        await element.locator('[data-testid="gm-notes-toggle"]').click();
        await element
          .locator('[data-testid="npc-plan"]')
          .first()
          .waitFor({ state: "visible", timeout: 15_000 });

        await browserProof.openCampaignTab(page, "quests");
        const questsText = await element.locator('[data-testid="campaign-quests"]').innerText();
        assert.ok(
          questsText.includes("Reach the lantern tower stair and speak with its keeper before dusk."),
          "Quests keeps the Act 1 objective after reload",
        );
        const quest2Text = await element
          .locator('[data-testid="quest-record"][data-record-id="quest:2"]')
          .innerText();
        assert.ok(quest2Text.includes("Inspect the Lock Chain"), "Quests keeps the Act 1 quest after reload");
        assert.ok(quest2Text.includes("active"), "Quests keeps the Act 2 quest status after reload");
        assert.ok(
          quest2Text.includes("Sister Halden (npc:4)"),
          "Quests keeps the resolved giver after reload",
        );

        await browserProof.openCampaignTab(page, "world");
        const worldText = await element.locator('[data-testid="campaign-world"]').innerText();
        assert.ok(worldText.includes("The Lantern Tower stair"), "World keeps the Act 1 scene after reload");
        await waitForCondition(
          async () => (await element.locator('[data-testid="pressure-record"]').count()) === 3,
          15_000,
          "World loads three GM pressures",
        );
        assert.equal(
          await element.locator('[data-testid="pressure-record"]').count(),
          3,
          "World pressure count",
        );
        assert.equal(
          await element.locator('[data-testid="pressure-record"][data-record-id="pressure:4"]').count(),
          0,
          "World has no rejected pressure:4",
        );
        await capture("platform-m2-world-wide.png", '[data-testid="pressure-record"]', {
          block: "center",
          mustBeVisible: ['[data-testid="pressure-record"]', '[data-testid="pressure-clock"]'],
        });
        await setNarrow();
        await capture("platform-m2-world-390.png", '[data-testid="pressure-record"]', {
          block: "center",
          mustBeVisible: ['[data-testid="pressure-record"]', '[data-testid="pressure-clock"]'],
        });
        await setWide();
        const worldGmNotesToggle = element.locator('[data-testid="gm-notes-toggle"]');
        if ((await worldGmNotesToggle.getAttribute("aria-pressed")) === "true") {
          await worldGmNotesToggle.click();
        }
        await waitForCondition(
          async () => (await element.locator('[data-testid="pressure-record"]').count()) === 0,
          10_000,
          "World hides pressure records after GM notes off",
        );

        await browserProof.openCampaignTab(page, "facts");
        const factsText = await element.locator('[data-testid="campaign-facts"]').innerText();
        assert.ok(
          factsText.includes("Sister Halden keeps the spare key to the lantern tower door."),
          "Facts keeps the Act 1 fact after reload",
        );
        assert.equal(await element.locator('[data-testid="fact-record"]').count(), 2, "Facts active count");
        const closedFactsText = await element.locator('[data-testid="closed-facts"]').textContent();
        assert.ok(closedFactsText.includes("Closed facts (1)"), "Facts shows one closed fact");
        assert.ok(
          closedFactsText.includes("Nerissa saw a dim hooded lantern in the dark tower window."),
          "Facts shows the closed Act 2 fact",
        );
        await capture("platform-m2-facts-wide.png", '[data-testid="campaign-facts"]', {
          block: "start",
          mustBeVisible: ['[data-testid="active-facts-list"]'],
        });
        await setNarrow();
        await capture("platform-m2-facts-390.png", '[data-testid="campaign-facts"]', {
          block: "start",
          mustBeVisible: ['[data-testid="active-facts-list"]'],
        });
        await setWide();

        await browserProof.backToCampaigns(page);
        const campaignRow = element.locator(`[data-testid="campaign-row"][data-campaign-id="${campaignId}"]`);
        await campaignRow.waitFor({ state: "visible", timeout: 15_000 });
        assert.equal(await campaignRow.getAttribute("data-state"), "active", "Campaigns row state active");
        const campaignRowLabel = (
          (await campaignRow.locator('[data-testid="campaign-state"]').textContent()) ?? ""
        ).trim();
        assert.equal(campaignRowLabel, "Active", "Campaigns row label Active");
        const campaignRowRecap = (
          (await campaignRow.locator('[data-testid="campaign-recap"]').textContent()) ?? ""
        ).trim();
        assert.equal(campaignRowRecap, act2Stored.response.recap, "Campaigns row shows the latest recap");
        const campaignRowActivity = (
          (await campaignRow.locator('[data-testid="campaign-last-activity"]').textContent()) ?? ""
        ).trim();
        assert.ok(campaignRowActivity.length > 0, "Campaigns row shows last activity");
        const campaignRowSelector = `[data-testid="campaign-row"][data-campaign-id="${campaignId}"]`;
        await capture("platform-m2-campaigns-wide.png", campaignRowSelector, { block: "center" });
        await setNarrow();
        await capture("platform-m2-campaigns-390.png", campaignRowSelector, { block: "center" });
        await setWide();

        page.off("request", onPageRequest);
        const providerSummary = scriptedProvider.summary();
        return {
          summary:
            "Through the real Home UI and the saved scripted Connection, a choice filled the composer without sending, Act 1 committed with updates, creates, rejected operations, and persisted notices, Act 2 closed a fact and changed a quest status, GM notes revealed NPC plans only on demand while normal responses hid them and stayed on after reload for the session, a UI correction edited an NPC field and a plan field with no model call, request replay and mismatch behaved deterministically before and after an Engine restart, and reload kept the correction head and corrected tabs. The browser proof inspects NPC plans only; the pressure plan projection is covered by the named host test in tests/turns-host.test.mjs.",
          connection: {
            id: connectionId,
            displayName: connectionDisplayName,
            model: SCRIPTED_MODEL_ID,
          },
          campaignId,
          campaignTitle,
          opening: {
            turnId: openingTurnId,
            requestId: openingRequestId,
            jobId: openingJobId,
          },
          act1: {
            turnId: act1TurnId,
            requestId: act1RequestId,
            jobId: act1JobId,
            actionText: act1ActionText,
            storyPoint: act1Stored.storyPoint,
            parentId: act1Stored.parentId,
            rngKeyChangedFromOpening: act1Snapshot.rngKey !== openingRngKey,
            rngKeyMatchesNodeVersionKey: act1Node.versionKey === act1Snapshot.rngKey,
            counters: act1Snapshot.counters,
            npcIds: act1Snapshot.npcs.map((entry) => entry.id),
            newNpcId: act1Snapshot.npcs[3].id,
            questIds: act1Snapshot.quests.map((entry) => entry.id),
            newQuestId: act1Snapshot.quests[1].id,
            newQuestGiverId: act1Snapshot.quests[1].giverId,
            newQuestPressureId: act1Snapshot.quests[1].pressureId,
            factIds: act1Snapshot.facts.map((entry) => entry.id),
            newFactId: act1Snapshot.facts[2].id,
            pressureIds: act1Snapshot.pressures.map((entry) => entry.id),
            scene: act1Snapshot.scene,
            rejectedOpsAbsent: true,
            countersNotConsumedByRejectedOps: true,
            notices: (act1Stored.notices ?? []).map((entry) => ({
              code: entry.code,
              path: entry.path,
              message: entry.message,
            })),
            model: {
              modelName: act1Stored.model?.modelName,
              repairAttempted: act1Stored.model?.repairAttempted,
            },
            ui: {
              choiceFill: {
                kind: composerAfterChoice.sayChecked ? "say" : "do",
                text: composerAfterChoice.text,
                providerCallsUnchanged: true,
                turnRequestsUnchanged: true,
                headUnchanged: true,
              },
              beatsCount: act1BeatTexts.length,
              actionLineShown: true,
              noticesCount: act1NoticeTexts.length,
            },
          },
          act2: {
            turnId: act2TurnId,
            requestId: act2RequestId,
            jobId: act2JobId,
            actionText: act2ActionText,
            storyPoint: act2Stored.storyPoint,
            parentId: act2Stored.parentId,
            rngKeyChangedFromAct1: act2Snapshot.rngKey !== act1Snapshot.rngKey,
            rngKeyMatchesNodeVersionKey: act2Node.versionKey === act2Snapshot.rngKey,
            counters: act2Snapshot.counters,
            closedFactIds: act2Snapshot.facts
              .filter((entry) => entry.status === "closed")
              .map((entry) => entry.id),
            questStatuses: act2Snapshot.quests.map((entry) => `${entry.id}:${entry.status}`),
            scene: act2Snapshot.scene,
            ui: {
              beatsCount: act2BeatTexts.length,
              actionLineShown: true,
              noticesCount: 0,
            },
          },
          plans: {
            plansRouteCallsBeforeShow: plansCallsBeforeShow,
            plansRouteCallsAfterShow: plansCallsAfterShow,
            hiddenKeysScan: {
              responses: hiddenKeyResponses.length,
              keys: hiddenKeys,
              foundPaths: hiddenKeyFindings.flatMap((entry) => entry.foundPaths),
              scanned: hiddenKeyFindings.map((entry) => entry.label),
            },
            revealed: {
              npc1Want: "Find out why the tower light failed.",
              npc1NextAction: "Hold the lantern at the tower stair.",
              npc4Want: "Keep the tower door sealed until dawn.",
            },
            pressurePlanCoverage: {
              browserAsserted: false,
              coveredByHostTest:
                "tests/turns-host.test.mjs: public projections redact plans and the Show plans route reveals only the head snapshot plans",
              hostTestAsserts: ["goal", "nextMove", "consequence"],
            },
          },
          correction: {
            turnId: correctionTurnId,
            requestId: correctionRequestId,
            edits: ["npc npc:1 summary", "npc npc:1 want"],
            editedSummary,
            editedWant,
            storyPoint: correctionStored.storyPoint,
            modelNull: correctionStored.model === null,
            inheritedRngKey: correctionSnapshot.rngKey === act2Snapshot.rngKey,
            onlyEditedFieldsChanged: true,
            providerCallsDuringCorrection: scriptedProvider.totalCalls() - callsBeforeCorrection,
            headMoved: true,
            nodeCount: progressAfterCorrection.nodes.length,
          },
          identity: {
            act1TurnId,
            replayStatus: replayAct1.status,
            replayBody: replayAct1.json,
            replayProviderCallsUnchanged,
            mismatchStatus: mismatch.status,
            mismatchError: mismatch.json?.error,
            staleHeadStatus: staleHead.status,
            staleHeadError: staleHead.json?.error,
            staleHeadTurnId: staleHead.json?.headTurnId,
            staleHeadRequestId: staleHead.json?.headRequestId,
            restartBootIdChanged: restart.bootIdChanged,
            replayAfterRestartStatus: replayAfterRestart.status,
            replayAfterRestartBody: replayAfterRestart.json,
            replayAfterRestartProviderCallsUnchanged,
          },
          persistence: {
            reloadedScreen: reloadedScreen.screen,
            playShowsCorrection: true,
            correctionHeading,
            correctionEdits: correctionEditTexts.map((entry) => entry.trim()),
            recapMatchesAct2: reloadedRecap === act2Stored.response.recap,
            tabs: {
              peopleSummaryCorrected: true,
              peoplePlanCorrected: true,
              questsObjectivePersisted: true,
              questsStatusPersisted: true,
              worldScenePersisted: true,
              worldPressureCount: 3,
              factsActiveCount: 2,
              factsClosedCount: 1,
            },
            campaignsRow: {
              state: "active",
              label: campaignRowLabel,
              recapMatchesAct2: campaignRowRecap === act2Stored.response.recap,
              lastActivity: campaignRowActivity,
            },
          },
          turnDocumentListCalls: {
            verifiedByHarness: false,
            reason:
              "The pinned Engine does not log document-store list calls, and its file-backed document store reads rows in memory, so the harness cannot count Turn list calls from logs or disk.",
            coveredByHostTests: [
              "tests/turns-host.test.mjs: turn host routes never list turn documents",
              "tests/turns-host.test.mjs: act prompt includes only the current path and never lists Turn documents",
            ],
          },
          providerCalls: providerSummary,
          screenshotChecks,
          screenshots,
        };
      },
    );

    await runStep(
      "scripted_checks",
      "Scripted provider: Try offers, pending blocking, correction copy, Roll reveal and replay, second offer Back off, and screenshots",
      async () => {
        const page = browserState.page;
        assert.ok(page, "browser page is open");
        const element = page.locator("marinara-capability-tavola").first();
        const connection = await ensureScriptedProviderAndConnection();
        const campaignId = scriptedTurnsResult?.campaignId;
        const campaignTitle = scriptedTurnsResult?.campaignTitle;
        assert.ok(
          typeof campaignId === "string" && campaignId.length > 0,
          "scripted turns campaign id is available",
        );
        assert.ok(
          typeof campaignTitle === "string" && campaignTitle.length > 0,
          "scripted turns campaign title is available",
        );

        const screenshotChecks = [];
        const screenshots = [];
        const capture = async (name, selector, options = {}) => {
          const check = await browserProof.captureTavolaScreenshot(
            page,
            path.join(evidenceDir, name),
            selector,
            options,
          );
          screenshotChecks.push({ name, selector, ...check });
          screenshots.push(name);
          return check;
        };
        const setNarrow = async () => {
          await page.setViewportSize({ width: 390, height: 844 });
          await delay(400);
          await browserProof.closeMobileSidebar(page);
        };
        const setWide = async () => {
          await page.setViewportSize({ width: 1440, height: 900 });
          await delay(300);
        };
        await setWide();

        const pageRequests = [];
        const onPageRequest = (request) => {
          try {
            const url = new URL(request.url());
            if (url.protocol === "http:" || url.protocol === "https:") {
              pageRequests.push({ method: request.method(), path: url.pathname });
            }
          } catch {
            // Ignore non-HTTP requests.
          }
        };
        page.on("request", onPageRequest);
        const turnsPathPattern = /^\/api\/tavola\/campaigns\/[^/]+\/turns$/u;
        const rollPathPattern = /^\/api\/tavola\/campaigns\/[^/]+\/roll$/u;
        const backOffPathPattern = /^\/api\/tavola\/campaigns\/[^/]+\/back-off$/u;
        const correctionsPathPattern = /^\/api\/tavola\/campaigns\/[^/]+\/corrections$/u;
        const countPageRequests = (method, pattern) =>
          pageRequests.filter((entry) => entry.method === method && pattern.test(entry.path)).length;

        const readCampaignDetail = async () => {
          const response = await apiFetch(
            engineBase,
            `/api/tavola/campaigns/${encodeURIComponent(campaignId)}`,
          );
          assert.equal(response.status, 200, `scripted checks detail status: ${response.status}`);
          return response.json;
        };
        const waitForDetail = async (predicate, label, timeoutMs = 25_000) => {
          const deadline = Date.now() + timeoutMs;
          let last = null;
          while (Date.now() < deadline) {
            last = await readCampaignDetail();
            if (predicate(last)) return last;
            await delay(200);
          }
          throw new Error(
            `Campaign detail did not reach ${label}; head ${last?.progress?.headTurnId}, nodes ${last?.progress?.nodeCount}`,
          );
        };
        const readStoredTurn = async (turnId, label) => {
          let row = null;
          await waitForCondition(
            async () => {
              row = await readStoredDocument("turn", turnId);
              return Boolean(row);
            },
            10_000,
            `${label}: stored turn was not found on disk`,
          );
          return parseStoredData(row);
        };
        const readRawCampaign = async () => {
          const row = await readStoredDocument("campaign", campaignId);
          assert.ok(row, "raw campaign document on disk");
          const data = parseStoredData(row);
          assert.match(data?.seed ?? "", /^[0-9a-f]{32}$/u, "raw campaign seed is 32 hex characters");
          return data;
        };
        const textOf = async (testId) =>
          ((await element.locator(`[data-testid="${testId}"]`).textContent()) ?? "").trim();
        const hiddenCheckKeys = ["dice", "total", "band", "result"];
        const assertNoHiddenCheckLeak = (label, response) => {
          assert.equal(response.status, 200, `${label} status: ${response.status}`);
          const found = findKeysDeep(response.json, hiddenCheckKeys);
          assert.deepEqual(found, [], `${label} has no hidden check result keys`);
          for (const literal of ['"dice"', '"total"', '"band"', '"result"']) {
            assert.equal(response.text.includes(literal), false, `${label} text has no ${literal} key`);
          }
        };
        const scenarioCount = (name) => scriptedProvider.callsForScenario(name).length;

        await browserProof.backToCampaigns(page);
        await browserProof.openCampaignViaUi(page, campaignTitle);
        await browserProof.waitForPlay(page);
        const startDetail = await readCampaignDetail();
        assert.equal(startDetail.state, "active", "scripted checks campaign is active");
        assert.equal(
          startDetail.progress?.headTurnId,
          scriptedTurnsResult.correction?.turnId,
          "scripted checks continue from the Checkpoint 2 correction head",
        );
        assert.equal(startDetail.progress?.headTurnId, startDetail.headTurn?.id, "head matches Progress");
        assert.equal(startDetail.headTurn?.kind, "correction", "Checkpoint 2 head is a correction");
        const priorHeadRequestId = startDetail.progress?.headRequestId;
        assert.ok(
          typeof priorHeadRequestId === "string" && priorHeadRequestId.length > 0,
          "Checkpoint 2 head request id",
        );
        const rawCampaignBefore = await readRawCampaign();
        const seed = rawCampaignBefore.seed;
        const rawHeadBefore = await readStoredTurn(
          startDetail.progress.headTurnId,
          "Checkpoint 2 correction head",
        );
        assert.equal(
          rawHeadBefore.stateAfter?.pendingCheck ?? null,
          null,
          "Checkpoint 2 head has no pending check",
        );
        assert.ok(
          rawHeadBefore.stateAfter.pendingMove,
          "Checkpoint 2 correction head copies the Act 2 pending world move",
        );
        const tryStoryPoint = rawHeadBefore.stateAfter.storyPoint + 1;
        const countBefore = {
          total: scriptedProvider.totalCalls(),
          tryRoll: scenarioCount("tryRoll"),
          rollMiss: scenarioCount("rollMiss"),
          tryBackOff: scenarioCount("tryBackOff"),
          backOff: scenarioCount("backOff"),
          opening: scenarioCount("opening"),
          delay: scenarioCount("delay"),
          invalid: scenarioCount("invalid"),
          act1: scenarioCount("act1"),
          act2: scenarioCount("act2"),
        };

        // First flow: Try through Play, pending check, correction copy, and Roll/Miss.
        const tryActionText = `Cross the flooded stair to the lantern tower. ${SCRIPTED_MARKERS.tryRoll}`;
        const tryUi = await browserProof.sendActViaUi(page, { kind: "try", text: tryActionText });
        const tryTurnId = tryUi.body.turnId;
        const tryJobId = tryUi.body.jobId;
        const tryRequestId = tryUi.body.requestId;
        assert.equal(tryUi.requestBody?.requestId, tryRequestId, "Try UI request id");
        assert.equal(
          tryUi.requestBody?.expectedHeadRequestId,
          priorHeadRequestId,
          "Try expected head is the Checkpoint 2 correction",
        );
        assert.deepEqual(
          tryUi.requestBody?.action,
          { kind: "try", text: tryActionText },
          "Try UI action payload uses kind try",
        );
        const tryRngKey = deriveRngKey(seed, tryTurnId);
        const tryCheckId = checkIdFor(tryStoryPoint, tryRngKey);
        const tryOffer = SCRIPTED_TRY_ROLL_OFFERS.find(
          (offer) => rollCheck({ seed, checkId: tryCheckId, offer, sha256: sha256Hex }).band === "miss",
        );
        assert.ok(tryOffer, "a fixed canned Try offer yields a Miss for the deterministic check id");
        const tryExpectedResult = rollCheck({
          seed,
          checkId: tryCheckId,
          offer: tryOffer,
          sha256: sha256Hex,
        });
        assert.equal(tryExpectedResult.band, "miss", "deterministic rules roll is a Miss");
        assert.equal(tryExpectedResult.dice.length, 1, "first check uses one die");
        assert.equal(bandForTotal(tryOffer, tryExpectedResult.total), "miss", "stored total maps to Miss");
        scriptedProvider.provideCheckOffer("tryRoll", tryOffer);

        await element.locator('[data-testid="pending-check"]').waitFor({ state: "visible", timeout: 40_000 });
        const tryDetail = await waitForDetail(
          (detail) =>
            detail.progress?.headTurnId === tryTurnId &&
            detail.progress?.headRequestId === tryRequestId &&
            detail.progress?.inflightJobId === null,
          "Try offer head",
        );
        assert.equal(tryDetail.progress.nodeCount, 5, "Try added the fifth Progress node");
        assert.equal(tryDetail.headTurn?.kind, "act", "Try head kind act");
        assert.equal(tryDetail.headTurn?.storyPoint, tryStoryPoint, "Try story point");
        assert.deepEqual(tryDetail.headTurn?.action, { kind: "try", text: tryActionText }, "Try head action");

        const tryRaw = await readStoredTurn(tryTurnId, "Try offer");
        assert.equal(tryRaw.kind, "act", "raw Try kind");
        assert.equal(tryRaw.storyPoint, tryStoryPoint, "raw Try story point");
        assert.equal(tryRaw.model?.modelName, SCRIPTED_MODEL_ID, "Try model name");
        assert.equal(tryRaw.model?.repairAttempted, false, "Try committed on the first model call");
        assert.match(tryRaw.stateAfter.rngKey ?? "", /^[0-9a-f]{32}$/u, "raw Try rngKey");
        assert.equal(tryRaw.stateAfter.rngKey, tryRngKey, "raw Try rngKey matches the derived identity");
        const tryParentPendingMove = rawHeadBefore.stateAfter.pendingMove;
        const tryParentMovePressure = rawHeadBefore.stateAfter.pressures.find(
          (entry) => entry.id === tryParentPendingMove.pressureId,
        );
        assert.ok(tryParentMovePressure, "Try parent pending move names an existing pressure");
        const expectedTryOffscreenCause = {
          storyPoint: tryStoryPoint,
          pressureId: tryParentPendingMove.pressureId,
          ref: tryParentPendingMove.id,
          cause: "move_offscreen",
          filled: Math.min(tryParentMovePressure.clock.segments, tryParentMovePressure.clock.filled + 1),
          segments: tryParentMovePressure.clock.segments,
        };
        assert.deepEqual(
          tryRaw.move,
          {
            id: tryParentPendingMove.id,
            pressureId: tryParentPendingMove.pressureId,
            text: tryParentPendingMove.text,
            delivery: 2,
            outcome: "offscreen",
          },
          "Try second delivery records the copied move offscreen without an ack field",
        );
        assert.equal(tryRaw.stateAfter.pendingMove, null, "Try offscreen delivery clears pendingMove");
        assert.deepEqual(
          tryRaw.stateAfter.causeLog,
          [expectedTryOffscreenCause],
          "Try offscreen delivery adds the exact move_offscreen cause entry",
        );
        const expectedTryOffscreenEvent = {
          kind: "move_offscreen",
          pressureId: tryParentPendingMove.pressureId,
          text: tryParentPendingMove.text,
          storyPoint: tryStoryPoint,
          ref: tryParentPendingMove.id,
        };
        assert.deepEqual(
          tryRaw.stateAfter.carriedEvents,
          [expectedTryOffscreenEvent],
          "Try offscreen delivery carries the exact move_offscreen event",
        );
        const rawPending = tryRaw.stateAfter.pendingCheck;
        assert.ok(rawPending, "raw offering Turn stores pendingCheck");
        assert.equal(rawPending.id, tryCheckId, "raw pendingCheck id derives from the Try key");
        assert.equal(rawPending.storyPoint, tryStoryPoint, "raw pendingCheck story point");
        assert.equal(rawPending.rulesVersion, 1, "raw pendingCheck rules version");
        assert.deepEqual(rawPending.offer, tryOffer, "raw pendingCheck stores the canned offer");
        assert.deepEqual(
          rawPending.result,
          tryExpectedResult,
          "raw pendingCheck result equals the deterministic rules roll",
        );
        const rulesRollMatchesRaw = canonicalJson(rawPending.result) === canonicalJson(tryExpectedResult);
        assert.equal(rulesRollMatchesRaw, true, "raw pending result matches the deterministic rules roll");
        const rawResultStoredInOffer =
          Boolean(rawPending.result) &&
          rawPending.result.dice.length === tryOffer.count &&
          rawPending.result.total === tryExpectedResult.total &&
          rawPending.result.band === tryExpectedResult.band;
        assert.equal(rawResultStoredInOffer, true, "raw offering Turn stores the result fields");
        assert.equal(rawPending.result.band, "miss", "chosen canned offer yields a Miss");
        assert.equal(bandForTotal(tryOffer, rawPending.result.total), "miss", "stored total is in Miss");
        assert.equal(rawPending.result.dice.length, tryOffer.count, "stored dice count matches the offer");
        assert.equal(
          rawPending.result.dice.reduce((sum, value) => sum + value, 0),
          rawPending.result.total,
          "stored dice sum matches the stored total",
        );
        for (const die of rawPending.result.dice) {
          assert.ok(
            Number.isInteger(die) && die >= 1 && die <= tryOffer.sides,
            "stored die stays within the offer sides",
          );
        }

        const tryTurnViewResponse = await apiFetch(
          engineBase,
          `/api/tavola/campaigns/${encodeURIComponent(campaignId)}/turns/${encodeURIComponent(tryTurnId)}`,
        );
        const tryDetailResponse = await apiFetch(
          engineBase,
          `/api/tavola/campaigns/${encodeURIComponent(campaignId)}`,
        );
        const tryPlanResponse = await apiFetch(
          engineBase,
          `/api/tavola/campaigns/${encodeURIComponent(campaignId)}/plans`,
        );
        const tryJobResponse = await apiFetch(engineBase, `/api/tavola/jobs/${encodeURIComponent(tryJobId)}`);
        const tryListResponse = await apiFetch(engineBase, "/api/tavola/campaigns");
        const pendingPublicResponses = [
          ["campaign list", tryListResponse],
          ["campaign detail", tryDetailResponse],
          ["Try turn view", tryTurnViewResponse],
          ["plans", tryPlanResponse],
          ["Try job", tryJobResponse],
        ];
        for (const [label, response] of pendingPublicResponses) {
          assertNoHiddenCheckLeak(label, response);
        }
        const expectedPublicPending = publicCheckView({
          id: tryCheckId,
          offer: tryOffer,
          rulesVersion: 1,
        });
        const publicPending = tryDetailResponse.json?.headTurn?.stateAfter?.pendingCheck;
        assert.ok(publicPending, "public snapshot includes a pending check");
        assert.deepEqual(
          Object.keys(publicPending).sort(),
          ["id", "onCost", "onMiss", "percent", "stake", "tier"],
          "public pending check uses the allow-list",
        );
        assert.deepEqual(
          publicPending,
          expectedPublicPending,
          "public pending check matches the public check view",
        );
        assert.equal(publicPending.id, tryCheckId, "public pending check id");
        assert.equal(publicPending.tier, null, "a 1d offer matches no tier");
        assert.equal(
          publicPending.percent.success + publicPending.percent.cost + publicPending.percent.miss,
          100,
          "public check whole percentages sum to 100",
        );
        assert.equal(publicPending.stake, tryOffer.stake, "public check stake");
        assert.equal(publicPending.onCost, tryOffer.onCost, "public check onCost");
        assert.equal(publicPending.onMiss, tryOffer.onMiss, "public check onMiss");
        assert.deepEqual(
          tryDetailResponse.json?.headTurn?.check,
          expectedPublicPending,
          "public Turn check view",
        );
        assert.deepEqual(
          tryTurnViewResponse.json?.turn?.stateAfter?.pendingCheck,
          publicPending,
          "Try turn view public pending check matches detail",
        );

        assert.equal(
          ((await element.locator('[data-testid="pending-check"] h3').textContent()) ?? "").trim(),
          "The GM calls for a roll",
          "check panel heading",
        );
        assert.equal(
          await textOf("check-action"),
          `Your action: ${tryActionText}`,
          "UI check panel action line",
        );
        assert.equal(
          await element.locator('[data-testid="check-tier"]').count(),
          0,
          "UI omits the tier row when the offer matches no tier",
        );
        assert.equal(await textOf("check-stake"), tryOffer.stake, "UI stake");
        const bandExpectations = [
          {
            key: "success",
            label: "Success",
            percent: `${expectedPublicPending.percent.success}%`,
            detail: null,
          },
          {
            key: "cost",
            label: "Success, but…",
            percent: `${expectedPublicPending.percent.cost}%`,
            detail: tryOffer.onCost,
          },
          {
            key: "miss",
            label: "Miss",
            percent: `${expectedPublicPending.percent.miss}%`,
            detail: tryOffer.onMiss,
          },
        ];
        for (const entry of bandExpectations) {
          assert.equal(await textOf(`check-label-${entry.key}`), entry.label, `UI band label ${entry.key}`);
          assert.equal(
            await textOf(`check-percent-${entry.key}`),
            entry.percent,
            `UI band percent ${entry.key}`,
          );
          if (entry.detail) {
            assert.equal(
              await textOf(`check-detail-${entry.key}`),
              entry.detail,
              `UI band detail ${entry.key}`,
            );
          } else {
            assert.equal(
              await element.locator(`[data-testid="check-detail-${entry.key}"]`).count(),
              0,
              `UI success band has no detail ${entry.key}`,
            );
          }
        }
        for (const removedTestId of [
          "check-formula",
          "check-success-at",
          "check-cost-at",
          "check-pressure",
        ]) {
          assert.equal(
            await element.locator(`[data-testid="${removedTestId}"]`).count(),
            0,
            `normal check panel has no ${removedTestId}`,
          );
        }
        const checkPanelText = await element.locator('[data-testid="pending-check"]').innerText();
        assert.equal(/pressure:\d+/u.test(checkPanelText), false, "check panel hides pressure ids");
        const linkedPressure = tryRaw.stateAfter.pressures.find((entry) => entry.id === tryOffer.pressureId);
        assert.ok(linkedPressure, "offer links an existing pressure");
        assert.equal(checkPanelText.includes(linkedPressure.name), false, "check panel hides pressure names");
        const rollButton = element.locator('[data-testid="check-roll"]');
        const backOffButton = element.locator('[data-testid="check-back-off"]');
        assert.equal(
          await element.getByRole("button", { name: "Roll", exact: true }).count(),
          1,
          "one labeled Roll control",
        );
        assert.equal(
          await element.getByRole("button", { name: "Back off", exact: true }).count(),
          1,
          "one labeled Back off control",
        );
        assert.equal(await rollButton.isEnabled(), true, "Roll is enabled before Roll");
        assert.equal(await backOffButton.isEnabled(), true, "Back off is enabled before Roll");
        assert.equal(
          await element.locator('[data-testid="composer-send"]').isDisabled(),
          true,
          "composer Send is disabled while a check is pending",
        );
        assert.equal(
          await element.locator('[data-testid="composer-text"]').isDisabled(),
          true,
          "composer text is disabled while a check is pending",
        );
        for (const kind of ["say", "do", "try"]) {
          assert.equal(
            await element.locator(`[data-testid="composer-kind-${kind}"]`).isDisabled(),
            true,
            `composer ${kind} radio is disabled while a check is pending`,
          );
        }
        assert.equal(
          await textOf("composer-blocked"),
          "Resolve the pending check with Roll or Back off before sending another action.",
          "composer blocked notice is shown",
        );

        await capture("platform-m2-check-pending-wide.png", '[data-testid="pending-check"]', {
          block: "center",
          mustBeVisible: [
            '[data-testid="check-action"]',
            '[data-testid="check-bands"]',
            '[data-testid="check-label-cost"]',
            '[data-testid="check-detail-cost"]',
            '[data-testid="check-roll"]',
            '[data-testid="check-back-off"]',
          ],
        });
        await setNarrow();
        const narrowPendingOverflow = await browserProof.measureTavolaOverflow(page);
        assert.equal(
          narrowPendingOverflow.ok,
          true,
          `390px pending check has no horizontal overflow: ${JSON.stringify(narrowPendingOverflow)}`,
        );
        await capture("platform-m2-check-pending-390.png", '[data-testid="pending-check"]', {
          block: "start",
          mustBeVisible: [
            '[data-testid="check-action"]',
            '[data-testid="check-bands"]',
            '[data-testid="check-label-cost"]',
          ],
        });
        await setWide();

        // CP1 Done 8: with GM notes off, screenshots of Setup, Play with a
        // pending check, World, and People with a correction open show no GM
        // state in the visible page text.
        const gmPlan = tryPlanResponse.json;
        const hiddenGmValues = new Set();
        for (const pressure of gmPlan?.pressures ?? []) {
          for (const field of ["name", "goal", "sign", "consequence", "nextMove"]) {
            const value = pressure?.[field];
            if (typeof value === "string" && value.length > 0) hiddenGmValues.add(value);
          }
        }
        for (const npc of gmPlan?.npcs ?? []) {
          for (const field of ["want", "nextAction"]) {
            const value = npc?.[field];
            if (typeof value === "string" && value.length > 0) hiddenGmValues.add(value);
          }
        }
        for (const value of [gmPlan?.pendingMove?.text, gmPlan?.move?.text]) {
          if (typeof value === "string" && value.length > 0) hiddenGmValues.add(value);
        }
        assert.ok(hiddenGmValues.size >= 3, "plans route provides hidden GM text values to check");
        const assertNoGmStateText = (label, text) => {
          assert.equal(/pressure:\d+/u.test(text), false, `${label}: visible text has no pressure id`);
          for (const value of hiddenGmValues) {
            assert.equal(
              text.includes(value),
              false,
              `${label}: visible text hides GM value ${JSON.stringify(value.slice(0, 60))}`,
            );
          }
          for (const marker of [
            "Success at",
            "or higher",
            "Goal:",
            "Next move:",
            "Consequence:",
            "Linked pressure",
          ]) {
            assert.equal(text.includes(marker), false, `${label}: visible text has no ${marker}`);
          }
        };
        const playVisibleWithPending = await element.locator('[data-testid="play-screen"]').innerText();
        assertNoGmStateText("Play with pending check and GM notes off", playVisibleWithPending);
        await capture("platform-m3-cp1-play-pending-check.png", '[data-testid="pending-check"]', {
          block: "center",
          mustBeVisible: ['[data-testid="pending-check"]', '[data-testid="check-action"]'],
        });

        await browserProof.openCampaignTab(page, "people");
        const peopleNotesToggle = element.locator('[data-testid="gm-notes-toggle"]');
        assert.equal(
          await peopleNotesToggle.getAttribute("aria-pressed"),
          "false",
          "GM notes is off on the scripted checks campaign",
        );
        assert.equal(await element.locator('[data-testid="npc-plan"]').count(), 0, "People hides plans");
        const correctionDetails = element.locator('[data-testid="correction-details-npc-1"]');
        await correctionDetails.locator("summary").click();
        await element
          .locator('[data-testid="correction-field-npc-1-summary"]')
          .waitFor({ state: "visible", timeout: 10_000 });
        assert.equal(
          await element.locator('[data-testid="correction-field-npc-1-want"]').count(),
          0,
          "People correction hides plan fields while GM notes are off",
        );
        const peopleVisible = await element.locator('[data-testid="campaign-people"]').innerText();
        assertNoGmStateText("People with correction open and GM notes off", peopleVisible);
        await capture(
          "platform-m3-cp1-people-correction.png",
          '[data-testid="npc-record"][data-record-id="npc:1"]',
          {
            block: "center",
            mustBeVisible: ['[data-testid="correction-field-npc-1-summary"]'],
          },
        );

        await browserProof.openCampaignTab(page, "world");
        assert.equal(
          await textOf("world-gm-notes-hint"),
          "Turn on GM notes to correct pressures.",
          "World shows the GM notes hint while GM notes are off",
        );
        assert.equal(
          await element.locator('[data-testid="pressure-record"]').count(),
          0,
          "World hides pressure records while GM notes are off",
        );
        assert.equal(
          await element.locator('[data-testid="gm-check-threshold-success"]').count(),
          0,
          "World hides pending check thresholds while GM notes are off",
        );
        const worldVisible = await element.locator('[data-testid="campaign-world"]').innerText();
        assertNoGmStateText("World with GM notes off", worldVisible);
        await capture("platform-m3-cp1-world.png", '[data-testid="campaign-world"]', {
          block: "start",
          mustBeVisible: ['[data-testid="scene-record"]', '[data-testid="world-gm-notes-hint"]'],
        });

        await browserProof.backToCampaigns(page);
        await browserProof.openCampaignViaUi(page, campaignA.title);
        await browserProof.waitForSetup(page);
        const setupVisible = await element.locator('[data-testid="setup-screen"]').innerText();
        assertNoGmStateText("Setup with GM notes off", setupVisible);
        await capture("platform-m3-cp1-setup.png", '[data-testid="setup-content-boundaries"]', {
          block: "center",
          mustBeVisible: ['[data-testid="setup-content-boundaries"]'],
        });
        await browserProof.backToCampaigns(page);
        await browserProof.openCampaignViaUi(page, campaignTitle);
        await browserProof.waitForPlay(page);
        await element.locator('[data-testid="pending-check"]').waitFor({ state: "visible", timeout: 30_000 });

        // Pending checks block ordinary Say, Do, and Try requests.
        const blockedBeforeCalls = scriptedProvider.totalCalls();
        const blockedAttempts = [];
        for (const action of [
          { kind: "say", text: "Wait by the quay." },
          { kind: "do", text: "Inspect the flooded stair." },
          { kind: "try", text: `Try to climb the other way. ${SCRIPTED_MARKERS.tryRoll}` },
        ]) {
          const blocked = await apiFetch(
            engineBase,
            `/api/tavola/campaigns/${encodeURIComponent(campaignId)}/turns`,
            {
              method: "POST",
              body: {
                requestId: randomCredential(6, `blocked-${action.kind}-`),
                expectedHeadRequestId: tryRequestId,
                action,
              },
            },
          );
          assert.equal(blocked.status, 409, `pending check blocks ${action.kind} with HTTP 409`);
          assert.equal(blocked.json?.error, "check_pending", `pending check blocks ${action.kind}`);
          assert.equal(blocked.json?.checkId, tryCheckId, `pending block names the pending check id`);
          blockedAttempts.push({
            kind: action.kind,
            status: blocked.status,
            error: blocked.json?.error,
            checkIdMatches: blocked.json?.checkId === tryCheckId,
          });
        }
        assert.equal(
          scriptedProvider.totalCalls(),
          blockedBeforeCalls,
          "blocked bypass attempts made no provider call",
        );
        const detailAfterBlocked = await readCampaignDetail();
        assert.equal(
          detailAfterBlocked.progress?.headTurnId,
          tryTurnId,
          "blocked attempts kept the Try head",
        );
        assert.equal(detailAfterBlocked.progress?.nodeCount, 5, "blocked attempts wrote no Progress node");
        assert.equal(detailAfterBlocked.progress?.inflightJobId, null, "blocked attempts started no job");

        // No-model correction while the check is pending. The correction becomes
        // the head and carries the pending check byte-for-byte.
        const correctionEditSummary = "Keeps the lock gate chain and watches the dark tower stair.";
        const correctionCallsBefore = scriptedProvider.totalCalls();
        await browserProof.openCampaignTab(page, "people");
        const npc2Details = element.locator('[data-testid="correction-details-npc-2"]');
        await npc2Details.locator("summary").click();
        const npc2SummaryField = element.locator('[data-testid="correction-field-npc-2-summary"]');
        await npc2SummaryField.waitFor({ state: "visible", timeout: 10_000 });
        await npc2SummaryField.fill(correctionEditSummary);
        const pendingCorrectionResponsePromise = page.waitForResponse(
          (candidate) => {
            const pathname = new URL(candidate.url()).pathname;
            return (
              candidate.request().method() === "POST" &&
              /^\/api\/tavola\/campaigns\/[^/]+\/corrections$/u.test(pathname)
            );
          },
          { timeout: 30_000 },
        );
        await element.locator('[data-testid="correction-save-npc-2"]').click();
        const pendingCorrectionResponse = await pendingCorrectionResponsePromise;
        const pendingCorrectionBody = await pendingCorrectionResponse.json();
        const pendingCorrectionRequest = pendingCorrectionResponse.request().postDataJSON();
        assert.equal(
          pendingCorrectionResponse.status(),
          200,
          `pending correction HTTP status: ${pendingCorrectionResponse.status()} ${JSON.stringify(pendingCorrectionBody)}`,
        );
        assert.equal(pendingCorrectionBody?.status, "committed", "pending correction committed");
        const pendingCorrectionTurnId = pendingCorrectionBody.turnId;
        const pendingCorrectionRequestId = pendingCorrectionRequest?.requestId;
        assert.ok(
          typeof pendingCorrectionTurnId === "string" && pendingCorrectionTurnId.length > 0,
          "pending correction turn id",
        );
        assert.ok(
          typeof pendingCorrectionRequestId === "string" && pendingCorrectionRequestId.length > 0,
          "pending correction request id",
        );
        assert.equal(
          pendingCorrectionRequest?.expectedHeadRequestId,
          tryRequestId,
          "pending correction expected head is the Try offer",
        );
        assert.deepEqual(
          pendingCorrectionRequest?.edits,
          [{ kind: "npc", id: "npc:2", changes: { summary: correctionEditSummary } }],
          "pending correction sends only npc:2 summary",
        );
        const correctionCallsAfter = scriptedProvider.totalCalls();
        const correctionProviderCalls = correctionCallsAfter - correctionCallsBefore;
        assert.equal(correctionProviderCalls, 0, "pending correction made no provider call");
        const pendingCorrectionDetail = await waitForDetail(
          (detail) =>
            detail.progress?.headTurnId === pendingCorrectionTurnId &&
            detail.progress?.headRequestId === pendingCorrectionRequestId &&
            detail.progress?.inflightJobId === null,
          "pending correction head",
        );
        assert.equal(pendingCorrectionDetail.progress?.nodeCount, 6, "pending correction added node six");
        assert.equal(pendingCorrectionDetail.headTurn?.kind, "correction", "pending correction head kind");
        assert.equal(
          pendingCorrectionDetail.headTurn?.storyPoint,
          tryStoryPoint,
          "pending correction keeps the story point",
        );
        await waitForCondition(
          async () => {
            const card = element.locator('[data-testid="npc-record"][data-record-id="npc:2"]');
            if ((await card.count()) === 0) return false;
            return ((await card.first().textContent()) ?? "").includes(correctionEditSummary);
          },
          10_000,
          "People showed the pending correction edit",
        );
        const pendingCorrectionRaw = await readStoredTurn(pendingCorrectionTurnId, "pending correction");
        assert.equal(pendingCorrectionRaw.kind, "correction", "raw pending correction kind");
        assert.equal(pendingCorrectionRaw.model, null, "pending correction stores a null model");
        assert.equal(pendingCorrectionRaw.storyPoint, tryStoryPoint, "raw pending correction story point");
        assert.equal(
          pendingCorrectionRaw.stateAfter.rngKey,
          tryRaw.stateAfter.rngKey,
          "pending correction inherits the Try rngKey",
        );
        assert.deepEqual(
          pendingCorrectionRaw.stateAfter.pendingCheck,
          rawPending,
          "raw correction pendingCheck deep-equals the offering pending check",
        );
        assert.equal(
          canonicalJson(pendingCorrectionRaw.stateAfter.pendingCheck),
          canonicalJson(rawPending),
          "raw correction pendingCheck bytes equal the offering pending check",
        );
        const correctionTurnViewResponse = await apiFetch(
          engineBase,
          `/api/tavola/campaigns/${encodeURIComponent(campaignId)}/turns/${encodeURIComponent(pendingCorrectionTurnId)}`,
        );
        const correctionDetailResponse = await apiFetch(
          engineBase,
          `/api/tavola/campaigns/${encodeURIComponent(campaignId)}`,
        );
        const correctionPlansResponse = await apiFetch(
          engineBase,
          `/api/tavola/campaigns/${encodeURIComponent(campaignId)}/plans`,
        );
        for (const [label, response] of [
          ["correction turn view", correctionTurnViewResponse],
          ["campaign detail after pending correction", correctionDetailResponse],
          ["plans while pending correction", correctionPlansResponse],
        ]) {
          assertNoHiddenCheckLeak(label, response);
        }
        const correctionPublicPending = correctionTurnViewResponse.json?.turn?.stateAfter?.pendingCheck;
        assert.ok(correctionPublicPending, "public correction view includes the pending check offer");
        assert.deepEqual(
          Object.keys(correctionPublicPending).sort(),
          ["id", "onCost", "onMiss", "percent", "stake", "tier"],
          "public correction pending check uses the allow-list",
        );
        assert.deepEqual(
          correctionPublicPending,
          publicPending,
          "public correction pending check matches the offering public check",
        );
        assert.equal(
          correctionTurnViewResponse.json?.turn?.check,
          null,
          "correction view has no check field",
        );
        assert.deepEqual(
          correctionDetailResponse.json?.headTurn?.stateAfter?.pendingCheck,
          publicPending,
          "detail correction head pending check stays redacted",
        );
        const tryRawAfterCorrection = await readStoredTurn(tryTurnId, "Try offer after correction");
        assert.equal(
          canonicalJson(tryRawAfterCorrection.stateAfter.pendingCheck),
          canonicalJson(rawPending),
          "raw offering pendingCheck is unchanged after the correction",
        );

        // Return to the current Play head (the correction) and Roll from it.
        await element.locator('[data-testid="tab-play"]').click();
        await element.locator('[data-testid="pending-check"]').waitFor({ state: "visible", timeout: 15_000 });
        assert.equal(
          await element.locator('[data-testid="check-tier"]').count(),
          0,
          "Play omits the tier row on the correction head when the offer matches no tier",
        );
        assert.equal(
          await textOf("check-stake"),
          tryOffer.stake,
          "Play shows the pending stake on the correction head",
        );
        assert.equal(
          await textOf("check-percent-miss"),
          `${publicPending.percent.miss}%`,
          "Play shows the pending miss percentage on the correction head",
        );
        assert.equal(
          await textOf("check-action"),
          `Your action: ${tryActionText}`,
          "correction head check panel keeps the offering action line",
        );

        const rollResponsePromise = page.waitForResponse(
          (candidate) => {
            const pathname = new URL(candidate.url()).pathname;
            return (
              candidate.request().method() === "POST" &&
              /^\/api\/tavola\/campaigns\/[^/]+\/roll$/u.test(pathname)
            );
          },
          { timeout: 30_000 },
        );
        assert.equal(((await rollButton.textContent()) ?? "").trim(), "Roll", "Roll control label");
        await rollButton.focus();
        const rollFocused = await rollButton.evaluate((node) => node.getRootNode()?.activeElement === node);
        assert.equal(rollFocused, true, "Roll control received keyboard focus");
        await page.keyboard.press("Enter");
        const rollResponse = await rollResponsePromise;
        const rollResponseBody = await rollResponse.json();
        const rollRequest = rollResponse.request().postDataJSON();
        assert.equal(
          rollResponse.status(),
          202,
          `UI Roll start status: ${rollResponse.status()} ${JSON.stringify(rollResponseBody)}`,
        );
        const rollTurnId = rollResponseBody.turnId;
        const rollRequestId = rollResponseBody.requestId;
        const rollJobId = rollResponseBody.jobId;
        assert.equal(rollRequest?.requestId, rollRequestId, "Roll UI request id");
        assert.equal(
          rollRequest?.expectedHeadRequestId,
          pendingCorrectionRequestId,
          "Roll expected head is the pending correction",
        );
        assert.equal(rollRequest?.checkId, tryCheckId, "Roll UI check id");

        await element.locator('[data-testid="roll-result"]').waitFor({ state: "visible", timeout: 40_000 });
        const rollDetail = await waitForDetail(
          (detail) =>
            detail.progress?.headTurnId === rollTurnId &&
            detail.progress?.headRequestId === rollRequestId &&
            detail.progress?.inflightJobId === null,
          "Roll head",
        );
        assert.equal(rollDetail.progress?.nodeCount, 7, "Roll added the seventh Progress node");
        assert.equal(rollDetail.headTurn?.kind, "roll", "Roll head kind");
        assert.equal(rollDetail.headTurn?.storyPoint, tryStoryPoint + 1, "Roll story point");
        assert.equal(
          rollDetail.headTurn?.parentId,
          pendingCorrectionTurnId,
          "Roll parent is the correction head",
        );
        assert.deepEqual(
          rollDetail.headTurn?.roll,
          { checkId: tryCheckId, ...tryExpectedResult },
          "public Roll reveals the stored result",
        );
        assert.deepEqual(
          rollDetail.headTurn?.check,
          publicPending,
          "Roll view carries the public check view",
        );
        assert.equal(rollDetail.headTurn?.stateAfter?.pendingCheck, null, "Roll clears pendingCheck");

        const rollRaw = await readStoredTurn(rollTurnId, "Roll");
        assert.equal(rollRaw.kind, "roll", "raw Roll kind");
        assert.equal(rollRaw.model?.modelName, SCRIPTED_MODEL_ID, "Roll model name");
        assert.equal(rollRaw.model?.repairAttempted, false, "Roll did not repair");
        assert.deepEqual(
          rollRaw.roll,
          {
            checkId: tryCheckId,
            dice: rawPending.result.dice,
            total: rawPending.result.total,
            band: rawPending.result.band,
          },
          "raw Roll reveals the stored pending result",
        );
        assert.equal(rollRaw.roll.band, "miss", "Roll reveals the Miss band");
        assert.equal(rollRaw.stateAfter.pendingCheck, null, "raw Roll clears pendingCheck");
        const expectedRollFromStoredRaw = {
          checkId: tryCheckId,
          dice: [...rawPending.result.dice],
          total: rawPending.result.total,
          band: rawPending.result.band,
        };
        const rollMatchesStoredRawRules =
          canonicalJson(rollRaw.roll) === canonicalJson(expectedRollFromStoredRaw) && rulesRollMatchesRaw;
        assert.equal(
          rollMatchesStoredRawRules,
          true,
          "Roll reveals the stored raw result, which matches the deterministic rules roll",
        );
        const rollExpectedDiceText = rawPending.result.dice.join(", ");
        assert.equal(await textOf("roll-dice"), rollExpectedDiceText, "UI Roll dice match the stored dice");
        assert.equal(
          await textOf("roll-total"),
          String(rawPending.result.total),
          "UI Roll total matches the stored total",
        );
        assert.equal(await textOf("roll-band"), "Miss", "UI Roll band shows Miss");
        const rollBeatTexts = await element.locator('[data-testid="beats"] li').allTextContents();
        assert.equal(rollBeatTexts.length, SCRIPTED_RESPONSES.rollMiss.beats.length, "UI Roll beat count");
        for (const beat of SCRIPTED_RESPONSES.rollMiss.beats) {
          assert.ok(
            rollBeatTexts.some((text) => text.includes(beat.text)),
            `UI Roll shows beat: ${beat.text}`,
          );
        }
        assert.equal(await textOf("play-recap"), SCRIPTED_RESPONSES.rollMiss.recap, "UI Roll recap");
        assert.equal(
          await element.locator('[data-testid="pending-check"]').count(),
          0,
          "pending check panel is gone after Roll",
        );

        const rollParentSnapshot = pendingCorrectionRaw.stateAfter;
        const linkedPressureId = tryOffer.pressureId;
        const parentLinkedPressure = rollParentSnapshot.pressures.find(
          (entry) => entry.id === linkedPressureId,
        );
        assert.ok(parentLinkedPressure, "linked pressure is present in the pre-Roll correction snapshot");
        const advancedPressure = rollRaw.stateAfter.pressures.find((entry) => entry.id === linkedPressureId);
        assert.ok(advancedPressure, "linked pressure is present after Roll");
        assert.deepEqual(
          advancedPressure.clock,
          {
            segments: parentLinkedPressure.clock.segments,
            filled: Math.min(parentLinkedPressure.clock.segments, parentLinkedPressure.clock.filled + 1),
          },
          "linked pressure advances exactly one segment from its captured pre-Roll clock",
        );
        assert.equal(
          advancedPressure.status,
          parentLinkedPressure.status,
          "linked pressure keeps its unresolved status at one segment",
        );
        assert.deepEqual(
          rollRaw.stateAfter.pressures.filter((entry) => entry.id !== linkedPressureId),
          rollParentSnapshot.pressures.filter((entry) => entry.id !== linkedPressureId),
          "every non-linked pressure record and clock is unchanged by Roll",
        );
        const rollParentCauseLog = pendingCorrectionRaw.stateAfter.causeLog;
        assert.deepEqual(
          rollParentCauseLog,
          [expectedTryOffscreenCause],
          "Roll parent keeps the exact Try offscreen cause entry",
        );
        const expectedCauseEntry = {
          storyPoint: tryStoryPoint + 1,
          pressureId: linkedPressureId,
          ref: tryCheckId,
          cause: "check_miss",
          filled: Math.min(parentLinkedPressure.clock.segments, parentLinkedPressure.clock.filled + 1),
          segments: parentLinkedPressure.clock.segments,
        };
        assert.deepEqual(
          rollRaw.stateAfter.causeLog,
          [...rollParentCauseLog, expectedCauseEntry],
          "Roll appends exactly one Miss cause entry to the copied cause log",
        );
        assert.deepEqual(
          rollRaw.stateAfter.carriedEvents,
          [],
          "linked pressure is not triggered before the clock is full",
        );
        const tryRawAfterRoll = await readStoredTurn(tryTurnId, "Try offer after Roll");
        assert.equal(
          canonicalJson(tryRawAfterRoll.stateAfter.pendingCheck),
          canonicalJson(rawPending),
          "raw offering Turn keeps the hidden result after Roll",
        );
        const correctionRawAfterRoll = await readStoredTurn(pendingCorrectionTurnId, "correction after Roll");
        assert.equal(
          canonicalJson(correctionRawAfterRoll.stateAfter.pendingCheck),
          canonicalJson(rawPending),
          "raw correction Turn keeps its copied hidden result after Roll",
        );
        const rollViewResponse = await apiFetch(
          engineBase,
          `/api/tavola/campaigns/${encodeURIComponent(campaignId)}/turns/${encodeURIComponent(rollTurnId)}`,
        );
        assert.equal(rollViewResponse.status, 200, "Roll turn view status");
        assert.deepEqual(
          rollViewResponse.json?.turn?.roll,
          rollDetail.headTurn.roll,
          "public Roll view exposes the same result",
        );
        assert.deepEqual(
          findKeysDeep(rollViewResponse.json, ["rngKey", "seed", "operations", "counters"]),
          [],
          "public Roll view hides internal fields",
        );
        assert.equal(scenarioCount("tryRoll"), countBefore.tryRoll + 1, "Try offer made one provider call");
        assert.equal(scenarioCount("rollMiss"), countBefore.rollMiss + 1, "Roll made one provider call");
        const rollProviderCall = scriptedProvider.callsForScenario("rollMiss").at(-1);
        assert.ok(rollProviderCall, "Roll provider call is recorded");
        assert.equal(rollProviderCall.outcome, "completed", "Roll provider call completed");
        assert.deepEqual(
          rollProviderCall.signals?.checkIds,
          [tryCheckId],
          "Roll prompt carries the pending check id",
        );
        assert.deepEqual(
          rollProviderCall.signals?.revealedDice,
          [{ dice: rawPending.result.dice, total: rawPending.result.total, bandLabel: "Miss" }],
          "Roll prompt carries the stored result as established facts",
        );

        await capture("platform-m2-check-roll-wide.png", '[data-testid="play-turn"]', {
          block: "start",
          mustBeVisible: [
            '[data-testid="roll-result"]',
            '[data-testid="roll-dice"]',
            '[data-testid="roll-total"]',
            '[data-testid="roll-band"]',
          ],
        });
        await setNarrow();
        const narrowRollOverflow = await browserProof.measureTavolaOverflow(page);
        assert.equal(
          narrowRollOverflow.ok,
          true,
          `390px Roll reveal has no horizontal overflow: ${JSON.stringify(narrowRollOverflow)}`,
        );
        await capture("platform-m2-check-roll-390.png", '[data-testid="roll-result"]', {
          block: "center",
          mustBeVisible: [
            '[data-testid="roll-dice"]',
            '[data-testid="roll-total"]',
            '[data-testid="roll-band"]',
          ],
        });
        await setWide();

        await browserProof.reloadTavola(page);
        const rollReloadScreen = await browserProof.waitForTavolaScreen(page);
        assert.equal(rollReloadScreen.screen, "play", "reload restored Play after Roll");
        await browserProof.waitForPlay(page);
        await element.locator('[data-testid="roll-result"]').waitFor({ state: "visible", timeout: 30_000 });
        assert.equal(await textOf("roll-dice"), rollExpectedDiceText, "Roll dice persist after reload");
        assert.equal(
          await textOf("roll-total"),
          String(rawPending.result.total),
          "Roll total persists after reload",
        );
        assert.equal(await textOf("roll-band"), "Miss", "Roll band persists after reload");
        assert.equal(
          await element.locator('[data-testid="pending-check"]').count(),
          0,
          "pending check stays cleared after reload",
        );

        // Same-ID Roll replay after an Engine restart (job eviction) must return
        // the same Turn without a provider call, reroll, or duplicate node.
        const rollRawBeforeRestart = canonicalJson(rollRaw);
        const rollNodeCountBeforeRestart = rollDetail.progress.nodeCount;
        const rollCallsBeforeRestart = scriptedProvider.totalCalls();
        const rollRestart = await restartEngine(engineBase, engineProcess);
        assert.equal(rollRestart.bootIdChanged, true, "Engine restart after Roll changed bootId");
        delete rollRestart.bootIdBefore;
        delete rollRestart.bootIdAfter;
        const rollReplay = await apiFetch(
          engineBase,
          `/api/tavola/campaigns/${encodeURIComponent(campaignId)}/roll`,
          { method: "POST", body: rollRequest },
        );
        assert.equal(rollReplay.status, 200, `Roll replay HTTP status: ${rollReplay.status}`);
        assert.deepEqual(
          rollReplay.json,
          { status: "committed", turnId: rollTurnId },
          "Roll replay returns the same Turn",
        );
        assert.equal(
          scriptedProvider.totalCalls(),
          rollCallsBeforeRestart,
          "Roll replay made no provider call",
        );
        const detailAfterRollReplay = await readCampaignDetail();
        assert.equal(
          detailAfterRollReplay.progress?.headTurnId,
          rollTurnId,
          "Roll replay kept the Roll head",
        );
        assert.equal(
          detailAfterRollReplay.progress?.nodeCount,
          rollNodeCountBeforeRestart,
          "Roll replay added no Progress node",
        );
        assert.equal(detailAfterRollReplay.progress?.inflightJobId, null, "Roll replay left no inflight job");
        const rollRawAfterRestart = await readStoredTurn(rollTurnId, "Roll after replay");
        assert.equal(
          canonicalJson(rollRawAfterRestart),
          rollRawBeforeRestart,
          "raw Roll Turn is byte-identical after replay",
        );
        const rollViewReplay = await apiFetch(
          engineBase,
          `/api/tavola/campaigns/${encodeURIComponent(campaignId)}/turns/${encodeURIComponent(rollTurnId)}`,
        );
        assert.deepEqual(
          rollViewReplay.json?.turn?.roll,
          rollDetail.headTurn.roll,
          "Roll turn view after replay reveals the same stored result once",
        );
        await browserProof.reloadTavola(page);
        const postRestartScreen = await browserProof.waitForTavolaScreen(page);
        assert.equal(postRestartScreen.screen, "play", "reload after Roll restart restored Play");
        await browserProof.waitForPlay(page);
        await element.locator('[data-testid="roll-result"]').waitFor({ state: "visible", timeout: 30_000 });
        assert.equal(await textOf("roll-band"), "Miss", "Roll band persists after restart reload");

        // Second flow: a distinct Try offer, then Back off through Home.
        const try2ActionText = `Slip past the lock keeper along the dark stair. ${SCRIPTED_MARKERS.tryBackOff}`;
        const try2Ui = await browserProof.sendActViaUi(page, { kind: "try", text: try2ActionText });
        const try2TurnId = try2Ui.body.turnId;
        const try2JobId = try2Ui.body.jobId;
        const try2RequestId = try2Ui.body.requestId;
        assert.equal(try2Ui.requestBody?.requestId, try2RequestId, "second Try UI request id");
        assert.equal(
          try2Ui.requestBody?.expectedHeadRequestId,
          rollRequestId,
          "second Try expected head is Roll",
        );
        assert.deepEqual(
          try2Ui.requestBody?.action,
          { kind: "try", text: try2ActionText },
          "second Try UI action payload",
        );
        await element.locator('[data-testid="pending-check"]').waitFor({ state: "visible", timeout: 40_000 });
        const try2Detail = await waitForDetail(
          (detail) =>
            detail.progress?.headTurnId === try2TurnId &&
            detail.progress?.headRequestId === try2RequestId &&
            detail.progress?.inflightJobId === null,
          "second Try offer head",
        );
        assert.equal(try2Detail.progress?.nodeCount, 8, "second Try added the eighth Progress node");
        assert.equal(try2Detail.headTurn?.kind, "act", "second Try head kind");
        const try2StoryPoint = try2Detail.headTurn?.storyPoint;
        assert.equal(try2StoryPoint, tryStoryPoint + 2, "second Try story point");
        assert.deepEqual(
          try2Detail.headTurn?.action,
          { kind: "try", text: try2ActionText },
          "second Try head action",
        );
        const try2Raw = await readStoredTurn(try2TurnId, "second Try offer");
        assert.equal(try2Raw.model?.repairAttempted, false, "second Try did not repair");
        const try2ParentPendingMove = rollRaw.stateAfter.pendingMove;
        assert.ok(try2ParentPendingMove, "second Try parent has the Roll deferred move");
        const try2ParentPressure = rollRaw.stateAfter.pressures.find(
          (entry) => entry.id === try2ParentPendingMove.pressureId,
        );
        assert.ok(try2ParentPressure, "second Try pending move names an existing pressure");
        const expectedTry2OffscreenCause = {
          storyPoint: try2StoryPoint,
          pressureId: try2ParentPendingMove.pressureId,
          ref: try2ParentPendingMove.id,
          cause: "move_offscreen",
          filled: Math.min(try2ParentPressure.clock.segments, try2ParentPressure.clock.filled + 1),
          segments: try2ParentPressure.clock.segments,
        };
        assert.deepEqual(
          try2Raw.stateAfter.causeLog,
          [...rollRaw.stateAfter.causeLog, expectedTry2OffscreenCause],
          "second Try appends the exact move_offscreen cause entry to the Roll cause log",
        );
        assert.equal(try2Raw.stateAfter.pendingMove, null, "second Try offscreen clears pendingMove");
        const try2RngKey = deriveRngKey(seed, try2TurnId);
        const try2CheckId = checkIdFor(try2StoryPoint, try2RngKey);
        const try2Pending = try2Raw.stateAfter.pendingCheck;
        assert.ok(try2Pending, "raw second offering stores pendingCheck");
        assert.equal(try2Pending.id, try2CheckId, "second check id derives from the second Try key");
        assert.notEqual(try2Pending.id, tryCheckId, "second check id differs from the first");
        assert.deepEqual(
          try2Pending.offer,
          SCRIPTED_RESPONSES.tryBackOff.check,
          "second offer is the canned marker response",
        );
        const try2ExpectedResult = rollCheck({
          seed,
          checkId: try2CheckId,
          offer: try2Pending.offer,
          sha256: sha256Hex,
        });
        assert.deepEqual(
          try2Pending.result,
          try2ExpectedResult,
          "second hidden result equals the deterministic rules roll",
        );
        assert.notDeepEqual(
          try2Pending.result,
          rawPending.result,
          "second hidden result differs from the first result",
        );
        assert.equal(try2Pending.result.dice.length, 2, "second check uses two dice");

        const try2DetailResponse = await apiFetch(
          engineBase,
          `/api/tavola/campaigns/${encodeURIComponent(campaignId)}`,
        );
        const try2TurnViewResponse = await apiFetch(
          engineBase,
          `/api/tavola/campaigns/${encodeURIComponent(campaignId)}/turns/${encodeURIComponent(try2TurnId)}`,
        );
        const try2PlansResponse = await apiFetch(
          engineBase,
          `/api/tavola/campaigns/${encodeURIComponent(campaignId)}/plans`,
        );
        const try2JobResponse = await apiFetch(
          engineBase,
          `/api/tavola/jobs/${encodeURIComponent(try2JobId)}`,
        );
        const try2ListResponse = await apiFetch(engineBase, "/api/tavola/campaigns");
        const secondOfferPublicResponses = [
          ["second Try detail", try2DetailResponse],
          ["second Try turn view", try2TurnViewResponse],
          ["second Try plans", try2PlansResponse],
          ["second Try job", try2JobResponse],
          ["second Try list", try2ListResponse],
        ];
        for (const [label, response] of secondOfferPublicResponses) {
          assertNoHiddenCheckLeak(label, response);
        }
        const expectedTry2PublicPending = publicCheckView({
          id: try2CheckId,
          offer: SCRIPTED_RESPONSES.tryBackOff.check,
          rulesVersion: 1,
        });
        const try2PublicPending = try2DetailResponse.json?.headTurn?.stateAfter?.pendingCheck;
        assert.ok(try2PublicPending, "second public pending check is present");
        assert.deepEqual(
          Object.keys(try2PublicPending).sort(),
          ["id", "onCost", "onMiss", "percent", "stake", "tier"],
          "second public pending check uses the allow-list",
        );
        assert.equal(try2PublicPending.id, try2CheckId, "second public pending check id");
        assert.deepEqual(
          try2PublicPending,
          expectedTry2PublicPending,
          "second public pending check matches the public check view",
        );
        assert.deepEqual(
          try2PublicPending.percent,
          { success: 17, cost: 42, miss: 41 },
          "2d6 whole percentages for the second offer",
        );
        assert.equal(await textOf("check-action"), `Your action: ${try2ActionText}`, "UI second action line");
        assert.equal(
          await element.locator('[data-testid="check-tier"]').count(),
          0,
          "UI omits the tier row for the second non-tier offer",
        );
        assert.equal(await textOf("check-label-miss"), "Miss", "UI second miss label");
        assert.equal(
          await textOf("check-percent-miss"),
          `${try2PublicPending.percent.miss}%`,
          "UI second miss percent",
        );
        assert.equal(await textOf("check-label-cost"), "Success, but…", "UI second cost band label");
        assert.equal(
          await textOf("check-percent-cost"),
          `${try2PublicPending.percent.cost}%`,
          "UI second cost percent",
        );
        assert.equal(
          await textOf("check-detail-miss"),
          SCRIPTED_RESPONSES.tryBackOff.check.onMiss,
          "UI second miss detail",
        );
        assert.equal(
          await textOf("check-stake"),
          SCRIPTED_RESPONSES.tryBackOff.check.stake,
          "UI second stake",
        );
        assert.equal(
          await element.locator('[data-testid="check-pressure"]').count(),
          0,
          "second check panel hides linked pressure",
        );
        const try2PanelText = await element.locator('[data-testid="pending-check"]').innerText();
        assert.equal(try2PanelText.includes("pressure:"), false, "second check panel hides pressure ids");
        assert.equal(
          try2PanelText.includes("The Dark Tower"),
          false,
          "second check panel hides pressure names",
        );
        assert.equal(
          scenarioCount("tryBackOff"),
          countBefore.tryBackOff + 1,
          "second Try made one provider call",
        );
        const try2ProviderCall = scriptedProvider.callsForScenario("tryBackOff").at(-1);
        assert.ok(try2ProviderCall, "second Try provider call is recorded");
        assert.equal(try2ProviderCall.outcome, "completed", "second Try provider call completed");
        assert.deepEqual(
          try2ProviderCall.signals?.revealedDice,
          [],
          "second Try prompt has no revealed dice block",
        );
        assert.deepEqual(
          try2ProviderCall.signals?.rollSummaries,
          [{ dice: rawPending.result.dice, total: rawPending.result.total, bandLabel: "Miss" }],
          "second Try prompt observes the first revealed Roll summary",
        );

        const backOffResponsePromise = page.waitForResponse(
          (candidate) => {
            const pathname = new URL(candidate.url()).pathname;
            return (
              candidate.request().method() === "POST" &&
              /^\/api\/tavola\/campaigns\/[^/]+\/back-off$/u.test(pathname)
            );
          },
          { timeout: 30_000 },
        );
        const secondBackOffButton = element.locator('[data-testid="check-back-off"]');
        assert.equal(
          ((await secondBackOffButton.textContent()) ?? "").trim(),
          "Back off",
          "Back off control label",
        );
        await secondBackOffButton.click();
        const backOffResponse = await backOffResponsePromise;
        const backOffResponseBody = await backOffResponse.json();
        const backOffRequest = backOffResponse.request().postDataJSON();
        assert.equal(
          backOffResponse.status(),
          202,
          `UI Back off start status: ${backOffResponse.status()} ${JSON.stringify(backOffResponseBody)}`,
        );
        const backOffTurnId = backOffResponseBody.turnId;
        const backOffRequestId = backOffResponseBody.requestId;
        const backOffJobId = backOffResponseBody.jobId;
        assert.equal(backOffRequest?.requestId, backOffRequestId, "Back off UI request id");
        assert.equal(
          backOffRequest?.expectedHeadRequestId,
          try2RequestId,
          "Back off expected head is the second Try offer",
        );
        assert.equal(backOffRequest?.checkId, try2CheckId, "Back off UI check id");
        await element
          .locator('[data-testid="back-off-result"]')
          .waitFor({ state: "visible", timeout: 40_000 });
        const backOffDetail = await waitForDetail(
          (detail) =>
            detail.progress?.headTurnId === backOffTurnId &&
            detail.progress?.headRequestId === backOffRequestId &&
            detail.progress?.inflightJobId === null,
          "Back off head",
        );
        assert.equal(backOffDetail.progress?.nodeCount, 9, "Back off added the ninth Progress node");
        assert.equal(backOffDetail.headTurn?.kind, "back_off", "Back off head kind");
        assert.equal(backOffDetail.headTurn?.storyPoint, try2StoryPoint + 1, "Back off story point");
        assert.equal(backOffDetail.headTurn?.parentId, try2TurnId, "Back off parent is the second Try offer");
        assert.equal(
          backOffDetail.headTurn?.stateAfter?.pendingCheck,
          null,
          "Back off clears pendingCheck publicly",
        );
        assert.deepEqual(
          backOffDetail.headTurn?.backOff,
          { checkId: try2CheckId },
          "public Back off identity",
        );
        assert.equal(backOffDetail.headTurn?.roll, null, "public Back off has no roll");
        assert.equal(
          backOffDetail.headTurn?.beats?.length,
          SCRIPTED_RESPONSES.backOff.beats.length,
          "public Back off carries narration beats",
        );
        const backOffRaw = await readStoredTurn(backOffTurnId, "Back off");
        assert.equal(backOffRaw.kind, "back_off", "raw Back off kind");
        assert.deepEqual(backOffRaw.backOff, { checkId: try2CheckId }, "raw Back off marker");
        assert.equal(backOffRaw.roll, null, "raw Back off roll is null");
        assert.equal(backOffRaw.response.check, undefined, "raw Back off response has no check");
        assert.equal(backOffRaw.stateAfter.pendingCheck, null, "raw Back off clears pendingCheck");
        assert.deepEqual(
          findKeysDeep(backOffRaw, hiddenCheckKeys),
          [],
          "raw Back off Turn has no dice, total, band, or result keys",
        );
        for (const literal of ['"dice"', '"total"', '"band"']) {
          assert.equal(
            JSON.stringify(backOffRaw).includes(literal),
            false,
            `raw Back off Turn JSON has no ${literal}`,
          );
        }
        assert.deepEqual(
          backOffRaw.stateAfter.causeLog,
          try2Raw.stateAfter.causeLog,
          "Back off adds no cause log entry to its second Try parent",
        );
        assert.deepEqual(
          backOffRaw.stateAfter.pressures.map((entry) => ({
            id: entry.id,
            clock: entry.clock,
            status: entry.status,
          })),
          try2Raw.stateAfter.pressures.map((entry) => ({
            id: entry.id,
            clock: entry.clock,
            status: entry.status,
          })),
          "Back off changes no pressure clocks from its second Try parent",
        );
        assert.deepEqual(backOffRaw.stateAfter.carriedEvents, [], "Back off carries no triggered event");
        const try2RawAfterBackOff = await readStoredTurn(try2TurnId, "second Try offer after Back off");
        assert.equal(
          canonicalJson(try2RawAfterBackOff.stateAfter.pendingCheck),
          canonicalJson(try2Pending),
          "raw parent offering Turn still stores the abandoned hidden result",
        );
        const try1RawAfterBackOff = await readStoredTurn(tryTurnId, "first Try offer after Back off");
        assert.equal(
          canonicalJson(try1RawAfterBackOff.stateAfter.pendingCheck),
          canonicalJson(rawPending),
          "raw first offering Turn still stores its revealed result",
        );
        const correctionRawAfterBackOff = await readStoredTurn(
          pendingCorrectionTurnId,
          "pending correction after Back off",
        );
        assert.equal(
          canonicalJson(correctionRawAfterBackOff.stateAfter.pendingCheck),
          canonicalJson(rawPending),
          "raw correction Turn still stores its copied result",
        );

        const backOffTurnViewResponse = await apiFetch(
          engineBase,
          `/api/tavola/campaigns/${encodeURIComponent(campaignId)}/turns/${encodeURIComponent(backOffTurnId)}`,
        );
        const backOffDetailResponse = await apiFetch(
          engineBase,
          `/api/tavola/campaigns/${encodeURIComponent(campaignId)}`,
        );
        const backOffPlansResponse = await apiFetch(
          engineBase,
          `/api/tavola/campaigns/${encodeURIComponent(campaignId)}/plans`,
        );
        const backOffJobResponse = await apiFetch(
          engineBase,
          `/api/tavola/jobs/${encodeURIComponent(backOffJobId)}`,
        );
        const backOffListResponse = await apiFetch(engineBase, "/api/tavola/campaigns");
        const try2TurnAfterBackOffView = await apiFetch(
          engineBase,
          `/api/tavola/campaigns/${encodeURIComponent(campaignId)}/turns/${encodeURIComponent(try2TurnId)}`,
        );
        const backOffPublicResponses = [
          ["Back off turn view", backOffTurnViewResponse],
          ["campaign detail after Back off", backOffDetailResponse],
          ["plans after Back off", backOffPlansResponse],
          ["Back off job", backOffJobResponse],
          ["campaign list after Back off", backOffListResponse],
          ["second Try turn view after Back off", try2TurnAfterBackOffView],
        ];
        for (const [label, response] of backOffPublicResponses) {
          assertNoHiddenCheckLeak(label, response);
        }
        assert.equal(backOffTurnViewResponse.json?.turn?.kind, "back_off", "Back off view kind");
        assert.equal(backOffTurnViewResponse.json?.turn?.roll, null, "Back off view roll is null");
        assert.deepEqual(
          backOffTurnViewResponse.json?.turn?.backOff,
          { checkId: try2CheckId },
          "Back off view carries only the check id",
        );
        assert.equal(
          backOffTurnViewResponse.json?.turn?.stateAfter?.pendingCheck,
          null,
          "Back off view pendingCheck is null",
        );
        const publicTry2Pending = try2TurnAfterBackOffView.json?.turn?.stateAfter?.pendingCheck;
        assert.ok(publicTry2Pending, "historic second offering view keeps only the public offer");
        assert.deepEqual(
          Object.keys(publicTry2Pending).sort(),
          ["id", "onCost", "onMiss", "percent", "stake", "tier"],
          "historic offering public pending check uses the allow-list",
        );
        assert.deepEqual(
          publicTry2Pending,
          expectedTry2PublicPending,
          "historic offering public pending check matches the public check view",
        );
        assert.equal(
          JSON.stringify(try2TurnAfterBackOffView.json).includes(JSON.stringify(try2Pending.result.dice)),
          false,
          "historic offering public view hides the abandoned dice",
        );
        assert.equal(
          /pressure:\d+/u.test(JSON.stringify(try2TurnAfterBackOffView.json)),
          false,
          "historic offering public view hides pressure ids",
        );

        assert.equal(
          await element.locator('[data-testid="pending-check"]').count(),
          0,
          "pending check panel is gone after Back off",
        );
        assert.equal(
          await element.locator('[data-testid="roll-result"]').count(),
          0,
          "no roll reveal after Back off",
        );
        assert.equal(
          await element.locator('[data-testid="roll-dice"]').count(),
          0,
          "no dice shown after Back off",
        );
        assert.equal(
          await element.locator('[data-testid="roll-total"]').count(),
          0,
          "no total shown after Back off",
        );
        assert.equal(
          await element.locator('[data-testid="roll-band"]').count(),
          0,
          "no band shown after Back off",
        );
        const backOffSectionText = (
          (await element.locator('[data-testid="back-off-result"]').textContent()) ?? ""
        ).trim();
        assert.ok(backOffSectionText.includes("Backed off"), "UI Back off heading");
        assert.ok(
          backOffSectionText.includes("You withdrew from the check. No dice were revealed."),
          "UI Back off no-dice narration",
        );
        const backOffBeatTexts = await element.locator('[data-testid="beats"] li').allTextContents();
        assert.equal(
          backOffBeatTexts.length,
          SCRIPTED_RESPONSES.backOff.beats.length,
          "UI Back off beat count",
        );
        for (const beat of SCRIPTED_RESPONSES.backOff.beats) {
          assert.ok(
            backOffBeatTexts.some((text) => text.includes(beat.text)),
            `UI Back off shows beat: ${beat.text}`,
          );
        }
        assert.equal(await textOf("play-recap"), SCRIPTED_RESPONSES.backOff.recap, "UI Back off recap");
        assert.equal(
          await element.locator('[data-testid="turn-action"]').count(),
          0,
          "Back off has no action line",
        );
        assert.equal(
          await element.locator('[data-testid="composer-blocked"]').count(),
          0,
          "composer unblocked after Back off",
        );
        assert.equal(
          await element.locator('[data-testid="composer-text"]').isDisabled(),
          false,
          "composer text enabled after Back off",
        );
        for (const kind of ["say", "do", "try"]) {
          assert.equal(
            await element.locator(`[data-testid="composer-kind-${kind}"]`).isDisabled(),
            false,
            `composer ${kind} enabled after Back off`,
          );
        }
        assert.equal(scenarioCount("backOff"), countBefore.backOff + 1, "Back off made one provider call");
        const backOffProviderCall = scriptedProvider.callsForScenario("backOff").at(-1);
        assert.ok(backOffProviderCall, "Back off provider call is recorded");
        assert.equal(backOffProviderCall.outcome, "completed", "Back off provider call completed");
        assert.deepEqual(
          backOffProviderCall.signals?.revealedDice,
          [],
          "Back off prompt has no revealed dice block",
        );
        assert.deepEqual(
          backOffProviderCall.signals?.rollSummaries,
          [{ dice: rawPending.result.dice, total: rawPending.result.total, bandLabel: "Miss" }],
          "Back off prompt contains only the earlier resolved Roll summary",
        );
        assert.deepEqual(
          backOffProviderCall.signals?.checkIds,
          [try2CheckId],
          "Back off prompt names only the pending check id",
        );

        await capture("platform-m2-check-backoff-wide.png", '[data-testid="play-turn"]', {
          block: "start",
          mustBeVisible: ['[data-testid="back-off-result"]', '[data-testid="beats"]'],
        });

        await browserProof.reloadTavola(page);
        const backOffReloadScreen = await browserProof.waitForTavolaScreen(page);
        assert.equal(backOffReloadScreen.screen, "play", "reload after Back off restored Play");
        await browserProof.waitForPlay(page);
        await element
          .locator('[data-testid="back-off-result"]')
          .waitFor({ state: "visible", timeout: 30_000 });
        assert.equal(
          await element.locator('[data-testid="pending-check"]').count(),
          0,
          "pending check stays cleared after Back off reload",
        );
        assert.equal(
          await element.locator('[data-testid="roll-result"]').count(),
          0,
          "Back off reload shows no roll result",
        );
        const reloadedBackOffText = (
          (await element.locator('[data-testid="back-off-result"]').textContent()) ?? ""
        ).trim();
        assert.ok(reloadedBackOffText.includes("Backed off"), "Back off result persists after reload");
        assert.equal(
          await textOf("play-recap"),
          SCRIPTED_RESPONSES.backOff.recap,
          "Back off recap persists after reload",
        );
        const backOffBeatTextsAfterReload = await element
          .locator('[data-testid="beats"] li')
          .allTextContents();
        assert.equal(
          backOffBeatTextsAfterReload.length,
          SCRIPTED_RESPONSES.backOff.beats.length,
          "Back off narration persists after reload",
        );
        const detailAfterReload = await readCampaignDetail();
        assert.equal(
          detailAfterReload.progress?.headTurnId,
          backOffTurnId,
          "Back off head persists after reload",
        );
        assert.equal(detailAfterReload.progress?.nodeCount, 9, "Back off node count persists after reload");

        // Same-ID Back off replay after an Engine restart.
        const backOffRawBeforeRestart = canonicalJson(backOffRaw);
        const backOffCallsBeforeReplay = scriptedProvider.totalCalls();
        const backOffRestart = await restartEngine(engineBase, engineProcess);
        assert.equal(backOffRestart.bootIdChanged, true, "Engine restart after Back off changed bootId");
        delete backOffRestart.bootIdBefore;
        delete backOffRestart.bootIdAfter;
        const backOffReplay = await apiFetch(
          engineBase,
          `/api/tavola/campaigns/${encodeURIComponent(campaignId)}/back-off`,
          { method: "POST", body: backOffRequest },
        );
        assert.equal(backOffReplay.status, 200, `Back off replay HTTP status: ${backOffReplay.status}`);
        assert.deepEqual(
          backOffReplay.json,
          { status: "committed", turnId: backOffTurnId },
          "Back off replay returns the same Turn",
        );
        assert.equal(
          scriptedProvider.totalCalls(),
          backOffCallsBeforeReplay,
          "Back off replay made no provider call",
        );
        const detailAfterBackOffReplay = await readCampaignDetail();
        assert.equal(
          detailAfterBackOffReplay.progress?.headTurnId,
          backOffTurnId,
          "Back off replay kept the head",
        );
        assert.equal(
          detailAfterBackOffReplay.progress?.nodeCount,
          9,
          "Back off replay added no Progress node",
        );
        const backOffRawAfterReplay = await readStoredTurn(backOffTurnId, "Back off after replay");
        assert.equal(
          canonicalJson(backOffRawAfterReplay),
          backOffRawBeforeRestart,
          "raw Back off Turn is byte-identical after replay",
        );

        assert.equal(countPageRequests("POST", turnsPathPattern), 2, "Play UI sent two Try actions");
        assert.equal(countPageRequests("POST", correctionsPathPattern), 1, "Play UI sent one correction");
        assert.equal(countPageRequests("POST", rollPathPattern), 1, "Play UI sent one Roll");
        assert.equal(countPageRequests("POST", backOffPathPattern), 1, "Play UI sent one Back off");
        for (const name of ["opening", "delay", "invalid", "act1", "act2"]) {
          assert.equal(scenarioCount(name), countBefore[name], `${name} provider calls are unchanged`);
        }
        assert.equal(
          scriptedProvider.totalCalls(),
          countBefore.total + 4,
          "scripted checks made four provider calls",
        );
        page.off("request", onPageRequest);
        const providerSummary = scriptedProvider.summary();
        const promptObservation = {
          rollMiss: {
            scenario: "rollMiss",
            checkIds: rollProviderCall.signals?.checkIds ?? [],
            revealedDice: rollProviderCall.signals?.revealedDice ?? [],
          },
          tryBackOff: {
            scenario: "tryBackOff",
            checkIds: try2ProviderCall.signals?.checkIds ?? [],
            revealedDice: try2ProviderCall.signals?.revealedDice ?? [],
            rollSummaries: try2ProviderCall.signals?.rollSummaries ?? [],
          },
          backOff: {
            scenario: "backOff",
            checkIds: backOffProviderCall.signals?.checkIds ?? [],
            revealedDice: backOffProviderCall.signals?.revealedDice ?? [],
            rollSummaries: backOffProviderCall.signals?.rollSummaries ?? [],
          },
        };
        return {
          summary:
            "On the same scripted campaign, Play sent a Try action and committed a valid stored check offer with the public check view before Roll. The check panel showed the title, your action, stake, band labels, whole percentages, and cost and miss text with no tier row for a non-tier offer and no formula, thresholds, or linked pressure. Normal responses hid check mechanics, dice, total, and band while the raw offering Turn kept the result. Pending Say, Do, and Try were refused with check_pending and the composer was disabled. A UI correction copied pendingCheck byte-for-byte with no model call and stayed redacted; Roll then ran from the correction head by keyboard, revealed the stored Miss result, cleared pendingCheck, advanced the linked pressure once with a cause entry, survived reload and same-ID replay after an Engine restart, and appeared in the next provider prompt. A second distinct Try offer was then resolved through Back off with no hidden result leak in raw or public views, the reload view, or the Back off provider prompt. With GM notes off, Setup, Play with a pending check, World, and People with a correction open showed no GM state in visible page text.",
          campaignId,
          campaignTitle,
          connection: {
            id: connection.id,
            displayName: connection.displayName,
            model: SCRIPTED_MODEL_ID,
          },
          cp1HiddenState: {
            gmNotesToggleOff: true,
            visibleTextHasNoGmState: true,
            gmValuesChecked: hiddenGmValues.size,
            screenshots: [
              "platform-m3-cp1-setup.png",
              "platform-m3-cp1-play-pending-check.png",
              "platform-m3-cp1-world.png",
              "platform-m3-cp1-people-correction.png",
            ],
          },
          tryOffer: {
            turnId: tryTurnId,
            requestId: tryRequestId,
            jobId: tryJobId,
            storyPoint: tryStoryPoint,
            checkId: tryCheckId,
            offer: { ...tryOffer },
            publicCheck: { ...publicPending },
            rawStorage: {
              resultStoredInRawOffer: rawResultStoredInOffer,
              rulesRollMatchesRaw,
              band: rawPending.result.band,
              diceCount: rawPending.result.dice.length,
            },
            ui: {
              title: "The GM calls for a roll",
              action: `Your action: ${tryActionText}`,
              tierOmitted: true,
              stake: tryOffer.stake,
              bands: bandExpectations.map((entry) => ({
                key: entry.key,
                label: entry.label,
                percent: entry.percent,
                detail: entry.detail,
              })),
              composerBlocked: true,
              controlsLabeled: true,
            },
          },
          pendingRedaction: {
            responses: pendingPublicResponses.map(([label]) => label),
            hiddenKeys: hiddenCheckKeys,
            foundPaths: [],
          },
          blocking: {
            attempts: blockedAttempts,
            providerCallsUnchanged: true,
            headUnchanged: true,
            nodeCountUnchanged: true,
          },
          pendingCorrection: {
            turnId: pendingCorrectionTurnId,
            requestId: pendingCorrectionRequestId,
            edit: { kind: "npc", id: "npc:2", field: "summary" },
            providerCalls: correctionProviderCalls,
            rawPendingCheckDeepEqual: true,
            rawPendingCheckBytesEqual: true,
            publicRedacted: true,
            storyPoint: pendingCorrectionRaw.storyPoint,
            inheritedRngKey: pendingCorrectionRaw.stateAfter.rngKey === tryRaw.stateAfter.rngKey,
            headRolledFromCorrection: true,
          },
          roll: {
            turnId: rollTurnId,
            requestId: rollRequestId,
            jobId: rollJobId,
            storyPoint: rollRaw.storyPoint,
            parentId: rollRaw.parentId,
            revealed: {
              dice: [...rawPending.result.dice],
              total: rawPending.result.total,
              band: rawPending.result.band,
              bandLabel: "Miss",
            },
            expectedFromStoredRawRules: rollMatchesStoredRawRules,
            clearedPendingCheck: true,
            linkedPressure: {
              id: linkedPressure.id,
              name: linkedPressure.name,
              clockBefore: { ...parentLinkedPressure.clock },
              clockAfter: { ...advancedPressure.clock },
              statusAfter: advancedPressure.status,
            },
            causeLogEntry: { ...expectedCauseEntry },
            carriedEvents: [],
            fullClockTriggerCoveredByHostTests: [
              "tests/check.test.mjs: roll reveals the stored result exactly, advances a linked miss once, and carries a full clock",
              "tests/turns-host.test.mjs: a linked Miss advances the pressure clock once and carries a full-clock trigger to the next Act",
            ],
            ui: {
              rollDice: rollExpectedDiceText,
              rollTotal: String(rawPending.result.total),
              rollBand: "Miss",
              beatsCount: rollBeatTexts.length,
              keyboardActivated: true,
              reloadPersisted: true,
            },
            providerPromptObservation: promptObservation.rollMiss,
          },
          rollReplay: {
            bootIdChanged: true,
            status: rollReplay.status,
            body: rollReplay.json,
            sameTurnId: rollReplay.json?.turnId === rollTurnId,
            providerCallsUnchanged: true,
            nodeCountUnchanged: true,
            rawTurnByteIdentical: true,
          },
          secondOffer: {
            turnId: try2TurnId,
            requestId: try2RequestId,
            jobId: try2JobId,
            storyPoint: try2StoryPoint,
            checkId: try2CheckId,
            distinctCheckId: try2CheckId !== tryCheckId,
            distinctHiddenResult: true,
            offer: { ...SCRIPTED_RESPONSES.tryBackOff.check },
            publicCheck: { ...try2PublicPending },
            rawPendingStored: true,
            publicRedacted: true,
            providerPromptObservation: promptObservation.tryBackOff,
          },
          backOff: {
            turnId: backOffTurnId,
            requestId: backOffRequestId,
            jobId: backOffJobId,
            storyPoint: backOffRaw.storyPoint,
            parentId: backOffRaw.parentId,
            clearedPendingCheck: true,
            rawTurnLeakScan: {
              hiddenKeys: hiddenCheckKeys,
              foundPaths: [],
              rawTextHasResultKeys: false,
            },
            publicResponsesScanned: backOffPublicResponses.map(([label]) => label),
            publicLeakFoundPaths: [],
            rawOfferingRetainsHiddenResult: true,
            rawCorrectionRetainsHiddenResult: true,
            pressuresUnchanged: true,
            causeLogUnchanged: true,
            providerPromptObservation: promptObservation.backOff,
            ui: {
              backedOffHeadingVisible: true,
              noDiceRows: true,
              beatsCount: backOffBeatTexts.length,
              composerUnblocked: true,
              reloadPersisted: true,
            },
          },
          backOffReplay: {
            bootIdChanged: true,
            status: backOffReplay.status,
            body: backOffReplay.json,
            sameTurnId: backOffReplay.json?.turnId === backOffTurnId,
            providerCallsUnchanged: true,
            rawTurnByteIdentical: true,
          },
          providerCalls: providerSummary,
          screenshotChecks,
          screenshots,
        };
      },
    );

    await runStep(
      "scripted_world_moves",
      "Scripted provider: unrequested world moves, deferred and shown acknowledgements, full-clock trigger, correction copy, replay, and navigation purity",
      async () => {
        const page = browserState.page;
        assert.ok(page, "browser page is open");
        const element = page.locator("marinara-capability-tavola").first();
        const connection = await ensureScriptedProviderAndConnection();
        const connectionId = connection.id;
        const connectionDisplayName = connection.displayName;

        const screenshotChecks = [];
        const screenshots = [];
        const capture = async (name, selector, options = {}) => {
          const check = await browserProof.captureTavolaScreenshot(
            page,
            path.join(evidenceDir, name),
            selector,
            options,
          );
          screenshotChecks.push({ name, selector, ...check });
          screenshots.push(name);
          return check;
        };
        const setNarrow = async () => {
          await page.setViewportSize({ width: 390, height: 844 });
          await delay(400);
          await browserProof.closeMobileSidebar(page);
        };
        const setWide = async () => {
          await page.setViewportSize({ width: 1440, height: 900 });
          await delay(300);
        };
        await setWide();

        const pageRequests = [];
        const onPageRequest = (request) => {
          try {
            const url = new URL(request.url());
            if (url.protocol === "http:" || url.protocol === "https:") {
              pageRequests.push({ method: request.method(), path: url.pathname });
            }
          } catch {
            // Ignore non-HTTP requests.
          }
        };
        page.on("request", onPageRequest);
        const plansPathPattern = /^\/api\/tavola\/campaigns\/[^/]+\/plans$/u;
        const countPageRequests = (method, pattern) =>
          pageRequests.filter((entry) => entry.method === method && pattern.test(entry.path)).length;

        await browserProof.reloadTavola(page);
        await browserProof.waitForTavolaScreen(page);
        await browserProof.backToCampaigns(page);
        await browserProof.newCampaignViaUi(page);

        const campaignTitle = "The Lantern Tide Moves";
        const campaignPremise = `A fogbound harbor waits beneath a dark lantern tower while the tide climbs the quay. ${SCRIPTED_MARKERS.opening}`;
        await browserProof.fillSetupFields(page, {
          title: campaignTitle,
          premise: campaignPremise,
          tone: "tense and watchful",
          writingDirections: "Keep the harbor tide and the lantern tower in clear view.",
          playerName: "Mara",
          playerDescription: "A ferry pilot with a brass harbor key and a steady hand.",
          contentBoundaries: "Stormbound harbor mystery.\n\nNo graphic injury.",
        });
        const picked = await browserProof.selectConnectionViaUi(page, connectionDisplayName);
        assert.equal(picked.connectionText, SCRIPTED_MODEL_ID, "world moves Connection model selected");
        const started = await browserProof.startCampaignViaUi(page);
        const campaignId = started.createBody.campaign.id;
        const openingTurnId = started.openingBody.turnId;
        assert.match(campaignId, /^tavola:campaign:/u, "world moves campaign id");
        assert.ok(
          typeof openingTurnId === "string" && openingTurnId.length > 0,
          "world moves opening turn id",
        );
        await browserProof.waitForPlay(page);
        await element.locator('[data-testid="choice-0"]').waitFor({ state: "visible", timeout: 30_000 });

        const readCampaignDetail = async () => {
          const response = await apiFetch(
            engineBase,
            `/api/tavola/campaigns/${encodeURIComponent(campaignId)}`,
          );
          assert.equal(response.status, 200, `world moves detail status: ${response.status}`);
          return response.json;
        };
        const waitForDetail = async (predicate, label, timeoutMs = 25_000) => {
          const deadline = Date.now() + timeoutMs;
          let last = null;
          while (Date.now() < deadline) {
            last = await readCampaignDetail();
            if (predicate(last)) return last;
            await delay(200);
          }
          throw new Error(
            `Campaign detail did not reach ${label}; head ${last?.progress?.headTurnId}, nodes ${last?.progress?.nodeCount}`,
          );
        };
        const readStoredTurn = async (turnId, label) => {
          let row = null;
          await waitForCondition(
            async () => {
              row = await readStoredDocument("turn", turnId);
              return Boolean(row);
            },
            10_000,
            `${label}: stored turn was not found on disk`,
          );
          return parseStoredData(row);
        };
        const readStoredProgress = async (label) => {
          const progressId = campaignId.replace("tavola:campaign:", "tavola:progress:");
          let row = null;
          await waitForCondition(
            async () => {
              row = await readStoredDocument("progress", progressId);
              return Boolean(row);
            },
            10_000,
            `${label}: stored progress was not found on disk`,
          );
          return parseStoredData(row);
        };
        const readRawCampaign = async () => {
          const row = await readStoredDocument("campaign", campaignId);
          assert.ok(row, "world moves raw campaign document on disk");
          const data = parseStoredData(row);
          assert.match(data?.seed ?? "", /^[0-9a-f]{32}$/u, "world moves raw campaign seed");
          return data;
        };

        const openingDetail = await waitForDetail(
          (detail) =>
            detail.progress?.headTurnId === openingTurnId &&
            detail.headTurn?.id === openingTurnId &&
            detail.progress?.inflightJobId === null,
          "world moves opening head",
        );
        assert.equal(openingDetail.state, "active", "world moves campaign active after opening");
        const openingRaw = await readStoredTurn(openingTurnId, "world moves opening");
        const rawCampaign = await readRawCampaign();
        const seed = rawCampaign.seed;
        assert.equal(openingRaw.storyPoint, 1, "world moves opening story point");
        assert.equal(openingRaw.stateAfter.pendingMove, null, "opening has no pending move");
        assert.deepEqual(openingRaw.stateAfter.causeLog, [], "opening has an empty cause log");
        assert.deepEqual(openingRaw.stateAfter.carriedEvents, [], "opening has no carried events");
        const risingTide = openingRaw.stateAfter.pressures.find((entry) => entry.id === "pressure:1");
        assert.ok(risingTide, "opening creates pressure:1");
        assert.equal(risingTide.name, "The Rising Tide", "pressure:1 name");
        assert.equal(risingTide.cadence, 3, "pressure:1 cadence");
        assert.deepEqual(risingTide.clock, { segments: 4, filled: 0 }, "pressure:1 opening clock");
        assert.equal(risingTide.lastMoveStoryPoint, 1, "pressure:1 last move story point");
        assert.equal(risingTide.nudgedStoryPoint, null, "pressure:1 opening nudge is null");
        const nudgeSign = SCRIPTED_RESPONSES.worldNudge.changes.pressures[0].changes.sign;

        const recomputeMove = (parentSnapshot, storyPoint, label) => {
          const rules = rulesForVersion(RULES_VERSION);
          assert.ok(rules, `${label}: rules table resolves`);
          const delivered = deliveredMoveForTurn({
            parent: parentSnapshot,
            storyPoint,
            rulesVersion: RULES_VERSION,
            rules,
            seed,
            sha256: sha256Hex,
          });
          assert.equal(delivered.ok, true, `${label}: deterministic move selection succeeded`);
          return delivered.move;
        };
        const sendWorldAct = async (label, actionText) => {
          const beforeCalls = scriptedProvider.totalCalls();
          const ui = await browserProof.sendActViaUi(page, { kind: "say", text: actionText });
          const turnId = ui.body.turnId;
          const requestId = ui.body.requestId;
          const jobId = ui.body.jobId;
          assert.ok(typeof turnId === "string" && turnId.length > 0, `${label} turn id`);
          await browserProof.waitForPlayAction(page, actionText, 40_000);
          const detail = await waitForDetail(
            (entry) =>
              entry.progress?.headTurnId === turnId &&
              entry.progress?.headRequestId === requestId &&
              entry.progress?.inflightJobId === null,
            `${label} head`,
          );
          const raw = await readStoredTurn(turnId, label);
          assert.equal(scriptedProvider.totalCalls(), beforeCalls + 1, `${label}: made one provider call`);
          return { ui, turnId, requestId, jobId, detail, raw };
        };
        const copyProjection = (snapshot) => ({
          pendingMove: snapshot.pendingMove,
          clocks: snapshot.pressures.map((entry) => ({
            id: entry.id,
            clock: entry.clock,
            status: entry.status,
          })),
          causeLog: snapshot.causeLog.map((entry) => ({ ...entry })),
          carriedEvents: snapshot.carriedEvents.map((entry) => ({ ...entry })),
        });
        const assertCorrectionCopy = (label, parentSnapshot, correctionSnapshot) => {
          assert.equal(
            canonicalJson(copyProjection(correctionSnapshot)),
            canonicalJson(copyProjection(parentSnapshot)),
            `${label}: correction copies pendingMove, clocks, causeLog, and carriedEvents byte-for-byte`,
          );
        };
        const saveNpcSummaryCorrection = async (label, nextSummary) => {
          const beforeCalls = scriptedProvider.totalCalls();
          await browserProof.openCampaignTab(page, "people");
          const npcDetails = element.locator('[data-testid="correction-details-npc-2"]');
          await npcDetails.locator("summary").click();
          const summaryField = element.locator('[data-testid="correction-field-npc-2-summary"]');
          await summaryField.waitFor({ state: "visible", timeout: 10_000 });
          await summaryField.fill(nextSummary);
          const responsePromise = page.waitForResponse(
            (candidate) => {
              const pathname = new URL(candidate.url()).pathname;
              return (
                candidate.request().method() === "POST" &&
                /^\/api\/tavola\/campaigns\/[^/]+\/corrections$/u.test(pathname)
              );
            },
            { timeout: 30_000 },
          );
          await element.locator('[data-testid="correction-save-npc-2"]').click();
          const response = await responsePromise;
          const body = await response.json();
          assert.equal(
            response.status(),
            200,
            `${label} correction status: ${response.status()} ${JSON.stringify(body)}`,
          );
          assert.equal(body?.status, "committed", `${label} correction committed`);
          const turnId = body.turnId;
          assert.ok(typeof turnId === "string" && turnId.length > 0, `${label} correction turn id`);
          const requestId = response.request().postDataJSON()?.requestId;
          const detail = await waitForDetail(
            (entry) =>
              entry.progress?.headTurnId === turnId &&
              entry.progress?.headRequestId === requestId &&
              entry.progress?.inflightJobId === null,
            `${label} correction head`,
          );
          const raw = await readStoredTurn(turnId, label);
          assert.equal(
            scriptedProvider.totalCalls(),
            beforeCalls,
            `${label}: correction made no provider call`,
          );
          assert.equal(raw.kind, "correction", `${label} raw kind`);
          assert.equal(raw.model, null, `${label} stores a null model`);
          return { turnId, requestId, detail, raw };
        };

        // Act 1 nudges pressure:1 with an accepted sign update and delivers no move.
        const act1Text = `Watch the quay stones. ${SCRIPTED_MARKERS.worldNudge}`;
        const act1 = await sendWorldAct("Act 1 nudge", act1Text);
        assert.equal(act1.raw.storyPoint, 2, "Act 1 story point");
        const act1Delivered = recomputeMove(openingRaw.stateAfter, 2, "Act 1");
        assert.equal(act1Delivered, null, "Act 1 has no eligible pressure move");
        assert.equal(act1.raw.move ?? null, null, "Act 1 stores no world move");
        const act1Snap = act1.raw.stateAfter;
        assert.equal(act1Snap.pendingMove, null, "Act 1 has no pending move");
        assert.deepEqual(act1Snap.causeLog, [], "Act 1 records no cause");
        assert.deepEqual(act1Snap.carriedEvents, [], "Act 1 carries no event");
        const act1Tide = act1Snap.pressures.find((entry) => entry.id === "pressure:1");
        assert.equal(act1Tide.nudgedStoryPoint, 2, "Act 1 pressure update nudges pressure:1");
        assert.equal(act1Tide.sign, nudgeSign, "Act 1 accepted the pressure sign update");
        assert.deepEqual(act1Tide.clock, { segments: 4, filled: 0 }, "Act 1 clock unchanged");
        assert.equal(act1Tide.lastMoveStoryPoint, 1, "Act 1 last move story point unchanged");
        assert.equal(
          act1Snap.pressures.find((entry) => entry.id === "pressure:2").status,
          "resolved",
          "Act 1 resolves pressure:2 so the script keeps one eligible pressure path",
        );
        assert.equal(
          act1Snap.pressures.find((entry) => entry.id === "pressure:3").status,
          "dormant",
          "Act 1 makes pressure:3 dormant until its scheduled reactivation",
        );
        const act1Call = scriptedProvider.callsForScenario("worldNudge").at(-1);
        assert.ok(act1Call, "Act 1 provider call recorded");
        assert.equal(act1Call.outcome, "completed", "Act 1 provider call completed");
        assert.deepEqual(act1Call.signals.moveIds, [], "Act 1 prompt had no world move");

        // Act 2 gets a code-selected unrequested move and defers it.
        const act2Text = `Check the tide gauge. ${SCRIPTED_MARKERS.worldDefer}`;
        const act2 = await sendWorldAct("Act 2 deferred move", act2Text);
        assert.equal(act2.raw.storyPoint, 3, "Act 2 story point");
        const delivered2 = recomputeMove(act1Snap, 3, "Act 2");
        assert.ok(delivered2, "Act 2 selects a world move deterministically");
        assert.equal(delivered2.id, "move:3:pressure:1", "Act 2 move id");
        assert.equal(delivered2.pressureId, "pressure:1", "Act 2 move pressure");
        assert.equal(
          delivered2.text,
          risingTide.nextMove,
          "Act 2 move text is the stored pressure next move",
        );
        assert.equal(delivered2.deliveries, 0, "fresh selection starts with zero deliveries");
        const expectedAct2Move = {
          id: delivered2.id,
          pressureId: delivered2.pressureId,
          text: delivered2.text,
          delivery: 1,
          outcome: "deferred",
          ack: "deferred",
        };
        assert.deepEqual(act2.raw.move, expectedAct2Move, "Act 2 stores the deterministic deferred move");
        const act2Snap = act2.raw.stateAfter;
        const expectedPending2 = {
          id: delivered2.id,
          pressureId: delivered2.pressureId,
          text: delivered2.text,
          selectedStoryPoint: 3,
          deliveries: 1,
        };
        assert.deepEqual(act2Snap.pendingMove, expectedPending2, "Act 2 keeps the deferred move pending");
        const act2Tide = act2Snap.pressures.find((entry) => entry.id === "pressure:1");
        assert.deepEqual(act2Tide.clock, { segments: 4, filled: 0 }, "deferred delivery advances no clock");
        assert.deepEqual(act2Snap.causeLog, [], "deferred delivery adds no cause");
        assert.deepEqual(act2Snap.carriedEvents, [], "deferred delivery carries no event");
        const act2PublicResponse = await apiFetch(
          engineBase,
          `/api/tavola/campaigns/${encodeURIComponent(campaignId)}`,
        );
        assert.equal(act2PublicResponse.status, 200, "Act 2 public detail status");
        const publicHead2 = act2PublicResponse.json?.headTurn;
        assert.equal(publicHead2?.id, act2.turnId, "Act 2 public head turn id");
        assert.equal(
          hasKeyDeep(publicHead2?.stateAfter, "pendingMove"),
          false,
          "public head snapshot hides pendingMove",
        );
        assert.equal(
          hasKeyDeep(publicHead2?.stateAfter, "pressures"),
          false,
          "public head snapshot hides pressures",
        );
        assert.equal(Object.hasOwn(publicHead2, "move"), false, "public head Turn hides move");
        assert.equal(
          act2PublicResponse.text.includes(delivered2.text),
          false,
          "public head detail hides the pending move text",
        );
        const act2Calls = scriptedProvider.callsForScenario("worldDefer");
        assert.equal(act2Calls.length, 1, "Act 2 made one worldDefer provider call");
        assert.deepEqual(
          act2Calls[0].signals.moveIds,
          [delivered2.id],
          "Act 2 provider prompt had the move id",
        );

        // Act 3 delivers the pending move a second time and shows it.
        const act3ClockBefore = { ...act2Tide.clock };
        assert.deepEqual(
          act3ClockBefore,
          { segments: 4, filled: 0 },
          "Act 3 captures the parent snapshot clock",
        );
        const act3Text = `Hold the lantern over the quay. ${SCRIPTED_MARKERS.worldShow}`;
        const act3 = await sendWorldAct("Act 3 shown move", act3Text);
        assert.equal(act3.raw.storyPoint, 4, "Act 3 story point");
        const delivered3 = recomputeMove(act2Snap, 4, "Act 3");
        assert.ok(delivered3, "Act 3 delivers the pending move");
        assert.equal(delivered3.id, delivered2.id, "second delivery keeps the same move id");
        assert.equal(delivered3.deliveries, 1, "second delivery copies the pending delivery count");
        assert.equal(delivered3.selectedStoryPoint, 3, "second delivery keeps the selected story point");
        assert.deepEqual(
          act3.raw.move,
          {
            id: delivered3.id,
            pressureId: delivered3.pressureId,
            text: delivered3.text,
            delivery: 2,
            outcome: "shown",
            ack: "shown",
          },
          "Act 3 stores the shown acknowledgment",
        );
        const act3Snap = act3.raw.stateAfter;
        const causeEntry1 = {
          storyPoint: 4,
          pressureId: "pressure:1",
          ref: delivered3.id,
          cause: "move_shown",
          filled: 1,
          segments: 4,
        };
        assert.deepEqual(act3Snap.causeLog, [causeEntry1], "Act 3 records the exact move_shown cause");
        assert.equal(act3Snap.pendingMove, null, "shown acknowledgment clears pendingMove");
        assert.deepEqual(act3Snap.carriedEvents, [], "shown acknowledgment carries no event");
        const act3Tide = act3Snap.pressures.find((entry) => entry.id === "pressure:1");
        assert.deepEqual(
          act3Tide.clock,
          { segments: 4, filled: 1 },
          "shown acknowledgment advances the clock once",
        );
        assert.equal(act3Tide.lastMoveStoryPoint, 4, "shown acknowledgment updates lastMoveStoryPoint");
        assert.equal(
          act3Tide.nudgedStoryPoint,
          2,
          "the delivered move pressure is not nudged in the same Turn",
        );
        assert.equal(act3Tide.sign, nudgeSign, "Act 3 keeps the earlier pressure sign update");
        assert.equal(
          act3Snap.pressures.find((entry) => entry.id === "pressure:3").status,
          "dormant",
          "Act 3 keeps pressure:3 dormant",
        );
        const act3DetailResponse = await apiFetch(
          engineBase,
          `/api/tavola/campaigns/${encodeURIComponent(campaignId)}`,
        );
        assert.equal(
          Object.hasOwn(act3DetailResponse.json?.headTurn ?? {}, "move"),
          false,
          "public head Turn hides move after shown acknowledgment",
        );
        assert.equal(
          hasKeyDeep(act3DetailResponse.json?.headTurn?.stateAfter, "pendingMove"),
          false,
          "public snapshot hides pendingMove after shown acknowledgment",
        );
        assert.equal(
          hasKeyDeep(act3DetailResponse.json?.headTurn?.stateAfter, "pressures"),
          false,
          "public snapshot hides pressures after shown acknowledgment",
        );
        const act3Call = scriptedProvider.callsForScenario("worldShow").at(-1);
        assert.ok(act3Call, "Act 3 provider call recorded");
        assert.deepEqual(act3Call.signals.moveIds, [delivered3.id], "Act 3 provider prompt had the move id");

        // Act 4 nudges pressure:1 in a no-move Turn; Act 5 shows the next nudged move.
        const act4Text = `Watch the market steps. ${SCRIPTED_MARKERS.worldNudge}`;
        const act4 = await sendWorldAct("Act 4 nudge", act4Text);
        assert.equal(act4.raw.storyPoint, 5, "Act 4 story point");
        const act4Delivered = recomputeMove(act3Snap, 5, "Act 4");
        assert.equal(act4Delivered, null, "Act 4 has no eligible move before its nudge");
        assert.equal(act4.raw.move ?? null, null, "Act 4 stores no world move");
        const act4Snap = act4.raw.stateAfter;
        assert.equal(act4Snap.pendingMove, null, "Act 4 has no pending move");
        assert.deepEqual(act4Snap.causeLog, [causeEntry1], "Act 4 keeps the cause log");
        const act4Tide = act4Snap.pressures.find((entry) => entry.id === "pressure:1");
        assert.deepEqual(act4Tide.clock, { segments: 4, filled: 1 }, "Act 4 clock unchanged");
        assert.equal(act4Tide.lastMoveStoryPoint, 4, "Act 4 lastMoveStoryPoint unchanged");
        assert.equal(act4Tide.nudgedStoryPoint, 5, "Act 4 nudges pressure:1 for the next Turn");
        assert.equal(act4Tide.sign, nudgeSign, "Act 4 accepted the sign update");
        assert.equal(
          act4Snap.pressures.find((entry) => entry.id === "pressure:2").status,
          "resolved",
          "Act 4 keeps pressure:2 resolved",
        );
        assert.equal(
          act4Snap.pressures.find((entry) => entry.id === "pressure:3").status,
          "dormant",
          "Act 4 keeps pressure:3 dormant",
        );

        const act5Text = `Listen for the bell on the breakwater. ${SCRIPTED_MARKERS.worldShow}`;
        const act5 = await sendWorldAct("Act 5 shown move", act5Text);
        assert.equal(act5.raw.storyPoint, 6, "Act 5 story point");
        const delivered5 = recomputeMove(act4Snap, 6, "Act 5");
        assert.ok(delivered5, "Act 5 selects the nudged move");
        assert.equal(delivered5.id, "move:6:pressure:1", "Act 5 move id");
        assert.equal(delivered5.deliveries, 0, "Act 5 fresh selection deliveries");
        assert.deepEqual(
          act5.raw.move,
          {
            id: delivered5.id,
            pressureId: delivered5.pressureId,
            text: delivered5.text,
            delivery: 1,
            outcome: "shown",
            ack: "shown",
          },
          "Act 5 stores the shown acknowledgment",
        );
        const act5Snap = act5.raw.stateAfter;
        const causeEntry2 = {
          storyPoint: 6,
          pressureId: "pressure:1",
          ref: delivered5.id,
          cause: "move_shown",
          filled: 2,
          segments: 4,
        };
        assert.deepEqual(
          act5Snap.causeLog,
          [causeEntry1, causeEntry2],
          "Act 5 appends the exact move_shown cause",
        );
        const act5Tide = act5Snap.pressures.find((entry) => entry.id === "pressure:1");
        assert.deepEqual(act5Tide.clock, { segments: 4, filled: 2 }, "Act 5 clock");
        assert.equal(act5Tide.lastMoveStoryPoint, 6, "Act 5 lastMoveStoryPoint");
        assert.equal(act5Tide.nudgedStoryPoint, 5, "Act 5 does not self-nudge the delivered pressure");
        assert.equal(act5Snap.pendingMove, null, "Act 5 pending move cleared");
        assert.equal(
          act5Snap.pressures.find((entry) => entry.id === "pressure:3").status,
          "dormant",
          "Act 5 keeps pressure:3 dormant",
        );

        // Act 6 nudges in a no-move Turn; Act 7 shows the third segment.
        const act6Text = `Watch the tower window. ${SCRIPTED_MARKERS.worldNudge}`;
        const act6 = await sendWorldAct("Act 6 nudge", act6Text);
        assert.equal(act6.raw.storyPoint, 7, "Act 6 story point");
        const act6Delivered = recomputeMove(act5Snap, 7, "Act 6");
        assert.equal(act6Delivered, null, "Act 6 has no eligible move before its nudge");
        assert.equal(act6.raw.move ?? null, null, "Act 6 stores no world move");
        const act6Snap = act6.raw.stateAfter;
        assert.equal(act6Snap.pendingMove, null, "Act 6 has no pending move");
        assert.deepEqual(act6Snap.causeLog, [causeEntry1, causeEntry2], "Act 6 keeps the cause log");
        const act6Tide = act6Snap.pressures.find((entry) => entry.id === "pressure:1");
        assert.deepEqual(act6Tide.clock, { segments: 4, filled: 2 }, "Act 6 clock unchanged");
        assert.equal(act6Tide.lastMoveStoryPoint, 6, "Act 6 lastMoveStoryPoint unchanged");
        assert.equal(act6Tide.nudgedStoryPoint, 7, "Act 6 nudges pressure:1 for the next Turn");
        assert.equal(
          act6Snap.pressures.find((entry) => entry.id === "pressure:3").status,
          "dormant",
          "Act 6 keeps pressure:3 dormant",
        );

        const act7Text = `Climb the first stair. ${SCRIPTED_MARKERS.worldShow}`;
        const act7 = await sendWorldAct("Act 7 shown move", act7Text);
        assert.equal(act7.raw.storyPoint, 8, "Act 7 story point");
        const delivered7 = recomputeMove(act6Snap, 8, "Act 7");
        assert.ok(delivered7, "Act 7 selects the nudged move");
        assert.equal(delivered7.id, "move:8:pressure:1", "Act 7 move id");
        assert.equal(delivered7.deliveries, 0, "Act 7 fresh selection deliveries");
        assert.deepEqual(
          act7.raw.move,
          {
            id: delivered7.id,
            pressureId: delivered7.pressureId,
            text: delivered7.text,
            delivery: 1,
            outcome: "shown",
            ack: "shown",
          },
          "Act 7 stores the shown acknowledgment",
        );
        const act7Snap = act7.raw.stateAfter;
        const causeEntry3 = {
          storyPoint: 8,
          pressureId: "pressure:1",
          ref: delivered7.id,
          cause: "move_shown",
          filled: 3,
          segments: 4,
        };
        assert.deepEqual(
          act7Snap.causeLog,
          [causeEntry1, causeEntry2, causeEntry3],
          "Act 7 appends the exact move_shown cause",
        );
        const act7Tide = act7Snap.pressures.find((entry) => entry.id === "pressure:1");
        assert.deepEqual(act7Tide.clock, { segments: 4, filled: 3 }, "Act 7 clock");
        assert.equal(act7Tide.lastMoveStoryPoint, 8, "Act 7 lastMoveStoryPoint");
        assert.equal(act7Tide.nudgedStoryPoint, 7, "Act 7 does not self-nudge the delivered pressure");
        assert.equal(act7Snap.pendingMove, null, "Act 7 pending move cleared");
        assert.equal(
          act7Snap.pressures.find((entry) => entry.id === "pressure:3").status,
          "dormant",
          "Act 7 keeps pressure:3 dormant",
        );

        // Act 8 nudges in a no-move Turn; Act 9 fills the clock and triggers pressure:1.
        const act8Text = `Call out to the ferry. ${SCRIPTED_MARKERS.worldNudge}`;
        const act8 = await sendWorldAct("Act 8 nudge", act8Text);
        assert.equal(act8.raw.storyPoint, 9, "Act 8 story point");
        const act8Delivered = recomputeMove(act7Snap, 9, "Act 8");
        assert.equal(act8Delivered, null, "Act 8 has no eligible move before its nudge");
        assert.equal(act8.raw.move ?? null, null, "Act 8 stores no world move");
        const act8Snap = act8.raw.stateAfter;
        assert.equal(act8Snap.pendingMove, null, "Act 8 has no pending move");
        assert.deepEqual(
          act8Snap.causeLog,
          [causeEntry1, causeEntry2, causeEntry3],
          "Act 8 keeps the cause log",
        );
        const act8Tide = act8Snap.pressures.find((entry) => entry.id === "pressure:1");
        assert.deepEqual(act8Tide.clock, { segments: 4, filled: 3 }, "Act 8 clock unchanged");
        assert.equal(act8Tide.lastMoveStoryPoint, 8, "Act 8 lastMoveStoryPoint unchanged");
        assert.equal(act8Tide.nudgedStoryPoint, 9, "Act 8 nudges pressure:1 for the next Turn");
        assert.equal(
          act8Snap.pressures.find((entry) => entry.id === "pressure:3").status,
          "dormant",
          "Act 8 keeps pressure:3 dormant",
        );

        const act9Text = `Step onto the market steps. ${SCRIPTED_MARKERS.worldTrigger}`;
        const act9 = await sendWorldAct("Act 9 full clock move", act9Text);
        assert.equal(act9.raw.storyPoint, 10, "Act 9 story point");
        const delivered9 = recomputeMove(act8Snap, 10, "Act 9");
        assert.ok(delivered9, "Act 9 selects the nudged move");
        assert.equal(delivered9.id, "move:10:pressure:1", "Act 9 move id");
        assert.equal(delivered9.deliveries, 0, "Act 9 fresh selection deliveries");
        assert.deepEqual(
          act9.raw.move,
          {
            id: delivered9.id,
            pressureId: delivered9.pressureId,
            text: delivered9.text,
            delivery: 1,
            outcome: "shown",
            ack: "shown",
          },
          "Act 9 stores the shown acknowledgment",
        );
        const act9Snap = act9.raw.stateAfter;
        const causeEntry4 = {
          storyPoint: 10,
          pressureId: "pressure:1",
          ref: delivered9.id,
          cause: "move_shown",
          filled: 4,
          segments: 4,
        };
        assert.deepEqual(
          act9Snap.causeLog,
          [causeEntry1, causeEntry2, causeEntry3, causeEntry4],
          "Act 9 appends the exact full-clock cause",
        );
        const act9Tide = act9Snap.pressures.find((entry) => entry.id === "pressure:1");
        assert.deepEqual(act9Tide.clock, { segments: 4, filled: 4 }, "Act 9 full clock");
        assert.equal(act9Tide.status, "triggered", "Act 9 triggers pressure:1");
        assert.equal(act9Tide.lastMoveStoryPoint, 10, "Act 9 lastMoveStoryPoint");
        assert.equal(act9Snap.pendingMove, null, "Act 9 clears pendingMove");
        assert.equal(
          act9Snap.pressures.find((entry) => entry.id === "pressure:3").status,
          "active",
          "Act 9 reactivates pressure:3 for the next model Turn",
        );
        assert.equal(
          act9Snap.pressures.find((entry) => entry.id === "pressure:3").nudgedStoryPoint,
          10,
          "Act 9 nudges pressure:3 while a different pressure move is delivered",
        );
        const expectedTriggeredEvent = {
          kind: "pressure_triggered",
          pressureId: "pressure:1",
          consequence: risingTide.consequence,
          storyPoint: 10,
          ref: delivered9.id,
        };
        assert.deepEqual(
          act9Snap.carriedEvents,
          [expectedTriggeredEvent],
          "Act 9 carries the stored pressure_triggered consequence",
        );
        const act9PublicResponse = await apiFetch(
          engineBase,
          `/api/tavola/campaigns/${encodeURIComponent(campaignId)}`,
        );
        const act9PublicHead = act9PublicResponse.json?.headTurn;
        assert.equal(
          hasKeyDeep(act9PublicHead?.stateAfter, "pressures"),
          false,
          "public snapshot hides pressures on the triggered Turn",
        );
        assert.equal(
          hasKeyDeep(act9PublicHead?.stateAfter, "carriedEvents"),
          false,
          "public snapshot hides carriedEvents",
        );
        assert.equal(
          Object.hasOwn(act9PublicHead ?? {}, "move"),
          false,
          "public Turn hides move on the triggered Turn",
        );
        assert.equal(
          act9PublicResponse.text.includes(risingTide.consequence),
          false,
          "public head detail hides the triggered consequence",
        );
        await element.locator('[data-testid="play-turn"]').waitFor({ state: "visible", timeout: 15_000 });
        assert.equal(
          await element.locator('[data-testid="triggered-consequence"]').count(),
          0,
          "Play shows no triggered consequence panel in normal view",
        );
        assert.equal(
          await element.locator('[data-testid="turn-move"]').count(),
          0,
          "Play shows no world move line in normal view",
        );
        const playTurnText = await element.locator('[data-testid="play-turn"]').innerText();
        assert.equal(
          playTurnText.includes(risingTide.consequence),
          false,
          "Play normal view hides the triggered consequence text",
        );
        assert.equal(playTurnText.includes(delivered9.text), false, "Play normal view hides the move text");
        const playTriggerPanelCount = await element.locator('[data-testid="triggered-consequence"]').count();
        const playMoveLineCount = await element.locator('[data-testid="turn-move"]').count();
        const playNormalViewHidesTriggeredText = !playTurnText.includes(risingTide.consequence);
        const playNormalViewHidesMoveText = !playTurnText.includes(delivered9.text);
        const playNormalViewHidesMoveAndTrigger =
          playTriggerPanelCount === 0 &&
          playMoveLineCount === 0 &&
          playNormalViewHidesTriggeredText &&
          playNormalViewHidesMoveText;
        assert.equal(
          playNormalViewHidesMoveAndTrigger,
          true,
          "Play normal view hides move and trigger panels and text",
        );
        await capture("platform-m2-play-move-wide.png", '[data-testid="play-turn"]', {
          block: "start",
          mustBeVisible: ['[data-testid="beats"]'],
        });

        // Correction 1 copies the triggered Turn byte-for-byte, including its carried event.
        const correction1Summary =
          "Keeps the harbor log, watches the rising tide, and tracks the quay stones.";
        const correction1CallsBefore = scriptedProvider.totalCalls();
        const correction1 = await saveNpcSummaryCorrection("world move correction 1", correction1Summary);
        const correction1ProviderCalls = scriptedProvider.totalCalls() - correction1CallsBefore;
        assert.equal(correction1ProviderCalls, 0, "correction 1 provider call delta");
        assert.equal(correction1.raw.storyPoint, 10, "correction 1 story point");
        assert.equal(correction1.raw.parentId, act9.turnId, "correction 1 parent is Act 9");
        assert.equal(
          correction1.raw.stateAfter.rngKey,
          act9Snap.rngKey,
          "correction 1 inherits the Act 9 rngKey",
        );
        assertCorrectionCopy("correction 1", act9Snap, correction1.raw.stateAfter);
        const correction1CopiedProjection = copyProjection(correction1.raw.stateAfter);
        const correction1ParentProjection = copyProjection(act9Snap);
        const correction1Copied = {
          pendingMove:
            canonicalJson(correction1CopiedProjection.pendingMove) ===
            canonicalJson(correction1ParentProjection.pendingMove),
          clocks:
            canonicalJson(correction1CopiedProjection.clocks) ===
            canonicalJson(correction1ParentProjection.clocks),
          causeLog:
            canonicalJson(correction1CopiedProjection.causeLog) ===
            canonicalJson(correction1ParentProjection.causeLog),
          carriedEvents:
            canonicalJson(correction1CopiedProjection.carriedEvents) ===
            canonicalJson(correction1ParentProjection.carriedEvents),
        };
        assert.deepEqual(
          correction1Copied,
          { pendingMove: true, clocks: true, causeLog: true, carriedEvents: true },
          "correction 1 copies each move state field",
        );
        assert.equal(correction1.raw.stateAfter.pendingMove, null, "correction 1 copies a null pendingMove");
        assert.equal(
          correction1.raw.stateAfter.carriedEvents.length,
          1,
          "correction 1 copies one carried event",
        );

        // Act 10 is the next model Turn: its prompt carries the trigger consequence and its snapshot clears the carry.
        await element.locator('[data-testid="tab-play"]').click();
        await element.locator('[data-testid="composer-send"]').waitFor({ state: "visible", timeout: 15_000 });
        const act10Text = `Listen to the harbor bell. ${SCRIPTED_MARKERS.worldDefer}`;
        const act10 = await sendWorldAct("Act 10 after trigger", act10Text);
        assert.equal(act10.raw.storyPoint, 11, "Act 10 story point");
        const delivered10 = recomputeMove(correction1.raw.stateAfter, 11, "Act 10");
        assert.ok(delivered10, "Act 10 selects a move from the remaining active pressure");
        assert.equal(delivered10.pressureId, "pressure:3", "Act 10 selects the reactivated pressure:3");
        assert.notEqual(
          delivered10.pressureId,
          "pressure:1",
          "triggered pressure is not eligible for a move",
        );
        assert.equal(delivered10.id, "move:11:pressure:3", "Act 10 move id");
        assert.equal(delivered10.deliveries, 0, "Act 10 fresh selection deliveries");
        assert.deepEqual(
          act10.raw.move,
          {
            id: delivered10.id,
            pressureId: delivered10.pressureId,
            text: delivered10.text,
            delivery: 1,
            outcome: "deferred",
            ack: "deferred",
          },
          "Act 10 stores its deferred move",
        );
        const act10Snap = act10.raw.stateAfter;
        const expectedPending10 = {
          id: delivered10.id,
          pressureId: delivered10.pressureId,
          text: delivered10.text,
          selectedStoryPoint: 11,
          deliveries: 1,
        };
        assert.deepEqual(act10Snap.pendingMove, expectedPending10, "Act 10 keeps its deferred move pending");
        assert.deepEqual(
          act10Snap.carriedEvents,
          [],
          "the next model Turn clears the carried pressure_triggered event",
        );
        assert.deepEqual(act10Snap.causeLog, act9Snap.causeLog, "deferred delivery changes no clock causes");
        assert.equal(
          act10Snap.pressures.find((entry) => entry.id === "pressure:1").status,
          "triggered",
          "triggered pressure stays triggered after the next Turn",
        );
        const act10Call = scriptedProvider.callsForScenario("worldDefer").at(-1);
        assert.ok(act10Call, "Act 10 provider call recorded");
        assert.equal(act10Call.outcome, "completed", "Act 10 provider call completed");
        assert.deepEqual(
          act10Call.signals.moveIds,
          [delivered10.id],
          "Act 10 provider prompt had its move id",
        );
        assert.deepEqual(
          act10Call.signals.triggeredConsequences,
          [
            {
              pressureId: "pressure:1",
              storyPoint: 10,
              ref: expectedTriggeredEvent.ref,
              consequence: risingTide.consequence,
            },
          ],
          "Act 10 provider prompt carried the stored consequence",
        );

        // Correction 2 copies the pending move, clocks, causes, and empty carry byte-for-byte.
        const correction2Summary = "Keeps the harbor log and watches the market steps.";
        const correction2CallsBefore = scriptedProvider.totalCalls();
        const correction2 = await saveNpcSummaryCorrection("world move correction 2", correction2Summary);
        const correction2ProviderCalls = scriptedProvider.totalCalls() - correction2CallsBefore;
        assert.equal(correction2ProviderCalls, 0, "correction 2 provider call delta");
        assert.equal(correction2.raw.storyPoint, 11, "correction 2 story point");
        assert.equal(correction2.raw.parentId, act10.turnId, "correction 2 parent is Act 10");
        assert.equal(
          correction2.raw.stateAfter.rngKey,
          act10Snap.rngKey,
          "correction 2 inherits the Act 10 rngKey",
        );
        assertCorrectionCopy("correction 2", act10Snap, correction2.raw.stateAfter);
        const correction2CopiedProjection = copyProjection(correction2.raw.stateAfter);
        const correction2ParentProjection = copyProjection(act10Snap);
        const correction2Copied = {
          pendingMove:
            canonicalJson(correction2CopiedProjection.pendingMove) ===
            canonicalJson(correction2ParentProjection.pendingMove),
          clocks:
            canonicalJson(correction2CopiedProjection.clocks) ===
            canonicalJson(correction2ParentProjection.clocks),
          causeLog:
            canonicalJson(correction2CopiedProjection.causeLog) ===
            canonicalJson(correction2ParentProjection.causeLog),
          carriedEvents:
            canonicalJson(correction2CopiedProjection.carriedEvents) ===
            canonicalJson(correction2ParentProjection.carriedEvents),
        };
        assert.deepEqual(
          correction2Copied,
          { pendingMove: true, clocks: true, causeLog: true, carriedEvents: true },
          "correction 2 copies each move state field",
        );
        assert.deepEqual(
          correction2.raw.stateAfter.pendingMove,
          expectedPending10,
          "correction 2 copies the non-null pending move byte-for-byte",
        );
        assert.deepEqual(correction2.raw.stateAfter.carriedEvents, [], "correction 2 copies the empty carry");

        // Same-ID replay after an Engine restart returns the same Turn with no provider call or cause entry.
        const progressBeforeReplay = await readStoredProgress("before world move replay");
        const headBeforeReplay = await readStoredTurn(correction2.turnId, "world move head before replay");
        const headSnapshotBeforeReplay = canonicalJson(headBeforeReplay.stateAfter);
        const act3RawBeforeReplay = canonicalJson(act3.raw);
        const replayCallsBefore = scriptedProvider.totalCalls();
        const replayRestart = await restartEngine(engineBase, engineProcess);
        assert.equal(
          replayRestart.bootIdChanged,
          true,
          "Engine restart before world move replay changed bootId",
        );
        const replayBootIdChanged = replayRestart.bootIdChanged === true;
        delete replayRestart.bootIdBefore;
        delete replayRestart.bootIdAfter;
        const worldReplay = await apiFetch(
          engineBase,
          `/api/tavola/campaigns/${encodeURIComponent(campaignId)}/turns`,
          { method: "POST", body: act3.ui.requestBody },
        );
        assert.equal(worldReplay.status, 200, `world move replay status: ${worldReplay.status}`);
        assert.deepEqual(
          worldReplay.json,
          { status: "committed", turnId: act3.turnId },
          "world move replay returns the same Turn",
        );
        const replaySameTurnId = worldReplay.json?.turnId === act3.turnId;
        assert.equal(
          scriptedProvider.totalCalls(),
          replayCallsBefore,
          "world move replay made no provider call",
        );
        const replayProviderCallsUnchanged = scriptedProvider.totalCalls() === replayCallsBefore;
        const detailAfterReplay = await readCampaignDetail();
        assert.equal(detailAfterReplay.progress?.headTurnId, correction2.turnId, "replay kept the head");
        assert.equal(
          detailAfterReplay.progress?.nodeCount,
          progressBeforeReplay.nodes.length,
          "replay added no Progress node",
        );
        const replayNodeCountUnchanged =
          detailAfterReplay.progress?.nodeCount === progressBeforeReplay.nodes.length;
        const progressAfterReplay = await readStoredProgress("after world move replay");
        assert.equal(
          canonicalJson(progressAfterReplay.nodes),
          canonicalJson(progressBeforeReplay.nodes),
          "replay kept every Progress node byte-identical",
        );
        const replayProgressNodesByteIdentical =
          canonicalJson(progressAfterReplay.nodes) === canonicalJson(progressBeforeReplay.nodes);
        const headAfterReplay = await readStoredTurn(correction2.turnId, "world move head after replay");
        assert.equal(
          canonicalJson(headAfterReplay.stateAfter),
          headSnapshotBeforeReplay,
          "replay changed no head snapshot bytes",
        );
        const replayHeadSnapshotByteIdentical =
          canonicalJson(headAfterReplay.stateAfter) === headSnapshotBeforeReplay;
        assert.equal(
          headAfterReplay.stateAfter.causeLog.length,
          headBeforeReplay.stateAfter.causeLog.length,
          "replay added no cause entry",
        );
        const act3RawAfterReplay = await readStoredTurn(act3.turnId, "Act 3 after world move replay");
        assert.equal(
          canonicalJson(act3RawAfterReplay),
          act3RawBeforeReplay,
          "replayed Act 3 Turn stays byte-identical",
        );
        const replayActRawByteIdentical = canonicalJson(act3RawAfterReplay) === act3RawBeforeReplay;

        // Navigation and reload apply no state and send no Tavola POST.
        await browserProof.reloadTavola(page);
        const navReloadScreen = await browserProof.waitForTavolaScreen(page);
        assert.equal(navReloadScreen.screen, "play", "reload restored Play for navigation purity");
        await browserProof.waitForPlay(page);
        await element.locator('[data-testid="play-turn"]').waitFor({ state: "visible", timeout: 30_000 });
        const progressBeforeNav = await readStoredProgress("before world move navigation");
        const progressBeforeNavBytes = canonicalJson(progressBeforeNav);
        const headBeforeNav = await readStoredTurn(correction2.turnId, "world move head before navigation");
        const headBeforeNavBytes = canonicalJson(headBeforeNav);
        const providerCallsBeforeNav = scriptedProvider.totalCalls();
        const navRequestsStart = pageRequests.length;

        await browserProof.openCampaignTab(page, "people");
        await browserProof.openCampaignTab(page, "quests");
        await browserProof.openCampaignTab(page, "world");
        const delivered10Pressure = act10Snap.pressures.find((entry) => entry.id === delivered10.pressureId);
        assert.ok(delivered10Pressure, "Act 10 move names an existing pressure");
        const worldToggle = element.locator('[data-testid="gm-notes-toggle"]');
        assert.equal(
          await worldToggle.getAttribute("aria-pressed"),
          "false",
          "GM notes starts off on the world moves campaign",
        );
        const worldViewText = await element.locator('[data-testid="campaign-world"]').innerText();
        const worldHintText = (
          (await element.locator('[data-testid="world-gm-notes-hint"]').textContent()) ?? ""
        ).trim();
        const worldGmNotesHintMatches = worldHintText === "Turn on GM notes to correct pressures.";
        assert.equal(worldGmNotesHintMatches, true, "World shows the GM notes hint while GM notes are off");
        assert.equal(
          worldViewText.includes(delivered10.text),
          false,
          "World hides pending move text while GM notes are off",
        );
        assert.equal(
          /pressure:\d+/u.test(worldViewText),
          false,
          "World visible text has no pressure id while GM notes are off",
        );
        assert.equal(
          await element.locator('[data-testid="pressure-record"]').count(),
          0,
          "World hides pressure records while GM notes are off",
        );
        assert.equal(
          await element.locator('[data-testid="pending-move-plan"]').count(),
          0,
          "World hides pending move text while GM notes are off",
        );
        assert.equal(
          await element.locator('[data-testid="world-causes"]').count(),
          0,
          "World hides the cause log while GM notes are off",
        );
        const worldPendingTextHiddenByDefault = !worldViewText.includes(delivered10.text);
        const plansCallsBeforeShow = countPageRequests("GET", plansPathPattern);
        await worldToggle.click();
        await element
          .locator('[data-testid="pending-move-plan"]')
          .waitFor({ state: "visible", timeout: 15_000 });
        const pendingPlanText = (
          (await element.locator('[data-testid="pending-move-plan"]').textContent()) ?? ""
        ).trim();
        assert.ok(pendingPlanText.includes(delivered10.text), "GM notes reveal the pending move text");
        const worldPlansRevealedText = pendingPlanText.includes(delivered10.text);
        const plansCallsAfterShow = countPageRequests("GET", plansPathPattern);
        assert.equal(plansCallsAfterShow, plansCallsBeforeShow + 1, "GM notes made one GET plans request");
        const worldPlansRouteGetCalls = plansCallsAfterShow - plansCallsBeforeShow;
        const tideRecord = element.locator('[data-testid="pressure-record"][data-record-id="pressure:1"]');
        await tideRecord.waitFor({ state: "visible", timeout: 10_000 });
        const worldPlanText = await tideRecord.locator('[data-testid="pressure-plan"]').innerText();
        assert.ok(
          worldPlanText.includes(risingTide.consequence),
          "World GM notes shows the stored triggered consequence",
        );
        assert.ok(worldPlanText.includes(risingTide.goal), "World GM notes shows the pressure goal");
        const worldConsequenceText = worldPlanText;
        const worldClockText = (
          (await tideRecord.locator('[data-testid="pressure-clock"]').textContent()) ?? ""
        ).trim();
        assert.equal(worldClockText, "Clock 4 of 4", "World GM notes shows the full triggered clock");
        const worldTriggeredConsequenceMatchesStored = worldPlanText.includes(risingTide.consequence);
        const worldTriggeredClockMatchesFull = worldClockText === "Clock 4 of 4";
        const expectedCauseTexts = [
          "Story point 10: The Rising Tide - Move shown. Clock 4 of 4.",
          "Story point 8: The Rising Tide - Move shown. Clock 3 of 4.",
          "Story point 6: The Rising Tide - Move shown. Clock 2 of 4.",
          "Story point 4: The Rising Tide - Move shown. Clock 1 of 4.",
        ];
        const worldCauseTexts = (
          await element.locator('[data-testid="world-cause-entry"]').allTextContents()
        ).map((entry) => entry.trim());
        assert.deepEqual(
          worldCauseTexts,
          expectedCauseTexts,
          "World GM notes causes are newest first and exact",
        );
        const worldCausesNewestFirstExact =
          JSON.stringify(worldCauseTexts) === JSON.stringify(expectedCauseTexts);
        await capture("platform-m2-world-moves-wide.png", '[data-testid="pending-move-plan"]', {
          block: "center",
          mustBeVisible: ['[data-testid="pending-move-plan"]', '[data-testid="world-causes"]'],
        });
        await setNarrow();
        const narrowWorldOverflow = await browserProof.measureTavolaOverflow(page);
        assert.equal(
          narrowWorldOverflow.ok,
          true,
          `390px World world-move view has no horizontal overflow: ${JSON.stringify(narrowWorldOverflow)}`,
        );
        await capture("platform-m2-world-moves-390.png", '[data-testid="pending-move-plan"]', {
          block: "center",
          mustBeVisible: ['[data-testid="pending-move-plan"]', '[data-testid="world-causes"]'],
        });
        await setWide();
        await worldToggle.click();
        await waitForCondition(
          async () => (await element.locator('[data-testid="pending-move-plan"]').count()) === 0,
          10_000,
          "Hide GM notes removed the pending move text",
        );
        assert.equal(
          await element.locator('[data-testid="pressure-record"]').count(),
          0,
          "Hide GM notes removed the pressure records",
        );
        assert.equal(
          await element.locator('[data-testid="world-causes"]').count(),
          0,
          "Hide GM notes removed the cause log",
        );
        await browserProof.openCampaignTab(page, "facts");
        await element.locator('[data-testid="tab-play"]').click();
        await element.locator('[data-testid="play-turn"]').waitFor({ state: "visible", timeout: 15_000 });
        await browserProof.backToCampaigns(page);
        await browserProof.openCampaignViaUi(page, campaignTitle);
        await browserProof.waitForPlay(page);
        await element.locator('[data-testid="play-turn"]').waitFor({ state: "visible", timeout: 30_000 });
        await browserProof.reloadTavola(page);
        const navScreenAfterReload = await browserProof.waitForTavolaScreen(page);
        assert.equal(navScreenAfterReload.screen, "play", "reload after navigation restored Play");
        await browserProof.waitForPlay(page);
        await element.locator('[data-testid="play-turn"]').waitFor({ state: "visible", timeout: 30_000 });
        const navTavolaPosts = pageRequests
          .slice(navRequestsStart)
          .filter((entry) => entry.method === "POST" && entry.path.startsWith("/api/tavola"));
        assert.deepEqual(navTavolaPosts, [], "navigation and reload made no Tavola POST");
        assert.equal(
          scriptedProvider.totalCalls(),
          providerCallsBeforeNav,
          "navigation made no provider call",
        );
        const navigationProviderCallsUnchanged = scriptedProvider.totalCalls() === providerCallsBeforeNav;
        const detailAfterNav = await readCampaignDetail();
        assert.equal(detailAfterNav.progress?.headTurnId, correction2.turnId, "navigation kept the head");
        assert.equal(
          detailAfterNav.progress?.nodeCount,
          progressBeforeNav.nodes.length,
          "navigation added no Progress node",
        );
        const progressAfterNav = await readStoredProgress("after world move navigation");
        assert.equal(
          canonicalJson(progressAfterNav),
          progressBeforeNavBytes,
          "navigation and reload changed no raw Progress bytes",
        );
        const navigationProgressByteIdentical = canonicalJson(progressAfterNav) === progressBeforeNavBytes;
        const headAfterNav = await readStoredTurn(correction2.turnId, "world move head after navigation");
        assert.equal(
          canonicalJson(headAfterNav),
          headBeforeNavBytes,
          "navigation and reload changed no raw head Turn bytes",
        );
        const navigationHeadTurnByteIdentical = canonicalJson(headAfterNav) === headBeforeNavBytes;

        page.off("request", onPageRequest);
        const providerSummary = scriptedProvider.summary();
        const sanitizeMove = (move) =>
          move === null || move === undefined
            ? null
            : {
                id: move.id,
                pressureId: move.pressureId,
                delivery: move.delivery,
                outcome: move.outcome,
                ...(move.ack !== undefined ? { ack: move.ack } : {}),
              };
        const sanitizePendingMove = (pending) =>
          pending === null || pending === undefined
            ? null
            : {
                id: pending.id,
                pressureId: pending.pressureId,
                selectedStoryPoint: pending.selectedStoryPoint,
                deliveries: pending.deliveries,
              };
        const providerTriggeredSignals = act10Call.signals.triggeredConsequences;
        const providerTriggeredConsequenceMatchesStored =
          providerTriggeredSignals.length === 1 &&
          providerTriggeredSignals[0].pressureId === "pressure:1" &&
          providerTriggeredSignals[0].storyPoint === 10 &&
          providerTriggeredSignals[0].ref === expectedTriggeredEvent.ref &&
          providerTriggeredSignals[0].consequence === risingTide.consequence;
        const openingConsequenceUsedInCarry =
          act9Snap.carriedEvents.length === 1 &&
          act9Snap.carriedEvents[0].kind === "pressure_triggered" &&
          act9Snap.carriedEvents[0].pressureId === "pressure:1" &&
          act9Snap.carriedEvents[0].consequence === risingTide.consequence;
        const act9CarriedEvent = act9Snap.carriedEvents[0];
        return {
          summary:
            "On a fresh scripted campaign, an accepted pressure update nudged pressure:1, the next Act received a code-selected unrequested world move whose raw Turn and pending state equal the deterministic core selection, and the public head hid its text. A deferred delivery stayed pending and a second delivery acknowledged shown advanced the clock once with an exact cause. Nudged shown moves filled the clock, triggered the pressure with its stored consequence, and the next model Turn prompt carried that consequence while its snapshot cleared the carry. No-model UI corrections copied pendingMove, clocks, causes, and carried events byte-for-byte. Same-ID replay after an Engine restart returned the same Turn with no provider call or cause entry. Tab navigation, Campaigns, reopen, and reload sent no Tavola POST and changed no raw Progress or head bytes. With GM notes off, Play and World showed no move or consequence state and World showed only the scene and GM notes hint. GM notes on showed the pressures with clocks, the pending move text, the triggered consequence, and recent causes newest first.",
          campaignId,
          campaignTitle,
          connection: {
            id: connectionId,
            displayName: connectionDisplayName,
            model: SCRIPTED_MODEL_ID,
          },
          opening: {
            turnId: openingTurnId,
            seedPresent: /^[0-9a-f]{32}$/u.test(seed),
            pressureId: risingTide.id,
            cadence: risingTide.cadence,
            consequenceUsedInCarry: openingConsequenceUsedInCarry,
          },
          act1: {
            turnId: act1.turnId,
            requestId: act1.requestId,
            storyPoint: act1.raw.storyPoint,
            move: sanitizeMove(act1.raw.move),
            nudgedStoryPoint: act1Tide.nudgedStoryPoint,
            clock: act1Tide.clock,
          },
          act2: {
            turnId: act2.turnId,
            requestId: act2.requestId,
            storyPoint: act2.raw.storyPoint,
            rawMove: sanitizeMove(act2.raw.move),
            rawPendingMove: sanitizePendingMove(act2Snap.pendingMove),
            publicPendingMoveHidden: !hasKeyDeep(publicHead2?.stateAfter, "pendingMove"),
            publicMoveHidden: !Object.hasOwn(publicHead2 ?? {}, "move"),
            publicPressuresHidden: !hasKeyDeep(publicHead2?.stateAfter, "pressures"),
            publicTextHidden: !act2PublicResponse.text.includes(delivered2.text),
            providerMoveIds: act2Calls[0].signals.moveIds,
            clock: act2Tide.clock,
            causeLog: act2Snap.causeLog,
          },
          act3: {
            turnId: act3.turnId,
            requestId: act3.requestId,
            storyPoint: act3.raw.storyPoint,
            rawMove: sanitizeMove(act3.raw.move),
            clockBefore: act3ClockBefore,
            clockAfter: act3Tide.clock,
            causeEntry: act3Snap.causeLog[0],
            pendingMove: sanitizePendingMove(act3Snap.pendingMove),
            providerMoveIds: act3Call.signals.moveIds,
          },
          act4: {
            turnId: act4.turnId,
            requestId: act4.requestId,
            storyPoint: act4.raw.storyPoint,
            rawMove: sanitizeMove(act4.raw.move),
            nudgedStoryPoint: act4Tide.nudgedStoryPoint,
            clock: act4Tide.clock,
          },
          act5: {
            turnId: act5.turnId,
            requestId: act5.requestId,
            storyPoint: act5.raw.storyPoint,
            rawMove: sanitizeMove(act5.raw.move),
            causeEntry: act5Snap.causeLog.at(-1),
            clock: act5Tide.clock,
          },
          act6: {
            turnId: act6.turnId,
            requestId: act6.requestId,
            storyPoint: act6.raw.storyPoint,
            rawMove: sanitizeMove(act6.raw.move),
            nudgedStoryPoint: act6Tide.nudgedStoryPoint,
            clock: act6Tide.clock,
          },
          act7: {
            turnId: act7.turnId,
            requestId: act7.requestId,
            storyPoint: act7.raw.storyPoint,
            rawMove: sanitizeMove(act7.raw.move),
            causeEntry: act7Snap.causeLog.at(-1),
            clock: act7Tide.clock,
          },
          act8: {
            turnId: act8.turnId,
            requestId: act8.requestId,
            storyPoint: act8.raw.storyPoint,
            rawMove: sanitizeMove(act8.raw.move),
            nudgedStoryPoint: act8Tide.nudgedStoryPoint,
            clock: act8Tide.clock,
          },
          act9: {
            turnId: act9.turnId,
            requestId: act9.requestId,
            storyPoint: act9.raw.storyPoint,
            rawMove: sanitizeMove(act9.raw.move),
            causeEntry: act9Snap.causeLog.at(-1),
            clock: act9Tide.clock,
            status: act9Tide.status,
            carriedEvent: {
              kind: act9CarriedEvent.kind,
              pressureId: act9CarriedEvent.pressureId,
              storyPoint: act9CarriedEvent.storyPoint,
              ref: act9CarriedEvent.ref,
              consequenceMatchesStored: act9CarriedEvent.consequence === risingTide.consequence,
            },
            publicHidesTriggeredConsequence: !act9PublicResponse.text.includes(risingTide.consequence),
            play: {
              normalViewHidesMoveAndTrigger: playNormalViewHidesMoveAndTrigger,
              hidesTriggeredPanel: playTriggerPanelCount === 0,
              hidesMoveLine: playMoveLineCount === 0,
              hidesTriggeredConsequenceText: playNormalViewHidesTriggeredText,
              hidesMoveText: playNormalViewHidesMoveText,
            },
          },
          correction1: {
            turnId: correction1.turnId,
            requestId: correction1.requestId,
            storyPoint: correction1.raw.storyPoint,
            providerCalls: correction1ProviderCalls,
            copied: correction1Copied,
            carriedEventsCount: correction1.raw.stateAfter.carriedEvents.length,
            pendingMoveNull: correction1.raw.stateAfter.pendingMove === null,
            rngKeyInherited: correction1.raw.stateAfter.rngKey === act9Snap.rngKey,
          },
          act10: {
            turnId: act10.turnId,
            requestId: act10.requestId,
            storyPoint: act10.raw.storyPoint,
            rawMove: sanitizeMove(act10.raw.move),
            pendingMove: sanitizePendingMove(act10Snap.pendingMove),
            carriedEventsAfter: act10Snap.carriedEvents,
            causeLogUnchanged: canonicalJson(act10Snap.causeLog) === canonicalJson(act9Snap.causeLog),
            providerMoveIds: act10Call.signals.moveIds,
            providerTriggeredConsequenceCount: providerTriggeredSignals.length,
            providerTriggeredConsequenceMatchesStored,
          },
          correction2: {
            turnId: correction2.turnId,
            requestId: correction2.requestId,
            storyPoint: correction2.raw.storyPoint,
            providerCalls: correction2ProviderCalls,
            copied: correction2Copied,
            hasPendingMove: correction2.raw.stateAfter.pendingMove !== null,
            pendingMoveId: correction2.raw.stateAfter.pendingMove?.id ?? null,
            carriedEventsEmpty: correction2.raw.stateAfter.carriedEvents.length === 0,
            rngKeyInherited: correction2.raw.stateAfter.rngKey === act10Snap.rngKey,
          },
          replay: {
            bootIdChanged: replayBootIdChanged,
            status: worldReplay.status,
            body: worldReplay.json,
            sameTurnId: replaySameTurnId,
            providerCallsUnchanged: replayProviderCallsUnchanged,
            nodeCountUnchanged: replayNodeCountUnchanged,
            progressNodesByteIdentical: replayProgressNodesByteIdentical,
            headSnapshotByteIdentical: replayHeadSnapshotByteIdentical,
            actRawByteIdentical: replayActRawByteIdentical,
            causeLogLengthBefore: headBeforeReplay.stateAfter.causeLog.length,
            causeLogLengthAfter: headAfterReplay.stateAfter.causeLog.length,
          },
          navigation: {
            visited: ["people", "quests", "world", "facts", "play", "campaigns", "play", "reload"],
            tavolaPosts: navTavolaPosts.length,
            providerCallsUnchanged: navigationProviderCallsUnchanged,
            progressByteIdentical: navigationProgressByteIdentical,
            headTurnByteIdentical: navigationHeadTurnByteIdentical,
            headTurnId: correction2.turnId,
            nodeCount: progressAfterNav.nodes.length,
          },
          worldUi: {
            gmNotesOffHintMatches: worldGmNotesHintMatches,
            pendingTextHiddenByDefault: worldPendingTextHiddenByDefault,
            plansRevealedText: worldPlansRevealedText,
            plansRouteGetCalls: worldPlansRouteGetCalls,
            triggeredConsequenceMatchesStored: worldTriggeredConsequenceMatchesStored,
            triggeredClockMatchesFull: worldTriggeredClockMatchesFull,
            causesNewestFirstExact: worldCausesNewestFirstExact,
            causeEntriesNewestFirst: act9Snap.causeLog.slice().reverse(),
            narrowOverflowOk: narrowWorldOverflow.ok,
          },
          providerCalls: providerSummary,
          screenshotChecks,
          screenshots,
        };
      },
    );

    const scriptedHistoryResult = await runStep(
      "scripted_history",
      "Scripted provider: regeneration, Previous version, Branch, save points, revealed guard, replay, and screenshots",
      async () => {
        const page = browserState.page;
        assert.ok(page, "browser page is open");
        const element = page.locator("marinara-capability-tavola").first();
        const connection = await ensureScriptedProviderAndConnection();
        const connectionId = connection.id;
        const connectionDisplayName = connection.displayName;

        const screenshotChecks = [];
        const screenshots = [];
        const capture = async (name, selector, options = {}) => {
          const check = await browserProof.captureTavolaScreenshot(
            page,
            path.join(evidenceDir, name),
            selector,
            options,
          );
          screenshotChecks.push({ name, selector, ...check });
          screenshots.push(name);
          return check;
        };
        const setNarrow = async () => {
          await page.setViewportSize({ width: 390, height: 844 });
          await delay(400);
          await browserProof.closeMobileSidebar(page);
        };
        const setWide = async () => {
          await page.setViewportSize({ width: 1440, height: 900 });
          await delay(300);
        };
        await setWide();

        const pageRequests = [];
        const onPageRequest = (request) => {
          try {
            const url = new URL(request.url());
            if (url.protocol === "http:" || url.protocol === "https:") {
              pageRequests.push({ method: request.method(), path: url.pathname });
            }
          } catch {
            // Ignore non-HTTP requests.
          }
        };
        page.on("request", onPageRequest);
        const regeneratePathPattern = /^\/api\/tavola\/campaigns\/[^/]+\/regenerate$/u;
        const countPageRequests = (method, pattern) =>
          pageRequests.filter((entry) => entry.method === method && pattern.test(entry.path)).length;

        await browserProof.reloadTavola(page);
        await browserProof.waitForTavolaScreen(page);
        await browserProof.backToCampaigns(page);
        await browserProof.newCampaignViaUi(page);

        const captureTallHistory = async (name, selector, options = {}) => {
          await browserProof.dismissToasts(page);
          await page.evaluate(() => window.scrollTo(0, 0));
          const hostHeight = await element.evaluate((node) => Math.ceil(node.getBoundingClientRect().height));
          const designViewport = { width: 1440, height: 900 };
          const captureHeight = Math.max(designViewport.height, hostHeight + 180);
          await page.setViewportSize({ width: designViewport.width, height: captureHeight });
          await delay(400);
          await page.evaluate(() => window.scrollTo(0, 0));
          await element.evaluate((node) => node.scrollIntoView({ block: "start", behavior: "instant" }));
          await delay(200);
          const required = await element.evaluate((node, selectors) => {
            const root = node.shadowRoot;
            return selectors.map((entry) => {
              const target = root?.querySelector(entry);
              if (!target) return { selector: entry, ok: false, reason: "missing" };
              const rect = target.getBoundingClientRect();
              return {
                selector: entry,
                ok: rect.width > 0 && rect.height > 0,
                width: Math.round(rect.width),
                height: Math.round(rect.height),
              };
            });
          }, options.mustBeVisible ?? []);
          for (const entry of required) {
            assert.equal(
              entry.ok,
              true,
              `${name}: required History section ${entry.selector} is present with size: ${JSON.stringify(required)}`,
            );
          }
          const check = await browserProof.assertTavolaScreenshotState(page, selector, {
            mustBeVisible: options.mustBeVisible ?? [],
          });
          await delay(200);
          const filePath = path.join(evidenceDir, name);
          await page.screenshot({ path: filePath, fullPage: false });
          const bytes = await readFile(filePath);
          screenshotChecks.push({
            name,
            selector,
            ...check,
            designViewport,
            imageWidth: bytes.readUInt32BE(16),
            imageHeight: bytes.readUInt32BE(20),
            requiredSections: required,
            fullHeightCapture: true,
          });
          screenshots.push(name);
          await page.setViewportSize(designViewport);
          await delay(400);
          return check;
        };

        const campaignTitle = "The Lantern Tower History";
        const campaignPremise = `A fogbound harbor waits beneath a dark lantern tower while the tide climbs the quay. ${SCRIPTED_MARKERS.opening}`;
        await browserProof.fillSetupFields(page, {
          title: campaignTitle,
          premise: campaignPremise,
          tone: "tense and watchful",
          writingDirections: "Keep the harbor tide and the lantern tower in clear view.",
          playerName: "Mara",
          playerDescription: "A ferry pilot with a brass harbor key and a steady hand.",
          contentBoundaries: "Stormbound harbor mystery.\n\nNo graphic injury.",
        });
        const picked = await browserProof.selectConnectionViaUi(page, connectionDisplayName);
        assert.equal(picked.connectionText, SCRIPTED_MODEL_ID, "history Connection model selected");
        const started = await browserProof.startCampaignViaUi(page);
        const campaignId = started.createBody.campaign.id;
        const openingTurnId = started.openingBody.turnId;
        assert.match(campaignId, /^tavola:campaign:/u, "history campaign id");
        assert.ok(typeof openingTurnId === "string" && openingTurnId.length > 0, "history opening turn id");
        await browserProof.waitForPlay(page);
        await element.locator('[data-testid="choice-0"]').waitFor({ state: "visible", timeout: 30_000 });

        const progressId = campaignId.replace("tavola:campaign:", "tavola:progress:");
        const readCampaignDetail = async () => {
          const response = await apiFetch(
            engineBase,
            `/api/tavola/campaigns/${encodeURIComponent(campaignId)}`,
          );
          assert.equal(response.status, 200, `history detail status: ${response.status}`);
          return response.json;
        };
        const waitForDetail = async (predicate, label, timeoutMs = 25_000) => {
          const deadline = Date.now() + timeoutMs;
          let last = null;
          while (Date.now() < deadline) {
            last = await readCampaignDetail();
            if (predicate(last)) return last;
            await delay(200);
          }
          throw new Error(
            `Campaign detail did not reach ${label}; head ${last?.progress?.headTurnId}, nodes ${last?.progress?.nodeCount}`,
          );
        };
        const readStoredTurnRow = async (turnId, label) => {
          let row = null;
          await waitForCondition(
            async () => {
              row = await readStoredDocument("turn", turnId);
              return Boolean(row);
            },
            10_000,
            `${label}: stored turn was not found on disk`,
          );
          return row;
        };
        const readStoredTurn = async (turnId, label) =>
          parseStoredData(await readStoredTurnRow(turnId, label));
        const readProgressRow = async () => {
          const row = await readStoredDocument("progress", progressId);
          assert.ok(row, "history stored progress row on disk");
          return row;
        };
        const waitForProgressData = async (predicate, label, timeoutMs = 10_000) => {
          let row = null;
          let data = null;
          await waitForCondition(
            async () => {
              row = await readStoredDocument("progress", progressId);
              if (!row) return false;
              data = parseStoredData(row);
              return predicate(data);
            },
            timeoutMs,
            `history raw Progress did not reach ${label}`,
          );
          return { row, data };
        };
        const readRawCampaign = async () => {
          const row = await readStoredDocument("campaign", campaignId);
          assert.ok(row, "history raw campaign document on disk");
          const data = parseStoredData(row);
          assert.match(data?.seed ?? "", /^[0-9a-f]{32}$/u, "history raw campaign seed");
          return { row, data };
        };
        const waitForRawCampaign = async (predicate, label, timeoutMs = 10_000) => {
          let row = null;
          let data = null;
          await waitForCondition(
            async () => {
              row = await readStoredDocument("campaign", campaignId);
              if (!row) return false;
              data = parseStoredData(row);
              return predicate(data, row);
            },
            timeoutMs,
            label,
          );
          return { row, data };
        };
        const scanStoredRows = async () => {
          const names = (await readdir(storedDocumentsDir).catch(() => [])).filter((name) =>
            /^[^.].*\.json$/u.test(name),
          );
          const rows = [];
          for (const name of names) {
            let parsed;
            try {
              parsed = JSON.parse(await readFile(path.join(storedDocumentsDir, name), "utf8"));
            } catch {
              continue;
            }
            const entries = Array.isArray(parsed) ? parsed : [parsed];
            rows.push(...entries.filter(Boolean));
          }
          return rows;
        };
        const turnRowsSnapshot = async () => {
          const rows = await scanStoredRows();
          const byId = new Map();
          for (const row of rows) {
            if (row.packageId !== PACKAGE_ID || row.kind !== "turn") continue;
            const data = parseStoredData(row);
            if (data?.campaignId !== campaignId) continue;
            byId.set(row.id, {
              dataText: typeof row.data === "string" ? row.data : canonicalJson(row.data),
              revision: row.revision,
              updatedAt: row.updatedAt,
            });
          }
          const snapshot = {};
          for (const id of [...byId.keys()].sort()) snapshot[id] = byId.get(id);
          return snapshot;
        };
        const assertHeadOnlyMove = async (
          beforeRow,
          beforeData,
          beforeTurns,
          expectedHeadTurnId,
          providerCallsBefore,
          label,
        ) => {
          let afterRow = null;
          let afterData = null;
          await waitForCondition(
            async () => {
              const row = await readStoredDocument("progress", progressId);
              if (!row) return false;
              const data = parseStoredData(row);
              if (data?.headTurnId !== expectedHeadTurnId || row.revision <= beforeRow.revision) return false;
              afterRow = row;
              afterData = data;
              return true;
            },
            10_000,
            `${label}: raw Progress flush`,
          );
          const afterTurns = await turnRowsSnapshot();
          const beforeIds = Object.keys(beforeTurns);
          const afterIds = Object.keys(afterTurns);
          const turnsCreated = afterIds.filter(
            (turnId) => !Object.prototype.hasOwnProperty.call(beforeTurns, turnId),
          ).length;
          const turnsChanged = beforeIds.filter((turnId) => {
            if (!Object.prototype.hasOwnProperty.call(afterTurns, turnId)) return true;
            return canonicalJson(afterTurns[turnId]) !== canonicalJson(beforeTurns[turnId]);
          }).length;
          const rawTurnBytesEqual =
            turnsCreated === 0 &&
            turnsChanged === 0 &&
            afterIds.every(
              (turnId) =>
                Object.prototype.hasOwnProperty.call(beforeTurns, turnId) &&
                afterTurns[turnId].dataText === beforeTurns[turnId].dataText,
            );
          assert.equal(afterData.headTurnId, expectedHeadTurnId, `${label}: head turn id`);
          assert.equal(
            canonicalJson(afterData.nodes),
            canonicalJson(beforeData.nodes),
            `${label}: Progress nodes are byte-identical`,
          );
          assert.equal(
            canonicalJson({ ...afterData, headTurnId: beforeData.headTurnId }),
            canonicalJson(beforeData),
            `${label}: raw Progress changes only headTurnId`,
          );
          assert.ok(afterRow.revision > beforeRow.revision, `${label}: Progress revision metadata changes`);
          assert.equal(scriptedProvider.totalCalls(), providerCallsBefore, `${label}: no provider call`);
          assert.deepEqual(
            Object.keys(afterTurns),
            Object.keys(beforeTurns),
            `${label}: no Turn document was created or removed`,
          );
          for (const turnId of Object.keys(beforeTurns)) {
            assert.deepEqual(
              afterTurns[turnId],
              beforeTurns[turnId],
              `${label}: Turn ${turnId} is unchanged`,
            );
          }
          return {
            headTurnId: afterData.headTurnId,
            progressRevisionBefore: beforeRow.revision,
            progressRevisionAfter: afterRow.revision,
            providerCalls: scriptedProvider.totalCalls() - providerCallsBefore,
            nodesByteIdentical: canonicalJson(afterData.nodes) === canonicalJson(beforeData.nodes),
            onlyHeadChanged:
              canonicalJson({ ...afterData, headTurnId: beforeData.headTurnId }) ===
              canonicalJson(beforeData),
            turnsCreated,
            turnsChanged,
            rawTurnBytesEqual,
          };
        };
        const historyCopyProjection = (snapshot) => ({
          pendingCheck: snapshot.pendingCheck,
          pendingMove: snapshot.pendingMove,
          clocks: snapshot.pressures.map((entry) => ({
            id: entry.id,
            clock: entry.clock,
            status: entry.status,
            lastMoveStoryPoint: entry.lastMoveStoryPoint,
            nudgedStoryPoint: entry.nudgedStoryPoint,
          })),
          causeLog: snapshot.causeLog,
          carriedEvents: snapshot.carriedEvents,
        });
        const pressureEffectProjection = (snapshot) => ({
          clocks: snapshot.pressures.map((entry) => ({
            id: entry.id,
            clock: entry.clock,
            status: entry.status,
            lastMoveStoryPoint: entry.lastMoveStoryPoint,
            nudgedStoryPoint: entry.nudgedStoryPoint,
          })),
          causeLog: snapshot.causeLog,
          carriedEvents: snapshot.carriedEvents,
          pendingMove: snapshot.pendingMove,
        });
        const waitEnabled = async (locator, label, timeoutMs = 20_000) => {
          await locator.waitFor({ state: "visible", timeout: timeoutMs });
          await waitForCondition(async () => !(await locator.isDisabled()), timeoutMs, label);
        };
        const readPageText = async (testId) =>
          ((await element.locator(`[data-testid="${testId}"]`).first().textContent()) ?? "").trim();

        const openingDetail = await waitForDetail(
          (detail) =>
            detail.progress?.headTurnId === openingTurnId &&
            detail.headTurn?.id === openingTurnId &&
            detail.progress?.inflightJobId === null,
          "history opening head",
        );
        assert.equal(openingDetail.state, "active", "history campaign active after opening");
        const openingRaw = await readStoredTurn(openingTurnId, "history opening");
        const rawCampaign = await readRawCampaign();
        const seed = rawCampaign.data.seed;
        const risingTide = openingRaw.stateAfter.pressures.find((entry) => entry.id === "pressure:1");
        assert.ok(risingTide, "opening creates pressure:1");
        assert.equal(risingTide.cadence, 3, "opening pressure:1 cadence");
        assert.deepEqual(risingTide.clock, { segments: 4, filled: 0 }, "opening pressure:1 clock");

        // Act 1 nudges pressure:1 so the Try target at story point 3 delivers
        // the deterministic world move together with its check.
        const actText = `Watch the quay stones. ${SCRIPTED_MARKERS.worldNudge}`;
        const actCallsBefore = scriptedProvider.totalCalls();
        const actUi = await browserProof.sendActViaUi(page, { kind: "say", text: actText });
        const actTurnId = actUi.body.turnId;
        const actRequestId = actUi.body.requestId;
        assert.ok(typeof actTurnId === "string" && actTurnId.length > 0, "history Act turn id");
        await browserProof.waitForPlayAction(page, actText, 40_000);
        const actDetail = await waitForDetail(
          (detail) =>
            detail.progress?.headTurnId === actTurnId &&
            detail.progress?.headRequestId === actRequestId &&
            detail.progress?.inflightJobId === null,
          "history Act head",
        );
        assert.equal(scriptedProvider.totalCalls(), actCallsBefore + 1, "history Act made one provider call");
        const actRaw = await readStoredTurn(actTurnId, "history Act");
        assert.equal(actRaw.storyPoint, 2, "history Act story point");
        assert.equal(actRaw.parentId, openingTurnId, "history Act parent is the opening");
        assert.equal(actRaw.request.action.kind, "say", "history Act action kind");
        const actSnap = actRaw.stateAfter;
        const actTide = actSnap.pressures.find((entry) => entry.id === "pressure:1");
        assert.equal(actTide.nudgedStoryPoint, 2, "history Act nudges pressure:1 for the next Turn");
        assert.deepEqual(actTide.clock, { segments: 4, filled: 0 }, "history Act clock unchanged");
        assert.equal(actSnap.pendingMove, null, "history Act has no pending move");
        assert.deepEqual(actSnap.causeLog, [], "history Act records no cause");

        // Try target offers a canned check and acknowledges the delivered move as shown.
        const targetText = `Cross the flooded stair to the lantern tower. ${SCRIPTED_MARKERS.historyTry}`;
        const targetCallsBefore = scriptedProvider.totalCalls();
        const targetUi = await browserProof.sendActViaUi(page, { kind: "try", text: targetText });
        const targetTurnId = targetUi.body.turnId;
        const targetRequestId = targetUi.body.requestId;
        const targetJobId = targetUi.body.jobId;
        assert.ok(typeof targetTurnId === "string" && targetTurnId.length > 0, "history target turn id");
        const targetStoryPoint = 3;
        const targetRngKey = deriveRngKey(seed, targetTurnId);
        const targetCheckId = checkIdFor(targetStoryPoint, targetRngKey);
        const historyOffer = SCRIPTED_TRY_ROLL_OFFERS.find(
          (offer) => rollCheck({ seed, checkId: targetCheckId, offer, sha256: sha256Hex }).band === "miss",
        );
        assert.ok(historyOffer, "a fixed canned Try offer yields a Miss for the history target");
        const expectedTargetResult = rollCheck({
          seed,
          checkId: targetCheckId,
          offer: historyOffer,
          sha256: sha256Hex,
        });
        scriptedProvider.provideCheckOffer("historyTry", historyOffer);
        await element.locator('[data-testid="pending-check"]').waitFor({ state: "visible", timeout: 40_000 });
        const targetDetail = await waitForDetail(
          (detail) =>
            detail.progress?.headTurnId === targetTurnId &&
            detail.progress?.headRequestId === targetRequestId &&
            detail.progress?.inflightJobId === null,
          "history target head",
        );
        assert.equal(targetDetail.headTurn?.kind, "act", "history target head kind act");
        assert.equal(
          scriptedProvider.totalCalls(),
          targetCallsBefore + 1,
          "history target made one provider call",
        );
        const targetRaw = await readStoredTurn(targetTurnId, "history target");
        assert.equal(targetRaw.storyPoint, targetStoryPoint, "history target story point");
        assert.equal(targetRaw.parentId, actTurnId, "history target parent is the nudge Act");
        assert.equal(targetRaw.rulesVersion, 1, "history target rules version");
        assert.deepEqual(
          targetRaw.request.action,
          { kind: "try", text: targetText },
          "history target action",
        );
        assert.equal(
          targetRaw.stateAfter.rngKey,
          targetRngKey,
          "history target rngKey derives from its turn id",
        );
        assert.ok(targetRaw.stateAfter.pendingCheck, "history target stores the pending check");
        assert.equal(targetRaw.stateAfter.pendingCheck.id, targetCheckId, "history target check id");
        assert.equal(
          targetRaw.stateAfter.pendingCheck.storyPoint,
          targetStoryPoint,
          "history target check story point",
        );
        assert.deepEqual(targetRaw.stateAfter.pendingCheck.offer, historyOffer, "history target check offer");
        assert.deepEqual(
          targetRaw.stateAfter.pendingCheck.result,
          {
            dice: [...expectedTargetResult.dice],
            total: expectedTargetResult.total,
            band: expectedTargetResult.band,
          },
          "history target stores the deterministic hidden result",
        );
        const targetRules = rulesForVersion(RULES_VERSION);
        assert.ok(targetRules, "history target rules table resolves");
        const targetDelivered = deliveredMoveForTurn({
          parent: actSnap,
          storyPoint: targetStoryPoint,
          rulesVersion: RULES_VERSION,
          rules: targetRules,
          seed,
          sha256: sha256Hex,
        });
        assert.equal(targetDelivered.ok, true, "history target deterministic move selection succeeded");
        assert.ok(targetDelivered.move, "history target delivers a world move");
        assert.equal(targetDelivered.move.id, "move:3:pressure:1", "history target move id");
        assert.equal(targetDelivered.move.pressureId, "pressure:1", "history target move pressure");
        const expectedTargetMove = {
          id: targetDelivered.move.id,
          pressureId: targetDelivered.move.pressureId,
          text: targetDelivered.move.text,
          delivery: 1,
          outcome: "shown",
          ack: "shown",
        };
        assert.deepEqual(targetRaw.move, expectedTargetMove, "history target stores the shown move outcome");
        const targetSnap = targetRaw.stateAfter;
        const targetTide = targetSnap.pressures.find((entry) => entry.id === "pressure:1");
        const expectedTargetCause = {
          storyPoint: targetStoryPoint,
          pressureId: "pressure:1",
          ref: targetDelivered.move.id,
          cause: "move_shown",
          filled: 1,
          segments: 4,
        };
        assert.deepEqual(
          targetSnap.causeLog,
          [expectedTargetCause],
          "history target records one move_shown cause",
        );
        assert.deepEqual(
          targetTide.clock,
          { segments: 4, filled: 1 },
          "history target advances pressure:1 once",
        );
        assert.equal(
          targetTide.lastMoveStoryPoint,
          targetStoryPoint,
          "history target sets lastMoveStoryPoint",
        );
        assert.equal(targetSnap.pendingMove, null, "history target clears pendingMove after shown ack");
        assert.deepEqual(targetSnap.carriedEvents, [], "history target carries no event");

        // No-model UI correction on the target head, then a named save point at that head.
        const correctionSummary = "Keeps the harbor log and watches the rising stair.";
        const correctionCallsBefore = scriptedProvider.totalCalls();
        await browserProof.openCampaignTab(page, "people");
        const npcDetails = element.locator('[data-testid="correction-details-npc-2"]');
        await npcDetails.locator("summary").click();
        const summaryField = element.locator('[data-testid="correction-field-npc-2-summary"]');
        await summaryField.waitFor({ state: "visible", timeout: 10_000 });
        await summaryField.fill(correctionSummary);
        const correctionResponsePromise = page.waitForResponse(
          (candidate) => {
            const pathname = new URL(candidate.url()).pathname;
            return (
              candidate.request().method() === "POST" &&
              /^\/api\/tavola\/campaigns\/[^/]+\/corrections$/u.test(pathname)
            );
          },
          { timeout: 30_000 },
        );
        await element.locator('[data-testid="correction-save-npc-2"]').click();
        const correctionResponse = await correctionResponsePromise;
        const correctionBody = await correctionResponse.json();
        assert.equal(
          correctionResponse.status(),
          200,
          `history correction status: ${correctionResponse.status()} ${JSON.stringify(correctionBody)}`,
        );
        assert.equal(correctionBody?.status, "committed", "history correction committed");
        const correctionTurnId = correctionBody.turnId;
        const correctionRequestId = correctionResponse.request().postDataJSON()?.requestId;
        assert.ok(typeof correctionTurnId === "string" && correctionTurnId.length > 0, "correction turn id");
        assert.ok(
          typeof correctionRequestId === "string" && correctionRequestId.length > 0,
          "correction request id",
        );
        await waitForDetail(
          (detail) =>
            detail.progress?.headTurnId === correctionTurnId &&
            detail.progress?.headRequestId === correctionRequestId &&
            detail.progress?.inflightJobId === null,
          "history correction head",
        );
        const correctionRaw = await readStoredTurn(correctionTurnId, "history correction");
        const correctionProviderCalls = scriptedProvider.totalCalls() - correctionCallsBefore;
        assert.equal(correctionProviderCalls, 0, "history correction made no provider call");
        assert.equal(correctionRaw.kind, "correction", "history correction raw kind");
        assert.equal(correctionRaw.model, null, "history correction stores a null model");
        assert.equal(correctionRaw.storyPoint, targetStoryPoint, "history correction story point");
        assert.equal(correctionRaw.parentId, targetTurnId, "history correction parent is the target");
        assert.equal(
          correctionRaw.stateAfter.rngKey,
          targetRngKey,
          "history correction inherits the target rngKey",
        );
        const correctionCopied = {
          pendingCheck:
            canonicalJson(correctionRaw.stateAfter.pendingCheck) === canonicalJson(targetSnap.pendingCheck),
          pendingMove:
            canonicalJson(correctionRaw.stateAfter.pendingMove) === canonicalJson(targetSnap.pendingMove),
          clocks:
            canonicalJson(historyCopyProjection(correctionRaw.stateAfter).clocks) ===
            canonicalJson(historyCopyProjection(targetSnap).clocks),
          causeLog: canonicalJson(correctionRaw.stateAfter.causeLog) === canonicalJson(targetSnap.causeLog),
          carriedEvents:
            canonicalJson(correctionRaw.stateAfter.carriedEvents) === canonicalJson(targetSnap.carriedEvents),
        };
        assert.deepEqual(
          correctionCopied,
          { pendingCheck: true, pendingMove: true, clocks: true, causeLog: true, carriedEvents: true },
          "history correction copies pendingCheck, pendingMove, clocks, causes, and carried events",
        );

        await element.locator('[data-testid="tab-history"]').click();
        await element
          .locator('[data-testid="history-screen"]')
          .waitFor({ state: "visible", timeout: 15_000 });
        await element
          .locator('[data-testid="history-loading"]')
          .waitFor({ state: "detached", timeout: 15_000 });
        const savePointName = "Before the regeneration";
        await element.locator('[data-testid="savepoint-add-name"]').fill(savePointName);
        await waitEnabled(element.locator('[data-testid="savepoint-add"]'), "save point Add is enabled");
        const addSavePointResponsePromise = page.waitForResponse(
          (candidate) => {
            const pathname = new URL(candidate.url()).pathname;
            return (
              candidate.request().method() === "POST" &&
              /^\/api\/tavola\/campaigns\/[^/]+\/save-points$/u.test(pathname)
            );
          },
          { timeout: 30_000 },
        );
        await element.locator('[data-testid="savepoint-add"]').click();
        const addSavePointResponse = await addSavePointResponsePromise;
        const addSavePointBody = await addSavePointResponse.json();
        assert.equal(
          addSavePointResponse.status(),
          200,
          `save point add status: ${addSavePointResponse.status()} ${JSON.stringify(addSavePointBody)}`,
        );
        const addSavePointPost = addSavePointResponse.request().postDataJSON();
        assert.equal(addSavePointPost.turnId, correctionTurnId, "save point add uses the correction head");
        assert.equal(addSavePointPost.name, savePointName, "save point add name");
        const addedSavePoints = addSavePointBody.campaign?.savePoints ?? [];
        assert.equal(addedSavePoints.length, 1, "one save point is stored");
        assert.equal(addedSavePoints[0].turnId, correctionTurnId, "save point stored at the correction head");
        const savePointId = addedSavePoints[0].id;
        await element
          .locator(`[data-testid="savepoint-${savePointId}"]`)
          .waitFor({ state: "visible", timeout: 15_000 });
        await waitForRawCampaign(
          (data, row) =>
            row.revision === addSavePointBody.revision &&
            (data.savePoints ?? []).some((entry) => entry.id === savePointId),
          "raw Campaign save point add flush",
        );

        // Regenerate the Try target through History and inspect the raw head rewind while held.
        await element.locator(`[data-testid="history-entry-${targetTurnId}"]`).waitFor({
          state: "visible",
          timeout: 20_000,
        });
        await element.locator(`[data-testid="history-entry-${targetTurnId}"]`).click();
        await element
          .locator('[data-testid="history-turn-action"]')
          .filter({ hasText: targetText })
          .waitFor({ state: "visible", timeout: 15_000 });
        const regenerateButton = element.locator('[data-testid="history-regenerate"]');
        await waitEnabled(regenerateButton, "History Regenerate button is enabled");
        await regenerateButton.click();
        await element.locator('[data-testid="history-regenerate-confirm-panel"]').waitFor({
          state: "visible",
          timeout: 10_000,
        });
        await capture(
          "platform-m2-regenerate-confirm-wide.png",
          '[data-testid="history-regenerate-confirm-panel"]',
          {
            block: "center",
            mustBeVisible: [
              '[data-testid="history-regenerate-confirm-panel"]',
              '[data-testid="history-regenerate-confirm"]',
            ],
          },
        );

        const regenerateHold = scriptedProvider.holdNextScenarioCall("historyRegenerate");
        const regenerateCallsBefore = scriptedProvider.totalCalls();
        const regenerateResponsePromise = page.waitForResponse(
          (candidate) =>
            candidate.request().method() === "POST" &&
            regeneratePathPattern.test(new URL(candidate.url()).pathname),
          { timeout: 30_000 },
        );
        await element.locator('[data-testid="history-regenerate-confirm"]').click();
        const regenerateResponse = await regenerateResponsePromise;
        const regenerateBody = await regenerateResponse.json();
        const regenerateRequestBody = regenerateResponse.request().postDataJSON();
        assert.equal(
          regenerateResponse.status(),
          202,
          `history regenerate status: ${regenerateResponse.status()} ${JSON.stringify(regenerateBody)}`,
        );
        assert.equal(regenerateBody?.status, undefined, "history regenerate returns a job");
        const siblingTurnId = regenerateBody.turnId;
        const regenerateRequestId = regenerateBody.requestId;
        const regenerateJobId = regenerateBody.jobId;
        assert.ok(typeof siblingTurnId === "string" && siblingTurnId.length > 0, "sibling turn id");
        assert.equal(regenerateRequestBody.targetTurnId, targetTurnId, "UI regenerate targets the Try turn");
        assert.equal(
          regenerateRequestBody.expectedHeadRequestId,
          correctionRequestId,
          "UI regenerate expects the correction head",
        );
        assert.equal(regenerateRequestBody.requestId, regenerateRequestId, "UI regenerate request id");
        await Promise.race([
          regenerateHold.started,
          delay(15_000).then(() => {
            throw new Error("The history regeneration provider call did not start.");
          }),
        ]);
        const rewindDuringRegenRow = await waitForProgressData(
          (data) =>
            data.headTurnId === actTurnId &&
            data.inflight?.turnId === siblingTurnId &&
            data.inflight?.regenerateTargetId === targetTurnId &&
            data.inflight?.guardHeadTurnId === actTurnId,
          "the regenerate rewind and inflight marker",
        );
        const rewindDuringRegen = rewindDuringRegenRow.data;
        const rewindHeadIsParent = rewindDuringRegen.headTurnId === actTurnId;
        const rewindInflight = {
          requestId: rewindDuringRegen.inflight?.requestId ?? null,
          turnId: rewindDuringRegen.inflight?.turnId ?? null,
          parentId: rewindDuringRegen.inflight?.parentId ?? null,
          guardHeadTurnId: rewindDuringRegen.inflight?.guardHeadTurnId ?? null,
          regenerateTargetId: rewindDuringRegen.inflight?.regenerateTargetId ?? null,
        };
        assert.equal(rewindHeadIsParent, true, "raw Progress head is rewound to the parent while held");
        assert.equal(rewindInflight.regenerateTargetId, targetTurnId, "inflight names the regenerate target");
        assert.equal(rewindInflight.guardHeadTurnId, actTurnId, "inflight guard is the parent");
        regenerateHold.release();
        await waitForDetail(
          (detail) =>
            detail.progress?.headTurnId === siblingTurnId &&
            detail.progress?.headRequestId === regenerateRequestId &&
            detail.progress?.inflightJobId === null,
          "history sibling head",
          40_000,
        );
        const progressAfterRegenRow = await waitForProgressData(
          (data) => data.inflight === null && data.nodes.some((node) => node.turnId === siblingTurnId),
          "the sibling node and cleared inflight",
        );
        const siblingRaw = await readStoredTurn(siblingTurnId, "history sibling");
        assert.equal(
          scriptedProvider.totalCalls(),
          regenerateCallsBefore + 1,
          "history regeneration made one provider call",
        );
        const regenerateProviderCall = scriptedProvider.callsForScenario("historyRegenerate").at(-1);
        assert.ok(regenerateProviderCall, "history regeneration provider call recorded");
        assert.equal(
          regenerateProviderCall.outcome,
          "completed",
          "history regeneration provider call completed",
        );
        const siblingSnap = siblingRaw.stateAfter;
        assert.equal(siblingRaw.kind, "act", "sibling raw kind");
        assert.equal(siblingRaw.parentId, targetRaw.parentId, "sibling has the target parent");
        assert.equal(siblingRaw.parentId, actTurnId, "sibling parent is the parent Act");
        assert.equal(siblingRaw.storyPoint, targetRaw.storyPoint, "sibling has the target story point");
        assert.equal(
          canonicalJson(siblingRaw.request.action),
          canonicalJson(targetRaw.request.action),
          "sibling has the target action",
        );
        assert.equal(siblingRaw.rulesVersion, targetRaw.rulesVersion, "sibling has the target rules version");
        assert.equal(siblingSnap.rngKey, targetSnap.rngKey, "sibling rngKey equals the target rngKey");
        assert.equal(siblingSnap.rngKey, targetRngKey, "sibling rngKey is the target key");
        const progressAfterRegen = progressAfterRegenRow.data;
        const targetNode = progressAfterRegen.nodes.find((node) => node.turnId === targetTurnId);
        const siblingNode = progressAfterRegen.nodes.find((node) => node.turnId === siblingTurnId);
        assert.ok(targetNode, "old target node remains indexed");
        assert.ok(siblingNode, "sibling node is indexed");
        assert.equal(siblingNode.parentId, targetNode.parentId, "sibling node has the target parent");
        assert.equal(
          siblingNode.storyPoint,
          targetNode.storyPoint,
          "sibling node has the target story point",
        );
        assert.equal(siblingNode.versionKey, targetNode.versionKey, "sibling versionKey equals the target");
        assert.equal(
          siblingNode.versionKey,
          targetSnap.rngKey,
          "sibling versionKey equals the target rngKey",
        );
        assert.equal(
          canonicalJson(siblingSnap.pendingCheck),
          canonicalJson(targetSnap.pendingCheck),
          "sibling pendingCheck is raw-identical to the target",
        );
        assert.equal(
          canonicalJson(siblingRaw.move),
          canonicalJson(targetRaw.move),
          "sibling Turn.move is identical to the target",
        );
        assert.equal(
          canonicalJson(pressureEffectProjection(siblingSnap)),
          canonicalJson(pressureEffectProjection(targetSnap)),
          "sibling clocks, causeLog, pendingMove, and carriedEvents equal the target effect",
        );
        assert.equal(
          canonicalJson(siblingSnap),
          canonicalJson(targetSnap),
          "sibling full snapshot equals the target snapshot",
        );
        const parentTide = actSnap.pressures.find((entry) => entry.id === "pressure:1");
        const targetClockDelta = targetTide.clock.filled - parentTide.clock.filled;
        const siblingClockDelta =
          siblingSnap.pressures.find((entry) => entry.id === "pressure:1").clock.filled -
          parentTide.clock.filled;
        assert.equal(targetClockDelta, 1, "the target clock effect is one segment");
        assert.equal(siblingClockDelta, 1, "the sibling clock effect is one segment, not doubled");
        assert.equal(actSnap.causeLog.length, 0, "parent has no cause entries");
        assert.equal(targetSnap.causeLog.length, 1, "target has one cause entry");
        assert.equal(siblingSnap.causeLog.length, 1, "sibling has one cause entry, not doubled");
        assert.deepEqual(siblingSnap.carriedEvents, [], "sibling carries no event");
        assert.equal(
          canonicalJson(siblingSnap.causeLog),
          canonicalJson(targetSnap.causeLog),
          "sibling causeLog equals the target causeLog",
        );
        const regenerationFacts = regenerateProviderCall.signals?.regenerationFacts ?? null;
        assert.ok(regenerationFacts, "regeneration provider prompt carried structured regeneration facts");
        assert.deepEqual(
          regenerationFacts.copiedCheck,
          targetSnap.pendingCheck.offer,
          "regeneration provider prompt copied the target check offer",
        );
        assert.deepEqual(
          regenerationFacts.copiedMove,
          targetRaw.move,
          "regeneration provider prompt copied the target world-move outcome",
        );
        const siblingNoticeCodes = (siblingRaw.notices ?? []).map((entry) => entry.code);
        assert.equal(
          siblingNoticeCodes.includes("regenerate_check_ignored"),
          true,
          "sibling records the ignored different model check notice",
        );
        assert.equal(
          siblingNoticeCodes.includes("regenerate_move_ack_ignored"),
          true,
          "sibling records the ignored conflicting moveAck notice",
        );
        assert.equal(
          canonicalJson(siblingRaw.response.check),
          canonicalJson(targetRaw.response.check),
          "sibling response keeps the copied check offer",
        );
        assert.equal(
          canonicalJson(siblingRaw.response.check) === canonicalJson(SCRIPTED_HISTORY_REGENERATE_CHECK),
          false,
          "sibling response does not use the different model check",
        );
        const historyAfterRegen = await apiFetch(
          engineBase,
          `/api/tavola/campaigns/${encodeURIComponent(campaignId)}/history`,
        );
        assert.equal(historyAfterRegen.status, 200, "history after regeneration status");
        assert.equal(
          historyAfterRegen.json?.path?.at(-1)?.turnId,
          siblingTurnId,
          "history path ends at the sibling",
        );
        assert.equal(
          progressAfterRegen.nodes.some((node) => node.turnId === correctionTurnId),
          true,
          "old correction remains indexed",
        );
        const targetIndexed = progressAfterRegen.nodes.some((node) => node.turnId === targetTurnId);
        const correctionIndexed = progressAfterRegen.nodes.some((node) => node.turnId === correctionTurnId);
        const correctionIsBranchTip = (historyAfterRegen.json?.branches ?? []).some(
          (branch) => branch.turnId === correctionTurnId,
        );
        assert.equal(correctionIsBranchTip, true, "old correction remains a History branch tip");
        const targetTurnReadable = await apiFetch(
          engineBase,
          `/api/tavola/campaigns/${encodeURIComponent(campaignId)}/turns/${encodeURIComponent(targetTurnId)}`,
        );
        assert.equal(targetTurnReadable.status, 200, "old target turn remains readable");
        const correctionTurnReadable = await apiFetch(
          engineBase,
          `/api/tavola/campaigns/${encodeURIComponent(campaignId)}/turns/${encodeURIComponent(correctionTurnId)}`,
        );
        assert.equal(correctionTurnReadable.status, 200, "old correction turn remains readable");

        // History wide and 390px screenshots with path, selected Turn, versions, and save points.
        await waitForCondition(
          async () =>
            (await element.locator(`[data-testid="history-entry-${siblingTurnId}"]`).count()) > 0 &&
            (await element.locator(`[data-testid="history-entry-${siblingTurnId}"]`).first().isVisible()),
          30_000,
          "History showed the regenerated sibling",
        );
        await element
          .locator('[data-testid="history-versions"]')
          .waitFor({ state: "visible", timeout: 15_000 });
        await element
          .locator('[data-testid="history-savepoints"]')
          .waitFor({ state: "visible", timeout: 15_000 });
        await element
          .locator('[data-testid="history-selected-turn"]')
          .waitFor({ state: "visible", timeout: 15_000 });
        await element
          .locator('[data-testid="savepoint-rename-' + savePointId + '"]')
          .waitFor({ state: "visible", timeout: 10_000 });
        await captureTallHistory("platform-m2-history-wide.png", '[data-testid="history-selected"]', {
          block: "start",
          mustBeVisible: [
            '[data-testid="history-path"]',
            '[data-testid="history-selected"]',
            '[data-testid="history-versions"]',
            '[data-testid="history-savepoints"]',
          ],
        });
        await setNarrow();
        const narrowHistoryOverflow = await browserProof.measureTavolaOverflow(page);
        assert.equal(
          narrowHistoryOverflow.ok,
          true,
          `390px History view has no horizontal overflow: ${JSON.stringify(narrowHistoryOverflow)}`,
        );
        await capture("platform-m2-history-390.png", '[data-testid="history-path"]', {
          block: "center",
          mustBeVisible: ['[data-testid="history-path"]'],
        });
        await setWide();

        // Previous version moves the head back to the old target as a head-only write.
        const previousButton = element.locator('[data-testid="history-previous-version"]');
        await waitEnabled(previousButton, "Previous version button is enabled", 30_000);
        assert.equal(
          await previousButton.getAttribute("data-turn-id"),
          targetTurnId,
          "previous version target",
        );
        const previousProgressBefore = await readProgressRow();
        const previousDataBefore = parseStoredData(previousProgressBefore);
        const previousTurnsBefore = await turnRowsSnapshot();
        const previousCallsBefore = scriptedProvider.totalCalls();
        await previousButton.click();
        await waitForDetail(
          (detail) =>
            detail.progress?.headTurnId === targetTurnId &&
            detail.progress?.headRequestId === targetRequestId &&
            detail.progress?.inflightJobId === null,
          "Previous version head",
        );
        const previousResult = await assertHeadOnlyMove(
          previousProgressBefore,
          previousDataBefore,
          previousTurnsBefore,
          targetTurnId,
          previousCallsBefore,
          "Previous version",
        );

        // Branch from the parent Act, then send a new ordinary Act with a fresh key.
        await waitForCondition(
          async () =>
            (await element
              .locator(`[data-testid="history-entry-${targetTurnId}"]`)
              .getAttribute("aria-current")) === "true",
          20_000,
          "History marked the target as the current head",
        );
        await element.locator(`[data-testid="history-entry-${actTurnId}"]`).click();
        const branchButton = element.locator('[data-testid="history-branch"]');
        await waitEnabled(branchButton, "Branch from here button is enabled", 20_000);
        const branchProgressBefore = await readProgressRow();
        const branchDataBefore = parseStoredData(branchProgressBefore);
        const branchTurnsBefore = await turnRowsSnapshot();
        const branchCallsBefore = scriptedProvider.totalCalls();
        await branchButton.click();
        await waitForDetail(
          (detail) =>
            detail.progress?.headTurnId === actTurnId &&
            detail.progress?.headRequestId === actRequestId &&
            detail.progress?.inflightJobId === null,
          "Branch head",
        );
        const branchResult = await assertHeadOnlyMove(
          branchProgressBefore,
          branchDataBefore,
          branchTurnsBefore,
          actTurnId,
          branchCallsBefore,
          "Branch",
        );
        await waitForCondition(
          async () =>
            (await element
              .locator(`[data-testid="history-entry-${actTurnId}"]`)
              .getAttribute("aria-current")) === "true",
          20_000,
          "History marked the parent Act as the current head",
        );

        await element.locator('[data-testid="tab-play"]').click();
        await element.locator('[data-testid="composer-send"]').waitFor({ state: "visible", timeout: 15_000 });
        const freshText = `Go back to the ferry. ${SCRIPTED_MARKERS.historyFresh}`;
        const freshCallsBefore = scriptedProvider.totalCalls();
        const freshUi = await browserProof.sendActViaUi(page, { kind: "do", text: freshText });
        const freshTurnId = freshUi.body.turnId;
        const freshRequestId = freshUi.body.requestId;
        const freshJobId = freshUi.body.jobId;
        assert.ok(typeof freshTurnId === "string" && freshTurnId.length > 0, "fresh Act turn id");
        await browserProof.waitForPlayAction(page, freshText, 40_000);
        await waitForDetail(
          (detail) =>
            detail.progress?.headTurnId === freshTurnId &&
            detail.progress?.headRequestId === freshRequestId &&
            detail.progress?.inflightJobId === null,
          "fresh Act head",
        );
        const freshCalls = scriptedProvider.totalCalls() - freshCallsBefore;
        assert.equal(freshCalls, 1, "fresh Act made one provider call");
        const freshRaw = await readStoredTurn(freshTurnId, "history fresh Act");
        assert.equal(freshRaw.kind, "act", "fresh Act kind");
        assert.equal(freshRaw.parentId, actTurnId, "fresh Act parent is the parent Act");
        assert.equal(freshRaw.storyPoint, targetStoryPoint, "fresh Act story point");
        assert.deepEqual(freshRaw.request.action, { kind: "do", text: freshText }, "fresh Act Do action");
        assert.notEqual(freshTurnId, targetTurnId, "fresh Act turn id differs from the target");
        assert.notEqual(freshTurnId, siblingTurnId, "fresh Act turn id differs from the sibling");
        assert.notEqual(freshTurnId, correctionTurnId, "fresh Act turn id differs from the correction");
        const freshRngKey = freshRaw.stateAfter.rngKey;
        assert.match(freshRngKey, /^[0-9a-f]{32}$/u, "fresh Act rngKey is 32 hex characters");
        assert.equal(
          freshRngKey,
          deriveRngKey(seed, freshTurnId),
          "fresh Act rngKey derives from its new turn id",
        );
        assert.notEqual(freshRngKey, targetSnap.rngKey, "fresh Act rngKey differs from the target key");
        let freshProgressRow = null;
        let freshProgress = null;
        await waitForCondition(
          async () => {
            freshProgressRow = await readStoredDocument("progress", progressId);
            freshProgress = parseStoredData(freshProgressRow);
            return (
              freshProgress?.inflight === null &&
              freshProgress?.nodes.some((node) => node.turnId === freshTurnId)
            );
          },
          10_000,
          "fresh Act Progress node",
        );
        const freshNode = freshProgress.nodes.find((node) => node.turnId === freshTurnId);
        assert.ok(freshNode, "fresh Act node is indexed");
        assert.equal(freshNode.versionKey, freshRngKey, "fresh Act versionKey equals its rngKey");
        assert.notEqual(
          freshNode.versionKey,
          targetNode.versionKey,
          "fresh Act versionKey differs from the target",
        );

        // Load the saved correction head, then rename the save point as a Campaign-only write.
        await element.locator('[data-testid="tab-history"]').click();
        await element
          .locator('[data-testid="history-screen"]')
          .waitFor({ state: "visible", timeout: 15_000 });
        await element
          .locator('[data-testid="history-loading"]')
          .waitFor({ state: "detached", timeout: 15_000 });
        const loadButton = element.locator(`[data-testid="savepoint-load-${savePointId}"]`);
        await waitEnabled(loadButton, "Save point Load button is enabled", 20_000);
        const loadProgressBefore = await readProgressRow();
        const loadDataBefore = parseStoredData(loadProgressBefore);
        const loadTurnsBefore = await turnRowsSnapshot();
        const loadCallsBefore = scriptedProvider.totalCalls();
        await loadButton.click();
        await waitForDetail(
          (detail) =>
            detail.progress?.headTurnId === correctionTurnId &&
            detail.progress?.headRequestId === correctionRequestId &&
            detail.progress?.inflightJobId === null,
          "save point load head",
        );
        const loadResult = await assertHeadOnlyMove(
          loadProgressBefore,
          loadDataBefore,
          loadTurnsBefore,
          correctionTurnId,
          loadCallsBefore,
          "Save point load",
        );
        await waitForCondition(
          async () =>
            (await element
              .locator(`[data-testid="history-entry-${correctionTurnId}"]`)
              .getAttribute("aria-current")) === "true",
          20_000,
          "History marked the correction save point head as current",
        );

        const renameName = "Renamed after the regeneration";
        const campaignBeforeRename = await waitForRawCampaign(
          (data) => (data.savePoints ?? []).some((entry) => entry.id === savePointId),
          "campaign row before rename flush",
        );
        const progressBeforeRename = await readProgressRow();
        const progressDataBeforeRename = parseStoredData(progressBeforeRename);
        const renameButton = element.locator(`[data-testid="savepoint-rename-${savePointId}"]`);
        await waitEnabled(renameButton, "Save point Rename button is enabled", 15_000);
        await renameButton.click();
        const renameInput = element.locator(`[data-testid="savepoint-rename-input-${savePointId}"]`);
        await renameInput.waitFor({ state: "visible", timeout: 10_000 });
        await renameInput.fill(renameName);
        const renameResponsePromise = page.waitForResponse(
          (candidate) =>
            candidate.request().method() === "PATCH" &&
            new URL(candidate.url()).pathname.endsWith(`/save-points/${encodeURIComponent(savePointId)}`),
          { timeout: 30_000 },
        );
        await element.locator(`[data-testid="savepoint-rename-save-${savePointId}"]`).click();
        const renameResponse = await renameResponsePromise;
        const renameBody = await renameResponse.json();
        assert.equal(
          renameResponse.status(),
          200,
          `save point rename status: ${renameResponse.status()} ${JSON.stringify(renameBody)}`,
        );
        await waitForCondition(
          async () =>
            (
              (await element.locator(`[data-testid="savepoint-${savePointId}"]`).textContent()) ?? ""
            ).includes(renameName),
          10_000,
          "History showed the renamed save point",
        );
        const campaignAfterRenameRow = await waitForRawCampaign(
          (data, row) =>
            row.revision > campaignBeforeRename.row.revision &&
            (data.savePoints ?? []).some((entry) => entry.id === savePointId && entry.name === renameName),
          "raw Campaign save point rename flush",
        );
        const campaignAfterRename = campaignAfterRenameRow.row;
        const campaignDataAfterRename = campaignAfterRenameRow.data;
        const progressAfterRename = await readProgressRow();
        const progressDataAfterRename = parseStoredData(progressAfterRename);
        const renamedSavePoint = campaignDataAfterRename.savePoints.find((entry) => entry.id === savePointId);
        assert.equal(renamedSavePoint?.name, renameName, "stored save point has the renamed name");
        assert.equal(renamedSavePoint?.turnId, correctionTurnId, "renamed save point keeps its turn");
        assert.ok(
          campaignAfterRename.revision > campaignBeforeRename.row.revision,
          "save point rename changes the Campaign revision",
        );
        assert.equal(
          progressAfterRename.revision,
          progressBeforeRename.revision,
          "save point rename does not change the Progress revision",
        );
        assert.equal(
          canonicalJson(progressDataAfterRename),
          canonicalJson(progressDataBeforeRename),
          "save point rename leaves raw Progress unchanged",
        );

        // Move back to the regenerated sibling, Roll its copied stored result, then
        // check the global revealed-check guard on the old target branch.
        // The sibling is a version of the old target on the current path, so it
        // is reached through the target's version list, not the branch tips.
        await element.locator(`[data-testid="history-entry-${targetTurnId}"]`).click();
        const siblingTipButton = element.locator(
          `[data-testid="history-version-branch"][data-turn-id="${siblingTurnId}"]`,
        );
        await waitEnabled(siblingTipButton, "sibling Branch from here is enabled", 20_000);
        const backToSiblingProgressBefore = await readProgressRow();
        const backToSiblingDataBefore = parseStoredData(backToSiblingProgressBefore);
        const backToSiblingTurnsBefore = await turnRowsSnapshot();
        const backToSiblingCallsBefore = scriptedProvider.totalCalls();
        await siblingTipButton.click();
        await waitForDetail(
          (detail) =>
            detail.progress?.headTurnId === siblingTurnId &&
            detail.progress?.headRequestId === regenerateRequestId &&
            detail.progress?.inflightJobId === null,
          "sibling branch head",
        );
        const backToSiblingResult = await assertHeadOnlyMove(
          backToSiblingProgressBefore,
          backToSiblingDataBefore,
          backToSiblingTurnsBefore,
          siblingTurnId,
          backToSiblingCallsBefore,
          "Branch to sibling",
        );
        await waitForCondition(
          async () =>
            (await element
              .locator(`[data-testid="history-entry-${siblingTurnId}"]`)
              .getAttribute("aria-current")) === "true",
          20_000,
          "History marked the sibling as the current head",
        );

        await element.locator('[data-testid="tab-play"]').click();
        await element.locator('[data-testid="pending-check"]').waitFor({ state: "visible", timeout: 20_000 });
        const rollButton = element.locator('[data-testid="check-roll"]');
        await waitEnabled(rollButton, "Roll button is enabled", 15_000);
        const rollCallsBefore = scriptedProvider.totalCalls();
        const rollResponsePromise = page.waitForResponse(
          (candidate) =>
            candidate.request().method() === "POST" &&
            /^\/api\/tavola\/campaigns\/[^/]+\/roll$/u.test(new URL(candidate.url()).pathname),
          { timeout: 30_000 },
        );
        await rollButton.click();
        const rollResponse = await rollResponsePromise;
        const rollBody = await rollResponse.json();
        assert.equal(
          rollResponse.status(),
          202,
          `history Roll status: ${rollResponse.status()} ${JSON.stringify(rollBody)}`,
        );
        const rollTurnId = rollBody.turnId;
        const rollRequestId = rollBody.requestId;
        const rollJobId = rollBody.jobId;
        const rollPost = rollResponse.request().postDataJSON();
        assert.equal(rollPost.expectedHeadRequestId, regenerateRequestId, "Roll expects the sibling head");
        assert.equal(rollPost.checkId, targetCheckId, "Roll uses the copied check id");
        await waitForDetail(
          (detail) =>
            detail.progress?.headTurnId === rollTurnId &&
            detail.progress?.headRequestId === rollRequestId &&
            detail.progress?.inflightJobId === null,
          "history Roll head",
          40_000,
        );
        const rollCalls = scriptedProvider.totalCalls() - rollCallsBefore;
        assert.equal(rollCalls, 1, "Roll made one provider call");
        const rollRaw = await readStoredTurn(rollTurnId, "history Roll");
        assert.equal(rollRaw.kind, "roll", "history Roll kind");
        assert.equal(rollRaw.parentId, siblingTurnId, "history Roll parent is the sibling");
        assert.equal(rollRaw.storyPoint, siblingRaw.storyPoint + 1, "history Roll story point advances once");
        const targetStoredResult = targetSnap.pendingCheck.result;
        assert.deepEqual(
          rollRaw.roll,
          {
            checkId: targetCheckId,
            dice: [...targetStoredResult.dice],
            total: targetStoredResult.total,
            band: targetStoredResult.band,
          },
          "Roll reveals the copied stored dice, total, and band",
        );
        assert.equal(rollRaw.stateAfter.pendingCheck, null, "Roll clears the pending check");
        await element.locator('[data-testid="roll-result"]').waitFor({ state: "visible", timeout: 15_000 });
        const rollDiceText = await readPageText("roll-dice");
        const rollTotalText = await readPageText("roll-total");
        const rollBandText = await readPageText("roll-band");
        assert.equal(
          rollDiceText,
          targetStoredResult.dice.join(", "),
          "Roll UI dice match the stored result",
        );
        assert.equal(
          rollTotalText,
          String(targetStoredResult.total),
          "Roll UI total matches the stored result",
        );
        assert.equal(rollBandText, "Miss", "Roll UI band matches the stored Miss result");
        await waitForProgressData(
          (data) =>
            data.headTurnId === rollTurnId &&
            data.inflight === null &&
            data.nodes.some((node) => node.turnId === rollTurnId),
          "the Roll node and cleared inflight",
        );

        const rollDetail = await readCampaignDetail();
        const currentHeadRequestId = rollDetail.progress?.headRequestId ?? null;
        assert.equal(currentHeadRequestId, rollRequestId, "Roll is the current head request");
        const guardProgressBefore = await readProgressRow();
        const guardDataBefore = parseStoredData(guardProgressBefore);
        const guardCallsBefore = scriptedProvider.totalCalls();
        const guardRequestId = randomCredential(8, "hist-revealed-");
        const revealedAttempt = await apiFetch(
          engineBase,
          `/api/tavola/campaigns/${encodeURIComponent(campaignId)}/regenerate`,
          {
            method: "POST",
            body: {
              requestId: guardRequestId,
              targetTurnId,
              expectedHeadRequestId: currentHeadRequestId,
            },
          },
        );
        assert.equal(revealedAttempt.status, 409, "revealed regenerate attempt status");
        assert.equal(revealedAttempt.json?.error, "regenerate_revealed", "revealed regenerate error");
        const guardProgressAfter = await readProgressRow();
        const guardDataAfter = parseStoredData(guardProgressAfter);
        assert.equal(
          canonicalJson(guardDataAfter),
          canonicalJson(guardDataBefore),
          "revealed regenerate attempt changes no raw Progress bytes",
        );
        assert.equal(
          guardProgressAfter.revision,
          guardProgressBefore.revision,
          "revealed attempt keeps Progress revision",
        );
        assert.equal(
          scriptedProvider.totalCalls(),
          guardCallsBefore,
          "revealed attempt makes no provider call",
        );
        const currentPathTurnIds = [];
        const nodeById = new Map(guardDataAfter.nodes.map((node) => [node.turnId, node]));
        let pathCursor = guardDataAfter.headTurnId;
        while (pathCursor !== null && !currentPathTurnIds.includes(pathCursor)) {
          currentPathTurnIds.push(pathCursor);
          pathCursor = nodeById.get(pathCursor)?.parentId ?? null;
        }
        const targetOnCurrentPath = currentPathTurnIds.includes(targetTurnId);
        assert.equal(targetOnCurrentPath, false, "old target is not on the current head path");

        // Replay the earlier regenerate request after an Engine restart.
        const replayProgressBeforeRow = await readProgressRow();
        const replayDataBefore = parseStoredData(replayProgressBeforeRow);
        const replayHeadTurnBefore = await readStoredTurn(rollTurnId, "history head before replay");
        const replayTurnsBefore = await turnRowsSnapshot();
        const replayCallsBefore = scriptedProvider.totalCalls();
        const replayRestart = await restartEngine(engineBase, engineProcess);
        assert.equal(
          replayRestart.bootIdChanged,
          true,
          "Engine restart before history replay changed bootId",
        );
        const replayBootIdChanged = replayRestart.bootIdChanged === true;
        delete replayRestart.bootIdBefore;
        delete replayRestart.bootIdAfter;
        const historyReplay = await apiFetch(
          engineBase,
          `/api/tavola/campaigns/${encodeURIComponent(campaignId)}/regenerate`,
          { method: "POST", body: regenerateRequestBody },
        );
        assert.equal(historyReplay.status, 200, `history replay status: ${historyReplay.status}`);
        assert.deepEqual(
          historyReplay.json,
          { status: "committed", turnId: siblingTurnId },
          "history replay returns the committed sibling turn",
        );
        const replayProgressAfterRow = await readProgressRow();
        const replayDataAfter = parseStoredData(replayProgressAfterRow);
        const replayHeadTurnAfter = await readStoredTurn(rollTurnId, "history head after replay");
        const replayTurnsAfter = await turnRowsSnapshot();
        assert.equal(
          canonicalJson(replayDataAfter),
          canonicalJson(replayDataBefore),
          "history replay changes no raw Progress bytes",
        );
        assert.equal(
          canonicalJson(replayHeadTurnBefore),
          canonicalJson(replayHeadTurnAfter),
          "history replay changes no head Turn bytes",
        );
        assert.deepEqual(replayTurnsAfter, replayTurnsBefore, "history replay changes no Turn documents");
        assert.equal(
          scriptedProvider.totalCalls(),
          replayCallsBefore,
          "history replay makes no provider call",
        );
        const replayDetail = await readCampaignDetail();
        assert.equal(
          replayDetail.progress?.headTurnId,
          rollTurnId,
          "history replay keeps the head at the Roll turn",
        );

        // Navigation through History, Play, and reload makes no Tavola POST and changes no raw state.
        const navRequestsStart = pageRequests.length;
        const navProgressBeforeRow = await readProgressRow();
        const navDataBefore = parseStoredData(navProgressBeforeRow);
        const navHeadTurnBefore = await readStoredTurn(rollTurnId, "history head before navigation");
        const navCallsBefore = scriptedProvider.totalCalls();
        const navVisited = [];
        await element.locator('[data-testid="tab-history"]').click();
        await element
          .locator('[data-testid="history-screen"]')
          .waitFor({ state: "visible", timeout: 15_000 });
        await element
          .locator(`[data-testid="history-entry-${rollTurnId}"]`)
          .waitFor({ state: "visible", timeout: 20_000 });
        navVisited.push("history");
        const siblingTurnGet = page.waitForResponse(
          (candidate) =>
            candidate.request().method() === "GET" &&
            new URL(candidate.url()).pathname.endsWith(`/turns/${encodeURIComponent(siblingTurnId)}`),
          { timeout: 15_000 },
        );
        await element.locator(`[data-testid="history-entry-${siblingTurnId}"]`).click();
        await siblingTurnGet;
        navVisited.push("history-select-sibling");
        await element.locator('[data-testid="tab-play"]').click();
        await element.locator('[data-testid="play-turn"]').waitFor({ state: "visible", timeout: 15_000 });
        navVisited.push("play");
        await browserProof.reloadTavola(page);
        const navReloadScreen = await browserProof.waitForTavolaScreen(page);
        assert.equal(navReloadScreen.screen, "play", "reload restored Play after History navigation");
        await browserProof.waitForPlay(page);
        await element.locator('[data-testid="play-turn"]').waitFor({ state: "visible", timeout: 30_000 });
        navVisited.push("reload");
        const navTavolaPosts = pageRequests
          .slice(navRequestsStart)
          .filter((entry) => entry.method === "POST" && entry.path.startsWith("/api/tavola"));
        assert.deepEqual(navTavolaPosts, [], "History and Play navigation and reload made no Tavola POST");
        assert.equal(
          scriptedProvider.totalCalls(),
          navCallsBefore,
          "History navigation made no provider call",
        );
        const navProgressAfterRow = await readProgressRow();
        const navDataAfter = parseStoredData(navProgressAfterRow);
        const navHeadTurnAfter = await readStoredTurn(rollTurnId, "history head after navigation");
        assert.equal(
          canonicalJson(navDataAfter),
          canonicalJson(navDataBefore),
          "History navigation changed no raw Progress bytes",
        );
        assert.equal(
          canonicalJson(navHeadTurnAfter),
          canonicalJson(navHeadTurnBefore),
          "History navigation changed no head Turn bytes",
        );

        page.off("request", onPageRequest);
        const providerSummary = scriptedProvider.summary();
        const sanitizeMove = (move) =>
          move === null || move === undefined
            ? null
            : {
                id: move.id,
                pressureId: move.pressureId,
                delivery: move.delivery,
                outcome: move.outcome,
                ...(move.ack !== undefined ? { ack: move.ack } : {}),
              };
        const sanitizePendingCheckSummary = (pending) =>
          pending === null || pending === undefined
            ? null
            : {
                id: pending.id,
                storyPoint: pending.storyPoint,
                rulesVersion: pending.rulesVersion,
                dice: [...pending.result.dice],
                total: pending.result.total,
                band: pending.result.band,
                formula: `${pending.offer.count}d${pending.offer.sides}`,
                pressureId: pending.offer.pressureId ?? null,
              };
        return {
          summary:
            "On a fresh scripted campaign, a Try turn offered a canned check and acknowledged a code-selected world move as shown. History regenerated that turn, rewound the head to its parent before generation, and committed a sibling with the same parent, story point, action, rules version, rngKey, versionKey, raw pendingCheck, Turn.move, clocks, causeLog, and carried events. The regeneration prompt carried both copied facts and the conflicting model check and moveAck became ignore notices. Previous version and Branch changed only the head and created or changed no Turn document or provider call. A new Act on the branch received a fresh Turn ID, rngKey, and versionKey. Loading the named save point returned to the correction head as a head-only write, and renaming it changed only the Campaign revision. Roll on the regenerated sibling revealed the copied stored dice, total, and band. A regenerate call on the old target from the other branch returned 409 regenerate_revealed with no Progress change. Replaying the earlier regenerate after an Engine restart returned committed with the same turn ID and no head move, provider call, or Progress change. History and Play navigation and reload made no Tavola POST and changed no raw Progress or head Turn bytes.",
          campaignId,
          campaignTitle,
          connection: {
            id: connectionId,
            displayName: connectionDisplayName,
            model: SCRIPTED_MODEL_ID,
          },
          opening: {
            turnId: openingTurnId,
            pressureId: risingTide.id,
            cadence: risingTide.cadence,
            clock: risingTide.clock,
          },
          act: {
            turnId: actTurnId,
            requestId: actRequestId,
            storyPoint: actRaw.storyPoint,
            nudgedStoryPoint: actTide.nudgedStoryPoint,
            clock: actTide.clock,
          },
          target: {
            turnId: targetTurnId,
            requestId: targetRequestId,
            jobId: targetJobId,
            storyPoint: targetRaw.storyPoint,
            rngKey: targetRngKey,
            checkId: targetCheckId,
            pendingCheck: sanitizePendingCheckSummary(targetSnap.pendingCheck),
            move: sanitizeMove(targetRaw.move),
            clockBefore: parentTide.clock,
            clockAfter: targetTide.clock,
            causeEntry: targetSnap.causeLog[0],
          },
          correction: {
            turnId: correctionTurnId,
            requestId: correctionRequestId,
            storyPoint: correctionRaw.storyPoint,
            providerCalls: correctionProviderCalls,
            copied: correctionCopied,
            rngKeyInherited: correctionRaw.stateAfter.rngKey === targetSnap.rngKey,
          },
          savePoint: {
            id: savePointId,
            name: savePointName,
            renamedTo: renameName,
            turnId: correctionTurnId,
            campaignRevisionBeforeRename: campaignBeforeRename.row.revision,
            campaignRevisionAfterRename: campaignAfterRename.revision,
            progressRevisionBeforeRename: progressBeforeRename.revision,
            progressRevisionAfterRename: progressAfterRename.revision,
            campaignRevisionChanged: campaignAfterRename.revision > campaignBeforeRename.row.revision,
            progressRevisionUnchanged: progressAfterRename.revision === progressBeforeRename.revision,
          },
          regeneration: {
            turnId: siblingTurnId,
            requestId: regenerateRequestId,
            jobId: regenerateJobId,
            targetTurnId,
            rewindDuringJob: {
              headTurnId: rewindDuringRegen.headTurnId,
              headIsParent: rewindHeadIsParent,
              inflight: rewindInflight,
            },
            parentId: siblingRaw.parentId,
            storyPoint: siblingRaw.storyPoint,
            actionMatches:
              canonicalJson(siblingRaw.request.action) === canonicalJson(targetRaw.request.action),
            rulesVersion: siblingRaw.rulesVersion,
            rngKeyEqual: siblingSnap.rngKey === targetSnap.rngKey,
            versionKeyEqual: siblingNode.versionKey === targetNode.versionKey,
            pendingCheckRawEqual:
              canonicalJson(siblingSnap.pendingCheck) === canonicalJson(targetSnap.pendingCheck),
            moveEqual: canonicalJson(siblingRaw.move) === canonicalJson(targetRaw.move),
            effectNotDoubled: {
              clocksEqual:
                canonicalJson(pressureEffectProjection(siblingSnap).clocks) ===
                canonicalJson(pressureEffectProjection(targetSnap).clocks),
              causeLogEqual: canonicalJson(siblingSnap.causeLog) === canonicalJson(targetSnap.causeLog),
              carriedEventsEqual:
                canonicalJson(siblingSnap.carriedEvents) === canonicalJson(targetSnap.carriedEvents),
              pendingMoveEqual:
                canonicalJson(siblingSnap.pendingMove) === canonicalJson(targetSnap.pendingMove),
              parentClockFilled: parentTide.clock.filled,
              targetClockFilled: targetTide.clock.filled,
              siblingClockFilled: siblingSnap.pressures.find((entry) => entry.id === "pressure:1").clock
                .filled,
              targetClockDeltaFromParent: targetClockDelta,
              siblingClockDeltaFromParent: siblingClockDelta,
              parentCauseCount: actSnap.causeLog.length,
              targetCauseCount: targetSnap.causeLog.length,
              siblingCauseCount: siblingSnap.causeLog.length,
            },
            fullSnapshotEqual: canonicalJson(siblingSnap) === canonicalJson(targetSnap),
            providerPrompt: {
              scenario: regenerateProviderCall.scenario,
              copiedCheckMatchesStored:
                regenerationFacts.copiedCheck !== null &&
                canonicalJson(regenerationFacts.copiedCheck) === canonicalJson(targetSnap.pendingCheck.offer),
              copiedMoveMatchesStored:
                regenerationFacts.copiedMove !== null &&
                canonicalJson(regenerationFacts.copiedMove) === canonicalJson(targetRaw.move),
              copiedCheckFormula: regenerationFacts.copiedCheck
                ? `${regenerationFacts.copiedCheck.count}d${regenerationFacts.copiedCheck.sides}`
                : null,
              copiedMoveId: regenerationFacts.copiedMove?.id ?? null,
              copiedMoveOutcome: regenerationFacts.copiedMove?.outcome ?? null,
              copiedMoveAck: regenerationFacts.copiedMove?.ack ?? null,
            },
            notices: {
              codes: siblingNoticeCodes,
              checkIgnored: siblingNoticeCodes.includes("regenerate_check_ignored"),
              moveAckIgnored: siblingNoticeCodes.includes("regenerate_move_ack_ignored"),
            },
            responseCheckCopied:
              canonicalJson(siblingRaw.response.check) === canonicalJson(targetRaw.response.check),
            modelConflictCheckFormula: `${SCRIPTED_HISTORY_REGENERATE_CHECK.count}d${SCRIPTED_HISTORY_REGENERATE_CHECK.sides}`,
            modelConflictCheckIgnored:
              canonicalJson(siblingRaw.response.check) !== canonicalJson(SCRIPTED_HISTORY_REGENERATE_CHECK),
            oldTargetIndexed: targetIndexed,
            correctionIndexed,
            correctionIsBranchTip,
            targetTurnReadable: targetTurnReadable.status === 200,
            correctionTurnReadable: correctionTurnReadable.status === 200,
            pathTurnIds: (historyAfterRegen.json?.path ?? []).map((node) => node.turnId),
          },
          previousVersion: {
            toHead: targetTurnId,
            ...previousResult,
          },
          branch: {
            toHead: actTurnId,
            ...branchResult,
          },
          freshAct: {
            turnId: freshTurnId,
            requestId: freshRequestId,
            jobId: freshJobId,
            parentId: freshRaw.parentId,
            storyPoint: freshRaw.storyPoint,
            action: freshRaw.request.action,
            rngKey: freshRngKey,
            versionKey: freshNode.versionKey,
            rngKeyDiffersFromTarget: freshRngKey !== targetSnap.rngKey,
            versionKeyDiffersFromTarget: freshNode.versionKey !== targetNode.versionKey,
            rngKeyDerivedFromTurnId: freshRngKey === deriveRngKey(seed, freshTurnId),
            providerCalls: freshCalls,
          },
          savePointLoad: {
            savePointId,
            toHead: correctionTurnId,
            ...loadResult,
          },
          branchToSibling: {
            toHead: siblingTurnId,
            ...backToSiblingResult,
          },
          roll: {
            turnId: rollTurnId,
            requestId: rollRequestId,
            jobId: rollJobId,
            parentId: rollRaw.parentId,
            storyPoint: rollRaw.storyPoint,
            checkId: rollRaw.roll?.checkId ?? null,
            revealed: {
              dice: rollRaw.roll?.dice ?? [],
              total: rollRaw.roll?.total ?? null,
              band: rollRaw.roll?.band ?? null,
            },
            targetStored: {
              dice: [...targetStoredResult.dice],
              total: targetStoredResult.total,
              band: targetStoredResult.band,
            },
            matchesTargetStored:
              canonicalJson(rollRaw.roll) ===
              canonicalJson({
                checkId: targetCheckId,
                dice: [...targetStoredResult.dice],
                total: targetStoredResult.total,
                band: targetStoredResult.band,
              }),
            ui: {
              rollDice: rollDiceText,
              rollTotal: rollTotalText,
              rollBand: rollBandText,
            },
            providerCalls: rollCalls,
          },
          revealedGuard: {
            requestId: guardRequestId,
            targetTurnId,
            status: revealedAttempt.status,
            error: revealedAttempt.json?.error ?? null,
            targetOnCurrentPath,
            currentPathTurnIds,
            progressByteIdentical: canonicalJson(guardDataAfter) === canonicalJson(guardDataBefore),
            progressRevisionBefore: guardProgressBefore.revision,
            progressRevisionAfter: guardProgressAfter.revision,
            providerCallsUnchanged: scriptedProvider.totalCalls() - guardCallsBefore === 0,
          },
          replay: {
            bootIdChanged: replayBootIdChanged,
            status: historyReplay.status,
            body: historyReplay.json,
            sameTurnId: historyReplay.json?.turnId === siblingTurnId,
            headTurnId: replayDetail.progress?.headTurnId ?? null,
            headUnchanged: replayDetail.progress?.headTurnId === rollTurnId,
            providerCallsUnchanged: scriptedProvider.totalCalls() === replayCallsBefore,
            progressRevisionBefore: replayProgressBeforeRow.revision,
            progressRevisionAfter: replayProgressAfterRow.revision,
            progressByteIdentical: canonicalJson(replayDataAfter) === canonicalJson(replayDataBefore),
            headTurnByteIdentical: canonicalJson(replayHeadTurnBefore) === canonicalJson(replayHeadTurnAfter),
            turnsUnchanged: canonicalJson(replayTurnsAfter) === canonicalJson(replayTurnsBefore),
          },
          navigation: {
            visited: navVisited,
            tavolaPosts: navTavolaPosts.length,
            providerCallsUnchanged: scriptedProvider.totalCalls() === navCallsBefore,
            progressByteIdentical: canonicalJson(navDataAfter) === canonicalJson(navDataBefore),
            headTurnByteIdentical: canonicalJson(navHeadTurnAfter) === canonicalJson(navHeadTurnBefore),
            headTurnId: navDataAfter.headTurnId,
            nodeCount: navDataAfter.nodes.length,
          },
          historyUi: {
            pathTurnIds: (historyAfterRegen.json?.path ?? []).map((node) => node.turnId),
            versionGroupTurnIds:
              historyAfterRegen.json?.versionGroups?.find((group) => group.parentId === actTurnId)?.turnIds ??
              [],
            branchTurnIds: (historyAfterRegen.json?.branches ?? []).map((branch) => branch.turnId),
            savePointIds: (historyAfterRegen.json?.savePoints ?? []).map((entry) => entry.id),
            narrowOverflowOk: narrowHistoryOverflow.ok,
          },
          providerCalls: providerSummary,
          screenshotChecks,
          screenshots,
        };
      },
    );

    await runStep(
      "scripted_backup",
      "Scripted provider: backup export, invalid and oversize import refusal, hidden import, and post-import behavior",
      async () => {
        const page = browserState.page;
        assert.ok(page, "browser page is open");
        const element = page.locator("marinara-capability-tavola").first();
        const connection = await ensureScriptedProviderAndConnection();
        const connectionId = connection.id;
        const connectionDisplayName = connection.displayName;

        const screenshotChecks = [];
        const screenshots = [];
        const capture = async (name, selector, options = {}) => {
          const check = await browserProof.captureTavolaScreenshot(
            page,
            path.join(evidenceDir, name),
            selector,
            options,
          );
          screenshotChecks.push({ name, selector, ...check });
          screenshots.push(name);
          return check;
        };
        const waitEnabled = async (locator, label, timeoutMs = 20_000) => {
          await locator.waitFor({ state: "visible", timeout: timeoutMs });
          await waitForCondition(async () => !(await locator.isDisabled()), timeoutMs, label);
        };
        await page.setViewportSize({ width: 1440, height: 900 });
        await delay(300);

        const sourceCampaignId = scriptedHistoryResult?.campaignId;
        assert.ok(
          typeof sourceCampaignId === "string" && sourceCampaignId.length > 0,
          "scripted_history campaign id is available",
        );
        const sourceCampaignTitle = scriptedHistoryResult.campaignTitle;
        const sourceTargetTurnId = scriptedHistoryResult.target?.turnId;
        const sourceTargetRequestId = scriptedHistoryResult.target?.requestId;
        const sourceCorrectionTurnId = scriptedHistoryResult.correction?.turnId;
        const sourceCorrectionRequestId = scriptedHistoryResult.correction?.requestId;
        const sourceRollTurnId = scriptedHistoryResult.roll?.turnId;
        const sourceSiblingTurnId = scriptedHistoryResult.regeneration?.turnId;
        const sourceActTurnId = scriptedHistoryResult.act?.turnId;
        const sourceActRequestId = scriptedHistoryResult.act?.requestId;
        const sourceFreshActTurnId = scriptedHistoryResult.freshAct?.turnId;
        const sourceFreshActRequestId = scriptedHistoryResult.freshAct?.requestId;
        const sourceSavePointId = scriptedHistoryResult.savePoint?.id;
        assert.ok(
          typeof sourceTargetTurnId === "string" &&
            typeof sourceCorrectionTurnId === "string" &&
            typeof sourceRollTurnId === "string" &&
            typeof sourceSiblingTurnId === "string" &&
            typeof sourceActTurnId === "string" &&
            typeof sourceFreshActTurnId === "string" &&
            typeof sourceSavePointId === "string",
          "scripted_history turn ids and save point are available",
        );

        const sourceProgressId = sourceCampaignId.replace("tavola:campaign:", "tavola:progress:");
        const readRawDocument = async (kind, id, label) => {
          let row = null;
          await waitForCondition(
            async () => {
              row = await readStoredDocument(kind, id);
              return Boolean(row);
            },
            10_000,
            `${label}: raw ${kind} document was not found on disk`,
          );
          return { row, data: parseStoredData(row) };
        };

        const scanRawTavolaRows = async () => {
          const names = (await readdir(storedDocumentsDir).catch(() => [])).filter((name) =>
            /^[^.].*\.json$/u.test(name),
          );
          const rows = [];
          for (const name of names) {
            let parsed;
            try {
              parsed = JSON.parse(await readFile(path.join(storedDocumentsDir, name), "utf8"));
            } catch {
              continue;
            }
            const entries = Array.isArray(parsed) ? parsed : [parsed];
            for (const entry of entries) {
              if (!entry || entry.packageId !== PACKAGE_ID) continue;
              rows.push(entry);
            }
          }
          return rows;
        };
        const rawTavolaSnapshot = async () => {
          const rows = await scanRawTavolaRows();
          const snapshot = rows
            .map((row) => ({
              kind: row.kind ?? null,
              id: row.id ?? null,
              revision: row.revision ?? null,
              updatedAt: row.updatedAt ?? null,
              data: typeof row.data === "string" ? row.data : canonicalJson(row.data),
            }))
            .sort((left, right) => `${left.kind}:${left.id}`.localeCompare(`${right.kind}:${right.id}`));
          return snapshot;
        };
        const rawTavolaCounts = (snapshot) => {
          const counts = { campaign: 0, progress: 0, turn: 0 };
          for (const entry of snapshot) {
            if (Object.prototype.hasOwnProperty.call(counts, entry.kind)) counts[entry.kind] += 1;
          }
          return counts;
        };

        const sourceCampaignRow = await readRawDocument("campaign", sourceCampaignId, "source campaign");
        const sourceProgressRow = await readRawDocument("progress", sourceProgressId, "source progress");
        const sourceCampaignRaw = sourceCampaignRow.data;
        const sourceProgressRaw = sourceProgressRow.data;
        const sourceSeed = sourceCampaignRaw.seed;
        assert.match(sourceSeed, /^[0-9a-f]{32}$/u, "source campaign seed is 32 hex characters");
        const sourceNodes = sourceProgressRaw.nodes;
        const sourceTurns = [];
        for (const node of sourceNodes) {
          const row = await readRawDocument("turn", node.turnId, `source turn ${node.turnId}`);
          sourceTurns.push(row.data);
        }
        assert.ok(sourceTurns.length === sourceNodes.length, "source raw turns match source Progress nodes");
        const sourceFreshActIndex = sourceNodes.findIndex((node) => node.turnId === sourceFreshActTurnId);
        assert.ok(sourceFreshActIndex >= 0, "source Progress indexes the branch Act");
        const sourceFreshAct = sourceTurns[sourceFreshActIndex];
        assert.ok(sourceFreshAct.move, "source branch Act stored a world move outcome");
        assert.equal(
          sourceFreshAct.stateAfter.pendingCheck,
          null,
          "source branch Act stored no pending check",
        );
        assert.equal(
          sourceFreshAct.stateAfter.rngKey,
          deriveRngKey(sourceSeed, sourceFreshActTurnId),
          "source branch Act key derived from its source turn id",
        );

        // Export through the real Settings UI and save the downloaded file into evidence.
        await element.locator('[data-testid="tab-settings"]').waitFor({ state: "visible", timeout: 20_000 });
        await element.locator('[data-testid="tab-settings"]').click();
        await element
          .locator('[data-testid="settings-screen"]')
          .waitFor({ state: "visible", timeout: 15_000 });
        const backupEvidenceName = "platform-m2-backup-export.json";
        const backupEvidencePath = path.join(evidenceDir, backupEvidenceName);
        const downloadPromise = page.waitForEvent("download", { timeout: 30_000 });
        await element.locator('[data-testid="export-backup"]').click();
        const download = await downloadPromise;
        const suggestedFileName = download.suggestedFilename();
        await download.saveAs(backupEvidencePath);
        assert.match(
          suggestedFileName,
          /^tavola-the-lantern-tower-history-\d{4}-\d{2}-\d{2}\.json$/u,
          "Export backup download filename",
        );
        await element
          .locator('[data-testid="export-done"]')
          .filter({ hasText: `Backup downloaded: ${suggestedFileName}` })
          .waitFor({ state: "visible", timeout: 15_000 });
        const backupText = await readFile(backupEvidencePath, "utf8");
        const envelope = JSON.parse(backupText);
        assert.equal(envelope.format, "tavola-campaign-backup", "backup format");
        assert.equal(envelope.formatVersion, 2, "backup format version");
        assert.ok(
          typeof envelope.exportedAt === "string" && !Number.isNaN(Date.parse(envelope.exportedAt)),
          "backup exportedAt is an ISO date string",
        );
        assert.equal(envelope.campaign.seed, sourceSeed, "backup keeps the campaign seed");
        assert.match(envelope.campaign.seed, /^[0-9a-f]{32}$/u, "backup includes a 32-hex seed");
        assert.equal(envelope.campaign.narratorConnectionId, null, "backup connection id is null");
        assert.equal(envelope.campaign.lifecycle, "ready", "backup campaign lifecycle is ready");
        assert.equal(envelope.progress.schemaVersion, 1, "backup progress schema version");
        assert.equal(
          envelope.progress.headTurnId,
          sourceProgressRaw.headTurnId,
          "backup head matches source",
        );
        assert.equal(
          Object.prototype.hasOwnProperty.call(envelope.progress, "inflight"),
          false,
          "backup envelope progress has no inflight key",
        );
        for (const field of ["inflight", "interrupted", "turnLost"]) {
          assert.equal(hasKeyDeep(envelope, field), false, `backup envelope has no ${field} key anywhere`);
        }
        assert.equal(
          envelope.progress.nodes.length,
          sourceNodes.length,
          "backup node count equals source raw Progress node count",
        );
        assert.equal(
          envelope.turns.length,
          sourceNodes.length,
          "backup turn count equals source raw Progress node count",
        );
        assert.equal(
          canonicalJson(envelope.progress.nodes),
          canonicalJson(sourceNodes),
          "backup Progress nodes equal source raw Progress nodes",
        );
        assert.equal(
          canonicalJson(envelope.turns),
          canonicalJson(sourceTurns),
          "backup Turns equal source raw Turns in node order",
        );
        for (const promptSample of [
          "You are the Game Master for a tabletop campaign.",
          "Return one JSON object only.",
          "Response JSON shape:",
          "Current records (use these short ids",
          "Player action (Say):",
          "Player action (Do):",
          "Player action (Try):",
          "Regeneration facts (established; do not change them):",
        ]) {
          assert.equal(
            backupText.includes(promptSample),
            false,
            `backup file contains no prompt text sample: ${promptSample}`,
          );
        }
        assert.equal(
          backupText.includes(connectionId),
          false,
          "backup file contains no Narrator connection id string",
        );
        assert.equal(backupText.includes(scriptedApiKey), false, "backup file contains no provider API key");
        await capture("platform-m2-backup-settings.png", '[data-testid="export-done"]', {
          block: "center",
          mustBeVisible: ['[data-testid="export-done"]'],
        });

        // Invalid import through the real Campaigns UI.
        await browserProof.backToCampaigns(page);
        await browserProof.waitForList(page);
        const invalidDocsBefore = await rawTavolaSnapshot();
        const invalidCountsBefore = rawTavolaCounts(invalidDocsBefore);
        const tampered = JSON.parse(JSON.stringify(envelope));
        const tamperedIndex = tampered.turns.findIndex((turn) => turn.requestId === sourceTargetRequestId);
        assert.ok(tamperedIndex >= 0, "downloaded backup contains the source target Turn");
        const tamperedPending = tampered.turns[tamperedIndex].stateAfter.pendingCheck;
        assert.ok(tamperedPending, "source target Turn stores a pending check");
        const originalResult = canonicalJson(tamperedPending.result);
        const originalDice = tamperedPending.result.dice;
        const tamperedFirstDie = originalDice[0] === 1 ? 2 : 1;
        const tamperedDice = [tamperedFirstDie, ...originalDice.slice(1)];
        const tamperedTotal = tamperedDice.reduce((sum, die) => sum + die, 0);
        tamperedPending.result = {
          dice: tamperedDice,
          total: tamperedTotal,
          band: bandForTotal(tamperedPending.offer, tamperedTotal),
        };
        assert.notEqual(
          canonicalJson(tamperedPending.result),
          originalResult,
          "tampered backup changes one stored die consistently",
        );
        const tamperedFileText = JSON.stringify(tampered);
        await element.locator('[data-testid="import-campaign"]').click();
        await element.locator('[data-testid="import-form"]').waitFor({ state: "visible", timeout: 15_000 });
        const tamperedFileName = "tampered-backup.json";
        await element.locator('[data-testid="import-file"]').setInputFiles({
          name: tamperedFileName,
          mimeType: "application/json",
          buffer: Buffer.from(tamperedFileText, "utf8"),
        });
        await element
          .locator('[data-testid="import-file-name"]')
          .filter({ hasText: tamperedFileName })
          .waitFor({ state: "visible", timeout: 10_000 });
        const tamperedResponsePromise = page.waitForResponse(
          (candidate) =>
            candidate.request().method() === "POST" &&
            new URL(candidate.url()).pathname === "/api/tavola/campaigns/import",
          { timeout: 30_000 },
        );
        await element.locator('[data-testid="import-submit"]').click();
        const tamperedResponse = await tamperedResponsePromise;
        const tamperedBody = await tamperedResponse.json();
        assert.equal(
          tamperedResponse.status(),
          400,
          `invalid import status: ${tamperedResponse.status()} ${JSON.stringify(tamperedBody)}`,
        );
        assert.equal(tamperedBody?.error, "invalid_backup", "invalid import error code");
        assert.ok(
          Array.isArray(tamperedBody?.issues) &&
            tamperedBody.issues.some((entry) => entry?.code === "backup.check_roll"),
          `invalid import reports the stored dice mismatch: ${JSON.stringify(tamperedBody?.issues)}`,
        );
        const importErrorBox = element.locator('[data-testid="import-error"]');
        await importErrorBox.waitFor({ state: "visible", timeout: 15_000 });
        const importErrorReason = await importErrorBox.getAttribute("data-reason");
        assert.equal(importErrorReason, "invalid_backup", "invalid import ErrorBox reason");
        const importErrorText = (
          (await element.locator('[data-testid="import-error-message"]').textContent()) ?? ""
        ).trim();
        assert.ok(
          importErrorText.length > 0 && importErrorText.length <= 500,
          "invalid import ErrorBox shows a bounded message",
        );
        assert.equal(
          await element.locator('[data-testid="import-form"]').isVisible(),
          true,
          "invalid import keeps the import form open",
        );
        const tamperedFileState = await element.locator('[data-testid="import-file"]').evaluate((input) => ({
          count: input.files?.length ?? 0,
          name: input.files?.[0]?.name ?? null,
        }));
        assert.deepEqual(
          tamperedFileState,
          { count: 1, name: tamperedFileName },
          "invalid import keeps the selected file",
        );
        assert.equal(
          await element.locator('[data-testid="import-file-name"]').textContent(),
          tamperedFileName,
          "invalid import keeps the selected file name visible",
        );
        assert.equal(
          await element.locator('[data-testid="import-success"]').count(),
          0,
          "invalid import shows no success message",
        );
        const invalidDocsAfter = await rawTavolaSnapshot();
        assert.deepEqual(invalidDocsAfter, invalidDocsBefore, "invalid import writes no Tavola document");
        assert.deepEqual(
          rawTavolaCounts(invalidDocsAfter),
          invalidCountsBefore,
          "invalid import keeps raw campaign, progress, and turn counts",
        );

        // Oversize raw POST just over 128 MiB gets HTTP 413 and writes nothing.
        const oversizeBytes = 128 * 1024 * 1024 + 1024;
        const oversizeBody = Buffer.alloc(oversizeBytes, 0x20);
        const oversizeDocsBefore = await rawTavolaSnapshot();
        const oversizeCallsBefore = scriptedProvider.totalCalls();
        const oversizeResult = await new Promise((resolve, reject) => {
          const url = new URL("/api/tavola/campaigns/import", engineBase);
          let responseReceived = false;
          const request = httpRequest(
            {
              protocol: url.protocol,
              hostname: url.hostname,
              port: url.port,
              path: url.pathname,
              method: "POST",
              headers: {
                Accept: "application/json",
                "Content-Type": "application/json",
                "Content-Length": String(oversizeBody.length),
                "x-marinara-csrf": "1",
              },
            },
            (response) => {
              responseReceived = true;
              const chunks = [];
              response.on("data", (chunk) => chunks.push(chunk));
              response.on("end", () => {
                resolve({
                  status: response.statusCode ?? 0,
                  text: Buffer.concat(chunks).toString("utf8"),
                });
              });
              response.on("error", (error) => {
                if (!responseReceived) reject(error);
              });
            },
          );
          request.on("error", (error) => {
            if (!responseReceived) reject(error);
          });
          request.setTimeout(90_000, () => request.destroy(new Error("Oversize import upload timed out.")));
          request.end(oversizeBody);
        });
        assert.equal(
          oversizeResult.status,
          413,
          `oversize import status: ${oversizeResult.status} ${oversizeResult.text.slice(0, 200)}`,
        );
        const oversizeDocsAfter = await rawTavolaSnapshot();
        assert.deepEqual(oversizeDocsAfter, oversizeDocsBefore, "oversize import writes no Tavola document");
        assert.deepEqual(
          rawTavolaCounts(oversizeDocsAfter),
          rawTavolaCounts(oversizeDocsBefore),
          "oversize import keeps raw document counts",
        );
        assert.equal(
          scriptedProvider.totalCalls(),
          oversizeCallsBefore,
          "oversize import makes no provider call",
        );

        // Valid import through the real Campaigns UI with the downloaded file.
        const validDocsBefore = await rawTavolaSnapshot();
        await element.locator('[data-testid="import-file"]').setInputFiles(backupEvidencePath);
        await element
          .locator('[data-testid="import-file-name"]')
          .filter({ hasText: backupEvidenceName })
          .waitFor({ state: "visible", timeout: 10_000 });
        const importResponsePromise = page.waitForResponse(
          (candidate) =>
            candidate.request().method() === "POST" &&
            new URL(candidate.url()).pathname === "/api/tavola/campaigns/import",
          { timeout: 30_000 },
        );
        await element.locator('[data-testid="import-submit"]').click();
        const importResponse = await importResponsePromise;
        const importBody = await importResponse.json();
        assert.equal(
          importResponse.status(),
          201,
          `valid import status: ${importResponse.status()} ${JSON.stringify(importBody)}`,
        );
        const importedCampaignId = importBody?.campaign?.id;
        assert.ok(
          typeof importedCampaignId === "string" && importedCampaignId.startsWith("tavola:campaign:"),
          "valid import returns a campaign id",
        );
        assert.notEqual(importedCampaignId, sourceCampaignId, "imported campaign id differs from source");
        assert.equal(importBody?.campaign?.lifecycle, "ready", "imported campaign lifecycle ready");
        assert.equal(
          importBody?.campaign?.narratorConnectionId,
          null,
          "imported campaign has no Narrator connection",
        );
        assert.ok(
          Number.isInteger(importBody?.revision) && importBody.revision >= 1,
          "imported campaign revision is returned",
        );
        const importSuccess = element.locator('[data-testid="import-success"]');
        await importSuccess.waitFor({ state: "visible", timeout: 20_000 });
        const importSuccessText = ((await importSuccess.textContent()) ?? "").trim();
        assert.ok(
          importSuccessText.includes(`Imported "${sourceCampaignTitle}".`),
          `import success names the campaign: ${importSuccessText}`,
        );
        assert.ok(
          importSuccessText.includes("Choose a Narrator connection in Setup or Settings before you play."),
          "import success says the campaign needs a Narrator connection",
        );
        await element.locator('[data-testid="import-form"]').waitFor({ state: "detached", timeout: 15_000 });
        await browserProof.waitForList(page);
        const importedRow = element.locator(
          `[data-testid="campaign-row"][data-campaign-id="${importedCampaignId}"]`,
        );
        await importedRow.waitFor({ state: "visible", timeout: 20_000 });
        assert.equal(
          ((await importedRow.locator("strong").textContent()) ?? "").trim(),
          sourceCampaignTitle,
          "campaign list shows the imported campaign title",
        );
        await capture("platform-m2-backup-imported-campaigns.png", '[data-testid="import-success"]', {
          block: "center",
          mustBeVisible: ['[data-testid="import-success"]'],
        });

        // Raw assertions for the imported campaign.
        const importedProgressId = importedCampaignId.replace("tavola:campaign:", "tavola:progress:");
        const importedCampaignRow = await readRawDocument(
          "campaign",
          importedCampaignId,
          "imported campaign",
        );
        const importedProgressRow = await readRawDocument(
          "progress",
          importedProgressId,
          "imported progress",
        );
        const importedCampaignRaw = importedCampaignRow.data;
        const importedProgressRaw = importedProgressRow.data;
        assert.equal(importedCampaignRaw.lifecycle, "ready", "raw imported campaign lifecycle ready");
        assert.equal(
          importedCampaignRaw.narratorConnectionId,
          null,
          "raw imported campaign narratorConnectionId is null",
        );
        assert.equal(importedCampaignRaw.seed, sourceSeed, "raw imported campaign keeps the seed");
        assert.equal(importedProgressRaw.campaignId, importedCampaignId, "raw imported progress campaignId");
        assert.equal(importedProgressRaw.inflight, null, "raw imported progress has no inflight marker");
        assert.deepEqual(
          importedProgressRaw.interrupted,
          [],
          "raw imported progress has no interrupted entries",
        );
        assert.equal(importedProgressRaw.turnLost, null, "raw imported progress has no turnLost");
        const importedNodes = importedProgressRaw.nodes;
        assert.equal(importedNodes.length, sourceNodes.length, "imported Progress node count matches source");
        const turnIdMap = new Map();
        for (let index = 0; index < sourceNodes.length; index += 1) {
          const sourceNode = sourceNodes[index];
          const importedNode = importedNodes[index];
          assert.equal(
            turnIdMap.has(sourceNode.turnId),
            false,
            "imported progress maps each source node once",
          );
          turnIdMap.set(sourceNode.turnId, importedNode.turnId);
          assert.notEqual(importedNode.turnId, sourceNode.turnId, "imported node has a new turn id");
        }
        assert.equal(
          new Set(turnIdMap.values()).size,
          sourceNodes.length,
          "imported node turn ids are unique",
        );
        for (let index = 0; index < sourceNodes.length; index += 1) {
          const sourceNode = sourceNodes[index];
          const importedNode = importedNodes[index];
          assert.equal(importedNode.kind, sourceNode.kind, `imported node ${index} kind`);
          assert.equal(importedNode.requestId, sourceNode.requestId, `imported node ${index} requestId`);
          assert.equal(
            importedNode.requestHash,
            sourceNode.requestHash,
            `imported node ${index} requestHash`,
          );
          assert.equal(importedNode.versionKey, sourceNode.versionKey, `imported node ${index} versionKey`);
          assert.equal(importedNode.storyPoint, sourceNode.storyPoint, `imported node ${index} storyPoint`);
          assert.equal(importedNode.recap, sourceNode.recap, `imported node ${index} recap`);
          assert.equal(importedNode.createdAt, sourceNode.createdAt, `imported node ${index} createdAt`);
          assert.equal(
            importedNode.rulesVersion,
            sourceNode.rulesVersion,
            `imported node ${index} rulesVersion`,
          );
          assert.equal(
            importedNode.offeredCheckId,
            sourceNode.offeredCheckId,
            `imported node ${index} offeredCheckId`,
          );
          assert.equal(
            importedNode.revealedCheckId,
            sourceNode.revealedCheckId,
            `imported node ${index} revealedCheckId`,
          );
          assert.equal(
            importedNode.parentId,
            sourceNode.parentId === null ? null : turnIdMap.get(sourceNode.parentId),
            `imported node ${index} parentId is remapped`,
          );
        }
        assert.equal(
          importedProgressRaw.headTurnId,
          turnIdMap.get(sourceProgressRaw.headTurnId),
          "imported Progress head maps to the new head turn id",
        );
        assert.deepEqual(
          importedCampaignRaw.savePoints.map((entry) => ({
            id: entry.id,
            name: entry.name,
            turnId: entry.turnId,
            createdAt: entry.createdAt,
          })),
          sourceCampaignRaw.savePoints.map((entry) => ({
            id: entry.id,
            name: entry.name,
            turnId: turnIdMap.get(entry.turnId),
            createdAt: entry.createdAt,
          })),
          "imported save points keep ids, names, and createdAt and remap turnIds",
        );
        for (const savePoint of importedCampaignRaw.savePoints) {
          assert.ok(
            importedNodes.some((node) => node.turnId === savePoint.turnId),
            `imported save point ${savePoint.id} references an imported node`,
          );
        }
        const importedTurns = [];
        for (const node of importedNodes) {
          const row = await readRawDocument("turn", node.turnId, `imported turn ${node.turnId}`);
          importedTurns.push(row.data);
        }
        for (let index = 0; index < sourceNodes.length; index += 1) {
          const sourceNode = sourceNodes[index];
          const sourceTurn = sourceTurns[index];
          const importedNode = importedNodes[index];
          const importedTurn = importedTurns[index];
          const expectedParentId = sourceTurn.parentId === null ? null : turnIdMap.get(sourceTurn.parentId);
          assert.equal(importedTurn.id, importedNode.turnId, `imported turn ${index} id`);
          assert.equal(importedTurn.campaignId, importedCampaignId, `imported turn ${index} campaignId`);
          assert.equal(importedTurn.parentId, expectedParentId, `imported turn ${index} parentId`);
          assert.equal(
            canonicalJson(importedTurn),
            canonicalJson({
              ...sourceTurn,
              id: importedNode.turnId,
              campaignId: importedCampaignId,
              parentId: expectedParentId,
            }),
            `imported turn ${index} body equals the source body except id, parentId, campaignId`,
          );
          assert.notEqual(sourceNode.turnId, importedNode.turnId, "source and imported turn ids differ");
        }
        const importedDocsSerialized = JSON.stringify([
          importedCampaignRaw,
          importedProgressRaw,
          ...importedTurns,
        ]);
        for (const sourceTurn of sourceTurns) {
          assert.equal(
            importedDocsSerialized.includes(sourceTurn.id),
            false,
            `imported documents contain no source turn id ${sourceTurn.id}`,
          );
        }
        assert.equal(
          importedDocsSerialized.includes(sourceCampaignId),
          false,
          "imported documents contain no source campaign id",
        );
        assert.ok(validDocsBefore.length > 0, "valid import raw snapshot baseline exists");

        const importedTurnIdFor = (sourceTurnId) => turnIdMap.get(sourceTurnId);
        const importedActId = importedTurnIdFor(sourceActTurnId);
        const importedFreshActId = importedTurnIdFor(sourceFreshActTurnId);
        const importedTargetId = importedTurnIdFor(sourceTargetTurnId);
        const importedCorrectionId = importedTurnIdFor(sourceCorrectionTurnId);
        const importedRollId = importedTurnIdFor(sourceRollTurnId);
        const importedFreshAct = importedTurns[sourceFreshActIndex];

        const readImportedDetail = async () => {
          const response = await apiFetch(
            engineBase,
            `/api/tavola/campaigns/${encodeURIComponent(importedCampaignId)}`,
          );
          assert.equal(response.status, 200, `imported campaign detail status: ${response.status}`);
          return response.json;
        };
        const waitForImportedDetail = async (predicate, label, timeoutMs = 25_000) => {
          const deadline = Date.now() + timeoutMs;
          let last = null;
          while (Date.now() < deadline) {
            last = await readImportedDetail();
            if (predicate(last)) return last;
            await delay(200);
          }
          throw new Error(
            `Imported campaign detail did not reach ${label}; head ${last?.progress?.headTurnId}`,
          );
        };

        // Open the imported campaign: no-Connection UI state and refused model turn.
        await importedRow.locator('[data-testid="campaign-action"]').click();
        await browserProof.waitForPlay(page);
        const noConnectionNotice = element.locator('[data-testid="play-no-connection"]');
        await noConnectionNotice.waitFor({ state: "visible", timeout: 20_000 });
        const noConnectionText = ((await noConnectionNotice.textContent()) ?? "").trim();
        assert.ok(
          noConnectionText.includes("No Narrator connection"),
          "imported Play shows the no-Connection notice",
        );
        const sendButton = element.locator('[data-testid="composer-send"]');
        await sendButton.waitFor({ state: "visible", timeout: 15_000 });
        assert.equal(await sendButton.isDisabled(), true, "imported no-Connection Send is disabled");
        await capture("platform-m2-backup-imported-no-connection.png", '[data-testid="play-no-connection"]', {
          block: "center",
          mustBeVisible: ['[data-testid="play-no-connection"]'],
        });

        // Re-export the imported campaign through its Settings tab before any mutation.
        await element.locator('[data-testid="tab-settings"]').click();
        await element
          .locator('[data-testid="settings-screen"]')
          .waitFor({ state: "visible", timeout: 15_000 });
        const reexportEvidenceName = "platform-m2-backup-reexport.json";
        const reexportEvidencePath = path.join(evidenceDir, reexportEvidenceName);
        const reexportDownloadPromise = page.waitForEvent("download", { timeout: 30_000 });
        await element.locator('[data-testid="export-backup"]').click();
        const reexportDownload = await reexportDownloadPromise;
        const reexportSuggestedFileName = reexportDownload.suggestedFilename();
        await reexportDownload.saveAs(reexportEvidencePath);
        assert.match(
          reexportSuggestedFileName,
          /^tavola-the-lantern-tower-history-\d{4}-\d{2}-\d{2}\.json$/u,
          "Re-export backup download filename",
        );
        await element
          .locator('[data-testid="export-done"]')
          .filter({ hasText: `Backup downloaded: ${reexportSuggestedFileName}` })
          .waitFor({ state: "visible", timeout: 15_000 });
        const reexportText = await readFile(reexportEvidencePath, "utf8");
        const reexportEnvelope = JSON.parse(reexportText);
        assert.equal(reexportEnvelope.format, envelope.format, "re-export backup format");
        assert.equal(
          reexportEnvelope.formatVersion,
          envelope.formatVersion,
          "re-export backup format version",
        );
        assert.equal(reexportEnvelope.campaign.seed, sourceSeed, "re-export keeps the source seed");
        assert.equal(
          reexportEnvelope.campaign.narratorConnectionId,
          null,
          "re-export Narrator connection id is null",
        );
        assert.equal(
          reexportEnvelope.progress.nodes.length,
          envelope.progress.nodes.length,
          "re-export node count equals the first export",
        );
        assert.equal(
          reexportEnvelope.turns.length,
          envelope.turns.length,
          "re-export turn count equals the first export",
        );
        assert.equal(
          reexportEnvelope.progress.headTurnId,
          importedProgressRaw.headTurnId,
          "re-export head equals the imported raw Progress head",
        );
        const importedTurnToSource = new Map(
          [...turnIdMap.entries()].map(([sourceTurnId, importedTurnId]) => [importedTurnId, sourceTurnId]),
        );
        const mapImportedTurnIdToSource = (turnId, label) => {
          if (turnId === null) return null;
          const mapped = importedTurnToSource.get(turnId);
          assert.ok(mapped, `${label}: imported turn id ${turnId} maps back to a source turn id`);
          return mapped;
        };
        const mapSourceTurnId = (turnId, label) => {
          if (turnId === null) return null;
          assert.ok(turnIdMap.has(turnId), `${label}: source turn id ${turnId} is indexed`);
          return turnId;
        };
        const comparableBackup = (value, mapTurnId, mapCampaignId) => ({
          format: value.format,
          formatVersion: value.formatVersion,
          campaign: {
            ...value.campaign,
            id: mapCampaignId(value.campaign.id, "campaign id"),
            updatedAt: "<normalized>",
            savePoints: value.campaign.savePoints.map((savePoint) => ({
              ...savePoint,
              turnId: mapTurnId(savePoint.turnId, `save point ${savePoint.id}`),
            })),
          },
          progress: {
            schemaVersion: value.progress.schemaVersion,
            headTurnId: mapTurnId(value.progress.headTurnId, "progress head"),
            nodes: value.progress.nodes.map((node, index) => ({
              ...node,
              turnId: mapTurnId(node.turnId, `progress node ${index}`),
              parentId: mapTurnId(node.parentId, `progress node ${index} parent`),
            })),
          },
          turns: value.turns.map((turn, index) => ({
            ...turn,
            id: mapTurnId(turn.id, `turn ${index}`),
            parentId: mapTurnId(turn.parentId, `turn ${index} parent`),
            campaignId: mapCampaignId(turn.campaignId, `turn ${index} campaignId`),
          })),
        });
        const comparableFirstExport = comparableBackup(
          envelope,
          (turnId, label) => mapSourceTurnId(turnId, label),
          (campaignId, label) => {
            assert.equal(campaignId, sourceCampaignId, `${label}: source campaign id`);
            return sourceCampaignId;
          },
        );
        const comparableReexport = comparableBackup(
          reexportEnvelope,
          (turnId, label) => mapImportedTurnIdToSource(turnId, label),
          (campaignId, label) => {
            assert.equal(campaignId, importedCampaignId, `${label}: imported campaign id`);
            return sourceCampaignId;
          },
        );
        for (let index = 0; index < sourceNodes.length; index += 1) {
          const sourceNode = sourceNodes[index];
          const sourceTurn = sourceTurns[index];
          const reexportNode = reexportEnvelope.progress.nodes[index];
          const reexportTurn = reexportEnvelope.turns[index];
          assert.equal(
            mapImportedTurnIdToSource(reexportNode.turnId, `re-export node ${index}`),
            sourceNode.turnId,
            `re-export node ${index} maps back to the source node`,
          );
          assert.equal(
            mapImportedTurnIdToSource(reexportTurn.id, `re-export turn ${index}`),
            sourceTurn.id,
            `re-export turn ${index} maps back to the source turn`,
          );
          assert.equal(reexportNode.requestId, sourceNode.requestId, `re-export node ${index} requestId`);
          assert.equal(
            reexportNode.requestHash,
            sourceNode.requestHash,
            `re-export node ${index} requestHash`,
          );
          assert.equal(reexportNode.versionKey, sourceNode.versionKey, `re-export node ${index} versionKey`);
          assert.equal(reexportTurn.requestId, sourceTurn.requestId, `re-export turn ${index} requestId`);
          assert.equal(
            reexportTurn.requestHash,
            sourceTurn.requestHash,
            `re-export turn ${index} requestHash`,
          );
          assert.equal(
            reexportTurn.stateAfter.rngKey,
            sourceTurn.stateAfter.rngKey,
            `re-export turn ${index} rngKey`,
          );
          assert.equal(
            canonicalJson(reexportTurn.stateAfter),
            canonicalJson(sourceTurn.stateAfter),
            `re-export turn ${index} snapshot equals the source snapshot`,
          );
        }
        assert.deepEqual(
          reexportEnvelope.campaign.savePoints.map((entry) => ({
            id: entry.id,
            name: entry.name,
            turnId: importedTurnToSource.get(entry.turnId) ?? null,
            createdAt: entry.createdAt,
          })),
          sourceCampaignRaw.savePoints.map((entry) => ({
            id: entry.id,
            name: entry.name,
            turnId: entry.turnId,
            createdAt: entry.createdAt,
          })),
          "re-export save points equal source save points after mapping turnIds back",
        );
        const reexportEqualsFirstExport =
          canonicalJson(comparableReexport) === canonicalJson(comparableFirstExport);
        assert.equal(
          reexportEqualsFirstExport,
          true,
          "re-export equals the first export canonically after mapping imported ids back to source ids",
        );

        // Import the re-export through the raw route for a second-generation check.
        const secondImportDocsBefore = await rawTavolaSnapshot();
        const secondImportCountsBefore = rawTavolaCounts(secondImportDocsBefore);
        const secondImportCallsBefore = scriptedProvider.totalCalls();
        const secondImportResponse = await apiFetch(engineBase, "/api/tavola/campaigns/import", {
          method: "POST",
          body: reexportEnvelope,
          timeoutMs: 60_000,
        });
        assert.equal(
          secondImportResponse.status,
          201,
          `second-generation import status: ${secondImportResponse.status} ${JSON.stringify(secondImportResponse.json)}`,
        );
        const secondCampaignId = secondImportResponse.json?.campaign?.id;
        assert.ok(
          typeof secondCampaignId === "string" && secondCampaignId.startsWith("tavola:campaign:"),
          "second-generation import returns a campaign id",
        );
        assert.notEqual(secondCampaignId, importedCampaignId, "second-generation campaign id is new");
        assert.notEqual(
          secondCampaignId,
          sourceCampaignId,
          "second-generation campaign id differs from the source campaign id",
        );
        assert.equal(
          secondImportResponse.json?.campaign?.lifecycle,
          "ready",
          "second-generation campaign lifecycle ready",
        );
        assert.equal(
          secondImportResponse.json?.campaign?.narratorConnectionId,
          null,
          "second-generation campaign has no Narrator connection",
        );
        assert.ok(
          Number.isInteger(secondImportResponse.json?.revision) && secondImportResponse.json.revision >= 1,
          "second-generation campaign revision is returned",
        );
        assert.equal(
          scriptedProvider.totalCalls(),
          secondImportCallsBefore,
          "second-generation import makes no provider call",
        );
        const secondProgressId = secondCampaignId.replace("tavola:campaign:", "tavola:progress:");
        const secondCampaignRow = await readRawDocument(
          "campaign",
          secondCampaignId,
          "second-generation campaign",
        );
        const secondProgressRow = await readRawDocument(
          "progress",
          secondProgressId,
          "second-generation progress",
        );
        const secondCampaignRaw = secondCampaignRow.data;
        const secondProgressRaw = secondProgressRow.data;
        const secondNodes = secondProgressRaw.nodes;
        assert.equal(
          secondNodes.length,
          importedNodes.length,
          "second-generation Progress node count matches the first import",
        );
        const secondTurns = [];
        for (const node of secondNodes) {
          const row = await readRawDocument("turn", node.turnId, `second-generation turn ${node.turnId}`);
          secondTurns.push(row.data);
        }
        const secondImportDocsAfter = await rawTavolaSnapshot();
        assert.deepEqual(
          rawTavolaCounts(secondImportDocsAfter),
          {
            campaign: secondImportCountsBefore.campaign + 1,
            progress: secondImportCountsBefore.progress + 1,
            turn: secondImportCountsBefore.turn + importedNodes.length,
          },
          "second-generation import adds exactly one campaign's documents",
        );
        const secondImportKeysBefore = new Set(
          secondImportDocsBefore.map((entry) => `${entry.kind}:${entry.id}`),
        );
        const addedSecondImportDocs = secondImportDocsAfter
          .map((entry) => `${entry.kind}:${entry.id}`)
          .filter((key) => !secondImportKeysBefore.has(key))
          .sort();
        assert.deepEqual(
          addedSecondImportDocs,
          [
            `campaign:${secondCampaignId}`,
            `progress:${secondProgressId}`,
            ...secondNodes.map((node) => `turn:${node.turnId}`),
          ].sort(),
          "second-generation import writes only the new campaign, progress, and turn documents",
        );
        assert.equal(secondCampaignRaw.lifecycle, "ready", "second-generation raw campaign lifecycle ready");
        assert.equal(
          secondCampaignRaw.narratorConnectionId,
          null,
          "second-generation raw campaign narratorConnectionId is null",
        );
        assert.equal(secondCampaignRaw.seed, sourceSeed, "second-generation raw campaign keeps the seed");
        assert.equal(
          secondCampaignRaw.createdAt,
          importedCampaignRaw.createdAt,
          "second-generation raw campaign keeps the first import createdAt",
        );
        for (const field of [
          "schemaVersion",
          "title",
          "premise",
          "tone",
          "writingDirections",
          "playerName",
          "playerDescription",
          "contentBoundaries",
          "narratorConnectionId",
          "seed",
          "rulesVersion",
          "lifecycle",
          "createdAt",
        ]) {
          assert.equal(
            canonicalJson(secondCampaignRaw[field]),
            canonicalJson(importedCampaignRaw[field]),
            `second-generation raw campaign ${field} equals the first import`,
          );
        }
        const firstToSecondTurnId = new Map();
        for (let index = 0; index < importedNodes.length; index += 1) {
          const firstNode = importedNodes[index];
          const secondNode = secondNodes[index];
          assert.notEqual(
            secondNode.turnId,
            firstNode.turnId,
            `second-generation node ${index} has a new turn id`,
          );
          firstToSecondTurnId.set(firstNode.turnId, secondNode.turnId);
        }
        assert.equal(
          new Set(firstToSecondTurnId.values()).size,
          importedNodes.length,
          "second-generation node turn ids are unique",
        );
        const secondToFirstTurnId = new Map(
          [...firstToSecondTurnId.entries()].map(([firstId, secondId]) => [secondId, firstId]),
        );
        const mapFirstTurnToSecond = (turnId, label) => {
          if (turnId === null) return null;
          const mapped = firstToSecondTurnId.get(turnId);
          assert.ok(mapped, `${label}: first-import turn id ${turnId} maps to a second-generation turn id`);
          return mapped;
        };
        assert.equal(
          secondProgressRaw.campaignId,
          secondCampaignId,
          "second-generation raw progress campaignId",
        );
        assert.equal(
          secondProgressRaw.inflight,
          null,
          "second-generation raw progress has no inflight marker",
        );
        assert.deepEqual(
          secondProgressRaw.interrupted,
          [],
          "second-generation raw progress has no interrupted entries",
        );
        assert.equal(secondProgressRaw.turnLost, null, "second-generation raw progress has no turnLost");
        assert.equal(
          secondProgressRaw.headTurnId,
          mapFirstTurnToSecond(importedProgressRaw.headTurnId, "second-generation progress head"),
          "second-generation Progress head maps the first import head",
        );
        for (let index = 0; index < importedNodes.length; index += 1) {
          const firstNode = importedNodes[index];
          const secondNode = secondNodes[index];
          for (const field of [
            "kind",
            "requestId",
            "requestHash",
            "storyPoint",
            "recap",
            "createdAt",
            "rulesVersion",
            "offeredCheckId",
            "revealedCheckId",
            "versionKey",
          ]) {
            assert.equal(
              canonicalJson(secondNode[field]),
              canonicalJson(firstNode[field]),
              `second-generation node ${index} ${field} equals the first import`,
            );
          }
          assert.equal(
            secondNode.parentId,
            mapFirstTurnToSecond(firstNode.parentId, `second-generation node ${index} parent`),
            `second-generation node ${index} parentId is remapped`,
          );
        }
        assert.deepEqual(
          secondCampaignRaw.savePoints.map((entry) => ({
            id: entry.id,
            name: entry.name,
            turnId: secondToFirstTurnId.get(entry.turnId) ?? null,
            createdAt: entry.createdAt,
          })),
          importedCampaignRaw.savePoints.map((entry) => ({
            id: entry.id,
            name: entry.name,
            turnId: entry.turnId,
            createdAt: entry.createdAt,
          })),
          "second-generation save points equal the first import after mapping turnIds",
        );
        for (let index = 0; index < importedNodes.length; index += 1) {
          const firstTurn = importedTurns[index];
          const secondTurn = secondTurns[index];
          const mappedId = mapFirstTurnToSecond(firstTurn.id, `second-generation turn ${index}`);
          const expectedParentId = mapFirstTurnToSecond(
            firstTurn.parentId,
            `second-generation turn ${index} parent`,
          );
          assert.equal(secondTurn.id, secondNodes[index].turnId, `second-generation turn ${index} id`);
          assert.equal(secondTurn.campaignId, secondCampaignId, `second-generation turn ${index} campaignId`);
          assert.equal(secondTurn.parentId, expectedParentId, `second-generation turn ${index} parentId`);
          assert.equal(
            canonicalJson(secondTurn),
            canonicalJson({
              ...firstTurn,
              id: mappedId,
              campaignId: secondCampaignId,
              parentId: expectedParentId,
            }),
            `second-generation turn ${index} body equals the first import body except id, parentId, campaignId`,
          );
        }
        const secondDocsSerialized = JSON.stringify([secondCampaignRaw, secondProgressRaw, ...secondTurns]);
        for (const firstNode of importedNodes) {
          assert.equal(
            secondDocsSerialized.includes(firstNode.turnId),
            false,
            `second-generation documents contain no first-import turn id ${firstNode.turnId}`,
          );
        }
        assert.equal(
          secondDocsSerialized.includes(importedCampaignId),
          false,
          "second-generation documents contain no first-import campaign id",
        );
        await element.locator('[data-testid="tab-play"]').click();
        await element
          .locator('[data-testid="play-no-connection"]')
          .waitFor({ state: "visible", timeout: 15_000 });

        const importedDetailBefore = await readImportedDetail();
        const importedHeadRequestId = importedDetailBefore?.progress?.headRequestId ?? null;
        assert.equal(
          importedHeadRequestId,
          sourceNodes.find((node) => node.turnId === sourceProgressRaw.headTurnId)?.requestId,
          "imported head request id matches source head request id",
        );
        const nullDocsBefore = await rawTavolaSnapshot();
        const nullProgressBefore = await readStoredDocument("progress", importedProgressId);
        const nullCallsBefore = scriptedProvider.totalCalls();
        const nullAttemptRequestId = randomCredential(8, "backup-null-");
        const nullAttempt = await apiFetch(
          engineBase,
          `/api/tavola/campaigns/${encodeURIComponent(importedCampaignId)}/turns`,
          {
            method: "POST",
            body: {
              requestId: nullAttemptRequestId,
              expectedHeadRequestId: importedHeadRequestId,
              action: { kind: "say", text: "No connection." },
            },
          },
        );
        assert.equal(
          nullAttempt.status,
          400,
          `imported no-Connection model turn status: ${nullAttempt.status} ${JSON.stringify(nullAttempt.json)}`,
        );
        assert.equal(nullAttempt.json?.error, "connection_missing", "model turn refusal error code");
        const nullDocsAfter = await rawTavolaSnapshot();
        const nullProgressAfter = await readStoredDocument("progress", importedProgressId);
        assert.equal(
          nullProgressAfter?.revision,
          nullProgressBefore?.revision,
          "refused no-Connection model turn keeps the Progress revision",
        );
        assert.deepEqual(
          nullDocsAfter,
          nullDocsBefore,
          "refused no-Connection model turn writes no Tavola document",
        );
        assert.equal(
          scriptedProvider.totalCalls(),
          nullCallsBefore,
          "refused no-Connection model turn makes no provider call",
        );

        // History Regenerate is disabled without a Connection.
        await element.locator('[data-testid="tab-history"]').click();
        await element
          .locator('[data-testid="history-screen"]')
          .waitFor({ state: "visible", timeout: 15_000 });
        await element
          .locator('[data-testid="history-loading"]')
          .waitFor({ state: "detached", timeout: 15_000 });
        await element
          .locator(`[data-testid="history-entry-${importedRollId}"]`)
          .waitFor({ state: "visible", timeout: 20_000 });
        await element.locator(`[data-testid="history-entry-${importedRollId}"]`).click();
        await element
          .locator('[data-testid="history-selected-turn"]')
          .waitFor({ state: "visible", timeout: 15_000 });
        const noConnectionRegenerate = element.locator('[data-testid="history-regenerate"]');
        await noConnectionRegenerate.waitFor({ state: "visible", timeout: 15_000 });
        assert.equal(
          await noConnectionRegenerate.isDisabled(),
          true,
          "imported no-Connection History Regenerate is disabled",
        );

        // Load the save point to a correction head with a pending check: Roll and Back off are disabled.
        const loadSavePointButton = element.locator(`[data-testid="savepoint-load-${sourceSavePointId}"]`);
        await waitEnabled(loadSavePointButton, "imported save point Load button is enabled");
        await loadSavePointButton.click();
        await waitForImportedDetail(
          (detail) =>
            detail.progress?.headTurnId === importedCorrectionId &&
            detail.progress?.headRequestId === sourceCorrectionRequestId &&
            detail.progress?.inflightJobId === null,
          "imported correction save point head",
        );
        await waitForCondition(
          async () => {
            const row = await readStoredDocument("progress", importedProgressId);
            const data = parseStoredData(row);
            return data?.headTurnId === importedCorrectionId && data?.inflight === null;
          },
          10_000,
          "imported raw Progress save point head flush",
        );
        await element.locator('[data-testid="tab-play"]').click();
        await element.locator('[data-testid="pending-check"]').waitFor({ state: "visible", timeout: 15_000 });
        const noConnectionRoll = element.locator('[data-testid="check-roll"]');
        await noConnectionRoll.waitFor({ state: "visible", timeout: 15_000 });
        assert.equal(await noConnectionRoll.isDisabled(), true, "imported no-Connection Roll is disabled");
        const noConnectionBackOff = element.locator('[data-testid="check-back-off"]');
        assert.equal(
          await noConnectionBackOff.isDisabled(),
          true,
          "imported no-Connection Back off is disabled",
        );
        assert.equal(
          await element.locator('[data-testid="play-no-connection"]').isVisible(),
          true,
          "imported Play keeps the no-Connection notice at the pending check head",
        );

        // Select the scripted Connection in Settings and save it.
        await element.locator('[data-testid="tab-settings"]').click();
        await element
          .locator('[data-testid="settings-screen"]')
          .waitFor({ state: "visible", timeout: 15_000 });
        const settingsConnectionValue = element.locator('[data-testid="settings-connection-value"]');
        await settingsConnectionValue.waitFor({ state: "visible", timeout: 15_000 });
        assert.equal(
          ((await settingsConnectionValue.textContent()) ?? "").trim(),
          "No Narrator connection selected.",
          "imported Settings starts with no Narrator connection",
        );
        // Save one Settings field through the field form: only tone plus expectedRevision.
        const newImportedTone = "Tone edited through Settings fields.";
        assert.notEqual(newImportedTone, sourceCampaignRaw.tone, "Settings field edit changes the tone");
        const revisionBeforeFields = (await readImportedDetail()).revision;
        const toneInput = element.locator('[data-testid="settings-field-tone"]');
        await toneInput.waitFor({ state: "visible", timeout: 15_000 });
        assert.equal(
          await toneInput.inputValue(),
          sourceCampaignRaw.tone,
          "Settings tone starts at the imported campaign tone",
        );
        await toneInput.fill(newImportedTone);
        const saveFieldsResponsePromise = page.waitForResponse(
          (candidate) =>
            candidate.request().method() === "PATCH" &&
            new URL(candidate.url()).pathname ===
              `/api/tavola/campaigns/${encodeURIComponent(importedCampaignId)}`,
          { timeout: 30_000 },
        );
        await element.locator('[data-testid="settings-save-fields"]').click();
        const saveFieldsResponse = await saveFieldsResponsePromise;
        const saveFieldsBody = await saveFieldsResponse.json();
        const saveFieldsRequest = saveFieldsResponse.request().postDataJSON();
        assert.equal(
          saveFieldsResponse.status(),
          200,
          `Settings Save fields status: ${saveFieldsResponse.status()} ${JSON.stringify(saveFieldsBody)}`,
        );
        assert.deepEqual(
          saveFieldsRequest,
          { expectedRevision: revisionBeforeFields, tone: newImportedTone },
          "Settings Save fields PATCH carries only the changed field plus expectedRevision",
        );
        assert.equal(
          saveFieldsBody?.campaign?.tone,
          newImportedTone,
          "Settings Save fields response has the new tone",
        );
        assert.equal(
          saveFieldsBody?.revision,
          revisionBeforeFields + 1,
          "Settings Save fields bumps the campaign revision by one",
        );
        for (const field of [
          "title",
          "premise",
          "writingDirections",
          "playerName",
          "playerDescription",
          "contentBoundaries",
        ]) {
          assert.equal(
            saveFieldsBody?.campaign?.[field],
            importedCampaignRaw[field],
            `Settings Save fields response keeps ${field} unchanged`,
          );
        }
        assert.equal(
          saveFieldsBody?.campaign?.narratorConnectionId,
          null,
          "Settings Save fields leaves the Narrator connection unset",
        );
        const fieldsNotice = element.locator('[data-testid="settings-fields-notice"]');
        await fieldsNotice
          .filter({ hasText: "Campaign fields saved." })
          .waitFor({ state: "visible", timeout: 15_000 });
        const fieldsNoticeText = ((await fieldsNotice.textContent()) ?? "").trim();
        let rawCampaignAfterFieldSave = null;
        await waitForCondition(
          async () => {
            const row = await readStoredDocument("campaign", importedCampaignId);
            const data = parseStoredData(row);
            if (data?.tone !== newImportedTone || !(row?.revision >= saveFieldsBody.revision)) {
              return false;
            }
            rawCampaignAfterFieldSave = data;
            return true;
          },
          10_000,
          "imported raw campaign field save flush",
        );
        for (const field of [
          "title",
          "premise",
          "writingDirections",
          "playerName",
          "playerDescription",
          "contentBoundaries",
          "seed",
          "lifecycle",
          "createdAt",
        ]) {
          assert.equal(
            canonicalJson(rawCampaignAfterFieldSave[field]),
            canonicalJson(importedCampaignRaw[field]),
            `raw campaign keeps ${field} unchanged after the field save`,
          );
        }
        assert.equal(
          rawCampaignAfterFieldSave.narratorConnectionId,
          null,
          "raw campaign keeps the Narrator connection unset after the field save",
        );
        assert.equal(
          canonicalJson(rawCampaignAfterFieldSave.savePoints),
          canonicalJson(importedCampaignRaw.savePoints),
          "raw campaign keeps save points unchanged after the field save",
        );
        const pickedSettings = await browserProof.selectSettingsConnectionViaUi(page, connectionDisplayName);
        assert.ok(
          pickedSettings.notice.includes("Narrator connection selected. Select Save connection to keep it."),
          "Settings picker shows the selected notice",
        );
        assert.ok(
          pickedSettings.selectedText.includes(SCRIPTED_MODEL_ID),
          "Settings picker keeps the selected Connection model name",
        );
        assert.equal(
          pickedSettings.selectedText.includes(connectionId),
          false,
          "Settings picker hides the raw connection id when the model name is available",
        );
        const revisionBeforeConnection = (await readImportedDetail()).revision;
        const saveConnectionResponsePromise = page.waitForResponse(
          (candidate) =>
            candidate.request().method() === "PATCH" &&
            /^\/api\/tavola\/campaigns\/[^/]+$/u.test(new URL(candidate.url()).pathname),
          { timeout: 30_000 },
        );
        await element.locator('[data-testid="settings-save-connection"]').click();
        const saveConnectionResponse = await saveConnectionResponsePromise;
        const saveConnectionBody = await saveConnectionResponse.json();
        const saveConnectionRequest = saveConnectionResponse.request().postDataJSON();
        assert.equal(
          saveConnectionResponse.status(),
          200,
          `Settings Save connection status: ${saveConnectionResponse.status()} ${JSON.stringify(saveConnectionBody)}`,
        );
        assert.deepEqual(
          saveConnectionRequest,
          { expectedRevision: revisionBeforeConnection, narratorConnectionId: connectionId },
          "Settings Save connection PATCH carries only the connection plus expectedRevision",
        );
        assert.equal(
          saveConnectionBody?.campaign?.narratorConnectionId,
          connectionId,
          "Settings Save connection sets the scripted Connection",
        );
        assert.ok(
          saveConnectionBody?.revision > revisionBeforeConnection,
          "Settings Save connection bumps the campaign revision",
        );
        await element
          .locator('[data-testid="settings-save-notice"]')
          .filter({ hasText: "Narrator connection saved." })
          .waitFor({ state: "visible", timeout: 15_000 });
        await waitForCondition(
          async () => ((await settingsConnectionValue.textContent()) ?? "").includes(SCRIPTED_MODEL_ID),
          10_000,
          "Settings did not show the saved Narrator Connection model name",
        );
        const savedSettingsConnectionText = ((await settingsConnectionValue.textContent()) ?? "").trim();
        assert.ok(
          savedSettingsConnectionText.includes(SCRIPTED_MODEL_ID),
          "Settings shows the saved Narrator Connection model name",
        );
        assert.equal(
          savedSettingsConnectionText.includes(connectionId),
          false,
          "Settings hides the raw connection id when the model name is available",
        );
        await waitForCondition(
          async () => {
            const row = await readStoredDocument("campaign", importedCampaignId);
            const data = parseStoredData(row);
            return (
              data?.narratorConnectionId === connectionId && row?.revision >= saveConnectionBody.revision
            );
          },
          10_000,
          "imported raw campaign connection save flush",
        );

        // Global revealed-check refusal survives import.
        const currentDetailBeforeGuard = await readImportedDetail();
        const currentHeadRequestId = currentDetailBeforeGuard?.progress?.headRequestId ?? null;
        assert.equal(
          currentHeadRequestId,
          sourceCorrectionRequestId,
          "imported head request id before the revealed guard attempt",
        );
        const guardDocsBefore = await rawTavolaSnapshot();
        const guardCallsBefore = scriptedProvider.totalCalls();
        const revealedAttemptRequestId = randomCredential(8, "backup-revealed-");
        const revealedAttempt = await apiFetch(
          engineBase,
          `/api/tavola/campaigns/${encodeURIComponent(importedCampaignId)}/regenerate`,
          {
            method: "POST",
            body: {
              requestId: revealedAttemptRequestId,
              targetTurnId: importedTargetId,
              expectedHeadRequestId: currentHeadRequestId,
            },
          },
        );
        assert.equal(
          revealedAttempt.status,
          409,
          `imported revealed regenerate status: ${revealedAttempt.status} ${JSON.stringify(revealedAttempt.json)}`,
        );
        assert.equal(
          revealedAttempt.json?.error,
          "regenerate_revealed",
          "imported revealed regenerate error",
        );
        const guardDocsAfter = await rawTavolaSnapshot();
        assert.deepEqual(
          guardDocsAfter,
          guardDocsBefore,
          "revealed regenerate attempt writes no Tavola document",
        );
        assert.equal(
          scriptedProvider.totalCalls(),
          guardCallsBefore,
          "revealed regenerate attempt makes no provider call",
        );

        // Deterministic post-import regenerate of the imported fresh-key branch Act.
        await element.locator('[data-testid="tab-history"]').click();
        await element
          .locator('[data-testid="history-screen"]')
          .waitFor({ state: "visible", timeout: 15_000 });
        await element
          .locator('[data-testid="history-loading"]')
          .waitFor({ state: "detached", timeout: 15_000 });
        const freshActEntry = element.locator(`[data-testid="history-entry-${importedFreshActId}"]`);
        await freshActEntry.waitFor({ state: "visible", timeout: 20_000 });
        await freshActEntry.click();
        const freshActActionText = sourceFreshAct.request.action.text;
        await element
          .locator('[data-testid="history-turn-action"]')
          .filter({ hasText: freshActActionText })
          .waitFor({ state: "visible", timeout: 15_000 });
        const freshActRegenerateButton = element.locator('[data-testid="history-regenerate"]');
        await waitEnabled(freshActRegenerateButton, "imported fresh Act Regenerate button is enabled");
        await freshActRegenerateButton.click();
        await element
          .locator('[data-testid="history-regenerate-confirm-panel"]')
          .waitFor({ state: "visible", timeout: 10_000 });
        const regenerateCallsBefore = scriptedProvider.totalCalls();
        const regenerateResponsePromise = page.waitForResponse(
          (candidate) =>
            candidate.request().method() === "POST" &&
            /^\/api\/tavola\/campaigns\/[^/]+\/regenerate$/u.test(new URL(candidate.url()).pathname),
          { timeout: 30_000 },
        );
        await element.locator('[data-testid="history-regenerate-confirm"]').click();
        const regenerateResponse = await regenerateResponsePromise;
        const regenerateBody = await regenerateResponse.json();
        const regenerateRequestBody = regenerateResponse.request().postDataJSON();
        assert.equal(
          regenerateResponse.status(),
          202,
          `imported fresh Act regenerate status: ${regenerateResponse.status()} ${JSON.stringify(regenerateBody)}`,
        );
        const newSiblingTurnId = regenerateBody.turnId;
        const regenerateRequestId = regenerateBody.requestId;
        assert.ok(
          typeof newSiblingTurnId === "string" && newSiblingTurnId.length > 0,
          "imported fresh Act regeneration returns a new turn id",
        );
        assert.equal(
          regenerateRequestBody.targetTurnId,
          importedFreshActId,
          "UI regenerate targets the imported fresh Act",
        );
        assert.equal(
          regenerateRequestBody.expectedHeadRequestId,
          currentHeadRequestId,
          "UI regenerate expects the current imported head",
        );
        assert.equal(
          regenerateRequestBody.requestId,
          regenerateRequestId,
          "UI regenerate request id matches the response",
        );
        await waitForImportedDetail(
          (detail) =>
            detail.progress?.headTurnId === newSiblingTurnId &&
            detail.progress?.headRequestId === regenerateRequestId &&
            detail.progress?.inflightJobId === null,
          "imported regenerated fresh Act head",
          45_000,
        );
        let progressAfterRegenRaw = null;
        await waitForCondition(
          async () => {
            const row = await readStoredDocument("progress", importedProgressId);
            const data = parseStoredData(row);
            if (data?.inflight !== null || !data?.nodes?.some((node) => node.turnId === newSiblingTurnId)) {
              return false;
            }
            progressAfterRegenRaw = data;
            return true;
          },
          10_000,
          "imported regenerated Progress node flush",
        );
        const newSiblingRow = await readRawDocument("turn", newSiblingTurnId, "regenerated sibling turn");
        const newSiblingRaw = newSiblingRow.data;
        assert.equal(
          scriptedProvider.totalCalls(),
          regenerateCallsBefore + 1,
          "imported fresh Act regeneration made one provider call",
        );
        const regenCalls = scriptedProvider.getCalls().slice(regenerateCallsBefore);
        assert.equal(regenCalls.length, 1, "one provider call was recorded for regeneration");
        const regenCall = regenCalls[0];
        assert.equal(regenCall.outcome, "completed", "regeneration provider call completed");
        assert.equal(
          regenCall.scenario,
          "historyFresh",
          "regeneration used the existing canned response selection",
        );
        assert.equal(
          regenCall.signals?.regenerationFacts?.copiedCheck ?? null,
          null,
          "regeneration prompt copied no check for the fresh Act",
        );
        const copiedMoveFacts = regenCall.signals?.regenerationFacts?.copiedMove ?? null;
        assert.ok(copiedMoveFacts, "regeneration prompt carried the copied move fact");
        assert.equal(copiedMoveFacts.id, sourceFreshAct.move.id, "regeneration prompt copied the move id");
        assert.equal(
          copiedMoveFacts.pressureId,
          sourceFreshAct.move.pressureId,
          "regeneration prompt copied the move pressure",
        );
        assert.equal(
          copiedMoveFacts.outcome,
          sourceFreshAct.move.outcome,
          "regeneration prompt copied the move outcome",
        );
        assert.equal(
          copiedMoveFacts.delivery,
          sourceFreshAct.move.delivery,
          "regeneration prompt copied the move delivery",
        );
        const newSiblingNode = progressAfterRegenRaw.nodes.find((node) => node.turnId === newSiblingTurnId);
        assert.ok(newSiblingNode, "regenerated sibling node is indexed");
        assert.equal(newSiblingRaw.kind, "act", "regenerated sibling kind");
        assert.equal(newSiblingRaw.campaignId, importedCampaignId, "regenerated sibling campaign id");
        assert.equal(
          newSiblingRaw.parentId,
          importedActId,
          "regenerated sibling parent maps source Act parent",
        );
        assert.equal(
          importedFreshAct.parentId,
          importedActId,
          "imported fresh Act parent maps source Act parent",
        );
        assert.equal(
          newSiblingNode.parentId,
          importedActId,
          "regenerated sibling node parent maps source parent",
        );
        assert.equal(newSiblingRaw.storyPoint, sourceFreshAct.storyPoint, "regenerated sibling story point");
        assert.equal(
          newSiblingNode.storyPoint,
          sourceFreshAct.storyPoint,
          "regenerated sibling node story point",
        );
        assert.equal(
          newSiblingRaw.request.regenerateTargetRequestId,
          sourceFreshActRequestId,
          "regenerated sibling names the imported fresh Act request as its target",
        );
        assert.equal(
          newSiblingRaw.stateAfter.rngKey,
          sourceFreshAct.stateAfter.rngKey,
          "regenerated sibling rngKey equals the source Act key",
        );
        assert.equal(
          importedFreshAct.stateAfter.rngKey,
          sourceFreshAct.stateAfter.rngKey,
          "imported fresh Act rngKey equals the source Act key",
        );
        assert.equal(
          importedFreshAct.stateAfter.rngKey,
          deriveRngKey(sourceSeed, sourceFreshActTurnId),
          "source fresh Act key derived from the old source turn id",
        );
        assert.notEqual(
          importedFreshAct.stateAfter.rngKey,
          deriveRngKey(sourceSeed, importedFreshActId),
          "imported fresh Act key was preserved, not re-derived from the new turn id",
        );
        assert.equal(
          newSiblingNode.versionKey,
          sourceNodes[sourceFreshActIndex].versionKey,
          "regenerated sibling versionKey equals the source Act versionKey",
        );
        assert.equal(
          newSiblingNode.versionKey,
          sourceFreshAct.stateAfter.rngKey,
          "regenerated sibling versionKey equals the source Act rngKey",
        );
        assert.notEqual(
          newSiblingRaw.stateAfter.rngKey,
          deriveRngKey(sourceSeed, newSiblingTurnId),
          "regenerated sibling key was preserved, not re-derived from the new Turn id",
        );
        assert.equal(
          newSiblingRaw.stateAfter.pendingCheck,
          null,
          "regenerated sibling copies no pending check",
        );
        assert.equal(newSiblingNode.offeredCheckId, null, "regenerated sibling node offers no check");
        assert.deepEqual(
          newSiblingRaw.response.check,
          sourceFreshAct.response.check,
          "regenerated sibling keeps the source Act check policy",
        );
        assert.equal(
          canonicalJson(newSiblingRaw.move),
          canonicalJson(sourceFreshAct.move),
          "regenerated sibling keeps the source Act move outcome",
        );
        assert.equal(
          canonicalJson(newSiblingRaw.stateAfter.pendingMove),
          canonicalJson(sourceFreshAct.stateAfter.pendingMove),
          "regenerated sibling keeps the source Act pending move outcome",
        );
        assert.equal(
          canonicalJson(newSiblingRaw.stateAfter),
          canonicalJson(sourceFreshAct.stateAfter),
          "regenerated sibling snapshot equals the source Act snapshot",
        );

        // Same-request-ID replay of a source request returns the imported Turn with no write.
        const replayDocsBefore = await rawTavolaSnapshot();
        const replayCallsBefore = scriptedProvider.totalCalls();
        const replayResponse = await apiFetch(
          engineBase,
          `/api/tavola/campaigns/${encodeURIComponent(importedCampaignId)}/turns`,
          {
            method: "POST",
            body: {
              requestId: sourceFreshActRequestId,
              expectedHeadRequestId: sourceActRequestId,
              action: sourceFreshAct.request.action,
            },
          },
        );
        assert.equal(
          replayResponse.status,
          200,
          `imported source request replay status: ${replayResponse.status} ${JSON.stringify(replayResponse.json)}`,
        );
        assert.deepEqual(
          replayResponse.json,
          { status: "committed", turnId: importedFreshActId },
          "imported source request replay returns the imported Turn",
        );
        const replayDocsAfter = await rawTavolaSnapshot();
        assert.deepEqual(
          replayDocsAfter,
          replayDocsBefore,
          "imported source request replay writes no Tavola document",
        );
        assert.equal(
          scriptedProvider.totalCalls(),
          replayCallsBefore,
          "imported source request replay makes no provider call",
        );

        const providerSummary = scriptedProvider.summary();
        return {
          summary:
            "Exported the history campaign through the real Settings tab download and verified the backup envelope against raw source documents: format version 2, seed present, null connection id, no inflight, interrupted, or turnLost fields, matching node and turn counts, no connection id or prompt text in the file. A tampered backup through the real Campaigns import form returned 400 invalid_backup with backup.check_roll, showed the bounded import error, kept the form and selected file, and wrote no Tavola document. A raw import POST of 128 MiB plus 1024 bytes returned HTTP 413 and wrote nothing. The downloaded backup imported through the Campaigns form returned 201 and import-success; raw documents showed a new campaign id, ready lifecycle, null connection id, remapped save points, one-to-one mapped Progress nodes, identical source Turn bodies except id, parentId, and campaignId, and no source turn ids. The imported campaign re-exported through its Settings tab download to platform-m2-backup-reexport.json with the same format version, source seed, null connection id, node and turn counts, and canonical equality with the first export after mapping imported ids back to source ids, including request ids, request hashes, rngKeys, versionKeys, snapshots, and save points. Importing that re-export through the raw route returned 201, added exactly one campaign's documents, and matched the first import after id mapping for campaign, Progress nodes, save points, and Turn bodies. The imported campaign opened with the no-Connection notice, disabled Send, History Regenerate, Roll, and Back off, and refused a raw model turn with 400 connection_missing and no write. A Settings field save sent a PATCH with only tone and expectedRevision, showed settings-fields-notice, kept the other fields, and bumped the revision by one; selecting and saving the scripted Connection then sent only narratorConnectionId and expectedRevision. After the Connection save in Settings, regenerating the imported copy of the revealed regeneration target returned 409 regenerate_revealed with no writes. Regenerating the imported fresh-key branch Act through History committed a sibling with the same mapped parent, story point, source rngKey and versionKey, no copied check, and the same move outcome and snapshot as the source Act; its key was preserved through import and not re-derived from the new Turn id. Replaying the source Act request ID returned the imported Turn with no new write.",
          campaignId: sourceCampaignId,
          importedCampaignId,
          connection: {
            id: connectionId,
            displayName: connectionDisplayName,
            model: SCRIPTED_MODEL_ID,
          },
          export: {
            suggestedFileName,
            evidenceFile: backupEvidenceName,
            bytes: Buffer.byteLength(backupText, "utf8"),
            format: envelope.format,
            formatVersion: envelope.formatVersion,
            seedPresent: /^[0-9a-f]{32}$/u.test(envelope.campaign.seed ?? ""),
            seedMatchesSource: envelope.campaign.seed === sourceSeed,
            narratorConnectionIdNull: envelope.campaign.narratorConnectionId === null,
            noInflightInterruptedTurnLost:
              !hasKeyDeep(envelope, "inflight") &&
              !hasKeyDeep(envelope, "interrupted") &&
              !hasKeyDeep(envelope, "turnLost"),
            nodeCount: envelope.progress.nodes.length,
            sourceNodeCount: sourceNodes.length,
            turnCount: envelope.turns.length,
            sourceHeadMatches: envelope.progress.headTurnId === sourceProgressRaw.headTurnId,
            nodesEqualSource: canonicalJson(envelope.progress.nodes) === canonicalJson(sourceNodes),
            turnsEqualSource: canonicalJson(envelope.turns) === canonicalJson(sourceTurns),
            connectionIdAbsent: !backupText.includes(connectionId),
            promptTextAbsent: true,
            providerKeyAbsent: !backupText.includes(scriptedApiKey),
          },
          reexport: {
            suggestedFileName: reexportSuggestedFileName,
            evidenceFile: reexportEvidenceName,
            bytes: Buffer.byteLength(reexportText, "utf8"),
            format: reexportEnvelope.format,
            formatVersion: reexportEnvelope.formatVersion,
            seedMatchesSource: reexportEnvelope.campaign.seed === sourceSeed,
            narratorConnectionIdNull: reexportEnvelope.campaign.narratorConnectionId === null,
            nodeCount: reexportEnvelope.progress.nodes.length,
            firstExportNodeCount: envelope.progress.nodes.length,
            turnCount: reexportEnvelope.turns.length,
            firstExportTurnCount: envelope.turns.length,
            headMatchesImportedHead: reexportEnvelope.progress.headTurnId === importedProgressRaw.headTurnId,
            requestIdsRequestHashesKeysAndSnapshotsEqual: true,
            savePointsEqual: true,
            equalsFirstExportAfterIdMapping: reexportEqualsFirstExport,
          },
          invalidImport: {
            fileName: tamperedFileName,
            status: tamperedResponse.status,
            error: tamperedBody?.error ?? null,
            issueCodes: (tamperedBody?.issues ?? []).map((entry) => entry.code).slice(0, 10),
            storedDiceErrorReported: (tamperedBody?.issues ?? []).some(
              (entry) => entry.code === "backup.check_roll",
            ),
            errorBoxVisible: true,
            errorReason: importErrorReason,
            formStaysOpen: true,
            fileSelectionStays: tamperedFileState,
            rawDocumentsUnchanged: true,
            rawCountsBefore: invalidCountsBefore,
            rawCountsAfter: rawTavolaCounts(invalidDocsAfter),
          },
          oversizeImport: {
            declaredBytes: oversizeBytes,
            status: oversizeResult.status,
            responseText: oversizeResult.text.slice(0, 160),
            rawDocumentsUnchanged: true,
            rawCountsBefore: rawTavolaCounts(oversizeDocsBefore),
            rawCountsAfter: rawTavolaCounts(oversizeDocsAfter),
            providerCallsUnchanged: true,
          },
          validImport: {
            status: importResponse.status,
            importedCampaignId,
            revision: importBody.revision,
            lifecycleReady: importedCampaignRaw.lifecycle === "ready",
            narratorConnectionIdNull: importedCampaignRaw.narratorConnectionId === null,
            importSuccessVisible: true,
            campaignListShowsImported: true,
            nodeCount: importedNodes.length,
            turnCount: importedTurns.length,
            savePointCount: importedCampaignRaw.savePoints.length,
            savePointsRemapped: true,
            nodesMapped: true,
            turnBodiesEqualAfterRemap: true,
            noSourceTurnIds: true,
            noSourceCampaignId: true,
          },
          secondImport: {
            status: secondImportResponse.status,
            secondCampaignId,
            revision: secondImportResponse.json?.revision ?? null,
            rawCountsBefore: secondImportCountsBefore,
            rawCountsAfter: rawTavolaCounts(secondImportDocsAfter),
            addedDocuments: addedSecondImportDocs.length,
            expectedAddedDocuments: 2 + importedNodes.length,
            rawEqualsFirstImportAfterIdMapping: true,
            progressNodesEqualAfterMapping: true,
            turnsEqualAfterRemap: true,
            noFirstImportTurnIds: true,
            providerCallsUnchanged: true,
          },
          noConnection: {
            noticeVisible: true,
            sendDisabled: true,
            regenerateDisabled: true,
            rollDisabled: true,
            backOffDisabled: true,
            savePointHeadLoaded: true,
            rawModelTurn: {
              requestId: nullAttemptRequestId,
              status: nullAttempt.status,
              error: nullAttempt.json?.error ?? null,
              rawDocumentsUnchanged: true,
              progressRevisionBefore: nullProgressBefore?.revision ?? null,
              progressRevisionAfter: nullProgressAfter?.revision ?? null,
              providerCallsUnchanged: true,
            },
          },
          fieldSave: {
            field: "tone",
            value: newImportedTone,
            requestKeys: Object.keys(saveFieldsRequest).sort(),
            expectedRevision: revisionBeforeFields,
            status: saveFieldsResponse.status,
            revisionBefore: revisionBeforeFields,
            revisionAfter: saveFieldsBody?.revision ?? null,
            noticeText: fieldsNoticeText,
            noticeVisible: true,
            otherFieldsUnchanged: true,
            narratorConnectionIdNull: rawCampaignAfterFieldSave.narratorConnectionId === null,
            rawStored: true,
          },
          connectionSave: {
            status: saveConnectionResponse.status,
            requestKeys: Object.keys(saveConnectionRequest).sort(),
            expectedRevision: revisionBeforeConnection,
            revisionBefore: revisionBeforeConnection,
            revisionAfter: saveConnectionBody?.revision ?? null,
            connectionId,
            rawStored: true,
          },
          revealedGuard: {
            requestId: revealedAttemptRequestId,
            targetTurnId: importedTargetId,
            status: revealedAttempt.status,
            error: revealedAttempt.json?.error ?? null,
            rawDocumentsUnchanged: true,
            providerCallsUnchanged: true,
          },
          freshActRegeneration: {
            newSiblingTurnId,
            requestId: regenerateRequestId,
            targetTurnId: importedFreshActId,
            parentId: importedActId,
            storyPoint: newSiblingRaw.storyPoint,
            sourceStoryPoint: sourceFreshAct.storyPoint,
            rngKey: newSiblingRaw.stateAfter.rngKey,
            sourceRngKey: sourceFreshAct.stateAfter.rngKey,
            versionKey: newSiblingNode.versionKey,
            sourceVersionKey: sourceNodes[sourceFreshActIndex].versionKey,
            keyEqualsSource: newSiblingRaw.stateAfter.rngKey === sourceFreshAct.stateAfter.rngKey,
            keyNotDerivedFromNewTurnId:
              newSiblingRaw.stateAfter.rngKey !== deriveRngKey(sourceSeed, newSiblingTurnId),
            importedKeyPreserved:
              importedFreshAct.stateAfter.rngKey === sourceFreshAct.stateAfter.rngKey &&
              importedFreshAct.stateAfter.rngKey !== deriveRngKey(sourceSeed, importedFreshActId),
            checkPolicyNone: newSiblingRaw.stateAfter.pendingCheck === null,
            moveOutcomeMatches: canonicalJson(newSiblingRaw.move) === canonicalJson(sourceFreshAct.move),
            move: {
              id: newSiblingRaw.move?.id ?? null,
              pressureId: newSiblingRaw.move?.pressureId ?? null,
              delivery: newSiblingRaw.move?.delivery ?? null,
              outcome: newSiblingRaw.move?.outcome ?? null,
            },
            snapshotEqualsSource:
              canonicalJson(newSiblingRaw.stateAfter) === canonicalJson(sourceFreshAct.stateAfter),
            providerScenario: regenCall.scenario,
            providerCallOutcome: regenCall.outcome,
            copiedMoveFactsMatch: {
              id: copiedMoveFacts.id === sourceFreshAct.move.id,
              pressureId: copiedMoveFacts.pressureId === sourceFreshAct.move.pressureId,
              outcome: copiedMoveFacts.outcome === sourceFreshAct.move.outcome,
              delivery: copiedMoveFacts.delivery === sourceFreshAct.move.delivery,
            },
            providerCalls: scriptedProvider.totalCalls() - regenerateCallsBefore,
          },
          replay: {
            requestId: sourceFreshActRequestId,
            status: replayResponse.status,
            body: replayResponse.json,
            returnsImportedTurn: replayResponse.json?.turnId === importedFreshActId,
            rawDocumentsUnchanged: true,
            providerCallsUnchanged: true,
          },
          providerCalls: providerSummary,
          screenshotChecks,
          screenshots,
          evidenceFiles: [backupEvidenceName, reexportEvidenceName],
        };
      },
    );

    await runStep(
      "github_release_urls",
      "GitHub Release URL acceptance for catalog, artifact, and derived URLs",
      async () => {
        const probeOutPath = path.join(workDir, "github-release-probe.json");
        const probeEnv = { ...process.env };
        for (const key of Object.keys(probeEnv)) {
          if (
            /^(?:https?_proxy|no_proxy|all_proxy|node_use_env_proxy)$/iu.test(key) ||
            key.startsWith("TAVOLA_") ||
            key === "NODE_EXTRA_CA_CERTS"
          ) {
            delete probeEnv[key];
          }
        }
        probeEnv.DATA_DIR = path.join(workDir, "probe-data");
        probeEnv.MARINARA_ENV_FILE = path.join(workDir, "probe-data", ".env");
        const probeResult = await runCommand(
          process.execPath,
          [
            path.join(ROOT, "scripts", "platform", "github-release-probe.mjs"),
            "--engine-dir",
            engineDir,
            "--out",
            probeOutPath,
          ],
          { cwd: ROOT, env: probeEnv, timeoutMs: 180_000 },
        );
        if (probeResult.code !== 0) {
          throw new Error(
            `GitHub Release probe failed: ${(probeResult.stderr || probeResult.stdout).trim().slice(0, 400)}`,
          );
        }
        githubProbe = JSON.parse(await readFile(probeOutPath, "utf8"));
        const findings = githubProbe.findings;
        assert.equal(
          findings.githubReleaseCatalogAccepted,
          false,
          "GitHub Release catalog URL must be refused",
        );
        assert.equal(
          findings.catalogRejectionReasonMatchesContentType,
          true,
          "catalog refusal is Content-Type",
        );
        assert.equal(findings.githubReleaseArtifactAccepted, true, "GitHub Release artifact URL is accepted");
        assert.equal(githubProbe.releaseAssetProbe.artifactAttempt.contentType, "application/octet-stream");
        assert.equal(
          githubProbe.releaseAssetProbe.artifactAttempt.finalUrlHost,
          "release-assets.githubusercontent.com",
        );
        assert.equal(findings.artifactSizeCapEnforced, true, "artifact size cap is enforced");
        assert.equal(
          findings.rawGitHubCatalogAccepted,
          true,
          "raw.githubusercontent.com catalog URL is accepted",
        );
        assert.equal(findings.docsSidecarRefusesRedirect, true, "docs sidecar reader refuses redirects");
        assert.equal(githubProbe.derivedUrls.previewOverlay, null, "preview overlay disabled with override");
        assert.match(githubProbe.derivedUrls.releaseNotesUrl, /\/notes\.json$/u);
        assert.match(githubProbe.derivedUrls.storeUrl, /\/store\.json$/u);
        assert.match(githubProbe.localDerivation.documentationSidecarUrl, /\/docs\.json$/u);
        assert.equal(githubProbe.localDerivation.isOfficialCatalogUrl, false);
        assert.equal(typeof githubProbe.localDerivation.note, "string");
        assert.equal(
          githubProbe.derivedUrls.artifactUrlAfterRewrite,
          "https://github.com/example-owner/tavola-package/releases/download/v0.1.0/tavola-0.1.0.zip",
        );
        assert.equal(githubProbe.derivedUrls.artifactSourceIssue, null);
        assert.ok(
          githubProbe.citations.length > 0 && githubProbe.citations.every((entry) => entry.line > 0),
          "every citation has a source line",
        );
        results.githubRelease = {
          releaseAssetProbe: githubProbe.releaseAssetProbe,
          rawGitHubWorkaroundProbe: githubProbe.rawGitHubWorkaroundProbe,
          docsSidecarProbe: githubProbe.docsSidecarProbe,
          derivedUrls: githubProbe.derivedUrls,
          localDerivation: githubProbe.localDerivation,
          findings,
          citations: githubProbe.citations,
        };
        return {
          summary:
            "GitHub Release catalog URL refused because release assets are application/octet-stream. Release ZIP asset accepted with HTTPS redirects and size cap. A raw.githubusercontent.com catalog URL is accepted; the ZIP can remain a release asset. The harness computes documentationSidecarUrl and isOfficialCatalogUrl locally from Engine source rules; the Engine does not return them.",
          findings,
          releaseAssetProbe: githubProbe.releaseAssetProbe,
          rawGitHubWorkaroundProbe: githubProbe.rawGitHubWorkaroundProbe,
          docsSidecarProbe: githubProbe.docsSidecarProbe,
          derivedUrls: githubProbe.derivedUrls,
          localDerivation: githubProbe.localDerivation,
          citations: githubProbe.citations,
        };
      },
    );

    await runStep(
      "release_asset_interception",
      "Release-prepared catalog and ZIP served at exact planned GitHub URLs through proxy interception",
      async () => {
        const releaseOwner = process.env.TAVOLA_RELEASE_OWNER?.trim() || DEFAULT_RELEASE_OWNER;
        const releaseRepo = process.env.TAVOLA_RELEASE_REPO?.trim() || DEFAULT_RELEASE_REPO;
        const releaseBranch = process.env.TAVOLA_RELEASE_BRANCH?.trim() || DEFAULT_RELEASE_BRANCH;
        const releasePrepareEnv = { ...process.env };
        for (const key of Object.keys(releasePrepareEnv)) {
          if (
            key === "TAVOLA_RELEASE_TAG" ||
            key === "TAVOLA_RELEASE_MIRROR" ||
            key === "TAVOLA_CATALOG_MIRROR" ||
            key === "TAVOLA_RELEASE_OUT" ||
            key === "TAVOLA_BUILD_OUT"
          ) {
            delete releasePrepareEnv[key];
          }
        }
        const releaseDir = path.join(workDir, "release-assets");
        const releasePrepare = await runCommand(
          process.execPath,
          [
            path.join(ROOT, "scripts", "release-prepare.mjs"),
            "--tag",
            `v${manifest.version}`,
            "--mirror",
            officialCatalogPath,
            "--out",
            releaseDir,
          ],
          { cwd: ROOT, env: releasePrepareEnv, timeoutMs: 180_000 },
        );
        if (releasePrepare.code !== 0) {
          throw new Error(
            `Release preparation failed: ${(releasePrepare.stderr || releasePrepare.stdout).trim().slice(0, 400)}`,
          );
        }
        const releaseArtifactName = `${manifest.id}-${manifest.version}.zip`;
        const releaseCatalogBytes = await readFile(path.join(releaseDir, "catalog.json"));
        const releaseCatalog = JSON.parse(releaseCatalogBytes.toString("utf8"));
        const releaseArtifactBytes = await readFile(path.join(releaseDir, releaseArtifactName));
        const releaseSumsBytes = await readFile(path.join(releaseDir, "SHA256SUMS"));
        const releaseSums = releaseSumsBytes.toString("utf8");
        const releaseZipSha = sha256Hex(releaseArtifactBytes);
        const releaseCatalogSha = sha256Hex(releaseCatalogBytes);
        const expectedCatalogUrl = `https://raw.githubusercontent.com/${releaseOwner}/${releaseRepo}/${releaseBranch}/catalog.json`;
        const expectedArtifactUrl = `https://github.com/${releaseOwner}/${releaseRepo}/releases/download/v${manifest.version}/${releaseArtifactName}`;
        assert.equal(releaseCatalog.provenance?.url, expectedCatalogUrl, "release catalog provenance URL");
        const releaseTavola = releaseCatalog.packages?.find((entry) => entry?.manifest?.id === PACKAGE_ID);
        assert.ok(releaseTavola, "release catalog has tavola entry");
        assert.equal(releaseTavola.artifact.url, expectedArtifactUrl, "release artifact URL");
        assert.equal(releaseTavola.artifact.sha256, releaseZipSha, "release artifact sha256");
        assert.equal(releaseTavola.artifact.bytes, releaseArtifactBytes.length, "release artifact bytes");
        const releaseMirrorEntries = releaseCatalog.packages.filter(
          (entry) => entry?.manifest?.id !== PACKAGE_ID,
        );
        assert.equal(
          releaseMirrorEntries.length,
          officialDocument.packages.length,
          "release mirror entry count",
        );
        for (let index = 0; index < officialDocument.packages.length; index += 1) {
          assert.deepStrictEqual(
            releaseMirrorEntries[index],
            officialDocument.packages[index],
            `release mirror entry ${index}`,
          );
          assert.equal(
            JSON.stringify(releaseMirrorEntries[index]),
            JSON.stringify(officialDocument.packages[index]),
            `release mirror entry ${index} JSON bytes`,
          );
        }
        assert.equal(
          releaseSums,
          `${releaseCatalogSha}  catalog.json\n${releaseZipSha}  ${releaseArtifactName}\n`,
          "SHA256SUMS matches release asset bytes",
        );

        const releaseCatalogPath = new URL(expectedCatalogUrl).pathname;
        const releaseArtifactPath = new URL(expectedArtifactUrl).pathname;
        const redirectPath = `/github-production-release-asset/tavola/${releaseArtifactName}`;
        const releaseAssetRedirectUrl = `https://release-assets.githubusercontent.com${redirectPath}?sp=r&sv=2018-11-09&sr=b`;
        catalogServer.addInterceptedHosts(RELEASE_HOSTNAMES);
        catalogServer.setRoute("raw.githubusercontent.com", releaseCatalogPath, {
          file: path.join(releaseDir, "catalog.json"),
          contentType: "text/plain; charset=utf-8",
        });
        catalogServer.setRoute("github.com", releaseArtifactPath, {
          status: 302,
          headers: { location: releaseAssetRedirectUrl, "content-type": "text/html; charset=utf-8" },
          body: "",
        });
        catalogServer.setRoute("release-assets.githubusercontent.com", redirectPath, {
          file: path.join(releaseDir, releaseArtifactName),
          contentType: "application/octet-stream",
        });

        const releaseDataDir = path.join(workDir, "release-data");
        await mkdir(releaseDataDir, { recursive: true });
        const releasePort = await findFreePort();
        const releaseBase = `http://127.0.0.1:${releasePort}`;
        const releaseCredentials = {
          username: randomCredential(6, "tavola-release-"),
          password: randomCredential(24),
        };
        const releaseEnv = buildEngineEnv({
          workDir,
          dataDir: releaseDataDir,
          port: releasePort,
          proxyPort: catalogServer.proxyPort,
          caCert: certs.caCert,
          catalogUrl: expectedCatalogUrl,
          lanIp,
          modelHost: null,
          credentials: releaseCredentials,
        });
        releaseEnv.HOST = "127.0.0.1";
        const releaseTlsAudit = auditTlsVerificationEnv(releaseEnv, certs.caCert);
        assert.equal(
          releaseTlsAudit.ok,
          true,
          `release Engine TLS audit failed: ${releaseTlsAudit.problems.join("; ")}`,
        );
        const logStart = catalogServer.requestLog.length;
        let releaseProcess = null;
        let releaseCleanup = { stopped: false, healthUnreachable: false };
        let releaseDetails = null;
        try {
          releaseProcess = await createEngineProcess({
            engineDir,
            workDir,
            env: releaseEnv,
            secrets: [releaseCredentials.username, releaseCredentials.password],
            logName: "release-engine.log",
          });
          await waitForHealth(releaseBase, 90_000);

          const releaseCatalogResponse = await apiFetch(releaseBase, "/api/capability-packages/catalog", {
            timeoutMs: 30_000,
          });
          assert.equal(
            releaseCatalogResponse.status,
            200,
            `release catalog HTTP status: ${releaseCatalogResponse.status}`,
          );
          const servedReleaseCatalog = releaseCatalogResponse.json;
          assert.equal(servedReleaseCatalog.provenance?.kind, "custom");
          assert.equal(servedReleaseCatalog.provenance?.url, expectedCatalogUrl);
          assert.equal(
            servedReleaseCatalog.packages.length,
            officialDocument.packages.length + 1,
            "release catalog package count",
          );
          const servedReleaseTavola = servedReleaseCatalog.packages.find(
            (entry) => entry?.manifest?.id === PACKAGE_ID,
          );
          assert.ok(servedReleaseTavola, "served release catalog has tavola");
          assert.equal(servedReleaseTavola.artifact.url, expectedArtifactUrl);
          assert.equal(servedReleaseTavola.artifact.sha256, releaseZipSha);
          assert.equal(servedReleaseTavola.artifact.bytes, releaseArtifactBytes.length);
          assert.deepStrictEqual(servedReleaseTavola.manifest, releaseTavola.manifest);
          for (const officialEntry of officialDocument.packages) {
            const servedMirror = servedReleaseCatalog.packages.find(
              (entry) => entry?.manifest?.id === officialEntry.manifest.id,
            );
            assert.deepStrictEqual(
              servedMirror,
              officialEntry,
              `release served mirror entry ${officialEntry.manifest.id}`,
            );
          }

          const releaseInstall = await apiFetch(
            releaseBase,
            `/api/capability-packages/${PACKAGE_ID}/install`,
            {
              method: "POST",
              body: {
                expectedVersion: manifest.version,
                expectedArtifactSha256: releaseZipSha,
                locale: "en",
              },
              timeoutMs: 60_000,
            },
          );
          assert.equal(
            releaseInstall.status,
            200,
            `release install HTTP status: ${releaseInstall.status} ${releaseInstall.text.slice(0, 200)}`,
          );
          assert.equal(releaseInstall.json?.id, PACKAGE_ID);
          assert.equal(releaseInstall.json?.version, manifest.version);
          assert.equal(releaseInstall.json?.status, "restart-required");
          const releaseRestart = await restartEngine(releaseBase, releaseProcess);
          assert.equal(releaseRestart.bootIdChanged, true, "release Engine restart changed bootId");
          const releaseInstalledResponse = await apiFetch(releaseBase, "/api/capability-packages/installed");
          const releaseInstalled = releaseInstalledResponse.json?.find((entry) => entry.id === PACKAGE_ID);
          assert.equal(releaseInstalled?.status, "active", "release installed active");
          assert.equal(releaseInstalled?.readiness, "ready", "release installed ready");
          assert.equal(releaseInstalled?.version, manifest.version, "release installed version");
          const releaseRouteCheck = await apiFetch(releaseBase, `/api/${PACKAGE_ID}/campaigns`);
          assert.equal(releaseRouteCheck.status, 200, "release installed route status");

          const releaseLogs = catalogServer.requestLog.slice(logStart);
          const catalogHits = releaseLogs.filter(
            (entry) =>
              entry.host === "raw.githubusercontent.com" &&
              entry.path === releaseCatalogPath &&
              entry.local === true &&
              entry.status === 200 &&
              String(entry.contentType ?? "").startsWith("text/plain"),
          );
          const redirectHits = releaseLogs.filter(
            (entry) =>
              entry.host === "github.com" &&
              entry.path === releaseArtifactPath &&
              entry.local === true &&
              entry.status === 302,
          );
          const assetHits = releaseLogs.filter(
            (entry) =>
              entry.host === "release-assets.githubusercontent.com" &&
              entry.path === redirectPath &&
              entry.local === true &&
              entry.status === 200 &&
              entry.contentType === "application/octet-stream" &&
              entry.bytes === releaseArtifactBytes.length,
          );
          assert.ok(catalogHits.length > 0, "Engine fetched exact raw catalog URL locally");
          assert.ok(redirectHits.length > 0, "Engine hit exact GitHub release download URL locally");
          assert.ok(assetHits.length > 0, "Engine followed redirect to local octet-stream asset");
          const localRequests = releaseLogs.filter((entry) => entry.local === true);
          const forwardedRequests = releaseLogs.filter((entry) => entry.forwarded === true);
          releaseDetails = {
            summary:
              "Interception proof only: served the release-prepared catalog at the exact raw.githubusercontent.com catalog URL (text/plain) and served the ZIP at the exact github.com release download URL with a 302 to a local release-assets host path (application/octet-stream). Tavola installed from that catalog and became active and ready. Other traffic on those intercepted hosts was forwarded to the real hosts. The published v0.1.0 release and catalog passed their separate post-publish check. This run tests an unpublished local build, so no post-publish check applies to it.",
            interceptionProof: true,
            postPublicationCheck: {
              status: "not_applicable",
              reason:
                "The published v0.1.0 release and catalog passed their separate post-publish check. This run tests an unpublished local build, so no post-publish check applies to it.",
              script: "scripts/platform/post-publish-check.mjs",
            },
            releaseConfig: {
              owner: releaseOwner,
              repo: releaseRepo,
              branch: releaseBranch,
              tag: `v${manifest.version}`,
              forwardedFromEnvironment: {
                owner: Boolean(process.env.TAVOLA_RELEASE_OWNER?.trim()),
                repo: Boolean(process.env.TAVOLA_RELEASE_REPO?.trim()),
                branch: Boolean(process.env.TAVOLA_RELEASE_BRANCH?.trim()),
              },
            },
            artifacts: [
              {
                name: "catalog.json",
                sha256: releaseCatalogSha,
                bytes: releaseCatalogBytes.length,
              },
              {
                name: releaseArtifactName,
                sha256: releaseZipSha,
                bytes: releaseArtifactBytes.length,
              },
              {
                name: "SHA256SUMS",
                sha256: sha256Hex(releaseSumsBytes),
                bytes: releaseSumsBytes.length,
                content: releaseSums,
              },
            ],
            routes: {
              catalogUrl: expectedCatalogUrl,
              catalogContentType: "text/plain; charset=utf-8",
              artifactUrl: expectedArtifactUrl,
              redirectStatus: 302,
              redirectUrl: releaseAssetRedirectUrl,
              assetContentType: "application/octet-stream",
            },
            servedCatalog: {
              provenanceKind: servedReleaseCatalog.provenance.kind,
              provenanceUrl: servedReleaseCatalog.provenance.url,
              packageCount: servedReleaseCatalog.packages.length,
              tavolaArtifactUrl: servedReleaseTavola.artifact.url,
              tavolaArtifactSha256: servedReleaseTavola.artifact.sha256,
            },
            apiCalls: {
              catalogStatus: releaseCatalogResponse.status,
              installStatus: releaseInstall.status,
              restartBootIdChanged: releaseRestart.bootIdChanged,
              installedStatus: releaseInstalled.status,
              installedReadiness: releaseInstalled.readiness,
              routeStatus: releaseRouteCheck.status,
            },
            engineFetches: {
              catalogHits: catalogHits.length,
              redirectHits: redirectHits.length,
              assetHits: assetHits.length,
              localRequests: localRequests.map((entry) => ({
                host: entry.host,
                method: entry.method,
                path: entry.path,
                status: entry.status,
                contentType: entry.contentType,
                bytes: entry.bytes,
              })),
              forwardedRequestCount: forwardedRequests.length,
            },
          };
        } finally {
          const stopResult = await stopEngine(releaseProcess, releaseBase).catch(() => ({
            stopped: false,
            healthReachable: true,
          }));
          releaseCleanup = {
            stopped: stopResult.stopped === true,
            healthUnreachable: stopResult.healthReachable === false,
          };
        }
        assert.equal(releaseCleanup.stopped, true, "release Engine stopped");
        assert.equal(releaseCleanup.healthUnreachable, true, "release Engine health unreachable");
        releaseDetails.releaseEngineCleanup = releaseCleanup;
        results.releaseInterception = releaseDetails;
        return releaseDetails;
      },
    );

    await runStep(
      "responsive_accessibility",
      "Browser width restriction at 390px and 200% host text size accessibility checks (not physical phone)",
      async () => {
        const page = browserState.page;
        assert.ok(page, "browser page is open");
        const element = page.locator("marinara-capability-tavola").first();
        const screenshotChecks = [];
        const screenshots = [];
        const captureOn = async (targetPage, name, selector, options = {}) => {
          const check = await browserProof.captureTavolaScreenshot(
            targetPage,
            path.join(evidenceDir, name),
            selector,
            options,
          );
          screenshotChecks.push({ name, selector, ...check });
          screenshots.push(name);
          return check;
        };
        const capture = (name, selector, options = {}) => captureOn(page, name, selector, options);
        const measurements = [];
        const measureScreen = async (targetPage, id, label, options = {}) => {
          const overflow = await browserProof.measureTavolaOverflow(targetPage);
          const visibility = await browserProof.measureTavolaVisibility(targetPage);
          const targets = await browserProof.measureTavolaTargets(targetPage);
          const focus =
            options.focus === false
              ? null
              : await browserProof.measureTavolaFocusWalk(targetPage, options.focusOptions ?? {});
          const innerHeight = await targetPage.evaluate(() => window.innerHeight);
          const record = {
            screen: id,
            label,
            viewport: { width: overflow.viewportWidth, height: innerHeight },
            overflow,
            visibility,
            targets,
            focus,
          };
          if (options.record !== false) measurements.push(record);
          assert.equal(
            overflow.ok,
            true,
            `${label}: horizontal overflow at ${overflow.viewportWidth}px: ${JSON.stringify(overflow)}`,
          );
          assert.equal(
            visibility.ok,
            true,
            `${label}: labels, buttons, and errors must be visible: ${JSON.stringify({
              violations: visibility.violations,
              labelsWithoutControl: visibility.labelsWithoutControl,
              emptyNameButtons: visibility.emptyNameButtons,
            })}`,
          );
          assert.equal(
            targets.ok,
            true,
            `${label}: interactive targets smaller than 44x44: ${JSON.stringify(targets.failures)}`,
          );
          if (focus) {
            assert.equal(
              focus.ok,
              true,
              `${label}: focused controls need a visible focus indicator: ${JSON.stringify({
                expectedTabStopCount: focus.expectedTabStopCount,
                visitedCount: focus.visitedCount,
                skipped: focus.skipped,
                stoppedOn: focus.stoppedOn,
                missing: focus.missing,
                withoutVisibleStyle: focus.withoutVisibleStyle,
              })}`,
            );
          }
          return record;
        };
        const setViewport = async (targetPage, width, height) => {
          await targetPage.setViewportSize({ width, height });
          await delay(400);
          await browserProof.closeMobileSidebar(targetPage);
        };
        const correctionForms = { normal: [], zoom200: [] };
        const correctionTargets = {
          people: {
            detailsTestId: "npc-1",
            fields: [
              "correction-field-npc-1-name",
              "correction-field-npc-1-summary",
              "correction-field-npc-1-status",
            ],
            saveTestId: "correction-save-npc-1",
            label: "People Correct form (npc:1)",
          },
          world: {
            detailsTestId: "pressure-1",
            fields: [
              "correction-field-pressure-1-name",
              "correction-field-pressure-1-sign",
              "correction-field-pressure-1-status",
            ],
            saveTestId: "correction-save-pressure-1",
            label: "World Correct form (pressure:1)",
          },
          facts: {
            detailsTestId: "fact-1",
            fields: [
              "correction-field-fact-1-text",
              "correction-field-fact-1-kind",
              "correction-field-fact-1-status",
            ],
            saveTestId: "correction-save-fact-1",
            label: "Facts Correct form (fact:1)",
          },
        };
        const openCorrectionForm = async (targetElement, target) => {
          const details = targetElement.locator(`[data-testid="correction-details-${target.detailsTestId}"]`);
          await details.waitFor({ state: "attached", timeout: 10_000 });
          if (!(await details.evaluate((node) => node.open === true))) {
            await details.locator("summary").click();
          }
          await waitForCondition(
            async () => await details.evaluate((node) => node.open === true),
            5_000,
            `${target.label}: Correct disclosure opens`,
          );
          for (const fieldTestId of target.fields) {
            await details
              .locator(`[data-testid="${fieldTestId}"]`)
              .waitFor({ state: "visible", timeout: 10_000 });
          }
          await details
            .locator(`[data-testid="${target.saveTestId}"]`)
            .waitFor({ state: "visible", timeout: 10_000 });
          const state = await details.evaluate((node) => {
            const form = node.querySelector("form");
            const controls = [...(form?.querySelectorAll("input, textarea, select, button") ?? [])];
            return {
              open: node.open,
              controls: controls.map((element) => {
                const rect = element.getBoundingClientRect();
                const style = getComputedStyle(element);
                return {
                  tag: element.tagName.toLowerCase(),
                  testId: element.getAttribute("data-testid"),
                  visible:
                    style.display !== "none" &&
                    style.visibility !== "hidden" &&
                    rect.width > 0 &&
                    rect.height > 0,
                };
              }),
            };
          });
          assert.equal(state.open, true, `${target.label}: Correct form is open`);
          assert.ok(state.controls.length > 0, `${target.label}: Correct form controls exist`);
          assert.equal(
            state.controls.every((entry) => entry.visible),
            true,
            `${target.label}: Correct form controls are visible: ${JSON.stringify(state.controls)}`,
          );
          return {
            label: target.label,
            detailsTestId: target.detailsTestId,
            open: state.open,
            controlCount: state.controls.length,
            inputs: state.controls.filter((entry) => entry.tag === "input").map((entry) => entry.testId),
            textareas: state.controls
              .filter((entry) => entry.tag === "textarea")
              .map((entry) => entry.testId),
            selects: state.controls.filter((entry) => entry.tag === "select").map((entry) => entry.testId),
            saveButton: state.controls.find((entry) => entry.testId === target.saveTestId) ?? null,
          };
        };

        await setViewport(page, 390, 844);
        await browserProof.waitForTavolaScreen(page);
        await browserProof.backToCampaigns(page);
        await browserProof.waitForList(page);

        const listResponse = await apiFetch(engineBase, "/api/tavola/campaigns");
        assert.equal(listResponse.status, 200, "campaign list API status for responsive check");
        const campaignSummaries = Array.isArray(listResponse.json?.campaigns)
          ? listResponse.json.campaigns
          : [];
        const m1CampaignTitle = "M1 Harbor Bell Campaign";
        const m1Summary = campaignSummaries.find((entry) => entry?.title === m1CampaignTitle);
        assert.ok(m1Summary?.id, "M1 campaign is listed for the responsive check");
        const m1CampaignId = m1Summary.id;
        assert.ok(campaignA?.title, "campaign A title is available for Setup");
        assert.equal(
          campaignSummaries.some((entry) => entry?.title === campaignA.title),
          true,
          "campaign A is listed for Setup",
        );

        const baselineText = await browserProof.measureTavolaTextMetrics(page);
        assert.ok(Number.parseFloat(baselineText.rootFontSize) > 0, "baseline root font-size is measurable");

        // Campaigns and the Import campaign form.
        const importOpenButton = element.locator('[data-testid="import-campaign"]');
        await importOpenButton.waitFor({ state: "visible", timeout: 15_000 });
        await importOpenButton.focus();
        await page.keyboard.press("Enter");
        const importForm = element.locator('[data-testid="import-form"]');
        await importForm.waitFor({ state: "visible", timeout: 10_000 });
        const fileInput = element.locator('[data-testid="import-file"]');
        await fileInput.waitFor({ state: "visible", timeout: 10_000 });
        const fileInputState = await fileInput.evaluate((input) => {
          const rect = input.getBoundingClientRect();
          const label = input.labels?.[0] ?? null;
          return {
            type: input.type,
            accept: input.accept,
            labelText: label ? (label.textContent ?? "").trim() : null,
            labelFor: label ? label.getAttribute("for") : null,
            width: Math.round(rect.width * 100) / 100,
            height: Math.round(rect.height * 100) / 100,
            left: Math.round(rect.left * 100) / 100,
            right: Math.round(rect.right * 100) / 100,
            insideViewportWidth: rect.left >= -1 && rect.right <= window.innerWidth + 1,
          };
        });
        assert.equal(fileInputState.type, "file", "import file input is a native file input");
        assert.equal(fileInputState.labelText, "Backup file", "import file input has a label");
        assert.equal(fileInputState.insideViewportWidth, true, "import file input fits viewport width");
        assert.ok(
          fileInputState.width >= 44 && fileInputState.height >= 44,
          `import file input target size: ${fileInputState.width}x${fileInputState.height}`,
        );
        const invalidFileName = "not-a-backup.json";
        await fileInput.setInputFiles({
          name: invalidFileName,
          mimeType: "application/json",
          buffer: Buffer.from("{ not valid json", "utf8"),
        });
        const selectedFile = await fileInput.evaluate((input) => ({
          count: input.files?.length ?? 0,
          name: input.files?.[0]?.name ?? null,
          size: input.files?.[0]?.size ?? null,
        }));
        assert.equal(selectedFile.count, 1, "invalid import file is selected");
        assert.equal(selectedFile.name, invalidFileName, "selected import file name");
        const importSubmit = element.locator('[data-testid="import-submit"]');
        await waitForCondition(
          async () => !(await importSubmit.isDisabled()),
          10_000,
          "import submit enabled after file selection",
        );
        await importSubmit.focus();
        await page.keyboard.press("Enter");
        const importError = element.locator('[data-testid="import-error"]');
        await importError.waitFor({ state: "visible", timeout: 10_000 });
        const importErrorState = await importError.evaluate((node) => {
          const rect = node.getBoundingClientRect();
          return {
            visible: rect.width > 0 && rect.height > 0,
            reason: node.getAttribute("data-reason"),
            testId: node.getAttribute("data-testid"),
            width: Math.round(rect.width * 100) / 100,
            height: Math.round(rect.height * 100) / 100,
            left: Math.round(rect.left * 100) / 100,
            right: Math.round(rect.right * 100) / 100,
            insideViewportWidth: rect.left >= -1 && rect.right <= window.innerWidth + 1,
            text: (node.textContent ?? "").replace(/\s+/gu, " ").trim().slice(0, 200),
          };
        });
        assert.equal(importErrorState.visible, true, "invalid import error box is visible");
        assert.equal(importErrorState.insideViewportWidth, true, "import error fits viewport width");
        const formState = await importForm.evaluate((form) => {
          const input = form.querySelector('[data-testid="import-file"]');
          const fileName = form.querySelector('[data-testid="import-file-name"]');
          return {
            open: form.getBoundingClientRect().height > 0,
            fileCount: input?.files?.length ?? 0,
            fileName: input?.files?.[0]?.name ?? null,
            fileNameText: fileName ? (fileName.textContent ?? "").trim() : null,
            submitDisabled: Boolean(form.querySelector('[data-testid="import-submit"]')?.disabled),
          };
        });
        assert.equal(formState.open, true, "import form stays open after the invalid file error");
        assert.equal(formState.fileCount, 1, "import form keeps the selected file on error");
        assert.equal(formState.fileName, invalidFileName, "import form keeps the selected file name");
        assert.equal(formState.fileNameText, invalidFileName, "import file name stays visible");
        assert.equal(formState.submitDisabled, false, "import submit stays enabled on error");
        const importFormRecord = {
          label: "Backup file",
          input: fileInputState,
          selectedFile,
          error: importErrorState,
          formStateAfterError: formState,
          selectionMethod: "setInputFiles with an invalid JSON file",
          keyboardOpen: { button: "Import campaign", key: "Enter" },
          keyboardSubmit: { button: "Import", key: "Enter" },
        };

        const campaignsRecord = await measureScreen(
          page,
          "campaigns_import",
          "Campaigns with Import campaign form",
        );
        await capture("final-390-campaigns-import.png", '[data-testid="import-form"]', {
          block: "center",
          mustBeVisible: ['[data-testid="import-error"]', '[data-testid="import-file-name"]'],
        });

        // Setup screen.
        const setupOpened = await browserProof.openCampaignViaUi(page, campaignA.title);
        assert.equal(setupOpened.screen, "setup", "campaign A opens in Setup");
        await browserProof.waitForSetup(page);
        for (const testId of [
          "setup-title",
          "setup-premise",
          "setup-tone",
          "setup-writing-directions",
          "setup-player-name",
          "setup-player-description",
          "setup-content-boundaries",
        ]) {
          await element.locator(`[data-testid="${testId}"]`).waitFor({ state: "visible", timeout: 10_000 });
        }
        const setupRecord = await measureScreen(page, "setup", "Campaign setup");

        // Play and the Campaign tabs on the M1 campaign.
        await browserProof.backToCampaigns(page);
        const openedM1 = await browserProof.openCampaignViaUi(page, m1CampaignTitle);
        assert.equal(openedM1.screen, "play", "M1 campaign opens in Play");
        await browserProof.waitForPlay(page);
        await element.locator('[data-testid="choice-0"]').waitFor({ state: "visible", timeout: 20_000 });
        for (const tab of ["play", "people", "quests", "world", "facts", "history", "settings"]) {
          await element.locator(`[data-testid="tab-${tab}"]`).waitFor({ state: "visible", timeout: 10_000 });
        }
        const sayRadio = element.locator('[data-testid="composer-kind-say"]');
        const doRadio = element.locator('[data-testid="composer-kind-do"]');
        const tryRadio = element.locator('[data-testid="composer-kind-try"]');
        const sayDoTry = {
          sayVisible: await sayRadio.isVisible(),
          doVisible: await doRadio.isVisible(),
          tryVisible: await tryRadio.isVisible(),
          sayChecked: await sayRadio.isChecked(),
        };
        assert.equal(
          sayDoTry.sayVisible && sayDoTry.doVisible && sayDoTry.tryVisible,
          true,
          "Say, Do, Try radios visible",
        );

        const composerTextarea = element.locator('[data-testid="composer-text"]');
        const composerBeforeChoice = await composerTextarea.inputValue();
        const choiceButton = element.locator('[data-testid="choice-0"]');
        const choiceButtonText = ((await choiceButton.textContent()) ?? "").replace(/\s+/gu, " ").trim();
        await choiceButton.focus();
        await page.keyboard.press("Enter");
        await waitForCondition(
          async () => (await composerTextarea.inputValue()) !== composerBeforeChoice,
          5_000,
          "choice button keyboard activation fills the composer",
        );
        const composerAfterChoice = await composerTextarea.inputValue();
        assert.ok(composerAfterChoice.length > 0, "choice button keyboard activation filled composer text");

        await doRadio.focus();
        await page.keyboard.press("Space");
        await waitForCondition(async () => await doRadio.isChecked(), 5_000, "Do radio keyboard activation");
        const composerDraftText = "Draft action kept across a reload.";
        await composerTextarea.focus();
        await page.keyboard.press("Control+A");
        await page.keyboard.type(composerDraftText);
        const composerTyped = await composerTextarea.inputValue();
        assert.equal(composerTyped, composerDraftText, "composer draft typed by keyboard");
        const playKeyboard = {
          button: "choice-0",
          key: "Enter",
          choiceButtonText: choiceButtonText.slice(0, 80),
          composerAfterChoice: composerAfterChoice.slice(0, 80),
          radio: "Do",
          radioKey: "Space",
          radioChecked: await doRadio.isChecked(),
          textField: "composer-text",
          typedValue: composerTyped,
        };
        const playRecord = await measureScreen(page, "play", "Play with composer, choices, and Say/Do/Try");
        const baselinePlayText = await browserProof.measureTavolaTextMetrics(page);
        assert.ok(
          Number.parseFloat(baselinePlayText.button?.fontSize ?? "0") > 0,
          "baseline Play button font-size is measurable",
        );
        assert.ok(
          Number.parseFloat(baselinePlayText.textarea?.fontSize ?? "0") > 0,
          "baseline Play textarea font-size is measurable",
        );
        const playScreenshot = await capture("final-390-play.png", '[data-testid="composer"]', {
          block: "end",
          mustBeVisible: ['[data-testid="choices"]'],
        });
        const composerFullyVisible = (check) =>
          check.targetRect.y >= 0 &&
          check.targetRect.y + check.targetRect.height <= check.viewport.height &&
          check.targetRect.x >= 0 &&
          check.targetRect.x + check.targetRect.width <= check.viewport.width;
        assert.equal(
          composerFullyVisible(playScreenshot),
          true,
          `final-390-play.png composer fully visible: ${JSON.stringify(playScreenshot.targetRect)}`,
        );
        const playScreenshotTargets = {
          normal: {
            file: "final-390-play.png",
            selector: '[data-testid="composer"]',
            choicesPartlyInViewport: true,
            composerRect: playScreenshot.targetRect,
            viewport: playScreenshot.viewport,
          },
        };

        for (const tab of ["people", "quests", "world", "facts"]) {
          await browserProof.openCampaignTab(page, tab);
          await delay(250);
          const expected =
            tab === "people"
              ? "people-list"
              : tab === "quests"
                ? "quests-list"
                : tab === "world"
                  ? "world-list"
                  : "active-facts-list";
          await element.locator(`[data-testid="${expected}"]`).waitFor({ state: "visible", timeout: 15_000 });
          if (tab === "world") {
            const notesToggle = element.locator('[data-testid="gm-notes-toggle"]');
            if ((await notesToggle.getAttribute("aria-pressed")) !== "true") {
              await notesToggle.click();
            }
            await element
              .locator('[data-testid="pressure-record"]')
              .first()
              .waitFor({ state: "visible", timeout: 15_000 });
          }
          const correctionTarget = correctionTargets[tab];
          let correctionForm = null;
          if (correctionTarget) {
            correctionForm = await openCorrectionForm(element, correctionTarget);
            correctionForms.normal.push({ tab, ...correctionForm });
          }
          const tabRecord = await measureScreen(
            page,
            `campaign_${tab}`,
            correctionForm ? `Campaign ${tab} tab with Correct form open` : `Campaign ${tab} tab`,
          );
          if (correctionForm) tabRecord.correctionForm = correctionForm;
          if (tab === "world") {
            await element.locator('[data-testid="gm-notes-toggle"]').click();
            await waitForCondition(
              async () => (await element.locator('[data-testid="pressure-record"]').count()) === 0,
              10_000,
              "responsive World hides pressures after GM notes off",
            );
          }
        }
        await element.locator('[data-testid="tab-play"]').click();
        await element.locator('[data-testid="composer"]').waitFor({ state: "visible", timeout: 15_000 });
        await delay(250);

        // History.
        await element.locator('[data-testid="tab-history"]').click();
        await element
          .locator('[data-testid="history-screen"]')
          .waitFor({ state: "visible", timeout: 15_000 });
        await element.locator('[data-testid="history-path"]').waitFor({ state: "visible", timeout: 15_000 });
        const historyRecord = await measureScreen(page, "history", "History");
        await capture("final-390-history.png", '[data-testid="history-screen"]', { block: "center" });

        // Settings full form.
        await element.locator('[data-testid="tab-settings"]').click();
        await element
          .locator('[data-testid="settings-screen"]')
          .waitFor({ state: "visible", timeout: 15_000 });
        for (const field of [
          "title",
          "premise",
          "tone",
          "writingDirections",
          "playerName",
          "playerDescription",
          "contentBoundaries",
        ]) {
          await element
            .locator(`[data-testid="settings-field-${field}"]`)
            .waitFor({ state: "visible", timeout: 10_000 });
        }
        for (const testId of [
          "settings-connection-picker",
          "settings-save-connection",
          "settings-save-fields",
          "export-backup",
        ]) {
          await element.locator(`[data-testid="${testId}"]`).waitFor({ state: "visible", timeout: 10_000 });
        }
        const settingsRecord = await measureScreen(page, "settings", "Settings full form");
        await capture("final-390-settings.png", '[data-testid="settings-screen"]', {
          block: "center",
        });

        const toneField = element.locator('[data-testid="settings-field-tone"]');
        const savedTone = await toneField.inputValue();
        const keyboardTone = "Tone typed by keyboard.";
        assert.notEqual(keyboardTone, savedTone, "keyboard tone differs from saved tone");
        await toneField.focus();
        await page.keyboard.press("Control+A");
        await page.keyboard.type(keyboardTone);
        assert.equal(await toneField.inputValue(), keyboardTone, "Settings field typed by keyboard");
        const discardFieldsButton = element.locator('[data-testid="settings-discard-fields"]');
        await discardFieldsButton.waitFor({ state: "visible", timeout: 10_000 });
        await discardFieldsButton.focus();
        await page.keyboard.press("Enter");
        await waitForCondition(
          async () => (await toneField.inputValue()) === savedTone,
          5_000,
          "Settings discard button restores the saved tone",
        );
        const settingsKeyboard = {
          textField: "settings-field-tone",
          typedValue: keyboardTone,
          valueAfterType: keyboardTone,
          button: "Discard field edits",
          key: "Enter",
          valueAfterDiscard: await toneField.inputValue(),
          savedTone,
        };

        // Local drafts: composer draft in session storage, Settings pending edits in memory.
        const unsavedTone = "Unsaved settings tone for the reload check.";
        await toneField.focus();
        await page.keyboard.press("Control+A");
        await page.keyboard.type(unsavedTone);
        assert.equal(await toneField.inputValue(), unsavedTone, "unsaved Settings tone entered");
        const composerStorageKey = `tavola:v1:composer:${m1CampaignId}`;
        const storageState = await page.evaluate((composerKey) => {
          const entries = {};
          for (let index = 0; index < sessionStorage.length; index += 1) {
            const key = sessionStorage.key(index);
            if (!key || !key.startsWith("tavola:v1:")) continue;
            entries[key] = sessionStorage.getItem(key);
          }
          return {
            keys: Object.keys(entries).sort(),
            composer: entries[composerKey] ?? null,
            route: entries["tavola:v1:route"] ?? null,
            settingsKeys: Object.keys(entries).filter((key) => /setting/u.test(key)),
          };
        }, composerStorageKey);
        assert.ok(storageState.composer, "composer draft is stored in session storage");
        assert.equal(
          storageState.composer.includes(composerDraftText),
          true,
          "session storage composer draft contains the typed draft text",
        );
        assert.equal(
          storageState.settingsKeys.length,
          0,
          "Settings pending edits are not stored in session storage",
        );

        await browserProof.reloadTavola(page);
        await browserProof.waitForPlay(page);
        await element.locator('[data-testid="composer-text"]').waitFor({ state: "visible", timeout: 15_000 });
        await delay(300);
        const restoredComposerText = await element.locator('[data-testid="composer-text"]').inputValue();
        const restoredComposerKindDo = await element.locator('[data-testid="composer-kind-do"]').isChecked();
        assert.equal(restoredComposerText, composerDraftText, "composer draft restored after reload");
        assert.equal(restoredComposerKindDo, true, "composer kind restored after reload");
        await element.locator('[data-testid="tab-settings"]').click();
        await element
          .locator('[data-testid="settings-screen"]')
          .waitFor({ state: "visible", timeout: 15_000 });
        const toneAfterReload = await element.locator('[data-testid="settings-field-tone"]').inputValue();
        assert.equal(toneAfterReload, savedTone, "unsaved Settings edit is not kept across reload");
        const drafts = {
          composerStorageKey,
          composerSessionKeys: storageState.keys,
          routeSessionValue: storageState.route,
          composerStoredBeforeReload: storageState.composer,
          composerDraftTyped: composerDraftText,
          composerRestoredAfterReload: restoredComposerText,
          composerKindDoRestoredAfterReload: restoredComposerKindDo,
          settingsPendingInSessionStorage: storageState.settingsKeys,
          settingsEditBeforeReload: unsavedTone,
          settingsToneAfterReload: toneAfterReload,
          savedTone,
          settingsPendingPersisted: toneAfterReload === unsavedTone,
          behavior: {
            keptAcrossReload:
              "Composer text and action kind stay in session storage per campaign. Setup draft and correction drafts also use session storage.",
            notKeptAcrossReload:
              "Pending Settings field edits are in memory only. A reload resets them to the saved campaign value. Pending Settings edits stay across tab switches until Save or Discard.",
          },
        };

        // Focused textarea scrolling at 390x600.
        await setViewport(page, 390, 600);
        await element.locator('[data-testid="tab-play"]').click();
        await element.locator('[data-testid="composer"]').waitFor({ state: "visible", timeout: 15_000 });
        const composerAtShort = element.locator('[data-testid="composer-text"]');
        await page.evaluate(() => window.scrollTo(0, 0));
        await delay(150);
        const composerScrollBefore = await page.evaluate(() => window.scrollY);
        await composerAtShort.focus();
        await delay(250);
        const composerFocusState = await composerAtShort.evaluate((node) => {
          const rect = node.getBoundingClientRect();
          const style = getComputedStyle(node);
          return {
            top: Math.round(rect.top * 100) / 100,
            bottom: Math.round(rect.bottom * 100) / 100,
            left: Math.round(rect.left * 100) / 100,
            right: Math.round(rect.right * 100) / 100,
            height: Math.round(rect.height * 100) / 100,
            inViewport:
              rect.top >= 0 &&
              rect.bottom <= window.innerHeight &&
              rect.left >= 0 &&
              rect.right <= window.innerWidth,
            scrollY: window.scrollY,
            scrollMarginBlock: style.scrollMarginBlock,
            scrollHeight: node.scrollHeight,
            clientHeight: node.clientHeight,
            scrollTop: node.scrollTop,
          };
        });
        assert.equal(composerFocusState.inViewport, true, "focused Play composer is scrolled into view");
        const longComposerText =
          "Long composer draft for focused textarea scrolling at the restricted width. ".repeat(5).trim();
        await page.keyboard.press("Control+A");
        await page.keyboard.insertText(longComposerText);
        await page.keyboard.type(" tail");
        await delay(200);
        const composerInternalScroll = await composerAtShort.evaluate((node) => ({
          valueLength: node.value.length,
          scrollHeight: node.scrollHeight,
          clientHeight: node.clientHeight,
          scrollTop: node.scrollTop,
          selectionStart: node.selectionStart,
          atEnd: node.selectionStart === node.value.length,
          inViewport: (() => {
            const rect = node.getBoundingClientRect();
            return rect.top >= 0 && rect.bottom <= window.innerHeight;
          })(),
        }));
        assert.ok(
          composerInternalScroll.scrollHeight > composerInternalScroll.clientHeight,
          "Play composer textarea scrolls a long value internally",
        );
        assert.ok(composerInternalScroll.scrollTop > 0, "Play composer textarea scrollTop moves to the end");
        assert.equal(composerInternalScroll.atEnd, true, "Play composer caret moves to the end when typing");
        assert.equal(composerInternalScroll.inViewport, true, "Play composer stays in view while typing");

        await element.locator('[data-testid="tab-settings"]').click();
        await element
          .locator('[data-testid="settings-screen"]')
          .waitFor({ state: "visible", timeout: 15_000 });
        const settingsTextarea = element.locator('[data-testid="settings-field-contentBoundaries"]');
        await page.evaluate(() => window.scrollTo(0, 0));
        await delay(150);
        const settingsScrollBefore = await page.evaluate(() => window.scrollY);
        await settingsTextarea.focus();
        await delay(250);
        const settingsFocusState = await settingsTextarea.evaluate((node) => {
          const rect = node.getBoundingClientRect();
          const style = getComputedStyle(node);
          return {
            top: Math.round(rect.top * 100) / 100,
            bottom: Math.round(rect.bottom * 100) / 100,
            left: Math.round(rect.left * 100) / 100,
            right: Math.round(rect.right * 100) / 100,
            height: Math.round(rect.height * 100) / 100,
            inViewport:
              rect.top >= 0 &&
              rect.bottom <= window.innerHeight &&
              rect.left >= 0 &&
              rect.right <= window.innerWidth,
            scrollY: window.scrollY,
            scrollMarginBlock: style.scrollMarginBlock,
            scrollHeight: node.scrollHeight,
            clientHeight: node.clientHeight,
            scrollTop: node.scrollTop,
          };
        });
        assert.equal(settingsFocusState.inViewport, true, "focused Settings textarea is scrolled into view");
        const longSettingsText =
          "Long content limits note for focused textarea scrolling at the restricted width. "
            .repeat(5)
            .trim();
        await page.keyboard.press("Control+A");
        await page.keyboard.insertText(longSettingsText);
        await page.keyboard.type(" tail");
        await delay(200);
        const settingsInternalScroll = await settingsTextarea.evaluate((node) => ({
          valueLength: node.value.length,
          scrollHeight: node.scrollHeight,
          clientHeight: node.clientHeight,
          scrollTop: node.scrollTop,
          selectionStart: node.selectionStart,
          atEnd: node.selectionStart === node.value.length,
          inViewport: (() => {
            const rect = node.getBoundingClientRect();
            return rect.top >= 0 && rect.bottom <= window.innerHeight;
          })(),
        }));
        assert.ok(
          settingsInternalScroll.scrollHeight > settingsInternalScroll.clientHeight,
          "Settings textarea scrolls a long value internally",
        );
        assert.ok(settingsInternalScroll.scrollTop > 0, "Settings textarea scrollTop moves to the end");
        assert.equal(
          settingsInternalScroll.atEnd,
          true,
          "Settings textarea caret moves to the end when typing",
        );
        assert.equal(settingsInternalScroll.inViewport, true, "Settings textarea stays in view while typing");
        const textareaScroll = {
          viewport: { width: 390, height: 600 },
          playComposer: {
            scrollYBefore: composerScrollBefore,
            focus: composerFocusState,
            internalScroll: composerInternalScroll,
          },
          settingsContentBoundaries: {
            scrollYBefore: settingsScrollBefore,
            focus: settingsFocusState,
            internalScroll: settingsInternalScroll,
          },
        };

        // 200% host text size: prove the browser default-font preference, then write
        // the host persisted fontSize storage value directly in the isolated profile.
        await setViewport(page, 390, 844);
        const zoomProfileDir = path.join(workDir, "text-zoom-profile");
        const zoomMeasurements = [];
        let zoomContext = null;
        let zoomDetails = null;
        let longTextWrap = null;
        try {
          zoomContext = await browserProof.launchTextZoomContext({
            profileDir: zoomProfileDir,
            preferredChannel: browserState.label,
            viewport: { width: 390, height: 844 },
          });
          const zoomPage = zoomContext.pages()[0] ?? (await zoomContext.newPage());
          // Prove the profile default font size preference took effect before the
          // host page sets its own explicit root font size.
          const blankPageDefaultFontSize = await zoomPage.evaluate(() => {
            const probe = document.createElement("p");
            probe.textContent = "Default font size probe";
            probe.style.fontSize = "medium";
            (document.body ?? document.documentElement).appendChild(probe);
            const size = getComputedStyle(probe).fontSize;
            probe.remove();
            return size;
          });
          assert.equal(
            blankPageDefaultFontSize,
            "32px",
            `Chromium profile default font size preference on a blank page: ${blankPageDefaultFontSize}`,
          );
          const zoomStarted = Date.now();
          // First paint of the fresh profile shows the host tutorial and release
          // announcement. Dismiss onboarding and let the host record the release
          // announcement as seen, then reload into a clean Home page.
          await zoomPage.goto(`${engineBase}/`, { waitUntil: "domcontentloaded", timeout: 60_000 });
          await browserProof.dismissOnboarding(zoomPage);
          await delay(800);
          await zoomPage.reload({ waitUntil: "domcontentloaded", timeout: 60_000 });
          let zoomElement = await browserProof.ensureTavolaOpen(zoomPage);
          await browserProof.waitForList(zoomPage);
          await browserProof.closeMobileSidebar(zoomPage);
          const browserPreferenceOnly = await browserProof.measureTavolaTextMetrics(zoomPage);
          assert.equal(
            browserPreferenceOnly.rootFontSize,
            baselineText.rootFontSize,
            "browser profile default font size is overridden by the host root font size",
          );
          const hostFontSizeBefore = await zoomPage.evaluate(() => {
            try {
              const raw = localStorage.getItem("marinara-engine-ui");
              if (!raw) return null;
              const parsed = JSON.parse(raw);
              return parsed?.state?.fontSize ?? null;
            } catch {
              return null;
            }
          });
          await zoomContext.addInitScript(() => {
            try {
              for (const key of ["marinara-engine-ui", "marinara-engine-ui:host"]) {
                const raw = localStorage.getItem(key);
                if (!raw) continue;
                const parsed = JSON.parse(raw);
                if (parsed && parsed.state && typeof parsed.state === "object") {
                  parsed.state.fontSize = 34;
                  localStorage.setItem(key, JSON.stringify(parsed));
                }
              }
            } catch {
              // Storage may be unavailable in a restricted profile.
            }
          });
          await zoomPage.reload({ waitUntil: "domcontentloaded", timeout: 60_000 });
          zoomElement = await browserProof.ensureTavolaOpen(zoomPage);
          await browserProof.waitForList(zoomPage);
          await browserProof.closeMobileSidebar(zoomPage);
          const zoomOpenMs = Date.now() - zoomStarted;
          const zoomMessage = await zoomElement
            .locator('[data-testid="import-campaign"]')
            .evaluate((node) => (node.textContent ?? "").trim());
          assert.equal(zoomMessage, "Import campaign", "zoom Campaigns screen loaded");
          const zoomTextMetrics = await browserProof.measureTavolaTextMetrics(zoomPage);
          const rootFontSizeAfter = await zoomPage.evaluate(
            () => getComputedStyle(document.documentElement).fontSize,
          );
          assert.equal(
            rootFontSizeAfter,
            "34px",
            `host persisted fontSize storage write sets the root font size: ${rootFontSizeAfter}`,
          );
          assert.equal(
            hostFontSizeBefore,
            17,
            `host persisted marinara-engine-ui state.fontSize default before the write: ${hostFontSizeBefore}`,
          );
          const baselineRoot = Number.parseFloat(baselineText.rootFontSize);
          const zoomRoot = Number.parseFloat(zoomTextMetrics.rootFontSize);
          const baselineHeading = Number.parseFloat(baselineText.heading?.fontSize ?? "0");
          const zoomHeading = Number.parseFloat(zoomTextMetrics.heading?.fontSize ?? "0");
          const baselineParagraph = Number.parseFloat(baselineText.paragraph?.fontSize ?? "0");
          const zoomParagraph = Number.parseFloat(zoomTextMetrics.paragraph?.fontSize ?? "0");
          assert.ok(
            zoomRoot >= baselineRoot * 1.9,
            `200% host text size root font-size: baseline ${baselineText.rootFontSize}, zoomed ${zoomTextMetrics.rootFontSize}`,
          );
          assert.ok(
            baselineHeading > 0 && zoomHeading >= baselineHeading * 1.9,
            `200% host text size heading font-size: baseline ${baselineText.heading?.fontSize}, zoomed ${zoomTextMetrics.heading?.fontSize}`,
          );
          assert.ok(
            baselineParagraph > 0 && zoomParagraph >= baselineParagraph * 1.9,
            `200% host text size paragraph font-size: baseline ${baselineText.paragraph?.fontSize}, zoomed ${zoomTextMetrics.paragraph?.fontSize}`,
          );

          const zoomMeasureScreen = async (id, label) => {
            const record = await measureScreen(zoomPage, id, label, { record: false });
            zoomMeasurements.push(record);
            return record;
          };

          // Zoom Campaigns and Import form.
          const zoomImportButton = zoomElement.locator('[data-testid="import-campaign"]');
          await zoomImportButton.click();
          await zoomElement
            .locator('[data-testid="import-form"]')
            .waitFor({ state: "visible", timeout: 10_000 });
          const zoomFileInput = zoomElement.locator('[data-testid="import-file"]');
          await zoomFileInput.setInputFiles({
            name: "not-a-backup.json",
            mimeType: "application/json",
            buffer: Buffer.from("{ not valid json", "utf8"),
          });
          const zoomSubmit = zoomElement.locator('[data-testid="import-submit"]');
          await waitForCondition(
            async () => !(await zoomSubmit.isDisabled()),
            10_000,
            "zoom import submit enabled",
          );
          await zoomSubmit.click();
          await zoomElement
            .locator('[data-testid="import-error"]')
            .waitFor({ state: "visible", timeout: 10_000 });
          await zoomMeasureScreen(
            "zoom200_campaigns_import",
            "Campaigns with Import form at 200% host text size",
          );
          await captureOn(zoomPage, "final-390-zoom200-campaigns.png", '[data-testid="import-form"]', {
            block: "center",
            mustBeVisible: ['[data-testid="import-error"]', '[data-testid="import-file-name"]'],
          });

          // Zoom Setup.
          const zoomSetupOpened = await browserProof.openCampaignViaUi(zoomPage, campaignA.title);
          assert.equal(zoomSetupOpened.screen, "setup", "zoom campaign A opens in Setup");
          await browserProof.waitForSetup(zoomPage);
          for (const testId of [
            "setup-title",
            "setup-premise",
            "setup-tone",
            "setup-writing-directions",
            "setup-player-name",
            "setup-player-description",
            "setup-content-boundaries",
          ]) {
            await zoomElement
              .locator(`[data-testid="${testId}"]`)
              .waitFor({ state: "visible", timeout: 10_000 });
          }
          await zoomMeasureScreen("zoom200_setup", "Campaign setup at 200% host text size");
          await browserProof.backToCampaigns(zoomPage);

          // Zoom Play.
          const zoomOpened = await browserProof.openCampaignViaUi(zoomPage, m1CampaignTitle);
          assert.equal(zoomOpened.screen, "play", "zoom M1 campaign opens in Play");
          await browserProof.waitForPlay(zoomPage);
          await zoomElement
            .locator('[data-testid="choice-0"]')
            .waitFor({ state: "visible", timeout: 20_000 });
          await zoomMeasureScreen("zoom200_play", "Play at 200% host text size");
          const zoomPlayText = await browserProof.measureTavolaTextMetrics(zoomPage);
          const baselinePlayButton = Number.parseFloat(baselinePlayText.button?.fontSize ?? "0");
          const zoomPlayButton = Number.parseFloat(zoomPlayText.button?.fontSize ?? "0");
          const baselinePlayTextarea = Number.parseFloat(baselinePlayText.textarea?.fontSize ?? "0");
          const zoomPlayTextarea = Number.parseFloat(zoomPlayText.textarea?.fontSize ?? "0");
          assert.ok(
            baselinePlayButton > 0 && zoomPlayButton >= baselinePlayButton * 1.9,
            `200% host text size Play button font-size: baseline ${baselinePlayText.button?.fontSize}, zoomed ${zoomPlayText.button?.fontSize}`,
          );
          assert.ok(
            baselinePlayTextarea > 0 && zoomPlayTextarea >= baselinePlayTextarea * 1.9,
            `200% host text size Play textarea font-size: baseline ${baselinePlayText.textarea?.fontSize}, zoomed ${zoomPlayText.textarea?.fontSize}`,
          );
          const zoomPlayScreenshot = await captureOn(
            zoomPage,
            "final-390-zoom200-play.png",
            '[data-testid="composer"]',
            {
              block: "end",
              mustBeVisible: ['[data-testid="choices"]'],
            },
          );
          assert.equal(
            composerFullyVisible(zoomPlayScreenshot),
            true,
            `final-390-zoom200-play.png composer fully visible: ${JSON.stringify(zoomPlayScreenshot.targetRect)}`,
          );
          playScreenshotTargets.zoom200 = {
            file: "final-390-zoom200-play.png",
            selector: '[data-testid="composer"]',
            choicesPartlyInViewport: true,
            composerRect: zoomPlayScreenshot.targetRect,
            viewport: zoomPlayScreenshot.viewport,
          };

          // Zoom Campaign tabs, with Correct forms on People, World, and Facts.
          for (const tab of ["people", "quests", "world", "facts"]) {
            await browserProof.openCampaignTab(zoomPage, tab);
            await delay(250);
            const expected =
              tab === "people"
                ? "people-list"
                : tab === "quests"
                  ? "quests-list"
                  : tab === "world"
                    ? "world-list"
                    : "active-facts-list";
            await zoomElement
              .locator(`[data-testid="${expected}"]`)
              .waitFor({ state: "visible", timeout: 15_000 });
            if (tab === "world") {
              const notesToggle = zoomElement.locator('[data-testid="gm-notes-toggle"]');
              if ((await notesToggle.getAttribute("aria-pressed")) !== "true") {
                await notesToggle.click();
              }
              await zoomElement
                .locator('[data-testid="pressure-record"]')
                .first()
                .waitFor({ state: "visible", timeout: 15_000 });
            }
            const correctionTarget = correctionTargets[tab];
            let correctionForm = null;
            if (correctionTarget) {
              correctionForm = await openCorrectionForm(zoomElement, correctionTarget);
              correctionForms.zoom200.push({ tab, ...correctionForm });
            }
            const tabRecord = await zoomMeasureScreen(
              `zoom200_campaign_${tab}`,
              correctionForm
                ? `Campaign ${tab} tab with Correct form open at 200% host text size`
                : `Campaign ${tab} tab at 200% host text size`,
            );
            if (correctionForm) tabRecord.correctionForm = correctionForm;
            if (tab === "world") {
              await zoomElement.locator('[data-testid="gm-notes-toggle"]').click();
              await waitForCondition(
                async () => (await zoomElement.locator('[data-testid="pressure-record"]').count()) === 0,
                10_000,
                "zoom responsive World hides pressures after GM notes off",
              );
            }
          }

          // Zoom History.
          await zoomElement.locator('[data-testid="tab-history"]').click();
          await zoomElement
            .locator('[data-testid="history-screen"]')
            .waitFor({ state: "visible", timeout: 15_000 });
          await zoomElement
            .locator('[data-testid="history-path"]')
            .waitFor({ state: "visible", timeout: 15_000 });
          await zoomMeasureScreen("zoom200_history", "History at 200% host text size");

          // Zoom Settings.
          await zoomElement.locator('[data-testid="tab-settings"]').click();
          await zoomElement
            .locator('[data-testid="settings-screen"]')
            .waitFor({ state: "visible", timeout: 15_000 });
          for (const field of [
            "title",
            "premise",
            "tone",
            "writingDirections",
            "playerName",
            "playerDescription",
            "contentBoundaries",
          ]) {
            await zoomElement
              .locator(`[data-testid="settings-field-${field}"]`)
              .waitFor({ state: "visible", timeout: 10_000 });
          }
          for (const testId of [
            "settings-connection-picker",
            "settings-save-connection",
            "settings-save-fields",
            "export-backup",
          ]) {
            await zoomElement
              .locator(`[data-testid="${testId}"]`)
              .waitFor({ state: "visible", timeout: 10_000 });
          }
          await zoomMeasureScreen("zoom200_settings", "Settings full form at 200% host text size");
          await captureOn(zoomPage, "final-390-zoom200-settings.png", '[data-testid="settings-screen"]', {
            block: "center",
          });

          // Long unbroken fact text: submit a UI correction on the Facts tab, then
          // check wrapping at 390px and at 200% host text size.
          const longFactText = "UnbrokenHarborFact".repeat(8);
          assert.ok(
            longFactText.length === 144 && !/\s/u.test(longFactText),
            `long unbroken fact text length and shape: ${longFactText.length}`,
          );
          await element.locator('[data-testid="tab-facts"]').click();
          await element
            .locator('[data-testid="campaign-facts"]')
            .waitFor({ state: "visible", timeout: 15_000 });
          await element
            .locator('[data-testid="active-facts-list"]')
            .waitFor({ state: "visible", timeout: 15_000 });
          const longCorrectionForm = await openCorrectionForm(element, correctionTargets.facts);
          correctionForms.normal.push({
            tab: "facts_long_text",
            ...longCorrectionForm,
            purpose: "long unbroken fact text correction",
          });
          const longFactField = element.locator('[data-testid="correction-field-fact-1-text"]');
          await longFactField.fill(longFactText);
          assert.equal(
            await longFactField.inputValue(),
            longFactText,
            "long unbroken fact text entered in the Correct form",
          );
          const longCorrectionResponsePromise = page.waitForResponse(
            (candidate) => {
              const pathname = new URL(candidate.url()).pathname;
              return (
                candidate.request().method() === "POST" &&
                /^\/api\/tavola\/campaigns\/[^/]+\/corrections$/u.test(pathname)
              );
            },
            { timeout: 30_000 },
          );
          await element.locator('[data-testid="correction-save-fact-1"]').click();
          const longCorrectionResponse = await longCorrectionResponsePromise;
          const longCorrectionBody = await longCorrectionResponse.json();
          assert.equal(
            longCorrectionResponse.status(),
            200,
            `long fact correction status: ${longCorrectionResponse.status()} ${JSON.stringify(longCorrectionBody)}`,
          );
          assert.equal(longCorrectionBody?.status, "committed", "long fact correction committed");
          const longCorrectionRequest = longCorrectionResponse.request().postDataJSON();
          await waitForCondition(
            async () => {
              const heading = await element
                .locator('[data-testid="fact-record"][data-record-id="fact:1"] h4')
                .textContent()
                .catch(() => null);
              return (heading ?? "").includes(longFactText);
            },
            15_000,
            "long unbroken fact text appears in the Facts view",
          );
          const longTextNormalRecord = await measureScreen(
            page,
            "campaign_facts_long_text",
            "Campaign Facts tab with long unbroken fact text",
          );
          const measureLongTextWrap = async (targetPage) =>
            targetPage.evaluate((expectedText) => {
              const host = document.querySelector("marinara-capability-tavola");
              const root = host?.shadowRoot;
              const heading = root?.querySelector('[data-testid="fact-record"][data-record-id="fact:1"] h4');
              const rect = heading?.getBoundingClientRect();
              const style = heading ? getComputedStyle(heading) : null;
              const viewportWidth = window.innerWidth;
              return {
                viewportWidth,
                innerWidth: window.innerWidth,
                documentScrollWidth: document.documentElement.scrollWidth,
                hostClientWidth: host?.clientWidth ?? 0,
                hostScrollWidth: host?.scrollWidth ?? 0,
                rootFontSize: getComputedStyle(document.documentElement).fontSize,
                headingContainsExpected: (heading?.textContent ?? "").includes(expectedText),
                headingTextLength: heading?.textContent?.length ?? 0,
                headingLeft: rect ? Math.round(rect.left * 100) / 100 : null,
                headingRight: rect ? Math.round(rect.right * 100) / 100 : null,
                headingWidth: rect ? Math.round(rect.width * 100) / 100 : null,
                headingScrollWidth: heading?.scrollWidth ?? null,
                headingClientWidth: heading?.clientWidth ?? null,
                overflowWrap: style?.overflowWrap ?? null,
                widthWithinViewport: rect
                  ? rect.left >= -1 && rect.right <= viewportWidth + 1 && rect.width <= viewportWidth
                  : false,
                wrapsWithoutOverflow: heading ? heading.scrollWidth <= heading.clientWidth + 1 : false,
              };
            }, longFactText);
          const assertLongTextWrap = (wrap, label, expectedRootFontSize) => {
            assert.equal(wrap.rootFontSize, expectedRootFontSize, `${label}: root font size`);
            assert.equal(wrap.headingContainsExpected, true, `${label}: fact heading shows the long text`);
            assert.equal(
              wrap.widthWithinViewport,
              true,
              `${label}: fact heading width stays within the viewport: ${JSON.stringify({
                left: wrap.headingLeft,
                right: wrap.headingRight,
                width: wrap.headingWidth,
                viewportWidth: wrap.viewportWidth,
              })}`,
            );
            assert.equal(
              wrap.wrapsWithoutOverflow,
              true,
              `${label}: fact heading wraps without internal horizontal scroll: ${JSON.stringify({
                scrollWidth: wrap.headingScrollWidth,
                clientWidth: wrap.headingClientWidth,
              })}`,
            );
            assert.equal(
              wrap.documentScrollWidth,
              wrap.innerWidth,
              `${label}: document scroll width equals inner width`,
            );
            assert.ok(
              wrap.hostScrollWidth <= wrap.hostClientWidth + 1,
              `${label}: host scroll width matches client width: ${wrap.hostScrollWidth}/${wrap.hostClientWidth}`,
            );
          };
          const normalLongWrap = await measureLongTextWrap(page);
          assertLongTextWrap(normalLongWrap, "long fact text at 390px", baselineText.rootFontSize);
          await browserProof.reloadTavola(zoomPage);
          await browserProof.waitForPlay(zoomPage);
          await zoomElement.locator('[data-testid="tab-facts"]').click();
          await zoomElement
            .locator('[data-testid="campaign-facts"]')
            .waitFor({ state: "visible", timeout: 15_000 });
          await zoomElement
            .locator('[data-testid="active-facts-list"]')
            .waitFor({ state: "visible", timeout: 15_000 });
          await delay(250);
          const zoomLongRecord = await zoomMeasureScreen(
            "zoom200_campaign_facts_long_text",
            "Campaign Facts tab with long unbroken fact text at 200% host text size",
          );
          const zoomLongWrap = await measureLongTextWrap(zoomPage);
          assertLongTextWrap(zoomLongWrap, "long fact text at 200% host text size", "34px");
          longTextWrap = {
            text: longFactText,
            length: longFactText.length,
            noWhitespace: !/\s/u.test(longFactText),
            correction: {
              status: longCorrectionResponse.status(),
              result: longCorrectionBody?.status,
              turnId: longCorrectionBody?.turnId ?? null,
              requestId: longCorrectionRequest?.requestId ?? null,
              edits: longCorrectionRequest?.edits ?? null,
            },
            normal390: {
              screen: "campaign_facts_long_text",
              wrap: normalLongWrap,
              overflow: longTextNormalRecord.overflow,
            },
            zoom200: {
              screen: "zoom200_campaign_facts_long_text",
              wrap: zoomLongWrap,
              overflow: zoomLongRecord.overflow,
            },
          };

          zoomDetails = {
            method:
              "One Chromium persistent context with a fresh profile at 390x844 CSS px (browser width restriction, not physical phone). The profile directory is removed before launch and again after the context closes. The profile Preferences set webkit.webprefs.default_font_size=32 and webkit.webprefs.default_fixed_font_size=26. A blank page in that profile measured a font-size: medium element at 32px, which proves the Chromium profile default-font preference is active in that profile. Home overrides that preference with its own root font size: on the loaded Home page the computed root font size stayed at 17px, so the browser default-font preference is not the effective 200% source. The effective 200% host text size was set by a context init script that parses the isolated profile localStorage keys marinara-engine-ui and marinara-engine-ui:host, and for each present JSON object with a state object sets state.fontSize = 34; the marinara-engine-ui stored JSON state.fontSize value changed from 17 to 34, which is 200% of the default 17. The step did not use the host Settings UI and did not use browser default-font zoom. This write depends on the host storage key name and shape (marinara-engine-ui JSON with a top-level state object and state.fontSize) at Engine commit c5a55b0e430a8a80b68fce284edc54a90cfdc7ac; the step asserts that the computed root font size is 34px to detect host storage drift. No deviceScaleFactor, CSS transform, or page zoom was used.",
            profileRelativeDir: "text-zoom-profile",
            openMs: zoomOpenMs,
            baseline: baselineText,
            defaultFontSizeProof: {
              page: "about:blank in the text-zoom-profile context",
              elementStyle: "font-size: medium",
              measuredFontSize: blankPageDefaultFontSize,
              preferenceTakeEffect: blankPageDefaultFontSize === "32px",
            },
            browserPreferenceOnly,
            fontSizeStorageWrite: {
              storageKey: "marinara-engine-ui",
              storageShape: "JSON object with top-level state object and state.fontSize number",
              stateField: "fontSize",
              engineCommit: PINNED_ENGINE_COMMIT,
              defaultSize: hostFontSizeBefore,
              appliedSize: 34,
              writeMechanism:
                "context.addInitScript parses localStorage keys marinara-engine-ui and marinara-engine-ui:host, then sets state.fontSize = 34 on each present JSON object with a state object",
              usedHostSettingsUi: false,
              usedBrowserDefaultFontZoom: false,
              rootFontSizeBefore: browserPreferenceOnly.rootFontSize,
              rootFontSizeAfter,
              note: "The host app overrides the browser default font size with its own persisted root font size value. The effective 200% size is the direct storage write of 17 to 34, not the host Settings UI and not browser default-font zoom.",
            },
            coupling: {
              hostStorageKey: "marinara-engine-ui",
              hostStorageShape: "JSON with state.fontSize",
              engineCommit: PINNED_ENGINE_COMMIT,
              driftDetection: "asserts computed documentElement font size is 34px",
            },
            zoomed: zoomTextMetrics,
            rootFontSizeRatio: zoomRoot / baselineRoot,
            headingFontSizeRatio: zoomHeading / baselineHeading,
            paragraphFontSizeRatio: zoomParagraph / baselineParagraph,
            playBaseline: baselinePlayText,
            playZoomed: zoomPlayText,
            buttonFontSizeRatio: zoomPlayButton / baselinePlayButton,
            textareaFontSizeRatio: zoomPlayTextarea / baselinePlayTextarea,
            limits:
              "Font sizes in rem and inherited text scale with the host root font size. Home CSS sizes written in px (16px padding, 1px borders, 44px minimum targets, 2px focus outline) do not scale. The browser profile default-font preference is active in the profile but has no effect on the host page because the host sets an explicit root font size.",
            measurements: zoomMeasurements,
          };
        } finally {
          if (zoomContext) await zoomContext.close().catch(() => undefined);
          await rm(zoomProfileDir, { recursive: true, force: true }).catch(() => undefined);
        }

        const keyboard = {
          campaignsImport: {
            button: importFormRecord.keyboardOpen,
            submit: importFormRecord.keyboardSubmit,
            field:
              "Campaigns/Import has one native file input. It was focused and selected with setInputFiles (a native file input does not accept typed text).",
            fileSelected: selectedFile,
          },
          setup: {
            fields: 8,
            note: "Setup fields were present and labeled; keyboard typing was checked on Play and Settings.",
          },
          play: playKeyboard,
          settings: settingsKeyboard,
        };

        const notes = [
          "Browser width restriction, not physical phone. Physical keyboard, touch, sleep/resume, and remote-path checks remain pending for a real phone.",
          "Host Engine chrome outside the Tavola element is out of scope for the overflow measurement.",
          "Pending Settings field edits stay across tab switches in memory and are not kept across a page reload; the composer draft is kept in session storage.",
          "The 200% host text size is produced by directly writing the host persisted marinara-engine-ui localStorage state.fontSize value from 17 to 34 in the isolated profile through an init script that also checks the marinara-engine-ui:host key shape. It is not set through the host Settings UI and is not browser default-font zoom.",
        ];

        return {
          summary:
            "Browser width restriction, not physical phone. At 390x844 CSS px, Campaigns with Import form, Setup, Play, People, Quests, World, Facts, History, and the full Settings form showed no horizontal overflow, visible and labeled controls, every interactive target at least 44x44 CSS px, keyboard activation and text entry, preserved composer draft, and focused-textarea scrolling at 390x600. The People, World, and Facts tabs were also measured with their Correct forms open, including form textareas, selects, inputs, and the Save control in overflow, visibility, target, and focus checks. A UI correction set a fact text to a 144-character value with no spaces; at 390px and at 200% host text size the fact heading stayed within the viewport, wrapped without internal horizontal scroll, left document scroll width equal to window inner width, and produced no overflow offenders. Each visited focus-walk control matched :focus-visible and had a focused outline or box-shadow that differed from its own unfocused style. The walk visited every expected Tab stop; non-checked radios in the native Say/Do/Try group are listed exceptions. For 200% host text size, a blank page in the Chromium profile computed a font-size: medium element as 32px, which proves the browser default-font preference is active in that profile, but Home overrides it with its own root font size and the loaded Home page stayed at 17px. The effective 200% size came from directly writing the host persisted marinara-engine-ui localStorage fontSize value from 17 to 34 in the isolated profile through an init script, not through the host Settings UI and not through browser default-font zoom. That write depends on the host storage key name and shape (marinara-engine-ui JSON with state.fontSize) at Engine c5a55b0, and the step asserts the computed root font size is 34px to detect drift. Computed root, heading, paragraph, and Play button and textarea font sizes were at least 1.9 times the baseline. Every screen covered at 390px, including Campaigns with Import form, Setup, Play, People, Quests, World, Facts with open Correct forms on People, World, and Facts, History, Settings, and the long unbroken fact text case, was rechecked at 200% host text size for overflow, visibility, 44px targets, and the full focus walk. Raw measurements are in the step details and platform summary.",
          label: "browser width restriction, not physical phone",
          viewport: { normal: { width: 390, height: 844 }, textareaScroll: { width: 390, height: 600 } },
          importForm: importFormRecord,
          measurements,
          correctionForms,
          longTextWrap,
          playScreenshotTargets,
          keyboard,
          drafts,
          textareaScroll,
          zoom: zoomDetails,
          screenshotChecks,
          screenshots,
          notes,
          pendingForRealPhone: [
            "on-screen keyboard",
            "touch input and gestures",
            "sleep and resume",
            "remote network path",
          ],
        };
      },
    );

    currentStep = null;
    results.status = "passed";
  } catch (error) {
    results.status = "failed";
    results.error = error instanceof Error ? error.message : String(error);
    if (currentStep && currentStep.status !== "failed") currentStep.status = "failed";
  } finally {
    if (browserState.context) await browserState.context.close().catch(() => undefined);
    if (browserState.browser) await browserState.browser.close().catch(() => undefined);
    const stopResult = await stopEngine(engineProcess, engineBase).catch(() => ({
      stopped: false,
      healthReachable: true,
    }));
    let catalogServerClosed = true;
    if (catalogServer) {
      try {
        catalogServerClosed = (await catalogServer.close()) === true;
      } catch {
        catalogServerClosed = false;
      }
    }
    let scriptedProviderClosed = true;
    if (scriptedProvider) {
      try {
        scriptedProviderClosed = (await scriptedProvider.close()) === true;
      } catch {
        scriptedProviderClosed = false;
      }
    }
    serversClosedFlag = catalogServerClosed && scriptedProviderClosed;
    let engineStatusAfter = "";
    let statusReadError = null;
    if (engineDir && existsSync(engineDir)) {
      try {
        engineStatusAfter = readGitStatus(engineDir);
      } catch (error) {
        statusReadError = error instanceof Error ? error.message : String(error);
      }
    }
    results.cleanup = {
      engineStopped: stopResult.stopped === true,
      healthUnreachable: stopResult.healthReachable === false,
      serversClosed: serversClosedFlag,
      catalogServerClosed,
      scriptedProviderClosed,
      engineStatusClean: engineStatusAfter === "" && !statusReadError,
      engineStatusUnchanged: engineStatusAfter === engineStatusBefore,
    };
    if (results.status === "passed") {
      const cleanupOk =
        results.cleanup.engineStopped &&
        results.cleanup.healthUnreachable &&
        results.cleanup.serversClosed &&
        results.cleanup.engineStatusClean &&
        results.cleanup.engineStatusUnchanged;
      if (!cleanupOk) results.status = "failed";
    }
    const workingTreeDistAfterRun = await directorySha256(workingTreeDistPath);
    results.outputIsolation = {
      ...results.outputIsolation,
      workingTreeDistAfterRunSha256: workingTreeDistAfterRun,
      workingTreeDistUnchangedByRun: workingTreeDistAfterRun === workingTreeDistBefore,
    };
    if (results.status === "passed" && !results.outputIsolation.workingTreeDistUnchangedByRun) {
      results.status = "failed";
    }
    results.evidenceFiles = [
      "platform-results.json",
      "platform-summary.md",
      ...[
        "platform-tavola-list-wide.png",
        "platform-tavola-campaign-wide.png",
        "platform-tavola-390.png",
      ].filter((name) => results.steps.some((step) => (step.details?.screenshots ?? []).includes(name))),
      ...results.steps
        .flatMap((step) => [...(step.details?.screenshots ?? []), ...(step.details?.evidenceFiles ?? [])])
        .filter(
          (name, index, list) =>
            ![
              "platform-tavola-list-wide.png",
              "platform-tavola-campaign-wide.png",
              "platform-tavola-390.png",
            ].includes(name) && list.indexOf(name) === index,
        ),
    ];
    const resultsPath = path.join(evidenceDir, "platform-results.json");
    const summaryPath = path.join(evidenceDir, "platform-summary.md");
    const secrets = [
      { label: "basic_auth_username", value: credentials.username },
      { label: "basic_auth_password", value: credentials.password },
      { label: "scripted_provider_api_key", value: scriptedApiKey },
    ];
    const scanRoots = [
      { label: "evidence", dir: evidenceDir, skipNames: new Set() },
      { label: "repo", dir: ROOT, skipNames: new Set(["node_modules", ".git"]), scanAllText: false },
    ];
    results.secretsScan = { status: "pending" };
    await writeFile(resultsPath, jsonPretty(results), "utf8");
    await writeFile(summaryPath, summaryMarkdown(results), "utf8");
    const scanStarted = Date.now();
    const scan = await scanForSecrets({ roots: scanRoots, secrets });
    results.steps.push({
      id: "secrets_scan",
      title: "Secret scan of platform evidence and repository files",
      status: scan.passed ? "passed" : "failed",
      durationMs: Date.now() - scanStarted,
      details: {
        passed: scan.passed,
        scope: "platform evidence directory and repository files",
        scannedFiles: scan.scannedFiles,
        failures: scan.failures,
        secretsChecked: secrets.map((entry) => entry.label),
        method: scan.method,
      },
    });
    results.secretsScan = {
      passed: scan.passed,
      scope: "platform evidence directory and repository files",
      scannedFiles: scan.scannedFiles,
      failures: scan.failures,
      secretsChecked: secrets.map((entry) => entry.label),
      method: scan.method,
    };
    if (!scan.passed) results.status = "failed";
    results.evidenceFiles = results.evidenceFiles.filter((file, index, list) => list.indexOf(file) === index);
    await writeFile(resultsPath, jsonPretty(results), "utf8");
    await writeFile(summaryPath, summaryMarkdown(results), "utf8");
    const finalScan = await scanForSecrets({ roots: scanRoots, secrets });
    if (!finalScan.passed) {
      results.status = "failed";
      results.secretsScan = { ...results.secretsScan, passed: false, finalPassFailures: finalScan.failures };
      await writeFile(resultsPath, jsonPretty(results), "utf8");
      await writeFile(summaryPath, summaryMarkdown(results), "utf8");
    }
  }
  if (results.status !== "passed") process.exitCode = 1;
  console.log(
    `Platform proof ${results.status}. Steps passed: ${results.steps.filter((step) => step.status === "passed").length}/${results.steps.length}. Evidence: ${path.relative(process.cwd(), evidenceDir) || "."}`,
  );
}

await main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
