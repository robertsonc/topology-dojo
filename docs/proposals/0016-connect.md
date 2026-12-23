# 0016. Connect an agent

An owner should be able to set up an MCP client from the editor and verify
the exact cloud diagram and page before asking for an edit. This browser
feature adds a File command, a workspace entry point and one setup dialog.
It keeps the [workspace authority model](0002-shared-human-agent-workspace.md)
and introduces no document fields, credentials, server routes or dependencies.

## User guide

1. Choose **File → Connect an agent…** and select your client. For Codex CLI
   or Claude Code, copy the command and run it in a terminal. VS Code and
   Cursor offer a link to review the server configuration. For ChatGPT or
   Claude on the web, copy the server URL and follow the link to add a custom
   server or connector. For other clients use Streamable HTTP and OAuth.
2. Review the requested permissions, then authorize with the GitHub account
   you use for your diagrams. Your client may require an administrator to
   enable custom servers first. Use **Connected apps** to review or revoke a
   grant. Closing this dialog leaves existing grants unchanged.
3. Open a saved cloud diagram in the hosted editor, select a page and let
   changes sync. Open **Connect an agent…** again. Read the verification
   prompt and copy it into your client. Check the reported title, page and
   revision. If they differ, stop, check the account and reopen the diagram
   before copying a fresh prompt.
4. Ask for a proposal and review it in the editor. An authorized client can
   read your account's workspaces. The prompt identifies a target without
   narrowing those permissions. Direct edits require the owner to grant a
   separate ten-minute lease on the current page. This setup needs no lease.

## Acceptance

- The editor uses the public production endpoint for setup. Only the exact
  staging origin selects staging. The server configuration carries the URL
  alone plus the client-required name and transport. External links omit
  referrers. Opening the panel sends no request to a client, creates no
  workspace, publishes no link and grants no access.
- The verification prompt is available only for a synced target on the matching
  hosted origin. It includes the workspace ID, page ID and confirmed revision.
  It instructs the client to read only the manifest, stop on mismatch and wait.
  It includes no document text. A changed target requires reviewing a fresh
  prompt before copying. Local setup remains available without an account.
- Tab stays inside the dialog. Escape and Close restore focus. Narrow screens
  can read full commands. Blocked clipboard writes leave selectable text and
  announce manual copy instructions. Closing preserves canvas state and undo.

## Validation and release

Run the connection unit tests, stylesheet checks and Chromium connection
tests. Verify installation in each supported client with a test account
before claiming live interoperability. The tests exercise link payloads and
the browser interaction without connecting an external client. Risks include
changing vendor links and account confusion. The displayed URL is the manual
fallback. This is a routine UI change with no migration or deployment action.
