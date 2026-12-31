import { execFileSync, spawn } from "node:child_process";
import { randomBytes, randomInt } from "node:crypto";
import { appendFileSync, existsSync as existsSyncSync, readFileSync } from "node:fs";
import { createServer as createHttpsServer } from "node:https";
import { createServer as createHttpServer } from "node:http";
import { connect as netConnect, createServer as createNetServer } from "node:net";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

export const PACKAGE_ID = "tavola";
export const PINNED_ENGINE_COMMIT = "1d64edd2b2a1d78143671fb9532148bdf0076de1";
export const TEST_HOSTNAME = "example.com";
export const CATALOG_BASE_PATH = "/tavola-catalog";
export const CATALOG_BASE_URL = `https://${TEST_HOSTNAME}${CATALOG_BASE_PATH}`;
export const CATALOG_URL = `${CATALOG_BASE_URL}/catalog.json`;
export const CSRF_HEADER = { "x-marinara-csrf": "1" };

const OPENSSL_CANDIDATES = [
  process.env.OPENSSL_PATH,
  "C:/Program Files/Git/usr/bin/openssl.exe",
  "C:/Program Files/OpenSSL-Win64/bin/openssl.exe",
  "openssl",
].filter(Boolean);

export { sha256Hex } from "../lib/hash.mjs";

export function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

export function platformBuildDir(workDir, name) {
  const safeName = String(name ?? "");
  if (!/^[a-z0-9][a-z0-9-]*$/u.test(safeName)) {
    throw new Error("The platform build name must use lowercase letters, digits, and hyphens.");
  }
  return path.join(path.resolve(workDir), "platform-builds", safeName);
}

export function randomCredential(bytes, prefix = "") {
  return `${prefix}${randomBytes(bytes).toString("base64url")}`;
}

function findOpenssl() {
  for (const candidate of OPENSSL_CANDIDATES) {
    try {
      execFileSync(candidate, ["version"], { stdio: ["ignore", "pipe", "pipe"], timeout: 10_000 });
      return candidate;
    } catch {
      // Try the next candidate.
    }
  }
  throw new Error(
    "OpenSSL is required to generate the throwaway test certificate authority. Set OPENSSL_PATH or install OpenSSL (Git for Windows includes it at C:/Program Files/Git/usr/bin/openssl.exe).",
  );
}

export async function generateCertificates(certsDir, hostnames = [TEST_HOSTNAME]) {
  await mkdir(certsDir, { recursive: true });
  const openssl = findOpenssl();
  const configPath = path.join(certsDir, "openssl.cnf");
  const subjectAltNames = [...new Set(hostnames)].map((hostname) => `DNS:${hostname}`).join(",");
  const config = `[req]
distinguished_name = dn
prompt = no
[dn]
CN = ${TEST_HOSTNAME}
[ca_ext]
basicConstraints = critical,CA:TRUE
keyUsage = critical,keyCertSign,cRLSign
subjectKeyIdentifier = hash
authorityKeyIdentifier = keyid:always
[server_ext]
basicConstraints = critical,CA:FALSE
keyUsage = critical,digitalSignature,keyEncipherment
extendedKeyUsage = serverAuth
subjectAltName = ${subjectAltNames}
subjectKeyIdentifier = hash
authorityKeyIdentifier = keyid,issuer
`;
  await writeFile(configPath, config, "utf8");
  const caKey = path.join(certsDir, "ca.key");
  const caCert = path.join(certsDir, "ca.pem");
  const serverKey = path.join(certsDir, "server.key");
  const serverCsr = path.join(certsDir, "server.csr");
  const serverCert = path.join(certsDir, "server.pem");
  const run = (...args) => execFileSync(openssl, args, { stdio: ["ignore", "pipe", "pipe"] });
  run("genrsa", "-out", caKey, "2048");
  run(
    "req",
    "-x509",
    "-new",
    "-key",
    caKey,
    "-sha256",
    "-days",
    "2",
    "-subj",
    "/CN=Tavola Platform Test CA",
    "-config",
    configPath,
    "-extensions",
    "ca_ext",
    "-out",
    caCert,
  );
  run("genrsa", "-out", serverKey, "2048");
  run("req", "-new", "-key", serverKey, "-config", configPath, "-out", serverCsr);
  run(
    "x509",
    "-req",
    "-in",
    serverCsr,
    "-CA",
    caCert,
    "-CAkey",
    caKey,
    "-CAcreateserial",
    "-days",
    "2",
    "-sha256",
    "-extfile",
    configPath,
    "-extensions",
    "server_ext",
    "-out",
    serverCert,
  );
  run("verify", "-CAfile", caCert, serverCert);
  await rm(caKey, { force: true });
  await rm(serverCsr, { force: true });
  return { caCert, serverKey, serverCert };
}

export async function startCatalogServer({ distDir, certs, artifactName }) {
  const requestLog = [];
  const httpsSockets = new Set();
  const normalizeHost = (value) =>
    String(value ?? "")
      .split(":")[0]
      .toLowerCase();
  const catalogPath = `${CATALOG_BASE_PATH}/catalog.json`;
  const artifactPath = `${CATALOG_BASE_PATH}/${artifactName}`;
  const logRequest = (entry) => {
    requestLog.push({
      host: entry.host,
      method: entry.method,
      path: entry.path,
      status: entry.status,
      bytes: entry.bytes ?? null,
      contentType: entry.contentType ?? null,
      local: entry.local === true,
    });
  };

  const httpsServer = createHttpsServer(
    {
      key: await readFile(certs.serverKey),
      cert: await readFile(certs.serverCert),
    },
    async (request, response) => {
      const host = normalizeHost(request.headers.host);
      const pathname = new URL(request.url ?? "/", `https://${host || TEST_HOSTNAME}`).pathname;
      let file = null;
      let contentType = null;
      if (host === TEST_HOSTNAME && pathname === catalogPath) {
        file = path.join(distDir, "catalog.json");
        contentType = "application/json; charset=utf-8";
      } else if (host === TEST_HOSTNAME && pathname === artifactPath) {
        file = path.join(distDir, artifactName);
        contentType = "application/zip";
      }
      if (!file || !existsSyncSync(file)) {
        logRequest({
          host,
          method: request.method ?? "GET",
          path: pathname,
          status: 404,
          contentType: "text/plain; charset=utf-8",
          local: true,
        });
        response.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
        response.end("not found");
        return;
      }
      const data = await readFile(file);
      logRequest({
        host,
        method: request.method ?? "GET",
        path: pathname,
        status: 200,
        bytes: data.length,
        contentType,
        local: true,
      });
      response.writeHead(200, {
        "content-type": contentType,
        "content-length": data.length,
        "cache-control": "no-store",
      });
      response.end(data);
    },
  );
  httpsServer.on("connection", (socket) => {
    httpsSockets.add(socket);
    socket.on("close", () => httpsSockets.delete(socket));
  });
  await new Promise((resolve, reject) => {
    httpsServer.once("error", reject);
    httpsServer.listen(0, "127.0.0.1", resolve);
  });
  const httpsPort = httpsServer.address().port;

  const proxySockets = new Set();
  const proxyServer = createHttpServer((_request, response) => {
    response.writeHead(405, { "content-type": "text/plain" });
    response.end("CONNECT only");
  });
  proxyServer.on("connect", (request, clientSocket, head) => {
    proxySockets.add(clientSocket);
    clientSocket.on("close", () => proxySockets.delete(clientSocket));
    const match = /^\[?([^\]]+?)\]?:(\d+)$/u.exec(request.url ?? "");
    if (!match) {
      clientSocket.end("HTTP/1.1 400 Bad Request\r\n\r\n");
      return;
    }
    const hostname = match[1].toLowerCase();
    const port = Number(match[2]);
    const intercept = hostname === TEST_HOSTNAME && port === 443;
    const targetHost = intercept ? "127.0.0.1" : hostname;
    const targetPort = intercept ? httpsPort : port;
    const upstream = netConnect({ host: targetHost, port: targetPort }, () => {
      clientSocket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (head && head.length > 0) upstream.write(head);
      upstream.pipe(clientSocket);
      clientSocket.pipe(upstream);
    });
    proxySockets.add(upstream);
    upstream.on("close", () => proxySockets.delete(upstream));
    upstream.on("error", () => {
      if (!clientSocket.destroyed) clientSocket.end("HTTP/1.1 502 Bad Gateway\r\n\r\n");
    });
    clientSocket.on("error", () => upstream.destroy());
  });
  await new Promise((resolve, reject) => {
    proxyServer.once("error", reject);
    proxyServer.listen(0, "127.0.0.1", resolve);
  });
  const proxyPort = proxyServer.address().port;

  return {
    httpsPort,
    proxyPort,
    requestLog,
    async close() {
      for (const socket of httpsSockets) socket.destroy();
      for (const socket of proxySockets) socket.destroy();
      await Promise.all([
        new Promise((resolve) => httpsServer.close(() => resolve())),
        new Promise((resolve) => proxyServer.close(() => resolve())),
      ]);
      return true;
    },
  };
}

// Ports in the OS dynamic (ephemeral) range can be handed to a transient local
// socket right after a probe listener closes. The Engine binds its port only
// after a fresh Node process loads its modules, so an ephemeral probe port can
// be taken in that window and the Engine then exits on bind. Probe a
// registered-range port instead; outbound sockets never receive those ports.
// Parallel lanes pass disjoint sub-ranges (see harness/lanes.mjs
// lanePortRange) so two lanes never probe the same port.
export const REGISTERED_PORT_MIN = 20_000;
export const REGISTERED_PORT_MAX = 39_000;

export async function findFreePort(
  host = "127.0.0.1",
  portMin = REGISTERED_PORT_MIN,
  portMax = REGISTERED_PORT_MAX,
) {
  for (let attempt = 0; attempt < 64; attempt += 1) {
    const candidate = randomInt(portMin, portMax + 1);
    const free = await new Promise((resolve) => {
      const server = createNetServer();
      server.once("error", () => resolve(false));
      server.listen(candidate, "0.0.0.0", () => {
        server.close(() => resolve(true));
      });
    });
    if (free) return candidate;
  }
  return new Promise((resolve, reject) => {
    const server = createNetServer();
    server.once("error", reject);
    server.listen(0, host, () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

function readLogTail(logPath, lines = 20) {
  if (!logPath || !existsSyncSync(logPath)) return "";
  try {
    const content = readFileSync(logPath, "utf8");
    return content
      .split(/\r?\n/u)
      .filter((line) => line.length > 0)
      .slice(-lines)
      .join("\n");
  } catch {
    return "";
  }
}

export function readGitCommit(engineDir) {
  return execFileSync("git", ["rev-parse", "HEAD"], { cwd: engineDir, encoding: "utf8" }).trim();
}

export function readGitStatus(engineDir) {
  return execFileSync("git", ["status", "--short"], { cwd: engineDir, encoding: "utf8" }).trim();
}

export function precheckIsolatedEngine(
  engineDir,
  {
    missingDirMessage = "The Engine directory does not exist.",
    notBuiltMessage = "The Engine checkout is not built.",
    headMismatchMessage = (commit) => `Engine HEAD is ${commit}; expected ${PINNED_ENGINE_COMMIT}.`,
  } = {},
) {
  if (!existsSyncSync(engineDir)) throw new Error(missingDirMessage);
  const serverEntry = path.join(engineDir, "packages", "server", "dist", "index.js");
  const clientEntry = path.join(engineDir, "packages", "client", "dist", "index.html");
  if (!existsSyncSync(serverEntry) || !existsSyncSync(clientEntry)) {
    throw new Error(notBuiltMessage);
  }
  const commit = readGitCommit(engineDir);
  if (commit !== PINNED_ENGINE_COMMIT) throw new Error(headMismatchMessage(commit));
  return { commit, statusBefore: readGitStatus(engineDir) };
}

export function findLanIPv4() {
  const interfaces = os.networkInterfaces();
  const candidates = [];
  for (const addresses of Object.values(interfaces)) {
    for (const address of addresses ?? []) {
      if (address.internal || address.family !== "IPv4") continue;
      const value = address.address;
      const [first, second] = value.split(".").map(Number);
      const privateRange =
        first === 10 || (first === 172 && second >= 16 && second <= 31) || (first === 192 && second === 168);
      if (privateRange) candidates.push(value);
    }
  }
  return candidates[0] ?? null;
}

export function modelHostFromUrl(rawUrl) {
  if (!rawUrl) return null;
  try {
    return new URL(rawUrl).hostname;
  } catch {
    return null;
  }
}

export function buildNoProxy({ lanIp, modelHost }) {
  const entries = new Set(["127.0.0.1", "localhost", "::1"]);
  if (lanIp) entries.add(lanIp);
  if (modelHost) entries.add(modelHost);
  return [...entries].join(",");
}

function deleteEnvKey(env, name) {
  for (const key of Object.keys(env)) {
    if (key.toLowerCase() === name.toLowerCase()) delete env[key];
  }
}

function isTlsWeakeningNodeOption(token) {
  const lower = token.toLowerCase();
  return (
    lower.startsWith("--tls-") ||
    lower.startsWith("--openssl") ||
    lower === "--use-openssl-ca" ||
    lower === "--use-bundled-ca" ||
    lower === "--insecure-http-parser"
  );
}

export function sanitizedParentEnv() {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (
      /^(?:https?_proxy|no_proxy|all_proxy)$/iu.test(key) ||
      [
        "DATA_DIR",
        "FILE_STORAGE_DIR",
        "MARINARA_FILE_STORAGE_DIR",
        "MARINARA_ENV_FILE",
        "PORT",
        "HOST",
        "MARINARA_AGENT_CATALOG_URL",
        "NODE_USE_ENV_PROXY",
        "NODE_EXTRA_CA_CERTS",
        "BASIC_AUTH_USER",
        "BASIC_AUTH_PASS",
        "BASIC_AUTH_REALM",
        "PROVIDER_LOCAL_URLS_ENABLED",
        "AUTO_OPEN_BROWSER",
        "AUTO_CREATE_DEFAULT_CONNECTION",
        "MARINARA_ENV_WATCH",
        "ADMIN_SECRET",
        "MARINARA_REQUIRE_ADMIN_SECRET_ON_LOOPBACK",
        "ALLOW_UNAUTHENTICATED_PRIVATE_NETWORK",
        "ALLOW_UNAUTHENTICATED_REMOTE",
        "IP_ALLOWLIST",
        "TRUSTED_AUTH_PROXY",
        "BYPASS_AUTH_TAILSCALE",
        "BYPASS_AUTH_DOCKER",
        "CSRF_TRUSTED_ORIGINS",
        "TRUSTED_HOSTS",
        "SSL_CERT",
        "SSL_KEY",
        "ENCRYPTION_KEY",
        "LOG_LEVEL",
        "LOG_DISABLE_REQUEST_LOGGING",
        "MARINARA_NOTICES_URL",
      ].includes(key)
    ) {
      deleteEnvKey(env, key);
    }
  }
  deleteEnvKey(env, "NODE_TLS_REJECT_UNAUTHORIZED");
  for (const key of Object.keys(env)) {
    if (key.toLowerCase() !== "node_options") continue;
    const tokens = String(env[key] ?? "")
      .split(/\s+/u)
      .filter(Boolean);
    const kept = tokens.filter((token) => !isTlsWeakeningNodeOption(token));
    if (kept.length === 0) delete env[key];
    else env[key] = kept.join(" ");
  }
  return env;
}

export function auditTlsVerificationEnv(env, expectedCaCert) {
  const problems = [];
  for (const key of Object.keys(env)) {
    const lower = key.toLowerCase();
    if (lower === "node_tls_reject_unauthorized") {
      problems.push("NODE_TLS_REJECT_UNAUTHORIZED is set");
    }
    if (lower === "node_options") {
      const bad = String(env[key] ?? "")
        .split(/\s+/u)
        .filter(Boolean)
        .filter(isTlsWeakeningNodeOption);
      if (bad.length > 0) problems.push(`NODE_OPTIONS has TLS-weakening flags: ${bad.join(" ")}`);
    }
  }
  if (expectedCaCert) {
    const caKey = Object.keys(env).find((key) => key.toLowerCase() === "node_extra_ca_certs");
    if (!caKey) problems.push("NODE_EXTRA_CA_CERTS is missing");
    else if (env[caKey] !== expectedCaCert) {
      problems.push("NODE_EXTRA_CA_CERTS does not match the test CA");
    }
  }
  return { ok: problems.length === 0, problems };
}

function redactLine(line, secrets) {
  let output = line;
  for (const secret of secrets) {
    if (!secret) continue;
    output = output.split(secret).join("[redacted]");
  }
  return output;
}

export function createEngineProcess({ engineDir, workDir, env, secrets, logName = "engine.log" }) {
  const logPath = path.join(workDir, logName);
  const child = spawn(process.execPath, ["scripts/run-server.mjs", "packages/server/dist/index.js"], {
    cwd: engineDir,
    env,
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  const writeStreams = [];
  const attach = (stream) => {
    let pending = "";
    stream.setEncoding("utf8");
    stream.on("data", (chunk) => {
      pending += chunk;
      const lines = pending.split(/\r?\n/u);
      pending = lines.pop() ?? "";
      for (const line of lines) appendFileSync(logPath, `${redactLine(line, secrets)}\n`, "utf8");
    });
    stream.on("end", () => {
      if (pending) appendFileSync(logPath, `${redactLine(pending, secrets)}\n`, "utf8");
    });
    writeStreams.push(stream);
  };
  attach(child.stdout);
  attach(child.stderr);
  const exited = new Promise((resolve) => {
    child.once("exit", (code, signal) => resolve({ code, signal }));
  });
  return { child, logPath, exited, streams: writeStreams };
}

export async function apiFetch(baseUrl, apiPath, options = {}) {
  const method = (options.method ?? "GET").toUpperCase();
  const headers = { Accept: "application/json", ...(options.headers ?? {}) };
  if (!["GET", "HEAD"].includes(method)) Object.assign(headers, CSRF_HEADER);
  let body;
  if (options.body !== undefined) {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(options.body);
  }
  const response = await fetch(`${baseUrl}${apiPath}`, {
    method,
    headers,
    body,
    signal: AbortSignal.timeout(options.timeoutMs ?? 30_000),
  });
  const text = await response.text();
  let json;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { status: response.status, headers: response.headers, text, json, ok: response.ok };
}

export function apiInstallPackage(
  baseUrl,
  packageId,
  { expectedVersion, expectedArtifactSha256, timeoutMs },
) {
  return apiFetch(baseUrl, `/api/capability-packages/${packageId}/install`, {
    method: "POST",
    body: { expectedVersion, expectedArtifactSha256, locale: "en" },
    timeoutMs,
  });
}

export async function apiInstalledPackage(baseUrl, packageId) {
  const response = await apiFetch(baseUrl, "/api/capability-packages/installed");
  return { response, installed: response.json?.find((entry) => entry.id === packageId) };
}

export async function waitForHealth(baseUrl, timeoutMs = 90_000, options = {}) {
  const deadline = Date.now() + timeoutMs;
  const engineProcess = options.engineProcess ?? null;
  const logPath = options.logPath ?? engineProcess?.logPath ?? null;
  let lastError = "no response";
  while (Date.now() < deadline) {
    if (engineProcess && engineProcess.child.exitCode !== null) {
      const tail = readLogTail(logPath);
      throw new Error(
        `Engine exited with code ${engineProcess.child.exitCode} before the health check became ready.${tail ? ` Log tail:\n${tail}` : ""}`,
      );
    }
    try {
      const response = await fetch(`${baseUrl}/api/health`, { signal: AbortSignal.timeout(2_000) });
      if (response.ok) {
        const body = await response.json();
        if (body.status === "ok") return body;
      }
      lastError = `HTTP ${response.status}`;
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }
    await delay(300);
  }
  const tail = readLogTail(logPath);
  throw new Error(
    `Engine health check did not become ready: ${lastError}${tail ? `; log tail:\n${tail}` : ""}`,
  );
}

export async function readBootId(baseUrl) {
  const result = await apiFetch(baseUrl, "/api/admin/logs?limit=1", { timeoutMs: 10_000 });
  if (!result.ok || typeof result.json?.bootId !== "string") {
    throw new Error(`Could not read Engine bootId (HTTP ${result.status}).`);
  }
  return result.json.bootId;
}

export async function restartEngine(baseUrl, engineProcess) {
  const startedAt = Date.now();
  const before = await readBootId(baseUrl);
  const response = await apiFetch(baseUrl, "/api/admin/restart", {
    method: "POST",
    body: { confirm: true },
    timeoutMs: 15_000,
  });
  if (response.status !== 202) {
    throw new Error(
      `Engine restart request failed with HTTP ${response.status}: ${response.text.slice(0, 200)}`,
    );
  }
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline) {
    if (engineProcess.child.exitCode !== null) {
      const tail = readLogTail(engineProcess.logPath);
      throw new Error(
        `Engine supervisor exited during restart with code ${engineProcess.child.exitCode}.${tail ? ` Log tail:\n${tail}` : ""}`,
      );
    }
    try {
      const health = await fetch(`${baseUrl}/api/health`, { signal: AbortSignal.timeout(2_000) });
      if (health.ok) {
        const body = await health.json();
        if (body.status === "ok") {
          const after = await readBootId(baseUrl);
          if (after !== before) {
            return {
              bootIdChanged: true,
              durationMs: Date.now() - startedAt,
              bootIdBefore: before,
              bootIdAfter: after,
            };
          }
        }
      }
    } catch {
      // The server is between processes.
    }
    await delay(300);
  }
  const tail = readLogTail(engineProcess.logPath);
  throw new Error(
    `Engine did not come back after restart with a new bootId.${tail ? ` Log tail:\n${tail}` : ""}`,
  );
}

export async function stopEngine(engineProcess, baseUrl) {
  if (!engineProcess) return { stopped: true, healthReachable: false };
  let exitObserved = engineProcess.child.exitCode !== null;
  if (!exitObserved) {
    try {
      if (process.platform === "win32") {
        execFileSync("taskkill", ["/pid", String(engineProcess.child.pid), "/T", "/F"], {
          stdio: ["ignore", "pipe", "pipe"],
        });
      } else {
        engineProcess.child.kill("SIGTERM");
      }
    } catch {
      // Already gone.
    }
    const outcome = await Promise.race([engineProcess.exited, delay(15_000).then(() => ({ timeout: true }))]);
    exitObserved = !outcome.timeout;
    if (!exitObserved) {
      try {
        engineProcess.child.kill("SIGKILL");
      } catch {
        // Already gone.
      }
    }
  }
  for (const stream of engineProcess.streams) stream.destroy();
  let healthReachable = false;
  if (baseUrl) {
    try {
      const response = await fetch(`${baseUrl}/api/health`, { signal: AbortSignal.timeout(1_500) });
      healthReachable = response.ok || response.status === 503;
    } catch {
      healthReachable = false;
    }
  }
  return { stopped: exitObserved, healthReachable };
}

export function buildEngineEnv({
  workDir,
  dataDir,
  port,
  proxyPort,
  caCert,
  catalogUrl,
  lanIp,
  modelHost,
  credentials,
  providerLocalUrlsEnabled = false,
}) {
  const env = sanitizedParentEnv();
  const resolvedDataDir = dataDir ?? path.join(workDir, "data");
  Object.assign(env, {
    DATA_DIR: resolvedDataDir,
    MARINARA_ENV_FILE: path.join(resolvedDataDir, ".env"),
    PORT: String(port),
    HOST: "0.0.0.0",
    MARINARA_AGENT_CATALOG_URL: catalogUrl,
    AUTO_OPEN_BROWSER: "false",
    AUTO_CREATE_DEFAULT_CONNECTION: "false",
    MARINARA_ENV_WATCH: "0",
    LOG_LEVEL: "info",
    LOG_DISABLE_REQUEST_LOGGING: "true",
    // Browser E2E runs share one loopback IP across browser polling and test API
    // reads; Engine's own browser E2E disables the shared 600/min bucket for them.
    MARINARA_E2E_DISABLE_RATE_LIMIT: "true",
    NODE_USE_ENV_PROXY: "1",
    HTTPS_PROXY: `http://127.0.0.1:${proxyPort}`,
    NO_PROXY: buildNoProxy({ lanIp, modelHost }),
    NODE_EXTRA_CA_CERTS: caCert,
    BASIC_AUTH_USER: credentials.username,
    BASIC_AUTH_PASS: credentials.password,
  });
  if (providerLocalUrlsEnabled) env.PROVIDER_LOCAL_URLS_ENABLED = "true";
  return env;
}

export async function runCommand(command, args, options = {}) {
  return new Promise((resolve) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: options.env ?? process.env,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    const timer = setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch {
        // Already gone.
      }
    }, options.timeoutMs ?? 120_000);
    child.once("error", (error) => {
      clearTimeout(timer);
      resolve({ code: -1, stdout, stderr: `${stderr}${error.message}` });
    });
    child.once("close", (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? -1, stdout, stderr });
    });
  });
}

export function jsonPretty(value) {
  return `${JSON.stringify(value, null, 2)}\n`;
}
