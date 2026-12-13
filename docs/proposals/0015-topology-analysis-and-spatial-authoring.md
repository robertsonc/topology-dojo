# Proposal 0015 — Path analysis, change rehearsal and spatial authoring

**Draft for discussion · 2026-12-12 · No implementation scheduled**

Can an engineer look at a large network on one screen, pick a service, and
explain exactly which maintenance step would interrupt it? Two things need
to survive every change of view. The engineer needs to recognize the same
devices, and the answer needs to refer to the same network relationships.

This proposal records a guest-editor walkthrough, ten product opportunities
and three smaller improvements. It also proposes a way to test the original
spatial design question. It leaves [proposal 0014](0014-survivability-and-catalog-breadth.md)
in draft and the [implementation plan](../IMPLEMENTATION_PLAN.md) unchanged.

## 1. What happened when both hubs went down

The walkthrough used the [hosted guest editor](https://topology-dojo.harnessed.cloud/try)
and a synthetic fabric. The source review used
[`ea4e6b0`](https://github.com/robertsonc/topology-dojo/commit/ea4e6b0f48ce6eedbd528480782f9802bd805743).
The deployed SHA was not independently verified. The exercise covered no
signed-in workspace, live controller, routing state or packet capture.

1. In a disposable guest document, choose **File → New from template →
   Generate SD-WAN**. Select EdgeConnect and **Overview + region pages**.
   Use AMER, EMEA and APAC, each with two independent hubs and four HA
   branches. Mesh the hubs. Use Internet and MPLS. Leave the cloud hub,
   SSE, backdrop and branch LAN off.
2. Open **AMER detail**. Select `amer-br01-ec1`, then Shift-click
   `amer-br02-ec1`. Choose **Analyze path**. The first three alternatives
   went through Hub 1, Hub 2 and the Internet cloud, each in two hops.
3. Set the **Status** of `amer-hub01-ec` and `amer-hub02-ec` to **Down**.
   Examine both remaining routes. Undo both edits when finished.

| Drawn route after both edits                     | Hops | What explains it                                                            |
| ------------------------------------------------ | ---: | --------------------------------------------------------------------------- |
| BR01 EC1 → Internet → BR02 EC1                   |    2 | The WAN links meet at one cloud symbol.                                     |
| BR01 EC1 → BR01 EC2 → MPLS → BR02 EC2 → BR02 EC1 |    4 | Each HA link connects the first member to the member with the MPLS circuit. |

The [path engine](../../src/api/path.ts) searches visible links in both
directions. A shared cloud can join two circuits in that graph. The
[generator](../../src/connect/generate.ts) creates branch-to-hub tunnels
and a hub mesh. It creates no direct tunnel between these two branches.
Once both local hubs are down, the modeled hub paths are gone. Whether
application traffic can still pass requires separate evidence.

**Try the [offline path comparison](0015-path-review.html).** Download the
HTML file and open it locally. Switch between Drawing and SD-WAN overlay
with both hubs up, one down and both down. This six-state illustration
collapses HA members and omits other sites. It uses fixed example data.

## 2. A single screen for a large topology

> What happens when we combine graph theory, M. C. Escher's use of repeated
> forms and shifting perspective, and agentic authoring in a network diagram?
> Can we keep an entire architecture legible on one screen? Can we recognize
> equivalent structures and project depth onto a 2D canvas? Can recursive,
> fractal layouts stay balanced as sites change and cross-links accumulate?

A practical first target is a global view where an engineer can find an
exception, follow its path across regions and return to the starting point
without losing context. A screen that fits every device but requires zooming
to distinguish any two sites fails that test.

![Two sites retain the same six device identities and seven links in plan and isometric views. Cross-link X7 joins A2 and B1 in both views.](../images/0015-spatial-views.svg)

_Illustration of a separate, six-device example. A and B each contain an HA
pair and a switch. X7 connects the sites. The shaded planes provide depth
cues and carry no network meaning._

### What each technique contributes

- **Graph isomorphism** can identify repeated site structures under a
  one-to-one mapping that preserves adjacency and the chosen node roles,
  link types, direction and multiplicity. Compare internal structure first,
  then external attachments. Two identical branches can depend on different
  providers. Keep those differences visible. A missing link breaks an exact
  match and should appear as an exception in a role-aligned comparison.
- **Isometric projection** gives depth a specific meaning. Try one plane
  each for physical attachment, transport and overlay, with stable site
  positions across planes. Selecting a tunnel reveals the circuits it
  depends on. Label each plane and offer a flat view when objects occlude
  one another. Projected distance says nothing about latency or cost.
- **Recursive layout** borrows the repeated structure of fractals. Give each
  region, site and HA pair a stable area and boundary attachment points.
  Reserve room for growth and rearrange the smallest affected group first.
  When it runs out of room, preview a larger reflow and show which anchors
  would move. Preserve pinned positions.
- **Cross-link routing** gives inter-group links named lanes along group
  boundaries. Display counts on collapsed bundles. Selecting one expands
  the exact member links and their endpoints while dimming unrelated paths.
  Distinguish a crossing from a junction. Flag exceptions even inside a
  collapsed group. Dense meshes may still need filtering or a flat view.
- **Agentic authoring** lets the engineer ask, “Keep my hubs fixed, align
  equivalent branches and show every exception to dual homing.” The agent
  proposes groupings and candidate layouts. Deterministic checks compare
  them, list unresolved matches and reject changes to connectivity. The
  engineer can preview, accept or discard the proposed layout.

The useful Escher influence is the way a repeating motif helps the eye
track an object through a change of perspective. An impossible junction
would make a network diagram misleading. Every projected or bundled edge
must resolve back to its original endpoint IDs.

### An experiment that can reject the idea

Use the same graph, labels, viewport and pinned objects for each variant.
Start with the existing [hierarchical and tiered layouts](../../src/api/autolayout.ts),
then try recursive placement in 2D, then project that placement isometrically.
Run each with and without agent-suggested groups. This isolates the effects
of grouping, placement and projection.

1. Start with the walkthrough fabric, then try the generator's four regions
   with twelve branches each. Build separate synthetic fixtures for 250 and
   1,000 sites. Include a full mesh, an irregular brownfield site, parallel
   links and one unexpected cross-region circuit.
2. At 1366 × 768 and 1920 × 1080, ask engineers to locate the exceptional
   circuit, trace both ends, identify a shared dependency and return to the
   original branch. Rotate the order of the views across participants.
   Record completion time, incorrect endpoints and pan or zoom actions.
3. Add a branch, remove one uplink and change a site label. Record label
   collisions, ambiguous crossings, hidden exceptions, render time and
   the median and 95th percentile movement of untouched nodes in world
   coordinates. Compare each layout with its own pre-edit state.
4. Check that expansion recovers every node and edge ID with its original
   endpoints, that pinned objects stay fixed and that identical inputs
   reproduce the layout. A change in projection must leave the analysis
   result unchanged for the same graph, scope and evidence.

Reject any candidate that loses a relationship or hides the planted
exception. Prefer the simpler flat layout if depth increases tracing errors
or offers no measurable improvement in the task. Publish the results by
topology type. These are proposed tests, with no benchmark results yet.

## 3. Ten product opportunities

Impact and effort are qualitative estimates for discussion. Each idea has
an initial test that can be evaluated independently.

### 1. Choose what a path means

**Exceptional impact · Large effort**

Name the current behavior **Drawing** and keep it as the default when
adding scopes to **Analyze path**. First support the hub-and-spoke overlay in
section 1. A WAN cloud or an HA cable alone cannot establish an overlay hop.
Show why each candidate was included or excluded.

| Scope    | Question                                      | Minimum supporting information                                   |
| -------- | --------------------------------------------- | ---------------------------------------------------------------- |
| Physical | Which cables and ports connect the endpoints? | Cable endpoints, interfaces and bundle members                   |
| Layer 2  | Is there a continuous bridge domain?          | VLAN membership, tagging, forwarding state                       |
| Layer 3  | How would each direction be routed?           | VRF, destination prefix, next hop and route tables               |
| Overlay  | Which tunnels can carry the service?          | Overlay membership, tunnel endpoints and dependencies            |
| Policy   | Which rule applies to this flow?              | Direction, zones, rule order, NAT and relevant session context   |
| Observed | Where did this traffic travel?                | Time-bounded flow, session or probe records with source identity |

Label claims as **modeled**, **observed** or **unknown**. Show timestamps,
missing evidence and the scope of each observation. A packet walk can show
NAT, encapsulation, policy decisions and the return path where supported.
Never infer the reverse path from the forward trace.

**First test.** In the two-hub example, keep both drawing routes, report
zero eligible hub paths and leave actual forwarding unknown. An explicit
direct overlay tunnel should change only the relevant conclusions.
A `blockedOnly` result, failed endpoint or truncated search cannot by itself
establish successful reachability. Record the layer set used by Drawing.
A service check must keep its declared scope when the user hides a layer.

### 2. Rehearse a change against service requirements

**Exceptional impact · Medium to large effort**

Let users save requirements such as access to both DNS servers, Finance
traffic passing through an inspection point on the way to SAP, two
independent regional transports, or minimum remaining nominal capacity.
Run each requirement after every step on a temporary copy. Record satisfied,
violated and unknown requirements separately.

| Illustrative maintenance step | Requirements met | Finding                    |
| ----------------------------- | ---------------: | -------------------------- |
| Baseline                      |            48/48 | All modeled checks pass    |
| Disable ISP-A                 |            48/48 | Less redundancy remains    |
| Remove Hub 1                  |            46/48 | Two requirements fail here |
| Restore ISP-A                 |            48/48 | Both recover               |
| Remove Hub 2                  |            48/48 | Checks still pass          |

These counts illustrate a separate hypothetical plan. Offer a revised
sequence, replay it and export the affected paths, change-board summary,
validation checklist and rollback steps. [Proposal 0014](0014-survivability-and-catalog-breadth.md)
covers topological faults, shared risk and nominal capacity. Ordered changes,
service intent and policy checks extend beyond its scope.

**First test.** Moving the ISP restoration before the first unsafe removal
must trigger a fresh evaluation. The source page stays untouched.

### 3. Explore continuously from regions to flows

**Exceptional impact · Large effort**

Keep one selected site visible through global, regional, site, device,
interface and flow views. Reveal transport diversity, HA members, VRFs,
port and optic details, and eventually individual sessions as evidence
permits. **Focus** expands dependencies while keeping neighboring regions
recognizable.

**First test.** Follow a branch to an interface, trace a link across a
collapsed region and return with the same branch selected. In the walkthrough
the overview fit at 28% zoom and AMER detail at 35% with both side panels
open. The exact zoom depends on the viewport and panel state.

### 4. Assemble a topology from partial evidence

**Exceptional impact · Large effort**

Start with exported inventory, configuration and LLDP or CDP output.
Reconcile routing, ARP and MAC tables, NetBox, cloud or Terraform inventory,
Visio and draw.io diagrams, screenshots and whiteboards as parsers mature.
Build on [proposal 0009](0009-the-network-diagramming-tool.md). Track each
relationship's source, time and confidence. Ask for the smallest missing
piece of evidence when sources disagree.

**First test.** A reciprocal LLDP match, a configuration-derived link and
an unverified sketch remain distinguishable. A conflicting peer produces a
reviewable difference. A partial read cannot silently remove a cable.

### 5. Compare a failing site with a working peer

**Very high impact · Medium to large effort**

Align devices by role, normalize site-specific names and addresses, and
surface differences in WAN labels, overlays, DNS forwarding, application
steering, MTU and backup tunnels. Let users suppress expected differences
and extend the comparison across a fleet.

**First test.** Swapping device names leaves the comparison intact. A
missing backup tunnel and an MTU of 1400 versus 1500 remain visible.
Ambiguous role matches require confirmation.

### 6. Replay an incident in time

**Exceptional impact · Large effort**

Place timestamped observations on a timeline separate from document edit
history. Scrub through circuit degradation, a path change, rising application
latency, backup utilization and recovery. Potential sources include
EdgeConnect, Mist, J-Wicket sessions and endpoint probes. Show gaps and
clock uncertainty. Export an annotated postmortem.

**First test.** Replaying the same records keeps shared devices stationary
and preserves gaps. The [story compiler](../../src/stories/compile.ts)
already builds complete pages from fabric scenarios. It needs an adapter
for other evidence, and the editor integration remains open.

### 7. Manage versioned architecture patterns

**Very high impact · Medium to large effort**

Version branch, regional hub, data center and cloud landing-zone designs.
Record the originating pattern, version and explicit local exceptions on
each independent copy. Preview proposed updates, group compatible sites
and identify sites needing hardware changes.

**First test.** Updating a pattern changes no existing page until the owner
accepts a proposed update. A site with an extra uplink retains it.

### 8. Guide physical installation

**Very high impact · Medium effort**

Turn a wiring sheet into a mobile checklist. Highlight both ports and the
specified optic, cable, length and label. Let a technician scan a label or
serial, attach a photo and record completion. Compare reported wiring
with available LLDP evidence and export an as-built discrepancy list.

**First test.** A wrong peer port remains visible after manual sign-off.
Distinguish a schematic panel from a verified physical port layout.

### 9. Review a design with an agent

**Exceptional impact · Medium initial effort**

Check shared dependencies, inspection coverage, platform limits, remaining
capacity, management reachability and undocumented links. Each finding
should locate the objects, cite the rule and evidence, explain uncertainty
and support a proposed correction, comparison or dismissal.

**First test.** Two WAN circuits share one upstream switch. A deterministic
check identifies the shared dependency. The agent proposes a correction and
reruns the check on the preview. Reviewers can reject it without changing
the workspace. Missing platform limits produce an unknown result.

### 10. Publish interactive documentation by audience

**Very high impact · Medium effort**

Extend the [flipbook and export options](../EXPORTS.md) into views for
executives, engineers, operations, security teams, installers, customers
and training participants. Let recipients expand an approved site, inspect
a path and replay a scenario from an offline handoff or embedded runbook.

**First test.** A customer export omits excluded addresses, metadata,
hidden layers, tooltips and source records from the delivered data.
Inspect the downloaded payload as well as the visible page.

## 4. Three smaller improvements

1. **Separate page counts from inventory.** The wizard showed 18 devices,
   39 tunnels, zero cables and four pages. [`sdwanStats`](../../src/connect/generate.ts)
   counts page one. The overview has 18 site tiles, while the design has
   six independent hubs and 12 pairs of branch edges, or 30 appliances.
   AMER detail contained 13 nodes and 67 links including presentation
   objects and hidden layers. Label the [wizard totals](../../src/ui/sdwan-wizard.ts)
   by scope. Derive unique device, circuit, underlay and overlay totals from
   the resolved intent. Summing page counts would double-count the overview
   and miss detail absent from the regional pages. A useful check for this
   fixture is 24 branch-to-hub pairs plus 15 hub pairs on the overview.
   At device detail, 24 branch appliances each connect to two hubs. With
   the same 15 hub pairs, that gives 63 bonded overlays and 126 underlay
   tunnels across the two WAN labels. These are derived design counts.
2. **Add dependency actions to the selection menu.** Offer neighbors,
   upstream dependencies, affected dependents, isolate site, simulate
   failure and compare with peer. Keep these actions keyboard accessible.
   Only offer directional conclusions when the model supports them. Escape
   restores the previous view. Simulated failures depend on the analysis
   work above.
3. **Keep manual layouts through source refresh.** The [compiler tests](../../src/connect/compile.test.ts)
   document seed coordinates replacing human positions during in-place
   re-reads. Preserve geometry, labels, waypoint edits and annotations
   owned by the author. Preview conflicts over shared fields. Verify that a
   repeated import is idempotent and that partial results retain prior
   objects. [E2](../IMPLEMENTATION_PLAN.md) tests the no-delete safeguard
   and records the remaining refresh issues. [Live data](../../wrangler.jsonc)
   is disabled in both configs.

## 5. Suggested order and review decisions

Start with scoped paths, then change rehearsal, spatial exploration,
multi-source assembly, agent review and incident replay. Run the small
spatial experiment alongside the path work. Site comparison, versioned
patterns, installation and audience-specific publishing can be evaluated
as independent follow-ups. Scheduling remains open.

**End-to-end demonstration.** Import a sample fabric, select a branch and
application, rehearse a hub outage and find a shared dependency. Preview a
correction, explicitly accept it, rerun the saved checks and export a
walkthrough with evidence and unresolved questions.

Keep the [design principles](../DESIGN.md) and [independent pages](../decisions/0001-flipbook-vs-beats.md)
intact. A projection changes the view. Saving a projection materializes a
complete page through the shared authoring API. Preserve existing defaults,
use the same analysis for browser and MCP, and route agent edits through
the existing proposal or lease mechanism. No new tool, schema, storage,
deployment or live-provider change is part of this record.

Before implementation, decide which relationship types qualify for the
first overlay check, how much source disagreement makes a result unknown,
and which operator tasks justify a spatial view. The first review can use
the two-hub example and the cross-link experiment independently.
