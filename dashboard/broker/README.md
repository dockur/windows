# Apex Cloud session broker

This service is the first multi-user control-plane boundary. It has no Docker socket, no host-admin permissions, and no public host port. It validates OIDC JWT access tokens, scopes machine queries and session creation to the authenticated subject, stores short-lived hashed session credentials, and records audit events.

## Required configuration

Set these values in the private deployment environment:

- `OIDC_ISSUER`: exact issuer URL in the access token's `iss` claim.
- `OIDC_AUDIENCE`: API audience expected in the token.
- `OIDC_JWKS_URL`: trusted HTTPS JSON Web Key Set URL for that issuer.
- `BROKER_DATABASE_URL`: PostgreSQL connection string.
- `SESSION_TTL_SECONDS`: optional; clamped to 60–900 seconds (default 300).

Use an OIDC provider that issues signed access tokens for this API. Register the dashboard as a public SPA client with Authorization Code + PKCE (S256), no embedded client secret, and the exact dashboard callback URI. Configure the provider's allowed signing algorithm as RS256 or ES256 and ensure the access token audience matches `OIDC_AUDIENCE`. The issuer, JWKS, authorization, and token endpoints must use HTTPS. Never accept ID tokens as API access tokens unless the provider explicitly defines them for this API audience. The browser keeps the access token in page memory only; a reload requires signing in again.

## Routes

All routes except `GET /health` require a valid bearer access token.

- `GET /v1/me`: current account.
- `GET /v1/machines`: only machines owned by the current OIDC subject.
- `POST /v1/sessions` with `{"machineId":"..." }`: create a short-lived pending session only for an owned, ready machine.
- `GET /v1/sessions/:id`: inspect an owned session.
- `DELETE /v1/sessions/:id`: revoke an owned session.

The session credential is returned once and only its SHA-256 hash is stored. Credentials are never logged or returned by the session status route. The database enforces that a session's owner must also own its machine.

## Free, paid, and owner accounts

New accounts start on the **free** plan (one assigned machine). The **paid** plan allows up to three assigned machines. The service operator's verified account can be marked as **owner**, which bypasses account-level machine quotas. This is an account entitlement only: it does not create unlimited physical CPU, RAM, GPU, storage, or provider capacity.

The broker adds the plan and billing columns safely at startup for existing PostgreSQL volumes. Set `OWNER_OIDC_SUB` to the exact, stable `sub` claim from the service owner's trusted OIDC access token. On broker startup it pre-creates that account row and marks it as owner; when that same subject completes its first secure sign-in, `/v1/me` reports the owner entitlement. The bootstrap refuses to replace a different existing owner. Do not use an email address or a value supplied by a browser. Trusted operators can change a plan or grant owner status with:

```sh
docker compose exec broker-db psql -U apex -d apex -f /opt/apex/manage-account.sql
```

Run this only through private operator access. Enter the exact OIDC `sub` value, choose `free` or `paid`, and set owner status to `true` only for the service owner's verified account. The provisioning helper enforces the free/paid machine limits. Paid subscriptions use Stripe Checkout. Configure `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `STRIPE_PRICE_ID` (a recurring Stripe Price), `BILLING_SUCCESS_URL`, and `BILLING_CANCEL_URL`. Register `POST https://YOUR-DASHBOARD-HOST/billing/webhook` in Stripe for `checkout.session.completed`, `customer.subscription.updated`, and `customer.subscription.deleted`. Stripe signatures are verified with a five-minute timestamp tolerance; event IDs are stored to prevent duplicate processing. Authenticated users start checkout with `POST /broker/v1/billing/checkout`; the API returns a hosted `checkoutUrl`. Paid status is granted only by a verified Stripe webhook, and canceled or non-active subscriptions fall back to free. Configure and test the Stripe account and webhook in test mode before enabling live keys. Never grant paid status based on a browser request.

## Remote streaming status

The dashboard includes a browser PKCE sign-in flow and owner-scoped machine list. Owner bootstrap and Stripe billing are implemented in the broker, but remain inactive until the corresponding private environment variables and provider dashboard settings are configured. The remote input client is in `../remote-input.js` and `../remote-session.js`; see [device client guide](../REMOTE-CLIENTS.md). The broker intentionally returns `adapter-not-configured` for new sessions. The `POST /v1/sessions/:id/stream` route returns 503 until a real streaming adapter validates the short-lived credential and enforces session ownership. Do not point this at the current shared Windows container: that container is not an isolated per-user machine. The existing browser viewer is still a single-machine preview.

## Provisioning and security

Machine rows must be created by trusted host automation after a dedicated VM and storage volume have been allocated for the exact OIDC subject. For a controlled development seed, run `docker compose exec broker-db psql -U apex -d apex -f /opt/apex/provision-machine.sql`; the helper prompts for the exact OIDC `sub` claim and creates the machine in `provisioning` state. Do not mark it `ready` until the VM is isolated and a tested stream adapter is attached. Never add a public endpoint that accepts Docker options, container names, host paths, images, or arbitrary commands. Keep the database private, require TLS to the public reverse proxy, and use provider MFA. Back up the database and audit log.

This broker is a foundation, not a claim of production-ready hosting. Before public launch, add a tested streaming gateway, provisioning worker, quotas, billing/abuse controls, account recovery, alerting, database backups, and an independent security review.
