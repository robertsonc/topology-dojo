# Deployment Runbook

This runbook defines the supported deployment process for Topology Dojo. It is
the operational companion to
[`proposals/0004-isolated-staging-and-deployment-pipeline.md`](proposals/0004-isolated-staging-and-deployment-pipeline.md)
and [`proposals/0007-merge-is-the-release.md`](proposals/0007-merge-is-the-release.md).

_Repository-side facts (workflow names, jobs, inputs, flags, migration tags,
smoke checks) revalidated 2026-11-13 against `main` at `e99b012`. Cloudflare
and GitHub settings, secrets, and the state of either live origin are
external and were not verified._

## Invariants

1. Staging and production never share OAuth clients, KV namespaces, Durable
   Object namespaces, secrets, or Worker names.
2. A Durable Object migration is applied only by `wrangler deploy` against the
   intended environment.
3. `wrangler versions upload` is not a preview mechanism for this Worker.
4. Production deployment starts only after required CI and an explicit human
   release decision: **merging a pull request into `main`** (proposal 0007,
   "merge is the release"). `release.yml` then runs CI on the merge SHA,
   rehearses it on staging, and deploys it to production — unattended for a
   routine release; **held** for a release that would apply a new Durable
   Object migration until a human dispatches `release.yml` with the typed
   `apply_migration_tag`. The `production` environment's required-reviewer
   gate was removed 2026-10-09 (a single owner was approving their own
   dispatch); its deployment-branch rule (`main` only) remains. No agent
   merges to `main` or dispatches `release.yml` without an explicit, quoted
   chat instruction (`HANDOFF.md`).
5. Migration entries are append-only. Never delete, rename, reorder, or reuse a
   tag after deployment.
6. The deployed commit SHA and smoke result are recorded for every environment.
7. A failed smoke test leaves the deployment failed even if Cloudflare accepted
   the bundle.

## Environment inventory

Populate this table in the private operator record. Do not commit secret values.

| Item                   | Staging                     | Production                              |
| ---------------------- | --------------------------- | --------------------------------------- |
| Worker name            | `topology-dojo-staging`     | `topology-dojo`                         |
| Public origin          | `<staging-origin>`          | `https://topology-dojo.harnessed.cloud` |
| GitHub OAuth App       | `<staging-app>`             | `<production-app>`                      |
| OAuth callback         | `<staging-origin>/callback` | `<production-origin>/callback`          |
| `OAUTH_KV` id          | `<staging-id>`              | Managed in `wrangler.jsonc`             |
| `TOPOLOGY_KV` id       | `<staging-id>`              | Managed in `wrangler.jsonc`             |
| `SESSION_HMAC_SECRET`  | optional (`<set / unset>`)  | optional (`<set / unset>`)              |
| GitHub Environment     | `staging`                   | `production`                            |
| Cloudflare token owner | `<owner>`                   | `<owner>`                               |
| Last deployment SHA    | `<sha>`                     | `<sha>`                                 |
| Applied migration tag  | `<tag>`                     | `<tag>`                                 |

The staging KV ids must differ from production. The staging GitHub OAuth App
must not accept the production callback URL, and vice versa.

## Optional sign-in providers

Keep the existing GitHub app, `/callback` and session signing secret. Register
separate **web** clients for each environment. Use the exact HTTPS origin
from that environment's `PUBLIC_BASE_URL` followed by the path below. Each
callback serves both the editor and hosted MCP. No extra MCP redirect belongs
in the upstream registration.

| Provider                                                                                                 | Callback path         | Public Worker vars                                 | Worker secrets            |
| -------------------------------------------------------------------------------------------------------- | --------------------- | -------------------------------------------------- | ------------------------- |
| [Google](https://developers.google.com/identity/openid-connect/openid-connect)                           | `/callback/google`    | `GOOGLE_CLIENT_ID`                                 | `GOOGLE_CLIENT_SECRET`    |
| [Apple](https://developer.apple.com/help/account/capabilities/configure-sign-in-with-apple-for-the-web/) | `/callback/apple`     | `APPLE_CLIENT_ID`, `APPLE_TEAM_ID`, `APPLE_KEY_ID` | `APPLE_PRIVATE_KEY`       |
| [Microsoft](https://learn.microsoft.com/en-us/entra/identity-platform/quickstart-register-app)           | `/callback/microsoft` | `MICROSOFT_CLIENT_ID`                              | `MICROSOFT_CLIENT_SECRET` |

- Use [separate Google Cloud projects](https://developers.google.com/identity/protocols/oauth2/policies)
  for staging and production. Under Google Auth Platform, configure Branding
  and choose External for public accounts. Keep staging in Testing and add
  test accounts under Audience. In Clients, create a Web application with
  the exact authorized redirect URI below. Leave JavaScript origins empty.
  [Save the secret when the client is created](https://support.google.com/cloud/answer/15549257).
- Check [Apple’s web sign-in prerequisites](https://developer.apple.com/documentation/signinwithapple/configuring-your-environment-for-sign-in-with-apple)
  first. Apple specifies an existing App Store app using Sign in with Apple.
  If unavailable, leave Apple disabled. Otherwise associate the Services ID
  with that primary App ID. Use the Services ID as the client ID. Register the domain and
  return URL. Store the full PEM contents of the Sign in with Apple `.p8`
  key as a multiline secret. The Worker signs a five-minute client secret
  on demand. It requests no name or email scopes and uses a query callback.
- For Microsoft, register a Web redirect and support organizational and
  personal Microsoft accounts for the common v2 endpoint. Use the application
  ID and the secret **value**. Renew the secret before its expiry.
- Google and Microsoft request `openid profile`. The app uses the verified
  issuer and subject to identify an account. A replacement registration can
  change the subject. Rotate credentials on the existing client to preserve
  access. Accounts never merge automatically across providers.

The callback URLs to register for the origins in this checkout are listed below.
Use only the matching environment's column for each registration.

| Provider  | Staging                                                                        | Production                                                 |
| --------- | ------------------------------------------------------------------------------ | ---------------------------------------------------------- |
| Google    | `https://topology-dojo-staging.robertson-corey.workers.dev/callback/google`    | `https://topology-dojo.harnessed.cloud/callback/google`    |
| Apple     | `https://topology-dojo-staging.robertson-corey.workers.dev/callback/apple`     | `https://topology-dojo.harnessed.cloud/callback/apple`     |
| Microsoft | `https://topology-dojo-staging.robertson-corey.workers.dev/callback/microsoft` | `https://topology-dojo.harnessed.cloud/callback/microsoft` |

Place public values under `env.staging.vars` or production `vars` in
`wrangler.jsonc`. Set secrets on the corresponding Worker in Cloudflare.
Run `npm run check:wrangler`. A method appears only when its settings are
present. Removing its client ID disables new sign-ins without revoking
existing sessions, grants or API keys. No database migration is needed.

Before enabling a provider in production, test on staging. Open
`/login?go=%2Fconnections`, cancel once, then complete sign-in and verify the
return path. Save a disposable diagram, reconnect an MCP client with the
same provider and confirm it sees that diagram. Check that another provider
cannot see it and that returning to GitHub still opens the original GitHub
account. Confirm guest entry and logout. Automated tests use simulated
provider responses and cannot verify live registrations.

For deletion QA, use only disposable staging accounts. Create a diagram,
archive another, publish a share and connect a test client. Cancel once,
then confirm **Delete all my data**. Verify the old session and client
lose access, the link stops working after cache expiry, and signing back
in shows an empty workspace. Confirm the second account is unchanged.
Test browser clearing in a separate disposable browser profile.

## Live-data fabric tools (blast radius)

The seven live-data MCP tools (`describe_data_source`, `list_appliances`,
`list_tunnels`, `get_overlay_policies`, `list_flows`, `get_flow_details`,
`build_flow_topology`) talk to whatever EdgeConnect Orchestrator
`ORCH_BASE_URL` / `ORCH_API_KEY` point at. The API key is a Worker secret
and **never** appears in tool arguments or tool results. The grant is
otherwise all-or-nothing per deployment.

**Blast radius when enabled.** Any user who completes OAuth on that
Worker can query the connected fabric from an MCP session — appliances,
tunnels, overlay / business-intent policies, and flow tables. There is no
per-session credential and no per-tool scope: one key covers the whole
fabric. This is independent of workspace ownership.

**Secret presence is not enough.** `LIVE_DATA_ENABLED` is opt-in (only the
literal `"true"` enables; unset / `"false"` / a typo fail closed — same
style as `PROFILES_ENABLED` / `ANALYTICS_ENABLED`). Production and staging
both ship `"LIVE_DATA_ENABLED": "false"` in `wrangler.jsonc`. Do not flip
production to `"true"` without an explicit human decision. Staging is also
off: packet E5 (Orchestrator secret provisioning) is a separate operator
step, and the live-data path is not expected on until then.

**Optional owner allowlist.** `LIVE_DATA_GITHUB_IDS` is a comma-separated
list of GitHub numeric ids (the same stable identity as `ADMIN_GITHUB_ID`,
never the mutable login). Unset or empty ⇒ every authenticated MCP session
on the deployment gets the tools once the flag and secrets are in place.
When set, only listed owners receive them. Use this when more than the
deployment owner can sign in.

**Environment isolation.** Staging and production must never share
`ORCH_*` credentials. Prefer a least-privilege, non-production
Orchestrator on staging. Never commit secret values.

**Activation (staging first, then production only by explicit decision):**

1. Provision `ORCH_BASE_URL` and the `ORCH_API_KEY` dashboard secret for
   that environment only (`wrangler secret put ORCH_API_KEY` / `--env
staging` as appropriate).
2. Optionally set `LIVE_DATA_GITHUB_IDS` to the owner's numeric GitHub
   id(s) in that environment's `vars`.
3. Set `"LIVE_DATA_ENABLED": "true"` in that environment's
   `wrangler.jsonc` vars and deploy through the gated workflow. Do not
   enable production as a side effect of a staging activation.
4. Confirm a signed-in MCP `tools/list` includes the seven live-data
   tools for an allowed owner and omits them when the flag is `"false"`
   or the caller is not on the allowlist.

**Disable / forward-recovery.** Set `LIVE_DATA_ENABLED` back to `"false"`
(or remove the entry) and redeploy. Secrets can remain; the tools stay
unregistered. See `GAME_DAY.md` §"Forward-recovery reference".

## Error 10211: preview upload contains a migration

### Symptom

```text
Version upload failed. You attempted to upload a version of a Worker that
includes a Durable Object migration, but migrations must be fully applied via
a non-versioned deployment. [code: 10211]
```

### Meaning

Cloudflare Workers Builds used its non-production default command,
`wrangler versions upload`, while the branch contained a migration not yet
applied to that Worker script.

### Response

1. Stop retrying the preview job; retries do not change migration state.
2. Confirm the migration tag and class name in `wrangler.jsonc`.
3. Do not remove the migration or point the command at production deploy.
4. Disable non-production branch builds on the production Worker if still
   enabled.
5. Deploy the candidate to the isolated staging Worker using
   `npx wrangler deploy --env staging`.
6. Record the failed preview as an infrastructure limitation, not an
   application test failure.

If there is no isolated staging environment, stop. Applying the migration to
production merely to obtain a preview is not an approved workaround.

## One-time staging bootstrap

### Prerequisites

- A dedicated staging GitHub OAuth App exists.
- Staging `OAUTH_KV` and `TOPOLOGY_KV` namespaces exist.
- `env.staging` declares every required variable, KV binding, Durable Object
  binding, and migration.
- The staging Worker name resolves to a separate script.
- `GITHUB_CLIENT_SECRET` is stored for the staging environment.
- `SESSION_HMAC_SECRET` is optional. When unset, browser sessions are signed
  with `GITHUB_CLIENT_SECRET`. Set it independently
  (`npx wrangler secret put SESSION_HMAC_SECRET --env staging`, and the same
  without `--env` for production) so OAuth client-secret rotation does not
  invalidate sessions. Not required yet — existing deployments keep working.
- A scoped Cloudflare deployment token and account id are stored in the GitHub
  `staging` Environment.
- Cloudflare production non-production branch builds are disabled.

### Local preflight

Run from a clean checkout of the exact candidate SHA:

```bash
npm ci
npm run check:wrangler
npm run typecheck
npm run catalog:check
npm test
npm run lint
npm run build
npx playwright install --with-deps chromium
npm run test:e2e
npx wrangler deploy --env staging --dry-run
```

CI also runs the Python catalog reference tools inside `check` and opens
the `.vsdx` export in LibreOffice in `visio`. These need Python 3.12 and
LibreOffice respectively.

Pull requests, staging and releases split the full Playwright suite across
four parallel `browser` jobs. The required `e2e` check passes only when all
four succeed. For a failure, inspect the failing browser job and download
its `playwright-report-<shard>` artifact. To reproduce shard 2 locally on
the same commit, run `npm run test:e2e -- --shard=2/4`. Omit the shard
argument to run the full suite.

The dry run validates bundling but does not prove remote bindings or apply a
migration.

Review the effective configuration before continuing:

- Worker name ends in `-staging`.
- Both KV namespace ids are staging ids.
- Every Durable Object binding declared at the top level is present in
  `env.staging` too (`check-wrangler-env.mjs` enforces this).
- Migrations contain unique, ordered tags identical to the top-level list
  (`v1`… through the current highest tag).
- `PUBLIC_BASE_URL` and `GITHUB_CLIENT_ID` are staging values.
- No binding uses production `script_name`.

### First full staging deploy

Dispatch [`deploy-staging.yml`](../.github/workflows/deploy-staging.yml)
(`workflow_dispatch`, optional `ref` input — defaults to the ref the run was
dispatched on). It re-runs `ci.yml` against the resolved commit, including
the browser shards, then deploys through the shared
[`deploy-worker.yml`](../.github/workflows/deploy-worker.yml). The
underlying command is:

```bash
npx wrangler deploy --env staging
```

This first full deployment creates/applies the staging Durable Object
namespaces. Save the deployment id, source SHA, actor, timestamp, and highest
applied migration tag.

### Bootstrap smoke

Run the smoke checklist below. Do not proceed to production planning until all
required checks pass.

## Routine staging deployment

Staging is deployed two ways since proposal 0007: automatically by
`release.yml` as the rehearsal step of every release (the exact merge SHA,
before production), and manually for UAT of any ref:

1. Dispatch `deploy-staging.yml` with the candidate `ref` (branch, tag, or
   SHA).
2. Confirm no other UAT candidate — or a release rehearsal — currently owns
   staging (`GET <staging>/healthz` → `sha`).
3. Require a green CI check for that SHA (the workflow re-runs `ci.yml`
   itself before deploying).
4. Deploy with the `staging` GitHub Environment and the
   `topology-dojo-staging` concurrency group (runs **queue** behind each
   other — a manual dispatch never cancels a release rehearsal; whichever
   lands last owns staging).
5. Record the active SHA in the workflow run summary.
6. Run automated HTTP smoke tests.
7. Run browser/MCP/workspace smoke when the change touches auth, Worker routes,
   bindings, storage, or workspace behavior.
8. Notify UAT participants that staging now represents the new SHA.

For guest-to-cloud and account isolation checks, follow the
[disposable staging QA runbook](launch-readiness/STAGING_QA.md).

Staging is a mutable release-candidate environment. Test reports are invalid if
their recorded SHA does not match the current deployment.

## Production deployment without a new migration (routine release)

1. Open a pull request; require green `CI / check` and `CI / e2e` (branch
   protection enforces this, with no bypass).
2. Review the diff from the currently deployed production SHA
   (`GET https://topology-dojo.harnessed.cloud/healthz` → `sha`).
3. Confirm no new migration tag appears (if one does, this is a migration
   release — next section).
4. **Merge the PR.** The merge is the release decision; nothing else is
   clicked. An agent merges only on an explicit human instruction quoted in
   the session.
5. [`release.yml`](../.github/workflows/release.yml) runs on the push to
   `main` (docs-only merges are ignored): `guard` (main-only, release
   freeze) → `resolve` → `check` (`ci.yml`) ‖ `migration-guard`
   (`scripts/migration-guard.mjs` classifies the candidate as `routine`) →
   `stage` (staging deploy + smoke of the merge SHA) → `production`
   (`wrangler deploy --env=""` — the explicit empty-string environment is
   required once `env.staging` exists — then smoke with `--sha`) → `record`.
6. Read the run summary (deployed SHA before/after, migration tags, release
   class, both smoke results, Cloudflare version id) and the "Released to
   production" comment on the PR.
7. From then on, each `production-verify` run asserts that `/healthz` serves the
   recorded SHA. The next one can be [many hours
   away](ALERTS.md#how-often-the-scheduled-checks-run): dispatch it to know now.
   Observe error rate and auth failures for the agreed window.
8. Record the result and update the deployment inventory.

If smoke or monitoring fails, follow [`ROLLBACK.md`](ROLLBACK.md): the run
summary and the `production-smoke` issue name the previous SHA as the
recovery target.

### Recovery and rollback dispatches

`release.yml` is also the only place recovery runs, always by explicit
`workflow_dispatch` from `main` (the `guard` job rejects any other ref for
every event):

- **Forward recovery** — `recovery_sha=<main-history commit>`: deploys that
  commit through the full CI → staging → production path. Bypasses an open
  `release-freeze` issue (it _is_ the incident response).
- **Stateless rollback** — `rollback_to_version=<Cloudflare version id>` +
  `recovery_sha=<the SHA that version was built from>` (both are on the
  summary of the run that deployed it): `wrangler rollback <id>` in the
  `production` environment, then smoke with `--sha <that SHA>`. Refused
  unless `migration-guard` classifies that build as `routine` against
  production (same migrations array) — a rollback never crosses a migration
  boundary. Skips CI and staging.
- `assume_deployed_sha` — only when `/healthz` is unreadable; see the
  migration section.
- `reason` — free text, recorded in the summary (and the rollback message).

## Production deployment with a new migration

> **Current migration state (revalidated 2026-11-13, `e99b012`):** `v1`–`v5`
> are declared in both environments and their three product flags
> (`WORKSPACE_ENABLED`, `PROFILES_ENABLED`, `ANALYTICS_ENABLED`) are enabled
> in the repository's production configuration. The two flags added after
> `v5`, `API_KEYS_ENABLED` (staging `"true"`,
> production `"false"`) and `LIVE_DATA_ENABLED` (`"false"` in both), have no
> Durable Object or migration and are routine releases to change. `v6`
> (`TopologyChat`, proposal 0017) was released to production on 2026-12-29 with
> `IN_UI_AGENT_ENABLED` `"false"`, and switched on by a flag change after that.
> The `v3`–`v6` sections below are completed rollout examples,
> retained because they show the required three-gate pattern. For a new tag,
> copy the pattern with the new class/binding/flag; do not repeat a completed
> bootstrap or treat these examples as pending work. Where an example says
> "dispatch `deploy-production.yml`", read the proposal-0007 equivalent below:
> merge, then dispatch `release.yml` with `apply_migration_tag`.

### How a migration release runs (proposal 0007)

A merge whose `wrangler.jsonc` appends a migration tag is **never released
unattended**. `release.yml`'s `migration-guard` job reads the SHA production
serves from `/healthz`, diffs that commit's `migrations` array against the
candidate's, and:

- `migration` (production's array is a strict prefix) → the run goes red at
  `migration-guard` ("HELD"), the merged PR gets a comment naming the exact
  ack, and neither staging nor production is touched. **Release it** by
  dispatching `release.yml` from `main` with `apply_migration_tag` set to
  exactly the new tag(s), comma-joined in order (`v6`, or `v6,v7`). The
  dispatch is the migration release decision; the typed value is the ack.
- `forbidden` (anything but a strict extension — a tag removed, renamed,
  reordered, re-classed, or reused) → refused with the first differing index
  named. The only exits are a PR restoring the array, or a `recovery_sha` of
  the last `main` commit whose array equals production's.
- `unknown` (production `/healthz` was unreadable and the dispatch supplied
  `assume_deployed_sha`) → the diff is advisory (`assumed_class` /
  `assumed_new_tags` in the summary); release requires the same dispatch to
  also carry `apply_migration_tag` equal to the assumed new tags, or `none`
  when the assumed class is routine.

Bootstrap deploys that ship `WORKSPACE_ENABLED=false` additionally pass
`expect_workspace_disabled=true` so the production smoke asserts the 503
contract. Because a push-triggered run cannot carry that input, release a
workspace-disabled build as: open a `release-freeze` issue → merge (the push
run stops at `guard`) → dispatch `release.yml` with `recovery_sha=<merge
SHA>`, `expect_workspace_disabled=true` and, for a migration,
`apply_migration_tag` → close the freeze. Flag activations (Gate C) are
routine releases: a one-line `wrangler.jsonc` PR, merged. (`release.yml` has
no `expect_profiles_disabled` / `expect_analytics_disabled` inputs; a
production release that disables one of those flags lands but its own smoke
goes red on the 503 — a known gap, see `GAME_DAY.md` P-7/P-9.)

### Gate A — staging proof

- The migration has been applied by a full staging deploy.
- Staging has exercised creation and use of the new namespace/class.
- Old and new code/storage contracts are compatible where they overlap.
- A forward-recovery build is ready or reproducible.
- The rollback boundary and stop conditions have been reviewed.

### Gate B — namespace bootstrap

The completed `v3` rollout deployed workspace entry points disabled:

```text
WORKSPACE_ENABLED=false
```

Merge, then dispatch `release.yml` with `apply_migration_tag=v3` and
`expect_workspace_disabled=true` so the workflow's smoke step asserts the 503
`workspace_disabled` contract instead of the normal 401 (historically: a
`deploy-production.yml` dispatch with `expect_workspace_disabled`).

The bundle must still export `TopologyDocument`, bind `TOPOLOGY_DOCUMENT`, and
include `v3`. After deployment:

- confirm the normal application and legacy MCP paths still work;
- confirm Cloudflare reports a healthy active deployment;
- confirm the new binding exists;
- do not create or lazy-migrate production workspaces yet.

### Gate C — feature activation

After bootstrap smoke and approval, the rollout enabled the workspace and
deployed forward.
Run the full shared-workspace smoke suite immediately, then hold the activation
in the observation window below. A failed activation — a red smoke or any
tripped stop threshold — is recovered by disabling the feature
(`WORKSPACE_ENABLED=false`) and deploying a compatible forward version; do not
roll back across `v3`. See "Activation observation window and thresholds".

### Completed example: migration `v4` — `AuthoringProfile`

The same three gates, with one simplification: `PROFILES_ENABLED` is **opt-in**
(unset ⇒ off — the opposite default from `WORKSPACE_ENABLED`), so the
production bootstrap needs **no config change at all**. Merging P2 and running
the normal protected production deploy _is_ the flag-off bootstrap.

1. **Gate A — staging proof.** Merge P2; dispatch `deploy-staging.yml`. This
   applies `v4` to the staging script (staging has `PROFILES_ENABLED="true"`,
   so its learner observes). Run smoke; exercise an accept → user-correction →
   `create_checkpoint` sequence and confirm a candidate appears (via the DO —
   or the P3 panel once it exists). Perform the forward-recovery drill for
   `v4`: redeploy staging with `PROFILES_ENABLED` removed/`"false"`, verify the
   app + workspace flows are unaffected, re-enable.
2. **Gate B — production bootstrap (inert).** Dispatch `deploy-production.yml`
   from `main` with approval. The bundle exports `AuthoringProfile`, binds
   `AUTHORING_PROFILE`, and applies `v4`; with no top-level `PROFILES_ENABLED`
   the learner is fully inert (zero storage writes, responses unchanged).
   Verify `v4` applied and the binding exists; run the normal smoke; create no
   profile data.
3. **Gate C — activation (later, when P3/P4 make profiles useful).** A tiny PR
   adding top-level `"PROFILES_ENABLED": "true"`; deploy with approval; watch
   the observation window. Recover by forward-deploying with the flag removed —
   never roll back across `v4`.

**Historical sequencing note:** the first gated production deploy carried the
then-pending migration tags together. The independent flags kept each surface
inert until its own activation. For any future multi-tag bootstrap, record every
tag and activate each feature separately.

### Completed example: migration `v5` — `AnalyticsLog`

Identical shape to `v4`: `ANALYTICS_ENABLED` is **opt-in** (unset ⇒ off), so the
production bootstrap needs **no config change** — merging the admin dashboard PR
and running the normal protected production deploy _is_ the flag-off bootstrap.
`ADMIN_GITHUB_ID` (the owner's numeric GitHub id) is set at the top level from
the start; it is harmless while the surface is off (`isAdmin()` only matters once
`/api/admin` is reachable, which requires `ANALYTICS_ENABLED`), and the admin
gate fails **closed** if it is ever unset.

1. **Gate A — staging proof.** Merge the PR; dispatch `deploy-staging.yml`. This
   applies `v5` to the staging script (staging has `ANALYTICS_ENABLED="true"` +
   `ADMIN_GITHUB_ID`, so the dashboard is live for UAT). Run smoke; sign in as
   the admin → the Admin chip appears → the roster lists your own just-recorded
   login → click a user → their workspace names/counts (metadata only). Confirm
   a non-admin session (or an unauthenticated `/api/admin/summary`) gets
   `403`/`401` and never sees the chip. Perform the forward-recovery drill for
   `v5`: redeploy staging with `ANALYTICS_ENABLED` removed/`"false"`, verify the
   app + login flow are unaffected (logins simply stop being recorded, the
   `/api/admin` routes `503`), re-enable.
2. **Gate B — production bootstrap (inert).** Dispatch `deploy-production.yml`
   from `main` with approval. The bundle exports `AnalyticsLog`, binds
   `ANALYTICS`, and applies `v5`; with no top-level `ANALYTICS_ENABLED` the store
   is fully inert (zero login writes, `/api/admin` returns the stable
   `admin_disabled` 503, `/api/me` reports `admin: false`). Verify `v5` applied
   and the binding exists; run the normal smoke; create no analytics data.
3. **Gate C — activation (when the dashboard is wanted in prod).** A tiny PR
   adding top-level `"ANALYTICS_ENABLED": "true"`; deploy with approval. From
   then on logins are recorded and the owner's Admin chip is live. Recover by
   forward-deploying with the flag removed — never roll back across `v5`.
   Note: analytics only capture data **going forward**; there is no historical
   backfill of logins that happened before activation.

### Completed example: migration `v6` — `TopologyChat` (in-app assistant)

Proposal [0017](proposals/0017-in-ui-assistant.md). `IN_UI_AGENT_ENABLED` is
**opt-in** (only `"true"` enables it) and was `"false"` in production for the
migration release, the flag-off bootstrap. While it is off, `/api/agent/*`
answers 503 `assistant_disabled`, `/api/me` reports `assistant: false`, the
editor shows no button, and no model is called.

**Before staging: create the gateway.** Calls name an AI Gateway that has to
exist, in the Worker's own account. In the Cloudflare dashboard, under **AI →
AI Gateway**:

1. **Create Gateway**, name `topology-dojo-chat-staging`, **Standard billing**.
   (With unified billing, requests are logged whatever the setting.)
2. **Settings**: turn **Logs** off. Leave authentication on; the Worker's
   binding is authenticated already.
3. **Policies → Add policy**: **Who** = **Actor bucket**
   `user:{metadata.user_id}`, **Resources** = **All models and providers**,
   **Allow until capped** at $0.50, **Daily** (the spec's figure). Then **Stage
   policy** and **Publish changes**, which can take 15 minutes to apply.

From the first policy on, a gateway refuses every request that matches none. If
all messages fail after this, check the actor string first. Policies replace the
older spend limits, which Cloudflare has deprecated.

Production needs its own, `topology-dojo-chat`, before Gate C. That policy caps
each person, not the total, and anyone with a GitHub account can sign in. So add
a second one there: **Who** = **Everyone**, **All models and providers**, **Allow
until capped** at what the whole deployment may cost, **Daily**, with an alert
below it. Everyone shares that budget, and a request has to be under both. When
either is used up, the assistant says so and changes nothing, until the reset at
midnight UTC. Both are in place in production since 2026-12-29:

| Policy                                     | Limit       | Alert       |
| ------------------------------------------ | ----------- | ----------- |
| **Actor bucket** `user:{metadata.user_id}` | $0.50 a day | –           |
| **Everyone**                               | $2.50 a day | 80% ($2.00) |

A request without a `user_id` still passes, under **Everyone** alone, so a
working reply does not prove that the limit per person applies. To see that, read
the usage of both policies ([Get policy
usage](https://developers.cloudflare.com/ai-gateway/features/policies/)): the one
per person lists each user's ID, and the two count the same requests. A cap is
not exact either: requests at the same time can go a little over it, and
Cloudflare lets requests through when it cannot evaluate the policies.

To run without a gateway, set `IN_UI_AGENT_GATEWAY` to `""`; the Worker's own
quotas still hold, per person. The setup steps are from Cloudflare's documentation for
[gateways](https://developers.cloudflare.com/ai-gateway/configuration/manage-gateway/)
and [policies](https://developers.cloudflare.com/ai-gateway/features/policies/)
of December 2026; they were not run from this repository.

1. **Gate A — staging proof.** Dispatch `deploy-staging.yml`. It applies `v6`
   to the staging script, where the flag is `"true"`. The Worker now has a
   Workers AI binding: if the upload is refused for a permission, the staging
   deploy token needs Workers AI access. Run the smoke, then the staging
   acceptance list in the proposal. _Done 2026-12-28 on `a060721`._
2. **Gate B — production bootstrap (inert).** The merge is held at
   `migration-guard`. Release it by dispatching `release.yml` from `main` with
   `apply_migration_tag=v6`. Confirm `v6` and the `CHAT_AGENT` binding, run the
   normal smoke, and check that the editor shows no Assistant button. _Released
   2026-12-29: `3e1d3e8`, version `d44f8834-d5ec-41d6-a574-a2a181f50f6c`._
3. **Forward-recovery drill, on staging.** The owner moved it here from Gate A,
   as production has nothing to switch off before Gate C. Dispatch
   `deploy-staging.yml` with `assistant_enabled=false`; its smoke
   asserts the 503, and a `ref` too old for that check is refused. Check that the
   editor, workspaces and `/mcp` are unaffected and that timelines still show
   earlier assistant turns. Then dispatch it with every override at `config`,
   whose smoke asserts that the assistant is back. _Done 2026-12-29 on
   `770e5d2`: off as version `28907dc8-4804-4142-abf1-51fba4edfce8`, on again as
   `a99d4e47-8c6f-417f-9e31-10decc750092`, 17 of 17 smoke checks each time.
   While it was off, a signed-in owner opened a diagram with nine assistant
   revisions, saved, undid and reloaded it without an error. Reading it over
   `/mcp` with a signed-in client was **not tested**; the smoke covers only the
   refusal of a signed-out one._
4. **Gate C — activation.** After the drill passes and the production gateway
   exists with its policies, merge a PR that sets the top-level
   `"IN_UI_AGENT_ENABLED": "true"`. The release's own smoke then asserts that the
   assistant is on. Then send it one message with a signed-in account, which the
   smoke cannot do. Watch the `assistant_turn` log lines and the
   gateway's spend through the observation window. Recover by deploying the
   flag as `"false"`; never roll back across `v6`. _Done 2026-12-29: `b697593`,
   version `569c3c00-0c19-44b1-b3fe-d9e85cccdcf7`, 17 of 17 smoke checks. The
   owner then used the assistant signed in, and it worked. The gateway
   later showed the same five requests under both policies, those of the policy
   per person under one user ID, so both apply to real requests. **Not
   checked:** that production stops at either limit (the limit per person did
   stop the assistant on staging; the shared one was never reached), and the
   scripted signed-in check of production before the switch._

## Smoke checklist

### Automated HTTP smoke

`scripts/smoke.mjs` — credential-free, non-mutating, safe against any
environment at any time. The full check list (locked by
`src/testing/smoke-checks.test.ts`; update both together):

| Check               | Request                                       | Expected                                                                                                                                                                                                   |
| ------------------- | --------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `healthz`           | `GET /healthz`                                | `200 { ok: true, sha, workspaceEnabled }`, no secret data; with `--sha`, the deployed-commit assert                                                                                                        |
| `readyz-unauth`     | `GET /readyz`                                 | `401` — the deep probe must never run unauthenticated                                                                                                                                                      |
| `app`               | `GET /` without session                       | `200` landing page with guest entry (`/try`); a pre-guest-mode deploy's redirect to `/login` also passes                                                                                                   |
| `guest-entry`       | `GET /try`, then `GET /` with `tdg_guest=1`   | `302 /` setting `tdg_guest`, then `200` app shell without a session; skip on a pre-guest-mode deploy                                                                                                       |
| `login`             | `GET /login`                                  | `200`, login page with the GitHub affordance                                                                                                                                                               |
| `me-unauth`         | `GET /api/me`                                 | `401`                                                                                                                                                                                                      |
| `oauth-metadata`    | `GET /.well-known/oauth-authorization-server` | `200`, valid metadata                                                                                                                                                                                      |
| `mcp-unauth`        | `POST /mcp` without credentials               | `401`                                                                                                                                                                                                      |
| `mcp-apikey-unauth` | `POST /mcp` with an unknown `tdk_` API key    | `401` (proposal 0005: unknown keys are rejected like missing credentials, flag on or off)                                                                                                                  |
| `workspaces-unauth` | `GET /api/workspaces`                         | `401`; with `--expect-workspace-disabled`, exactly `503 {"error":"workspace_disabled"}`                                                                                                                    |
| `profile-unauth`    | `GET /api/profile/preferences`                | `401`; with `--expect-profiles-disabled`, exactly `503 {"error":"profiles_disabled"}`                                                                                                                      |
| `admin-unauth`      | `GET /api/admin/summary`                      | `401`; with `--expect-analytics-disabled`, exactly `503 {"error":"admin_disabled"}`                                                                                                                        |
| `assistant-unauth`  | `GET /api/agent/history`                      | `401` where the assistant is on, `503 assistant_disabled` where it is off; with `--expect-assistant <on\|off>`, only that one. A deploy and the nightly staging smoke demand the state that the flags give |
| `share-404`         | `GET /api/topology/nonexistent`               | `404`, controlled JSON error                                                                                                                                                                               |
| `viewer-shell`      | `GET /v/<nonexistent>` as navigation          | `200` app shell **without** sign-in (public share view stays ungated)                                                                                                                                      |
| `showcase`          | `GET /landing/atlas/01-multicloud.svg`        | `200 image/svg+xml` without sign-in. A missing preview fails unless the login page still uses the older WebP gallery.                                                                                      |
| `fault-inert`       | `GET /__staging/fault` (no token)             | Anything **except** a synthetic fault — proves the staging-only fault gate never fires uncredentialed                                                                                                      |

`GET /readyz` with a signed-in session is the deeper readiness check (a
`TOPOLOGY_KV` round-trip, a `TOPOLOGY_REGISTRY` DO echo, and — when
`WORKSPACE_ENABLED` — a `TOPOLOGY_DOCUMENT` DO echo; `200` when every binding
is reachable, `503` naming the failing binding otherwise). It requires a
session cookie, so it stays a manual/UAT check; the unauthenticated smoke
covers only its auth gate (`readyz-unauth`).

Production can be verified on demand — and is verified on a schedule, [about
three times a day](ALERTS.md#how-often-the-scheduled-checks-run) — by
[`production-verify.yml`](../.github/workflows/production-verify.yml).
With no `expected_sha` input it asserts `/healthz` serves the SHA recorded on
the newest successful `production` GitHub Deployment (stamped by
`release.yml`'s `record` job with the SHA actually deployed, so recovery and
rollback deploys verify correctly); a `/healthz` SHA belonging to a
deployment whose run died after `wrangler deploy` is reported as an
"unrecorded pipeline deploy", anything else as out-of-band. Failures file a
deduplicated `production-smoke` issue that a later green run closes.
Staging drills can temporarily override feature flags per deploy through
`deploy-staging.yml`'s `workspace_enabled` / `profiles_enabled` /
`analytics_enabled` / `assistant_enabled` inputs (staging-only; production flag
changes are always a reviewed `wrangler.jsonc` commit) — see `GAME_DAY.md`.

### Browser OAuth smoke

- Open a clean/private browser profile.
- Sign in through the environment-specific GitHub OAuth App.
- Confirm the callback returns to the same environment.
- Confirm `/api/me` reports the expected identity.
- Sign out and confirm the session no longer grants editor access.

### Remote MCP smoke

- Connect a fresh MCP client to the environment `/mcp` URL.
- Complete dynamic client registration and GitHub authorization.
- List tools and call a read-only capability tool.
- Create a disposable private draft and verify it survives a new transport
  session.
- Delete/retire disposable data according to the test-data policy.

### Shared workspace smoke

- Create a disposable canonical workspace.
- Open it in the browser Agent Workspace.
- Submit an agent proposal and verify the canonical revision does not change.
- Accept one proposal and reject another.
- Grant a current-page lease, apply a scoped agent change, and revoke it.
- Verify an out-of-scope change is rejected.
- Refresh/reconnect and verify the canonical snapshot and revision.
- Lazy-migrate a disposable legacy draft and verify stale legacy mutation is
  refused.
- Confirm another GitHub user cannot access the owner workspace.

## Stop conditions

Stop promotion or activation when any of the following occurs:

- migration status is unknown or differs from the expected tag;
- a staging resource id matches production;
- OAuth redirects cross environments;
- any smoke test mutates production during staging validation;
- canonical workspace revisions regress or accepted data disappears;
- persistence failures are logged after a successful operation response;
- Worker error rate exceeds the approved threshold (see "Activation observation
  window and thresholds");
- the deployed SHA cannot be proven from the workflow/deployment record.

## Activation observation window and thresholds

The concrete go/no-go criteria for the workspace-activation flip (Gate C / plan
O11). These are the "approved threshold" the Stop conditions refer to. Tuned for
this deployment's reality — a single-owner, low-traffic Worker — so absolute
counts lead and percentage rates apply only once a window has enough samples to
be meaningful. These same numbers are the `[A]`-marked rows of the standing
production alert matrix ([`ALERTS.md`](ALERTS.md)); the human dashboard steps
to wire them into Cloudflare notifications are
[`CLOUDFLARE_OPERATOR_RUNBOOK.md`](CLOUDFLARE_OPERATOR_RUNBOOK.md) (packet O1
— **not yet configured** as of 2026-07-19, and no completion evidence has
been recorded in the repository since; the GitHub synthetic layer in
`ALERTS.md` §"Detection layers" is the active safety net meanwhile).

Every trip recovers the same way: **forward-deploy `WORKSPACE_ENABLED=false`**
(never roll back across `v3`).

### Observation window

| Tier                 | Duration              | Activity                                                                                     | Exit                                                                                           |
| -------------------- | --------------------- | -------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| T0 — activation gate | Immediately post-flip | Run the full shared-workspace smoke suite.                                                   | 100% green, or **immediate** flag-off — no soak on a failed smoke.                             |
| T1 — active watch    | 2 hours, hands-on     | Owner actively watches Worker metrics, DO metrics, and logs; exercises real workspace flows. | No stop condition tripped → enter T2.                                                          |
| T2 — soak            | 72 hours, passive     | Alerting-only (O12 alerts must be live). Normal intermittent use permitted.                  | Clean soak → Phase 5 exit. Flag retirement (Phase 6) stays gated on a further routine release. |

### Hard stops — roll back on first occurrence (data integrity)

- canonical workspace revision regresses, or an accepted proposal does not
  advance the canonical revision;
- a persistence failure is logged after a success response was returned;
- a lease-scoped change applies out of scope, or an out-of-scope change is not
  rejected;
- the owner cannot complete GitHub sign-in to production at all.

### Rate-based stops — roll back on sustained breach

Evaluated over a 10-minute rolling window. The rate column applies only once the
window holds **≥20 requests**; below that, the absolute column governs.

| Signal                                                                                                      | Absolute trip (any volume) | Rate trip (≥20 req/window) |
| ----------------------------------------------------------------------------------------------------------- | -------------------------- | -------------------------- |
| Worker errors (5xx / unhandled exceptions)                                                                  | ≥ 5 in 10 min              | > 2% of requests           |
| Durable Object errors (`TopologyDocument` / registry storage exceptions, non-data-loss)                     | ≥ 3 in 10 min              | > 1% of DO ops             |
| OAuth server-side failures (callback 5xx, token-exchange error, KV failure; excludes user-declined consent) | ≥ 3 in 10 min              | > 5% of auth attempts      |

### Informational — not a stop by itself

- Proposal conflicts are expected under optimistic concurrency; elevated volume
  is worth noting but only becomes a stop when it coincides with a hard-stop
  data-integrity signal above.
- Request latency is not one of proposal 0004's named activation signals; watch
  it for context, but it does not by itself trip a rollback.

## Deployment record template

```markdown
### Topology Dojo deployment

- Environment:
- Source SHA:
- Pull request:
- Actor/approver:
- Workflow run:
- Cloudflare deployment/version id:
- Highest migration tag before/after:
- Feature flags:
- Automated smoke:
- Manual OAuth/MCP/workspace smoke:
- Observation window/result:
- Follow-up issues:
```

## Ownership

- Release owner: coordinates candidate SHA, approval, and smoke evidence.
- Cloudflare owner: manages tokens, Workers Builds state, bindings, and alerts.
- OAuth owner: manages environment-specific GitHub Apps and callback URLs.
- UAT owner: confirms the tested staging SHA and signs off on acceptance.
- Incident owner: invokes the rollback or forward-recovery runbook.
