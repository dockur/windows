# Windows Cloud dashboard

This directory contains the responsive control-center UI foundation for the Windows Cloud project.

## Preview

Open `index.html` in a modern browser, including Chrome on ChromeOS. It is a standalone, responsive HTML page with no build step or third-party dependencies.

## Chromebook access

For browser-based access to the actual Windows desktop from a Chromebook, follow [CHROMEBOOK-ACCESS.md](CHROMEBOOK-ACCESS.md). It uses the Windows container's browser viewer through a Cloudflare Tunnel protected by Cloudflare Access. No RDP client is required on the Chromebook.

## Install on Chromebook, tablet, or phone

The dashboard includes a web app manifest, app icon, and a small service worker so supported browsers can offer an install option. Serve it over HTTPS (or `localhost` during development), then use the browser menu's **Install app** / **Add to Home Screen** action. The layout supports portrait and landscape, touch-sized controls, and attached keyboard/mouse input. The service worker caches only the dashboard shell; `/api/` and `/broker/` responses (including account and session data) and remote desktop traffic are never cached. Machine controls still require a separately secured backend and are not enabled by installing the web app.

## Secure accounts and remote sessions

The deployment Compose stack now includes a private PostgreSQL database and an OIDC/JWT-validated session broker. Configure the OIDC public SPA client for Authorization Code + PKCE and set the matching issuer, API audience, JWKS URL, authorization endpoint, token endpoint, client ID, and exact redirect URI in `.env`. The browser signs in through the provider; access tokens remain in page memory. Machine records are provisioned by trusted host automation and are scoped to the verified OIDC subject. See [the broker setup and API contract](broker/README.md).

The broker does not expose Docker or a desktop port. It creates owner-scoped short-lived session records, but the streaming adapter is intentionally not enabled yet; no shared Windows desktop is exposed as a multi-user session. A real isolated VM per account and a verified streaming gateway are required before remote desktop sessions can go live.

## Current scope

- Responsive dashboard layout that adapts to Chromebook and mobile-sized screens.
- Windows version selector and CPU, RAM, and disk configuration preview.
- Requested default profile: 8 vCPU, 32 GB RAM, and 128 GB virtual disk.
- Optional Linux-host GPU overlay.
- Optional Cloudflare Tunnel overlay for protected browser access.
- Machine controls remain disabled until the backend is safely deployed and connected.

## Important boundaries

The dashboard is currently a UI preview. It does not provision cloud hardware, resize a running VM, or start/stop containers from the browser. The resource sliders are preview-only. Do not enable machine controls by wiring browser JavaScript directly to the Docker socket.

The Chromebook is the remote client, not the VM host. The cloud host must supply the real CPU, RAM, disk, KVM support, and optional GPU. See [the API and host setup guide](api/README.md) and [Chromebook access guide](CHROMEBOOK-ACCESS.md).
