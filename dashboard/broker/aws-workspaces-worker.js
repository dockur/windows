import pg from "pg";
import { createWorkSpacesProvider } from "./workspaces-provider.js";

const { Pool } = pg;
const DATABASE_URL = process.env.DATABASE_URL || "";
const POLL_MS = Math.min(Math.max(Number(process.env.AWS_WORKSPACES_POLL_MS || 15000), 5000), 60000);
const pool = new Pool({ connectionString: DATABASE_URL, max: 3, connectionTimeoutMillis: 5000 });
if (!DATABASE_URL) throw new Error("DATABASE_URL is required");
if (process.env.AWS_WORKSPACES_ENABLED !== "true") throw new Error("AWS_WORKSPACES_ENABLED=true is required");
const provider = createWorkSpacesProvider({ env: process.env });

async function claimJob() {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await client.query(
      "SELECT j.id AS job_id,j.machine_id,m.owner_subject,m.name,l.directory_user_name FROM apex_provisioning_jobs j JOIN apex_machines m ON m.id=j.machine_id LEFT JOIN apex_aws_identity_links l ON l.oidc_subject=m.owner_subject WHERE j.status='pending' AND m.provider='aws-workspaces' AND m.deleted_at IS NULL ORDER BY j.created_at LIMIT 1 FOR UPDATE OF j SKIP LOCKED"
    );
    if (!result.rowCount) { await client.query("COMMIT"); return null; }
    const row = result.rows[0];
    await client.query("UPDATE apex_provisioning_jobs SET status='running',attempts=attempts+1,updated_at=now() WHERE id=$1", [row.job_id]);
    await client.query("COMMIT");
    return { id: row.job_id, machineId: row.machine_id, owner: row.owner_subject, directoryUserName: row.directory_user_name };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

async function provision(job) {
  if (!job.directoryUserName) throw new Error("No operator-approved AWS directory identity link exists for this account");
  const created = await provider.createForLinkedIdentity({
    oidcSubject: job.owner,
    directoryUserName: job.directoryUserName,
    requestId: String(job.id)
  });
  await pool.query("UPDATE apex_machines SET provider_ref=$2,status='provisioning' WHERE id=$1", [job.machineId, created.workspaceId]);
  await pool.query("UPDATE apex_provisioning_jobs SET last_error=NULL,updated_at=now() WHERE id=$1", [job.id]);
}

async function syncWorkSpaces() {
  const result = await pool.query(
    "SELECT m.id,m.owner_subject,m.provider_ref,j.id AS job_id FROM apex_machines m JOIN apex_provisioning_jobs j ON j.machine_id=m.id WHERE m.provider='aws-workspaces' AND m.status='provisioning' AND m.provider_ref IS NOT NULL AND j.status='running' ORDER BY j.created_at LIMIT 20"
  );
  for (const row of result.rows) {
    const state = await provider.describe(row.provider_ref);
    if (!state) continue;
    if (state.state === "AVAILABLE") {
      await pool.query("UPDATE apex_machines SET status='ready' WHERE id=$1 AND status='provisioning'", [row.id]);
      await pool.query("UPDATE apex_provisioning_jobs SET status='complete',updated_at=now(),last_error=NULL WHERE id=$1", [row.job_id]);
      await pool.query("INSERT INTO apex_audit_events (actor_subject,event_type,resource_id,metadata) VALUES ($1,'machine.provisioned',$2,$3::jsonb)", [row.owner_subject,row.id,JSON.stringify({ provider: "aws-workspaces", workspaceId: row.provider_ref })]);
    } else if (state.state === "ERROR" || state.state === "UNHEALTHY") {
      const reason = state.failureReason?.message || state.failureReason?.code || state.state;
      await pool.query("UPDATE apex_machines SET status='error' WHERE id=$1", [row.id]);
      await pool.query("UPDATE apex_provisioning_jobs SET status='failed',last_error=$2,updated_at=now() WHERE id=$1", [row.job_id,String(reason).slice(0,1000)]);
    }
  }
}

async function run() {
  console.log("Apex AWS WorkSpaces worker ready in " + process.env.AWS_REGION);
  while (true) {
    try {
      const job = await claimJob();
      if (job) {
        try { await provision(job); }
        catch (error) {
          console.error("AWS WorkSpaces provisioning failed for " + job.machineId + ": " + error.message);
          await pool.query("UPDATE apex_machines SET status='error' WHERE id=$1", [job.machineId]).catch(() => {});
          await pool.query("UPDATE apex_provisioning_jobs SET status='failed',last_error=$2,updated_at=now() WHERE id=$1", [job.id,error.message.slice(0,1000)]).catch(() => {});
        }
      }
      await syncWorkSpaces();
    } catch (error) {
      console.error("AWS WorkSpaces worker cycle failed:", error.message);
    }
    await new Promise(resolve => setTimeout(resolve, POLL_MS));
  }
}

run().catch(error => { console.error("AWS WorkSpaces worker failed:", error.message); process.exit(1); });
