import http from "node:http";
import crypto from "node:crypto";
import pg from "pg";
import { createRemoteJWKSet, jwtVerify } from "jose";
import { createSubscriptionCheckout, handleStripeWebhook } from "./billing.js";
import { createWorkSpacesProvider } from "./workspaces-provider.js";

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
const MACHINE_CREDENTIAL_KEY = Buffer.from(process.env.MACHINE_CREDENTIAL_KEY || "", "base64");
const GUACAMOLE_JSON_SECRET = process.env.GUACAMOLE_JSON_SECRET || "";
const GUACAMOLE_INTERNAL_URL = (process.env.GUACAMOLE_INTERNAL_URL || "").replace(/\/$/, "");
const MACHINE_PROVIDER = process.env.APEX_MACHINE_PROVIDER || "docker-kvm";
const AWS_WORKSPACES_WEB_ACCESS_URL = process.env.AWS_WORKSPACES_WEB_ACCESS_URL || "";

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
const SESSION_TTL_SECONDS = Math.min(Math.max(Number(process.env.SESSION_TTL_SECONDS || 14400), 60), 28800);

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
  return { id: row.id, name: row.name, platform: row.platform, status: row.status, createdAt: row.created_at, provider: row.provider || "docker-kvm" };
}

function decryptStoredSecret(value) {
  if (MACHINE_CREDENTIAL_KEY.length !== 32 || typeof value !== "string") throw new Error("Machine credential encryption is not configured");
  const [ivText, tagText, encryptedText] = value.split(".");
  if (!ivText || !tagText || !encryptedText) throw new Error("Stored machine credential is invalid");
  const decipher = crypto.createDecipheriv("aes-256-gcm", MACHINE_CREDENTIAL_KEY, Buffer.from(ivText, "base64url"));
  decipher.setAuthTag(Buffer.from(tagText, "base64url"));
  return Buffer.concat([decipher.update(Buffer.from(encryptedText, "base64url")), decipher.final()]).toString("utf8");
}

function encryptStoredSecret(value) {
  if (MACHINE_CREDENTIAL_KEY.length !== 32) throw new Error("Machine credential encryption is not configured");
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", MACHINE_CREDENTIAL_KEY, iv);
  const encrypted = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return [iv, cipher.getAuthTag(), encrypted].map((part) => part.toString("base64url")).join(".");
}

function encryptGuacamoleJson(payload) {
  if (!/^[a-f0-9]{32}$/i.test(GUACAMOLE_JSON_SECRET)) throw new Error("Guacamole JSON authentication is not configured");
  const key = Buffer.from(GUACAMOLE_JSON_SECRET, "hex");
  const json = Buffer.from(JSON.stringify(payload), "utf8");
  const signature = crypto.createHmac("sha256", key).update(json).digest();
  const cipher = crypto.createCipheriv("aes-128-cbc", key, Buffer.alloc(16));
  return Buffer.concat([cipher.update(Buffer.concat([signature, json])), cipher.final()]).toString("base64");
}

async function createGuacamoleAccess(identity, sessionId, machine) {
  if (!GUACAMOLE_INTERNAL_URL || MACHINE_CREDENTIAL_KEY.length !== 32 || !/^[a-f0-9]{32}$/i.test(GUACAMOLE_JSON_SECRET)) {
    const error = new Error("The secure browser streaming gateway is not configured on the cloud host.");
    error.statusCode = 503;
    throw error;
  }
  const password = decryptStoredSecret(machine.credential_ciphertext);
  const connectionName = "Apex-" + sessionId;
  const authPayload = {
    username: identity.subject,
    expires: Date.now() + (SESSION_TTL_SECONDS + 60) * 1000,
    connections: {
      [connectionName]: {
        protocol: "rdp",
        parameters: {
          hostname: machine.container_name,
          port: "3389",
          username: "ApexUser",
          password,
          "ignore-cert": "true",
          security: "any",
          "color-depth": "24",
          "enable-audio": "true",
          "enable-drive": "false"
        }
      }
    }
  };
  const base = GUACAMOLE_INTERNAL_URL;
  const authResponse = await fetch(base + "/api/tokens", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ data: encryptGuacamoleJson(authPayload) }),
    signal: AbortSignal.timeout(10000)
  });
  const authData = await authResponse.json().catch(() => ({}));
  if (!authResponse.ok || typeof authData.authToken !== "string" || typeof authData.dataSource !== "string") {
    const error = new Error("The streaming gateway could not authenticate this desktop session.");
    error.statusCode = 502;
    throw error;
  }
  const connectionResponse = await fetch(
    base + "/api/session/data/" + encodeURIComponent(authData.dataSource) + "/connections?token=" + encodeURIComponent(authData.authToken),
    { headers: { accept: "application/json" }, signal: AbortSignal.timeout(10000) }
  );
  const connections = await connectionResponse.json().catch(() => ({}));
  if (!connectionResponse.ok) {
    const error = new Error("The streaming gateway did not return the desktop connection.");
    error.statusCode = 502;
    throw error;
  }
  const connectionEntry = Object.entries(connections).find(([key, item]) => key === connectionName || item?.name === connectionName);
  const connectionId = connectionEntry?.[1]?.identifier || connectionEntry?.[0];
  if (typeof connectionId !== "string" || !connectionId) {
    const error = new Error("The streaming gateway could not find the assigned desktop connection.");
    error.statusCode = 502;
    throw error;
  }
  return {
    authToken: authData.authToken,
    dataSource: authData.dataSource,
    connectionId
  };
}

async function closeGuacamoleSession(session) {
  if (!session.guac_auth_ciphertext || !GUACAMOLE_INTERNAL_URL) return;
  const token = decryptStoredSecret(session.guac_auth_ciphertext);
  const response = await fetch(GUACAMOLE_INTERNAL_URL + "/api/tokens/" + encodeURIComponent(token), {
    method: "DELETE",
    signal: AbortSignal.timeout(10000)
  });
  if (!response.ok && response.status !== 404) throw new Error("Could not invalidate the remote desktop access token");
}

async function stopAwsWorkspaceIfIdle(machineId, workspaceId, sessionId) {
  const active = await pool.query(
    "SELECT 1 FROM apex_sessions WHERE machine_id=$1 AND id<>$2 AND state='active' AND revoked_at IS NULL AND expires_at>now() LIMIT 1",
    [machineId, sessionId]
  );
  if (!active.rowCount) {
    const aws = createWorkSpacesProvider({ env: process.env });
    const workspace = await aws.describe(workspaceId);
    if (workspace?.state === "AVAILABLE") await aws.stop(workspaceId);
  }
}

async function reapExpiredSessions() {
  const result = await pool.query(
    "SELECT s.id,s.guac_auth_ciphertext,m.id AS machine_id,m.provider,m.provider_ref FROM apex_sessions s JOIN apex_machines m ON m.id=s.machine_id AND m.owner_subject=s.owner_subject WHERE (s.guac_auth_ciphertext IS NOT NULL OR (m.provider='aws-workspaces' AND s.state='active')) AND (s.expires_at <= now() OR s.revoked_at IS NOT NULL) ORDER BY s.expires_at LIMIT 50"
  );
  for (const session of result.rows) {
    try {
      await closeGuacamoleSession(session);
      if (session.provider === "aws-workspaces" && session.provider_ref && process.env.AWS_WORKSPACES_ENABLED === "true") {
        await stopAwsWorkspaceIfIdle(session.machine_id, session.provider_ref, session.id);
      }
      await pool.query("UPDATE apex_sessions SET guac_auth_ciphertext=NULL,state=CASE WHEN revoked_at IS NULL THEN 'expired' ELSE 'revoked' END WHERE id=$1", [session.id]);
    } catch (error) {
      console.warn("Could not close an expired remote stream:", error.message);
    }
  }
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

    if (req.method === "POST" && url.pathname === "/v1/machines") {
      let body;
      try { body = await readJson(req); } catch { send(res, 400, { error: "Invalid or oversized JSON body" }); return; }
      const name = typeof body.name === "string" ? body.name.trim() : "My Windows PC";
      if (!name || name.length > 48 || !/^[a-zA-Z0-9][a-zA-Z0-9 ._-]*$/.test(name)) {
        send(res, 400, { error: "Machine name must be 1–48 letters, numbers, spaces, dots, underscores, or hyphens." });
        return;
      }
      try {
        await client.query("BEGIN");
        const account = await client.query("SELECT plan,is_owner FROM apex_users WHERE oidc_subject=$1 FOR UPDATE", [identity.subject]);
        const row = account.rows[0];
        const count = await client.query("SELECT count(*)::int AS total FROM apex_machines WHERE owner_subject=$1 AND deleted_at IS NULL AND status NOT IN ('disabled','error')", [identity.subject]);
        const limit = row.is_owner ? null : (row.plan === "paid" ? 3 : 1);
        if (limit !== null && count.rows[0].total >= limit) {
          await client.query("ROLLBACK");
          send(res, 409, { error: "Machine limit reached for this plan.", limit });
          return;
        }
        if (!["docker-kvm", "aws-workspaces"].includes(MACHINE_PROVIDER)) { send(res, 503, { error: "The configured machine provider is not supported" }); return; }
      if (MACHINE_PROVIDER === "aws-workspaces") {
        if (process.env.AWS_WORKSPACES_ENABLED !== "true") { send(res, 503, { error: "AWS WorkSpaces provisioning is not enabled by the operator" }); return; }
        if (!process.env.AWS_REGION || !process.env.AWS_WORKSPACES_DIRECTORY_ID || !process.env.AWS_WORKSPACES_BUNDLE_ID) {
          send(res, 503, { error: "AWS WorkSpaces region, directory, and bundle must be configured before creating desktops" }); return;
        }
        let webAccessUrl;
        try { webAccessUrl = new URL(AWS_WORKSPACES_WEB_ACCESS_URL); } catch { send(res, 503, { error: "The organization WorkSpaces Web Access URL is not configured" }); return; }
        if (webAccessUrl.protocol !== "https:") { send(res, 503, { error: "The organization WorkSpaces Web Access URL must use HTTPS" }); return; }
      }
      const created = await client.query(
          "INSERT INTO apex_machines (owner_subject,name,platform,status,provider) VALUES ($1,$2,'windows-11','provisioning',$3) RETURNING id,name,platform,status,provider,created_at",
          [identity.subject, name, MACHINE_PROVIDER]
        );
        const machine = created.rows[0];
        await client.query("INSERT INTO apex_provisioning_jobs (machine_id,status) VALUES ($1,'pending')", [machine.id]);
        await client.query(
          "INSERT INTO apex_audit_events (actor_subject,event_type,resource_id,metadata) VALUES ($1,'machine.provisioning.requested',$2,$3::jsonb)",
          [identity.subject, machine.id, JSON.stringify({ platform: machine.platform })]
        );
        await client.query("COMMIT");
        send(res, 202, { machine: safeMachine(machine), provisioning: { state: "queued" } });
      } catch (error) {
        await client.query("ROLLBACK").catch(() => {});
        if (error.code === "23505") { send(res, 409, { error: "A provisioning job already exists for this machine." }); return; }
        throw error;
      }
      return;
    }

    if (req.method === "GET" && url.pathname === "/v1/machines") {
      const result = await client.query(
        "SELECT id, name, platform, status, provider, created_at FROM apex_machines WHERE owner_subject = $1 AND deleted_at IS NULL ORDER BY created_at DESC",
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
        "SELECT id, name, platform, status, provider, provider_ref FROM apex_machines WHERE id = $1 AND owner_subject = $2 AND deleted_at IS NULL FOR UPDATE",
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
        stream: machine.rows[0].provider === "aws-workspaces" ? { state: "launch-required", adapter: "aws-workspaces-web-access", endpoint: "/v1/sessions/" + sessionId + "/stream" } : { state: "adapter-not-configured", endpoint: null }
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
      const current = await client.query(
        "SELECT s.id,s.guac_auth_ciphertext,m.id AS machine_id,m.provider,m.provider_ref FROM apex_sessions s JOIN apex_machines m ON m.id=s.machine_id AND m.owner_subject=s.owner_subject WHERE s.id=$1 AND s.owner_subject=$2 AND s.revoked_at IS NULL",
        [match[1], identity.subject]
      );
      if (!current.rowCount) { send(res, 404, { error: "Session not found or already revoked" }); return; }
      await client.query(
        "UPDATE apex_sessions SET state='revoked',revoked_at=now() WHERE id=$1 AND owner_subject=$2 AND revoked_at IS NULL",
        [match[1], identity.subject]
      );
      await client.query(
        "INSERT INTO apex_audit_events (actor_subject, event_type, resource_id) VALUES ($1, 'session.revoked', $2)",
        [identity.subject, match[1]]
      );
      try {
        await closeGuacamoleSession(current.rows[0]);
        await client.query("UPDATE apex_sessions SET guac_auth_ciphertext=NULL WHERE id=$1", [match[1]]);
        if (current.rows[0].provider === "aws-workspaces" && current.rows[0].provider_ref) {
          await stopAwsWorkspaceIfIdle(current.rows[0].machine_id, current.rows[0].provider_ref, match[1]);
        }
      } catch (error) {
        console.warn("Remote stream revocation or WorkSpace stop failed:", error.message);
      }
      send(res, 200, { ok: true, sessionId: match[1], state: "revoked" });
      return;
    }

    if (match && match[2] && req.method === "POST") {
      const supplied = req.headers["x-apex-session-credential"] || "";
      const hash = crypto.createHash("sha256").update(String(supplied)).digest("hex");
      const session = await client.query(
        "SELECT s.id,s.expires_at,m.id AS machine_id,m.status,m.provider,m.provider_ref,m.container_name,m.credential_ciphertext FROM apex_sessions s JOIN apex_machines m ON m.id=s.machine_id AND m.owner_subject=s.owner_subject WHERE s.id=$1 AND s.owner_subject=$2 AND s.token_hash=$3 AND s.state='pending' AND s.revoked_at IS NULL AND s.expires_at>now() AND m.status='ready' AND m.deleted_at IS NULL",
        [match[1], identity.subject, hash]
      );
      if (!session.rowCount) { send(res, 401, { error: "Session credential is invalid, expired, revoked, or the desktop is not ready" }); return; }
      try {
        if (session.rows[0].provider === "aws-workspaces") {
          let launchUrl;
          try { launchUrl = new URL(AWS_WORKSPACES_WEB_ACCESS_URL); } catch { throw Object.assign(new Error("AWS WorkSpaces Web Access URL is not configured"), { statusCode: 503 }); }
          if (launchUrl.protocol !== "https:") throw Object.assign(new Error("AWS WorkSpaces Web Access URL must use HTTPS"), { statusCode: 503 });
          if (!session.rows[0].provider_ref) throw Object.assign(new Error("AWS WorkSpace reference is missing"), { statusCode: 503 });
          const aws = createWorkSpacesProvider({ env: process.env });
          const workspace = await aws.describe(session.rows[0].provider_ref);
          if (!workspace) throw Object.assign(new Error("AWS WorkSpace could not be found"), { statusCode: 404 });
          if (workspace.state === "STOPPED") {
            await aws.start(session.rows[0].provider_ref);
            send(res, 202, { stream: { adapter: "aws-workspaces-web-access", state: "starting", message: "Your cloud PC is starting. Try connecting again in a few minutes." } });
            return;
          }
          if (workspace.state !== "AVAILABLE") {
            send(res, 409, { error: "AWS WorkSpace is not ready for browser access", state: workspace.state });
            return;
          }
          const saved = await client.query("UPDATE apex_sessions SET state='active' WHERE id=$1 AND owner_subject=$2 AND state='pending' AND revoked_at IS NULL AND expires_at>now() RETURNING id", [match[1], identity.subject]);
          if (!saved.rowCount) { send(res, 401, { error: "Session was revoked or expired before streaming could start" }); return; }
          send(res, 200, { stream: { adapter: "aws-workspaces-web-access", launchUrl: launchUrl.toString(), authentication: "Sign in with the assigned WorkSpaces directory account" } });
          return;
        }
        const access = await createGuacamoleAccess(identity, match[1], session.rows[0]);
        const saved = await client.query(
          "UPDATE apex_sessions SET state='active',guac_auth_ciphertext=$2,guac_data_source=$3,guac_connection_id=$4 WHERE id=$1 AND owner_subject=$5 AND state='pending' AND revoked_at IS NULL AND expires_at>now() RETURNING id",
          [match[1], encryptStoredSecret(access.authToken), access.dataSource, access.connectionId, identity.subject]
        );
        if (!saved.rowCount) {
          send(res, 401, { error: "Session was revoked or expired before streaming could start" });
          return;
        }
        send(res, 200, {
          stream: {
            adapter: "guacamole",
            endpoint: "/guac/websocket-tunnel",
            authToken: access.authToken,
            dataSource: access.dataSource,
            connectionId: access.connectionId,
            expiresAt: session.rows[0].expires_at
          }
        });
      } catch (error) {
        send(res, error.statusCode || 503, { error: error.statusCode ? error.message : "Remote streaming gateway is unavailable" });
      }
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
  await pool.query("ALTER TABLE apex_sessions ADD COLUMN IF NOT EXISTS guac_auth_ciphertext text");
  await pool.query("ALTER TABLE apex_sessions ADD COLUMN IF NOT EXISTS guac_data_source varchar(128)");
  await pool.query("ALTER TABLE apex_sessions ADD COLUMN IF NOT EXISTS guac_connection_id varchar(128)");
  await pool.query("ALTER TABLE apex_machines ADD COLUMN IF NOT EXISTS container_name varchar(128) UNIQUE");
  await pool.query("ALTER TABLE apex_machines ADD COLUMN IF NOT EXISTS credential_ciphertext text");
  await pool.query("ALTER TABLE apex_machines ADD COLUMN IF NOT EXISTS provider_ref varchar(255)");
  await pool.query("ALTER TABLE apex_machines ADD COLUMN IF NOT EXISTS provider varchar(32) NOT NULL DEFAULT 'docker-kvm' CHECK (provider IN ('docker-kvm', 'aws-workspaces'))");
  await pool.query("CREATE TABLE IF NOT EXISTS apex_aws_identity_links (oidc_subject varchar(255) PRIMARY KEY REFERENCES apex_users(oidc_subject) ON DELETE CASCADE, directory_user_name varchar(64) NOT NULL UNIQUE, created_at timestamptz NOT NULL DEFAULT now())");
  await pool.query("CREATE TABLE IF NOT EXISTS apex_provisioning_jobs (id bigserial PRIMARY KEY, machine_id uuid NOT NULL UNIQUE REFERENCES apex_machines(id) ON DELETE CASCADE, status varchar(16) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','running','complete','failed')), attempts integer NOT NULL DEFAULT 0, last_error text, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now())");
  await pool.query("CREATE INDEX IF NOT EXISTS apex_provisioning_jobs_queue_idx ON apex_provisioning_jobs(status,created_at) WHERE status='pending'");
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
  .then(() => {
    server.listen(PORT, HOST, () => console.log("Apex Cloud session broker listening on " + HOST + ":" + PORT));
    const cleanupTimer = setInterval(() => reapExpiredSessions().catch((error) => console.warn("Session cleanup failed:", error.message)), 30000);
    cleanupTimer.unref();
  })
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
