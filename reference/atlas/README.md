# Atlas gallery sources

The ten files in [json](json) are the editable gallery. The public front door
and the sign-in page use the same examples. Choose a diagram, zoom in to
inspect it, or choose **Play paths** to see its authored flow paths. The
sites are fictional. The paths illustrate routes through the diagram and
do not represent measured traffic.

## Edit a diagram

1. Save your work, then choose **File → Open** in Topology Dojo and select
   the JSON file. Each example is a single page.
2. Edit the diagram, including any paths, labels and zones. Check that
   each path follows connected links. Save the JSON under the same filename.
3. Run `npm run build` from the repository root. Check both the still and
   animated SVG in `dist/landing/atlas/` and open the corresponding JSON
   in the editor. Commit the edited source. The build generates the images.

[The landing page](../../worker/landing.ts) lists the public examples in order
with their descriptions and accessible alternative text. When adding an
example, update this list and its sequence test. The build publishes only
the listed documents. Use fictional data in every field, including metadata.

## How the preview stays in sync

[The build](../../scripts/landing-assets.ts) reads each JSON file once. It
publishes the original bytes for download and parses them with the editor’s
document reader. Dojo’s standalone SVG renderer draws the same devices, port
attachments, links, layers and labels as the canvas. The still requests
reduced motion. The player loads the animated export only on request.
Editor controls, selection handles and the interactive snap grid stay in
the editor.

The [Kansas City example](../../public/landing/kansas-city.json) has two
path layers. Changing spines changes which layer is visible in the preview
and the download. The [proposal example](../../worker/landing-proposal.ts)
adds only the selected uplinks. Pending links use a temporary dashed stroke.
The accepted preview renders the resulting downloadable document.

Run the parity tests from the repository root.

```sh
npx vitest run src/testing/landing-assets.test.ts src/testing/landing-proposal.test.ts src/testing/default-handler.test.ts src/testing/smoke-checks.test.ts
npx playwright test e2e/landing.spec.ts
```

The older poster scripts and fonts here are retained for archived artwork.
They do not generate website assets. No separate poster build or video
encoder is needed for the gallery.
