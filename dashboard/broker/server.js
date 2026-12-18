import http from "node:http";
import crypto from "node:crypto";
import pg from "pg";
import { createRemoteJWKSet, jwtVerify } from "jose";
import { createSubscriptionCheckout, handleStripeWebhook } from "./billing.js";

const { Pool } = pg;
const PORT = Number(process.env.PORT || 8788);
const HOST = process.env.HOST || "0.0.0.0";
const ISSUER = (process.env.OIDC_ISSUER || "").replace(/\/$/, "");
const AUDIENCE = process.env.OIDC_AUDIENCE || "";
const JWKS_URL = process.env.OIDC_JWKS_URL || "";
const AUTHORIZATION_ENDPOINT = process.env.OIDC_AUTHORIZATION_ENDPOINT || "";
const TOKEN_ENDPOINT = process.env.OIDC_TOKEN_ENDPOINT || "";
const CLIENT_ID = process.env.OIDC_CLIENT_ID || "";
const REDIRECT_URI = process.env.OIDC_REDIRECT_URI || "";
const OIDC_SCOPE = process.env.OIDC_SCOPE || "openid profile email";
const DATABASE_URL = process.env.DATABASE_URL || "";
const OWNER_OIDC_SUB = process.env.OWNER_OIDC_SUB || "";

if (!ISSUER || !AUDIENCE || !JWKS_URL || !DATABASE_URL || !AUTHORIZATION_ENDPOINT || !TOKEN_ENDPOINT || !CLIENT_ID) {
  console.error("OIDC_ISSUER, OIDC_AUDIENCE, OIDC_JWKS_URL, OIDC_AUTHORIZATION_ENDPOINT, OIDC_TOKEN_ENDPOINT, OIDC_CLIENT_ID, and DATABASE_URL are required.");
  process.exit(1);
}
for (const [label, value] of [["OIDC_ISSUER", ISSUER], ["OIDC_JWKS_URL", JWKS_URL], ["OIDC_AUTHORIZATION_ENDPOINT", AUTHORIZATION_ENDPOINT], ["OIDC_TOKEN_ENDPOINT", TOKEN_ENDPOINT]]) {
  try {
    if (new URL(value).protocol !== "https:") throw new Error("HTTPS required");
  } catch {
    console.error(label + " must be a valid HTTPS URL.");
    process.exit(1);
  }
}
const jwks = createRemoteJWKSet(new URL(JWKS_URL), { timeoutDuration: 5000, cooldownDuration: 30000 });
const pool = new Pool({ connectionString: DATABASE_URL, max: 10, idleTimeoutMillis: 30000, connectionTimeoutMillis: 5000 });
const rateBuckets = new Map();
const SESSION_TTL_SECONDS = Math.min(Math.max(Number(process.env.SESSION_TTL_SECONDS || 300), 60), 900);

function send(res, status, body) {
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store, private",
    "pragma": "no-cache",
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
    "content-security-policy": "default-src 'none'; frame-ancestors 'none'"
  });
  res.end(JSON.stringify(body));
}

function rateLimit(req, res) {
  const key = req.socket.remoteAddress || "unknown";
  const now = Date.now();
  const bucket = rateBuckets.get(key) || { start: now, count: 0 };
  if (now - bucket.start > 60000) { bucket.start = now; bucket.count = 0; }
  bucket.count += 1;
  rateBuckets.set(key, bucket);
  if (rateBuckets.size > 5000) {
    for (const [address, value] of rateBuckets) if (now - value.start > 60000) rateBuckets.delete(address);
  }
  if (bucket.count > 120) { send(res, 429, { error: "Too many requests" }); return false; }
  return true;
}

async function authenticate(req) {
  const header = req.headers.authorization || "";
  if (!header.startsWith("Bearer ")) return null;
  const token = header.slice(7);
  if (!token || token.length > 8192) return null;
  try {
    const { payload } = await jwtVerify(token, jwks, {
      issuer: ISSUER,
      audience: AUDIENCE,
      algorithms: ["RS256", "ES256"]
    });
    if (typeof payload.sub !== "string" || payload.sub.length < 1 || payload.sub.length > 255) return null;
    return { subject: payload.sub, email: payload.email_verified === true && typeof payload.email === "string" ? payload.email.slice(0, 320) : null };
  } catch {
    return null;
  }
}

async function readJson(req) {
  let raw = "";
  for await (const chunk of req) {
    raw += chunk;
    if (Buffer.byteLength(raw) > 4096) throw new Error("Request body too large");
  }
  return raw ? JSON.parse(raw) : {};
}

async function ensureUser(client, identity) {
  await client.query(
    "INSERT INTO apex_users (oidc_subject, email, last_seen_at) VALUES ($1, $2, now()) ON CONFLICT (oidc_subject) DO UPDATE SET email = COALESCE(EXCLUDED.email, apex_users.email), last_seen_at = now()",
    [identity.subject, identity.email]
  );
}

function safeMachine(row) {
  return { id: row.id, name: row.name, platform: row.platform, status: row.status, createdAt: row.created_at };
}

async function handle(req, res) {
  if (!rateLimit(req, res)) return;
  const url = new URL(req.url, "http://localhost");
  if (req.method === "POST" && url.pathname === "/oauth/token") {
    const contentType = req.headers["content-type"] || "";
    if (!contentType.startsWith("application/x-www-form-urlencoded")) { send(res, 415, { error: "Form-encoded token request required" }); return; }
    let raw = "";
    for await (const chunk of req) {
      raw += chunk;
      if (Buffer.byteLength(raw) > 8192) { send(res, 413, { error: "Token request too large" }); return; }
    }
    const form = new URLSearchParams(raw);
    if (form.get("grant_type") !== "authorization_code" || form.get("client_id") !== CLIENT_ID || !form.get("code") || !form.get("code_verifier")) {
      send(res, 400, { error: "Invalid authorization-code exchange" }); return;
    }
    try {
      const upstream = await fetch(TOKEN_ENDPOINT, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded", "accept": "application/json" },
        body: raw,
        signal: AbortSignal.timeout(10000)
      });
      const data = await upstream.json().catch(() => ({}));
      send(res, upstream.status, data);
    } catch {
      send(res, 502, { error: "Identity provider token endpoint unavailable" });
    }
    return;
  }
  if (req.method === "GET" && url.pathname === "/health") {
    try { await pool.query("SELECT 1"); send(res, 200, { ok: true, service: "apex-cloud-session-broker" }); }
    catch { send(res, 503, { ok: false, service: "apex-cloud-session-broker" }); }
    return;
  }
  if (req.method === "GET" && url.pathname === "/config") {
    send(res, 200, { issuer: ISSUER, authorizationEndpoint: AUTHORIZATION_ENDPOINT, tokenEndpoint: TOKEN_ENDPOINT, clientId: CLIENT_ID, audience: AUDIENCE, redirectUri: REDIRECT_URI || null, scope: OIDC_SCOPE });
    return;
  }
  if (req.method === "POST" && url.pathname === "/billing/webhook") {
    await handleStripeWebhook(req, pool, (status, body) => send(res, status, body));
    return;
  }
  if (!url.pathname.startsWith("/v1/")) { send(res, 404, { error: "Not found" }); return; }
  const identity = await authenticate(req);
  if (!identity) { send(res, 401, { error: "Valid OIDC access token required" }); return; }

  const client = await pool.connect();
  try {
    await ensureUser(client, identity);

    if (req.method === "POST" && url.pathname === "/v1/billing/checkout") {
      const accountResult = await client.query(
        "SELECT email, is_owner, stripe_customer_id, stripe_subscription_id, subscription_status FROM apex_users WHERE oidc_subject = $1",
        [identity.subject]
      );
      const account = accountResult.rows[0];
      if (account.stripe_subscription_id && ["active", "trialing"].includes(account.subscription_status)) {
        send(res, 409, { error: "This account already has an active subscription" });
        return;
      }
      try {
        const checkoutUrl = await createSubscriptionCheckout(identity, account);
        send(res, 200, { checkoutUrl });
      } catch (error) {
        send(res, error.statusCode || 502, { error: error.statusCode ? error.message : "Could not start subscription checkout" });
      }
      return;
    }

    if (req.method === "GET" && url.pathname === "/v1/me") {
      const result = await client.query("SELECT oidc_subject, email, created_at, plan, is_owner FROM apex_users WHERE oidc_subject = $1", [identity.subject]);
      const row = result.rows[0];
      const effectivePlan = row.is_owner ? "owner" : row.plan;
      send(res, 200, {
        account: {
          subject: row.oidc_subject,
          email: row.email,
          createdAt: row.created_at,
          plan: effectivePlan,
          isOwner: row.is_owner,
          limits: {
            machines: row.is_owner ? null : (row.plan === "paid" ? 3 : 1),
            unlimited: row.is_owner
          }
        }
      });
      return;
    }

    if (req.method === "GET" && url.pathname === "/v1/machines") {
      const result = await client.query(
        "SELECT id, name, platform, status, created_at FROM apex_machines WHERE owner_subject = $1 AND deleted_at IS NULL ORDER BY created_at DESC",
        [identity.subject]
      );
      send(res, 200, { machines: result.rows.map(safeMachine) });
      return;
    }

    if (req.method === "POST" && url.pathname === "/v1/sessions") {
      let body;
      try { body = await readJson(req); } catch { send(res, 400, { error: "Invalid or oversized JSON body" }); return; }
      if (typeof body.machineId !== "string" || body.machineId.length > 64) {
        send(res, 400, { error: "machineId is required" }); return;
      }
      const machine = await client.query(
        "SELECT id, name, platform, status FROM apex_machines WHERE id = $1 AND owner_subject = $2 AND deleted_at IS NULL FOR UPDATE",
        [body.machineId, identity.subject]
      );
      if (!machine.rowCount) { send(res, 404, { error: "Machine not found" }); return; }
      if (machine.rows[0].status !== "ready") { send(res, 409, { error: "Machine is not ready for a remote session" }); return; }

      const sessionId = crypto.randomUUID();
      const sessionSecret = crypto.randomBytes(32).toString("base64url");
      const tokenHash = crypto.createHash("sha256").update(sessionSecret).digest("hex");
      const expiresAt = new Date(Date.now() + SESSION_TTL_SECONDS * 1000);
      await client.query(
        "INSERT INTO apex_sessions (id, machine_id, owner_subject, token_hash, state, expires_at) VALUES ($1, $2, $3, $4, 'pending', $5)",
        [sessionId, body.machineId, identity.subject, tokenHash, expiresAt]
      );
      await client.query(
        "INSERT INTO apex_audit_events (actor_subject, event_type, resource_id, metadata) VALUES ($1, 'session.created', $2, $3::jsonb)",
        [identity.subject, sessionId, JSON.stringify({ machineId: body.machineId })]
      );
      send(res, 201, {
        session: { id: sessionId, state: "pending", expiresAt: expiresAt.toISOString() },
        streamCredential: sessionSecret,
        stream: { state: "adapter-not-configured", endpoint: null }
      });
      return;
    }

    const match = url.pathname.match(/^\/v1\/sessions\/([0-9a-f-]{36})(\/stream)?$/i);
    if (match && !match[2] && req.method === "GET") {
      const result = await client.query(
        "SELECT id, machine_id, CASE WHEN revoked_at IS NOT NULL THEN 'revoked' WHEN expires_at <= now() THEN 'expired' ELSE state END AS state, created_at, expires_at, revoked_at FROM apex_sessions WHERE id = $1 AND owner_subject = $2",
        [match[1], identity.subject]
      );
      if (!result.rowCount) { send(res, 404, { error: "Session not found" }); return; }
      const session = result.rows[0];
      send(res, 200, { session: { id: session.id, machineId: session.machine_id, state: session.state, createdAt: session.created_at, expiresAt: session.expires_at } });
      return;
    }

    if (match && !match[2] && req.method === "DELETE") {
      const result = await client.query(
        "UPDATE apex_sessions SET state = 'revoked', revoked_at = now() WHERE id = $1 AND owner_subject = $2 AND revoked_at IS NULL RETURNING id",
        [match[1], identity.subject]
      );
      if (!result.rowCount) { send(res, 404, { error: "Session not found or already revoked" }); return; }
      await client.query(
        "INSERT INTO apex_audit_events (actor_subject, event_type, resource_id) VALUES ($1, 'session.revoked', $2)",
        [identity.subject, match[1]]
      );
      send(res, 200, { ok: true, sessionId: match[1], state: "revoked" });
      return;
    }

    if (match && match[2] && req.method === "POST") {
      const supplied = req.headers["x-apex-session-credential"] || "";
      const hash = crypto.createHash("sha256").update(String(supplied)).digest("hex");
      const session = await client.query(
        "SELECT id FROM apex_sessions WHERE id = $1 AND owner_subject = $2 AND token_hash = $3 AND state = 'pending' AND revoked_at IS NULL AND expires_at > now()",
        [match[1], identity.subject, hash]
      );
      if (!session.rowCount) { send(res, 401, { error: "Session credential is invalid, expired, or revoked" }); return; }
      send(res, 503, { error: "Remote streaming adapter is not configured. Session ownership was verified, but no desktop endpoint is exposed yet." });
      return;
    }

    send(res, 404, { error: "Unknown broker route" });
  } finally {
    client.release();
  }
}

const server = http.createServer((req, res) => {
  handle(req, res).catch((error) => {
    console.error("Broker request failed:", error.message);
    if (!res.headersSent) send(res, 503, { error: "Session broker unavailable" });
    else res.destroy();
  });
});
server.requestTimeout = 10000;
server.headersTimeout = 10000;
async function ensurePlanSchema() {
  // Safe for existing installations whose PostgreSQL volume predates plan support.
  await pool.query("ALTER TABLE apex_users ADD COLUMN IF NOT EXISTS plan varchar(16) NOT NULL DEFAULT 'free' CHECK (plan IN ('free', 'paid'))");
  await pool.query("ALTER TABLE apex_users ADD COLUMN IF NOT EXISTS is_owner boolean NOT NULL DEFAULT false");
  await pool.query("ALTER TABLE apex_users ADD COLUMN IF NOT EXISTS stripe_customer_id varchar(255) UNIQUE");
  await pool.query("ALTER TABLE apex_users ADD COLUMN IF NOT EXISTS stripe_subscription_id varchar(255)");
  await pool.query("ALTER TABLE apex_users ADD COLUMN IF NOT EXISTS subscription_status varchar(32) NOT NULL DEFAULT 'none'");
  await pool.query("CREATE TABLE IF NOT EXISTS apex_billing_events (stripe_event_id varchar(255) PRIMARY KEY, event_type varchar(120) NOT NULL, received_at timestamptz NOT NULL DEFAULT now())");
  if (OWNER_OIDC_SUB) {
    await pool.query("INSERT INTO apex_users (oidc_subject) VALUES ($1) ON CONFLICT (oidc_subject) DO NOTHING", [OWNER_OIDC_SUB]);
    const result = await pool.query(
      "UPDATE apex_users SET is_owner = true, plan = 'free' WHERE oidc_subject = $1 AND (is_owner = true OR NOT EXISTS (SELECT 1 FROM apex_users WHERE is_owner = true)) RETURNING oidc_subject",
      [OWNER_OIDC_SUB]
    );
    if (!result.rowCount) throw new Error("OWNER_OIDC_SUB conflicts with an already assigned owner; refusing to change ownership");
  }
}

ensurePlanSchema()
  .then(() => server.listen(PORT, HOST, () => console.log("Apex Cloud session broker listening on " + HOST + ":" + PORT)))
  .catch((error) => {
    console.error("Broker schema initialization failed:", error.message);
    process.exit(1);
  });

async function shutdown() {
  server.close();
  await pool.end();
  process.exit(0);
}
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
