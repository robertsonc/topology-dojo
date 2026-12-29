/**
 * The colour control of the properties panel: one button that shows the
 * colour (a swatch and its value, "Auto" while unset) and opens a small
 * popover with the swatches of a palette, a fine
 * adjustment, a hex field and "Auto".
 *
 * The popover keeps the data contract the panel's wiring already reads, so
 * the code that writes the document does not change: the hex field carries
 * the field's binding (`data-key` + `data-kind="color"` for a node or link,
 * `data-akey` + `data-akind="color"` for an annotation) and the swatches are
 * a `[data-swatch]` / `[data-aswatch]` group of `[data-color]` buttons.
 * "Auto" clears the hex field and reports it as typed, which is what
 * clearing the field by hand always wrote.
 *
 * The popover lives inside its row, so it is part of the panel's markup and
 * goes away with it when the panel redraws. While open it is placed beside
 * its button with the menu component's placement helper and registered with
 * the overlay primitive (Escape closes it, Tab stays inside it, the shell's
 * shortcuts stand down, focus goes back to the button). A swatch redraws
 * the panel: while the keyboard drives, the panel then focuses the new
 * drawing's button (`focus-keep.ts`); after a pointer pick focus is let go,
 * as after any other control the pointer used.
 */
import { placeMenu } from '../menu.js';
import { icon } from '../icons.js';
import { registerOverlay } from '../overlay.js';
import {
  hexToHsl,
  hslToHex,
  MAX_RECENT,
  normalHex,
  PALETTES,
  paletteById,
  withRecent,
  type Palette,
} from '../palettes.js';
import { safeColor } from '../../pages/safe-tokens.js';
import { esc } from './html.js';
import { readStored, writeStored } from './storage.js';

const PALETTE_KEY = 'topology-dojo:palette';
const RECENT_KEY = 'topology-dojo:recent-colours';

/** The palette last chosen in this browser (a view choice, not the
 * document's). */
export function currentPalette(): Palette {
  return paletteById(readStored(PALETTE_KEY));
}

function recentColours(): string[] {
  try {
    const raw: unknown = JSON.parse(readStored(RECENT_KEY) ?? '[]');
    return Array.isArray(raw)
      ? raw
          .filter((c): c is string => typeof c === 'string')
          .map(normalHex)
          .filter((c): c is string => c !== null)
          .slice(0, MAX_RECENT)
      : [];
  } catch {
    return [];
  }
}

/** Whether what is typed in the hex field can be drawn: a hex value, or
 * another colour the browser knows by name. */
export function isColour(value: string): boolean {
  const v = value.trim();
  return v.startsWith('#')
    ? normalHex(v) !== null
    : safeColor(v) !== undefined && CSS.supports('color', v);
}

/** Whether what is typed can be stored: a colour, or nothing ("Auto"). What
 * is neither, a value half typed for one, leaves the last colour as it is. */
export function isUsableColour(value: string): boolean {
  return value.trim() === '' || isColour(value);
}

/** The button's text for a stored value. */
export function colourValueText(value: string | undefined): string {
  return value ? value : 'Auto';
}

export interface ColourBinding {
  /** `data-key` (node and link fields) or `data-akey` (annotation fields). */
  attr: 'data-key' | 'data-akey';
  /** The field's key. */
  key: string;
  /** The field's label, for the button's and the popover's names. */
  label: string;
}

function swatchHtml(hex: string, name: string, current: string): string {
  const on = hex === current.toLowerCase();
  const title = name === hex ? hex : `${name} (${hex})`;
  return `<button type="button" class="sw${on ? ' on' : ''}" data-color="${hex}" style="background:${hex}" title="${esc(title)}" aria-label="Color ${esc(name)}" aria-pressed="${on}"></button>`;
}

function paletteSwatches(palette: Palette, current: string): string {
  return palette.colours
    .map((c) => swatchHtml(c.hex, c.name, current))
    .join('');
}

function recentHtml(current: string): string {
  const recent = recentColours();
  return recent.length
    ? `<span class="colour-cap">Recent</span><div class="swatches">${recent
        .map((c) => swatchHtml(c, c, current))
        .join('')}</div>`
    : '';
}

/** The three sliders and what each runs over. */
const SLIDERS = [
  ['h', 'Hue', 360],
  ['s', 'Saturation', 100],
  ['l', 'Lightness', 100],
] as const;

/**
 * What a colour popover holds: the palette and its swatches, the colours used
 * lately, the fine adjustment, and the hex field with "Auto". `hexAttrs` binds
 * the hex field, `groupAttrs` the swatches.
 */
function colourPanelHtml(
  name: string,
  current: string,
  hexAttrs: string,
  groupAttrs: string,
): string {
  const palette = currentPalette();
  const c = esc(current);
  return (
    `<select class="field" data-colour-palette aria-label="Color palette">${PALETTES.map(
      (p) =>
        `<option value="${p.id}"${p === palette ? ' selected' : ''}>${esc(p.label)}</option>`,
    ).join('')}</select>` +
    `<div class="colour-group" ${groupAttrs}>` +
    `<div class="swatches" data-colour-swatches>${paletteSwatches(palette, current)}</div>` +
    `<span class="colour-note" data-colour-note${palette.note ? '' : ' hidden'}>${esc(palette.note ?? '')}</span>` +
    `<div class="colour-recent" data-colour-recent>${recentHtml(current)}</div></div>` +
    `<div class="colour-fine">` +
    SLIDERS.map(
      ([id, label, max]) =>
        `<label><span>${label}</span><input type="range" class="range" data-colour-slider="${id}" min="0" max="${max}" value="0"/></label>`,
    ).join('') +
    `</div>` +
    `<div class="colour-pop-row">` +
    `<input type="color" class="colour-native" data-colour-native title="Pick any color" aria-label="${name}: pick any color"/>` +
    `<span class="hexwrap"><i class="hexdot" style="background:${c || 'transparent'}"></i>` +
    `<input class="hex field data" ${hexAttrs} value="${c}" placeholder="auto" aria-label="${name} hex value" spellcheck="false"/></span>` +
    `<button type="button" class="btn btn-sm" data-colour-auto>Auto</button>` +
    `</div>` +
    `<span class="colour-note" role="status" data-colour-error></span>`
  );
}

/** The markup of one colour row: label, then the button and its popover. */
export function colourRowHtml(
  binding: ColourBinding,
  current: string | undefined,
  rowLabel: string = esc(binding.label),
): string {
  const c = current ?? '';
  const kind = binding.attr === 'data-key' ? 'data-kind' : 'data-akind';
  const group = binding.attr === 'data-key' ? 'data-swatch' : 'data-aswatch';
  const name = esc(binding.label);
  const key = esc(binding.key);
  return (
    `<div class="insp-row insp-colour"><span>${rowLabel}</span>` +
    `<span class="colour-ctl">` +
    `<button type="button" class="colour-btn data" data-colour-open aria-haspopup="dialog" aria-expanded="false" aria-label="${name}: ${esc(colourValueText(c))}">` +
    `<i class="colour-dot" style="background:${esc(c) || 'transparent'}"></i>` +
    `<span class="colour-val">${esc(colourValueText(c))}</span>${icon('chevron-down', { size: 12 })}</button>` +
    `<div class="colour-pop" role="dialog" aria-label="${name}" hidden>` +
    colourPanelHtml(
      name,
      c,
      `${binding.attr}="${key}" ${kind}="color"`,
      `${group}="${key}"`,
    ) +
    `</div></span></div>`
  );
}

/** The popover on show, if any. */
let open: {
  pop: HTMLElement;
  button: HTMLElement;
  release: () => void;
  stop: AbortController;
  /** The colour it showed when it opened. */
  was: string;
} | null = null;

const hexOf = (pop: HTMLElement): string =>
  pop.querySelector<HTMLInputElement>('input.hex')!.value.trim();

/**
 * Close the open popover, if any. The panel calls this for its own (`within`)
 * before it redraws: one that belongs to another part of the page stays, or
 * it would close at the first step of a slider, whose change redraws the
 * panel.
 */
export function closeColourPopover(within?: Node): void {
  if (!open || (within && !within.contains(open.pop))) return;
  const { pop, button, release, stop, was } = open;
  open = null;
  // A colour made here, not taken from a palette, is offered again.
  const made = normalHex(hexOf(pop));
  if (
    made &&
    made !== normalHex(was) &&
    !PALETTES.some((p) => p.colours.some((c) => c.hex === made))
  )
    writeStored(RECENT_KEY, JSON.stringify(withRecent(recentColours(), made)));
  stop.abort();
  pop.hidden = true;
  button.setAttribute('aria-expanded', 'false');
  release();
}

function place(pop: HTMLElement, button: HTMLElement): void {
  const at = button.getBoundingClientRect();
  const spot = placeMenu(
    at,
    { width: pop.offsetWidth, height: pop.offsetHeight },
    { width: window.innerWidth, height: window.innerHeight },
    'below-end',
  );
  pop.style.left = `${spot.left}px`;
  pop.style.top = `${spot.top}px`;
}

function show(pop: HTMLElement, button: HTMLElement): void {
  closeColourPopover();
  pop.hidden = false;
  // The palette and the recent colours may have changed since it was drawn.
  pop
    .querySelector('[data-colour-recent]')!
    .replaceChildren(fragment(recentHtml(hexOf(pop))));
  choosePalette(pop, currentPalette());
  syncFine(pop, hexOf(pop));
  place(pop, button);
  button.setAttribute('aria-expanded', 'true');
  const stop = new AbortController();
  // A press outside the popover and its button closes it, and still lands.
  document.addEventListener(
    'pointerdown',
    (e) => {
      const t = e.target as Node | null;
      if (t && (pop.contains(t) || button.contains(t))) return;
      closeColourPopover();
    },
    { capture: true, signal: stop.signal },
  );
  window.addEventListener('resize', () => closeColourPopover(), {
    signal: stop.signal,
  });
  const scroller = button.closest<HTMLElement>('.inspector');
  const top = scroller?.scrollTop ?? 0;
  const release = registerOverlay(pop, {
    close: () => closeColourPopover(),
    initialFocus:
      pop.querySelector<HTMLElement>('.sw.on') ??
      pop.querySelector<HTMLElement>('input.hex'),
  });
  // Moving focus into the popover makes the browser scroll the panel to it
  // (the popover sits inside the panel's scroller, though it is placed with
  // fixed coordinates). Put the panel back where it was, so the popover
  // stays beside its button.
  if (scroller) scroller.scrollTop = top;
  // The panel scrolling under it would leave it beside nothing. The scroll
  // event of the focus move above still arrives, after the position has been
  // put back: only a scroll that leaves the panel elsewhere closes it.
  scroller?.addEventListener(
    'scroll',
    () => {
      if (scroller.scrollTop !== top) closeColourPopover();
    },
    { signal: stop.signal },
  );
  open = { pop, button, release, stop, was: hexOf(pop) };
}

function fragment(html: string): DocumentFragment {
  const t = document.createElement('template');
  t.innerHTML = html;
  return t.content;
}

/** Show a palette's swatches in a popover. */
function choosePalette(pop: HTMLElement, palette: Palette): void {
  pop.querySelector<HTMLSelectElement>('[data-colour-palette]')!.value =
    palette.id;
  pop
    .querySelector('[data-colour-swatches]')!
    .replaceChildren(fragment(paletteSwatches(palette, hexOf(pop))));
  const note = pop.querySelector<HTMLElement>('[data-colour-note]')!;
  note.textContent = palette.note ?? '';
  note.hidden = !palette.note;
}

/** Put the sliders and the colour field where `value` is. */
function syncFine(pop: HTMLElement, value: string): void {
  const hsl = hexToHsl(value) ?? hexToHsl('#01a982')!;
  for (const [id] of SLIDERS)
    pop.querySelector<HTMLInputElement>(`[data-colour-slider="${id}"]`)!.value =
      String(hsl[id]);
  tintSliders(pop);
  pop.querySelector<HTMLInputElement>('[data-colour-native]')!.value =
    normalHex(value) ?? hslToHex(hsl);
}

function sliderValue(pop: HTMLElement, id: 'h' | 's' | 'l'): number {
  return Number(
    pop.querySelector<HTMLInputElement>(`[data-colour-slider="${id}"]`)!.value,
  );
}

/** Each slider's track shows what it would give. */
function tintSliders(pop: HTMLElement): void {
  const h = sliderValue(pop, 'h');
  const s = sliderValue(pop, 's');
  const l = sliderValue(pop, 'l');
  const track = (id: string, stops: string[]): void =>
    pop
      .querySelector<HTMLElement>(`[data-colour-slider="${id}"]`)!
      .style.setProperty('--colour-track', `linear-gradient(90deg, ${stops})`);
  track(
    'h',
    [0, 60, 120, 180, 240, 300, 360].map((x) => `hsl(${x} 85% 55%)`),
  );
  track('s', [`hsl(${h} 0% ${l}%)`, `hsl(${h} 100% ${l}%)`]);
  track('l', ['#000', `hsl(${h} ${s}% 50%)`, '#fff']);
}

/**
 * Wire a popover's own controls. All of them write through the hex field, by
 * its input event, so whoever listens to that field hears every change.
 */
function wirePanel(pop: HTMLElement): HTMLInputElement {
  const hex = pop.querySelector<HTMLInputElement>('input.hex')!;
  const type = (value: string): void => {
    hex.value = value;
    hex.dispatchEvent(new Event('input', { bubbles: true }));
  };
  // Set while a slider moves: its own rounding must not move the others.
  let sliding = false;
  // The last value that could be used: what is stored, and what the field goes
  // back to when it is left with something else in it.
  let used = hex.value;
  const mark = (): boolean => {
    const ok = isUsableColour(hex.value);
    if (ok) used = hex.value;
    if (ok) hex.removeAttribute('aria-invalid');
    else hex.setAttribute('aria-invalid', 'true');
    pop.querySelector('[data-colour-error]')!.textContent = ok
      ? ''
      : 'Not a color yet. Use a value like #01a982.';
    return ok;
  };
  hex.addEventListener('blur', () => {
    if (isUsableColour(hex.value)) return;
    hex.value = used;
    mark();
  });
  hex.addEventListener('input', () => {
    if (!mark()) return;
    const typed = hex.value.trim();
    pop.querySelector<HTMLElement>('.hexdot')!.style.background =
      typed || 'transparent';
    pop.querySelectorAll<HTMLElement>('[data-color]').forEach((sw) => {
      const on = sw.dataset.color!.toLowerCase() === typed.toLowerCase();
      sw.classList.toggle('on', on);
      sw.setAttribute('aria-pressed', String(on));
    });
    if (!sliding && normalHex(typed)) syncFine(pop, typed);
  });
  pop.querySelectorAll<HTMLElement>('[data-colour-slider]').forEach((el) => {
    // The popover's own business: the panel listens for changes to bound
    // fields, and a slider is none.
    el.addEventListener('input', (e) => {
      e.stopPropagation();
      sliding = true;
      const value = hslToHex({
        h: sliderValue(pop, 'h'),
        s: sliderValue(pop, 's'),
        l: sliderValue(pop, 'l'),
      });
      tintSliders(pop);
      pop.querySelector<HTMLInputElement>('[data-colour-native]')!.value =
        value;
      type(value);
      sliding = false;
    });
  });
  const native = pop.querySelector<HTMLInputElement>('[data-colour-native]')!;
  native.addEventListener('input', (e) => {
    e.stopPropagation();
    type(native.value);
  });
  const choice = pop.querySelector<HTMLSelectElement>('[data-colour-palette]')!;
  choice.addEventListener('change', (e) => {
    e.stopPropagation();
    writeStored(PALETTE_KEY, choice.value);
    choosePalette(pop, paletteById(choice.value));
    if (open?.pop === pop) place(pop, open.button);
  });
  return hex;
}

/**
 * Wire every colour control under `root`: the button opens and closes its
 * popover, the hex field keeps the button's swatch and value in step as it
 * is typed, and "Auto" clears the field through its own input event.
 */
export function wireColourControls(root: ParentNode): void {
  root.querySelectorAll<HTMLElement>('.colour-ctl').forEach((ctl) => {
    const button = ctl.querySelector<HTMLElement>('[data-colour-open]')!;
    const pop = ctl.querySelector<HTMLElement>('.colour-pop')!;
    const hex = wirePanel(pop);
    button.addEventListener('click', () => {
      if (open?.pop === pop) closeColourPopover();
      else show(pop, button);
    });
    const dot = ctl.querySelector<HTMLElement>('.colour-dot')!;
    const value = ctl.querySelector<HTMLElement>('.colour-val')!;
    const name = button.getAttribute('aria-label')!.replace(/: [^:]*$/, '');
    hex.addEventListener('input', () => {
      const typed = hex.value.trim();
      if (!isUsableColour(typed)) return;
      dot.style.background = typed || 'transparent';
      value.textContent = colourValueText(typed);
      button.setAttribute('aria-label', `${name}: ${colourValueText(typed)}`);
    });
    pop
      .querySelector<HTMLButtonElement>('[data-colour-auto]')
      ?.addEventListener('click', () => {
        hex.value = '';
        hex.dispatchEvent(new Event('input', { bubbles: true }));
        closeColourPopover();
        button.focus();
      });
  });
}

/**
 * The same popover on its own, for a button outside the properties panel (the
 * selection bar's). `onPick` hears each change; `final` is false while a
 * slider or the hex field is still being worked, and `colour` is undefined
 * for "Auto". It is taken out of the page when it closes.
 */
export function openColourPanel(
  mount: HTMLElement,
  button: HTMLElement,
  opts: {
    name: string;
    current: string | undefined;
    onPick: (colour: string | undefined, final: boolean) => void;
    onClose?: () => void;
  },
): void {
  if (open?.button === button) return closeColourPopover();
  const pop = document.createElement('div');
  pop.className = 'colour-pop floating';
  pop.hidden = true;
  pop.setAttribute('role', 'dialog');
  pop.setAttribute('aria-label', opts.name);
  pop.innerHTML = colourPanelHtml(esc(opts.name), opts.current ?? '', '', '');
  const hex = wirePanel(pop);
  hex.addEventListener('input', () => {
    const colour = normalHex(hex.value);
    if (colour) opts.onPick(colour, false);
  });
  pop.addEventListener('click', (e) => {
    const t = e.target as HTMLElement;
    const sw = t.closest<HTMLElement>('[data-color]');
    if (sw) opts.onPick(sw.dataset.color!, true);
    else if (t.closest('[data-colour-auto]')) opts.onPick(undefined, true);
    else return;
    hex.value = '';
    closeColourPopover();
  });
  mount.appendChild(pop);
  show(pop, button);
  open!.stop.signal.addEventListener('abort', () => {
    // After the popover has given up its overlay and focus.
    setTimeout(() => pop.remove(), 0);
    opts.onClose?.();
  });
}
