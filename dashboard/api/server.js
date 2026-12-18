import http from "node:http";
import crypto from "node:crypto";

const PORT = Number(process.env.PORT || 8787);
const HOST = process.env.HOST || "0.0.0.0";
const SOCKET = process.env.DOCKER_SOCKET || "/var/run/docker.sock";
const CONTAINER = process.env.WINDOWS_CONTAINER_NAME || "windows";
const TOKEN = process.env.DASHBOARD_API_TOKEN || "";
const ALLOWED_ORIGINS = new Set((process.env.DASHBOARD_ALLOWED_ORIGINS || "").split(",").map((value) => value.trim()).filter(Boolean));

if (Buffer.byteLength(TOKEN) < 32 || TOKEN.startsWith("replace-with-")) {
  console.error("DASHBOARD_API_TOKEN must be set to a random value of at least 32 bytes.");
  process.exit(1);
}
if (!/^[a-zA-Z0-9_.-]+$/.test(CONTAINER)) {
  console.error("WINDOWS_CONTAINER_NAME contains unsupported characters.");
  process.exit(1);
}

function applyCors(req, res) {
  const origin = req.headers.origin;
  if (origin && ALLOWED_ORIGINS.has(origin)) {
    res.setHeader("access-control-allow-origin", origin);
    res.setHeader("vary", "Origin");
    res.setHeader("access-control-allow-methods", "GET, POST, OPTIONS");
    res.setHeader("access-control-allow-headers", "Authorization, Content-Type");
    res.setHeader("access-control-max-age", "600");
  }
}

function send(res, status, data) {
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "content-security-policy": "default-src 'none'; frame-ancestors 'none'",
  });
  res.end(JSON.stringify(data));
}

function authorized(req) {
  const header = req.headers.authorization || "";
  const supplied = header.startsWith("Bearer ") ? header.slice(7) : "";
  const a = Buffer.from(supplied);
  const b = Buffer.from(TOKEN);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function dockerRequest(path, method = "GET") {
  return new Promise((resolve, reject) => {
    const req = http.request({
      socketPath: SOCKET,
      path: `/v1.43${path}`,
      method,
      timeout: 10000,
      headers: { "content-type": "application/json" },
    }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (chunk) => { body += chunk; });
      res.on("end", () => {
        let parsed = null;
        try { parsed = body ? JSON.parse(body) : null; } catch { /* Docker may return plain text. */ }
        if (res.statusCode < 200 || res.statusCode >= 300) {
          const error = new Error(parsed?.message || body || `Docker returned ${res.statusCode}`);
          error.statusCode = res.statusCode;
          reject(error);
          return;
        }
        resolve(parsed);
      });
    });
    req.on("timeout", () => req.destroy(new Error("Docker request timed out")));
    req.on("error", reject);
    req.end();
  });
}

async function readJson(req) {
  let raw = "";
  for await (const chunk of req) {
    raw += chunk;
    if (Buffer.byteLength(raw) > 2048) throw new Error("Request body too large");
  }
  return raw ? JSON.parse(raw) : {};
}

async function handle(req, res) {
  const url = new URL(req.url, "http://localhost");
  if (req.method === "GET" && url.pathname === "/api/health") {
    send(res, 200, { ok: true, service: "windows-dashboard-api", tokenConfigured: Buffer.byteLength(TOKEN) >= 32, tokenLength: Buffer.byteLength(TOKEN) });
    return;
  }
  if (!url.pathname.startsWith("/api/")) {
    send(res, 404, { error: "Not found" });
    return;
  }
  if (!authorized(req)) {
    send(res, 401, { error: "Unauthorized" });
    return;
  }

  if (req.method === "GET" && url.pathname === "/api/status") {
    const info = await dockerRequest(`/containers/${encodeURIComponent(CONTAINER)}/json`);
    let stats = null;
    try {
      stats = await dockerRequest(`/containers/${encodeURIComponent(CONTAINER)}/stats?stream=false`);
    } catch { /* Stats are best-effort while a container is stopped. */ }
    const memory = stats?.memory_stats || {};
    const cpu = stats?.cpu_stats || {};
    const previous = stats?.precpu_stats || {};
    const cpuDelta = (cpu.cpu_usage?.total_usage || 0) - (previous.cpu_usage?.total_usage || 0);
    const systemDelta = (cpu.system_cpu_usage || 0) - (previous.system_cpu_usage || 0);
    const online = cpu.online_cpus || cpu.cpu_usage?.percpu_usage?.length || 1;
    const cpuPercent = systemDelta > 0 ? (cpuDelta / systemDelta) * online * 100 : null;
    send(res, 200, {
      name: info.Name?.replace(/^\//, "") || CONTAINER,
      state: info.State?.Status || "unknown",
      running: Boolean(info.State?.Running),
      startedAt: info.State?.StartedAt || null,
      image: info.Config?.Image || null,
      cpuPercent: Number.isFinite(cpuPercent) ? Number(cpuPercent.toFixed(1)) : null,
      memoryUsageBytes: memory.usage ?? null,
      memoryLimitBytes: memory.limit ?? null,
    });
    return;
  }

  if (req.method === "POST" && url.pathname === "/api/actions") {
    let body;
    try { body = await readJson(req); }
    catch { send(res, 400, { error: "Invalid or oversized JSON body" }); return; }
    const action = body?.action;
    const allowed = new Set(["start", "stop", "restart"]);
    if (!allowed.has(action)) {
      send(res, 400, { error: "Action must be start, stop, or restart" });
      return;
    }
    const id = encodeURIComponent(CONTAINER);
    const endpoint = action === "start" ? "start" : action === "stop" ? "stop?t=120" : "restart?t=120";
    try {
      await dockerRequest(`/containers/${id}/${endpoint}`, "POST");
      send(res, 200, { ok: true, action, container: CONTAINER });
    } catch (error) {
      const status = error.statusCode === 304 ? 200 : error.statusCode === 404 ? 404 : 502;
      send(res, status, { error: error.message || "Docker action failed" });
    }
    return;
  }

  send(res, 404, { error: "Unknown API route" });
}

const server = http.createServer((req, res) => {
  handle(req, res).catch((error) => {
    console.error("Request failed:", error.message);
    if (!res.headersSent) send(res, 502, { error: "Management service could not complete the request" });
    else res.destroy();
  });
});
server.requestTimeout = 15000;
server.headersTimeout = 10000;
server.listen(PORT, HOST, () => console.log(`Dashboard API listening on ${HOST}:${PORT}`));
