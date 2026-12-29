/**
 * Properties-panel controls for fields that name something else in the
 * document: a link to a page, an element's layer, a zone's parent. They offer
 * what there is by name, so nobody has to know an id. Markup only; each
 * control carries the field's ordinary binding (`data-key` / `data-akey`),
 * so the panel's own wiring stores what is chosen.
 */
import { pageLinkHref, pageLinkTarget } from '../../api/page-link.js';
import type { Page } from '../../pages/model.js';
import type { LayerDef } from '../../api/layers.js';
import type { ZoneConfig } from '../../vendor/topology-ds.js';
import { esc } from './html.js';

type Attr = 'data-key' | 'data-akey';

export interface RefOption {
  value: string;
  label: string;
}

const option = (o: RefOption, chosen: string): string =>
  `<option value="${esc(o.value)}"${o.value === chosen ? ' selected' : ''}>${esc(o.label)}</option>`;

/** A pick list for a reference; one to something that is gone stays visible. */
export function refSelectHtml(
  attr: Attr,
  field: { key: string; label: string; required?: boolean },
  value: unknown,
  none: string,
  options: readonly RefOption[],
): string {
  const v = typeof value === 'string' ? value : '';
  // A field that has to have a value offers nothing to clear it with.
  const all =
    field.required && v
      ? [...options]
      : [{ value: '', label: none }, ...options];
  if (v && !options.some((o) => o.value === v))
    all.push({ value: v, label: `Missing (${v})` });
  return (
    `<label class="insp-row"><span>${esc(field.label)}</span>` +
    `<select ${attr}="${esc(field.key)}" data-ref>${all.map((o) => option(o, v)).join('')}</select></label>`
  );
}

export function layerOptions(
  layers: readonly LayerDef[] | undefined,
): RefOption[] {
  return (layers ?? []).map((l) => ({ value: l.id, label: l.name || l.id }));
}

/** The zones that can hold `zone`: every other one that is not inside it. */
export function parentZoneOptions(
  zones: readonly ZoneConfig[],
  zoneId: string,
): RefOption[] {
  const parentOf = new Map(zones.map((z) => [z.id, z.parentZone]));
  const inside = (id: string): boolean => {
    const seen = new Set<string>();
    for (
      let at: string | undefined = id;
      at && !seen.has(at);
      at = parentOf.get(at)
    ) {
      if (at === zoneId) return true;
      seen.add(at);
    }
    return false;
  };
  return zones
    .filter((z) => !inside(z.id))
    .map((z) => ({ value: z.id, label: z.label || z.id }));
}

/**
 * The page a typed link means. Ids are what is stored, and nobody knows them:
 * `#page=2` and `#page=Region A` are understood as the page's number and name.
 * Anything else comes back as it was typed.
 */
export function resolveTypedLink(
  typed: string,
  pages: readonly Pick<Page, 'id' | 'name'>[],
): string {
  const target = pageLinkTarget(typed);
  if (target === null || pages.some((p) => p.id === target)) return typed;
  const byNumber = /^\d+$/.test(target) ? pages[Number(target) - 1] : undefined;
  const wanted = target.trim().toLowerCase();
  const page =
    byNumber ?? pages.find((p) => p.name.trim().toLowerCase() === wanted);
  return page ? pageLinkHref(page.id) : typed;
}

/** The choice in the link's pick list that is not a page. */
const WEB = 'web';

/**
 * A link: nowhere, a web address, or a page of this document. The text field
 * holds what is stored and shows for a web address (or a link to a page that
 * is gone, which can then be seen and corrected).
 */
export function linkFieldHtml(
  attr: Attr,
  key: string,
  value: unknown,
  pages: readonly Pick<Page, 'id' | 'name'>[],
  currentId: string,
): string {
  const v = typeof value === 'string' ? value : '';
  const target = pageLinkTarget(v);
  const known = target !== null && pages.some((p) => p.id === target);
  const chosen = known ? v : v ? WEB : '';
  const options: RefOption[] = [
    { value: '', label: 'None' },
    { value: WEB, label: 'Web address' },
    ...pages.map((p, i) => ({
      value: pageLinkHref(p.id),
      label: `Page ${i + 1}: ${p.name}${p.id === currentId ? ' (this page)' : ''}`,
    })),
  ];
  return (
    `<div class="link-field" data-link-field>` +
    `<label class="insp-row"><span>Link</span><select data-link-kind>${options.map((o) => option(o, chosen)).join('')}</select></label>` +
    `<label class="insp-row" data-link-text${chosen === WEB ? '' : ' hidden'}><span>Address</span>` +
    `<input ${attr}="${esc(key)}" value="${esc(v)}" placeholder="https://…" spellcheck="false"/></label></div>`
  );
}

/** What to store for the text of a link field: a blank one is no link. */
export function linkFieldValue(text: string): string | undefined {
  return text.trim() ? text : undefined;
}

/** Wire the link fields under `root`. The panel's wiring stores the text. */
export function wireLinkFields(
  root: ParentNode,
  pages: () => readonly Pick<Page, 'id' | 'name'>[],
): void {
  root.querySelectorAll<HTMLElement>('[data-link-field]').forEach((field) => {
    const kind = field.querySelector<HTMLSelectElement>('[data-link-kind]')!;
    const row = field.querySelector<HTMLElement>('[data-link-text]')!;
    const text = row.querySelector('input')!;
    const store = (value: string): void => {
      if (text.value === value) return;
      text.value = value;
      text.dispatchEvent(new Event('input', { bubbles: true }));
    };
    kind.addEventListener('change', () => {
      const web = kind.value === WEB;
      row.hidden = !web;
      if (!web) return store(kind.value);
      // Focus first: a change made with the focus elsewhere redraws the panel.
      text.focus();
      if (pageLinkTarget(text.value) !== null) store('');
    });
    text.addEventListener('change', () => {
      const meant = resolveTypedLink(text.value.trim(), pages());
      store(meant);
      if (pageLinkTarget(meant) === null) return;
      kind.value = meant;
      // No such page: the address stays in sight.
      if (kind.selectedIndex < 0) kind.value = WEB;
      else row.hidden = true;
    });
  });
}
