# Disposable accounts for staging QA

Use **Staging UI QA** for a repeatable browser check of the guest-to-cloud
handoff. No provider account, personal browser profile, reusable password,
or new Worker secret is required. The two users are synthetic. GitHub Actions
authenticates the workflow that provisions them.

## Provision and run

1. In the repository settings, create the GitHub environment `staging-qa`.
   Allow deployments only from the `main` branch. Keep this environment free
   of secrets. Restrict workflow edits and dispatch access to trusted maintainers.
2. Use the [staging deployment workflow](../DEPLOYMENT_RUNBOOK.md#routine-staging-deployment)
   to deploy a reviewed candidate containing the staging Worker. Confirm
   `/healthz` reports the full expected commit SHA and workspaces are enabled.
   Avoid overlapping a deployment or rollback with this check.
3. In Actions, run **Staging UI QA** from **main**, entering that exact SHA in
   `expected_sha`. The authenticated job requires the trusted workflow on main.
   A branch dispatch only runs the signed-out checks. A skipped job is no
   evidence of authenticated coverage.
4. Require two passing rounds in the authenticated job and a successful job
   conclusion. Record the run URL, candidate SHA and outcome only. The separate
   browser artifact covers the [signed-out suite](REVAMPED_UI_ACCEPTANCE.md#browser-qa).
   Never enable runner debug logging, traces, screenshots, videos, storage-state
   exports or raw HTTP dumps for the authenticated job. Never paste credentials,
   request headers or browser state into tickets, chat, or agent prompts.

Each round starts in a new Chromium context. The test edits a guest draft,
signs in as Alice, saves it and reads the saved content from a second Alice
session. Bob must see an empty list and receive a 404 for the same diagram.
Signing out the first Alice session leaves the second usable. A five-second
session then expires and a fresh sign-in restores access.

The same round exercises I04. Alice creates a blank cloud diagram, adds one
node, saves a copy, edits each title and reopens both diagrams. Check that
the original has revisions 1 and 2, the copy has only revision 1, and Bob
cannot read either diagram. Each rerun gets new users. Use synthetic content only.

## Access and revocation

Only the authenticated job has `id-token: write`. The Node helper requests a
short-lived GitHub Actions OIDC assertion for one operation, identity slot,
round, staging origin and deployed SHA. The staging entry point verifies the
signature, issuer, age, repository and owner IDs, main workflow ref, manual
event and environment. Login assertions are single-use. The signed run ID
and attempt select the account namespace. A caller cannot supply a user ID.
The Worker issues ordinary Secure, HttpOnly sessions lasting up to five minutes.
Workspace access uses the normal owner checks. These users cannot mint API
keys or authorize an MCP client. Production builds use a separate entry point.

To stop access, cancel the job and disable dispatch or remove its OIDC
permission. For immediate session revocation deploy staging with
`DIAGNOSTICS_QA` set to `"false"` and keep the staging entry point and
`DIAGNOSTICS_ENV` intact so cleanup alarms still run. Keep access disabled
until outstanding assertions and cookies have expired (at least ten minutes
after cancellation). Update the tracked configuration before future deploys.
There is no QA password to rotate.

## Cleanup and failure recovery

Each round closes its browser contexts and requests deletion of both
run-scoped accounts, even on assertion failure. Deletion uses the existing
account purge, invalidates sessions and removes owned data. The normal
revocation generation and abuse limits remain. Repeated cleanup is safe.
A registry alarm scheduled at first admission starts cleanup after 15 minutes
if the runner dies. Interrupted purges schedule another attempt after one
minute. A short-lived closed marker prevents reuse during teardown.

If cleanup fails, treat the run as failed. Leave the staging handler installed,
check the staging registry's alarm failures and service bindings, and repair
the dependency so the retry can finish. A rerun uses different accounts.
Never empty a namespace, bulk-delete by prefix, or use an operator's account
to clean up. Keep the staging handler available through the cleanup window
before rolling back to a version without it.

## Separate provider checks

This exercises browser sessions and application authorization. Track real
GitHub and Google OAuth consent, callback handling and account display as
separate provider checks in the release record. Record each provider as
untested until exercised independently. The simulated issuer in the local
Worker tests cannot qualify a hosted Actions exchange.
