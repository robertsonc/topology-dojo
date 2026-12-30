import { proposedLinks } from './landing-proposal.js';
import source from '../public/landing/kansas-city.json' with { type: 'json' };

// A presentation drawing of the downloadable document. Every highlighted
// segment has to resolve to a real link between successive flow waypoints.
const page = source.pages[0]!;
type Device = (typeof page.nodes)[number];
const devices = new Map(page.nodes.map((node) => [node.id, node]));
const at = (id: string) => devices.get(id)!;

const ports = Array.from(
  { length: 16 },
  (_, i) => `<use href="#port" x="${-44 + i * 4.7 + Math.floor(i / 4) * 2}"/>`,
).join('');

const symbols = `<defs>
  <linearGradient id="case" x2="0" y2="1"><stop stop-color="#344954"/><stop offset="1" stop-color="#15232c"/></linearGradient>
  <linearGradient id="lid" x2="0" y2="1"><stop stop-color="#526874"/><stop offset="1" stop-color="#324854"/></linearGradient>
  <linearGradient id="disk"><stop stop-color="#233440"/><stop offset=".36" stop-color="#405765"/><stop offset=".9" stop-color="#233541"/><stop offset="1" stop-color="#162630"/></linearGradient>
  <g id="port" fill="#0b141b" stroke="#849da9" stroke-width=".45">
    <rect y="1" width="3.6" height="4.2" rx=".55"/><rect y="7.5" width="3.6" height="4.2" rx=".55"/>
  </g>
  <g id="switch" stroke="currentColor" stroke-linejoin="round">
    <path d="M-52 -3L-40 -20Q-39 -22 -36 -22H36Q39 -22 40 -20L52 -3V4H-52Z" fill="url(#lid)"/>
    <path d="M-30 -13H-5L-9 -16M30 -10H5L9 -7M-2 -7H-21L-18 -10M2 -16H21L18 -13" stroke-width="1.45" fill="none" stroke-linecap="round"/>
    <rect x="-52" y="-3" width="104" height="22" rx="3.5" fill="url(#case)" stroke-width="1.5"/>
    <path d="M-50 15H50" stroke-opacity=".3"/>
    ${ports}
    <g fill="currentColor" stroke="none"><circle cx="44" cy="3" r="1.45"/><circle cx="44" cy="9" r="1.45"/></g>
  </g>
  <g id="unit" stroke="currentColor" stroke-linejoin="round">
    <path d="M-31 -5L-25 -13H25L31 -5V0H-31Z" fill="url(#lid)"/>
    <rect x="-31" y="-6" width="62" height="12" rx="2.5" fill="url(#case)" stroke-width="1.3"/>
    <circle cx="-24" r="1.7" fill="currentColor" stroke="none"/>
    <path d="M-16 0H8M15 0H24" stroke-width="2.6" opacity=".6"/>
  </g>
  <g id="server"><use href="#unit" y="20"/><use href="#unit" y="4"/><use href="#unit" y="-12"/></g>
  <g id="database" stroke="currentColor" stroke-width="1.5">
    <path d="M-24 -19V19C-24 30 24 30 24 19V-19Z" fill="url(#disk)"/>
    <path d="M-24 -7C-24 4 24 4 24 -7M-24 6C-24 17 24 17 24 6" fill="none"/>
    <ellipse cy="-19" rx="24" ry="8" fill="url(#lid)"/>
    <path d="M-14 -7l2 .5M-14 6l2 .5M-14 19l2 .5" stroke-width="2.5" stroke-linecap="round"/>
  </g>
</defs>`;

function device(n: Device): string {
  const spine = n.type === 'switchEnterprise';
  const leaf = n.type === 'switch';
  const icon = spine ? 'switch' : n.type;
  const label = leaf
    ? n.x > 720
      ? 'x="-10" y="48" text-anchor="end"'
      : 'x="10" y="48" text-anchor="start"'
    : `y="${spine ? -40 : 53}" text-anchor="middle"`;
  return `<g transform="translate(${n.x / 2} ${n.y / 2})">
    <use href="#${icon}" transform="scale(${spine ? 1.28 : 1})"/>
    <text ${label}${leaf ? ' class="leaf-label"' : ''}>${n.label}</text>
  </g>`;
}

function cable(from: string, to: string): string {
  const a = at(from),
    b = at(to);
  // Spread the eight fabric uplinks across the switch faceplates.
  const uplink = a.type === 'switchEnterprise';
  const x = a.x / 2 + (uplink ? (b.x / 2 - 360) / 6 : 0);
  const u = b.x / 2 + (uplink ? (a.x / 2 - 360) / 6 : 0);
  const y = a.y / 2 + (uplink ? 24 : 19),
    v = b.y / 2 - (uplink ? 22 : 26);
  const mid = (y + v) / 2;
  return `M${x} ${y}C${x} ${mid} ${u} ${mid} ${u} ${v}`;
}

function route(flow: (typeof page.flowPaths)[number]): string {
  const ids = flow.waypoints;
  const hops = ids.slice(1).map((id, i) => {
    const prev = ids[i]!;
    const link = page.links.find(
      (l) =>
        (l.from === prev && l.to === id) || (l.to === prev && l.from === id),
    );
    if (!link) throw new Error('Broken landing example ' + flow.id);
    return `<use href="#${link.id}" class="underlay"/><use href="#${link.id}" class="highlight"/>`;
  });
  return `<g class="route ${flow.id}">${hops.join('')}${ids.map((id) => device(at(id))).join('')}</g>`;
}

// Keep each example link aligned with the same device positions as the
// downloadable variants. Offset the two endpoints from the existing cables.
const proposals = proposedLinks.map(({ id, from, to }) => {
  const leaf = at(from),
    host = at(to);
  const sign = Math.sign(host.x - leaf.x);
  const x = leaf.x / 2 + sign * 34,
    y = leaf.y / 2 + 19;
  const u = host.x / 2 - sign * 18,
    v = host.y / 2 - 26;
  const mid = (y + v) / 2;
  return {
    id,
    label: host.label + ' ↔ ' + leaf.label,
    d: `M${x} ${y}C${x} ${mid} ${u} ${mid} ${u} ${v}`,
  };
});

export const reviewOptions = proposals
  .map(
    ({ id, label }, i) =>
      `<label><input type="checkbox" value="${1 << i}" data-link="${id}" checked> ${label}</label>`,
  )
  .join('');

export const fabric = `<svg class="fabric" viewBox="0 0 720 420" role="img" aria-label="Two spines each connect to four leaves. App 01 and DB 02 attach to Leaf 01 and Leaf 04.">
  ${symbols}
  <g class="cables">${page.links.map(({ id, from, to }) => `<path id="${id}" d="${cable(from, to)}"/>`).join('')}</g>
  <g class="proposal-lines">${proposals.map(({ id, d }) => `<path data-add="${id}" d="${d}"/>`).join('')}</g>
  ${page.nodes.map(device).join('')}
  ${page.flowPaths.map(route).join('')}
</svg>`;

export const paths = page.flowPaths
  .map(
    ({ id, name, waypoints }, i) =>
      `<button type="button" data-path="${id}" aria-pressed="${!i}" aria-label="${name}" data-steps="${waypoints.map((id) => at(id).label).join(' → ')}">${name}</button>`,
  )
  .join('');
export const firstPath = page.flowPaths[0]!.waypoints.map(
  (id) => at(id).label,
).join(' → ');
