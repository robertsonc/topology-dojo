# Atlas gallery sources

The front door and sign-in page use the same ten animated WebPs in
[public/showcase](../../public/showcase). This directory holds the editable
files and the offline renderer. The application build does not run the renderer.

## Edit a diagram

Open a file from [json](json) with **File → Open** in Topology Dojo. Save the
edited page back to the same filename. Keep the IDs of existing nodes and zones.
The matching file in [build](build) controls the presentation layout, title,
palette and legend. Check the zone frames and device labels if you moved equipment.
The gallery uses its own drawing style. The editor shows the native Dojo symbols.

The diagrams use fictional sites and simulated traffic. In the multicloud view
the SD-WAN cloud abstracts the overlay. The two links per site represent
attachments. The dark fiber view shows a single span with 1.6 Tb/s of lit capacity.

## Regenerate the animations

From this directory, use Node.js 22 or later, npm and FFmpeg with the
`libwebp_anim` encoder. The bundled fonts include their SIL Open Font Licenses.

```sh
npm ci
npm run build
```

To rebuild only the Denver card after installation, run the following commands.

```sh
node render.cjs 5
node animate.cjs 5
```

Check the labeled poster in `posters/` and the 600 × 400 loop in `showcase/`
at desktop and phone card sizes. Copy the approved WebPs into
`../../public/showcase/` under the same names. Commit the edited inputs with
the new assets. The working folders for intermediate artwork are ignored.

The cards use graphite hardware and slate links. Each card highlights the two
example flows in the native file. A short dash follows each route in waypoint
order. Copper marks the DCI paths. The full-size labeled diagrams retain
their original layer colors.

Edit the gallery palette in [glow.cjs](glow.cjs) under `gallery`. To rebuild
the cards without rendering the large posters, run `node render.cjs --cards`
and then `node animate.cjs`. The separate lighting multipliers only affect
full-size artwork.

[worker/landing.ts](../../worker/landing.ts) holds the order, captions and
alternative text. Update the sequence test when adding, removing or renaming a
card. From the repository root, run the following checks.

```sh
npx vitest run src/testing/default-handler.test.ts src/testing/smoke-checks.test.ts
```
