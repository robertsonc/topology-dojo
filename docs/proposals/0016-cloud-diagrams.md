# 0016 · Cloud diagrams and optional agent connections

Workstreams A–D ship together. The prototype for 0015 stays independent.

## Outcome and scope

In the hosted editor a workspace is the account's versioned diagram, including every page. People can start, save, find and resume it without granting a lease or running an agent. The document coordinator owns revisions. The directory owns organization and small previews. Local drafts and the separate public snapshot slot stay in the browser. Existing cloud IDs, documents, clients and consent flows remain valid. No new migration, public link, organization ACL, server-side agent exclusion or provider integration.

## Acceptance and review packet

- A1. New cloud diagram creates an empty titled document. Save to cloud promotes an existing draft. Save as makes a new ID. Ctrl/Cmd+S requests confirmation before first upload, syncs a linked diagram, and downloads JSON for guests or local development. Download JSON remains independent.
- A2. The shell identifies local, cloud, saving, offline and conflict states. Failed creates leave the original canvas and connection intact. Saving never grants a lease or publishes a link.
- B1. My Diagrams opens from File or Workspace even when linked. Sort by recent updates, search the entire directory, paginate, display page counts, revisions and a bounded first-page preview, and distinguish legacy migration.
- B2. Rename through normal document edits, duplicate to a fresh ID, archive and restore per owner. Archive is a filter, not revocation. Directory-only data stays out of MCP and admin listings.
- B3. Opening cloud B over local A retains recoverable A through reload. Abort on storage failure, concurrent canvas changes or outstanding cloud edits. Never switch a public snapshot into a cloud workspace implicitly.
- C. See [Connect](0016-connect.md). Keep setup separate from page leases.
- D. See [Sync](0016-sync.md). Test stale revisions, pending edits, retries and distinct IDs.

## Verification and release

High risk for recovery and concurrency. Run unit, Worker and browser coverage plus normal CI, then verify against isolated staging with two browser profiles. Check ownership, keyboard focus, retry, offline edits and recovery. Use the standard release and rollback runbooks. This packet authorizes implementation and draft PR review. Staging requires operator approval, and merging releases production.

## Browser examples

The editor in Chromium with sample directory data and local setup instructions.

![My diagrams](../images/my-diagrams.png)

![Connect an agent](../images/connect-agent.png)
