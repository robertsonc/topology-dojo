/* Atlas. Topology Dojo JSON to print plates and animated landing artwork. */
const fs = require("node:fs"),
  path = require("node:path"),
  glow = require("./glow.cjs"),
  { Resvg } = require("@resvg/resvg-js");
process.chdir(__dirname);
const font = {
  loadSystemFonts: false,
  fontFiles: fs
    .readdirSync("fonts")
    .filter((s) => s.endsWith("ttf"))
    .map((s) => path.resolve("fonts", s)),
  defaultFontFamily: "Inter",
};
const ink = glow.gallery;
const read = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const esc = (s) =>
  String(s)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
const fl = (n) => +n.toFixed(1),
  pt = (x, y) => fl(x) + " " + fl(y);
const txt = (
  x,
  y,
  s,
  sz = 17,
  c = "#f0f6ff",
  align = "middle",
  face = "Inter",
  bold = 700,
  k = -0.3,
  extra = "",
) =>
  '<text x="' +
  x +
  '" y="' +
  y +
  '" fill="' +
  c +
  '" text-anchor="' +
  align +
  '" font-family="' +
  face +
  ', sans-serif" font-weight="' +
  bold +
  '" font-size="' +
  sz +
  '" letter-spacing="' +
  k +
  '" ' +
  extra +
  ">" +
  esc(s) +
  "</text>";
const mono = (x, y, s, sz = 14, c = "#a5c0da", align = "start", k = 1.2) =>
  txt(x, y, s, sz, c, align, "DM Mono", 400, k);
const box = (x, y, w, h, r, c, o = 1, stroke = "none", sw = 1, so = 1) =>
  '<rect x="' +
  x +
  '" y="' +
  y +
  '" width="' +
  w +
  '" height="' +
  h +
  '" rx="' +
  r +
  '" fill="' +
  c +
  '" fill-opacity="' +
  o +
  '" stroke="' +
  stroke +
  '" stroke-width="' +
  sw +
  '" stroke-opacity="' +
  so +
  '"/>';
const dot = (x, y, r, c, o = 1) =>
  '<circle cx="' +
  fl(x) +
  '" cy="' +
  fl(y) +
  '" r="' +
  r +
  '" fill="' +
  c +
  '" opacity="' +
  o +
  '"/>';
const ell = (x, y, w, h, c, o = 1, s = "none", sw = 1, extra = "") =>
  '<ellipse cx="' +
  x +
  '" cy="' +
  y +
  '" rx="' +
  w +
  '" ry="' +
  h +
  '" fill="' +
  c +
  '" opacity="' +
  o +
  '" stroke="' +
  s +
  '" stroke-width="' +
  sw +
  '" ' +
  extra +
  "/>";
const P = (d, c, w = 1, o = 1, fill = "none", extra = "") =>
  '<path d="' +
  d +
  '" stroke="' +
  c +
  '" stroke-width="' +
  w +
  '" fill="' +
  fill +
  '" stroke-linejoin="round" stroke-linecap="round" opacity="' +
  o +
  '" ' +
  extra +
  "/>";
const L = (x, y, u, v, c, w = 1, op = 1) =>
  P("M" + pt(x, y) + "L" + pt(u, v), c, w, op);
const G = (x, y, z, content, ext = "") =>
  '<g transform="translate(' +
  x +
  " " +
  y +
  ") scale(" +
  z +
  ')" ' +
  ext +
  ">" +
  content +
  "</g>";
const pad = (i) => String(i).padStart(2, "0");
const navy = "#050d1c",
  paper = "#eef6ff",
  sky = "#a5bed9",
  dim = "#30465f",
  face = "url(#steel)";
let no,
  doc,
  page,
  meta,
  nodes,
  small,
  a,
  b,
  c,
  d,
  spans,
  groups,
  routeSamples,
  labels,
  occupied,
  gradients;
const halo = (x, y, w, h, c, int = 0.28, gain = glow.halo) => {
  if (small) return "";
  gradients.add(c);
  return ell(x, y, w, h, "url(#c" + c.slice(1) + ")", int * gain);
};
function defs() {
  let s =
    '<defs><pattern id="atlasgrid" width="28" height="28" patternUnits="userSpaceOnUse">' +
    dot(2, 2, 0.92, "#7395bf", 0.31) +
    "</pattern>";
  const [top, mid, bottom] = small
    ? ["#536971", "#33474f", "#182831"]
    : ["#3e587a", "#1f3451", "#101e34"];
  s += `<linearGradient id="steel" x2="0%" y2="100%"><stop stop-color="${top}"/><stop offset=".38" stop-color="${mid}"/><stop offset="1" stop-color="${bottom}"/></linearGradient>`;
  s +=
    '<linearGradient id="ring"><stop stop-color="' +
    a +
    '"/><stop offset="1" stop-color="' +
    b +
    '"/></linearGradient>';
  for (let col of gradients)
    s +=
      '<radialGradient id="c' +
      col.slice(1) +
      '"><stop stop-color="' +
      col +
      '"/><stop offset=".52" stop-color="' +
      col +
      '" stop-opacity=".36"/><stop offset="1" stop-color="' +
      col +
      '" stop-opacity="0"/></radialGradient>';
  return s + "</defs>";
}
function heading() {
  let s = "";
  for (let i of [-48, 0, 48])
    s += ell(
      60,
      55,
      13,
      31,
      "none",
      1,
      "url(#ring)",
      1.85,
      'transform="rotate(' + i + ' 60 55)"',
    );
  s +=
    dot(60, 55, 3.2, paper) +
    mono(
      114,
      39,
      "ATLAS   /   " + pad(no) + "   /   " + meta.series,
      14,
      a,
      "start",
      1.8,
    ) +
    txt(112, 81, doc.title, 37, paper, "start", "Space Grotesk", 700, -1.1);
  let x = 1640;
  for (let [amount, tag] of meta.stats.slice().reverse()) {
    x -= tag.length * 9 + 62;
    s +=
      txt(x, 68, amount, 29, paper, "start", "Space Grotesk", 700, -0.9) +
      mono(x + 48, 66, tag, 13.8, sky, "start", 0.8) +
      L(x - 24, 42, x - 24, 74, dim);
    x -= 55;
  }
  s +=
    L(36, 104, 1644, 104, dim) +
    L(36, 104, 160, 104, a, 2) +
    L(36, 1020, 1644, 1020, dim);
  x = 44;
  for (let [col, lab] of meta.legend) {
    const wi = lab === "Wi-Fi",
      po = lab === "PoE";
    s += P(
      "M" + x + " 1068h42",
      col,
      wi ? 3 : 2.5,
      0.96,
      "none",
      wi ? 'stroke-dasharray="3 7"' : "",
    );
    if (po)
      s += G(
        x + 20,
        1068,
        1,
        P("M3 -11L-7 1H0L-3 11L7 -1H0Z", navy, 1, 1, col),
      );
    else if (!wi) s += dot(x + 21, 1068, 4, col);
    s += txt(x + 56, 1074, lab, 17, "#d5e4f4", "start", "Inter", 400, 0);
    x += lab.length * 9 + 110;
  }
  s += mono(
    1640,
    1074,
    "TOPOLOGY DOJO  /  " +
      page.nodes.length +
      " NODES  /  " +
      page.links.length +
      " LINKS",
    14,
    sky,
    "end",
    1.05,
  );
  return s;
}
function backdrop() {
  let s =
    box(0, 0, 1680, 1120, 0, small ? ink.canvas : navy) +
    halo(80, 490, 980, 910, a, small ? 0.21 : 0.107, glow.ambient) +
    halo(1650, 600, 1000, 940, b, small ? 0.24 : 0.12, glow.ambient);
  s += box(
    0,
    small ? 0 : 108,
    1680,
    small ? 1120 : 906,
    0,
    "url(#atlasgrid)",
    small ? 0.49 : 0.69,
  );
  let x0 = 840,
    y0 = 560;
  if (no === 4 || no === 7) x0 = 555;
  if (no === 3) y0 = 442;
  let motif = "";
  if ([1, 2, 5, 9, 10].includes(no)) {
    let r = no === 1 ? 218 : no === 2 ? 138 : 222;
    for (let i = 1; i <= 6; i++)
      motif +=
        ell(x0, y0, r, fl((i * r) / 6), "none", 0.17, sky, 1) +
        ell(x0, y0, fl((i * r) / 6), r, "none", 0.2, sky, 1);
    motif +=
      ell(x0, y0, r + 20, r + 20, "none", 0.6, a, 2, 'stroke-dasharray="1 9"') +
      ell(x0, y0, r + 36, r + 36, "none", 0.23, b, 1);
    for (let i = 0; i < 60; i++) {
      let t = (i / 30) * Math.PI;
      let u = r + 24,
        v = u + (i % 5 ? 5 : 12);
      motif += L(
        x0 + u * Math.cos(t),
        y0 + u * Math.sin(t),
        x0 + v * Math.cos(t),
        y0 + v * Math.sin(t),
        i % 2 ? a : b,
        1.6,
        0.5,
      );
    }
  } else if ([3, 6].includes(no)) {
    for (let j = 1; j <= 18; j++) {
      const r = 90 + j * 18;
      motif += P(
        "M" +
          (840 - r * 1.45) +
          " " +
          y0 +
          "l" +
          r * 1.45 +
          " " +
          -r * 0.75 +
          " " +
          r * 1.45 +
          " " +
          r * 0.75 +
          " -" +
          r * 1.45 +
          " " +
          r * 0.75 +
          "Z",
        j % 2 ? a : b,
        1,
        0.21,
      );
    }
  } else {
    for (let v = 0; v < 18; v++) {
      let path = "";
      for (let x = 0; x <= 1680; x += 10) {
        let t = (x / 1680) * Math.PI,
          shift = no === 8 ? 0.25 : 0;
        let y =
          560 +
          (v - 8.5) * 23 * Math.sin(t * 2 + shift) +
          50 * Math.sin(t * 7 + v * 0.24);
        path += (x ? "L" : "M") + pt(x, y);
      }
      motif += P(path, v < 9 ? a : b, 1.15, 0.25);
    }
  }
  s +=
    '<g opacity="' +
    (small ? 0.64 : no === 1 ? 0.54 : 0.33) +
    '">' +
    motif +
    "</g>";
  return s;
}
function zone(z, i) {
  const id = z.id,
    src = page.zones.find((t) => t.id === id);
  if (!src) return "";
  let [x, y, w, h] = z.rect,
    col = small ? ink.frame : src.color,
    lab = src.label;
  if (no === 1) {
    y = i < 4 ? (small ? 90 : 122) : 710;
    h = small ? 320 : 288;
  }
  if (no === 5 || no === 10) {
    if (i < 2) {
      h = no === 10 ? 401 : 375;
      y = no === 10 ? 177 : 178;
    } else {
      y = 620;
      h = 376;
    }
  }
  if ([4, 7].includes(no)) {
    y += 5;
    h -= 9;
  }
  let s =
    box(
      x,
      y,
      w,
      h,
      18,
      small ? ink.surface : "#09192a",
      0.83,
      col,
      small ? 2.7 : 1.35,
      small ? 0.54 : 0.39,
    ) + box(x, y, w, h, 18, col, small ? 0.066 : 0.036);
  for (const u of [x, x + w])
    for (const v of [y, y + h]) {
      const sx = u === x ? 1 : -1,
        sy = v === y ? 1 : -1;
      s += P(
        "M" +
          (u + sx * 52) +
          " " +
          v +
          "H" +
          (u + sx * 18) +
          "Q" +
          u +
          " " +
          v +
          " " +
          u +
          " " +
          (v + sy * 18) +
          "v" +
          sy * 16,
        col,
        small ? 4.2 : 2.1,
        0.92,
      );
    }
  if (no === 1) {
    let label = i < 4 ? lab : lab.split("/")[0].trim(),
      top = i < 4;
    let ty = top ? 160 : 976;
    if (small) {
      ty = top ? 161 : 990;
      label = label.replace(" Campus", "");
    }
    s += txt(
      x + w / 2,
      ty,
      label,
      small ? 46 : 26,
      small ? ink.heading : col,
      "middle",
      "Space Grotesk",
      700,
      -0.65,
    );
  } else if (no === 2) {
    let name = i ? "Ashburn" : "Kansas City";
    s +=
      mono(
        x + 26,
        y + 45,
        "DC-" + (i ? "B" : "A"),
        small ? 25 : 19,
        small ? ink.internet : col,
        "start",
        1.1,
      ) +
      L(
        x + (small ? 110 : 92),
        y + 22,
        x + (small ? 110 : 92),
        y + 47,
        col,
        1.5,
        0.68,
      ) +
      txt(
        x + (small ? 131 : 110),
        y + 46,
        name,
        small ? 42 : 29,
        paper,
        "start",
        "Space Grotesk",
        700,
        -0.6,
      );
  } else if (!small) {
    let right = false,
      tx = x + 21,
      ty = y + 29;
    if ([3, 6, 8].includes(no)) {
      tx = x + w / 2;
      ty = no === 8 ? y + 31 : y + h - 18;
    } else if (no === 9) {
      right = i % 2 === 1;
      ty = y + 41;
      tx = right ? x + w - 25 : x + 25;
    } else if ([5, 10].includes(no)) {
      right = i % 2 === 1;
      tx = right ? x + w - 21 : x + 21;
      ty = y + 33;
    }
    const centered = [3, 6, 8].includes(no);
    if (centered) {
      ty = no === 8 ? y + 28 : y + h - 13;
    }
    let label = lab.toUpperCase(),
      halign = centered ? "middle" : right ? "end" : "start";
    s += mono(tx, ty, label, 16, col, halign, 1.65);
    occupied.push([
      tx - (centered ? label.length * 5.8 : right ? label.length * 11.5 : 0),
      ty - 16,
      label.length * 11.5,
      20,
      "zone " + id,
    ]);
  }
  return '<g data-zone="' + id + '">' + s + "</g>";
}
function gear(n, cl) {
  const r = n.meta.role,
    t = n.type;
  if (small) {
    cl =
      r === "backbone" || r === "sdwan"
        ? ink.sdwan
        : r === "internet"
          ? ink.internet
          : r === "dci"
            ? ink.fiber
            : ink.device;
  }
  let s = "";
  const shape = (d, w = 1.8, fill = face) => P(d, cl, w, 1, fill),
    wire = (d, w = 2) => P(d, cl, w),
    gl = (x, y, sz = 2.4, col = cl) =>
      (small ? "" : dot(x, y, sz * 2.6, col, 0.15 * glow.halo)) +
      dot(x, y, sz, col) +
      dot(x, y, sz * 0.48, "#f6ffff", 0.8);
  const frame = (x, y, w, h, rad = 4, fill = face) =>
    box(x, y, w, h, rad, fill, 1, cl, small ? 2.3 : 1.7, 0.98);
  if (t === "cloud") {
    let bb = r === "backbone",
      scale = bb ? 1.57 : 1.06;
    s =
      halo(0, 0, 171, 110, cl, 0.39) + ell(0, 41, 86, 12, "none", 0.3, cl, 1.2);
    const silhouette =
      "M-60 36C-107 36 -109 -20 -67 -25C-61 -59 -15 -69 8 -42C26 -57 61 -46 64 -18C107 -17 109 36 67 36Z";
    s +=
      (small
        ? ""
        : P(silhouette, cl, 15, 0.09 * glow.halo) +
          P(silhouette, cl, 6, 0.16 * glow.halo)) +
      shape(silhouette, small ? 3.2 : 2.4, small ? ink.surface : "#0d2239") +
      P(silhouette, "none", 0, 0.145, cl);
    s += P("M-83 -11Q-77 -19 -62 -20Q-53 -54 -25 -51", paper, 1.4, 0.48);
    s += txt(
      0,
      bb ? 0 : 4,
      n.label,
      small ? 33 : bb ? 24 : 23,
      paper,
      "middle",
      "Space Grotesk",
      700,
      -0.65,
    );
    if (bb) s += mono(0, 19, "BACKBONE", small ? 13 : 10.5, cl, "middle", 1.8);
    else if (!small)
      s += mono(
        0,
        22,
        r === "sdwan" ? "OVERLAY" : "UNDERLAY",
        11,
        cl,
        "middle",
        1.9,
      );
    return G(0, 0, scale, s);
  }
  if (
    r === "edge" ||
    r === "dci" ||
    t === "switch" ||
    t === "switchEnterprise"
  ) {
    const ap = r === "edge",
      ot = r === "dci",
      w = t === "switchEnterprise" ? 98 : t === "switch" ? 78 : ap ? 76 : 80,
      H = t === "switch" ? 27 : 34;
    let u = w / 2,
      v = H / 2;
    s +=
      box(-u, 2 - v, w, H + 5, 5, "#040c19", 1, cl, 1, 0.6) +
      shape(
        "M-" + u + " " + (-v + 2) + "l9 -10h" + (w - 18) + "l9 10Z",
        1.2,
        "#2c445c",
      );
    s +=
      frame(-u, -v, w, H, 5) +
      L(-u + 4, -v + 3, u - 4, -v + 3, "#d4edff", 1.3, 0.52);
    if (ap) {
      s +=
        wire("M0 -10l-11 17h22Z", 1.9) +
        gl(-u + 8, -6, 2.5, "#61ffc9") +
        gl(-u + 16, -6, 2, "#61ffc9") +
        gl(u - 9, 8, 2, "#ffbb69") +
        gl(u - 17, 8, 2);
      for (let j = 0; j < 3; j++)
        s += L(20 + j * 4, -9, 20 + j * 4, -3, cl, 1.6, 0.8);
    } else if (ot) {
      for (let v of [-21, 0, 21])
        s += frame(v - 7, -7, 14, 14, 3, navy) + gl(v, 0, 3.6);
    } else {
      const cols = w === 98 ? 9 : 7;
      for (let i = 0; i < cols; i++) {
        let x = -u + 6 + i * 8.25;
        s +=
          box(x, -5, 6, 8, 1, "#061423", 1, cl, 0.7, 0.65) +
          box(x + 0.8, -4, 4.4, 2.8, 0.5, cl, i % 3 === 1 ? 0.32 : 0.9) +
          dot(x + 3, 7, 1.23, i % 2 ? "#5bffba" : cl);
      }
      s += gl(u - 10, -5, 2.4, "#57ffb8") + gl(u - 10, 5, 1.9);
    }
  } else if (r === "gateway" || r === "campus" || r === "dc") {
    if (r === "gateway") {
      s += shape("M-29 0L-15 -25H15L29 0L15 25H-15Z", 2);
      for (let j = 0; j < 4; j++)
        s +=
          '<g transform="rotate(' +
          j * 90 +
          ')">' +
          wire("M0 -5V-17M-5 -12L0 -17L5 -12") +
          "</g>";
      s += gl(0, 0, 3);
    } else if (r === "campus") {
      for (let i = -1; i <= 1; i++) {
        let x = i * 21,
          y = i ? -7 : -25;
        s += frame(x - 10, y, 20, 22 - y, 1);
        for (let j = y + 5; j <= 17; j += 7)
          for (let v of [-4, 4]) s += box(x + v - 2, j, 4, 3, 0.4, cl, 0.9);
      }
      s += L(-37, 23, 37, 23, cl, 2.2);
    } else {
      for (let i of [-1, 1]) {
        let x = i * 15;
        s += frame(x - 13, -24, 26, 48, 3);
        for (let y of [-15, -4, 7, 16])
          s += L(x - 8, y, x + 3, y, cl, 2.4) + dot(x + 7, y, 1.5, paper);
      }
    }
  } else if (t === "ap") {
    s +=
      ell(0, 12, 24, 12, face, 1, cl, 1.8) +
      ell(0, 7, 24, 11, "#1a3548", 1, cl, 1.4) +
      gl(0, 8, 3);
    for (let i = 0; i < 3; i++) {
      let k = 9 + i * 6,
        y = -1 - i * 7;
      s += P(
        "M-" + k + " " + y + "Q0 " + (y - k * 0.75) + " " + k + " " + y,
        cl,
        2.5,
        0.99,
      );
    }
  } else if (t === "server" || t === "nas") {
    for (let i = -1; i <= 1; i++) {
      let y = i * 16;
      s +=
        frame(-24, y - 7, 48, 14, 3) +
        gl(-16, y, 1.8) +
        L(-7, y, 16, y, cl, 2, 0.65);
    }
  } else if (t === "database") {
    s +=
      shape("M-21 -16V16C-21 27 21 27 21 16V-16Z") +
      ell(0, -16, 21, 8, "#2f425b", 1, cl, 1.7) +
      wire("M-21 -6C-21 6 21 6 21 -6M-21 5C-21 17 21 17 21 5", 1.2);
  } else if (t === "camera") {
    s +=
      shape("M-24 -17H16L26 -8L-12 3Z") +
      shape("M-14 4L16 -5L22 6L-7 15Z") +
      ell(19, 2, 7, 10, navy, 1, cl, 1.5) +
      gl(19, 2) +
      wire("M-7 14L-14 21H-26M-26 13V25");
  } else if (t === "printer") {
    s +=
      frame(-16, -22, 32, 16, 1) +
      frame(-26, -10, 52, 26, 4) +
      frame(-16, 6, 32, 17, 1) +
      gl(18, -3);
    for (let y of [11, 16]) s += L(-10, y, 10, y, cl, 1.5);
  } else if (t === "mobile") {
    s +=
      frame(-14, -25, 28, 50, 5) +
      box(-11, -19, 22, 36, 2, cl, 0.19) +
      gl(0, 20, 1.4) +
      wire("M-5 -21h10", 1.4) +
      wire("M-6 0l4 4 8 -10");
  } else if (t === "voip") {
    s +=
      frame(-24, -19, 48, 38, 5) +
      frame(-19, -25, 10, 48, 4) +
      box(-4, -13, 21, 9, 1, cl, 0.9);
    for (let x of [0, 7, 14]) for (let y of [1, 7, 13]) s += dot(x, y, 1.7, cl);
  } else if (t === "iot") {
    s +=
      frame(-18, -18, 36, 36, 5) +
      frame(-10, -10, 20, 20, 3, navy) +
      gl(0, 0, 4);
    for (let i = 0; i < 4; i++)
      s +=
        '<g transform="rotate(' +
        i * 90 +
        ')">' +
        wire("M-9 -18v-6M0 -18v-6M9 -18v-6") +
        "</g>";
  } else {
    s +=
      frame(-26, -18, 52, 34, 4) +
      box(-21, -13, 42, 23, 1, "#09162a") +
      wire("M-31 17h62l-4 4h-54Z") +
      ell(0, -6, 4, 4, "none", 1, cl, 1.8) +
      wire("M-8 7Q0 -4 8 7");
  }
  return (
    halo(
      0,
      0,
      t.startsWith("switch") ? 110 : 89,
      70,
      cl,
      small ? 0.43 : 0.265,
    ) + s
  );
}
function dims(n) {
  let r = n.meta.role;
  let [w, h] = {
    edge: [38, 21],
    dci: [40, 21],
    spine: [49, 21],
    border: [49, 21],
    core: [49, 21],
    access: [39, 19],
    leaf: [39, 19],
    backbone: [150, 75],
    sdwan: [99, 45],
    internet: [99, 45],
    campus: [34, 26],
    dc: [32, 26],
    gateway: [29, 26],
  }[r] || [26, 25];
  const z = small
    ? n.type === "cloud"
      ? r === "backbone"
        ? 1.16
        : 1.18
      : no === 2
        ? 1.25
        : [1, 3, 6, 8].includes(no)
          ? 1.43
          : 1.51
    : 1;
  return [w * z, h * z, z];
}
function layoutLinks() {
  groups = {};
  routeSamples = [];
  for (let l of page.links)
    for (let side of ["from", "to"]) {
      const key = l[side] + l[side + "Port"],
        t = nodes[l[side === "to" ? "from" : "to"]];
      (groups[key] ||= []).push([
        l.id,
        "ns".includes(l[side + "Port"]) ? t.x : t.y,
      ]);
    }
  Object.values(groups).forEach((xs) => xs.sort((r, s) => r[1] - s[1]));
}
function port(l, mode) {
  let n = nodes[l[mode]],
    k = l[mode + "Port"] || "e",
    group = groups[n.id + k] || [],
    i = group.findIndex((t) => t[0] === l.id);
  let u = group.length > 1 ? (i / (group.length - 1) - 0.5) * 1.27 : 0;
  let [rx, ry] = dims(n);
  let x = n.x,
    y = n.y;
  if (n.type === "cloud" && k === "e") rx *= 0.75;
  if ("ns".includes(k)) {
    x += rx * u;
    y += (k === "n" ? -1 : 1) * ry * 0.75;
  } else {
    x += (k === "w" ? -1 : 1) * rx * 0.9;
    y += u * ry;
  }
  return [x, y];
}
function makeRoute(l) {
  let [x, y] = port(l, "from"),
    [u, v] = port(l, "to"),
    dy = v - y,
    dx = u - x;
  let first = l.fromPort,
    second = l.toPort,
    vertical = "ns".includes(first);
  const isLong = (no === 9 && l.waypoints) || null;
  let samples = [[x, y]];
  let str = "M" + pt(x, y);
  function bez(x1, y1, x2, y2, x3, y3) {
    str += "C" + pt(x1, y1) + " " + pt(x2, y2) + " " + pt(x3, y3);
    let [x0, y0] = samples.at(-1);
    const f = (t, a, b, c, d) =>
      a * (1 - t) ** 3 +
      3 * b * t * (1 - t) ** 2 +
      3 * c * t * t * (1 - t) +
      d * t ** 3;
    for (let i = 1; i <= 48; i++)
      samples.push([f(i / 48, x0, x1, x2, x3), f(i / 48, y0, y1, y2, y3)]);
  }
  if (isLong) {
    const s = first === "n" ? -1 : 1,
      mid = (x + u) / 2,
      h = 560 + s * (l.layer === "fabric" ? 82 : 127);
    bez(x, y + s * 49, x + dx * 0.04, h, mid, h);
    bez(u - dx * 0.04, h, u, v + s * 49, u, v);
  } else if (no === 1 && l.type === "tunnel") {
    let yh = (y + v) / 2;
    bez(x, y + dy * 0.69, u, v - dy * 0.8, u, v);
  } else if (
    l.type === "wifi" ||
    l.type === "optical" ||
    Math.abs(dx) < 5 ||
    Math.abs(dy) < 5
  ) {
    bez(x + dx / 3, y + dy / 3, x + (dx * 2) / 3, y + (dy * 2) / 3, u, v);
  } else {
    let t = l.layer === "fabric" || l.layer.startsWith("fabric-") ? 0.33 : 0.51;
    if (["internet", "sdwan"].includes(l.layer)) t = 0.32;
    if (no === 10 && l.to.startsWith("leaf")) t = 0.17;
    if (no === 5 && l.to.startsWith("access")) t = 0.22;
    if (vertical) bez(x, y + t * dy, u, v - t * dy, u, v);
    else bez(x + t * dx, y, u - t * dx, v, u, v);
  }
  routeSamples.push({ id: l.id, s: samples, color: l.color, kind: l.type });
  return str;
}
function drawLink(l) {
  let p = makeRoute(l),
    clr = l.color,
    isWan = l.type === "tunnel",
    isWifi = l.type === "wifi",
    opt = l.type === "optical";
  if (small) {
    const route = routeSamples.at(-1);
    const active = galleryHops.has(l.id);
    const warm = no === 2 || opt;
    clr = active
      ? warm
        ? ink.fiber
        : galleryHops.get(l.id) === 0
          ? ink.sdwan
          : ink.internet
      : ink.link;
    route.color = clr;
    const width = opt ? 9 : active ? 7.8 : 5;
    const dash = isWifi ? 'stroke-dasharray="8 13"' : "";
    return (
      '<g data-link="' +
      esc(l.id) +
      '"><title>' +
      esc(l.tooltip || l.id) +
      "</title>" +
      P(p, ink.canvas, width + 6, 0.92) +
      (opt ? P(p, clr, 23, 0.35) + P(p, ink.canvas, 18) : "") +
      P(p, clr, width, active ? 1 : 0.88, "none", 'class="wire" ' + dash) +
      "</g>"
    );
  }
  const w = isWan ? 3 : 2.25,
    op = l.opacity || 0.88;
  let s =
    P(p, navy, w + 3, 0.8) +
    P(p, clr, w * 6, 0.047 * glow.halo) +
    P(p, clr, w * 3, 0.12 * glow.halo);
  const rest = isWifi ? 'stroke-dasharray="4 8"' : "";
  if (opt) {
    s +=
      P(p, clr, 24, 0.12 * glow.halo) +
      P(p, clr, 16, 0.65 * glow.highlight) +
      P(p, navy, 11, 0.8);
  }
  s += P(p, clr, opt ? w * 1.75 : w, op, "none", 'class="wire" ' + rest);
  let points = routeSamples.at(-1).s;
  if (opt || isWan) s += P(p, paper, 0.8, 0.72 * glow.highlight);
  {
    const [px, py] = points[l.type === "poe" ? 29 : 19];
    if (l.type === "poe")
      s += G(
        px,
        py,
        0.9,
        dot(0, 0, 11, navy, 0.94) +
          P("M3 -10L-7 1H0L-3 10L7 -1H0Z", clr, 1, 1, clr),
      );
    else if (
      !isWifi &&
      Math.hypot(
        points[0][0] - points.at(-1)[0],
        points[0][1] - points.at(-1)[1],
      ) > 145
    ) {
      const [dx, dy] =
        points[5 + ((l.id.charCodeAt(2) * 7 + l.id.length) % 37)];
      s +=
        dot(dx, dy, 6.3, clr, 0.21 * glow.halo) + dot(dx, dy, 2.8, paper, 0.98);
    }
  }
  return (
    '<g data-link="' +
    esc(l.id) +
    '"><title>' +
    esc(l.tooltip || l.id) +
    "</title>" +
    s +
    "</g>"
  );
}
function overlap(A, B) {
  return (
    Math.max(0, Math.min(A[0] + A[2], B[0] + B[2]) - Math.max(A[0], B[0])) *
    Math.max(0, Math.min(A[1] + A[3], B[1] + B[3]) - Math.max(A[1], B[1]))
  );
}
function placeLabel(n) {
  const [rx, ry] = dims(n);
  let { x, y, label } = n;
  let pref = n.labelPlacement,
    r = n.meta.role;
  if (no === 1 && ["gateway", "campus", "dc"].includes(r)) pref = "e";
  if (no === 1 && r === "edge") pref = y > 560 ? "s" : "n";
  if (no === 9 && r === "wired") pref = "s";
  if (no === 2 && r === "dci") pref = n.x < 840 ? "w" : "e";
  if ([3, 6, 8].includes(no) && r === "wireless") pref = no === 8 ? "n" : "s";
  const sz = no === 2 ? 16.5 : no === 1 ? 17 : 17;
  if (no === 1 && r === "edge")
    return txt(
      x + (n.id.endsWith("0") ? -23 : 23),
      y + (y > 560 ? 52 : -39),
      label,
      sz,
      n.color,
    );
  if (no === 1 && ["gateway", "campus", "dc"].includes(r))
    return txt(x + 44, y + 6, label, 16, paper, "start");
  if (no === 2 && r === "dci")
    return txt(
      x + (x < 840 ? -59 : 59),
      y + 5,
      "Optical",
      16.5,
      n.color,
      x < 840 ? "end" : "start",
    );
  if (no === 10 && r === "spine") return txt(x, y + 53, label, 17, n.color);
  if (no === 10 && r === "border")
    return txt(
      x + (x < 840 ? -68 : 68),
      y - 5,
      label,
      17,
      n.color,
      x < 840 ? "end" : "start",
    );
  if ([3, 6, 8].includes(no)) {
    if (r === "wireless")
      return txt(x, y + (no === 8 ? -39 : 50), label, 16, paper);
    if (r === "wired")
      return txt(x, y + (no === 8 ? -39 : 50), label, 16, paper);
    if (r === "ap")
      return txt(
        x + (no === 3 ? -40 : 36),
        y + 5,
        label,
        15,
        paper,
        no === 3 ? "end" : "start",
      );
  }
  if ([4, 7].includes(no) && r === "wireless")
    return txt(x, y - 40, label, 16, paper);
  if ([4, 7].includes(no) && r === "ap")
    return txt(x, y + 44, label, 16, paper);

  const ww =
    label
      .split("")
      .reduce(
        (v, ch) =>
          v +
          (/[ .ijlI1]/.test(ch)
            ? 0.33
            : /[wWM]/.test(ch)
              ? 0.88
              : /[A-Z0-9]/.test(ch)
                ? 0.66
                : 0.565),
        0,
      ) *
      sz +
    9;
  const rects = ["n", "s", "e", "w", "ne", "nw", "se", "sw"].map((pos, idx) => {
    let vert = pos.includes("n") ? -1 : pos.includes("s") ? 1 : 0,
      h = pos.includes("e") ? 1 : pos.includes("w") ? -1 : 0;
    let xx = x + h * (ww / 2 + rx * (vert ? 0.52 : 1) + 9),
      yy = y + vert * (ry + (vert < 0 ? 21 : 20));
    let box = [xx - ww / 2, yy - 12, ww, 24, n.id];
    let score = pos === pref ? 0 : idx < 4 ? 10 : 44;
    if (vert && h && pos.includes(pref)) score -= 4;
    if (xx < ww / 2 + 12 || xx > 1668 - ww / 2 || yy > 998 || yy < 126)
      score += 25000;
    for (let rect of occupied) score += overlap(box, rect) * 20;
    for (let route of routeSamples) {
      let cnt = 0;
      for (let [x1, y1] of route.s)
        if (
          x1 > box[0] - 2 &&
          x1 < box[0] + ww + 2 &&
          y1 > yy - 13 &&
          y1 < yy + 13
        )
          cnt++;
      if (cnt > 0) score += 75 + cnt * 3;
    }
    const z = meta.zones.find((z) => z.list.includes(n.id));
    if (z && overlap(box, z.rect) < ww * 24 - 1) score += 97;
    return { score, box, xx, yy, pos };
  });
  let best = rects.sort((r, s) => r.score - s.score)[0];
  const { box: q, xx, yy } = best;
  occupied.push(q);
  labels.push([n.id, best.pos, best.score]);
  let cl = [
    "edge",
    "core",
    "spine",
    "border",
    "access",
    "leaf",
    "dci",
  ].includes(r)
    ? n.color
    : paper;
  let style =
    'stroke="#091827" stroke-linejoin="round" stroke-width="5" paint-order="stroke"';
  return txt(
    fl(xx),
    fl(yy + 6),
    label,
    sz,
    cl,
    "middle",
    "Inter",
    700,
    -0.23,
    style,
  );
}
function fg() {
  let str = "";
  if (no === 2) {
    str +=
      txt(
        840,
        small ? 494 : 506,
        "1.6 Tb/s",
        small ? 64 : 43,
        small ? ink.fiber : d,
        "middle",
        "Space Grotesk",
        700,
        -1.5,
      ) +
      mono(
        840,
        small ? 640 : 630,
        "DARK FIBER",
        small ? 27 : 18,
        paper,
        "middle",
        small ? 3 : 2.7,
      );
    occupied.push(
      [717, 452, 246, 72, "dci title"],
      [735, 600, 210, 54, "fiber"],
    );
  }
  for (const n of page.nodes) {
    const [w, h] = dims(n);
    occupied.push([n.x - w - 4, n.y - h - 4, w * 2 + 8, h * 2 + 8, n.id]);
  }
  for (const n of page.nodes) {
    let [w, h, z] = dims(n);
    let s = G(n.x, n.y, z, gear(n, n.color));
    if (!small && n.type !== "cloud") s += placeLabel(n);
    str +=
      '<g data-node="' +
      esc(n.id) +
      '"><title>' +
      esc(n.tooltip || n.label) +
      "</title>" +
      s +
      "</g>";
  }
  return str;
}
// Highlight only links traversed by the examples in the native document.
const galleryHops = new Map();
function plate(th) {
  small = th;
  labels = [];
  occupied = [];
  gradients = new Set();
  layoutLinks();
  [a, b, c, d] = meta.palette;
  const flows = [];
  galleryHops.clear();
  if (small) {
    a = ink.frame;
    b = ink.link;
    page.flowPaths.forEach(({ id, waypoints }, index) => {
      const hops = [];
      for (let j = 1; j < waypoints.length; j++) {
        const u = waypoints[j - 1],
          v = waypoints[j];
        const hop = page.links.find(
          (l) => (l.from === u && l.to === v) || (l.from === v && l.to === u),
        );
        if (!hop) throw Error("Missing hop " + u + " to " + v);
        galleryHops.set(hop.id, index);
        hops.push({ link: hop.id, reverse: hop.from !== u });
      }
      flows.push({ id, hops });
    });
  }
  let s = backdrop() + (small ? "" : heading());
  meta.zones.forEach((z, i) => (s += zone(z, i)));
  const links = small
    ? [...page.links].sort(
        (x, y) => Number(galleryHops.has(x.id)) - Number(galleryHops.has(y.id)),
      )
    : page.links;
  s += links.map(drawLink).join("") + fg();
  if (!small)
    console.log(
      meta.slug,
      labels.filter((x) => x[2] >= 74),
    );
  if (small)
    fs.writeFileSync(
      "thumb/" + meta.slug + ".paths.json",
      JSON.stringify({ links: routeSamples, flows }),
    );
  const geom = "0 0 1680 1120";
  return (
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="' +
    geom +
    '" width="1680" height="1120" role="group" aria-label="' +
    esc(doc.title) +
    '"><title>' +
    esc(doc.title) +
    "</title><desc>" +
    esc(page.caption) +
    "</desc>" +
    defs() +
    s +
    "</svg>"
  );
}
for (let sl of ["posters", "svg", "thumb"])
  fs.mkdirSync(sl, { recursive: true });
for (let file of fs
  .readdirSync("json")
  .filter((n) => n.endsWith(".json"))
  .sort()) {
  doc = read("json/" + file);
  meta = read("build/" + file);
  no = meta.num;
  const selected = process.argv.slice(2).filter((v) => v !== "--cards");
  if (selected.length && !selected.includes(String(no))) continue;
  page = doc.pages[0];
  nodes = Object.fromEntries(page.nodes.map((n) => [n.id, n]));
  const svg = process.argv.includes("--cards") ? null : plate(false),
    thumb = plate(true);
  if (svg) fs.writeFileSync("svg/" + meta.slug + ".svg", svg);
  fs.writeFileSync("thumb/" + meta.slug + ".svg", thumb);
  for (let [img, sz, file] of [
    [svg, 3360, "posters/"],
    [thumb, 1200, "thumb/"],
  ]) {
    if (!img) continue;
    let render = new Resvg(img, { font, fitTo: { mode: "width", value: sz } });
    fs.writeFileSync(file + meta.slug + ".png", render.render().asPng());
  }
}
