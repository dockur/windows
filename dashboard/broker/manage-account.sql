-- Trusted operator only. Never expose this script through the public dashboard.
-- Use the exact OIDC "sub" claim for the account being updated.
\prompt 'Exact OIDC subject (sub): ' account_subject
\prompt 'Plan (free or paid): ' account_plan
\prompt 'Grant owner unlimited account quota? (true or false): ' owner_flag

UPDATE apex_users
SET plan = :'account_plan',
    is_owner = (:'owner_flag')::boolean
WHERE oidc_subject = :'account_subject'
  AND :'account_plan' IN ('free', 'paid')
RETURNING oidc_subject, plan, is_owner;

-- Paid status must only be granted after a trusted payment confirmation.
-- Owner status must only be granted to the service operator's verified account.
