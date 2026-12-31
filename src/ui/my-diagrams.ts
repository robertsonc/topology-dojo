import { diagramTitle } from './diagram-name.js';
import {
  archiveWorkspace,
  commitWorkspaceOperations,
  createWorkspace,
  getWorkspace,
  listWorkspaces,
} from '../workspace/client.js';
import type { WorkspaceListItem } from '../workspace/model.js';
import { browserDrafts, recentDiagrams } from '../workspace/library.js';
import { drawThumbnail } from '../workspace/thumbnail.js';
import { registerOverlay } from './overlay.js';
import { icon } from './icons.js';

interface LibraryHost {
  owner: string;
  current: () => string | undefined;
  open: (item: WorkspaceListItem, signal: AbortSignal) => Promise<boolean>;
  recover: (key: string) => void;
  newCloud: () => void;
}

export function openMyDiagrams(host: LibraryHost): void {
  const root = document.createElement('div');
  root.className = 'help-backdrop my-diagrams';
  root.innerHTML = `
  <div class="dialog" role="dialog" aria-modal="true" aria-labelledby="diagrams-title">
    <div class="dialog-head">
      <h2 class="dialog-title" id="diagrams-title">My diagrams</h2>
      <button class="btn btn-primary" data-new>New cloud diagram</button>
      <button class="icon-btn" data-close aria-label="Close">${icon('x')}</button>
    </div>
    <div class="diagrams-tools">
      <input class="field" type="search" placeholder="Search by title or ID" aria-label="Search diagrams">
      <select class="field" aria-label="Diagram location"><option value="recent">Recent</option><option value="archived">Archived</option><option value="local">Browser drafts</option></select>
    </div>
    <p class="hint" role="status"></p>
    <div class="dialog-body scroll-slim"></div>
    <div class="dialog-foot"><button class="btn" data-refresh>Refresh</button><button class="btn" data-more hidden>Show more</button></div>
  </div>`;
  document.body.append(root);
  const search = root.querySelector('input')!;
  const location = root.querySelector('select')!;
  const list = root.querySelector<HTMLElement>('.dialog-body')!;
  const status = root.querySelector<HTMLElement>('[role=status]')!;
  const more = root.querySelector<HTMLButtonElement>('[data-more]')!;
  let busy = false,
    limit = 20;
  let items: WorkspaceListItem[] = [];
  let error = '';
  // Always allow Escape. If the user closes while a GET is pending,
  // the caller must discard its result before replacing the active document.
  const lifetime = new AbortController();
  const release = registerOverlay(root, { close, initialFocus: search });
  function close() {
    lifetime.abort();
    root.remove();
    release();
  }
  function button(label: string, primary = false) {
    const b = document.createElement('button');
    b.className = 'btn btn-sm' + (primary ? ' btn-primary' : '');
    b.textContent = label;
    return b;
  }
  function action(
    label: string,
    run: () => Promise<void> | void,
    primary = false,
  ) {
    const b = button(label, primary);
    b.onclick = () => void perform(run);
    return b;
  }
  // Ask before disabling the library controls so Cancel can return focus
  // to the same row without rebuilding the list.
  function namedAction(
    mode: 'rename' | 'duplicate',
    suggested: string,
    run: (title: string) => Promise<void>,
  ) {
    const b = button(mode === 'rename' ? 'Rename' : 'Duplicate');
    b.onclick = async () => {
      if (busy) return;
      const title = await diagramTitle(mode, suggested);
      if (!title || (mode === 'rename' && title === suggested)) return;
      await perform(() => run(title));
    };
    return b;
  }
  async function perform(run: () => Promise<void> | void) {
    if (busy || lifetime.signal.aborted) return;
    busy = true;
    const controls = root.querySelectorAll<
      HTMLInputElement | HTMLSelectElement | HTMLButtonElement
    >('input, select, button:not([data-close])');
    for (const control of controls) control.disabled = true;
    root.setAttribute('aria-busy', 'true');
    status.textContent = 'Working…';
    try {
      await run();
    } catch (e) {
      status.textContent = e instanceof Error ? e.message : String(e);
      return;
    } finally {
      busy = false;
      for (const control of controls) control.disabled = false;
      root.removeAttribute('aria-busy');
    }
    if (lifetime.signal.aborted) return;
    if (leave) {
      close();
      return;
    }
    render();
  }
  let leave = false;
  function render() {
    if (busy || !root.isConnected) return;
    list.replaceChildren();
    const local = location.value === 'local',
      archived = location.value === 'archived';
    let rows: WorkspaceListItem[];
    let unreadable = 0;
    try {
      const drafts = local ? browserDrafts(localStorage, host.owner) : null;
      unreadable = drafts?.unreadable ?? 0;
      rows = recentDiagrams(drafts?.items ?? items, search.value, archived);
    } catch {
      status.textContent = 'Browser storage is unavailable.';
      more.hidden = true;
      return;
    }
    status.textContent =
      !local && error
        ? error
        : rows.length
          ? rows.length +
            ' ' +
            (rows.length === 1 ? 'diagram' : 'diagrams') +
            (local ? ' on this browser' : ' · most recently updated first')
          : search.value
            ? 'No matching diagrams.'
            : local
              ? 'Local drafts appear here when you switch to a different cloud diagram.'
              : archived
                ? 'No archived diagrams.'
                : 'Save to cloud to keep a diagram and its history in your account.';
    if (unreadable) {
      const warning =
        unreadable === 1
          ? 'One browser draft could not be read.'
          : unreadable + ' browser drafts could not be read.';
      status.textContent = rows.length
        ? status.textContent + '. ' + warning
        : warning;
    }
    more.hidden = rows.length <= limit;
    for (const row of rows.slice(0, limit)) {
      const card = document.createElement('article');
      card.className = 'card diagram-item';
      const title = document.createElement('strong');
      title.textContent = row.title || 'Untitled';
      const meta = document.createElement('div');
      meta.className = 'hint';
      const current = !local && row.id === host.current();
      const fields = [
        row.pages + ' ' + (row.pages === 1 ? 'page' : 'pages'),
        local
          ? 'On this browser'
          : row.migrated
            ? 'r' + row.revision
            : 'Legacy draft',
      ];
      if (row.updatedAt) fields.push(new Date(row.updatedAt).toLocaleString());
      if (current) fields.push('Current');
      meta.textContent = fields.join(' · ');
      const text = document.createElement('div');
      text.className = 'diagram-description';
      const buttons = document.createElement('div');
      buttons.className = 'ws-actions';
      if (local) {
        buttons.append(
          action(
            'Restore draft',
            () => {
              host.recover(row.id);
              leave = true;
            },
            true,
          ),
          action('Remove', () => {
            if (confirm('Permanently remove this browser recovery copy?'))
              localStorage.removeItem(row.id);
          }),
        );
      } else {
        if (!current && !archived)
          buttons.append(
            action(
              row.migrated ? 'Open' : 'Open and migrate',
              async () => {
                leave = await host.open(row, lifetime.signal);
              },
              true,
            ),
          );
        if (row.migrated) {
          if (!current && !archived)
            buttons.append(
              namedAction('rename', row.title, async (title) => {
                const result = await commitWorkspaceOperations(row.id, {
                  operationId: 'rename_' + crypto.randomUUID(),
                  baseRevision: row.revision!,
                  operations: [
                    { type: 'document.patch', patch: { set: { title } } },
                  ],
                });
                if (!result.ok)
                  throw new Error(
                    result.message + ' Refresh the list before trying again.',
                  );
                await reload();
              }),
            );
          if (!archived)
            buttons.append(
              namedAction('duplicate', row.title + ' copy', async (title) => {
                const { document } = await getWorkspace(row.id);
                if (lifetime.signal.aborted) return;
                await createWorkspace({ ...document, title });
                search.value = '';
                await reload();
              }),
            );
          buttons.append(
            action(archived ? 'Restore' : 'Archive', async () => {
              await archiveWorkspace(row.id, !archived);
              await reload();
            }),
          );
        }
      }
      text.append(title, meta, buttons);
      card.append(drawThumbnail(row.thumbnail), text);
      list.append(card);
    }
  }
  let generation = 0;
  async function reload() {
    if (lifetime.signal.aborted) return;
    const load = ++generation;
    status.textContent = 'Loading diagrams…';
    try {
      const next = await listWorkspaces();
      if (load !== generation) return;
      items = next;
      error = '';
    } catch (e) {
      if (load !== generation) return;
      error = e instanceof Error ? e.message : String(e);
      items = [];
    }
    render();
  }
  root.querySelector('[data-close]')!.addEventListener('click', close);
  root.querySelector('[data-new]')!.addEventListener('click', () => {
    if (!busy) {
      close();
      host.newCloud();
    }
  });
  root.querySelector('[data-refresh]')!.addEventListener('click', () => {
    if (!busy) void reload();
  });
  search.oninput = location.onchange = () => {
    limit = 20;
    render();
  };
  more.onclick = () => {
    limit += 20;
    render();
  };
  void reload();
}
