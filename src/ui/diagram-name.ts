import { normalizeText, TEXT_LIMITS } from '../api/text.js';
import { registerOverlay } from './overlay.js';

const actions = {
  new: ['New cloud diagram', 'Create'],
  copy: ['Save a cloud copy', 'Save copy'],
  rename: ['Rename cloud diagram', 'Rename'],
  duplicate: ['Duplicate last cloud revision', 'Duplicate'],
} as const;

/** Collect a name before touching the current canvas or sending a request. */
export function diagramTitle(
  mode: keyof typeof actions,
  suggested: string,
): Promise<string | null> {
  return new Promise((resolve) => {
    const [heading, action] = actions[mode];
    const root = document.createElement('div');
    root.className = 'help-backdrop diagram-name';
    root.innerHTML = `
      <form class="dialog" role="dialog" aria-modal="true" aria-labelledby="diagram-name-title">
        <div class="dialog-head">
          <h2 class="dialog-title" id="diagram-name-title">${heading}</h2>
        </div>
        <div class="dialog-body">
          <label for="diagram-name-input">Diagram name</label>
          <input class="field" id="diagram-name-input" autocomplete="off" required
            aria-describedby="diagram-name-error">
          <div id="diagram-name-error" role="alert"></div>
        </div>
        <div class="dialog-foot">
          <button type="button" class="btn">Cancel</button>
          <button type="submit" class="btn btn-primary">${action}</button>
        </div>
      </form>`;
    const form = root.querySelector('form')!;
    const input = root.querySelector('input')!;
    const error = root.querySelector('[role=alert]')!;
    input.value = suggested;
    // Show errors in the dialog even when the host has no native prompts.
    form.noValidate = true;
    function finish(value: string | null) {
      if (!root.isConnected) return;
      release();
      root.remove();
      resolve(value);
    }
    const cancel = () => finish(null);
    form.querySelector('button')!.onclick = cancel;
    root.onclick = (event) => {
      if (event.target === root) cancel();
    };
    input.oninput = () => {
      input.removeAttribute('aria-invalid');
      error.textContent = '';
    };
    form.onsubmit = (event) => {
      event.preventDefault();
      const title = normalizeText(input.value);
      if (title && title.length <= TEXT_LIMITS.title) {
        finish(title);
        return;
      }
      error.textContent = title
        ? `Use at most ${TEXT_LIMITS.title} characters.`
        : 'Enter a diagram name.';
      input.setAttribute('aria-invalid', 'true');
      input.focus();
    };
    document.body.append(root);
    const release = registerOverlay(root, {
      close: cancel,
      initialFocus: input,
    });
    input.select();
  });
}
