CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS apex_users (
  oidc_subject varchar(255) PRIMARY KEY,
  email varchar(320),
  plan varchar(16) NOT NULL DEFAULT 'free' CHECK (plan IN ('free', 'paid')),
  is_owner boolean NOT NULL DEFAULT false,
  stripe_customer_id varchar(255) UNIQUE,
  stripe_subscription_id varchar(255),
  subscription_status varchar(32) NOT NULL DEFAULT 'none',
  created_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS apex_machines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_subject varchar(255) NOT NULL REFERENCES apex_users(oidc_subject) ON DELETE CASCADE,
  name varchar(100) NOT NULL,
  platform varchar(40) NOT NULL DEFAULT 'windows-11',
  status varchar(24) NOT NULL DEFAULT 'provisioning'
    CHECK (status IN ('provisioning', 'ready', 'stopped', 'error', 'disabled')),
  created_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  container_name varchar(128) UNIQUE,
  credential_ciphertext text,
  provider_ref varchar(255),
  UNIQUE (id, owner_subject)
);
CREATE INDEX IF NOT EXISTS apex_machines_owner_idx ON apex_machines(owner_subject) WHERE deleted_at IS NULL;

CREATE TABLE IF NOT EXISTS apex_provisioning_jobs (
  id bigserial PRIMARY KEY,
  machine_id uuid NOT NULL UNIQUE REFERENCES apex_machines(id) ON DELETE CASCADE,
  status varchar(16) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','running','complete','failed')),
  attempts integer NOT NULL DEFAULT 0,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS apex_provisioning_jobs_queue_idx ON apex_provisioning_jobs(status,created_at) WHERE status='pending';

CREATE TABLE IF NOT EXISTS apex_sessions (
  id uuid PRIMARY KEY,
  machine_id uuid NOT NULL,
  owner_subject varchar(255) NOT NULL REFERENCES apex_users(oidc_subject) ON DELETE CASCADE,
  token_hash char(64) NOT NULL UNIQUE,
  state varchar(24) NOT NULL DEFAULT 'pending'
    CHECK (state IN ('pending', 'active', 'ended', 'revoked', 'expired')),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  guac_auth_ciphertext text,
  guac_data_source varchar(128),
  guac_connection_id varchar(128),
  FOREIGN KEY (machine_id, owner_subject) REFERENCES apex_machines(id, owner_subject) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS apex_sessions_owner_idx ON apex_sessions(owner_subject, created_at DESC);
CREATE INDEX IF NOT EXISTS apex_sessions_expiry_idx ON apex_sessions(expires_at) WHERE revoked_at IS NULL;

CREATE TABLE IF NOT EXISTS apex_audit_events (
  id bigserial PRIMARY KEY,
  actor_subject varchar(255) NOT NULL,
  event_type varchar(80) NOT NULL,
  resource_id varchar(80),
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS apex_audit_actor_idx ON apex_audit_events(actor_subject, created_at DESC);

-- Machine rows are provisioned by trusted host automation, never by a public client.
-- A machine must be assigned to a verified OIDC subject before its status is set to ready.

CREATE TABLE IF NOT EXISTS apex_billing_events (
  stripe_event_id varchar(255) PRIMARY KEY,
  event_type varchar(120) NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now()
);
