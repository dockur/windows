# Dashboard management API

The API is a deliberately small control plane for the existing `windows` container.

## Local setup

1. Use a Linux host with Docker Engine and KVM support. The Windows VM container requires access to `/dev/kvm`; Docker Desktop on many non-Linux hosts cannot provide it.
2. Copy `.env.example` to `.env`.
3. Generate a unique secret with `openssl rand -hex 32` and put it in `DASHBOARD_API_TOKEN`.
4. On Linux, run `stat -c '%g' /var/run/docker.sock` and put the numeric result in `DOCKER_GID`. This lets the unprivileged API process access the Docker socket through its supplementary group.
5. Start the stack with `docker compose up -d --build`.
6. The API is bound to `127.0.0.1:8787` on the host. The Windows web viewer (8006) and RDP (3389) ports are also bound to localhost by default.

Do not commit `.env`; it is ignored by Git.

## API

Send `Authorization: Bearer <DASHBOARD_API_TOKEN>` with every endpoint except the health check.

- `GET /api/health` — process health only; does not disclose Docker state.
- `GET /api/status` — state and best-effort CPU/memory statistics for the one configured Windows container.
- `POST /api/actions` with JSON `{"action":"start"}`, `{"action":"stop"}`, or `{"action":"restart"}`.

The container name is fixed by `WINDOWS_CONTAINER_NAME` (default: `windows`). The API does not accept arbitrary Docker paths, container IDs, commands, images, or volume mounts.

## Security notes

- The Docker socket is a highly privileged interface. It is mounted only into this backend, never into the dashboard/browser. The API process runs as the unprivileged `node` user with only the Docker socket's supplementary group.
- A read-only bind mount does **not** make Docker API operations read-only. Access to the Docker socket is effectively host-administrator access; keep this API for a trusted local host only.
- The API, Windows web viewer, and RDP host ports are loopback-only by default. Do not change them to public bind addresses. For remote cloud access, use a VPN or a hardened HTTPS gateway rather than exposing RDP or the raw management API.
- The bearer secret is supplied at runtime through `.env`; never commit a real secret.
- For cloud access, use a separate hardened control-plane design with user identity, HTTPS, session/CSRF protection, rate limiting, audit logs, per-user isolation, and an authorization layer that restricts Docker operations before enabling remote control. Do not simply publish this socket-backed API to the internet.
- The dashboard frontend is not yet wired to this API; that integration is the next UI step.
