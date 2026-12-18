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
- `POST /v1/machines` with an optional `name`: enqueue a dedicated Windows VM for the current account. The broker locks the account row and enforces its free/paid/owner machine quota before creating the job.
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

## AWS WorkSpaces provider

The optional `aws-workspaces` Compose profile adds a separate AWS WorkSpaces queue worker. It uses the same broker-created machine records and plan/ownership checks, but only processes records whose provider is `aws-workspaces`. Set `APEX_MACHINE_PROVIDER=aws-workspaces` and configure the required AWS environment variables only after completing the directory, bundle, IAM role, verified identity mappings, and budget setup described in [the AWS provider guide](../workspaces/README.md).

The operator must insert a verified mapping into `apex_aws_identity_links` for each account and existing AWS directory username. The worker refuses to guess or auto-create directory identities. AWS sessions use AWS WorkSpaces DCV Web Access; the broker returns the configured organization sign-in URL only after checking ownership and the short-lived Apex session credential. Users authenticate separately with their WorkSpaces directory credentials. This is an AWS browser-client handoff, not a Guacamole tunnel or an embedded Apex stream. A stopped WorkSpace is started on connect; session revocation attempts to stop it.

## Remote streaming status

The dashboard includes a browser PKCE sign-in flow and owner-scoped machine list. When the `compose.apex-cloud.yml` profile is enabled, the broker can create a short-lived Apache Guacamole JSON-auth grant for the exact machine owned by the authenticated subject. The grant is limited to that user's RDP connection, and the browser connects through the dashboard's same-origin WebSocket proxy. The client uses Apache Guacamole's JavaScript API for display, mouse, keyboard, touchpad gestures, and an on-screen keyboard. Xbox mode keeps the keyboard/mouse client and hides touch controls. Session revoke and expiry cleanup attempt to terminate the matching Guacamole active connection.

The gateway is not active until the private `MACHINE_CREDENTIAL_KEY` and `GUACAMOLE_JSON_SECRET` values are configured and the Guacamole/guacd containers are running. Never expose Guacamole, guacd, or RDP directly to the public internet; only publish the dashboard behind TLS and Cloudflare Access.

## Provisioning and security

The optional `compose.apex-cloud.yml` profile adds a trusted provisioning worker. It consumes broker-created jobs and creates a separate KVM-backed Windows guest container and persistent volume per machine on a Linux cloud host. The worker alone has Docker socket access; it is not exposed publicly. Each guest is placed on a separate bridge network, with only the worker and guacd attached to that guest network; guacd itself is isolated on a private control network. Machine credentials are generated randomly and encrypted at rest. The broker and worker must share the private `MACHINE_CREDENTIAL_KEY` value. The broker and Guacamole must also share `GUACAMOLE_JSON_SECRET` (32 hex characters); generate it with `openssl rand -hex 16`. For a controlled development seed, run `docker compose exec broker-db psql -U apex -d apex -f /opt/apex/provision-machine.sql`; the helper prompts for the exact OIDC `sub` claim and creates the machine in `provisioning` state. Do not mark it `ready` until the VM is isolated and the Guacamole gateway is reachable on the private network. Never add a public endpoint that accepts Docker options, container names, host paths, images, or arbitrary commands. Keep the database private, require TLS to the public reverse proxy, and use provider MFA. Back up the database and audit log.

The provisioning profile is an early single-host compute adapter, not a production fleet. A cloud host with KVM, Docker, adequate capacity, Windows licensing, and spend controls is still required. Browser streaming is implemented through Apache Guacamole when the optional gateway and secrets are configured, but it has not been deployed or end-to-end tested on a real cloud host. Before public launch, add that gateway, autoscaling/multi-host scheduling, quotas, billing/abuse controls, account recovery, alerting, database backups, and an independent security review.
