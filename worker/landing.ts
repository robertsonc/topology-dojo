import { paths, firstPath, reviewOptions } from './landing-fabric.js';

// The build renders only these examples and serves their original JSON.
// slug, title, design, and alternative text for the illustration
export const SHOWCASE = [
  [
    '01-multicloud',
    'Multicloud SD-WAN',
    'Cloud backbone',
    'An SD-WAN backbone joins AWS, Azure, GCP, OCI, two campuses and two data centers.',
  ],
  [
    '02-dark-fiber',
    '1.6 Tb/s dark fiber',
    'Data center interconnect',
    'Kansas City and Ashburn spine-leaf fabrics joined by a 1.6 Tb/s dark fiber interconnect.',
  ],
  [
    '03-seattle',
    'Seattle design studio',
    'Collapsed core',
    'A collapsed core connects wired workstations and Wi-Fi to SD-WAN and the internet.',
  ],
  [
    '04-portland',
    'Portland distribution center',
    'IP Clos',
    'A distribution center connects wired and wireless devices through an IP Clos fabric to SD-WAN and the internet.',
  ],
  [
    '05-denver',
    'Denver clinic',
    'Collapsed core',
    'A clinic connects its wired and Wi-Fi networks to SD-WAN and the internet through a collapsed core.',
  ],
  [
    '06-minneapolis',
    'Minneapolis research lab',
    'IP Clos',
    'An IP Clos fabric connects the lab’s wired and wireless equipment to SD-WAN and the internet.',
  ],
  [
    '07-chicago',
    'Chicago flagship store',
    'Collapsed core',
    'A retail network uses a collapsed core to connect wired and Wi-Fi clients to SD-WAN and the internet.',
  ],
  [
    '08-boston',
    'Boston media studio',
    'IP Clos',
    'A media studio routes wired and Wi-Fi traffic through an IP Clos fabric to SD-WAN and the internet.',
  ],
  [
    '09-phoenix',
    'Phoenix hotel',
    'Collapsed core',
    'A hotel’s wired and wireless networks share a collapsed core with SD-WAN and internet access.',
  ],
  [
    '10-miami',
    'Miami marine terminal',
    'IP Clos',
    'An IP Clos fabric connects wired and Wi-Fi devices at the terminal to SD-WAN and the internet.',
  ],
] as const;

export type LandingMode = 'front' | 'login';

export interface LandingOptions {
  /** Fixed provider labels and safe local start links from the Worker. */
  providers: { label: string; href: string }[];
  /** Guest entry: the editor without an account (`/try`). */
  tryHref: string;
  mode: LandingMode;
}

const repo = 'https://github.com/robertsonc/topology-dojo';
const guide = repo + '/blob/main/docs/USER_GUIDE.md';

const drawings = {
  arrow: 'M4 12H20M14 6L20 12L14 18',
  expand: 'M15 4H20V9M9 20H4V15M14 10L20 4M10 14L4 20',
  external: 'M5 19L18 6M7 6H18V17',
  previous: 'M15 6L9 12L15 18',
  next: 'M9 6L15 12L9 18',
  download: 'M12 3V15M7 10L12 15L17 10M4 15V20H20V15',
  layers: 'M3 7L12 2L21 7L12 12ZM3 12L12 17L21 12M3 17L12 22L21 17',
  grid: 'M3 3H10V10H3ZM14 3H21V10H14ZM3 14H10V21H3ZM14 14H21V21H14Z',
  close: 'M6 6L18 18M6 18L18 6',
  path: 'M8 5A3 3 0 1 1 2 5A3 3 0 1 1 8 5ZM16 19A3 3 0 1 1 22 19A3 3 0 1 1 16 19ZM8 5H18A3.5 3.5 0 0 1 18 12H6A3.5 3.5 0 0 0 6 19H16',
  human:
    'M15.5 7a3.5 3.5 0 1 1-7 0a3.5 3.5 0 1 1 7 0ZM4.5 21v-2a5 5 0 0 1 5-5h5a5 5 0 0 1 5 5v2',
  collab:
    'M11 7a3.5 3.5 0 1 1-7 0a3.5 3.5 0 1 1 7 0ZM1.5 20v-2a4 4 0 0 1 4-4h4a4 4 0 0 1 4 4v2M15 4a3.3 3.3 0 0 1 0 6.5M17 14a5 5 0 0 1 5 5v1',
  agent:
    'M3 9Q3 7 5 7H19Q21 7 21 9V18Q21 20 19 20H5Q3 20 3 18ZM12 7V3H9M8 12V15M16 12V15M1 12V15M23 12V15',
  copy: 'M9 9H21V21H9ZM5 15H3V3H15V5',
  play: 'M6 4L20 12L6 20Z',
  stop: 'M6 6H18V18H6Z',
} as const;

function icon(key: keyof typeof drawings): string {
  return `<svg viewBox="0 0 24 24" width="18" height="18" class="icon" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${drawings[key]}"/></svg>`;
}

const github = `<svg viewBox="0 0 24 24" class="icon" width="19" height="19" fill="currentColor" aria-hidden="true"><path d="M12 .7a11.6 11.6 0 0 0-3.67 22.6c.58.11.79-.24.79-.55V20.6c-3.23.7-3.91-1.37-3.91-1.37-.52-1.35-1.29-1.7-1.29-1.7-1.05-.72.08-.71.08-.71 1.16.08 1.77 1.19 1.77 1.19 1.04 1.78 2.73 1.27 3.4.97.11-.75.41-1.27.74-1.56-2.58-.29-5.29-1.29-5.29-5.73 0-1.27.45-2.3 1.19-3.12-.12-.29-.52-1.48.12-3.08 0 0 .98-.31 3.19 1.19a11 11 0 0 1 5.82 0c2.21-1.5 3.18-1.19 3.18-1.19.64 1.6.24 2.79.12 3.08.75.82 1.2 1.85 1.2 3.12 0 4.45-2.73 5.43-5.31 5.72.42.36.79 1.07.79 2.16v3.18c0 .31.21.67.8.55A11.6 11.6 0 0 0 12 .7Z"/></svg>`;
const brand = `<a href="#top" class="brand" aria-label="Topology Dojo home">
  <svg viewBox="0 0 40 40" width="37" height="37" aria-hidden="true">
    <path d="M20 4L36 20L20 36L4 20ZM20 4V36M4 20H36" fill="none" stroke="currentColor" stroke-width="1.7"/>
    <g fill="currentColor"><circle cx="20" cy="4" r="3.7"/><circle cx="36" cy="20" r="3.7"/><circle cx="20" cy="36" r="3.7"/><circle cx="4" cy="20" r="3.7"/></g>
    <circle cx="20" cy="20" r="5" stroke="currentColor" stroke-width="2.2" fill="#0a131b"/>
  </svg><span>Topology <b>Dojo</b></span></a>`;

const authoring = `<div class="authors enhanced" role="group" aria-label="Choose how to author the diagram">
  <button type="button" data-author="human" aria-pressed="true" aria-controls="mode-intro example-sheet">${icon('human')} Human</button>
  <button type="button" data-author="collab" aria-pressed="false" aria-controls="mode-intro example-sheet">${icon('collab')} Human + Agent Collab</button>
  <button type="button" data-author="agent" aria-pressed="false" aria-controls="mode-intro example-sheet">${icon('agent')} Agent via MCP</button>
</div>
<div id="mode-intro" aria-live="polite">
  <p class="summary" data-view="human">Place devices, connect ports, and compare routes over the links you draw. Export to Visio, PowerPoint, or SVG.</p>
  <p class="summary" data-view="collab" hidden>Work with your agent in one cloud workspace. Preview proposed edits to your diagram and choose which to keep.</p>
  <p class="summary" data-view="agent" hidden>Ask your agent to build a topology, validate the layout, and export an editable diagram from your MCP client.</p>
</div>`;

function providerLink({
  label,
  href,
}: LandingOptions['providers'][number]): string {
  const graphic =
    label === 'GitHub'
      ? github
      : label === 'Apple'
        ? '<img src="/landing/apple-sign-in.png" alt="Sign in with Apple" width="260" height="36">'
        : `<img src="/landing/${label === 'Google' ? 'google.png' : 'microsoft.svg'}" alt="" width="20">`;
  return `<a class="button provider" href="${href}">${graphic}${label === 'Apple' ? '' : 'Sign in with ' + label}</a>`;
}

function actions(o: LandingOptions): string {
  if (o.mode === 'login' && o.providers.length > 1)
    return `
    <div class="actions providers" id="sign-in" role="group" aria-label="Sign in">
      ${o.providers.map(providerLink).join('')}
    </div>
    <p class="hint">We use your account ID and available display name to identify you. <a href="/privacy/">Privacy Policy</a></p>
    <p class="hint"><a href="${o.tryHref}">Continue without an account</a></p>`;
  if (o.mode === 'login')
    return `
    <div class="actions">
      <a class="button primary" href="${o.providers[0]!.href}" aria-label="Sign in with GitHub to enter Topology Dojo">${github} Sign in with GitHub</a>
    </div>
    <p class="hint">We use your account ID and available display name to identify you. <a href="/privacy/">Privacy Policy</a></p>
    <p class="hint"><a href="${o.tryHref}">Or continue without an account.</a></p>`;
  return `
    <div data-view="human">
    <div class="actions">
      <a class="button primary" href="${o.tryHref}" aria-label="Enter Topology Dojo without signing up">Enter the Dojo ${icon('arrow')}</a>
      <a class="button secondary" href="#examples">${icon('grid')} View examples</a>
    </div>
    <p class="hint">No sign-up needed. Your draft stays in this browser.</p>
    </div>
    <div data-view="collab" hidden>
      <div class="actions">
        ${o.providers.length > 1 ? '<a class="button primary" href="/login">Sign in</a>' : `<a class="button primary" href="${o.providers[0]!.href}">${github} Sign in with GitHub</a>`}
        <a class="button secondary" href="${guide}#connect-an-agent">Setup guide ${icon('external')}</a>
      </div>
      <p class="hint">Try the sample without changing your workspace.</p>
    </div>
    <div data-view="agent" hidden>
      <div class="actions">
        <button type="button" class="button primary" data-copy="endpoint">${icon('copy')} <span>Copy MCP URL</span></button>
        <a class="button secondary" href="${guide}#hosted-mcp-endpoint">Setup guide ${icon('external')}</a>
      </div>
      <p class="hint" id="endpoint">https://topology-dojo.harnessed.cloud/mcp</p>
    </div>`;
}

function arrows(subject: string): string {
  return `<button type="button" class="square prev" aria-label="Previous ${subject}">${icon('previous')}</button>
    <button type="button" class="square next" aria-label="Next ${subject}">${icon('next')}</button>`;
}

const cards = SHOWCASE.map(
  ([slug, title, category, alt]) => `
  <article class="card">
    <a class="preview" href="/landing/atlas/${slug}.svg" data-loop="/landing/atlas/${slug}-play.svg" aria-label="Preview ${title}">
      <div class="picture">
        <img src="/landing/atlas/${slug}.svg" alt="${alt}" loading="lazy" width="1680" height="1120">
        <span class="magnify">${icon('expand')}</span>
      </div>
      <h3>${title}</h3>
      <p>${category}</p>
    </a>
    <a class="source" href="/landing/atlas/${slug}.json" download="${slug}.json" aria-label="Download editable ${title} JSON" title="Download editable JSON">${icon('download')}</a>
  </article>`,
).join('');

const examples = `<section id="examples" aria-labelledby="gallery-heading">
  <div class="wrap">
    <div class="section-head">
      <h2 id="gallery-heading">Example topologies</h2>
      <div class="gallery-tools enhanced">
        <button class="all" aria-expanded="false" aria-controls="cards" type="button">View all ${SHOWCASE.length}</button>
        ${arrows('examples')}
      </div>
    </div>
    <div class="cards" id="cards">${cards}</div>
  </div>
  <dialog aria-labelledby="preview-name" aria-describedby="preview-info">
    <div class="dialog-top">
      <h2 id="preview-name" aria-live="polite"></h2>
      <div class="controls">${arrows('diagram')}
        <button type="button" autofocus class="square close" aria-label="Close preview">${icon('close')}</button>
      </div>
    </div>
    <div class="viewer" tabindex="0" role="region" aria-labelledby="preview-name">
      <img class="detail" alt="">
    </div>
    <div class="dialog-info">
      <p id="preview-info"></p>
      <div class="actions">
        <button type="button" class="button secondary zoom" aria-label="Zoom in" aria-pressed="false" title="Zoom in">${icon('expand')}</button>
        <button type="button" class="button secondary play" aria-pressed="false"><span>${icon('play')} Play paths</span><span>${icon('stop')} Stop paths</span></button>
        <a class="button primary" id="download" download>${icon('download')} Download JSON</a>
      </div>
      <p class="hint">To edit this diagram, save your current work and open the JSON in Topology Dojo with <strong>File → Open</strong>.</p>
    </div>
  </dialog>
</section>`;

const drawing = `<figure class="sheet" id="example-sheet" data-route="path1">
  <figcaption>
    <span>${icon('layers')} Kansas City DC <span class="slash">/</span> <span class="muted" data-view="human">Spine–leaf</span><span class="muted" data-view="collab" hidden>Sample proposal</span><span class="muted" data-view="agent" hidden>MCP example</span></span>
    ${[1, 2, 3].map((n) => `<a class="download revised" hidden data-variant="${n}" href="/landing/review/kansas-city-${n}.json" download="kansas-city-${n}.json" aria-label="Download revised Kansas City JSON">${icon('download')} JSON</a>`).join('')}
    <span class="proposal-note" hidden>New links</span>
    <a class="download original" href="/landing/kansas-city.json" download="kansas-city.json" aria-label="Download editable Kansas City JSON" title="Download JSON to open with File → Open">${icon('download')} JSON</a>
  </figcaption>
  <img class="fabric" src="/landing/fabric/path1.svg" alt="App 01 to DB 02 through Spine 01 in a two-spine, four-leaf fabric.">
  <div class="trace" data-view="human">
    <span>${icon('path')} App 01 <span class="direction">→</span> DB 02</span>
    <div class="choices enhanced" role="group" aria-label="Select an example path">${paths}</div>
    <span class="path-status" aria-live="polite">${firstPath}</span>
  </div>
  <div class="review" data-view="collab" hidden>
    <div class="pending">
      <div class="edits" role="group" aria-label="Proposed second uplinks">${reviewOptions}</div>
      <button type="button" class="apply">Accept selected</button>
    </div>
    <div class="accepted" hidden>
      <span role="status"></span>
      <button type="button" class="reset">Reset sample</button>
    </div>
  </div>
  <div class="request" data-view="agent" hidden>
    <p id="prompt">Draw Kansas City DC with two spines and four leaves. Show two paths from App 01 to DB 02, one per spine. Check the layout and export JSON.</p>
    <button type="button" class="square" data-copy="prompt" title="Copy example prompt" aria-label="Copy example prompt">${icon('copy')}</button>
  </div>
  <span class="copy-status" role="status"></span>
</figure>`;

const workflow = `<section id="workflow" class="wrap" aria-labelledby="workflow-heading">
  <div class="section-head"><h2 id="workflow-heading">Three ways to build a topology</h2>
    <a class="text-link" href="${guide}">User guide ${icon('external')}</a>
  </div>
  <div class="steps">
    <section>${icon('human')}<h3>Human</h3><p>Start with a template or a blank canvas. Select two devices and use <strong>Analyze path</strong> to compare routes. Your guest draft stays in this browser.</p>
    <a class="text-link" href="${guide}#a-practical-first-diagram-workflow">Build your first diagram ${icon('external')}</a></section>
    <section>${icon('collab')}<h3>Human + Agent Collab</h3><p>Save to the cloud and choose <strong>File → Connect an agent</strong>. Review proposals by default or grant direct edits on one page for 10 minutes. Revoke access anytime.</p>
    <a class="text-link" href="${guide}#review-agent-proposals">Review proposals ${icon('external')}</a></section>
    <section>${icon('agent')}<h3>Agent via MCP</h3><p>Connect your MCP client and sign in with your diagram account. Ask your agent to create and check a topology, then open its JSON in the editor.</p>
    <a class="text-link" href="${guide}#hosted-mcp-endpoint">Set up MCP ${icon('external')}</a></section>
  </div>
</section>`;

export function landingPage(o: LandingOptions): Response {
  const choosing = o.mode === 'login' && o.providers.length > 1;
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="theme-color" content="#091219">
<meta name="description" content="Draw network topologies by hand, co-author a cloud diagram with your agent, or build and export diagrams through MCP.">
<title>Topology Dojo · ${choosing ? 'Sign in' : 'Network diagram editor'}</title>
<link rel="stylesheet" href="/landing/graphite.css?v=2">
<script defer src="/landing/graphite.js?v=2"></script>
</head>
<body id="top">
<header><div class="wrap bar">
  ${brand}
  <nav aria-label="Main navigation">
    <a href="#examples">Examples</a><a href="#workflow">Ways to work</a><a href="${guide}">Docs ${icon('external')}</a>
  </nav>
  ${choosing ? '' : o.providers.length > 1 ? `<a class="button sign" href="/login">Sign in ${icon('arrow')}</a>` : `<a class="button sign" href="${o.providers[0]!.href}" aria-label="Sign in with GitHub">${github} <span>Sign in<span class="long"> with GitHub</span></span></a>`}
</div></header>
<main>
  <div class="wrap hero" data-mode="human">
    <section class="intro">
      ${
        choosing
          ? `<p class="eyebrow">Topology Dojo</p>
      <h1>Sign in</h1>
      <p class="summary">Each sign-in method has its own diagrams. To open existing work, use the same account as before.</p>`
          : `<p class="eyebrow">Network diagram editor</p>
      <h1>Draw the network.<br><em>Trace the path.</em></h1>
      ${authoring}`
      }
      ${actions(o)}
    </section>
    ${drawing}
  </div>
  ${examples}
  ${workflow}
</main>
<footer><div class="wrap">
  <p>Sign in for cloud diagrams, revision history, and share links.</p>
  <a class="text-link" href="/privacy/">Privacy Policy</a>
  <a class="text-link" href="${repo}">${github} Source code ${icon('external')}</a>
</div></footer>
</body></html>`;
  return new Response(html, {
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'strict-origin-when-cross-origin',
      'content-security-policy':
        "default-src 'none'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'none'; font-src 'self'; base-uri 'none'; frame-ancestors 'none'",
    },
  });
}

// Keep the entry point used by the existing auth routes.
export { landingPage as cinematicLoginPage };
