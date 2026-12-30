/* Build short looping WebPs. Paths are measured from the same cubics used in the gallery art. */
const fs = require("node:fs"),
  glow = require("./glow.cjs"),
  cp = require("node:child_process");
process.chdir(__dirname);
const W = 600,
  H = 400,
  count = 28,
  scale = W / 1680,
  options = { maxBuffer: 48 * 1024 * 1024 };
fs.mkdirSync("showcase", { recursive: true });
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
  if (process.argv.length > 2 && !process.argv.slice(2).includes(String(num)))
    continue;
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
  const routes = JSON.parse(fs.readFileSync("thumb/" + name, "utf8"));
  const frames = Buffer.alloc(count * base.length);
  const P = routes.filter(
    (r, i) =>
      r.kind === "tunnel" ||
      r.kind === "optical" ||
      r.kind === "wifi" ||
      i % 5 === 1,
  );
  for (let [i, q] of P.entries()) {
    q.rgb = [5, 3, 1].map((k) => parseInt(q.color.slice(k, k + 2), 16));
    q.length = 0;
    q.measure = [0];
    for (let j = 1; j < q.s.length; j++) {
      let [x, y] = q.s[j - 1],
        [a, b] = q.s[j];
      q.measure.push((q.length += Math.hypot(a - x, b - y)));
    }
    q.length *= scale;
  }
  for (let k = 0; k < count; k++) {
    const frame = frames.subarray(k * base.length, (k + 1) * base.length);
    base.copy(frame);
    function light(x, y, radius, col, strength, f = 2.1) {
      for (
        let v = Math.max(0, Math.floor(y - radius));
        v <= Math.min(H - 1, Math.ceil(y + radius));
        v++
      ) {
        for (
          let u = Math.max(0, Math.floor(x - radius));
          u <= Math.min(W - 1, Math.ceil(x + radius));
          u++
        ) {
          let d = ((u - x) ** 2 + (v - y) ** 2) / radius ** 2;
          if (d > 1) continue;
          let z = (1 - d) ** f * strength;
          const addr = (W * v + u) * 4;
          for (let m = 0; m < 3; m++)
            frame[addr + m] = Math.min(255, frame[addr + m] + col[m] * z);
        }
      }
    }
    for (let [i, q] of P.entries()) {
      const optical = q.kind === "optical",
        wan = q.kind === "tunnel" || q.id.startsWith("internet"),
        many = optical ? 2 : q.length > 150 ? 2 : 1;
      for (let j = 0; j < many; j++) {
        const phase =
          (k / count) * (optical ? 2 : 1) + j / many + 0.618033989 * i;
        let t = phase % 1;
        if (i % 4 === 2) t = 1 - t;
        const alpha = Math.min(1, 8 * t, 8 * (1 - t));
        const big = optical
          ? 1.33
          : wan
            ? 1.13
            : q.kind === "wifi"
              ? 0.94
              : 0.86;
        function loc(t) {
          const wanted = (t * q.length) / scale;
          let m = Math.max(
            1,
            q.measure.findIndex((z) => z >= wanted),
          );
          const [x, y] = q.s[m - 1],
            [xx, yy] = q.s[m],
            u =
              (wanted - q.measure[m - 1]) /
              (q.measure[m] - q.measure[m - 1] || 1);
          return [scale * (x + (xx - x) * u), scale * (y + (yy - y) * u)];
        }
        for (let j = 4; j > 0; j--) {
          let tt = t + ((i % 4 === 2 ? 1 : -1) * j * 1.36) / q.length;
          if (tt <= 0 || tt >= 1) continue;
          light(...loc(tt), 3.3 * big, q.rgb, (alpha * (7 - j) * glow.halo) / 10);
        }
        const [x, y] = loc(t);
        light(x, y, 7 * big, q.rgb, 0.56 * alpha * glow.halo, 2.8);
        light(x, y, 3.9 * big, [255, 255, 255], 1.32 * alpha * glow.highlight, 1.1);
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
