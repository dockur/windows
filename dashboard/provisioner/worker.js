import http from "node:http";
import crypto from "node:crypto";
import net from "node:net";
import pg from "pg";

const { Pool } = pg;
const DATABASE_URL = process.env.DATABASE_URL || "";
const SOCKET = process.env.DOCKER_SOCKET || "/var/run/docker.sock";
const GUACD_CONTAINER = process.env.GUACD_CONTAINER || "apex-guacd";
const PROVISIONER_CONTAINER = process.env.PROVISIONER_CONTAINER || "apex-cloud-provisioner";
const IMAGE = process.env.WINDOWS_IMAGE || "dockurr/windows:latest";
const CPU_CORES = Math.min(Math.max(Number(process.env.WINDOWS_CPU_CORES || 2), 1), 16);
const RAM_GB = Math.min(Math.max(Number(process.env.WINDOWS_RAM_GB || 8), 4), 64);
const DISK_GB = Math.min(Math.max(Number(process.env.WINDOWS_DISK_GB || 64), 48), 512);
const KEY = Buffer.from(process.env.MACHINE_CREDENTIAL_KEY || "", "base64");
const POLL_MS = Math.min(Math.max(Number(process.env.PROVISIONER_POLL_MS || 5000), 1000), 30000);
const pool = new Pool({ connectionString: DATABASE_URL, max: 4, connectionTimeoutMillis: 5000 });

if (!DATABASE_URL) throw new Error("DATABASE_URL is required");
if (KEY.length !== 32) throw new Error("MACHINE_CREDENTIAL_KEY must be a base64-encoded 32-byte key");

function encrypt(value) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", KEY, iv);
  const ciphertext = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return [iv, cipher.getAuthTag(), ciphertext].map((part) => part.toString("base64url")).join(".");
}

function randomPassword() {
  return crypto.randomBytes(30).toString("base64url") + "aA9!";
}

function docker(path, method = "GET", body, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const req = http.request({
      socketPath: SOCKET, path: "/v1.43" + path, method, timeout: timeoutMs,
      headers: payload ? { "content-type": "application/json", "content-length": payload.length } : {}
    }, (res) => {
      let raw = "";
      res.setEncoding("utf8");
      res.on("data", (chunk) => { raw += chunk; });
      res.on("end", () => {
        let data = null;
        try { data = raw ? JSON.parse(raw) : null; } catch { data = raw; }
        if (res.statusCode < 200 || res.statusCode >= 300) {
          const error = new Error(data?.message || String(data || "Docker API error"));
          error.statusCode = res.statusCode;
          reject(error);
          return;
        }
        resolve(data);
      });
    });
    req.on("timeout", () => req.destroy(new Error("Docker API request timed out")));
    req.on("error", reject);
    if (payload) req.write(payload);
    req.end();
  });
}

function waitForPort(host, port, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    let timer;
    const attempt = () => {
      if (Date.now() >= deadline) { reject(new Error("Windows RDP endpoint did not become ready before timeout")); return; }
      const socket = net.createConnection({ host, port });
      socket.setTimeout(2000);
      socket.once("connect", () => { socket.destroy(); resolve(); });
      socket.once("error", () => { socket.destroy(); timer = setTimeout(attempt, 5000); });
      socket.once("timeout", () => { socket.destroy(); timer = setTimeout(attempt, 5000); });
    };
    attempt();
  });
}

async function provision(job) {
  const machine = job.machine;
  const suffix = machine.id.replace(/-/g, "");
  const containerName = "apex-windows-" + suffix;
  const volumeName = "apex-machine-" + suffix;
  const password = randomPassword();
  const networkName = "apex-machine-net-" + suffix;
  const slash = IMAGE.lastIndexOf("/");
  const colon = IMAGE.lastIndexOf(":");
  const imageName = colon > slash ? IMAGE.slice(0, colon) : IMAGE;
  const imageTag = colon > slash ? IMAGE.slice(colon + 1) : "latest";
  await docker("/images/create?fromImage=" + encodeURIComponent(imageName) + "&tag=" + encodeURIComponent(imageTag), "POST", undefined, 20 * 60 * 1000);

  const network = await docker("/networks/create", "POST", {
    Name: networkName,
    Driver: "bridge",
    Internal: false,
    Attachable: true,
    Labels: { "apex-cloud.managed": "true", "apex-cloud.machine-id": machine.id, "apex-cloud.owner": crypto.createHash("sha256").update(machine.owner_subject).digest("hex") }
  });
  await docker("/networks/" + network.Id + "/connect", "POST", { Container: GUACD_CONTAINER });
  await docker("/networks/" + network.Id + "/connect", "POST", { Container: PROVISIONER_CONTAINER });

  await docker("/volumes/create", "POST", { Name: volumeName, Labels: { "apex-cloud.machine-id": machine.id, "apex-cloud.owner": crypto.createHash("sha256").update(machine.owner_subject).digest("hex") } }).catch((error) => {
    if (error.statusCode !== 409) throw error;
  });

  const config = {
    Image: IMAGE,
    Env: [
      "VERSION=11",
      "USERNAME=ApexUser",
      "PASSWORD=" + password,
      "CPU_CORES=" + CPU_CORES,
      "RAM_SIZE=" + RAM_GB + "G",
      "DISK_SIZE=" + DISK_GB + "G",
      "AUDIO=Y"
    ],
    Labels: {
      "apex-cloud.managed": "true",
      "apex-cloud.machine-id": machine.id,
      "apex-cloud.owner": crypto.createHash("sha256").update(machine.owner_subject).digest("hex")
    },
    HostConfig: {
      Binds: [volumeName + ":/storage"],
      Devices: [
        { PathOnHost: "/dev/kvm", PathInContainer: "/dev/kvm", CgroupPermissions: "rwm" },
        { PathOnHost: "/dev/net/tun", PathInContainer: "/dev/net/tun", CgroupPermissions: "rwm" }
      ],
      CapAdd: ["NET_ADMIN"],
      NanoCpus: CPU_CORES * 1000000000,
      Memory: (RAM_GB + 2) * 1024 * 1024 * 1024,
      RestartPolicy: { Name: "unless-stopped" },
      SecurityOpt: ["no-new-privileges:true"]
    },
    NetworkingConfig: { EndpointsConfig: { [networkName]: {} } }
  };

  const created = await docker("/containers/create?name=" + encodeURIComponent(containerName), "POST", config);
  await pool.query(
    "UPDATE apex_machines SET container_name=$2, credential_ciphertext=$3, provider_ref=$4 WHERE id=$1",
    [machine.id, containerName, encrypt(password), created.Id]
  );
  await docker("/containers/" + created.Id + "/start", "POST");
  const inspect = await docker("/containers/" + created.Id + "/json");
  const address = inspect.NetworkSettings?.Networks?.[networkName]?.IPAddress;
  if (!address) throw new Error("Windows VM did not receive a private desktop-network address");

  // First boot includes unattended Windows installation. Never expose RDP publicly.
  await waitForPort(address, 3389, 20 * 60 * 1000);
  await pool.query("UPDATE apex_machines SET status='ready' WHERE id=$1 AND status='provisioning'", [machine.id]);
  await pool.query("UPDATE apex_provisioning_jobs SET status='complete', updated_at=now(), last_error=NULL WHERE id=$1", [job.id]);
  await pool.query(
    "INSERT INTO apex_audit_events (actor_subject,event_type,resource_id,metadata) VALUES ($1,'machine.provisioned',$2,$3::jsonb)",
    [machine.owner_subject, machine.id, JSON.stringify({ provider: "docker-kvm", container: containerName })]
  );
}

async function claimJob() {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await client.query(
      "SELECT j.id AS job_id,j.machine_id,m.owner_subject,m.name FROM apex_provisioning_jobs j JOIN apex_machines m ON m.id=j.machine_id WHERE j.status='pending' AND m.provider='docker-kvm' AND m.deleted_at IS NULL ORDER BY j.created_at LIMIT 1 FOR UPDATE OF j SKIP LOCKED"
    );
    if (!result.rowCount) { await client.query("COMMIT"); return null; }
    const row = result.rows[0];
    await client.query("UPDATE apex_provisioning_jobs SET status='running',attempts=attempts+1,updated_at=now() WHERE id=$1", [row.job_id]);
    await client.query("COMMIT");
    return { id: row.job_id, machine: { id: row.machine_id, owner_subject: row.owner_subject, name: row.name } };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

async function cleanupMachine(machineId) {
  const suffix = machineId.replace(/-/g, "");
  const networkName = "apex-machine-net-" + suffix;
  await docker("/containers/apex-windows-" + suffix + "?force=true&v=true", "DELETE").catch(() => {});
  await docker("/volumes/apex-machine-" + suffix, "DELETE").catch(() => {});
  try {
    const network = await docker("/networks/" + encodeURIComponent(networkName));
    await docker("/networks/" + network.Id + "/disconnect", "POST", { Container: GUACD_CONTAINER, Force: true }).catch(() => {});
    await docker("/networks/" + network.Id + "/disconnect", "POST", { Container: PROVISIONER_CONTAINER, Force: true }).catch(() => {});
    await docker("/networks/" + network.Id, "DELETE").catch(() => {});
  } catch {}
  await pool.query("UPDATE apex_machines SET container_name=NULL,credential_ciphertext=NULL,provider_ref=NULL WHERE id=$1", [machineId]).catch(() => {});
}

async function run() {
  console.log("Apex Cloud provisioning worker ready; image=" + IMAGE);
  while (true) {
    const job = await claimJob();
    if (!job) {
      await new Promise((resolve) => setTimeout(resolve, POLL_MS));
      continue;
    }
    try {
      await provision(job);
      console.log("Provisioned machine " + job.machine.id);
    } catch (error) {
      console.error("Provisioning failed for " + job.machine.id + ": " + error.message);
      await cleanupMachine(job.machine.id);
      await pool.query("UPDATE apex_machines SET status='error' WHERE id=$1", [job.machine.id]).catch(() => {});
      await pool.query("UPDATE apex_provisioning_jobs SET status='failed',last_error=$2,updated_at=now() WHERE id=$1", [job.id, error.message.slice(0, 1000)]).catch(() => {});
    }
  }
}

run().catch((error) => {
  console.error("Provisioner failed to start:", error.message);
  process.exit(1);
});
