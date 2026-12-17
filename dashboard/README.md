# Windows Cloud dashboard

This directory contains the responsive control-center UI foundation for the Windows Cloud project.

## Preview

Open `index.html` in a modern browser, including Chrome on ChromeOS. It is a standalone, responsive HTML page with no build step or third-party dependencies.

## Chromebook access

For browser-based access to the actual Windows desktop from a Chromebook, follow [CHROMEBOOK-ACCESS.md](CHROMEBOOK-ACCESS.md). It uses the Windows container's browser viewer through a Cloudflare Tunnel protected by Cloudflare Access. No RDP client is required on the Chromebook.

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
