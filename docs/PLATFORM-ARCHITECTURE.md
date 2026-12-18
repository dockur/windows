# Apex Cloud multi-device platform architecture

## Product direction

Apex Cloud is a shared cloud-PC platform with multiple clients, not separate cloud-PC products. The web client is the first-class experience and reference implementation. Chromebook, tablets, Google/Android, and an Xbox-facing client should connect to the same account, machine inventory, API, and remote-session service.

Keyboard and mouse are the required input model for desktop-style use. Controller support is out of scope unless explicitly added later. Tablets also need touch-first controls and layouts.

## High-level architecture

```text
Web / Chromebook / tablet / PWA / Google / Xbox-facing clients
                              |
                    Shared Apex Cloud API
                              |
                    Identity + session broker
                              |
                  Machine lifecycle service
                              |
                VM host(s) + persistent storage
                              |
                Remote desktop / game streaming
```

- **Clients:** Responsive web app first. A PWA can provide installable Chromebook and supported mobile/tablet experiences. A Google Play package can be considered after the web client and authentication flows are stable. An Xbox client must be validated against platform policies and supported app/input capabilities before choosing a packaging route.
- **Shared API:** One authenticated API for accounts, machine inventory, machine actions, configuration, and session creation. Client apps must not talk directly to Docker or VM hosts.
- **Session broker:** Authenticates the user, checks machine access, and issues short-lived session credentials or a protected connection URL.
- **Compute:** Linux VM hosts provide actual CPU, RAM, storage, virtualization, and optional GPU. Requested VM profiles are not guarantees; capacity checks and host scheduling must enforce available resources.
- **Streaming:** Keep remote desktop/game streaming behind a replaceable adapter. The existing Windows browser viewer can be the initial compatibility path. Guacamole may be evaluated as another adapter, but should not become a permanent dependency until its database initialization, Windows connection provisioning, input behavior, and performance are verified.

## Device requirements

- **Chromebook/web:** Chrome browser access, responsive layout, keyboard input, trackpad/mouse input, reconnect handling, and no requirement to install a Windows client.
- **Tablets:** Responsive portrait and landscape layouts; touch-sized controls, menus, and dialogs; pinch/fit behavior where supported by the stream; on-screen touch input where appropriate; and support for an attached physical keyboard and mouse. The remote session should adapt to screen size and orientation without changing the underlying VM.
- **Google client:** Reuse the same web UI and API. Prefer a PWA as the first installable deliverable; only add a native/package wrapper when a concrete Google distribution target requires it.
- **Xbox-facing client:** Keyboard and mouse only. A browser client mode is present (`?client=xbox`); validate console browser restrictions and real keyboard/mouse event delivery before committing to a native Xbox app. Do not design a controller-only interface.
- **All clients:** Same identity, permissions, machine state, and session lifecycle. Device-specific code belongs in the client, not in separate VM backends.

## Security boundaries

- Never expose the Docker socket, VM management API, RDP port, or host administration interface to the public internet.
- Clients authenticate to the public API over HTTPS. Use short-lived, scoped session credentials; do not embed long-lived host/API secrets in a client app.
- A session broker validates user ownership and machine access before opening a stream.
- Remote desktop endpoints must be protected by identity-aware access controls. A hard-to-guess URL is not authentication.
- Keep host management on a private network and audit machine start/stop/restart and session creation.

## Delivery milestones

1. **Architecture and safety baseline:** Preserve a safe development branch, document the shared-platform design, and identify current backend gaps.
2. **Web client foundation:** The responsive dashboard now includes a PWA shell, tablet touch layouts, browser OIDC Authorization Code + PKCE sign-in, owner-scoped machine lists, and safe public routing. Verify install/update on real ChromeOS and tablet devices.
3. **Session broker and streaming adapter:** A private PostgreSQL-backed broker now validates OIDC JWTs, scopes machine/session records to the authenticated subject, stores hashed short-lived session credentials, and audits create/revoke events. A real per-user VM provisioning worker and authenticated streaming adapter are still required before a session can show a desktop.
4. **PWA / Google packaging:** Validate install/update behavior and the intended Google distribution target, including tablet layouts. A native Google Play wrapper remains a later decision, not part of the web PWA.
5. **Xbox feasibility and client:** Test the supported console route and keyboard/mouse input before implementing an Xbox-specific package.
6. **Production hosting:** Deploy to a real Linux host/provider with verified KVM, storage, network capacity, and optional GPU; add monitoring, backups, and recovery.

## Current repository gaps to resolve

- The legacy Docker-socket management API still targets one fixed Windows container and is not proxied through the public dashboard; it must remain loopback-only.
- The session broker and account-scoped database are implemented, but trusted per-user VM provisioning and host scheduling are not.
- The streaming adapter is not installed; broker stream handoff intentionally returns 503 rather than exposing the shared Windows viewer.
- Tablet input bridge and touch keyboard modules are implemented, but require a real streaming data channel and device testing.
- Xbox browser keyboard/mouse mode is implemented as a client layout, not a native Xbox app; console compatibility must be validated on hardware.
- The Codespaces compose file requests resources from the Codespaces environment; it does not guarantee 8 vCPU, 32 GB RAM, KVM, persistent production storage, or GPU access.
- The Guacamole setup must be treated as experimental until its PostgreSQL schema initialization and Windows connection provisioning are verified.
- The production Compose stack and Codespaces stack differ; production deployment must be tested on a supported Linux VM host.

## Out of scope for the first pass

- Controller-first interaction.
- Separate cloud compute backends for each app.
- Promising dedicated GPU or fixed VM capacity before a provider/host has been provisioned and tested.
- Publicly exposing Docker, RDP, or the management API.
