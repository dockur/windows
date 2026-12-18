import crypto from "node:crypto";

const SECRET = process.env.STRIPE_SECRET_KEY || "";
const WEBHOOK_SECRET = process.env.STRIPE_WEBHOOK_SECRET || "";
const PRICE_ID = process.env.STRIPE_PRICE_ID || "";
const SUCCESS_URL = process.env.BILLING_SUCCESS_URL || "";
const CANCEL_URL = process.env.BILLING_CANCEL_URL || "";

export async function createSubscriptionCheckout(identity, account) {
  if (!SECRET || !PRICE_ID || !SUCCESS_URL || !CANCEL_URL) {
    const error = new Error("Subscription checkout is not configured");
    error.statusCode = 503;
    throw error;
  }
  if (account.is_owner) {
    const error = new Error("Owner accounts do not need a paid subscription");
    error.statusCode = 409;
    throw error;
  }
  const params = new URLSearchParams({
    mode: "subscription",
    "line_items[0][price]": PRICE_ID,
    "line_items[0][quantity]": "1",
    client_reference_id: identity.subject,
    "metadata[oidc_subject]": identity.subject,
    "subscription_data[metadata][oidc_subject]": identity.subject,
    success_url: SUCCESS_URL,
    cancel_url: CANCEL_URL
  });
  if (account.stripe_customer_id) params.set("customer", account.stripe_customer_id);
  else if (account.email) params.set("customer_email", account.email);
  const response = await fetch("https://api.stripe.com/v1/checkout/sessions", {
    method: "POST",
    headers: { authorization: "Bearer " + SECRET, "content-type": "application/x-www-form-urlencoded" },
    body: params,
    signal: AbortSignal.timeout(12000)
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data.url) throw new Error("Payment provider could not create checkout");
  return data.url;
}

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 256 * 1024) throw new Error("Webhook too large");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function validSignature(raw, header) {
  if (!WEBHOOK_SECRET || typeof header !== "string") return false;
  const parts = Object.fromEntries(header.split(",").map((part) => part.split("=", 2)));
  const timestamp = Number(parts.t);
  if (!Number.isInteger(timestamp) || Math.abs(Date.now() / 1000 - timestamp) > 300 || !parts.v1) return false;
  const expected = crypto.createHmac("sha256", WEBHOOK_SECRET).update(String(timestamp) + ".").update(raw).digest();
  try {
    const supplied = Buffer.from(parts.v1, "hex");
    return supplied.length === expected.length && crypto.timingSafeEqual(supplied, expected);
  } catch { return false; }
}

export async function handleStripeWebhook(req, pool, send) {
  let raw;
  try { raw = await readBody(req); } catch { send(413, { error: "Webhook body too large" }); return; }
  if (!validSignature(raw, req.headers["stripe-signature"])) {
    send(400, { error: "Invalid payment webhook signature" }); return;
  }
  let event;
  try { event = JSON.parse(raw.toString("utf8")); } catch { send(400, { error: "Invalid webhook JSON" }); return; }
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const inserted = await client.query(
      "INSERT INTO apex_billing_events (stripe_event_id, event_type) VALUES ($1, $2) ON CONFLICT DO NOTHING RETURNING stripe_event_id",
      [event.id, event.type]
    );
    if (!inserted.rowCount) {
      await client.query("COMMIT");
      send(200, { received: true, duplicate: true });
      return;
    }
    const object = event.data?.object || {};
    if (event.type === "checkout.session.completed" && object.mode === "subscription" && object.client_reference_id) {
      await client.query(
        "UPDATE apex_users SET stripe_customer_id = $2, stripe_subscription_id = $3, subscription_status = 'active', plan = 'paid' WHERE oidc_subject = $1 AND is_owner = false",
        [object.client_reference_id, object.customer || null, object.subscription || null]
      );
    } else if (event.type === "customer.subscription.updated" || event.type === "customer.subscription.deleted") {
      const status = event.type === "customer.subscription.deleted" ? "canceled" : String(object.status || "unknown");
      await client.query(
        "UPDATE apex_users SET subscription_status = $2, stripe_subscription_id = $3, plan = CASE WHEN $2 IN ('active','trialing') THEN 'paid' ELSE 'free' END WHERE stripe_customer_id = $1 AND is_owner = false",
        [object.customer, status, object.id || null]
      );
    }
    await client.query("COMMIT");
    send(200, { received: true });
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    console.error("Stripe webhook processing failed:", error.message);
    send(503, { error: "Webhook processing failed; payment provider should retry" });
  } finally { client.release(); }
}
