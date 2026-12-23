import { rehearseHubs, type Outage } from '../stories/hub-rehearsal.js';
import { registerOverlay } from './overlay.js';

/** A read-only comparison. It takes no document, storage or network handle. */
export function openHubRehearsal(mount: HTMLElement): void {
  let outage: Outage = 'both';
  let steps = rehearseHubs(outage);
  const scrim = document.createElement('div');
  scrim.className = 'sdw-scrim';
  scrim.innerHTML = `
    <section class="dialog rh-dialog" role="dialog" aria-modal="true" aria-labelledby="rh-title" aria-describedby="rh-scope">
      <header class="dialog-head">
        <h2 class="dialog-title" id="rh-title">Hub outage rehearsal</h2>
        <span class="badge badge-accent">Simulation</span>
      </header>
      <div class="dialog-body scroll-slim">
        <p class="hint" id="rh-scope">This example uses a separate EdgeConnect fabric with two HA branches. Your diagram and wizard settings stay unchanged.</p>
        <div class="rh-controls">
          <span class="section-label">Take offline</span>
          <div class="seg" role="group" aria-label="Take offline">
            <button type="button" data-outage="first">Hub 1</button>
            <button type="button" data-outage="second">Hub 2</button>
            <button type="button" data-outage="both">Both hubs</button>
          </div>
        </div>
        <div class="rh-steps" role="group" aria-label="Rehearsal step">
          <button type="button" class="btn">Baseline <strong></strong></button>
          <button type="button" class="btn">Outage <strong></strong></button>
          <button type="button" class="btn">Restored <strong></strong></button>
        </div>
        <div class="rh-result" role="status" aria-live="polite" aria-atomic="true"></div>
        <section class="rh-map" aria-label="Modeled overlay between branch 1 and branch 2">
          <div class="rh-end"><b>BR01</b> EC1</div>
          <div class="rh-vias">
            <div class="rh-route"><span>Hub 1 <b></b></span></div>
            <div class="rh-route"><span>Hub 2 <b></b></span></div>
          </div>
          <div class="rh-end"><b>BR02</b> EC1</div>
        </section>
        <p class="hint">An eligible hub needs active tunnels to both branches on the Default overlay. Each path uses one hub.</p>
        <details class="rh-drawing">
          <summary></summary>
          <p class="hint">These paths follow the visible drawing, up to two hops longer than the shortest route. Underlay tunnels are hidden.</p>
          <ol class="data" tabindex="0" aria-label="Paths on the drawing"></ol>
        </details>
        <div class="rh-clouds"></div>
        <p class="hint">Two paths cross shared WAN symbols without passing through a hub. The MPLS path also crosses both HA links. These connections alone cannot establish an overlay tunnel.</p>
        <div class="rh-forwarding">Actual forwarding <strong></strong><span class="hint">No routes, policies or traffic observations were collected.</span></div>
      </div>
      <footer class="dialog-foot"><button type="button" class="btn" data-close>Close example</button></footer>
    </section>`;
  const choices = [
    ...scrim.querySelectorAll<HTMLButtonElement>('[data-outage]'),
  ];
  const times = [
    ...scrim.querySelectorAll<HTMLButtonElement>('.rh-steps button'),
  ];
  const lanes = [...scrim.querySelectorAll<HTMLElement>('.rh-route')];
  const live = scrim.querySelector<HTMLElement>('.rh-result')!;
  const drawing = scrim.querySelector('summary')!;
  const list = scrim.querySelector('ol')!;
  const clouds = scrim.querySelector<HTMLElement>('.rh-clouds')!;
  function show(index: number) {
    const step = steps[index]!;
    choices.forEach((b) =>
      b.setAttribute('aria-pressed', String(b.dataset.outage === outage)),
    );
    times.forEach((b, i) => {
      b.setAttribute('aria-pressed', String(index === i));
      const count = steps[i]!.eligible;
      b.querySelector('strong')!.textContent =
        count === 1 ? '1 path' : count + ' paths';
    });
    live.textContent =
      step.name + ' · ' + step.eligible + ' of 2 overlay paths eligible';
    lanes.forEach((lane, i) => {
      const usable = step.hubs[i]!;
      lane.classList.toggle('rh-down', !usable);
      lane.querySelector('b')!.textContent = usable ? 'Eligible' : 'Down';
    });
    drawing.textContent =
      'Drawing · ' + step.drawn.length + ' paths within four hops';
    list.replaceChildren(
      ...step.drawn.map((route) => {
        const row = document.createElement('li');
        row.textContent = route.join(' → ');
        return row;
      }),
    );
    list.scrollTop = 0;
    clouds.replaceChildren(
      ...step.transportRoutes.map((route) => {
        const row = document.createElement('div');
        row.className = 'rh-cable';
        for (const { label, type } of route) {
          const item = document.createElement('span');
          item.textContent = label;
          if (type === 'cloud') item.className = 'rh-transport';
          row.append(item);
        }
        return row;
      }),
    );
    scrim.querySelector('.rh-forwarding strong')!.textContent = step.forwarding;
  }
  choices.forEach((button) =>
    button.addEventListener('click', () => {
      const next = button.dataset.outage as Outage;
      steps = rehearseHubs(next);
      outage = next;
      show(1);
    }),
  );
  times.forEach((button, i) => button.addEventListener('click', () => show(i)));
  show(1);
  mount.append(scrim);
  const close = () => {
    scrim.remove();
    release();
  };
  const release = registerOverlay(scrim, { close, initialFocus: choices[2] });
  scrim.querySelector('[data-close]')!.addEventListener('click', close);
  scrim.addEventListener('click', (e) => {
    if (e.target === scrim) close();
  });
}
