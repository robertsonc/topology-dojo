# Atlas gallery sources

The front door and sign-in page show ten [still diagrams](../../public/landing/stills).
Open a card to see a larger preview. Choose **Play paths** to run its
[animated WebP](../../public/showcase), or download the editable JSON.

At build time, [Vite](../../vite.config.ts) copies each diagram listed in
`SHOWCASE` from `json/<slug>.json` to `dist/landing/atlas/<slug>.json`.
Edit the source here. The application build skips the offline renderer.

## Edit a diagram

Open a file from [json](json) with **File → Open** in Topology Dojo. Save the
edited page back to the same filename. Keep the IDs of existing nodes and zones.
The matching file in [build](build) controls the presentation layout, title,
palette and legend. Check the zone frames and device labels if you moved equipment.
The gallery uses its own drawing style. The editor shows the native Dojo symbols.

The diagrams use fictional sites and simulated traffic. In the multicloud view
the SD-WAN cloud abstracts the overlay. The two links per site represent
attachments. The dark fiber view shows a single span with 1.6 Tb/s of lit capacity.

## Regenerate the stills and animations

From this directory, use Node.js 22 or later, npm and FFmpeg with the
`libwebp` and `libwebp_anim` encoders. The bundled fonts include their SIL Open Font Licenses.

```sh
npm ci
npm run build
```

To rebuild only the Denver card after installation, run the following commands.

```sh
node render.cjs 5
node animate.cjs 5
```

Check the labeled poster in `posters/`, the 900 × 600 still in `thumb/`
and the 600 × 400 loop in `showcase/` at desktop and phone sizes.
Copy approved stills into `../../public/landing/stills/` and approved loops
into `../../public/showcase/` under the same filenames. Commit the edited
inputs with the new assets. The working folders for intermediate artwork
are ignored.

The cards use graphite hardware and slate links. Each card highlights the two
example flows in the native file. A short dash follows each route in waypoint
order. Copper marks the DCI paths. The full-size labeled diagrams retain
their original layer colors.

Edit the gallery palette in [glow.cjs](glow.cjs) under `gallery`. To rebuild
the cards without rendering the large posters, run `node render.cjs --cards`
and then `node animate.cjs`. Use `node animate.cjs --stills-only` after
rendering to leave the loops untouched. The separate lighting multipliers
only affect full-size artwork.

[worker/landing.ts](../../worker/landing.ts) holds the order, captions and
alternative text. Update the sequence test when adding, removing or renaming a
card. From the repository root, run the following checks.

```sh
npx vitest run src/testing/default-handler.test.ts src/testing/smoke-checks.test.ts
```
