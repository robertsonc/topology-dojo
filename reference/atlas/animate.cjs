/* Build stills and short looping WebPs using the same gallery artwork. */
const fs = require("node:fs"),
  glow = require("./glow.cjs"),
  cp = require("node:child_process");
process.chdir(__dirname);
const W = 600,
  H = 400,
  count = 28,
  scale = W / 1680,
  options = { maxBuffer: 48 * 1024 * 1024 };
const stillsOnly = process.argv.includes("--stills-only");
const cards = process.argv.slice(2).filter((arg) => arg !== "--stills-only");
if (!stillsOnly) fs.mkdirSync("showcase", { recursive: true });
function command(args, input) {
  const r = cp.spawnSync("ffmpeg", ["-loglevel", "error", "-y", ...args], {
    ...options,
    input,
  });
  if (r.status !== 0) throw Error(String(r.error || r.stderr));
  return r.stdout;
}
for (let name of fs
  .readdirSync("thumb")
  .filter((s) => s.endsWith(".paths.json"))
  .sort()) {
  const slug = name.replace(".paths.json", ""),
    num = +slug.slice(0, 2);
  if (cards.length && !cards.includes(String(num))) continue;
  // Use the clean artwork before any packet marks are added.
  const still = "thumb/" + slug + ".webp";
  command([
    "-i",
    "thumb/" + slug + ".png",
    "-vf",
    "scale=900:600:flags=lanczos",
    "-c:v",
    "libwebp",
    "-pix_fmt",
    "bgra",
    "-quality",
    "92",
    "-compression_level",
    "6",
    still,
  ]);
  console.log(still, fs.statSync(still).size);
  if (stillsOnly) continue;
  const base = command(
    [
      "-i",
      "thumb/" + slug + ".png",
      "-vf",
      "scale=600:400:flags=lanczos",
      "-pix_fmt",
      "bgra",
      "-f",
      "rawvideo",
      "-",
    ],
    undefined,
  );
  // Use both authored flows in waypoint order. Omit the gaps across devices
  // so the moving mark is always on a real link, including on reverse hops.
  const { links, flows } = JSON.parse(fs.readFileSync("thumb/" + name, "utf8"));
  const byId = new Map(links.map((l) => [l.id, l.s]));
  const tracks = flows.map(({ hops }) => {
    const segments = [];
    let length = 0;
    for (const { link, reverse } of hops) {
      const samples = byId.get(link);
      if (!samples) throw Error("Unknown route link " + link);
      const points = reverse ? [...samples].reverse() : samples;
      for (let i = 1; i < points.length; i++) {
        const [x, y] = points[i - 1],
          [u, v] = points[i];
        const size = Math.hypot(u - x, v - y) * scale;
        if (size === 0) continue;
        segments.push({ x, y, dx: u - x, dy: v - y, start: length, size });
        length += size;
      }
    }
    if (!length) throw Error("Empty flow in " + slug);
    return { segments, length };
  });
  const color = [5, 3, 1].map((i) =>
    parseInt(glow.gallery.packet.slice(i, i + 2), 16),
  );
  const frames = Buffer.alloc(count * base.length);
  for (let k = 0; k < count; k++) {
    const frame = frames.subarray(k * base.length, (k + 1) * base.length);
    base.copy(frame);
    // One flat, tapered dash per route. Blend toward ink, never add light.
    for (const [index, { segments, length }] of tracks.entries()) {
      const span = Math.min(26, length * 0.15);
      const head = ((k / count + index * 0.41 + 0.13) % 1) * (length + span);
      for (let tail = span; tail >= 0; tail -= 0.9) {
        const distance = head - tail;
        if (distance < 0 || distance >= length) continue;
        const part = segments.find((s) => distance < s.start + s.size);
        const fraction = (distance - part.start) / part.size;
        const x = (part.x + fraction * part.dx) * scale;
        const y = (part.y + fraction * part.dy) * scale;
        const strength = 1 - tail / span;
        const radius = 1.35 + strength * 1.45;
        for (let yy = Math.floor(y - 3); yy <= y + 3; yy++) {
          for (let xx = Math.floor(x - 3); xx <= x + 3; xx++) {
            if (xx < 0 || xx >= W || yy < 0 || yy >= H) continue;
            const cover = Math.max(
              0,
              Math.min(1, radius + 0.5 - Math.hypot(xx - x, yy - y)),
            );
            const alpha = cover * strength;
            const addr = 4 * (yy * W + xx);
            for (let c = 0; c < 3; c++) {
              frame[addr + c] = Math.round(
                frame[addr + c] * (1 - alpha) + color[c] * alpha,
              );
            }
          }
        }
      }
    }
  }
  const dest = "showcase/" + slug + ".webp";
  command(
    [
      "-f",
      "rawvideo",
      "-pix_fmt",
      "bgra",
      "-s",
      "600x400",
      "-framerate",
      "10",
      "-i",
      "-",
      "-c:v",
      "libwebp_anim",
      "-quality",
      "81",
      "-compression_level",
      "5",
      "-loop",
      "0",
      dest,
    ],
    frames,
  );
  console.log(slug, fs.statSync(dest).size);
}
