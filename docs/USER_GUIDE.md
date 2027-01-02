# Topology Dojo User Guide

**Last reviewed:** 2026-11-19, for PR #328, against PR #328's branch at
`61e4d7e`. Earlier the same day PR #326 (the first part of
[proposal 0013](proposals/0013-ui-overhaul.md)) merged as `e9d0d7f`, and
pull request #327 (the command registry, the rebuilt shell and the properties
panel) merged as `d224979`; the compact layout and everything described below
as new in this review are PR #328's work, not #326's or #327's. The first review of the day (at
`d24f6a4`) checked the editor's chrome against the running app and the code:
"Editor anatomy", the properties panel, the context menus, the keyboard table
and every sentence that names where a field or a button now is. This review
re-checked, against the code and the running app (the dev server, 1,440 × 900
in both themes): the library's button names and tiles, the selection bar, the
zoom control's tooltips, the Problems dock (its footer buttons and what a jump
does), the drawers' closing rule, the new "what moved" note and **Help → What
moved**, where Find and the path bar sit, the path bar's button names, present
mode's buttons and its look in the light theme, the Share dialog's and the
shared-copy banner's button names, Display settings in a short window, the
brand accent's text colour, and the link-attachment override's two fields.
Not re-checked: the hosted pieces beyond those button names (sign-in, the
account menu, workspace and admin surfaces), anything on a touch screen, the
matching rules and ranking of Find, how long **Undo delete** stays, the node
designer and the wizards, the generated diagrams, import and export output,
the MCP sections, and the rest of the guide since the first review of the day.
A later pass the same day, after review fixes in PR #328, re-checked, at `f85fc5f`,
against the code and the running app (the dev server, both themes): the
properties toggle's words (**Hide**, **Properties**), the **Sign in** chip,
the names of the properties panel's sections, the keyboard reference's tooltip
sentence, the undo and redo keys while a menu or a dialog is open, where the
focus goes in the pages bar, the drawers on a phone at load, a window under
480px tall (360 × 225 and 320 × 256), and the brand accent's text colour.

Topology Dojo is a studio for building network-topology diagrams. A person can
edit a diagram directly on the canvas, or an MCP-capable agent can author the
same document model through tools. The browser and agent paths use the same
nodes, links, annotations, pages, validation rules, layouts, and renderers.

This guide describes the behavior implemented in this repository. The
[cloud diagram changes](proposals/0016-cloud-diagrams.md) are under review.
The menus on a deployed editor may differ until release. A hosted
deployment can disable workspaces, authoring preferences, analytics, or live
fabric connectivity. If a control or tool described here is absent, first check
whether the deployment has enabled that feature.

For product principles and technical details, see the
[README](../README.md), [design guide](DESIGN.md),
[architecture](ARCHITECTURE.md), [MCP guide](../src/mcp/README.md), and the
[export and import fidelity contract](EXPORTS.md).

## 1. Choose the right surface

Topology Dojo has several related but distinct surfaces.

| Audience                    | Surface                 | Best for                                                                    | Important distinction                                                                                                                                                              |
| --------------------------- | ----------------------- | --------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Diagram author              | Hosted browser editor   | Drawing, review, export and optional cloud storage                          | Guests can draw and export. Signing in keeps your draft local until you choose Save to cloud.                                                                                      |
| Diagram author or developer | Local browser editor    | Local editing and development                                               | Runs through Vite without hosted authentication or Worker-backed workspace, profile, admin, and share services.                                                                    |
| Link recipient              | Public shared-copy view | Reviewing or adapting an agent-published snapshot                           | No sign-in is required. The link is public, and edits go to a separate browser-local copy.                                                                                         |
| Agent operator              | Local MCP server        | Local or development-time agent authoring                                   | Uses stdio. Its private draft state is process-local, and it cannot publish hosted share links.                                                                                    |
| Agent operator              | Hosted MCP endpoint     | Durable private drafts, public snapshot publishing, and authenticated tools | Uses OAuth at the deployment's **/mcp** endpoint.                                                                                                                                  |
| Diagram owner               | Workspace               | Saving a diagram, reviewing revisions and optional agent collaboration      | Authorized clients can read cloud diagrams and propose edits. Only the owner can grant direct edits for one page.                                                                  |
| Deployment owner            | Admin dashboard         | Login, workspace, and MCP-session metadata                                  | Available only when analytics is enabled and the signed-in GitHub numeric ID matches the configured administrator. It never displays diagram contents, prompts, or tool arguments. |

### The document model

A document contains an ordered list of pages. Each page is a complete topology
frame, not a delta from the previous page. A page can contain:

- nodes;
- links;
- free-floating anchors used as link endpoints;
- zones;
- flow paths;
- policy markers;
- a caption, emphasis selection, hold duration, and cut or fade transition.

The document also carries custom node definitions, reusable stencils, layers, a
legend setting, an optional brand palette, and the optional wiring-sheet
settings (sheet frame, wire classes, tiers, and bundles). Duplicating a page deep-copies
the page so it can be edited independently.

## 2. Getting started

### Hosted editor: guest or signed in

The editor needs no account. Opening the deployment's base URL for the first
time shows the landing page; **Enter the Dojo** (_No sign-up needed_) opens
the editor as a guest. Later visits from the same browser open the editor
directly, and so does arriving through a public **/v/** share link.

As a guest you can draw, use templates and the SD-WAN generator, validate,
lay out and export. The document autosaves to this browser only. A **Sign in**
chip sits at the right end of the top bar.

Signing in adds the per-user features, which stay hidden (and
whose server routes refuse requests) until you do:

| Needs sign-in                     | Why                                         |
| --------------------------------- | ------------------------------------------- |
| Cloud diagrams and history        | Each diagram has its own workspace          |
| **Share** links                   | Published snapshots are owned and revocable |
| Hosted MCP server (`/mcp`)        | OAuth grant tied to your account            |
| **API keys** and **/connections** | Credentials and grants issued to you        |
| **Authoring preferences**         | Per-owner profile                           |

To sign in:

1. Select **Sign in** on the top bar or landing page.
2. Choose GitHub, Google, Apple or Microsoft from the options enabled on
   your deployment and complete sign-in. **Use the same method and account
   each time.** If you saved work with GitHub, choose GitHub again. Signing
   in with a different provider creates a separate account, even if both
   accounts use the same email address.
3. You return to the editor with the guest document still open. The account
   chip shows your GitHub username or your Google profile name. If Google
   supplies no name, it shows **Google account**. Open the chip to see
   **Signed in as**, **API keys**,
   **Authoring preferences**, **Theme** and **Sign out**.

To keep your current diagram across devices, choose **File → Save to cloud**
and confirm. Open **File → My diagrams…** on another device signed in to
the same account. [Cloud diagrams and workspaces](#14-cloud-diagrams-and-workspaces)
explains how to start a new diagram, recover a local draft and review edits.

Signing out ends the hosted session. Local autosave and recovery copies
can remain in the browser profile.

Your deployment may also have an external access policy.

### Delete all my data

Download any diagrams you want to keep and close other Dojo tabs. Open
the account menu and choose **Delete all my data…**. Check the provider
and handle on the confirmation page. If prompted, sign in again and
confirm within ten minutes. **Cancel** leaves everything intact.

Type **DELETE** and select **Delete all my data** to permanently remove
this account’s cloud diagrams (including archives, revisions and checkpoints),
private drafts, chats, preferences and recent activity. This revokes share
links, API keys and connected apps and signs you out on all devices.
You can sign in again to start fresh. Other provider accounts remain separate.

**Also clear this browser’s Dojo data** is optional. It removes local drafts,
recovery copies and settings for everyone using this browser profile,
including guests. Clear site data separately on other devices. Downloads
and copies already saved by others remain.

If deletion is interrupted, sign in with the same provider and account
and retry. See the [privacy policy](../privacy/index.html#contact) for retention
details or contact dojo@harnessed.cloud for help with older records.

### Local browser editor

From the repository root:

    npm ci
    npm run dev

Open **http://localhost:5173**. Local Vite development bypasses the Worker login.
Vite alone provides no hosted account, cloud storage, preferences, admin,
remote MCP or public sharing. **File → Connect an agent…** displays setup
instructions for the hosted server. It cannot verify a local diagram.

Useful local commands are:

    npm run dev
    npm run build
    npm test
    npm run lint
    npm run test:e2e

The automated browser release gate currently targets Desktop Chrome through
Playwright. The repository does not declare a broader supported-browser or
touch-editing matrix.

### Local MCP server

Install the locked dependencies, then start the stdio server:

    npm ci
    npm run mcp

Configure the MCP client to launch that command in the repository. The local
server exposes the document-authoring tools described in
[MCP workflows](#16-mcp-and-agent-workflows). Local private drafts live only for
the life of the server process unless the agent exports their JSON.

### Hosted MCP endpoint

Configure an MCP-compatible client with:

    https://<deployment-domain>/mcp

Compatible clients use the endpoint's OAuth discovery and dynamic client
registration. The user first sees a Topology Dojo consent page that names the
client and the address it redirects to. Choose the same provider you use for the editor. **Approve** continues to sign-in.
**Cancel** returns an `access_denied` error to the client. The client chose its
own name, so approve only a connection you started. When you are already signed
in to the hosted editor, an app you approved before skips the consent page.
There is no application token to paste into an ordinary client setup. Hosted
MCP drafts are isolated by your signed-in account.

**/connections** (signed in) lists the apps connected to your account, newest
first. **Disconnect** revokes an app's tokens and forgets your approval, so the
app sees the consent page again when it reconnects. A client authorized before
the consent page existed is refused on `/mcp` and has to sign in again once.

Deployment owners setting up OAuth, staging, secrets, and Durable Objects
should use the [MCP deployment guide](../src/mcp/README.md) and
[deployment runbook](DEPLOYMENT_RUNBOOK.md).

### API keys for unattended agents

When the deployment enables API keys (`API_KEYS_ENABLED`), a signed-in user
can mint a key at **/keys** (also reachable from the account menu) and hand it
to an agent that cannot complete a browser sign-in — a NetClaw instance, a
script, a CI job. The agent sends it as a bearer header:

    Authorization: Bearer tdk_<id>_<secret>

The key acts **as you**: the same private drafts, workspaces, share links, and
rate limits as your browser sign-in. Each key has a label, optional scopes
(`share`, `workspace`, `live-data` — every key can author, validate, lay out,
and render), and an optional expiry. The full key is shown once, at creation;
only a hash is stored. Revoke a key on the same page; agents using it start
receiving 401 within about a minute. Keys can be created and revoked only in
the browser — never through MCP — and only work on `/mcp`.

A minimal client configuration:

    {
      "mcpServers": {
        "topology-dojo": {
          "url": "https://<deployment-domain>/mcp",
          "headers": { "Authorization": "Bearer tdk_…" }
        }
      }
    }

## 3. Where data lives

Signing in alone does not move the open canvas into a canonical server
workspace. Use this table when deciding whether a diagram is recoverable,
shared, or public.

| Data                                      | Storage location                                                               | Who can reach it                                                      | Retention and recovery                                                                                                                                                                                                                                                           |
| ----------------------------------------- | ------------------------------------------------------------------------------ | --------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Normal browser draft                      | Browser localStorage on the current browser/profile                            | The person using that browser profile                                 | Autosaves after edits. It remains local across refresh and sign-out, subject to browser storage policy, clearing, quota, and device loss. Use **File → Download JSON** for a portable backup.                                                                                    |
| Shared-link working copy                  | A separate browser localStorage slot                                           | The person who opened the public link                                 | It does not overwrite the normal local draft. Refresh resumes the shared copy. Choose **Keep this copy** to adopt it or **Back to my document** to discard it from the canvas.                                                                                                   |
| Downloaded JSON                           | A file chosen by the browser                                                   | Anyone who receives the file                                          | Full portable document backup under the user's control.                                                                                                                                                                                                                          |
| Local MCP private draft                   | Memory in the local MCP process                                                | The connected local MCP client                                        | Treat as temporary. Export or retrieve the JSON before stopping the process.                                                                                                                                                                                                     |
| Hosted MCP private draft                  | Per-user hosted registry                                                       | The signed-in owner and that owner's MCP session                      | No user-facing automatic expiry is documented. Use My diagrams → Open and migrate to convert the draft to a workspace.                                                                                                                                                           |
| Cloud diagram (workspace)                 | Hosted per-document coordinator                                                | The authenticated owner and authorized tools operating for that owner | Revisioned and server-backed. Recent history can be compacted. Named checkpoints are capped at 12.                                                                                                                                                                               |
| Workspace offline cache and pending queue | IndexedDB in the current browser plus a lightweight local workspace pointer    | The person using that browser profile                                 | Supports reload and reconnection recovery. Do not clear site data while operations are pending.                                                                                                                                                                                  |
| Public share snapshot                     | Hosted KV and public **/v/<id>** URL                                           | Anyone with the URL; no login to view                                 | Each URL expires 30 days after publication. Publishing again creates a new URL; it does not renew the old one. The publisher can revoke with **unpublish_topology** or **Unpublish link** (signed-in `DELETE /api/topology/<id>`). Public GETs may be cached for about a minute. |
| Exported file (SVG, PNG, PDF, flipbook…)  | Downloaded file or MCP result                                                  | Anyone who receives the artifact                                      | Outside Topology Dojo after export. Handle it according to the content's sensitivity.                                                                                                                                                                                            |
| Authoring preferences                     | Hosted profile store, when enabled                                             | The owner; agents can read confirmed guidance only                    | The owner can confirm, pause, reject, or forget rules.                                                                                                                                                                                                                           |
| Login analytics                           | Hosted analytics store, when enabled                                           | The configured deployment administrator                               | Login and workspace metadata only; no diagram contents. Collection is going-forward and best-effort.                                                                                                                                                                             |
| MCP-session activity                      | Per-session `TopologyMcp` trail plus the analytics session index, when enabled | The configured deployment administrator                               | Tool name, timestamp, and coarse success/error only — never prompts or arguments. Bounded and ephemeral with the session Durable Object; going-forward, best-effort, never blocks a tool call.                                                                                   |

When you switch from a local draft to another cloud diagram, a recovery
copy stays in that browser profile under **My diagrams → Browser drafts**.
Clearing site data can remove it. Download JSON for a portable backup.

The active page number is view state, not part of the document contract. A
reloaded document normally opens on its first page.

## 4. Editor anatomy

The editor is organized into six areas and a status bar.

1. **Top bar.** From the left: the **File**, **Edit**, **View**, **Arrange**
   and **Help** menus; the document title, an editable field (the same title as
   **Document → Title** in the properties panel), with the save state beside it
   after an edit; **Undo** and **Redo**; **Tidy** with the layout menu beside
   it; **Present**; and **Export** (every export format, see
   [Save, import, export, and share](#11-save-import-export-and-share)).
   **Share** and the optional workspace and account chips are for hosted
   deployments, as is **Assistant**, where the deployment has one (see
   [Ask the assistant](#ask-the-assistant)). The account menu holds **API keys**, **Authoring preferences**,
   **Admin** (for the deployment's owner), **Theme** and **Sign out**. In a
   window 1,100px wide or less the five menus fold into one **Menu** button.
   At 1,360px or less **Assistant**, and below 1,280px **Tidy** and **Present**,
   show only their icons, so the title keeps room for a short name. In a narrower window the top bar gives up
   first the words on its other buttons, then the menu beside **Tidy**, then
   **Present**; every command it dropped is
   still in the menus (**Arrange** and **File → Present**). The title and the
   save state beside it never run under **Undo** or anything else on the bar.
   Wherever the bar is short of room, the save state shortens first: a
   save to its mark alone (**✓**), a warning to its first words
   (**⚠ not saved**, **⚠ newer copy**). Its tooltip, and what a
   screen reader says, keep the whole sentence, and pressing it still
   downloads the document or loads the other tab's copy. If the bar is still
   short, the workspace chip's name, then the account's name, the logo and
   the account chip's caret step aside; a warning keeps its words until they
   have, and only then shows its mark alone (**⚠**). On a phone the **✓** of
   a save can go too (a warning always shows). Then the report of the last
   export, beside **Export**, keeps only its icon (its tooltip, and what a
   screen reader says, keep the words). On the narrowest phones (about
   360px and below, signed in) the caret on **Export**, then **Tidy**, then
   **Redo**, then **Assistant** give way last, so the title keeps at least
   64px; the commands stay in the menus (**Arrange → Tidy**, **Edit → Redo**,
   **View → Assistant**).
2. **Left rail.** A narrow column of icon buttons. At the top are the four
   tools: **Select/move tool**, **Hand / pan tool**, **Draw link tool** and
   **Drop anchor tool** (the same four are under **Edit → Tools**). Below them
   is the **Node library** toggle. At the bottom are the **Command palette**
   and **Keyboard shortcuts** buttons.
3. **Node library.** A column docked beside the rail, headed **Library**, with
   a **Search nodes…** box above the catalog's categories. The
   document's own node types follow under **Custom**, and its stencils under
   **Stencils**. The **Design node** and **Save stencil** buttons end the list
   (they are hidden while you search). Each node type is a tile with its name
   under the icon; a long name wraps onto a second line between words and is
   never cut inside a word, and a name longer than two lines ends with an
   ellipsis. A click puts the node in the middle of the view, or beside it far
   enough from the nodes already there that the Problems panel has nothing to
   report. Hiding the library gives its width to the canvas.
4. **Canvas.** The current page, selection overlay, smart guides, link handles,
   problem badges, and three controls that float over it:
   - The **selection bar**, above whatever is selected (below it when there is
     no room above). It also avoids the nodes and links around the selection, so a
     vertical link's bar goes beside the link or past the node above it. It
     keeps clear of the box and, for a node, of the four
     quick-connect arrows around it. It appears for nodes and links, not for anchors or
     zones. For a node it holds the swatches of the chosen colour palette, a
     **More colors** arrow that opens the whole colour picker, the page-emphasis
     star, **Bring to front**, **Send to back** and **Lock**. With two or more
     nodes selected it also has the six align buttons and the two distribute
     buttons (distribute needs three nodes). For a link it starts with the
     link type and routing pickers, then the same swatches, star, stacking
     and lock buttons. Colour changes and emphasis apply to every selected
     node. **Bring to front** and **Send to back** are greyed out with more than
     one node selected. The bar hides while you drag, and the properties panel remains the
     complete surface.
   - The **zoom control**, in the bottom-right corner: zoom out, the zoom
     figure (clicking it fits the view), zoom in and **Fit view**, which does
     the same as the figure. The tooltips of **Zoom in** and **Zoom out** name
     their keys (**+** and **-**), as the tooltips of the figure and **Fit
     view** name **0**.
   - The **minimap**, which opens in a card above the zoom control.

   When the properties panel is hidden, a **Properties** button sits in the
   canvas's top-right corner to bring it back.

5. **Pages bar.** Docked under the canvas. At its left is the **Pages**
   toggle with the page count (for example "Pages 2/2"); clicking it, or
   pressing **F**, hides **Play**, the page chips and the page buttons, leaving
   the toggle and the five buttons at the right. Next come **Play** (with
   two or more pages), a chip for each page, **Duplicate page** and **Add
   page**. At its right end are five buttons: grid, snap and **Calm canvas**
   (each shows whether it is on), **Display settings**, and the minimap toggle.
6. **Properties and Problems.** A resizable right column, described in
   [The properties panel](#the-properties-panel). A **Problems** bar at its
   foot shows the validation and layout findings; click it, or the problems
   count in the status bar, to open the list. Each finding names elements by
   their label. Click one to ring every element it refers to and bring them into
   view; the properties panel switches to the Selection tab for the element it
   selects, and when the finding is about one of its fields (a wrong `opacity`,
   say) the section holding that field opens and the focus goes to it. A
   finding about a page or about the document shows the **Page** or
   **Document** tab instead (going to that page first when it is another one).
   Hover a finding and choose
   **Hide this problem** (the crossed-out eye) to hide it in this browser; the
   list then ends with "N hidden" and the buttons **Show them** (it reads
   **Hide them** while the hidden findings are listed) and **Restore all**. A
   hidden finding is still reported by `validate_topology`.

The status bar reports the active tool, cursor location, element counts, how
many are selected, history, zoom, the current error and warning counts, and a
hint for the tool in hand.
In a narrow window the cursor location, the anchor, zone and history counts
and the hint step aside, and on the narrowest phones (400px and below) the
selection count steps aside too while there are problems to show. At 340px
and below it steps aside whether or not there are problems. At any width
where the bar is too short for everything it shows, the cursor location and
the anchor, zone and history counts step aside first, then the selection
count, so the zoom keeps its value.

Many buttons show an icon and no text. This guide names such a button by its
tooltip, which appears when the pointer rests on it: **Undo** is the top bar
button whose tooltip reads "Undo (Ctrl/Cmd+Z)". A menu item is named by its
path, as **File → New**.

Use **B**, **M**, **P**, and **F** to toggle the Node library, minimap,
Properties, and pages bar; **View** lists the same toggles with a check mark
for each one that is showing. The Node library, pages bar, minimap, Problems
list, and Properties panel remember whether they were open, and the panel its
width, when browser storage is available.

In a window narrower than 1,024px (half of a laptop screen, a laptop browser
zoomed to 150% or more, a tablet or a phone) the Node library and Properties
panel are drawers over the canvas instead of columns beside it, so the canvas
keeps the whole width from the rail to the window's edge. They start closed
unless you opened them last time; **B** and **P** open and close them, and
opening one does not resize the canvas or move the drawing. A drawer opened
while the other is open closes the other on a phone (640px and below) and
wherever the two would leave less than 160px of canvas between them; the one
that closed keeps its remembered setting. On a phone this also applies when
the editor starts or the window narrows to a phone's width: a browser that
remembers both open shows the Node library and closes Properties, again
without changing either remembered setting, unless you are typing in one of
the Properties fields. Above a phone's width a browser that remembers both
open starts with both open, and widening the window from a phone's width
opens both again. In a window under 480px
tall (a phone, or a laptop browser zoomed to 300% or more) the rail scrolls,
the canvas shrinks above the pages bar, and an open drawer runs down over the
pages bar so its list keeps some height. **Fit view** fits
the drawing into the part of the canvas the open drawers leave showing, and
the zoom control and the minimap move beside an open Properties drawer.

Press **Ctrl/Cmd+K**, or choose the rail's **Command palette** button or
**Help → Command palette**, to search everything the editor can do from one
field: every command that can run now (with its shortcut), **Add** followed by
a node type (placed at the centre of the view), **Go to** followed by the
label of a node, link or zone on any page, and **Go to page** followed by its
number and name. The arrow keys move through the results, Enter runs the one
highlighted, and Escape closes the palette and puts focus back where it was.

**The "what moved" note.** A browser that used the editor before it had a
menu bar and a left rail shows, once, a small card at the bottom left of the
canvas titled **The editor has a new layout**. Its five lines say where the old
toolbar's controls went: the menus hold the File, Edit, View and Arrange
commands; the tools are on the left rail; pages, grid, snap and the minimap
are on the bar under the canvas; Properties has Selection, Page and Document
tabs; and **Ctrl/Cmd+K** finds any command. The card does not take the focus
or block the canvas or any key, and it is not shown in present mode. In a
window under 480px tall it runs the canvas's height and scrolls within
itself, and it keeps clear of the zoom control and the closed **Properties**
toggle, so both can still be pressed. **Got it** dismisses it for good in this browser; **Show shortcuts** opens the
shortcut sheet and leaves the card where it is. **Help → What moved** (or
"What moved" in the command palette) shows it again at any time. A browser
with nothing of the editor's in its storage never sees it, and a visit that
opens a shared link does not show it, so it waits for the next visit.

Two defaults changed with the new layout, and the card does not name them.
The minimap now starts closed (open it with **M**); a browser that had shown
or hidden it keeps that choice. The properties panel now starts 300px wide,
and a width remembered from before that is over 480px opens at 480px.

Use **Ctrl/Cmd+F** (or **Edit → Find…**) to find a node, link or zone on any
page. Nodes are searched by label, identifier, type, sublabel, and metadata
keys/values (find a node by the IP address, hostname, or model stored on it);
links by label, port label, identifier, type and metadata; zones by label.
Matches on the current page come first, a match on another page names its
page, and choosing one goes to that page, selects the element and centres
it. With the box empty it lists the current page's nodes.

The minimap provides an overview of content outside the current viewport.
It starts closed; open it with **M**, the minimap button at the right end of
the pages bar, or **View → Minimap**, and it stays the way you leave it.

Find and the path analysis bar sit over the canvas, centred, a little below
its top edge, and are never wider than it, so they follow the canvas as the
library and the properties panel open and close.

## 5. Build and edit a topology

### A practical first-diagram workflow

1. Choose **File → New**, or a template from **File → New from template**.
2. Set the document title (the top bar's title field, or **Document → Title**
   in the properties panel) and the page name (**Page → Name**).
3. Search the Node library and click node types to add them.
4. Move and label nodes, then connect them.
5. Add zones, flows, markers, layers, and a legend if they help explain the
   topology.
6. Run **Tidy**, **Balance**, or an **Arrange → Auto-arrange** algorithm.
7. Review **Problems** and resolve errors or relevant warnings.
8. Add pages, captions, emphasis, and playback timing if the diagram tells a
   sequence.
9. Check the save status. Use **File → Save to cloud** to keep your work in
   your account or **File → Download JSON** to keep a file.
10. Export the current page from the top bar's **Export** menu (SVG, PNG and
    the other formats; see
    [Save, import, export, and share](#11-save-import-export-and-share)), or
    publish a public share link.

### Add and move nodes

- Type in **Search nodes…** to filter by name, type, category, or known aliases.
- Click a catalog item to add it near the center of the visible page.
- **Drag a catalog item onto the canvas** to place it where you drop it. A
  ghost of the item follows the pointer. Drop it **on a link** to insert the
  node into that link: the link is marked while you are over it, and A—B
  becomes A—new—B, with both halves keeping the link's type and style and each
  end keeping its own port label and interface. Press Escape, or release
  anywhere off the canvas, to cancel. (Mouse and pen; on a touch screen tap
  the item.)
- **Double-click empty canvas** to open the quick-add picker: type to filter
  the same catalog, then press Enter (or click) to place that node exactly at
  the double-clicked point.
- **Double-click a node, link, or zone** to rename it in place: a small input
  opens over the element; Enter commits, Escape cancels. With one of them
  selected, **F2** or **Enter** opens the same input from the keyboard.
- **Hover a node** to reveal four directional chevrons beyond its connection
  dots. Click one to create a same-type node one step away in that direction,
  already linked back and ready for its label. Drag from a chevron (or a
  connection dot) and release over empty canvas to pick any type for the new
  connected node at the drop point.
- Return to **select** or press **V**, then drag a node to move it.
- Grid snapping and smart alignment/spacing guides help place nodes. Toggle the
  grid with **R** and snapping with **G**.
- Use the arrow keys for a small nudge; hold Shift for a ten-times nudge.
- Lock important items with **Ctrl/Cmd+L**, the **Lock** button on the selection
  bar or at the right of the properties panel's header, or the context menu so
  an accidental drag does not move them. With several nodes and links selected,
  the button locks them all, unless they are all locked already, when it
  unlocks them. A locked node also stays put through **tidy**,
  **balance** and **Arrange → Auto-arrange**: the other nodes make room around it.
- Use **[** and **]** for one-step stacking changes, or add Ctrl/Cmd to send an
  item fully back or front.

When multiple nodes are selected, the selection bar and **Arrange → Align**
and **Arrange → Distribute** offer:

- Align left, horizontal centers, right, top, vertical middles, or bottom.
- Distribute horizontally or vertically (three or more nodes).

**Edit → Select** grows or changes the selection, whether nodes or links are
selected:

- **Same type** and **Same color** select everything like the first selected
  node, or like the selected link. Links are compared by the colour they are
  drawn in, including one that comes from a link style or the link's type.
- **Connected nodes** adds the nodes one hop away. From a link it adds the
  nodes at its two ends first. Repeat it to go further.
- **Invert** swaps what is selected with what is not: among nodes when only
  nodes are selected, among links when only links are.

**Edit → Select all** takes everything on the page: nodes, links and anchors.
Items on a hidden layer are left out of all of these. When nodes and links are
selected together, **Delete**, **Lock** and the colour swatches apply to both,
and Shift-click takes a single link or node out.

### Resize clouds, shapes, images and text

Select one node and drag a square on a corner of its outline. The opposite
corner stays where it is.

- **Cloud**, **Overlay Cloud**, **SaaS**, rectangles, ellipses and images take
  any width and height. Hold **Shift** while dragging to keep the proportions.
- The other basic shapes keep theirs. A text box or callout changes width, and
  its height follows the text.
- Hold **Alt** to resize around the centre. **Esc** cancels the drag.
- Links on a shape or image that was given a size end at its edge.
- The dragged corner lands on the grid while snapping is on.

The same sizes can be typed under the type's own section in the panel (**Width**
and **Height**); empty the fields to go back to the default size. Device icons,
such as routers and switches, have one fixed size and show no corner squares.
Neither does an overlay cloud drawn around other nodes: they and its
**Padding** decide its size.

### Create links

There are two link gestures:

- Select **link** or press **L**, then drag from the source node or anchor to a
  different one, or click the source and then the target. The status bar says
  what the next click does. Clicking empty space cancels the pending source.
- In **select** mode, hover a node and drag from one of its connection dots to
  another endpoint.

Two nodes can have any number of links: a cable and the tunnel or routing
session that runs over it, say. Draw the next one the same way, or select the
link and press **Ctrl/Cmd+D**. It takes the routing, the pinned sides and the
bends of the one that is there and runs beside it. Then give it its own type,
colour, label and **Layer**, so the physical and the logical view can be shown
one at a time.

Select a link to edit its type, labels, endpoint/interface labels, VLAN, subnet,
bandwidth, transport, line color and opacity, routing style, corner radius,
ports, animation, direction, speed, lock state, and layer in the properties
panel's Selection tab (see [The properties panel](#the-properties-panel)) when
those fields apply.

Link routing supports straight, orthogonal, and curved styles. A link is
picked where it is drawn — click anywhere on its visible route (an orthogonal
auto-route, a curve, a fanned-out parallel link), not the straight line between
its endpoints. Use **Swap endpoints** (the context menu, or the swap button
between the **From** and **To** pickers at the top of the panel) to reverse the
endpoints and waypoint order. Use **Straighten (clear bends)** (the context
menu, or the **Straighten** button beside the waypoint count under **Routing**,
shown when the link has bends) to remove all manual waypoints.

### Move a link to another node

- **Drag an end:** select the link, then drag one of the round end handles
  (where the line meets the node) onto another node or anchor. The target is
  highlighted; release over empty canvas to cancel.
- **Pick in the panel:** the two pickers under the header of a selected link
  (their tooltips begin "Re-attach the from end" and "Re-attach the to end")
  list every node (by label) and anchor on the page; choose one to re-attach
  that end.

Either way, waypoints are kept and a pinned port on the moved end is cleared.
Self-loops are refused.

### Link anchor box

In the classic attachment a link meets the edge of the node icon, so a link
leaving the bottom of a node runs straight through its label. The **Link
anchor box** (the **Anchor box** switch in the **Links** section of the Page
tab, above Crossings) makes links attach to a box
around the node instead: the icon's hit box padded by
**Box padding** (6 px unless set; the field appears once the switch is on) on
every side, with the side that carries
the label extended past the label text. Ports pin to that box; auto endpoints
leave through its faces (round icons keep a round outline, padded, except on
the label side). Each node's **Link attachment** section (in the Selection tab)
begins with a line saying what applies to that node and where it comes from,
for example "From page: anchor box on, 6 px padding, ends distributed.", and
has an **Override for this node** switch. Switching it on shows **Box padding**
and **Distribute ends** for that node only, and the line then begins "This
node:" (a value the override leaves empty still comes from the page and says
"(from page)"). A selected node shows its anchor box as a faint dashed
outline.

The anchor box is **on, with Distribute ends, for new work**: a **new**
document, the starter templates, the SD-WAN generator, and anything an agent
creates over MCP (`create_topology`, `add_page`, `build_flow_topology`,
`create_workspace`). A page added with the pages bar's **Add page** button
follows the page you are on. Documents saved before this, the first-run
sample scene, and imported files keep the classic attachment until you turn
the switch on; nothing is re-routed behind your back.

**Distribute ends** spreads every link endpoint on a node side into evenly
spaced slots, ordered by where the links go, so a stack of links into one side
never crosses at the node; parallel links between the same two nodes then no
longer fan out on that side. Each link also gets **From side offset** / **To
side offset** (the **Side offsets** row of a link's **Routing** section, in `-1 … 1`): a fractional shift along the side
it attaches to (0 = centre, ±1 = the ends) for side ports and auto endpoints;
corner ports ignore it. A corner port (top-left and friends) is an exact pin:
a side port still moves along its side into a slot under Distribute, a corner
port never does, and Problems says so for each such link end. These fields
only take effect while the anchor box is active for that node. Documents without it render
exactly as before, and `inspect_render` / Problems measure the drawn geometry
either way. With **Distribute** on, the link ends on one side of a node are
ordered by the direction of each link, so neighbouring links fan out without
crossing at the node.

The text in a port pill is the link's **Port (A)** / **Port (Z)** label, or,
when that is empty, its **Interface (A)** / **Interface (Z)** name. Click a pill
to select its link, and double-click it to type another port label. The
interface (and optic) are edited under **Wiring** in the Selection tab. The
arrows that add a connected node keep clear of the pills.

### Anchors

An anchor is a fixed spot a link can end on where there is no device: a wall
jack, a provider handoff, the edge of the page. A flow path can pass through
one too. (To bend a link, drag its line instead: see
[Edit waypoints and labels](#edit-waypoints-and-labels).)

1. Choose **anchor** or press **A**.
2. Click the page to place the anchor.
3. Use the link tool to connect a node or another anchor to it.
4. Return to **select** to move it, or select it and edit its **Position** in
   the properties panel (which also shows how many links end on it, and a
   **Delete** button).

Lists show anchors by number ("Anchor 1"). An anchor nothing ends on is
listed in Problems: draw a link to it, or delete it.

Deleting an anchor also cleans up dependent references according to the
document's cascade rules.

### Edit waypoints and labels

1. Select a link. Its waypoint handles and midpoint **＋** handles appear.
2. Drag an existing waypoint to move a bend.
3. Drag a segment midpoint **＋** handle, or the selected link itself, to insert
   a new waypoint.
4. Double-click a waypoint to remove that bend.
5. Choose **Straighten (clear bends)** to remove every bend.

The link's center label and endpoint/interface labels can be dragged
independently. Alignment guides appear while moving labels. The **Label**
section's **Placement** compass snaps the center label to one of eight
positions around its auto position; the center cell restores auto placement.

### Select, copy, format, and delete

- Click an item to select it.
- Shift-click or Ctrl/Cmd-click to add to or remove from the selection: nodes,
  anchors and links together. (On an element with a hyperlink, Ctrl/Cmd-click
  follows the link instead.)
- With only links selected, the first one stays the primary:
  the panel shows it (its tab reads "2 links", and a line under the header says
  that type, colour, style and layer changes apply to all while everything else
  edits this one) and the canvas shows its bend handles. **Delete** removes them
  all, and changes to type, colour, wire class, line style, layer, and
  animation apply to all of them; endpoints, bends, labels, and interfaces edit
  the primary only.
- Drag on empty canvas in **select** mode to marquee-select.
- Use **Ctrl/Cmd+A** to select all nodes, links and anchors.
- Use **Ctrl/Cmd+C**, **X**, and **V** for copy, cut, and paste. A paste lands
  beside what it was copied from, at the nearest place where it crowds no
  other node; each further paste takes the next one. When that place is out of
  view (you panned away, zoomed far in, or pasted onto another page) it lands
  near the middle of the view.
- What belongs to the copied elements comes along: the links and flows that run
  between them, and the policy badges on them. So do links you selected that lead
  out of the block: they join the copies to what they joined before. After a
  **cut**, paste also puts the elements back into the zones they were cut from.
  A **copy** on the same page joins no
  zone; to copy a zone with its contents, duplicate the zone. On another page, a
  zone comes along when all of its elements do, and a zone that is already there
  takes them in.
- A link can be cut or copied on its own. Paste puts it between the same two
  ends, beside the original if that is still there, so it only works on a page
  that has both ends.
- A note over the canvas says when a paste had to leave out a link you had
  selected, because what it was connected to is not on that page.
- **Ctrl/Cmd+Shift+V** pastes **in place**: at the exact coordinates it was
  copied from. Use it to put the same device at the same position on another
  page of a flipbook.
- Right-click empty canvas and choose **Paste here** to place the copy,
  centred as a block, at that point.
- Use **Ctrl/Cmd+D** to duplicate. Copies go to the nearest clear place. With only
  links selected, each gets a second link beside it, between the same two ends.
- Copy only appearance with **Ctrl/Cmd+Alt+C**, then select compatible targets
  and use **Ctrl/Cmd+Alt+V**. **Copy format** and **Paste format** are also in
  the **More actions** menu at the right of the properties panel's header, and
  with several nodes selected the panel's **Format** section has **Copy** and
  **Paste** buttons (**Copy** needs a single node or link, so it is greyed out
  there; **Paste** puts the copied format onto the whole selection).
- Delete with Delete/Backspace or **Edit → Delete**.

Format painting copies visual fields, not element identity, endpoints,
waypoints, or labels. Deleting a node or anchor also removes or repairs
dependent links, marker targets, zone memberships, and flow routes so normal
editing does not leave avoidable dangling references.

Undo and redo are available from the top bar, **Edit**, or with **Ctrl/Cmd+Z**
and **Ctrl/Cmd+Shift+Z**. Undoing a delete selects what it brings back. Each page keeps its own edit history when switching
between pages. Page deletion has its own short-lived **Undo delete** action in
the pages bar. While a menu, the context menu, a popover such as **Display
settings**, or a dialog such as the shortcut sheet is open, the undo and redo
keys do nothing outside a text field: close it first. In a text field, here
or anywhere else, they undo and redo the typing in that field, or else in
another field of the same place: type in **Label**, press Tab and then
Ctrl/Cmd+Z in the next field, and the label goes back. They never reach a
field somewhere else, such as the document title from the properties panel,
a dialog or the command palette.

### Context menus

Right-click a node selection for:

- **Rename** (one node), **Duplicate**, **Cut**, **Copy**, **Copy as image**,
  **Copy format**, and **Paste format**;
- **Emphasize on this page**;
- **Analyze path**, when exactly two nodes are selected (see
  [Analyze a path between two nodes](#analyze-a-path-between-two-nodes));
- **Group into zone**, **Save as stencil…**, and **Add policy marker**;
- **Bring to front**, **Send to back** (stacking needs a single node), **Lock**
  or **Unlock**, and **Delete**.

Right-click a link for:

- **Swap endpoints** and **Straighten (clear bends)**;
- format painting and page emphasis;
- stacking, lock, and delete actions.

Right-click empty canvas for **Paste here**, **Paste in place**,
**Select all**, **Copy page as image**, **Tidy layout**, **Balance layout**,
**Auto-place labels**, and **Fit page to content**.

With a zone selected, and on a collapsed zone's card (which the right-click
selects), the menu starts with **Collapse zone** or **Expand zone**,
**Collapse everything inside** or **Expand everything inside**, and
**Delete** (see [Collapse a zone](#collapse-a-zone)).

Without a pointer, press **Shift+F10** or the menu key while the keyboard is
on the canvas (press Escape first if a control has focus): the menu opens on
its first item for the current selection, or for the empty canvas when nothing
is selected.

**Auto-place labels** moves each node's label (its **Placement**) to the side
crossed by the fewest links, so a hub whose links fan downward gets its name
above it. It never crowds another node or label, grows a zone into its
neighbour, or leaves the page; ties keep the label below. Labels you positioned
by hand (Label X / Label Y) are left alone, and the whole pass is one undo
step. Agents use **auto_place_labels**; generated SD-WAN fabrics are placed this
way automatically.

The context menu and the top bar's menus show each item's shortcut beside it
and grey out what cannot run on the current selection. They support Up/Down,
Home/End, typing an item's first letters, Enter, and Escape; in a menu,
Right opens a submenu and Left closes it, and on the menu bar Left and Right
move to the neighbouring menu. Dialogs keep Tab focus inside the open overlay;
Tab closes a menu. Both restore focus when closed.

### Keyboard reference

The editor itself lists its shortcuts. Press **?**, choose the left rail's
**Keyboard shortcuts** button (tooltip "Keyboard shortcuts (?)") or **Help →
Keyboard shortcuts** to open the shortcut sheet. It has one row per command
that has a key, in the groups File, Edit, Selection, Arrange, Tools, View,
Pages and Help; each row says what the command does and shows each of its
shortcuts as a key cap (a command with two shortcuts, such as redo, shows two).
After those come four more groups: Mouse and touch, Dialogs and menus,
Presentation, and Find and the node library. The table below is a summary;
where the two differ, the sheet is right. Most buttons and every menu item whose
command has a key name its first shortcut in the tooltip or beside the item.

| Keys                               | Action                                                                            |
| ---------------------------------- | --------------------------------------------------------------------------------- |
| V                                  | Select / move                                                                     |
| L                                  | Draw link                                                                         |
| A                                  | Drop anchor                                                                       |
| Space or H                         | Hand tool; drag to pan                                                            |
| Ctrl/Cmd+Z                         | Undo                                                                              |
| Ctrl/Cmd+Shift+Z or Ctrl/Cmd+Y     | Redo                                                                              |
| Ctrl/Cmd+C, X, V                   | Copy, cut, paste                                                                  |
| Ctrl/Cmd+Shift+V                   | Paste in place (same coordinates, on any page)                                    |
| F2 or Enter                        | Rename the selected node, link or zone                                            |
| Ctrl/Cmd+Alt+C                     | Copy format                                                                       |
| Ctrl/Cmd+Alt+V                     | Paste format onto the selection                                                   |
| Ctrl/Cmd+D                         | Duplicate                                                                         |
| Ctrl/Cmd+L                         | Lock or unlock                                                                    |
| Delete or Backspace                | Delete selection                                                                  |
| [ or ]                             | Send back or bring forward                                                        |
| Ctrl/Cmd+[ or Ctrl/Cmd+]           | Send to back or bring to front                                                    |
| Ctrl/Cmd+A                         | Select all                                                                        |
| Shift-click or Ctrl/Cmd-click      | Add to or remove from the selection (nodes, anchors, links)                       |
| Arrow keys                         | Nudge; Shift makes the step ten times larger                                      |
| Left/Right Arrow with no selection | Move to the previous or next page                                                 |
| Mouse wheel                        | Zoom toward the cursor (a trackpad's two-finger slide pans)                       |
| Two-finger slide (trackpad)        | Pan                                                                               |
| Pinch (trackpad), Ctrl/Cmd+wheel   | Zoom toward the cursor                                                            |
| Shift+wheel                        | Pan sideways                                                                      |
| Space-drag or middle-drag          | Pan                                                                               |
| + or = / - or \_                   | Zoom in / zoom out                                                                |
| 0 or Shift+1                       | Fit view                                                                          |
| Shift+0                            | Zoom to 100% (one page unit per pixel)                                            |
| Shift+2                            | Zoom to the selection (fit to content when nothing is selected)                   |
| Ctrl/Cmd+S                         | Save to cloud when signed in. Guests, Vite and shared copies download JSON.       |
| Ctrl/Cmd+O                         | Open a file                                                                       |
| Ctrl/Cmd+F                         | Find a node, link or zone on any page and jump to it                              |
| Ctrl/Cmd+K                         | Open the command palette                                                          |
| Double-click node/link/zone        | Rename in place (Enter commits, Escape cancels)                                   |
| Double-click empty canvas          | Quick-add: type to pick a node type, Enter places it                              |
| Ctrl/Cmd+click                     | Follow an element's hyperlink (when `href` is set)                                |
| Pinch / two-finger drag (touch)    | Zoom about and pan with the gesture                                               |
| E                                  | Collapse or expand the selected zone                                              |
| Shift+E                            | Collapse or expand the selected zone and every zone inside it                     |
| Alt-click a zone's chevron or card | Collapse or expand the zone and every zone inside it                              |
| R                                  | Toggle grid                                                                       |
| G                                  | Toggle snap                                                                       |
| M or P                             | Toggle minimap or Properties                                                      |
| B                                  | Toggle Node library                                                               |
| F                                  | Toggle pages bar                                                                  |
| C                                  | Calm canvas                                                                       |
| T                                  | Tidy layout                                                                       |
| Shift+T                            | Balance layout                                                                    |
| ?                                  | Open the shortcut reference                                                       |
| Shift+F10 or the menu key          | Open the context menu for the selection (or the empty canvas)                     |
| Escape                             | Close the open dialog or menu; otherwise clear the selection and return to Select |

Canvas shortcuts are suppressed while typing in an input and while a dialog or
menu owns focus.

Zoom deliberately does not use Ctrl/Cmd with plus, minus and zero: those stay
the browser's own page zoom, for anyone who needs the whole interface larger.

## 6. Node library and Properties

### Built-in library

The built-in library covers:

- network and edge devices such as EdgeConnect appliances, switches, routers,
  firewalls, access points, clouds, hosts, and connectors;
- application and infrastructure symbols such as apps, SaaS, servers,
  databases, identity cards, and text boxes;
- a **Callout** sticky note — a tinted folded-corner note whose text wraps
  at its width, with an optional dashed leader line pointing at a target
  element (set **Points at** in its **Callout options** section; deleting the target keeps the
  note and clears the pointer). Both callouts and text boxes take an
  optional **Body** — a long-form paragraph (up to 2000 characters, line
  breaks kept) that wraps at the note's width between the label and the
  sublabel, so a multi-sentence note no longer has to squeeze into the
  200-character label;
- a generic IT/network pack — load balancer, proxy, wireless controller,
  modem, DNS/web/mail servers, NAS, UPS, printer, IP camera, VoIP phone, IoT
  device, VM, container, Kubernetes, IDS/IPS, VPN concentrator, and user
  group — searchable by common aliases (e.g. "haproxy", "cctv", "docker");
- a **Places** group — branch office, campus, data center, and home office —
  for sites rather than devices (SD-WAN site tiles, ZTNA remote workers), in one
  shape and colour so a site never reads as an appliance; searchable by
  aliases such as "dc", "hq", or "remote worker";
- SASE, identity and operations types — SSE PoP, NAC, auth server
  (RADIUS/TACACS+), WAF, SIEM, directory, orchestrator/controller, L3 switch
  (rounded square with eight arrows, next to the router's circle with four),
  mobile, and managed endpoint — searchable by aliases such as "clearpass",
  "radius", "entra", "mist", or "byod";
- segmentation, wireless WAN and operations types — VRF (also VDOM / VSYS),
  satellite terminal, LTE / 5G router, microwave radio, console server, patch
  panel (passive: ports, no status LEDs), and PDU;
- privileged-access and threat types for SSE stories — jump host, PAM, MDM,
  attacker, infected host, file, and website. A file's or website's verdict is
  its colour: green for clean, grey for unknown, red for malicious;
- generic geometric shapes;
- an **Image** entry that opens a file picker: the picture is downscaled to a
  compact data URI (≤256KB), embedded in the document, and placed sized to its
  aspect ratio (https image URLs can also be set directly in the properties panel);
- cloud-specific gateway/router symbols for AWS, Azure, and Google Cloud;
- an **EC + Axis** variant (an EdgeConnect hosting the Axis connector as a
  container).

Built-in link types include line, tunnel, WireGuard, flow, packet, blocked,
Wi-Fi, PoE, and optical.

### The properties panel

The panel is the right-hand column (**P** shows and hides it; **Hide** at the
right of its tab row does the same). It is 300px wide at first. Drag the grip
on its left edge to resize it between 240px and 480px; the width is
remembered. Under 300px the **Hide** button shows only its icon. In a window
narrower than 1,024px the panel is a drawer over the canvas. It always leaves
at least 72px of canvas showing, so a drawer can be narrower than the width
you set. On a phone (640px wide or less) the drawer starts 240px wide and is
never wider than 280px. In a panel under 300px wide (a phone's drawer, or
the narrowest docked panel) a drop-down list such as **Status** sits under
its label, across the panel, a pair of fields takes a row each, a link's two
ends take a row each with **Swap** beside them, and the selection's type
list takes its own row under the name, so their words show in full.

**Tabs.** A row of three tabs heads the panel: the Selection tab, **Page** and
**Document**. The first tab is named for what is selected: **Node**, **Link**,
**Anchor**, **Zone**, "3 nodes" for several of one kind, "5 items" for a mix.
With nothing selected it reads **Selection** and is greyed out, and the panel
shows **Page** or **Document**, whichever you last used (the choice is
remembered in this browser). Selecting something shows the Selection tab;
clearing the selection goes back to Page or Document. A tab you pick by hand
stays while the selection stays the same, so you can edit a page setting with a
node still selected. The Left and Right arrow keys, Home and End move between
the tabs.

**Sections.** Each tab is divided into sections, each a heading with a small
caret. Click the heading to open or close it. The panel remembers, for each
section title, whether you left it open or closed, and keeps that after it
redraws and after a reload; only the title decides, so **Style** is open or
closed the same way for a node and for a link. A section that would be empty
is left out, and a count after a title (**Annotations**, **Layers**) says how
many it holds.

#### Nothing selected: the Page and Document tabs

The **Page** tab edits the page on show:

- **Page**: **Name**, **Canvas** (width × height) and **Fit to content** (it resizes the page; the zoom control's **Fit view** fits the view, and each is named within its group for a screen reader: the section, and **Zoom**).
- **Links**: how links meet nodes on this page. **Anchor box** (with **Box
  padding** and **Distribute ends** once it is on; see
  [Link anchor box](#link-anchor-box)), **Crossings** (draw a hop, an arc or a
  gap, where standard line links cross links drawn earlier, the classic "these
  wires aren't joined" notation; the choices are overlap, jump — arc and
  jump — gap) and **Port labels** (a chip beside the wire or a pill on the
  node edge).
- **Story**: the **Caption** and the **Emphasis** (see
  [Captions and emphasis](#captions-and-emphasis)).
- **Playback** (closed at first): **Hold (ms)** and **Transition**.
- **Annotations** (closed at first, with a count): the **zone**, **flow**,
  **marker**, **text** and **note** buttons and the editors for the page's zones, flow paths and
  policy markers (see [section 7](#7-zones-flows-markers-layers-and-legend)).

The **Document** tab edits the whole document:

- **Document**: the **Title**.
- **Legend**: **Show key** and **Position**, then **Columns** and **Key title**
  once the key is on.
- **Sheet** (closed at first): **Sheet frame**, and once it is on its size,
  orientation, border, top title and title block.
- **Layers**, with a count.

The brand palette is not here; it is in **Display settings**.

#### The Selection tab

The tab opens with a header. At its left is an icon for the kind of element and
its name (its label, or its identifier when it has none); under the name come
the kind and, for a node or a link, the **Type** picker. At its right are the
**Lock** button (nodes and links; **Unlock** while it is locked, and with
several selected it locks all of them unless all are locked) and **More
actions**, a menu of **Copy format**, **Paste format**, **Bring to front**,
**Bring forward**, **Send backward**, **Send to back**, **Duplicate** and
**Delete**, each with its shortcut and greyed out where it cannot run. An
anchor or zone has **More actions** and no lock button.

**One node.** The sections, in order:

- **Text**: **Label**, **Sublabel** and the **Placement** compass (a 3×3 grid:
  above, below, left, right, or a corner of the node; the centre cell is the
  default below-node label, and on basic shapes it is the label inside the
  shape; click a cell to place, double-click it to nudge the label one pixel
  that way without changing the placement). Inside it, **Fine tune** (closed
  at first) holds **Offset** (absolute X and Y offsets from the node centre
  that fine-tune a placement; blank is the placement's default) and **Label
  width**; **Label color** follows.
- **Style**: **Color**, **Status** (an operational LED at the node's corner:
  OK, warning, down, maintenance, or unknown. Down is a larger mark with a
  cross, and tints the whole node red;
  in-use statuses join the legend) and **Opacity**.
- **Link attachment**: see below.
- **Wiring** (closed): **Tier**, **Port labels** and **Port table**.
- A section named for the node's type (for example **EC options**; closed):
  the settings only that type has, such as device variant, managed/agent
  state, SaaS logo, switch ports, or text-box typography, fill, border,
  alignment, padding, and width.
- **Position and order** (closed): **Position** (X and Y) and **Arrange**, four
  buttons for **Send to back**, **Send backward**, **Bring forward** and
  **Bring to front**.
- **Data** (closed): **IP address** on devices (stored as the metadata key `ip`),
  **Metadata** (key and value, with a plus button to add
  an entry), **Link** (`href`), **Tooltip** (shown on hover) and **Layer** (a
  list of the layers the document declares). **Link** is a list too: none, a
  **Web address**, or a page of the document by its name. Ctrl/Cmd+click
  follows it in the editor. A web address is a real clickable link in SVG
  exports and public share views. A page link jumps to that page in the editor
  and in **Present**, and draw.io export keeps it as a draw.io page link. It is
  stored as `#page=<page id>`; the id is on the Page tab (**Page ID**), and a
  page's number or name typed as an address (`#page=2`) is turned into it.

Under the sections are the **Group into zone** and **Add policy marker**
buttons.

A node's sublabel wraps to up to two lines at about 26 characters (longer text
is cut with an ellipsis on the second line); the label itself wraps the same
way at 24 characters, after a `-`, `.`, `_`, `/` or `:` when a hostname has no
spaces. A name too long for two lines shows in full in a tooltip while the
pointer is on the node. **Label width** (`labelWidth` in the API, px, 40–600)
wraps both at that width instead. Zones grow around their members' labels: the zone box
encloses each member's icon and its label block at the placement actually
used (a west-placed label with a long sublabel pulls the zone's left edge out
to cover it), so `validate_topology` and `inspect_render` agree with the
drawn rectangle.

**Colour.** Every colour field is one button showing a swatch and the value
("Auto" while unset). It opens a popover with:

- a list of palettes and the swatches of the chosen one. **TIA-598 fiber
  colors** has the twelve fiber and buffer tube colours in order, **Fiber
  jackets** the usual jacket colours by fibre type, and **Color-blind safe**,
  **Spectrum** and **Greys** are there besides the editor's own. TIA-598 fixes
  its colours by Munsell notation, so the swatches are screen approximations;
- the colours of your own you used last, in this browser;
- **Hue**, **Saturation** and **Lightness** sliders, the system's colour picker
  and a hex field, for any colour at all. What is typed there is used as soon
  as it is a colour; until then the field is marked and the last colour stays;
- an **Auto** button that clears the colour.

The palette is a choice of this browser. The document stores the colour's hex
value. Escape, or a click outside, closes the popover
and focus goes back to the button.

**Link attachment.** The section opens with a line saying what applies to this
node's link ends and where it comes from: "From page: off. Links meet the icon
edge." or "From page: anchor box on, 6 px padding, ends not distributed." Under
it, **Override for this node** is a switch. Turning it on makes the line begin
"This node:" and shows **Box padding** and **Distribute ends**, side by side on one row,
for the node alone; turning it off returns the node to the page's setting. The page's
setting is the **Anchor box** switch on the Page tab (see
[Link anchor box](#link-anchor-box)).

**One link.** Under the header, two pickers name the link's two ends (**From**
and **To**) with a swap button between them. The sections:

- **Label**: **Label**, the **Placement** compass, **Ports** (the two end
  labels, A and Z) and **Size, width**.
- **Style**: **Color**, **Width, opacity** and **Dashed**.
- **Routing**: the routing style (straight, orthogonal or curved) with the
  corner radius, **Sides** (the side each end leaves from, or auto),
  **Side offsets** and **Waypoints** with the bend count and, when there are
  bends, **Straighten**.
- **Wiring** (closed): **Wire class (style)**, **Interface (A)** and **(Z)**,
  **Optic (A)** and **(Z)**, **Bundle (A)** and **(Z)**, **Bandwidth**,
  **Transport**, **VLAN**, **Subnet** and **Show metadata on wire**.
- **Animation** (closed): **Animated particles**, **Flow speed (s)**,
  **Flow particles** and **Reverse flow**.
- **Data** (closed): **Link**, **Tooltip** and **Layer**.

A selected link also takes the fields described in
[Create links](#create-links). With several links selected the tab reads "2
links" and a line under the header says which changes apply to all.

**One anchor** shows its **Position**, how many links end on it and a
**Delete** button. **One zone** shows a row of three buttons (select the
zone's members, duplicate the zone with its contents, delete it) and then its
fields: **Label**, **Sublabel**, **Description**, **Member nodes**, **Color**,
**Border**, **Padding**, **Label align**, **Label edge**, **Parent zone**,
**Map backdrop**, **Link**, **Tooltip** and **Layer**.

**Several nodes.** The header names them by their labels ("User, EC-Branch")
over the line "Selection (2 nodes)", with **Lock** and **More actions** at its
right, and the sections are:

- **Arrange**: the six **Align** buttons and the two **Distribute** buttons
  (distribute needs three nodes; the panel says so).
- **Annotate**: **Group into zone** and **Add flow path**.
- **Format**: **Copy** (greyed out: it needs a single node or link) and
  **Paste**.

With exactly two nodes (and nothing else) selected, a **Path** row under the
sections holds the **Analyze path** button (see
[Analyze a path between two nodes](#analyze-a-path-between-two-nodes)).

## 7. Zones, flows, markers, layers, and legend

### Add annotations

The **Annotations** section of the Page tab has five buttons, each a plus icon
and a word:

- **zone** — seeds a zone from all currently selected nodes;
- **flow** — seeds an ordered flow path from the selected nodes;
- **marker** — attaches a policy marker to the first selected node;
- **text** — puts free text on the page, ready to be typed into;
- **note** — puts a sticky note on the page, ready to be typed into. It is a
  text node with a fill and a border, so its colours, width and body text are
  edited like any other's.

Select the nodes before creating the annotation. A marker requires a selected
node. With nodes selected the Selection tab has the same actions: **Group into
zone** and **Add policy marker** for one node, **Group into zone** and **Add
flow path** for several. A useful flow normally requires at least two ordered waypoints.

### Zones

Zones visually group related nodes. Edit the label, sublabel, description,
member list, color, border, padding, alignment, parent zone, layer, and source
fields as needed.

**Map backdrop** draws a faint map of a business region inside the zone box:
World, North America, Latin America, Americas (AMER = North America + Latin
America), Europe, Africa, EMEA (Europe + Middle East + Africa), or Asia-Pacific.
The land is filled in the zone's colour with faint country borders, scaled to
fit the box, and never clickable. Russia is cut at 60°E on the Europe and EMEA
maps so Europe is not dwarfed; the World map shows it whole. The outlines come
from Natural Earth (public domain) and ship with the app, so nothing is fetched
and exports stay self-contained. SVG, PNG and PDF exports draw it; draw.io,
Visio and PowerPoint exports leave it out.

Zones are always the bottom layer — behind nodes, links, and anchors, for
drawing and for clicks. Anything inside a zone (including a node's label) wins
the click. Dragging from a zone's empty space moves the zone with everything in
it; **Shift**+drag there rubber-bands the nodes inside instead. A plain click
selects the zone. The selected zone shows a frame around each of its members,
and a dashed amber one around a node that stands inside without belonging to
it, which would be left behind; **Add to zone** in the panel takes it in.

Drag an edge or a corner of the selected zone to resize it. A zone always
encloses its members, so what changes is the space around them on that side:
**Padding top**, **right**, **bottom** and **left**, over the zone's **Padding**.

The membership editor uses chips. Zone membership is node-only:

- the **add…** list adds a node (anchors are not in it);
- the arrows on a chip (**Move earlier** and **Move later**) reorder it;
- the x on a chip (**Remove**) removes it.

A chip or a list entry reads as the element's label. Elements that share a
label are told apart: nodes by their second line or a number ("Router #2"),
links by their ends, ports or type. The same names appear wherever the panel
asks for an element: a marker's **On node** and **Flow path**, a zone's
**Parent zone**, a link's ends and the emphasis list.

Anchors are valid link endpoints and flow-path waypoints, but not zone members.
In a document made elsewhere that lists one as a member, validation says so.

The zone actions can select all members so they move together, or duplicate the
zone with its contents. A zone can name a parent zone for nested grouping.

#### Collapse a zone

A zone can be collapsed into a card, so a busy page reads as a few regions
until you open the one you care about. The card shows the zone's label and
sublabel and what it holds: `5 nodes`, or `2 zones, 12 nodes` for a zone with
zones inside. Both numbers count everything inside at any depth.

- Every zone has a chevron in its title strip, at the end the title leaves
  free. Click it to collapse the zone. Click the card to expand it again.
  **E** does either to the selected zone, and so does **Collapsed** in the
  zone's properties.
- **Alt-click** the chevron or the card, or press **Shift+E**, to do the same
  to the zone and every zone inside it, however many there are.
- **View → Collapse all zones** collapses every zone of the page.
  **View → Expand all zones** expands every outer zone, and the zones inside
  it too when it holds three or fewer (counted once, at the outer zone, at
  every depth). With more than three, the inner ones are left as they were.
- Each zone keeps its own state. Collapsing a zone hides the zones inside it
  and does not change them, so expanding it shows them as you left them.
- The card sits at the centre of the space the zone takes when everything in
  it is open, and nothing outside the zone moves. A zone around a collapsed
  zone shrinks to what is left: its other members and the card.

Links that cross the edge of a collapsed zone are drawn as one line per
outside end: a node, or another collapsed zone's card. A line that stands for
more than one link carries a counter (`×4`). When its links are not all of
one kind, the line is drawn in a neutral colour and the counter has a dot per
kind. Links with both ends inside the zone are not drawn. Click a merged line
to expand the zone it comes from, or both zones when it joins two cards. Flow
paths through a hidden node and policy markers on one are hidden with it.

Nothing hidden can be changed or lost while its zone is collapsed:

- dragging the card moves everything inside by the same amount;
- a link cannot be drawn to a card, and a merged line cannot be selected or
  deleted: expand the zone to work on what is inside;
- **Delete** on a card removes the zone only, as it does on an expanded zone,
  and what it held shows again;
- double-click the card to rename the zone. It stays collapsed.

A collapsed zone never opens by itself. A problem about something inside one
is counted in a badge on its card. Find rings a card that holds matches and
says how many; choosing a match inside a collapsed zone rings the card and
offers **Expand zone**, which opens every zone around the match.

`collapsed` is a property of the zone on its page, saved with the document,
so one page can be the collapsed overview and the next the detail. Agents set
it with **update_element**. Validation and **inspect_render** measure the
page as it is drawn: a hidden node is not reported as overlapping, and a card
is named as its zone.

### Flow paths

A flow path is an ordered route through nodes or anchors. The order is the
route. Select nodes in route order before choosing **flow** under
**Annotations**, or use the chip editor afterward.

Flow paths support label, color, animation style, dashed/pulse/particle
presentation, speed, direction, width, opacity, layer, source, and optional hop
metadata. Use a chip's **Move earlier** and **Move later** arrows to correct
the order. A flow stops at a place once at a time: the stop it ends on cannot
be added again, and a change that would put a stop next to itself keeps one.

Deleting a node takes it out of the flows through it, and a flow left with
fewer than two stops is deleted. Where that, or deleting a link, leaves two
stops with nothing to join them, the gap is drawn as sparse dots with nothing
moving along them, in exports too, and Problems says which two they are; click the problem to open the flow's editor.
Two stops that never had a link between them are not a problem.

The label sits on the longest drawn segment of the route, just off the wire,
in a glass pill that word-wraps at about 26 characters (set **Label width**
in px, 40–600, to wrap narrower or wider — explicit newlines are kept). The
**Label placement** compass shifts it off that spot (`labelOffset` in the
API, the same `{x, y}` a link label takes). A label that would cover a node,
a zone title or another label slides along its segment by up to two pill
widths to find clear space; link centre labels and marker labels do the same.

Each hop rides the link that joins its two waypoints, so the flow stays on a
curved, bused (waypointed), orthogonal or ported link; a pair with no
connecting link gets a straight segment between the two centres. Turn off
**Follow link geometry** (`followLinks: false` in the API) for plain straight
segments throughout; thread anchors placed along the route into the waypoints
if such a flow must still approximate one.

### Policy markers

A policy marker badges a node and can optionally associate with a flow path.
Built-in marker vocabulary includes:

- inspect, allow, deny, redirect, encrypt, decrypt, NAT, load-balance, and log;
- Windows, macOS, Linux, iOS, Android, and ChromeOS;
- agent and agentless;
- DNS, web proxy, captive portal, WAF, CASB, DLP, IPS, sandbox, ZTNA, SSO, MFA,
  and geo-block.

Edit the marker label, color, icon, target node, flow path, and alignment around
the target in the Page tab's **Annotations** section. The label hangs under the badge in a pill, up to two
lines (wrapped at **Label width** or ~26 characters; longer text is cut with
an ellipsis), and slides sideways off the node when it would cover it.

### Layers

Layers organize related visual planes. Supported kinds are **underlay**,
**overlay**, **policy**, and **service**. The base content remains present
outside declared layers.

While nothing is selected:

1. Open **Layers** on the Document tab.
2. Choose **+ Layer** to declare a new layer.
3. Use the eye control to show or hide it.
4. Use the opacity slider to dim the layer.
5. Assign nodes, links, or annotations to the layer with the **Layer** field
   (a node's or link's **Data** section, an annotation's own editor).

Layer visibility and opacity are document settings and affect rendering.
Hiding a layer takes everything on it off the canvas, together with the links
to its nodes and the legs of flows through them. Nothing hidden can be clicked
or stays selected. When Find or a problem leads to something hidden, a line
over the canvas names the layer and offers **Show layer**.

### Legend

Enable **Show key** and choose top-left, top-right, bottom-left, or bottom-right.
The generated legend travels with supported exports. **Columns** lays the
rows out across the page like a drawing sheet's Key strip, and **Key title**
adds a header. Besides node types, statuses, markers and layers, the key
lists one line sample per link style in use and one ring per LAG / ECMP
bundle kind in use (see the next section). What is on a hidden layer is not in
it, and neither is the layer.

### Wiring sheets

A print-grade physical wiring diagram (the kind a cabling crew works from)
uses conventions a plain topology does not: devices in role tiers, port
names on the device edge, LAG rings, cables coloured by media and speed with
a Key, a port table beside each device, and a title block. Every one of
them is a document field an agent can set over MCP and a human can set in the
properties panel; nothing is drawn that the document does not say.

1. **Sheet frame** (Document tab → _Sheet_). Turn on **Sheet frame**, pick a
   paper size (ANSI A–E or A4–A1; every page's canvas becomes that size at
   96 dpi, or keep _custom_), and choose border, top title and the title
   block (subtitle, Drawn by, Revision, Date, an https logo URL). PDF export
   uses the paper size. MCP: `set_sheet`.
2. **Wire classes** (link → _Wiring_ → **Wire class (style)**). A
   document declares its classes once — colour, optional width and dash —
   and each link names one; an explicit link colour still wins. The legend
   keys the classes in use. MCP: `define_link_style`, with
   `preset: "ethernet-media"` for the eleven Ethernet media classes
   (10G/25G/40G/50G/100G × DAC/SR/LR, NBASE-T).
3. **Tiers** (node → _Wiring_ → **Tier**). Declare the role
   rows top → bottom (gateways / distribution / core) and tag each node.
   The **tiered** layout (MCP `layout_topology` algorithm `tiered`; the
   editor's **Arrange → Auto-arrange** menu does not offer it) rows nodes by tier, keeps nodes that share a zone together as a group, orders each
   row so the cable fan does not cross itself, places `-01` / `-02` pairs
   symmetric about the page centre (`mirror`), pins every tiered link end to
   the face that looks at the other tier, reserves the margins the port
   tables need, and can emit one zone per tier captioned at its bottom edge
   (`tierZones`; zones gain **Label edge** top / bottom). Problems warns on
   an undeclared tier and on a link that skips a tier.
4. **Port pills** (Page tab → _Links_ → **Port labels → pill on the node edge**).
   Each endpoint label (the link's Port A / Port Z) draws as a pill on
   the node edge at the attach point, upright while there is room and rotated
   to the side when the pills of a top or bottom edge would collide, instead of a
   glass chip beside the wire. Pair it with the link anchor box's
   **Distribute ends** so pills take even slots; a node's own **Port
   labels** overrides the page. Problems warns on pills that overlap or land
   on another node. MCP: `set_page_properties` `portLabels`.
5. **Bundles** (link → _Wiring_ → **Bundle (A) / (Z)**). A
   LAG is a per-device object, so each END of a link names its bundle
   (`ae0` on each switch of an ESI-LAG; `lacp0` for both legs on a
   gateway). Two or more pills of one bundle on one node get a ring (solid
   LAG, dashed ECMP); an ICL draws no ring. MCP: `define_bundle` declares a
   name's kind (undeclared = LAG).
6. **Port tables** (node → _Wiring_ → **Port table**). A
   derived `Port | LAG | PHY | Peer|Port` table beside the node, built from
   the links that touch it (port names, bundle names, the wire class's Key
   label or bandwidth, the far device and port), sorted naturally and
   stacked in the left or right margin inside the sheet border and clear of
   the legend / title block. MCP: `set_port_table`.
7. **Chassis** (node library → _Network_ → **Chassis (1RU)**): a wide, low
   rack-unit front panel whose long edges carry the pills. Put the device
   name in **Label**, the model in **Sublabel**, and set label **Placement**
   above. The Node Designer can derive a wider one (the reference fixture
   defines a 48-port variant from it).
8. **Rounded cable corners**: an orthogonal link with a **Corner radius**
   now rounds every elbow.

`fixtures/venue-distribution-leaf.json` is a complete example built through
the authoring API by `scripts/build-wiring-sheet-fixture.ts`; open it with
**Open** to see every convention on one ANSI C sheet. Known limits: the
engine's own wire-centre labels do not avoid pills, a chip's drag handle in
the editor still sits at the classic chip position in pill mode, line jumps
skip rounded paths, and bundled ("harness") cable routing is not yet
implemented.

## 8. Validation, Problems, and layout

The Problems panel runs the same semantic and layout checks available to MCP
agents. It evaluates all pages and classifies findings as errors or warnings.
Typical findings include missing references, duplicate identifiers, invalid
values, overlap, crowding, and off-page content.

- Expand **Problems** to see details. With several pages it lists this page's
  problems and those of the document, and says how many are on other pages;
  **Show → All pages** lists them all, under each page's name.
- Select a problem to switch to its page and focus the related element when one
  is available. The properties panel shows the tab where it is fixed, opens the
  section that holds the field at fault and puts the focus on that field; for a
  problem about a page or the document it shows the **Page** or **Document**
  tab.
- Turn on-canvas problem badges on or off with **View → Problem badges**.
- Rest the pointer on a badge to read the problem; click it to open the problem
  in the list.

Rendering is intentionally tolerant of many warnings so a diagram can remain
viewable while the author fixes it. Treat errors as document defects and review
warnings for visual quality.

### Layout actions

The top bar's **Tidy** button runs tidy; the menu beside it, and
**Arrange**, hold the rest.

- **Tidy** or **T**: snap to grid, reduce overlaps, and keep the current page
  in bounds.
- **Balance** or **Shift+T**: tidy, align rows/columns, and center the result.
- **Arrange → Auto-arrange**: rebuild the current page using **hierarchical**,
  **grid**, **circular**, or **force-directed** layout. (The **tiered** wiring-sheet
  layout is available through MCP `layout_topology` only.) On a page with
  zones, each zone is arranged and moved as one block, nested zones inside
  their parent, so zones do not overlap or enclose nodes that are not theirs.
  Members of a zone with a **Map backdrop** keep their places on the map, and
  zones that share a node are laid out around it. If the nodes or the zones do
  not fit without crowding, the page grows: a long chain makes a tall page.
- Locked nodes are never moved by tidy, balance or arrange. Balance lines a
  row or column up on its locked member, and skips re-centring the page.
- **Fit page to content**: resize the page around its current content, including
  zone boxes and labels placed outside their nodes. SVG, PNG, and PDF exports
  render the page frame; if drawn content still extends past it, the export is
  widened to include it. A document with a **Sheet frame** always exports
  exactly its frame.
- **View → Fit view**, the zoom control's **Fit view** button, or **0**: change
  only the viewport so content is visible.

Tidy/Balance can grow the page when needed. Layout operations are undoable.
After any automatic arrangement, review meaningful manual routing and run
Problems again.

## 9. Pages, playback, captions, and emphasis

The pages bar under the canvas shows the current page number and total.

- Choose **Add page** (the button with a plus icon; its tooltip reads "Add
  blank page") to add a blank page.
- Choose **Duplicate page** to deep-copy the current page. The copy is named after
  it ("Overview copy").
- Click a page chip, or Tab to it and press Enter, to go to that page.
- Double-click a page name, or press F2 on its chip, to rename it.
- Drag a page chip to reorder pages.
- Use the x on a page chip (**Delete page**) to delete it. The only page
  cannot be deleted.
- If a page contains nodes, links, annotations, a caption, or emphasis, deletion
  asks for confirmation.
- After deletion, **Undo delete** remains available for about eight seconds.
  Only the most recent deleted page is recoverable this way.
- From the keyboard, the focus stays in the pages bar: **Add page** and
  **Duplicate page** keep it, deleting a page moves it to the chip that takes
  the deleted one's place, and **Undo delete** hands it to the current page's
  chip.

### Playback

When a document has multiple pages, choose **Play** in the pages bar. It
fits the view to each page, the caption included, and loops through the pages
until you end it:

- **Pause** (the same button) stays on the page shown; **Play** goes on from
  there.
- **Stop** goes back to the page playback was started on.

For each page, set:

- **Hold (ms)** — how long the page remains visible;
- **Transition** — **cut** or **fade**.

Selecting a page yourself also ends playback, on that page. During playback, a fade uses a short
visual transition; page hold duration controls when the next page starts.

### Present mode

Choose **Present** in the top bar (or **File → Present**) to play the document full-screen: every page
renders exactly as exports do (caption, legend, emphasis, fade transitions),
looping on each page's hold time. Use **←/→** (or **PageUp/PageDown**) to step manually, **Space** to
pause/resume autoplay, and **Escape** to exit. The bar at the foot of the
screen has **Previous page**, **Play or pause**, **Next page** and **Exit**
buttons, dark in both themes; the stage has the page's own background. Pages are
framed by what is drawn on them, one frame for all pages of the same size, so a
small diagram fills the screen and nothing jumps from page to page. A page with
a sheet frame, a key, a caption or port tables keeps its own frame. An element
whose **Link** is a page (see [The properties panel](#the-properties-panel)) shows a
pointer; click it, or Tab to it and press **Enter**, to go there.

While presenting you can open and close zones: click a zone's chevron, a
collapsed zone's card or a merged line (Alt-click for every zone inside too),
or Tab to a chevron or a card and press **Enter**. This changes what you see
and never the document, it pauses autoplay, and the page shows as authored
when you come back to it. A card that is itself a link to a page follows the
link; its chevron expands it.

### Captions and emphasis

With nothing selected, open the Page tab's **Story** section:

- Enter a **Caption** describing what the page shows. It appears at the bottom
  of the page and travels with supported exports.
- **Emphasis** reads "N of M": how many of the page's elements are
  spotlighted. **Choose…** opens a filtered checklist of the page's nodes and
  links; tick the ones to spotlight while other elements dim. The row under
  the pointer is ringed on the canvas.
- **Clear** restores equal prominence.

You can also select elements, right-click, and choose
**Emphasize on this page**.

### Analyze a path between two nodes

Select two nodes (click one, then Shift-click or Ctrl-click the other) and
choose **Analyze path** from the right-click menu, or the **Analyze path**
button in the **Path** row at the foot of the Selection tab. The editor traces the
routes between them over the links the page draws and spotlights the shortest: its nodes and links at
full strength, everything else dimmed. The first node you selected is the
start.

A bar over the top of the canvas says what was found, for example
`Path: User -> App · 3 hops via EC-Branch, EC-Hub`, and offers the controls
below. Those that show only an icon are named by their tooltip:

| Control                                                                           | What it does                                                                                |
| --------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| **Previous route** / **Next route** (the two chevrons)                            | Step through the alternative routes, shortest first (shown when there is more than one).    |
| **Trace the other way** (the opposed arrows; the tooltip begins with these words) | Trace the other way round. The route is the same; a flow added from it runs from the start. |
| **Emphasize**                                                                     | Keep the spotlight as this page's emphasis (one undo step).                                 |
| **Add flow**                                                                      | Add a flow path along the route, labelled with its ends and hop count.                      |
| **New page**                                                                      | Copy the page, with the route emphasized and captioned, as the next page of the flipbook.   |
| **Close path analysis** (the x) or Escape                                         | Close the bar. The spotlight goes with it.                                                  |

Tracing is a read: until you choose one of the three keep actions nothing in
the document changes, and exports and the saved file are unaffected. While the
bar is open the path is traced again after every edit, so deleting a link
shows at once what the route becomes, or that there no longer is one.

What counts as a path:

- Only what the page draws. A link on a hidden layer is not part of any
  route; when the two nodes are joined only through hidden layers the bar
  names the layers to show.
- Links run both ways, whatever their from and to. Several links between the
  same two nodes are one hop.
- A link of type **blocked**, a link or tunnel marked down, and a node marked
  down are avoided. When every route crosses one, the routes are still shown
  and the bar says so.
- When there is no path the bar says why: one of the nodes has no usable
  link, or the two sit in separate groups of linked elements.

Agents use **analyze_path** for the same answer; its `show` option
(`emphasis`, `flow`, `page`) matches the three keep actions.

## 10. Starter templates

**File → New from template** creates a new document from one of six built-in
templates:

- **Three-tier web app**;
- **SD-WAN branch**;
- **ZTNA user-to-app**;
- **Firewall + DMZ**;
- **Spine-leaf fabric**;
- **Hub and spoke**.

Starting from a template replaces the active canvas. The editor asks first,
unless the canvas is blank or still the untouched sample. Download the current
JSON first if it must be retained. If a cloud diagram is open,
finish syncing before closing its workspace and replacing the document.

### Template parameters

Four of the templates take parameters. Choosing one opens a small dialog with
a question per parameter, a live preview, and the node and link counts that
will land on the canvas. A parameter with a few values is a row of buttons; one
with a long range is a slider (drag it, or use the arrow keys). **Create
diagram** asks for the usual confirmation and then replaces the canvas;
**Cancel**, **Close** (the x in the dialog's header) or **Esc** closes the
dialog and changes nothing. The dialog opens on the template's defaults,
which build the same diagram the template built before it took parameters.

| Template           | Parameter         | Values   | Default | What it changes                                     |
| ------------------ | ----------------- | -------- | ------- | --------------------------------------------------- |
| Three-tier web app | Web servers       | 1–6      | 2       | Web servers behind the firewall                     |
|                    | App servers       | 1–4      | 1       | App servers; every web server reaches each one      |
| Firewall + DMZ     | DMZ servers       | 1–6      | 2       | Servers in the DMZ: web, mail, DNS, proxy, VPN, FTP |
|                    | Internal firewall | No / Yes | No      | A second firewall between the DMZ and the core      |
| Spine-leaf fabric  | Spines            | 1–4      | 2       | Spine switches; every leaf uplinks to each one      |
|                    | Leaves            | 2–16     | 4       | Leaf switches                                       |
| Hub and spoke      | Hubs              | 1–2      | 1       | With two hubs, every site tunnels to both           |
|                    | Sites             | 2–24     | 6       | Branch sites around the hub                         |

**SD-WAN branch** and **ZTNA user-to-app** have no parameters and start
straight away, or after the confirmation when there is work to lose.

Every combination is laid out and passes validation and the render inspection
with no problems, so there is nothing to tidy first. Two things change with
size:

- **The page grows.** A fabric with more than seven leaves, a ring that its
  sites fill, or a tall DMZ or tier stack gets a canvas larger than the
  standard 1050 × 700. A generated page that fits at 50% or more opens whole.
  A larger one opens at 60%, so its names can be read, from its top left
  corner; press **0** (**Fit view**) to see all of it.
- **Wide fans are pinned.** In a larger diagram the links of a fan or mesh
  leave from the facing sides of their nodes (a spine's bottom edge to a leaf's
  top edge) so they do not run under neighbouring nodes. They are ordinary
  links with their two sides set; change or clear them under **Sides** in the
  link's **Routing** section, like any other link.

An agent passes the same parameters to **create_from_template** (see
[MCP and agent workflows](#16-mcp-and-agent-workflows)) and gets the same
document.

### Generate an SD-WAN fabric

**File → New from template → Generate SD-WAN…** opens a wizard that builds a hub-and-spoke
SD-WAN fabric from a few choices. A live preview shows the device, tunnel and
cable counts that will land on the canvas.

**Try a hub outage example** opens a separate EdgeConnect sample. You can
try it as a guest. Choose **Hub 1**, **Hub 2** or **Both hubs** to simulate
an outage. Select **Baseline**, **Outage** and **Restored** to compare
each step. Expand **Drawing** for the actual node sequences on the page.

If both hubs fail, the drawing still connects the branches through the
Internet and MPLS symbols. Both modeled hub paths are unavailable. Actual
forwarding stays unknown because this example has no routing, policy or
traffic evidence. **Close example** or Esc returns to your wizard settings.
Esc again returns to your diagram without creating anything.

| Choice                    | Options                                                                                                                                                        |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Vendor                    | HPE EdgeConnect, Juniper SRX (Mist WAN Assurance)                                                                                                              |
| How much detail?          | Every device (appliances, transport clouds, cabling); one box per site (data-center hubs, branch-office tiles); or overview + region pages                     |
| Regions                   | 1–4; regions tile two across, each in a dashed region zone. With 3–4 regions the top row is flipped so all hubs face a central hub band                        |
| Mesh hubs across regions? | Shown with 2+ regions. Hubs always mesh within a region                                                                                                        |
| Hubs per region           | 1 or 2. Two hubs are independent appliances, not an HA pair                                                                                                    |
| Branches per region       | 1–12. With 2+ regions, each region gets its own row: a name and a branch count                                                                                 |
| WAN links per branch      | 1–3, each Internet, MPLS or LTE                                                                                                                                |
| Branch edge               | Single, or HA pair (EdgeConnect) / chassis cluster (Juniper)                                                                                                   |
| Branch LAN                | None, switch, or switch + AP (device detail and region pages)                                                                                                  |
| Cloud hub per region      | None, AWS, Azure or Google Cloud: a virtual edge (EC-V / vSRX) per region, BGP-peered with the provider's cloud router                                         |
| SSE on-ramp               | None; from branches (IPsec from every branch edge, local breakout); or via hubs (from the data-center hubs, backhaul)                                          |
| Map backdrop              | None, or each region's map behind its zone, matched by region name: North America, LATAM, AMER, Europe, Africa, EMEA, APAC and aliases (NA, APJ, Middle East…) |

**Overview + region pages** builds a page per region behind a site-level
overview. Ctrl/Cmd+click any site tile on the overview to open its region's
device page; each region page has a **◂ Overview** link back. The inter-region
hub mesh is drawn on the overview only.

The vendor decides how tunnels and HA are drawn:

- **EdgeConnect** — one underlay tunnel per _matching_ WAN label between each
  appliance pair (INET1↔INET1, MPLS1↔MPLS1) on the **Underlay** layer, which is
  hidden by default because it is dense; one bonded tunnel per appliance pair on
  the **Overlay** layer. An HA pair is two active appliances joined by an HA
  link: each circuit lands on one member and both members build tunnels.
  With one overlay in the fabric, as in every generated fabric, the overlay
  tunnels carry no label; the overlay name stays on each link as `overlay`
  metadata. With several overlays each tunnel is labelled with its own.
- **Juniper SRX** — one IPsec overlay tunnel per WAN path to each hub; there is
  no separate underlay layer. A chassis cluster is drawn as node0 and node1 with
  control and fabric links, every circuit on both nodes (reth), and tunnels
  terminated once, on node0.
- **LTE** circuits reach the hub's Internet label (`LTE1→INET1`); hubs never get
  an LTE circuit. Hubs terminate every other transport their branches use.

- **Cloud hub** — an extra hub in each region: the vendor's virtual edge,
  reachable over Internet labels only (MPLS does not reach the cloud), meshed
  with the region's other hubs. In device detail the provider's router sits
  beside it, linked by its peering: AWS Transit Gateway Connect (GRE + BGP),
  Azure Virtual WAN (EdgeConnect as an NVA in the hub; vSRX in a connected
  VNet), or Google Cloud NCC router appliance with Cloud Router (BGP). With a
  cloud hub, data-center hubs always get an Internet circuit.
- **SSE on-ramp** — one SSE PoP per region at the hub row, with IPsec tunnels on
  an **SSE on-ramp** layer: from every tunnel-terminating branch edge (both
  members of an EC HA pair; node0 of an SRX cluster) or from the data-center
  hubs.

Generated elements carry the source system `synthetic`, so they are never
mistaken for objects pulled from a live Orchestrator or Mist org. Agents use the
same generator through the **generate_sdwan_topology** MCP tool.

## 11. Save, import, export, and share

### Browser autosave and JSON

Browser edits save after a short debounce. The status area reports:

- **✓ saved** for the normal browser-local draft;
- **Saving…** while a cloud save is pending and **Saved to cloud** on confirmation;
- **✓ saved · shared copy** for an opened public snapshot;
- **⚠ not saved — download JSON** if browser storage is full or unavailable.

If storage fails, click the warning or focus it and press Enter/Space to download
the full JSON immediately.

Use the **File** menu:

- **New local diagram** (**New** for guests) starts a local document.
  **New from template** offers the starter templates and **Generate SD-WAN…**.
- **New cloud diagram…**, **Save to cloud**, **Save as a cloud copy…** and
  **My diagrams…** are available on your own document when signed in.
- **Download JSON** always saves a full copy to a file.
- **Export** holds every export format, and **Share…** (hosted deployments)
  opens the share dialog; **Present** plays the document full-screen;
- **Open…** loads a Topology Dojo JSON file, a recognized legacy Topology
  Studio save, a draw.io file, a Mermaid flowchart, or CSV data (see
  [draw.io, Mermaid, and CSV import](#drawio-mermaid-and-csv-import)).

Opening a file, starting a new document, or choosing a template replaces the
active canvas. Export first when in doubt.

When a Topology Dojo file opens with something missing, a message says what:
fields this version does not know (a newer version may have written them),
entries that could not be read, and zone members that are not on the page.
Unknown fields on a node, link or annotation are kept in the document.

Reloading the browser tab keeps the page, zoom and position you were looking
at. They belong to that tab and are not saved in the document.

### Legacy Topology Studio import

The browser and MCP **import_topology** tool can recognize a legacy Topology
Studio save and convert it. Conversion is best effort, not a byte-for-byte
migration.

The browser shows a summary and the warnings before loading.
Depending on the source document, legacy subtitle, act/choreography, glossary,
blocked-phase, unknown-type, and unsupported presentation details can be
renamed, approximated, or omitted. Review every converted page, Problems,
annotations, and exports before relying on the result.

Native files with validation errors can still load after an issue summary so
they can be repaired.

### SVG

Choose **Export → SVG** in the top bar to download the current page as
standalone vector SVG. The
export includes the current layer presentation, page emphasis, legend, and
caption. Calm canvas affects animated presentation in the SVG.

### Light and dark exports

Every image export (SVG, PNG, PDF, clipboard, selection crops, flipbook HTML)
follows the editor's theme, chosen under **View → Theme** or the account
menu's **Theme** (**Dark** or **Light**): a light canvas exports light, a dark
canvas exports dark. The light export is not just a light backdrop — the engine's
dark-tuned constants are remapped so the page reads on white: dark label
text, white cards and label chips, and accents darkened for contrast. Colours
set on your own nodes, links, zones and brand palette are left as they are,
except as text: the label of a link, port, flow, marker or zone in a color too
pale to read on white is drawn in a darker shade of it.
To get the other theme, switch the theme and export again.

Over MCP, pass `theme: "light"` to **render_svg**, **export_flipbook**, or
**export_topology** (PNG, PDF, and PowerPoint image mode); the default is
`"dark"`, the unchanged canvas look:

```json
{ "topologyId": "…", "pageIndex": 0, "theme": "light" }
```

### PNG

Choose **Export → PNG** to download the current page as a two-times static
raster,
rasterized in the browser. Agents get a server-rendered PNG from the MCP
**export_topology** tool (`format: "png"`), which also stamps the print DPI.

### PDF, clipboard, and selection exports

The top bar's **Export** menu also offers:

- **PDF (this page)** and **PDF (all pages)** (one multi-page PDF, each
  page sized to its frame, or to the sheet's paper size when a standard
  **Sheet frame** size is set). PDF export rasterizes at 2× through the same
  pipeline as PNG, so it always matches the canvas. Over MCP,
  **export_topology** `format: "pdf"` renders the same pages server-side.
- **Copy PNG to clipboard** (also on the right-click menu as **Copy as
  image** for a selection and **Copy page as image** on empty canvas).
- **Selection only → SVG** and **PNG**: a cropped export of
  just the selected nodes and the links between them.

### draw.io, Visio, PowerPoint, and Mermaid

Under **Editable, lossy** (and **Document**, for PowerPoint) the **Export**
menu also writes the formats other teams edit in. The
three office formats are editable and deliberately lossy; what each keeps and
drops is specified in the [export fidelity contract](EXPORTS.md).

- **draw.io** downloads a `.drawio` file (one draw.io page per
  page) for draw.io / diagrams.net / Confluence users. Geometry, labels,
  waypoints, colors, declared layers (as draw.io layers), zones (as
  containers), and node metadata survive; a `.drawio` file can be opened
  again with **File → Open…**. A collapsed zone is a collapsed draw.io
  container with everything still inside it; **draw.io (zones expanded)**
  writes every zone open instead.
- **Visio .vsdx** downloads an editable Visio drawing: shapes,
  glued connectors, page layers, and metadata as Shape Data.
- **PowerPoint (slide per page)** or **PowerPoint (slide per layer)** downloads a
  deck of editable shapes.
- **Mermaid** downloads the current page as a `.mmd` flowchart (graph only, no
  coordinates).

SVG, PNG, PDF, the flipbook and PowerPoint's image mode export a collapsed
zone as it is drawn. Visio, PowerPoint shapes and Mermaid always export every
zone expanded, so every node and link reaches the other tool.

Device glyph art, flow paths, policy markers, port pills and port tables, the
sheet frame, and the legend do not carry into draw.io, Visio, or PowerPoint
shapes. Agents get the same files, plus a PowerPoint image mode and a cable
schedule (CSV / XLSX), from the MCP **export_topology** tool — see
[Export files and the inline view](#export-files-and-the-inline-view).

### Flipbook HTML

The **Export → Flipbook HTML** action (and the MCP
**export_flipbook** tool — both use the same generator) returns a
self-contained HTML presentation of all pages. It includes page timing,
cut/fade behavior, looped play/pause, and page navigation. A page larger than
the window shrinks to fit above the playback bar, and on a system set to
reduce motion the pages change without fades or moving dots.

### draw.io, Mermaid, and CSV import

The **File → Open…** dialog also accepts:

- **draw.io files** (`.drawio` / `.xml`, plain or compressed): pages, layers,
  containers as zones, shapes as typed nodes, edges with waypoints, and shape
  data as metadata. What is dropped (with warnings in the confirm summary)
  is listed in the [fidelity contract](EXPORTS.md#drawio-import--migrate-existing-diagrams-in).
- **Mermaid flowcharts** (`.mmd`, or any text starting with `flowchart …` /
  `graph …`): nodes (shape brackets map to the closest vocabulary — `[(x)]`
  becomes a database, `{x}` a diamond, and so on), edges with labels,
  `subgraph … end` blocks as zones. The result is auto-laid-out following the
  diagram's direction. Unsupported syntax is skipped with warnings shown in
  the confirm summary.
- **CSV data**: either `[nodes]` / `[links]` sections (headers `id`, `label`,
  `type`, `zone`, `x`, `y`, `meta.*` and `from`, `to`, `type`, `label`,
  `vlan`, …) or a bare `from,to` edge list (endpoints become hosts). Unknown
  types fall back to host/line with line-numbered warnings. Warnings also name
  columns that are not supported (give a node column a `meta.` prefix to keep
  it as metadata), positions that were not used, and a link end that is not in
  the nodes table, which is added as a host.

The MCP **import_topology** tool accepts the same text formats via
`format: "drawio" | "mermaid" | "csv"` (or auto-detection), and returns the
same warnings.

### Public share links

On a hosted deployment, the top bar's **Share** button (shown after sign-in,
and also **File → Share…**)
opens the Share dialog: publish the current document, copy the fresh link,
and see every live link you have published — each with **Copy link** and
**Revoke link**. The dialog's one primary button is **Publish this
document**. Revoking deletes the public snapshot; edge caches can serve it
for up to about a minute. Links published before owner metadata existed
cannot be listed or revoked and expire on their original schedule.

Agents can do the same over MCP: **share_topology** publishes,
**list_shares** enumerates the owner's live links, and **unpublish_topology**
takes one down.

The hosted, remote-only MCP **share_topology** tool publishes a snapshot and
returns:

    https://<deployment-domain>/v/<id>

**This link is public:** anyone with the URL can view the snapshot for up to 30
days, without signing in.

The link:

- is public and requires no sign-in to view;
- represents the document at publication time, not a live workspace;
- expires after 30 days; publishing again creates a different snapshot and URL
  and does not extend the old URL;
- may remain in browser or edge caches for about a minute;
- can be revoked by the publisher from the Share dialog, with the
  **unpublish_topology** MCP tool (**list_shares** enumerates live links), or
  via **Unpublish link** on the shared-viewer banner
  (`DELETE /api/topology/<id>`, signed in as the same user).

Do not publish internal addresses, credentials, sensitive metadata, or policy
details unless they are approved for public access for that retention period.

When a recipient opens the link, the banner says
**Viewing a shared copy — your own document is untouched.** Their edits
autosave separately. They can:

- choose **Keep this copy** to replace their normal browser-local draft after
  confirmation;
- choose **Back to my document** to return to their prior local draft;
- choose **File → Download JSON** first to keep both as files.

While the shared copy is open, **Ctrl/Cmd+S** downloads JSON even if you
are signed in. To save it to your account, first choose **Keep this copy**,
then **File → Save to cloud**. Check the replacement prompt before continuing.

A recipient does not need an account. Without one, a **Sign in** chip sits at
the right end of the top bar, and starting a **new** document or choosing
**Keep this copy** opens a prompt: _Sign in to save to your workspace, share
links and connect AI agents._ It can be dismissed; the editor keeps working and saving to the
browser. Signing in returns to the same document.

## 12. Custom nodes and stencils

### Node Designer

Choose **Design node** at the bottom of the unfiltered Node library. The Node
Designer provides a live preview and supports:

- type name and base shape/icon;
- fill, stroke, size, stroke width, and corner settings;
- glow, highlight, inner ring, antenna, and pattern options;
- LEDs, badge, and ports.

Save the definition to add it to the current document's Node library. A type
name that a built-in or stock type already uses is refused, here and by the
agent's `define_node_type` operation. A document that arrives with one (a file,
an import, a share link) loses that definition on open, and its nodes draw as
the built-in type. Every definition is also checked on the way in: numbers are
clamped to fixed ranges, a setting that is not one of its listed values takes
its default, and fields the Designer does not have are dropped. Use the pencil control beside a custom type to edit it. Existing nodes of that type
refresh when the definition changes. Custom definitions are part of the
document JSON and therefore travel with JSON, workspace, share, and compatible
render paths.

The Designer also offers a copyable self-contained definition for reuse through
the document/API contract.

### Stencils

A stencil is a reusable group of selected nodes and the links internal to that
selection.

1. Select one or more nodes.
2. Choose **Save stencil** in the Node library or
   **Save as stencil…** in the context menu.
3. Name the stencil.
4. Click its thumbnail under **Stencils** to stamp a fresh copy centered on the
   current page.
5. Use the trash-can icon beside the stencil (**Delete stencil**) to remove
   the saved definition.

Stamped nodes and links receive fresh identifiers. Stencils belong to the
document, not to a global account library.

## 13. Display and accessibility

### View preferences

These controls are local view preferences:

- light/dark theme;
- grid and snap;
- **Calm canvas**;
- on-canvas problem badges;
- **Display settings** for **Ambient backdrop** and what the **Wheel** does;
- panel visibility and sizing.

In **Display settings**, Ambient backdrop can be **Animated**, **Static**, or
**Off**. Turning it off removes decorative drifting bits, scan lines, and radar.
Flow particles are separate; **Calm canvas** pauses glow and flow animation.
In a short window (for example 450px tall) the Display settings panel stays
inside the window, below the top bar, and scrolls inside itself.

If no Calm preference has been stored, the editor follows the operating
system's reduced-motion preference. The user can still toggle Calm afterward.

On a touch screen, a two-finger pinch zooms about the gesture's midpoint and a
two-finger drag pans; single-finger editing is unchanged. Full mobile editing
remains undeclared (see the limitations section).

**Wheel** in Display settings says what a plain wheel event does on the
canvas:

| Setting         | A mouse wheel | A trackpad's two-finger slide |
| --------------- | ------------- | ----------------------------- |
| **Auto**        | zooms         | pans                          |
| **Always zoom** | zooms         | zooms                         |
| **Always pan**  | scrolls       | pans                          |

In every setting a trackpad pinch and Ctrl/Cmd+wheel zoom toward the cursor,
and Shift+wheel pans sideways. **Auto** has to guess which device sent the
event, because the browser does not say. If the guess is wrong for your mouse
or trackpad (the wheel scrolls when you expected a zoom, or the reverse), pick
one of the other two. The choice is remembered in this browser.

The zoom percentage is the size on screen: at 100% one page unit is one
pixel, whatever the page's canvas size is.

### Brand palette

The same Display settings panel includes document-level brand palettes:
**Default**, **Azure**, **Violet**, **Amber**, **Crimson**, **Teal**, and
**Slate**, plus custom **Accent**, **Secondary**, and **Chrome (UI)** colors.

Unlike ambient and light/dark settings, a non-default brand palette is saved
in the document and travels with it. It also recolours the app chrome: the
accent, its tints on selected controls, and the ink drawn on accent-filled
buttons, which switches between dark and light to stay readable on the brand
colour. Where the accent is used as the colour of text or an icon, the editor
mixes it toward the theme's foreground until it reaches a contrast of 4.5:1
on every panel and bar, and on a selected or pressed control, so a very dark brand colour on the dark theme, or a pale one
on the light theme, still reads.

### Keyboard and focus behavior

All principal top bar, rail and pages bar actions have accessible names. Every
command on the top bar and the rail is also in a menu. The pages bar's **Add
page**, **Duplicate page**, **Play** and **Undo delete** are not in a menu,
but the command palette (Ctrl/Cmd+K) lists each of them whenever it can run. Dialogs, panels, menus,
and popovers:

- move focus into the opened surface;
- cycle focus with Tab and Shift+Tab;
- close the topmost surface with Escape;
- restore focus to the opener.

The context menu supports arrow-key navigation and Enter. Canvas shortcuts do
not fire while typing in fields or while an overlay has focus.

The only repository-configured automated browser project is Desktop Chrome.
Validate keyboard, screen-reader, contrast, and device requirements in the
actual deployment environment before declaring a broader accessibility or
browser-support commitment.

## 14. Cloud diagrams and workspaces

A **workspace** holds one cloud diagram, all of its pages and its revision
history. It belongs to your account. You can draw, save, reopen and restore
versions without connecting an agent. Saving creates no public link or lease.
An MCP client you already authorized can read your cloud workspaces and
suggest edits. Review access in **Connected apps**.

### Save or open a cloud diagram

Sign in to the hosted editor. Use **File** to choose where your
diagram lives.

- **New cloud diagram…** opens a name field with **Untitled** selected.
  Enter a name of up to 160 characters and press **Enter** or choose **Create**
  to open a blank diagram. **Cancel** or **Escape** leaves your diagram open
  without creating a cloud record.
- **Save to cloud** asks before uploading your current local draft. Once
  connected, the browser syncs edits automatically. **Ctrl/Cmd+S** performs
  the same save or requests a sync. For guests, local Vite and public shared
  copies this shortcut downloads JSON.
- **Save as a cloud copy…** names and opens an independent copy with its
  own ID and history.
- **My diagrams…** lets you find and open another diagram even while one
  is connected. You can also open it from the **Workspace** panel.

The top bar's **Local only** or **Cloud · rN** chip opens **Workspace**.
The number is the revision. Check the panel if you see **Offline** or
**Cloud · needs review**. Wait for **Saved to cloud** before switching
devices. If the canvas changes during a switch, keep the open document and
check **My diagrams** for any new cloud copy before creating another.

### Organize and recover diagrams

In **My diagrams**, **Recent** shows the most recently updated items first.
Search by title or ID across the selected list. **Show more** reveals another
20 matches. Cards show the page count, revision or legacy status and, when
available, a sketch of the first page.

- Edit the current title in the top bar. Use **Rename** on another cloud
  diagram. **Duplicate** copies the last cloud revision and leaves the current
  canvas open. Sync first if the copy should include recent changes.
- **Archive** moves the listing out of **Recent**. Choose **Archived →
  Restore** to bring it back. Archiving preserves history and existing
  access, including agent permissions. It does not revoke public links.
- Choose **Open and migrate** on a **Legacy draft** to convert a hosted MCP
  draft. Confirm the conversion. Agent reads cannot migrate a draft.
- If you open cloud diagram B over local draft A, choose **Browser drafts →
  Restore draft** on the original browser to resume A, even after reload.
  **Remove** permanently deletes that recovery copy after confirmation.
  Finish pending syncs before restoring. If local storage is full, download
  JSON and free space before switching.

### Ask the assistant

On a deployment that has the assistant turned on, **Assistant** in the top bar
opens a drawer where you can ask for changes in your own words, such as “Add a
firewall between the core and the edge”, or ask about the diagram. It is also
under **View → Assistant** and in the command palette. You need to be signed
in, and the diagram has to be saved to the cloud; the drawer offers to save it.

- **Sending.** Enter sends and Shift+Enter starts a new line. Your latest edits
  are saved first. The assistant is told which page is open and what is
  selected, so “make these red” works on a selection of up to 200 elements.
- **While it works** the drawer lists each step. You can go on editing. **Stop**
  ends the request with nothing changed, unless it is already being applied.
  Escape or the close button only closes the drawer: the request goes on, and
  its result is there when you open the drawer again.
- **The result** arrives on the canvas as one revision, whichever pages it
  touched. Your page and zoom stay as they were. Press Ctrl/Cmd+Z once, or
  **Undo** under the reply, to take all of it back.
- **After later edits,** **Undo** under a reply keeps them where they do not
  overlap. Where they do, the drawer offers **Restore the version before it**,
  which takes the later changes back too, after asking. The versions before
  the last three changed replies are kept.
- **If Ctrl/Cmd+Z cannot take a reply back,** because later changes overlap it,
  the editor says so. Pressing it again goes to your step before the reply,
  which takes both back on the page you are on.
- **If the result is not all that you asked for,** such as one data center of
  two, nothing is applied. The reply names what is missing, and the changes are
  saved as a proposal for you to review. This is checked for requests that give
  numbers of data centers, spines, leaves, hubs, or spokes.
- **What you leave open is decided for you, and told.** After building data
  centers with an SD-WAN, the reply ends with what is worth checking, such as
  two hubs in each data center and every spoke connected to every hub.
- **New links follow the ones that are there.** A spoke added to a network
  whose spokes have tunnels to the hubs gets tunnels too, on the same layers.
  Say “with a plain line” or “cable it to” for an ordinary link.
- **If you changed the same thing** while it worked, your version stays. As a
  rule nothing is applied, and its changes are saved as a proposal for you to
  review. If your edit reached the cloud only after the result, the rest of the
  result is applied and a line over the canvas says that yours was kept.

There is one request at a time, up to 6 a minute and 50 a day. A conversation
belongs to one diagram and is kept for 30 days or 50 messages; the bin button
clears it. The assistant can make mistakes, so check the result. It cannot
share, delete, or export diagrams, open other ones, or reach devices or the
internet.

From 1,440px the drawer sits beside the properties panel. In a narrower window
opening one closes the other.

### Connect an agent

1. Choose **File → Connect an agent…** or **Connect an agent…** in
   **Workspace**. Choose your client and follow its setup instructions.
   You can also copy the server URL. Opening the dialog grants no access.
2. Review the client's permissions and sign in with the same account and provider.
   **Connected apps** lets you review or revoke a grant.
3. Open the desired cloud diagram and page on the hosted editor. Let it sync,
   then reopen the dialog and review **Verify the current page**. Choose
   **Copy verification prompt** and paste it into your client. If clipboard
   access fails, copy the selected text manually.
4. Verify the reported title, page and revision before requesting an edit.
   Ask for a proposal. Stop on a mismatch and check the account and target.
   The prompt identifies one page but does not restrict account permissions.

The prompt is available for a synced target on the recognized hosted
production and staging sites. If the target changes, review the new prompt
before copying. Unusual identifiers may require manual verification. See
[client setup](proposals/0016-connect.md) and the
[workspace protocol](proposals/0002-shared-human-agent-workspace.md).

### Understand the workspace card

The active panel shows:

- workspace ID and a **copy** action;
- current revision;
- **Suggest only** policy;
- status, errors, offline state, and pending operation count;
- **Sync now**, **Reload server**, and **Close workspace**;
- live presence, when available;
- lease control;
- proposals;
- checkpoints;
- timeline.

**Sync now** is bidirectional: it pushes unsynced browser edits and, when the
server is ahead and this browser has no local changes, applies the canonical
snapshot to the canvas. That includes direct leased agent edits from
**apply_workspace_changes**. **Reload server** is the explicit discard-local
path: after confirmation it replaces the canvas with the canonical workspace.

The workspace chip changes to call attention to a conflict, proposal count, or
offline pending work. Opening it prioritizes the state that needs attention.

### Review agent proposals

Each proposal includes a title, rationale when supplied, base revision,
operation count, and operation descriptions.

1. Choose **Preview** to render before/after views of affected pages. Added,
   removed, and modified nodes, links, anchors, zones, flow paths, markers, and
   page geometry are represented.
2. Choose an operation description to locate and highlight that change in the
   preview.
3. Leave the desired operation checkboxes selected.
4. Choose:
   - **Accept all** to commit the whole proposal;
   - **Accept selected** to commit a coherent subset;
   - **Reject** to decline it.

Selective acceptance can fail if the chosen operations are not coherent—for
example, if one operation depends on an unselected creation. Review the error,
select the dependent operations together, or accept/reject the full proposal.

Proposal acceptance creates a new forward revision. It does not rewrite past
history.

#### Conflicted proposals

A proposal is checked field by field against every revision committed after
its base revision. Work on other fields rebases automatically; a field that a
later revision also wrote makes the proposal **conflicted**. The card then
names what it collided with: each conflicting target is attributed to the
last committed write behind it (its revision, operation id, the proposal it
came from when it was an accepted proposal, its author, and the committed
value for a field). A proposal that sets a field to the value the document
already carries is not in conflict on that field — identical writes commute.

When every conflicting field was last written by the **same agent's own
earlier accepted proposal**, the card offers **Accept · supersede**: the
proposal is rebased onto the current revision and its newer values replace
the agent's earlier ones. The button never appears when any of the fields was
last written by someone else (including your own direct edits) or when the
collision is with a removed page or element; those proposals still need the
agent to resubmit against the current revision. An agent can also submit a
proposal with `supersede` already set, in which case it arrives as pending
and **Accept all** applies it the same way.

### Grant direct-write authority

Without a lease, agent changes must be proposals.

Choose **Grant current page · 10 min** only when the agent should write directly
to the page currently open in the browser. The lease:

- lasts ten minutes;
- applies only to that page;
- is an authority grant, not a document-wide lock;
- can be ended immediately with **Revoke now**.

The agent should use **apply_workspace_changes** only while the matching lease
is visibly active. Other pages and expired leases remain proposal-only.

### Checkpoints

The workspace supports up to 12 named checkpoints.

1. Enter a name in **Name this checkpoint…**.
2. Choose **Save**.
3. For an existing checkpoint:
   - **Restore** applies it as a new forward revision after syncing local edits;
   - **Fork** creates a new workspace from it;
   - **Delete** permanently removes that checkpoint.

Restore does not erase the existing history. Deleting a checkpoint cannot be
undone. Agents can create and list checkpoints, but Restore, Fork, and Delete
are browser-owner actions.

### Timeline and presence

**Timeline** lists recent revisions newest-first with revision number, actor,
source, operation summary, accepted-proposal marker, and checkpoint marker.
When an agent-authored revision (leased commit or accepted proposal) can be
tied to an MCP session in which **get_authoring_guidance** succeeded _before_
that revision, the row also shows **Guidance was consulted before this edit**.
That is an honest presence signal, not a claim that the guidance caused the
edit — agents consume guidance at their discretion. Older detailed revisions
can be compacted; the panel reports the history floor when that happens.

**Present** shows connected browser editor sessions and, when reported, the page
each is viewing. MCP agents do not currently open a presence socket. Presence
is ephemeral and disappears when the connection is absent; it is not an audit
record.

### Offline editing and recovery

The browser caches the last confirmed workspace baseline and any
unacknowledged operation batch in IndexedDB. While offline:

- the chip can show **Offline · N pending**;
- edits remain in the local document;
- pending operations retry after reconnection;
- the server checks retries against the recent request cache and retained
  revision history. If the original base is too old to reconcile, recovery
  may require review.

Do not clear browser site data or replace the document while work is pending.
Download JSON as an additional backup.

A change larger than one commit allows (250 operations or 512 KiB) is sent as
consecutive commits. When the server answers and refuses the same commit three
times, sync pauses as **sync rejected** and the workspace panel shows the
server's message; **Sync now** or **Reload server** recovers. Only a network failure is
shown as offline.

If recovery finds local edits newer than the last confirmed server sync,
workspace synchronization pauses:

- **Sync local copy** treats the current browser document as the intended work
  and attempts a fresh semantic sync. Where both changed the same thing it
  replaces what you saved from another tab or had the assistant do, but not
  what a connected agent wrote;
- **Reload server** discards unsynced browser edits after confirmation and loads
  the canonical workspace;
- **File → Download JSON** before reloading if the local version might be
  needed.

After merging independent edits, the browser fetches the current cloud
version and keeps compatible edits made during the save. It pauses for
review if those edits overlap or the original state cannot be established.
A server conflict can identify the earlier write. Setting a field to its
already committed value does not create a conflict.

## 15. Authoring Preferences and Admin dashboard

### Authoring Preferences

When profiles are enabled, **Authoring preferences** in the account menu
opens **Authoring Preferences**. It contains patterns observed from corrections to
agent-authored diagrams.

Candidates do not change agent behavior on their own. The panel begins to ask
for confirmation after a repeated pattern has sufficient independent evidence.
Only rules the owner confirms are supplied to agents.

For each rule, review its directive, rationale, status, scope, supporting and
contradicting evidence counts, review warning, and staleness.

Available actions include:

- **Make this a preference…** or **Re-confirm…**;
- scope to **All my diagrams**, an offered diagram archetype, or an offered
  workspace;
- **Don’t learn this**;
- **Pause** or **Resume**;
- **Forget**.

A rejected pattern remains rejected so it is not immediately relearned;
**Forget** clears that record. A paused preference is retained but not applied.
Agents can retrieve and explain confirmed guidance, but cannot confirm,
broaden, restore, or delete owner preferences.

See the [adaptive profile design](proposals/0003-adaptive-agent-authoring-profiles.md)
for the evidence and authority model.

### Admin dashboard

**Admin** in the account menu appears only to the configured deployment owner
when analytics is enabled. The server independently enforces the permission.

The dashboard shows:

- total recorded users and logins;
- account handle, display name when available, and stable account ID;
- first-seen and last-login time;
- login count;
- expandable workspace metadata: title, page count, revision, or legacy state;
- **Agent Sessions**: recent remote MCP sessions (who, when, tool-call count)
  with drill-down into a bounded tool-call trail (tool name, timestamp, and
  coarse success/error only).

It does not expose nodes, links, annotations, document JSON, rendered diagram
contents, raw prompts, or tool arguments. Analytics are best-effort and do not
block sign-in or MCP tool results. There is no historical backfill when the
feature is first enabled. Session trails are bounded and ephemeral with the
session Durable Object; they are not a long-term audit log.

The guidance-consulted marker on a workspace timeline is not shown here; it
appears on the Workspace revision timeline for the document owner.

If the dashboard says it is disabled or unauthorized, editing and workspaces
continue normally; contact the deployment owner rather than attempting to
change document permissions.

## 16. MCP and agent workflows

The complete tool table and connection details are in the
[MCP guide](../src/mcp/README.md).

### Golden workflow for a private draft

1. Call **describe_capabilities**. Start with its compact index, then request
   full fields only for relevant types or a search query.
2. If authoring profiles are enabled, call **get_authoring_guidance** with the
   task archetype and relevant workspace ID.
3. Call **layout_guidelines** before placing a large diagram.
4. Use **create_topology**, **create_from_template**, or **import_topology**.
   **list_templates** lists each template's parameters (name, type, range,
   default); pass them as `params`, for example
   `{"template": "hub-spoke", "params": {"hubs": 2, "sites": 9}}`. For an
   SD-WAN fabric use **generate_sdwan_topology** instead.
5. Prefer one atomic **edit_topology** batch over many one-element calls. A
   private-draft batch accepts at most 200 ordered operations.
6. Call **validate_topology**.
7. Fix semantic errors and use **tidy_topology** or **balance_topology** for
   visual findings. Use **layout_topology** only when rebuilding the
   arrangement is appropriate.
8. Call **inspect_render** for a compact final visual-quality report covering
   crop, labels, link routing, and density.
9. Call **render_svg** once the inspection is clean. It returns the clean
   build by default: static, and without the renderer's unused definitions
   (`profile: "full"` returns the animated build). Use
   **export_flipbook** for all pages, **export_topology** for a file (PNG,
   PDF, draw.io, Visio, PowerPoint, Mermaid, cable schedule), **view_topology**
   to show the diagram inline in a host that supports MCP Apps, or hosted
   **share_topology** for a public snapshot.
10. Retrieve or export JSON before ending a local stdio process.

Element creation tools default to the most recently added page unless the agent
passes a page index. **render_svg** and **inspect_render** default to page zero.
Agents should target pages explicitly in multi-page work.

### Golden workflow for a shared workspace

Use **File → Save to cloud** for a browser draft or **My diagrams → Open
and migrate** for a legacy hosted draft. An agent can also use
**create_workspace** to start a new cloud diagram.

Then:

1. Use **list_workspaces** to choose a workspace.
2. Call **get_workspace_manifest** and retain the revision, page IDs/counts,
   proposal count, lease state, and operation-schema revision.
3. Call **describe_workspace_operations** only when that schema revision
   changes.
4. Call **get_workspace_changes** from the last observed revision rather than
   repeatedly loading the full document.
5. Hydrate only relevant pages/elements with
   **get_workspace_elements** (`sourcedOnly: true` lists just the elements an
   importer owns; for private drafts, `get_topology` with `sources: true` does
   the same). When document-level state matters (layers, legend, custom node
   types, palette) or the whole document is needed, **get_workspace_document**
   returns it with its revision (`summary: true` / `pageIndex` narrow it).
6. Check and render the workspace directly: **validate_topology**,
   **inspect_render**, **render_svg**, **export_flipbook**,
   **export_topology**, **view_topology**, **catalog_diff**, **get_topology**
   and **describe_capabilities** accept a workspace id. They are served from
   the workspace's current revision and report it (`workspaceRevision` on a
   JSON result; a `<!-- workspace revision N -->` comment in an SVG or
   flipbook). There is no need to rebuild a scratch topology from element
   dumps to validate or render a workspace. Writes still go through
   proposals — a mutating draft tool on a workspace id is refused.
7. Retrieve applicable **get_authoring_guidance** when available.
8. Submit a named, explained **propose_workspace_changes** batch for owner
   review. An importer converging external data uses `element.upsert`
   operations keyed by source identity; the coordinator turns each into an
   add or a patch, so repeating the import never duplicates elements. If
   someone else binds the same source while a proposal waits for review,
   accepting it reports a conflict on that source rather than adding a second
   element; the agent re-diffs and proposes again.
9. Use **apply_workspace_changes** only inside a visible, current-page lease.
10. Optionally call **create_checkpoint** before a major change; restore and
    fork remain owner actions.
11. Remember the returned revision and continue with bounded deltas.

Workspace limits include:

- at most 250 operations or 524,288 serialized bytes in an operation batch;
- at most 50 change records per bounded read;
- at most 100 elements per targeted element page;
- at most about 1.8 MiB for any single page and about 1.8 MiB for document
  metadata outside the pages;
- at most 20 unresolved proposals and 50 retained proposals; when room is
  needed, the oldest resolved proposals are pruned first;
- the most recent 500 workspace change records remain available before older
  detailed history is compacted;
- page-scoped direct-write leases;
- explicit conflict responses for incoherent or overlapping work.

### Tool groups

Ten document setters are **operations only**: `set_legend`, `set_palette`,
`set_sheet`, `define_link_style`, `define_tier`, `define_bundle`,
`set_port_table`, `define_node_type`, `set_node_metadata`, and
`set_document_title`. They are not in
the tool list an agent loads; the agent runs them as `edit_topology`
operations and reads their arguments from `describe_operations` when it needs
one. This keeps the always-loaded tool list small. Where this guide says
"MCP: `set_sheet`" (and similar), that is the operation name.

| Task                         | Principal tools                                                                                                                                                                                                                                                                                      |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Discover                     | **describe_capabilities**, **layout_guidelines**, **list_templates**                                                                                                                                                                                                                                 |
| Create/manage private drafts | **create_topology**, **list_topologies**, **get_topology**, **delete_topology**, **create_from_template**, **generate_sdwan_topology**, **import_topology**                                                                                                                                          |
| Document/page settings       | **add_page**, **set_page_properties**; operations **set_document_title**, **set_legend**, **set_palette**, **set_sheet**                                                                                                                                                                             |
| Add content                  | **add_node**, **set_node_metadata**, **add_link**, **add_anchor**, **add_zone**, **add_flow_path**, **add_policy_marker**                                                                                                                                                                            |
| Edit content                 | **edit_topology**, **describe_operations**, **update_element**, **remove_element**, **upsert_by_source**, **define_layer**, **define_node_type**, **define_link_style**, **define_tier**, **define_bundle**, **set_port_table**                                                                      |
| Check and arrange            | **validate_topology**, **tidy_topology**, **balance_topology**, **layout_topology**, **auto_place_labels**, **analyze_path**, **inspect_render**                                                                                                                                                     |
| Output                       | **render_svg**, **export_flipbook**, **export_topology**, **view_topology**, hosted **share_topology** / **list_shares** / **unpublish_topology**                                                                                                                                                    |
| Hardware catalog             | **list_hardware**, **describe_hardware**, **bind_hardware**, **assign_interfaces**, **catalog_diff**                                                                                                                                                                                                 |
| Workspace                    | **create_workspace**, **list_workspaces**, **get_workspace_manifest**, **get_workspace_document**, **describe_workspace_operations**, **get_workspace_changes**, **get_workspace_elements**, **propose_workspace_changes**, **apply_workspace_changes**, **create_checkpoint**, **list_checkpoints** |
| Preferences                  | **get_authoring_guidance**, **list_authoring_preferences**, **explain_authoring_preference**                                                                                                                                                                                                         |

### Export files and the inline view

**export_topology** returns a topology as a file. `format` is one of `png`,
`pdf`, `drawio`, `vsdx`, `pptx`, `mermaid`, or `cable-schedule`:

- PNG and PDF are rendered server-side from the same SVG the canvas shows.
  A document with a standard sheet size prints true to scale; `dpi`, `paper`,
  `orientation`, `visibleLayers`, and `theme` adjust the result.
- draw.io, Visio, and PowerPoint files are editable and documented-lossy;
  PowerPoint takes `slides: "pages" | "layers"` and
  `pptxMode: "shapes" | "image"`.
- `cable-schedule` writes one row per link (both ends' device, model,
  interface, and optic, plus media, speed, bundle, layer, and notes) as CSV
  or, with `scheduleFormat: "xlsx"`, XLSX. It is available only through MCP.

The local stdio server can write the file to disk with `outputPath`, confined
to `TOPOLOGY_DOJO_EXPORT_DIR` (default: the server's working directory). The
hosted server returns files as embedded resources.

**view_topology** shows the diagram inline in MCP hosts that support MCP Apps:
pan, zoom, page switching, layer toggles, light/dark, full screen, and
downloads in every export format, without the file passing through the model.
In other hosts it returns a one-line summary only.

Per-format fidelity is in the [export fidelity contract](EXPORTS.md); tool
parameters are in the [MCP guide](../src/mcp/README.md#exports).

### Hardware catalog and wire sheets

The MCP servers carry a hardware catalog of real device models (panel
geometry, interface names, speeds, optics). It is an agent-side capability:
the browser editor has no catalog and draws these pages as ordinary logical
pages. Its **Problems** panel cannot judge the wiring of devices bound to a
model, and says so; the assistant and connected agents can
(**validate_topology**).

1. **list_hardware** / **describe_hardware** find a model and its interfaces.
2. **bind_hardware** binds a node to a model (`sku`, `stackMembers`, `face`).
3. **assign_interfaces** plans free, compatible interfaces for the links on
   bound nodes; pass `apply: true` to write the plan.
4. **validate_topology** then checks cabling on bound nodes (unknown or
   reused ports, optic / cage / media / speed mismatches, bond rules) and
   reports rule-coded errors, warnings, and notes.
5. **set_page_properties** with `view: "wiresheet"` draws bound nodes as their
   real panels with cables at the true port positions in server renders
   (**render_svg**, **export_topology**, **view_topology**,
   **export_flipbook**).
6. **export_topology** `format: "cable-schedule"` produces the installer's
   cable list; **catalog_diff** reports what a catalog upgrade would change.

The tool inputs, rule codes, scale rules, and honesty marks (`SCHEMATIC`,
`NOT TO SCALE`) are in the
[MCP guide](../src/mcp/README.md#hardware-catalog-bind-assign-validate); the
catalog's contents and provenance are in the
[catalog README](../catalog/README.md).

### Conditional EdgeConnect live-data tools

Live fabric tools appear only when a TopologyProvider is configured (an API key
additionally needs the `live-data` scope). Their absence is normal and does not mean the core MCP server is unhealthy.

Available conditional tools are:

- **describe_data_source**;
- **list_appliances** and **list_tunnels**;
- **get_overlay_policies**;
- **list_flows** and **get_flow_details**;
- **build_flow_topology**.

For local demo/development with no fabric access:

    TOPOLOGY_PROVIDER=mock npm run mcp

For EdgeConnect, the process or hosted deployment must supply:

    LIVE_DATA_ENABLED=true
    ORCH_BASE_URL
    ORCH_API_KEY

`LIVE_DATA_ENABLED` is opt-in (only the literal `true` enables). Secret
presence alone does not register the tools. The API key is an environment
secret, never a tool argument. When enabled, every authenticated MCP
session on that deployment can query the connected fabric unless
`LIVE_DATA_GITHUB_IDS` restricts the grant — see the MCP README and
`DEPLOYMENT_RUNBOOK.md`. The provider talks
to EdgeConnect Orchestrator rather than directly to appliances. A fabric-wide
query can skip an individually unreachable appliance; a request explicitly
targeting that appliance reports the error.

**build_flow_topology** creates a fresh document from the selected fabric and
flows, including layers, zones, tunnels, animated paths, and markers, then
layouts, tidies, and validates it. Review the resulting Problems and
**inspect_render** report like any agent-authored diagram.

The checked-in deployment configuration does not prove that an Orchestrator is
currently connected. Confirm activation and the supported Orchestrator release
with the deployment operator before promising live-data availability.

## 17. Troubleshooting and recovery

### The save indicator says “⚠ not saved — download JSON”

Browser storage is unavailable or full. Click the warning immediately to
download JSON. Free storage or change the browser policy, then make another edit
and verify **✓ saved**. Do not trust a refresh until a backup exists.

### A public link says the topology was not found

The ID can be incorrect, the snapshot can have expired after 30 days, or the
stored value can be unavailable. Ask the publisher to publish a new snapshot.
There is no recovery from the public URL alone after expiry.

### Opening a shared link seems to replace my canvas

The canvas changes, but the banner indicates that the shared copy is in a
separate autosave slot. Choose **Back to my document** to return. Choose
**File → Download JSON** before **Keep this copy** if both versions are needed.

### The editor reports an invalid JSON file

Confirm the file is a Topology Dojo document or recognized legacy Topology
Studio save. Do not rename arbitrary JSON to make it importable. If a native
document loads with issues, open Problems and repair reported identifiers,
references, values, or geometry before exporting it again.

### A converted legacy file has warnings

This is expected for unsupported legacy presentation concepts. Keep the
original file, download the converted Topology Dojo JSON separately, and
visually review every page, annotation, label, link route, and export.

### Nodes overlap or content is off-page

Open Problems, then try **tidy**. Use **balance** for a regular row/column finish
or an **Arrange → Auto-arrange** algorithm when the whole layout can be rebuilt. Finish with
**fit to content**, inspect important manual routes, and check Problems again.

### PNG export fails

**Export → PNG** rasterizes in the browser. Try **Export → SVG** as a
lossless fallback and verify the current page renders. If the browser still
cannot create the raster, an MCP agent can render the same page server-side
with **export_topology** `format: "png"`.

### Cloud diagrams are missing or disabled

Workspace controls require the hosted Worker, a signed-in account, and a
deployment where workspaces are enabled. Local Vite editing still autosaves,
but it cannot emulate the hosted workspace service by itself.

### There is no Assistant button

The deployment has not turned the assistant on, or the editor is running
without the hosted Worker (a local Vite server).

### Workspace shows a conflict

Open the chip and read the error before choosing a side. Download JSON first if
there is any doubt. Use **Sync local copy** to preserve and reapply browser work,
or **Reload server** to discard unsynced browser edits and adopt the canonical
version. Same-field and delete/edit conflicts require an explicit decision.

### The browser is offline with pending changes

Keep the tab/profile data intact. The pending batch is cached and retries after
reconnection. If the pending count does not clear, open **Workspace** and
choose **Sync now**. Download JSON before clearing site data or switching
devices.

### A proposal cannot be partially accepted

The selected subset is likely incoherent. Select all mutually dependent
operations, choose **Accept all**, or reject the proposal and ask the agent for
smaller independent proposals.

### A workspace tool rejects a legacy topology ID

Choose **File → My diagrams… → Open and migrate** and approve the conversion.
Only the browser owner can migrate a legacy draft.

### Preferences or admin are unavailable

Those features are independently gated. Their absence does not affect ordinary
editing. Ask the deployment owner whether profiles or analytics are enabled and
whether the signed-in identity has the required role.

### Live-data tools are missing

Confirm **TOPOLOGY_PROVIDER=mock** for a local fixture, or
`LIVE_DATA_ENABLED=true` plus both Orchestrator environment values
(`ORCH_BASE_URL`, `ORCH_API_KEY`) for EdgeConnect. If the flag or either
value is absent, the live tools are deliberately not registered. On a hosted
deployment, `LIVE_DATA_GITHUB_IDS` can also restrict them to listed owners.

### Authentication loops or fails

For the hosted editor, sign out and retry **Sign in** with the same provider. For MCP,
remove the stale client authorization and reconnect so OAuth discovery runs
again; **/connections** can disconnect the app on the server side too. A
`401 invalid_token` that says the authorization has been revoked means the
grant was disconnected or predates the consent page: reconnect the client. For an API key that suddenly returns 401: check it was not revoked or
expired on **/keys**, that the deployment still has `API_KEYS_ENABLED`, and
that the client sends it only as an `Authorization: Bearer` header on `/mcp`;
repeated wrong-key attempts from one address are refused for about five minutes (a best-effort brake on guessing, not an exact quota). Deployment operators should verify the provider callback, secrets,
KV bindings, and authenticated readiness checks using the
[deployment runbook](DEPLOYMENT_RUNBOOK.md).

## 18. Current limitations and privacy notes

- **Public means public.** A share snapshot needs no authentication to view and
  can contain the full topology, metadata, addresses, zones, and policy details.
- **Share revocation is owner-only.** The publisher can unpublish a link (the
  Share dialog, `unpublish_topology`, or signed-in `DELETE /api/topology/<id>`).
  Snapshots still expire after 30 days. Public GETs may be cached for about a
  minute. Snapshots published before owner metadata existed cannot be listed
  or revoked this way.
- **Share is a snapshot.** It is not live collaboration. Publish a new snapshot
  after changes.
- **The assistant sends your diagram to a model.** What you ask, and the parts
  of the open diagram it reads, go to Cloudflare Workers AI. Nothing is sent
  until you send a message. Conversations are stored with the deployment for up
  to 30 days; the administrator sees tool names, counts and outcomes, not the
  messages.
- **An API key is your identity.** Anyone holding it can act as you on `/mcp`
  within the key's scopes until it expires or is revoked. Prefer a scoped,
  expiring key per agent; revocation propagates within about a minute.
- **API-key sessions are visible in the same places as OAuth sessions.** The
  admin session index and activity trail record them under your identity
  (metadata only); the key itself is never logged.
- **Editable exports are lossy.** draw.io, Visio, and PowerPoint shape exports
  keep structure and geometry but drop device glyph art, flow paths, policy
  markers, port pills and tables, the sheet frame, and the legend; see the
  [export fidelity contract](EXPORTS.md).
- **Wire sheets are server-rendered.** Hardware binding and `view:
"wiresheet"` pages are driven through MCP; the browser editor has no
  hardware catalog and draws those pages as logical pages.
- **Clipboard and selection-only exports are browser-only**, and the cable
  schedule is MCP-only.
- **Local autosave stays in the browser.** Save to cloud for another device,
  or download JSON for a portable backup.
- **Local MCP drafts are temporary.** Preserve JSON before ending the stdio
  process.
- **Workspaces are owner-scoped.** The current model does not provide
  organization ACLs, multiple co-owners, or CRDT-style multi-master merging.
- **Leases are narrow.** They last ten minutes and apply only to the current
  page.
- **History is bounded.** Recent workspace revisions can compact, and a
  workspace holds at most 12 named checkpoints.
- **Preferences are advisory and gated.** They are learned only from repeated
  corrections, only confirmed rules reach agents, and they do not guarantee a
  particular agent result.
- **Admin analytics are metadata-only but still identity data.** When enabled,
  the deployment stores account identity, login/workspace metadata, and bounded
  MCP-session activity (tool names, timestamps, coarse success/error). The
  administrator cannot inspect diagram contents, prompts, or tool arguments
  through the dashboard. Agent-session trails are not a complete historical
  audit log.
- **Legacy import can lose concepts.** Keep the source and review conversion
  warnings.
- **Live EdgeConnect support is conditional.** Tool registration and real
  release compatibility must be verified per deployment.
- **Browser/device support is not broadly declared.** Automated browser
  coverage is currently Desktop Chrome. Do not assume full mobile/touch or
  cross-browser support without deployment-specific testing.
- **The retired beat/choreography core is not active.** Current storytelling is
  page-based flipbook playback.

For operational privacy, incident response, and recovery behavior, use the
[deployment runbook](DEPLOYMENT_RUNBOOK.md) and [rollback guide](ROLLBACK.md).

## 19. Related documentation

- [README](../README.md) — product model, entry points, and repository map.
- [MCP guide](../src/mcp/README.md) — remote/local setup and complete tool
  reference.
- [Exports and imports](EXPORTS.md) — per-format fidelity contract.
- [Hardware catalog](../catalog/README.md) — catalog data, tools, and
  provenance.
- [Design](DESIGN.md) — product principles.
- [Architecture](ARCHITECTURE.md) — document, renderer, Worker, and workspace
  architecture.
- [Roadmap](ROADMAP.md) — shipped and planned work.
- [Capability matrix](CAPABILITY_MATRIX.md) — implementation status by surface.
- [QA test plan](launch-readiness/QA_TEST_PLAN.md) — living functional,
  non-functional, and release-gate coverage.
- [UAT plan](launch-readiness/UAT_PLAN.md) — persona-based acceptance journeys.
- [Traceability matrix](launch-readiness/TRACEABILITY_MATRIX.md) — capability,
  guide, QA, UAT, and release-evidence mapping.
- [Shared workspace proposal](proposals/0002-shared-human-agent-workspace.md) —
  revision, operation, proposal, lease, conflict, and migration contracts.
- [API key auth proposal](proposals/0005-api-key-auth.md) — user-tied keys
  for unattended agents on the hosted MCP endpoint.
- [Importer sync ergonomics proposal](proposals/0006-importer-sync-ergonomics.md)
  — `element.upsert` for workspaces, sourced-element listings, upsert outcomes.
- [Wiring-diagram conventions proposal](proposals/0008-wiring-diagram-conventions.md)
  — tiers, port pills, bundles, link key, port tables, and the sheet frame.
- [SD-WAN generator proposal](proposals/0010-sdwan-generator.md) — the
  vendor-aware generator behind **Generate SD-WAN…** and
  **generate_sdwan_topology**.
- [Adaptive preferences proposal](proposals/0003-adaptive-agent-authoring-profiles.md)
  — preference evidence, confirmation, scope, and agent guidance.
- [Deployment runbook](DEPLOYMENT_RUNBOOK.md) — staged deployment and service
  verification.
- [Rollback guide](ROLLBACK.md) — rollback and forward-recovery procedures.
