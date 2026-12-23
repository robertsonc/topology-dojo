# Hub outage rehearsal

This is a review prototype for [proposal 0015](0015-topology-analysis-and-spatial-authoring.md#1-what-happened-when-both-hubs-went-down). The rest of that proposal remains in draft.

## Outcome and scope

A guest can compare the paths that remain on the drawing with the single-hub overlay paths available at each step of a simulated outage. The wizard offers a fixed EdgeConnect example, independent of its form and the user's document. Select Hub 1, Hub 2 or both. Inspect the baseline, outage and restoration in any order. Escape returns to the wizard and restores focus. Closing the wizard leaves the document intact. Changes to the simulation are temporary and require no undo.

## Boundaries and risk

The generator supplies an isolated region with two HA branches and two independent hubs. A pure adapter in `src/stories/hub-rehearsal.ts` uses the existing scenario compiler and path engine. The browser presents a comparison in `src/ui/hub-rehearsal.ts`. Each step owns a complete page, in line with design principles 1 and 2. The editor acquires no new document fields. No input from a controller, workspace or agent is needed. There is no operation on a real network.

The primary risk is overstating reachability. The model checks a deliberately narrow question about explicit overlay tunnels. It cannot infer forwarding, service impact, path selection or restoration of traffic. A shared cloud or HA cable never supplies an overlay hop. Other vendors, live telemetry, arbitrary documents, publication, story authoring and MCP changes are outside this experiment. No flags, secrets, migrations or deployment changes are needed. Review in a draft PR only.

## Acceptance criteria

1. The two selected branch appliances have two modeled single-hub paths before the outage. Failing either hub leaves the other eligible. Failing both leaves none. Restoring them brings the count back to two.
2. During a dual outage the drawing retains the Internet path and the MPLS path through both HA peers. Forwarding remains unknown throughout.
3. Repeated runs agree. Missing overlay evidence, blocked links, down endpoints and incomplete searches must never qualify a hub.
4. Keyboard and pointer operation work in both themes. Escape and **Close example** preserve wizard edits, canvas content and browser autosave. An unavailable demo leaves the wizard usable.
5. Run the targeted unit and browser tests, then the standard repository checks. No sign-in, live provider or staging deployment is needed.

## How to try it

Run `npm run dev` and open **File → New from template → Generate SD-WAN… →
Try a hub outage example**. The example opens with both hubs offline.
Select a single hub to narrow the outage. Expand **Drawing** to inspect the
node sequences or choose **Restored** to see recovery. The wizard only loads
the rehearsal module on request. Closing the wizard while it loads cancels
the action.

## Local evidence

The synthetic fixture produced the following results on December 23, 2026.
Each drawing count includes the shortest route and paths up to two hops
longer, with a limit of 64 results. All searches completed within the
limit. The drawing groups parallel links into a single hop. The overlay
column counts only single-hub candidates between BR01 EC1 and BR02 EC1.

| Step            | Drawing paths up to four hops | Eligible overlay paths | Actual forwarding |
| --------------- | ----------------------------: | ---------------------: | ----------------- |
| Baseline        |                            40 |                      2 | Unknown           |
| Either hub down |                            12 |                      1 | Unknown           |
| Both hubs down  |                             2 |                      0 | Unknown           |
| Restored        |                            40 |                      2 | Unknown           |

The dual outage leaves **BR01 EC1 → Internet → BR02 EC1** and **BR01 EC1 →
BR01 EC2 → MPLS → BR02 EC2 → BR02 EC1**. The two HA crossings in the second
route explain why that drawing path takes four hops.

The bundled comparison was exercised in Chromium at 320, 390 and 1,000 CSS
pixels in light and dark themes. Controls, state changes and closing were
checked without network access. Manual UAT, screen reader validation and
other browser engines remain open.

The command `npx vitest run src/stories src/styles/styles.test.ts src/api/path.test.ts src/connect/generate.test.ts` passed 252 tests across six files.
The five new tests cover each hub selection, the exact two surviving drawing
routes and rejection of invalid overlay candidates. The wizard test in
`e2e/sdwan-wizard.spec.ts` compares the stored draft byte for byte before
and after a rehearsal and verifies the original title, node count and region
name. Run it with `npx playwright test e2e/sdwan-wizard.spec.ts`.

## Example

![Dual hub outage with surviving drawing paths expanded](../images/hub-outage.png)
