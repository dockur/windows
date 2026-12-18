# Apex Cloud device clients

All clients use the same account, machine ownership, session broker, and eventual stream gateway. Device-specific input is handled at the client edge; it does not create a separate VM backend.

## Chromebook

Use Chrome and install the dashboard PWA from the browser menu. Physical keyboard and trackpad/mouse events are forwarded by the remote input bridge when a streaming adapter is mounted. The Chromebook is a client only; compute runs on the cloud host.

## Tablets

Use the dashboard in portrait or landscape. The remote session module provides:
- Tap-to-click and one-finger pointer movement.
- Two-finger scrolling.
- Left, right, and middle click buttons.
- A touch-sized on-screen QWERTY keyboard.
- Full-screen mode and orientation-aware viewport sizing.

The bridge emits normalized pointer coordinates, key down/up events, scroll events, text events, and viewport resize messages. A streaming adapter must translate these messages to the remote desktop protocol. The controls are client-side ready but cannot control a Windows desktop until that adapter is connected.

## Xbox One browser client

Open the dashboard in the supported Xbox browser and add `?client=xbox` to the dashboard URL. The remote-session component switches to a keyboard-and-mouse layout and hides tablet-only touch controls. Connect a physical USB/Bluetooth keyboard and mouse supported by the console/browser.

This is a browser client mode, not a native Xbox app. Console browser restrictions, keyboard/mouse event delivery, fullscreen behavior, and stream decoding must be tested on a real Xbox One before promising compatibility or packaging a native app. Controller-first controls are intentionally not part of this client.

## Streaming adapter contract

A future adapter mounts a video/canvas surface with `ApexRemoteSession.mount(container, { surface, sendInput })`. The `sendInput` callback must send the emitted event objects over an authenticated, per-session data channel. The adapter must validate the broker-issued session credential server-side, enforce owner/session expiry/revocation, bind only to that user's VM, and never expose host addresses or long-lived credentials to the browser.

No adapter is enabled in this branch yet. The broker explicitly refuses stream handoff until one is installed; the raw shared Windows viewer remains private.
