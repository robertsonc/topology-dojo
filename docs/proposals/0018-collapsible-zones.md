# 0018 · Collapsible zones

A zone can be collapsed into a card that shows its label, its sub-label and
what it holds. The nodes and links inside are hidden, and the links that
cross its edge are drawn as one line per outside end, with a counter. A busy
page reads as a few regions until the reader opens the one they care about.

**Status:** built. The behaviour below was agreed on 2027-01-01 against the
[clickable mock](0018-collapsible-zones-mock.html). The mock is a hand-drawn
sketch in the app's visual language, not the renderer. The points no answer
covered were decided by inference from the agreed answers; they are marked
_(assumed)_ and listed under [Assumptions](#assumptions). What building it
settled, and where it differs from the draft, is under
[As built](#as-built).

## What the user sees

### Collapsing and expanding

- Every zone has a chevron in its title strip. A click on it collapses the
  zone; a click on the card's chevron, or anywhere on the card, expands it.
  Double-click stays what it is today: rename in place.
- **Alt-click** does the same to the zone and to every zone inside it, all
  one way, however many there are.
- A click on a merged line expands the collapsed zone it comes from, and
  both zones when the line joins two cards. The line itself shows no detail:
  the links, their labels and their ports are behind the expanded view.
- **Collapse all** collapses every zone on the page. **Expand all** expands
  every outer zone, and the zones inside it too when it holds three or
  fewer. With more than three, the inner ones are left as they were. The
  count is taken once, at the outer zone, and takes in the zones inside it
  at every depth.

### The card

- The label and the sub-label, centred, in the zone's colour.
- Beneath them, what the zone holds: `5 nodes` for a zone of nodes,
  `2 zones, 12 nodes` for one with zones inside. Both numbers count
  everything inside at any depth.
- The card is sized to its text. It can be wider than a small zone was when
  expanded; that is accepted for now.
- The card sits at the centre of the zone's fully expanded frame, so it is
  in the same place whatever the state of the zones inside it. Nothing
  outside the zone moves.

### Nested zones

Each zone keeps its own collapsed or expanded state. Collapsing a zone hides
the zones inside it and does not change their state, so expanding DATACENTER
shows EAST-DC and WEST-DC as they were left: one collapsed and one expanded,
if that is how they were.

When a zone inside an expanded zone collapses, the outer frame shrinks
around what is left: the remaining members and the inner zone's card.

### Lines

For each link, each end is drawn as the outermost collapsed zone that holds
it, or as the node itself when no zone around it is collapsed.

| Ends as drawn            | What is drawn                                     |
| ------------------------ | ------------------------------------------------- |
| Both are nodes           | The link, unchanged                               |
| Both are the same card   | Nothing                                           |
| A card and anything else | One line for all the links between those two ends |
| Two different cards      | One line for all the links between the two zones  |

A line that stands for more than one link carries a counter (`×4`). Links of
different types between the same two ends are still one line with one
counter: the line is drawn in a neutral colour, and the counter carries one
dot per link type, in that type's colour. A line whose links are all of one
type keeps that type's colour.

The other end is always what is drawn there, a node or a card, never an
expanded zone's frame: with AMER collapsed and EMEA expanded, AMER has one
line to `emea-hub01` and another to `emea-hub02`.

### Something inside needs attention

A collapsed zone never opens by itself. When the Problems panel or Find
points at something hidden inside one, the card is flagged: a count badge
for problems, a ring and a match count for Find. The reader decides whether
to open it.

### Editing a collapsed zone

Nothing hidden can be changed or lost from the collapsed view. Its detail is
behind the expanded view, and so are the edits to it.

- The card is the container of everything inside it. Dragging the card moves
  every node and zone inside by the same amount, as dragging an expanded
  zone by its empty space does today.
- A link cannot be drawn to a card. To connect something inside, expand the
  zone first.
- No merged line can be deleted: not one between two cards, not one from a
  card to a node, and not one that stands for a single link _(assumed)_.
  The links are deleted from the expanded view.
- **Delete** on a card does what it does on an expanded zone today: it
  removes the zone and leaves its contents, which show again because
  nothing collapses them any more _(assumed)_.

### Flow paths and policy markers

A policy marker on a hidden node is hidden with it. A flow path is hidden
whole when any node it passes through is hidden, also when it starts and
ends on nodes that show _(assumed)_: a path drawn through a card would show
a route the card does not.

### Present and shared links

A viewer can open and close zones while presenting, with a click on the
chevron, the card or a merged line. That changes what they see and never the
document.

- A zone the viewer opened goes back to what the page says when the page is
  left _(assumed)_. Every page is a complete frame, so coming back to it
  shows it as authored.
- Opening or closing a zone pauses autoplay, as Space does _(assumed)_;
  otherwise the page would turn under the viewer.
- A public share link is a read-only view of the document and allows the
  same _(assumed)_.

### Exports

| Format                                 | A collapsed zone is exported            |
| -------------------------------------- | --------------------------------------- |
| SVG, PNG, PDF                          | Collapsed, as drawn                     |
| Flipbook HTML, PowerPoint (image mode) | Collapsed, as drawn _(assumed)_         |
| draw.io                                | Collapsed or expanded, chosen at export |
| Visio                                  | Always expanded                         |
| PowerPoint (shapes), Mermaid           | Always expanded _(assumed)_             |

- The image formats have no "export expanded" choice _(assumed)_: they
  export the page as drawn, as they do today. To export the detail, expand
  the zone, or keep an expanded copy of the page.
- The flipbook HTML file is a set of rendered frames. Its zones cannot be
  opened in the file _(assumed)_.
- The formats that export structure (Visio, PowerPoint shapes, Mermaid)
  carry every node and link, so nothing is lost on the way to another tool.
- draw.io has collapsed containers of its own. The choice at export
  defaults to what the page says _(assumed)_.
- The cable schedule lists links and is not affected.

### Keys, menus and touch

_(All assumed, from "a shortcut and a menu command".)_

- **E** collapses or expands the selected zone. **Shift+E** does the same to
  every zone inside it too. Neither is bound today.
- A zone's context menu has **Collapse** or **Expand**, and **Collapse
  everything inside** or **Expand everything inside**. The last two stand in
  for Alt-click on a touch screen.
- **View → Collapse all zones** and **View → Expand all zones**, which are
  also in the command palette.

## The document

`collapsed` is a saved property of the zone on its page:

```json
{ "id": "dc", "label": "DATACENTER", "nodes": ["core01"], "collapsed": true }
```

- Absent or `false` is expanded, so every existing document renders as it
  does today.
- It is per page, like everything else on a page. Page 1 can be the
  collapsed overview and page 2 the expanded detail.
- An agent sets it with the same `update_element` patch as any other zone
  field. Present and the image exports start from what the page says.
- Member nodes, their positions and the links keep every field they have.
  Collapsing changes one boolean and nothing else, so expanding is exact.

## Design principles

Against [DESIGN.md](../DESIGN.md):

- **#1 Flipbook.** Overview and detail are two pages, not a new axis.
- **#2 Document is the contract.** The state is a document field an agent
  can read and write. The chevron is one way to set it.
- **#3 One catalog.** The field is one more entry in the zone's catalog
  fields; the inspector and MCP discovery pick it up from there.
- **#4 Direct manipulation.** The click is a plain document edit, and one
  undo step.
- **#5 Fail loud.** Problems inside a collapsed zone are flagged on the
  card, never hidden with it.
- **#8 Progressive disclosure.** This is the feature's purpose.

## As built

The draft left one question to a spike: draw the card in the engine, or as an
overlay. The spike settled it, and the rest follows from it.

- **The page as drawn.** `collapsedView` in `src/render/collapse.ts` is the
  one pure function that says what collapsing means for a page. Both render
  paths (`src/render/core.ts` for exports and MCP, the browser facade in
  `src/vendor/topology-ds.ts` for the canvas) draw the page it returns. A
  page with nothing collapsed comes back as the same object, so existing
  documents render byte for byte as before.
- **A card is a stand-in node.** The projected page holds, for each card, a
  `shape:rectangle` node of the card's size at the centre of the zone's
  fully expanded frame, listed as a member of the zone around it. The engine
  and every TypeScript mirror then do the rest with the code they had: links
  end on the card's edge, and the outer frame shrinks round it. The engine
  (`public/vendor/topology-ds.js`) did not change, so `zoneBox` and
  `_zoneBox` need no new case.
- **The card's art and the counters are an overlay** (`zoneCardsSVG`, drawn
  by `documentOverlaySVG` over the stand-in), as port pills are.
- **Stand-ins are not elements.** The editor hit-tests a page without them
  (`hitPage`), and the card, the chevron and the merged line have hit-tests
  of their own, so nothing that selects, drags, links or deletes can reach a
  stand-in or what it hides.
- **The analyzers** (`analyzeLayout`, `inspectPage`) measure the page as
  drawn, and name a card as its zone (`nameDrawn`).

Where it differs from the draft, or adds to it:

- **The chevron of an expanded zone** sits at the end of the title strip
  that the title leaves free: the right end, or the left for a zone whose
  label is aligned right. The engine writes the title from the left edge, and
  the chevron must not sit on it. A card's chevron is in the same corner. The
  chevron of a frame is drawn on the canvas and in Present, not in exports:
  there is nothing to click in a picture.
- **A double-click on a card renames the zone** and leaves it collapsed. The
  first click of a double-click is a click, so it opens the card; the
  double-click takes that back, undo step included, before it renames.
- **A card is selected by a right-click** (its context menu), since a click
  expands it. Expanding by a click leaves the zone selected, so **E**
  collapses it again.
- **A public share link** opens a copy in the editor, which the recipient
  owns. There is no read-only viewer to add zone toggling to: the recipient
  opens and closes zones in their copy, and the published snapshot is
  untouched.
- **In Present, a card that is a link to another page** follows the link;
  its chevron expands it.
- **draw.io folds a container in place**, its folded and open boxes sharing
  a corner. A collapsed zone is therefore exported with its folded box at
  the corner of the zone's frame, not at the centre as the canvas draws the
  card, so that expanding it in draw.io puts everything where it was. The
  choice at export is a second menu item, **draw.io (zones expanded)**, and
  `zones: "expanded"` on `export_topology`.
- **An anchor that is a member of a collapsed zone** is hidden with it, and
  is not counted: the card counts nodes.
- **Collapse all** takes in zones on hidden layers too; it is the page's
  zones that are collapsed, not the ones in view.

## Assumptions

Decided by inference on 2027-01-01, from the answers above, when asked to
make the best assumption. Each is marked _(assumed)_ where it is stated.

| Assumption                                                           | Inferred from                                                     |
| -------------------------------------------------------------------- | ----------------------------------------------------------------- |
| "Depleted" in the answer on merged lines meant "deleted"             | The sentence reads no other way                                   |
| No merged line can be deleted, whatever it joins or stands for       | "The line detail all lives behind the expanded view"              |
| Delete on a card removes the zone only, as on an expanded zone       | The same; and nothing hidden should be lost from a collapsed view |
| A flow path is hidden whole when any node on it is hidden            | Flow paths through hidden nodes: "Hidden"                         |
| Image exports are as drawn, with no "expanded" choice                | "SVG, PNG, and PDF allow to export collapsed"                     |
| "Optional" was about draw.io; it defaults to what the page says      | The question named draw.io and Visio; Visio got its own answer    |
| PowerPoint shapes and Mermaid are always expanded                    | "Visio is always expanded": the other formats that keep structure |
| Flipbook HTML is as drawn and cannot be opened                       | It is rendered like SVG                                           |
| A zone opened in Present resets on leaving the page, pauses autoplay | Present: "Yes", and a page is a complete frame                    |
| A public share link allows the same as Present                       | Present: "Yes"; both are read-only views                          |
| E, Shift+E, the context menu items and the View menu commands        | "Correct" to a shortcut, a menu command and a touch stand-in      |

## Tests

As written for the draft; where each landed:
`src/render/collapse.test.ts` (the page as drawn, the helpers, the
analyzers, render checks), `src/render/collapse-golden.test.ts` (the card in
both themes), `src/editor/collapsed-zones.test.ts` (the canvas),
`src/editor/problem-badges.test.ts` (badges on a card),
`src/export/drawio.test.ts` (draw.io out and back) and the command and menu
tables' own tests. Present's toggling is tested as the pure functions it is
made of (`withZoneStates`, `zoneClickStates`). `e2e/collapsible-zones.spec.ts`
drives the page itself in a browser: the chevron, the card, undo, E, the
View menu, the card's context menu, a merged line, dragging a card, and
Present leaving the document as it was.

- The page-as-drawn function, as a unit: each row of the lines table,
  nesting three deep, a zone with no links, a link between two inner zones
  of a collapsed zone.
- `zoneBox` and the engine's `_zoneBox` agree for collapsed and nested
  cases, as `src/render/node-labels.test.ts` has them agree today.
- A render golden for the card, in both themes.
- Editor: the chevron, Alt-click, a click on a merged line, undo, and that
  the state of inner zones survives collapsing and expanding the outer one.
- Find and Problems flag the card and do not open it.
- Dragging a card moves every node inside by the same amount, in one undo
  step; the link tool does not take a card as an end.
- Opening a zone in Present leaves the document as it was, and the page
  shows as authored when it is shown again.
- Delete on a card removes the zone and none of its nodes or links; Delete
  with a merged line under the pointer removes nothing.
- A flow path through a collapsed zone and a marker inside one are not
  drawn, and are drawn again when it is expanded.
- Exports: the image formats match the canvas; Visio, PowerPoint shapes and
  Mermaid carry every node and link of a collapsed zone.
