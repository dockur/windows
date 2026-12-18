# Apex Cloud Windows provisioning worker

This worker consumes trusted provisioning jobs from PostgreSQL and creates one isolated Windows VM container and one persistent Docker volume per machine account. It is an early single-host cloud compute adapter, not an elastic multi-region cloud scheduler.

## Enable only on a Linux cloud host

The host must provide KVM (`/dev/kvm`), TUN (`/dev/net/tun`), Docker Engine, enough available CPU/RAM/disk for every guest, and a private network. A Chromebook is a client, not the VM host. Each default guest is configured for 2 vCPU, 8 GiB guest RAM, and a 64 GiB virtual disk; the container memory cap reserves an additional 2 GiB for the QEMU host process. First boot can take up to 20 minutes while Windows installs.

Generate a separate encryption key and keep it in the host's secret manager:

```sh
openssl rand -base64 32
```

Set `MACHINE_CREDENTIAL_KEY` in the private `.env` to that value. Generate a second key for Guacamole JSON authentication with `openssl rand -hex 16` and set it as `GUACAMOLE_JSON_SECRET`. Do not commit either key or paste it into GitHub. Also set `BROKER_DB_PASSWORD`, `DOCKER_GID`, and the OIDC variables required by the broker. Then run:

```sh
docker compose -f compose.yml -f compose.apex-cloud.yml up -d --build
```

The worker creates a separate private Docker bridge network for every Windows VM. Only that VM, the trusted provisioning worker, and the private Guacamole daemon join its network. Windows guests receive no public host ports and cannot directly reach another user's guest network; outbound traffic remains available for Windows setup. The worker uses the Docker socket, which is effectively host-administrator access; run it only as trusted backend infrastructure on a dedicated host. Never publish the worker or Docker socket.

## API

After the broker migration has created the queue tables, authenticated users can call `POST /broker/v1/machines` with an optional display name. The broker enforces the account's machine quota and inserts a provisioning job. `GET /broker/v1/machines` reports `provisioning`, `ready`, or `error`. A machine becomes `ready` only after the worker starts its dedicated guest and can reach its private RDP port.

The worker uses the official `dockurr/windows` container image as a KVM-backed guest wrapper. It creates a unique container and persistent volume for every machine, applies CPU/RAM limits, and tags resources with a machine ID and a one-way owner identifier. Credentials are generated randomly and encrypted at rest with AES-256-GCM. The broker and worker must use the same `MACHINE_CREDENTIAL_KEY`; the broker and Guacamole must share `GUACAMOLE_JSON_SECRET`.

## Current limits

This adapter requires a separately provisioned Linux host with KVM and is not yet a production cloud fleet. It does not autoscale hosts, provide GPU passthrough, guarantee Windows licensing, or autoscale across multiple cloud hosts. Do not set a machine to ready manually. The RDP port is private to `apex-desktops`; the private Guacamole gateway must be running and the matching secrets must be configured before a user can connect. Back up named volumes and PostgreSQL, monitor host capacity, enforce provider spend limits, and complete an independent security review before public launch.
