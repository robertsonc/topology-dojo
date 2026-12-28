import type { FieldSpec } from '../../api/catalog.js';
import {
  numberBounds,
  numberFieldNote,
  numberFieldText,
  parseNumberField,
} from '../number-field.js';

/**
 * Wire one number input. Each keystroke is read by `parseNumberField`: a
 * cleared field unsets the property (`undefined`), an out-of-range number is
 * clamped, and text that is no usable number stores nothing. Leaving the
 * field then shows what is stored, so a clamped or refused entry does not
 * linger looking as if it had been accepted, and a note under the field says
 * why until the next edit.
 */
export function wireNumberInput(
  el: HTMLInputElement,
  spec: FieldSpec | undefined,
  set: (val: number | undefined) => void,
  stored: () => unknown,
): void {
  const bounds = spec ? numberBounds(spec) : {};
  const read = (): { required?: boolean; badInput: boolean } => ({
    required: spec?.required,
    badInput: el.validity.badInput,
  });
  el.addEventListener('input', () => {
    showNote(el, null);
    const parsed = parseNumberField(el.value, bounds, read());
    if (parsed.kind === 'invalid') return;
    set(parsed.kind === 'value' ? parsed.value : undefined);
  });
  el.addEventListener('change', () => {
    showNote(el, numberFieldNote(el.value, bounds, read()));
    el.value = numberFieldText(stored());
  });
}

/** Show `text` under the field's row, or take the note away (null). */
function showNote(el: HTMLInputElement, text: string | null): void {
  const row = el.closest('.insp-row') ?? el;
  const old = row.nextElementSibling;
  if (old?.classList.contains('insp-field-note')) old.remove();
  if (text === null) return;
  const note = document.createElement('div');
  note.className = 'insp-field-note';
  note.setAttribute('role', 'status');
  // Fields that share a row are named in the note; each carries its own name.
  const name = row.querySelectorAll('input, select').length > 1 && el.ariaLabel;
  note.textContent = name ? `${name}: ${text}` : text;
  row.after(note);
}
