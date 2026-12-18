# Apex Cloud provider decision: AWS

## Decision

Use **Amazon Web Services (AWS) Amazon WorkSpaces Personal** as the first managed desktop backend. Do not expose the existing shared Docker Windows container as a customer desktop. WorkSpaces Personal is designed to provide a persistent virtual desktop assigned to an individual user, with managed provisioning, storage, and desktop streaming.

For the first deployment, evaluate **US East (Ohio), us-east-2**. Confirm service/bundle availability and run latency tests before fixing the production region. Graphics G7 is documented as available in Ohio.

## Why this fits Apex Cloud

- **One desktop per account:** WorkSpaces Personal assigns a persistent desktop to a user; each user returns to their own desktop and files.
- **Chromebook first:** DCV WorkSpaces support browser access in current Chrome on Chromebooks. AWS also documents browser access on Android tablets and iPads.
- **GPU upgrade path:** WorkSpaces offers GPU bundles, including Graphics G6/G6f and Graphics G7 options. Graphics G7 supports Windows 11 BYOL and Windows Server 2022/2025.
- **Managed lifecycle:** AWS handles desktop infrastructure and offers AlwaysOn monthly pricing or AutoStop hourly metering.
- **No home server required:** Apex Cloud runs as the control-plane and customer-facing product; AWS supplies the compute and streaming infrastructure.

Official references:
- [Amazon WorkSpaces Personal](https://aws.amazon.com/workspaces/desktop-as-a-service/)
- [WorkSpaces pricing](https://aws.amazon.com/workspaces/desktop-as-a-service/pricing/)
- [Supported browser access, including Chromebooks and tablets](https://docs.aws.amazon.com/workspaces/latest/userguide/amazon-workspaces-web-access.html)
- [WorkSpaces bundle/GPU options](https://docs.aws.amazon.com/workspaces/latest/adminguide/bundle-options.html)
- [WorkSpaces API and create workflow](https://docs.aws.amazon.com/workspaces/latest/api/API_CreateWorkspaces.html)

## Product choices

- Start with a small non-GPU Windows bundle for a low-cost free-plan pilot.
- Offer higher CPU/RAM bundles and GPU bundles only on paid tiers.
- Evaluate Graphics G7 for the premium graphics tier after testing real app/game workloads and availability.
- Prefer AutoStop for limited free-plan hours so idle desktops do not run indefinitely.
- Consider AlwaysOn only for paid plans whose subscription price covers the monthly desktop cost.

## Windows licensing is a launch gate

WorkSpaces Personal offers AWS-provided Windows Server desktops and Windows 10/11 BYOL desktops. Windows 11 BYOL requires eligible customer-owned licensing and AWS enablement/dedicated capacity; do not assume the Windows desktop license is free or included. For the first prototype, use an AWS-provided Windows Server bundle unless the business has secured eligible Windows 11 BYOL rights and AWS approval. Verify compatibility for the actual applications before selling the service.

## Apex Cloud integration plan

1. Create an AWS account owned by the business, enable MFA, add billing alerts/budgets, and choose the deployment region.
2. Create a least-privilege IAM role for a backend provisioning worker. Use short-lived workload credentials; never put AWS access keys in the browser, repository, or committed environment files.
3. After a verified Apex account signs up, create exactly one WorkSpaces Personal desktop mapped to that stable OIDC subject. Store only the WorkSpace ID and safe status in Apex's database.
4. Enforce free/paid/owner entitlements in the broker before provisioning or changing a bundle. Owner bypasses Apex's account-level quota only; it does not bypass AWS service quotas or charges.
5. Use AWS WorkSpaces DCV browser access as the first streaming route. The Chromebook/tablet web experience must be tested against AWS's documented browser flow. Do not claim the existing custom remote-session input bridge controls the AWS desktop until a supported integration has been implemented and tested.
6. Keep the WorkSpaces registration/access flow behind Apex authentication. Do not expose AWS account credentials, WorkSpace admin APIs, private network addresses, or long-lived desktop secrets to clients.
7. Add lifecycle handling: create, wait until available, start/stop, rebuild, terminate, and recover; preserve user volumes where intended; audit all admin operations.
8. Add a cost guard before each create/upgrade operation and an idle policy for free accounts.

## Device support boundaries

- **Chromebook:** supported through current Chrome browser web access for DCV-based WorkSpaces.
- **Android tablets/iPad:** browser web access is documented; validate touch, keyboard, and display behavior.
- **Xbox One:** not listed as a supported WorkSpaces browser/client platform. Treat Xbox as experimental; test the console browser and input/codec compatibility before promising it or building a native app.

## Free and paid plan reality

A free Apex plan cannot mean unlimited free cloud compute. Free accounts must have a small usage allowance, low-cost bundle, AutoStop/idle shutdown, and possibly a waitlist/capacity limit. Paid plan pricing must cover the selected WorkSpaces bundle, storage, applicable Windows/RDS licensing, network and data transfer, support, and payment fees. Use the AWS Pricing Calculator and a small pilot to set prices; do not publish a price until measured.

## Not deployed yet

This document records the provider choice and integration plan. It does **not** create an AWS account, provision WorkSpaces, configure IAM, enable Windows 11 BYOL, or connect a live desktop stream. Those actions require the business owner's AWS account, billing approval, and private credentials. The existing broker remains fail-closed until a real WorkSpaces adapter is implemented and tested.
