# AWS WorkSpaces provider integration

Apex Cloud now has a guarded AWS WorkSpaces Personal queue worker and a browser handoff to AWS WorkSpaces Web Access. This is code integration only: it does not create AWS directories, AWS accounts, IAM roles, budgets, or paid WorkSpaces resources.

## What is connected

- The broker creates an account-owned machine record and provisioning-queue job using the configured provider.
- The AWS worker claims only jobs whose machine provider is `aws-workspaces`.
- A trusted operator-managed mapping connects the verified OIDC subject to an existing AWS Directory Service username.
- The worker creates a DCV-capable WorkSpace from the configured bundle, stores its WorkSpace ID on that user's machine record, and polls until AWS reports it as available.
- The broker checks machine ownership and session credentials before returning the configured WorkSpaces Web Access sign-in URL.
- A stopped WorkSpace is started when its owner requests a stream. Revoking the Apex session attempts to stop the WorkSpace.

The AWS browser session is handled by AWS WorkSpaces Web Access, not by Guacamole. Users authenticate with their assigned WorkSpaces directory credentials. The configured URL must be the organization's real HTTPS WorkSpaces Web Access sign-in page. This is a secure handoff to AWS's browser client, not an embedded pixel stream inside the Apex page.

## Safety defaults

- Provisioning is disabled unless `AWS_WORKSPACES_ENABLED=true`.
- The default provider remains `docker-kvm`; change `APEX_MACHINE_PROVIDER=aws-workspaces` only after the prerequisites below are complete.
- The worker uses the AWS SDK default credential provider chain. Use an EC2 instance profile or ECS task role with least-privilege permissions. Never put AWS access keys in browser code, source control, or chat.
- New WorkSpaces use `AUTO_STOP` with an idle timeout configured between 60 and 360 minutes.
- No AWS resources are created by tests or by installing this code.

## Required operator configuration

Set these in the private deployment environment:

```env
AWS_WORKSPACES_ENABLED=true
AWS_REGION=us-east-1
AWS_WORKSPACES_DIRECTORY_ID=d-xxxxxxxxxx
AWS_WORKSPACES_BUNDLE_ID=wsb-xxxxxxxxx
AWS_WORKSPACES_AUTOSTOP_MINUTES=60
AWS_WORKSPACES_WEB_ACCESS_URL=https://your-org-workspaces-sign-in-url
APEX_MACHINE_PROVIDER=aws-workspaces
```

Run the AWS worker using the optional Compose profile:

```sh
docker compose -f compose.yml -f compose.aws-workspaces.yml --profile aws-workspaces up -d --build
```

The AWS worker must run with an IAM workload role. Both the broker and AWS worker must receive a workload IAM role through the hosting platform (for example, an ECS task role or an EC2 instance profile). The role must allow only the WorkSpaces operations and directory/bundle resources required by this service. The actual AWS API permissions should be reviewed against the actions used by the provider and worker before enabling provisioning.

## Directory identity mapping

AWS WorkSpaces Personal requires a real directory user to exist before a WorkSpace can be created. Apex does not derive a directory username from an OIDC subject and does not accept a username from the browser as proof of identity.

After an operator has independently verified that an Apex account is entitled to use a specific existing directory user, add its mapping through private database administration:

```sql
INSERT INTO apex_aws_identity_links (oidc_subject, directory_user_name)
VALUES ('EXACT_VERIFIED_OIDC_SUBJECT', 'EXISTING_DIRECTORY_USERNAME');
```

The OIDC subject must be the exact stable `sub` claim. The directory username must already exist in the configured AWS directory. The username is unique so two Apex accounts cannot claim the same directory identity. Never expose this table or an unrestricted mapping endpoint publicly.

If a mapping is missing, the worker fails that job rather than guessing a directory identity.

## Browser access requirements

Use a DCV-based Windows WorkSpaces bundle and enable Web Access for the directory/WorkSpace. AWS documents browser access for DCV-based Windows WorkSpaces on current Chrome, Edge, Firefox, and Safari, and supports Chrome on Chromebooks and Android tablets. Touch input and tablet gestures are handled by AWS's web client. Users must sign in with their WorkSpaces directory account; Apex OIDC sign-in does not automatically authenticate the AWS directory session.

The browser URL configured in `AWS_WORKSPACES_WEB_ACCESS_URL` must be the organization-specific Web Access sign-in page supplied/configured by the AWS administrator. Do not guess a generic URL or put directory passwords in Apex.

## Costs and operational limits

WorkSpaces are paid AWS resources. Choose the bundle only after checking regional availability, Windows licensing, CPU/RAM/GPU needs, and current pricing. Configure AWS Budgets and billing alerts before enabling the provider. Auto-stop helps reduce idle charges but does not make desktops free. Owner status bypasses Apex account quotas only; it does not bypass AWS capacity or charges.

## Validation

From `dashboard/broker`:

```sh
npm install
npm run check
```

The provider tests use a fake AWS client and do not contact AWS or incur charges. The real worker, IAM role, directory mapping, Web Access URL, and browser launch still require deployment and an end-to-end test in an AWS account.

## Still not production-complete

- AWS account, directory, bundle, IAM role, network, Web Access, budget, and billing configuration.
- An operator workflow for identity verification and adding/removing directory mappings.
- Automatic recovery/retry of interrupted AWS provisioning jobs and stronger provider lifecycle reconciliation.
- Production end-to-end verification, monitoring, backups, rate limits, abuse controls, and independent security review.
- A fully embedded Apex-branded stream. The current browser path safely hands the owner to AWS's supported Web Access client.
