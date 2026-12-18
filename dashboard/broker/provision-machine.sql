-- Trusted host-operator helper. Run only on the private broker database.
-- Creates an ownership record only; it does NOT provision a VM or mark it ready.
\prompt 'Exact OIDC access-token subject (sub): ' owner_subject
\prompt 'Display name for this Windows machine: ' machine_name

BEGIN;
INSERT INTO apex_users (oidc_subject)
VALUES (:'owner_subject')
ON CONFLICT (oidc_subject) DO NOTHING;

-- Free accounts may have 1 assigned machine; paid accounts may have 3.
-- The owner account bypasses account-level machine quotas.
INSERT INTO apex_machines (owner_subject, name, platform, status)
SELECT u.oidc_subject, :'machine_name', 'windows-11', 'provisioning'
FROM apex_users u
WHERE u.oidc_subject = :'owner_subject'
  AND (
    u.is_owner = true
    OR (
      SELECT count(*) FROM apex_machines m
      WHERE m.owner_subject = u.oidc_subject AND m.deleted_at IS NULL
    ) < CASE WHEN u.plan = 'paid' THEN 3 ELSE 1 END
  )
RETURNING id, owner_subject, name, status;

COMMIT;

-- If the INSERT returns no row, the account has reached its machine quota.
-- Only trusted provisioning automation may set status='ready' after a dedicated VM,
-- persistent disk, network isolation, and authenticated stream adapter are verified.
