# Chromebook and browser access

This project can be accessed from a Chromebook using Chrome. The Chromebook is the **client**; the Windows VM and its CPU/RAM/storage/GPU run on a separate Linux cloud server with KVM.

## What you need

- A Linux cloud server that passes `bash check-host.sh` and has enough real hardware for the selected VM profile.
- Docker Engine and Docker Compose on that server.
- A Cloudflare account and a domain managed by Cloudflare.
- A Cloudflare Tunnel token stored only on the Linux server.
- A Cloudflare Access policy that requires your identity to sign in. Prefer an allow-list of your email address and enable MFA.

## 1. Create and protect the Cloudflare hostname

1. In Cloudflare Zero Trust, create a remotely-managed Tunnel and copy its tunnel token.
2. Before sharing the hostname, create a **Cloudflare Access self-hosted application** for the hostname you plan to use (for example, `windows.example.com`).
3. Add an allow policy limited to your own email address (or a small trusted group). Enable MFA or your identity provider's strongest available sign-in protection.
4. In the Tunnel's Public Hostname / Published Application route, set:
   - Hostname: the hostname covered by the Access application.
   - Service: `http://windows:8006`
   The service name `windows` is the Windows container on the Compose network. Do not route the public hostname to the management API or Docker socket.
5. Do not create public routes for ports 3389 or 8787. Do not open those ports in the server firewall.

Cloudflare Tunnel makes an outbound connection from the server, so you do not need to expose an inbound port on the cloud server. Cloudflare Access is essential: a tunnel hostname without an Access application/policy can make the desktop viewer reachable by anyone who knows or discovers the URL.

## 2. Start the stack

On the Linux cloud server, create `.env` from `.env.example`, set a unique `DASHBOARD_API_TOKEN`, set the correct `DOCKER_GID`, and add:

```dotenv
CLOUDFLARE_TUNNEL_TOKEN=paste-your-secret-tunnel-token-here
```

Never commit `.env` or share the tunnel token. Then start the VM and tunnel:

```sh
docker compose -f compose.yml -f compose.cloudflare.yml up -d --build
```

If you also have a compatible Linux render device and intentionally want to try the optional GPU path, include `-f compose.gpu.yml`. GPU support depends on the cloud host and is not created by the tunnel or by the Chromebook.

## 3. Connect from a Chromebook

1. Open ChromeOS and connect to the internet.
2. Visit your protected hostname, such as `https://windows.example.com`.
3. Complete the Cloudflare Access sign-in and MFA check.
4. The Windows web viewer should load in the browser. Use the Chromebook keyboard and trackpad to interact with the Windows desktop.

The web viewer is the compatibility path for Chromebooks; you do not need to install the Windows RDP client. The viewer is served by the Windows container on port 8006.

## Security and performance notes

- Keep the Access policy enabled. The web viewer is a remote-control surface for the entire Windows VM.
- Keep the API (8787) and RDP (3389) private. The default Compose file binds them to localhost; do not change that to `0.0.0.0`.
- Use a unique Windows account password and keep Windows updated.
- A Chromebook's own CPU/GPU/RAM do not become the VM's resources. Performance depends on the Linux cloud server, its network connection, and browser decoding.
- The default profile requests 8 vCPU, 32 GB RAM, and 128 GB disk. Those resources must actually be available on the server; this repository does not provision or pay for a cloud server.
- Cloudflare Tunnel/Access requires account setup and a domain for a stable custom hostname. The tunnel overlay alone does not create the account, hostname, or Access policy.
