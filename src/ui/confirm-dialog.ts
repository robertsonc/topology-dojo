/**
 * The editor's own yes / no question, in place of the browser's `confirm()`:
 * it looks like the rest of the editor, and its button says what it does.
 */
import { registerOverlay } from './overlay.js';

export interface ConfirmQuestion {
  /** The question, as the dialog's title. */
  title: string;
  /** What happens on yes. Line breaks are kept. */
  message: string;
  /** The button that goes ahead, named for what it does. */
  action: string;
}

let answerOpen: ((yes: boolean) => void) | null = null;

/**
 * Ask, and resolve to whether the person went ahead. Escape, Cancel and a
 * press outside the dialog all mean no. Cancel has the focus at first, so a
 * stray Enter replaces nothing. A second question answers the first with no.
 */
export function askConfirm(
  mount: HTMLElement,
  question: ConfirmQuestion,
): Promise<boolean> {
  answerOpen?.(false);
  return new Promise((resolve) => {
    const root = document.createElement('div');
    root.className = 'sdw-scrim';
    root.innerHTML =
      `<div class="dialog confirm-card" role="alertdialog" aria-modal="true" aria-labelledby="confirmTitle" aria-describedby="confirmText">` +
      `<div class="dialog-head"><h3 class="dialog-title" id="confirmTitle"></h3></div>` +
      `<div class="dialog-body scroll-slim"><p class="confirm-text" id="confirmText"></p></div>` +
      `<div class="dialog-foot"><button type="button" class="btn" data-act="no">Cancel</button>` +
      `<button type="button" class="btn btn-primary" data-act="yes"></button></div></div>`;
    const yes = root.querySelector<HTMLButtonElement>('[data-act="yes"]')!;
    const no = root.querySelector<HTMLButtonElement>('[data-act="no"]')!;
    // The text may quote the document (its title, a file's warnings).
    root.querySelector('#confirmTitle')!.textContent = question.title;
    root.querySelector('#confirmText')!.textContent = question.message;
    yes.textContent = question.action;

    const answer = (went: boolean): void => {
      if (answerOpen !== answer) return;
      answerOpen = null;
      release();
      root.remove();
      resolve(went);
    };
    answerOpen = answer;
    yes.addEventListener('click', () => answer(true));
    no.addEventListener('click', () => answer(false));
    root.addEventListener('click', (e) => {
      if (e.target === root) answer(false);
    });
    mount.appendChild(root);
    const release = registerOverlay(root, {
      close: () => answer(false),
      initialFocus: no,
    });
  });
}
