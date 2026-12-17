# Windows Cloud dashboard

This directory contains the first UI foundation for the Windows Cloud control center.

## Preview

Open `index.html` in a browser. It is a standalone, responsive HTML page with no build step or third-party dependencies.

## Current scope

- Modern responsive dashboard layout.
- Windows version selector and CPU, RAM, and disk configuration preview.
- Explicitly disabled machine controls until a secure management API exists.

## Important safety boundary

The dashboard is currently a UI preview. It does not start or stop containers, connect to QEMU, expose a remote desktop, or persist settings. Do not enable machine-control buttons by wiring browser JavaScript directly to the Docker socket.

## Planned architecture

1. Keep the existing Windows/QEMU container as the VM runtime.
2. Add an authenticated management service on the host that validates allowed actions and configuration.
3. Have the dashboard call that service over an authenticated, same-origin API.
4. Keep Docker socket access private to the management service; never expose it to the browser or public network.
5. Add a separate deployment profile for cloud hosting, with TLS, user authentication, per-user VM isolation, resource quotas, and private remote desktop access.

Local Docker and cloud-hosted deployments should share the same VM configuration model while using deployment-specific networking and access controls.
