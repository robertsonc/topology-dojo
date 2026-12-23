/** Setup only. No credentials, automatic navigation, publication or lease. */
import { registerOverlay } from './overlay.js';
import { icon } from './icons.js';

export interface ConnectAgentTarget {
  workspaceId: string;
  pageId: string;
  revision: number;
}

const PRODUCTION = 'https://topology-dojo.harnessed.cloud';
const STAGING = 'https://topology-dojo-staging.robertson-corey.workers.dev';

interface Client {
  label: string;
  instructions: string;
  guide: string;
  command?: string;
  launch?: [label: string, href: string];
  native?: string;
}

/** Only these two hosts may supply a target. Local builds offer public setup. */
export function connectionSetup(origin: string) {
  const base = origin === STAGING ? STAGING : PRODUCTION;
  const url = base + '/mcp';
  const config = encodeURIComponent(
    JSON.stringify({ name: 'topology-dojo', type: 'http', url }),
  );
  const cursor =
    '?name=topology-dojo&config=' +
    encodeURIComponent(btoa(JSON.stringify({ url })));
  const clients: Client[] = [
    {
      label: 'Codex CLI',
      instructions:
        'Run the command in your terminal. If sign-in is pending, run codex mcp login topology-dojo. Check /mcp in Codex.',
      command: 'codex mcp add topology-dojo --url ' + url,
      guide: 'https://developers.openai.com/codex/mcp',
    },
    {
      label: 'Claude Code',
      instructions:
        'Run the command in your project. Open /mcp in Claude Code and authenticate topology-dojo.',
      command: 'claude mcp add --transport http topology-dojo ' + url,
      guide: 'https://code.claude.com/docs/en/mcp',
    },
    {
      label: 'VS Code',
      instructions:
        'Review the server URL and install it in VS Code. For manual setup, run MCP: Add Server in the Command Palette and choose HTTP.',
      guide: 'https://code.visualstudio.com/api/extension-guides/ai/mcp',
      launch: [
        'Review in VS Code',
        'https://vscode.dev/redirect?url=' +
          encodeURIComponent('vscode:mcp/install?' + config),
      ],
    },
    {
      label: 'Cursor',
      instructions:
        'Review the configuration in the desktop app and approve the installation. You can also paste the URL as a remote MCP server.',
      guide: 'https://cursor.com/docs/context/mcp/install-links',
      launch: [
        'Review in Cursor',
        'https://cursor.com/en/install-mcp' + cursor,
      ],
      native: 'cursor://anysphere.cursor-deeplink/mcp/install' + cursor,
    },
    {
      label: 'ChatGPT web',
      instructions:
        'Copy the URL. In Plugins, choose + and Add custom MCP server. Name it Topology Dojo, paste the URL and choose OAuth. Availability depends on your plan and workspace settings.',
      guide:
        'https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt',
      launch: ['Open Plugins', 'https://chatgpt.com/plugins'],
    },
    {
      label: 'Claude web',
      instructions:
        'Copy the URL. In Connectors, choose + Add and Add custom connector. Paste the URL and choose OAuth. Choose automatic registration if asked. Your organization owner may need to add the connector first.',
      guide:
        'https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp',
      launch: ['Open Connectors', 'https://claude.ai/customize/connectors'],
    },
    {
      label: 'Other client',
      instructions:
        'Add a remote MCP server named topology-dojo. Paste the server URL, choose Streamable HTTP and authenticate with OAuth.',
      guide:
        'https://github.com/robertsonc/topology-dojo/blob/main/src/mcp/README.md#run-remote-cloudflare',
    },
  ];
  return { base, url, clients, hosted: origin === base };
}

// Page IDs can come from imported files. Never interpolate arbitrary text
// into a prompt. Reject unusual IDs instead of changing the intended target.
export function verificationPrompt(
  target: ConnectAgentTarget | null,
): string | null {
  if (!target) return null;
  const { workspaceId, pageId, revision } = target;
  const safeId = (id: string) =>
    /^[a-zA-Z0-9_.:-]{1,128}$/.test(id) &&
    !/^(tdk_|ghp_|github_pat_|sk-)/i.test(id);
  if (
    !safeId(workspaceId) ||
    !safeId(pageId) ||
    !Number.isSafeInteger(revision) ||
    revision < 0
  )
    return null;
  return (
    'Use Topology Dojo MCP to call only get_workspace_manifest with workspaceId "' +
    workspaceId +
    '". Check for page ID "' +
    pageId +
    '" at revision ' +
    revision +
    '. If the workspace, page ID or revision differs, stop and report the mismatch. ' +
    'Otherwise confirm the title, page name, page ID and revision, then wait for me. ' +
    'Use propose_workspace_changes only for later edit requests. Never apply edits directly or publish a link.'
  );
}

function externalLink(label: string, href: string): HTMLAnchorElement {
  const a = document.createElement('a');
  a.textContent = label;
  a.href = href;
  a.target = '_blank';
  a.rel = 'noopener noreferrer';
  return a;
}

export function openConnectAgent(
  getTarget: () => ConnectAgentTarget | null,
): void {
  const { base, url, clients, hosted } = connectionSetup(location.origin);
  const root = document.createElement('div');
  root.className = 'help-backdrop connect-agent';
  root.innerHTML = `
    <div class="dialog" role="dialog" aria-modal="true" aria-labelledby="connectHeading">
      <div class="dialog-head">
        <h2 class="dialog-title" id="connectHeading">Connect an agent</h2>
        <button type="button" class="icon-btn" aria-label="Close" title="Close (Esc)">${icon('x')}</button>
      </div>
      <div class="dialog-body scroll-slim">
        <p>Review permissions and sign in with the GitHub account you use for your diagrams.
        Connected clients can read your cloud workspaces and propose changes.
        Direct edits require a separate 10-minute page lease.</p>
        <div class="connect-endpoint card">
          <div><h3 class="section-label">${base === STAGING ? 'Staging · ' : ''}Streamable HTTP · GitHub OAuth</h3>
          <code class="data">${url}</code></div>
          <button type="button" class="btn">Copy server URL</button>
        </div>
        <div class="connect-clients" role="group" aria-label="Choose a client"></div>
        <section class="connect-instructions card" aria-label="Client setup" aria-live="polite"></section>
        <section class="connect-verify" aria-label="Verify a diagram">
          <h3>Verify the current page</h3>
          <p class="hint"></p>
          <textarea class="field" aria-label="Verification prompt" spellcheck="false" readonly rows="4"></textarea>
          <button type="button" class="btn btn-primary">Copy verification prompt</button>
        </section>
      </div>
      <div class="dialog-foot"><span role="status"></span></div>
    </div>`;
  const status = root.querySelector<HTMLElement>('[role="status"]')!;
  root
    .querySelector('.dialog-foot')!
    .append(externalLink('Connected apps', base + '/connections'));

  async function copy(value: string, field: HTMLElement): Promise<void> {
    try {
      await navigator.clipboard.writeText(value);
      status.textContent = 'Copied to clipboard.';
    } catch {
      if (!field.isConnected) return;
      if (field instanceof HTMLTextAreaElement) {
        field.focus();
        field.select();
      } else {
        window.getSelection()?.selectAllChildren(field);
      }
      status.textContent = 'Text selected. Choose Copy on your device.';
    }
  }
  const endpoint = root.querySelector('.connect-endpoint')!;
  endpoint.querySelector('button')!.onclick = () =>
    void copy(url, endpoint.querySelector('code')!);
  const picker = root.querySelector('.connect-clients')!;
  const instructions = root.querySelector('.connect-instructions')!;
  const choices = clients.map((client) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'btn';
    button.textContent = client.label;
    button.onclick = () => {
      status.textContent = '';
      for (const choice of choices)
        choice.setAttribute('aria-pressed', String(choice === button));
      const text = document.createElement('p');
      text.textContent = client.instructions;
      const actions = document.createElement('div');
      actions.className = 'connect-actions';
      instructions.replaceChildren(text);
      if (client.command) {
        const code = document.createElement('code');
        code.className = 'data';
        code.textContent = client.command;
        instructions.append(code);
        const copyCommand = document.createElement('button');
        copyCommand.type = 'button';
        copyCommand.className = 'btn';
        copyCommand.textContent = 'Copy command';
        copyCommand.onclick = () => void copy(code.textContent!, code);
        actions.append(copyCommand);
      }
      if (client.launch) {
        const launch = externalLink(...client.launch);
        launch.className = 'btn';
        actions.append(launch);
      }
      if (client.native)
        actions.append(externalLink('Direct app link', client.native));
      actions.append(externalLink('Client guide', client.guide));
      instructions.append(actions);
    };
    return button;
  });
  picker.append(...choices);
  choices[0]!.click();

  const panel = root.querySelector('.connect-verify')!;
  const prompt = panel.querySelector('textarea')!;
  const copyPrompt = panel.querySelector('button')!;
  const hint = panel.querySelector('p')!;
  function refreshPrompt(): void {
    const target = hosted ? getTarget() : null;
    prompt.value = verificationPrompt(target) ?? '';
    prompt.hidden = copyPrompt.hidden = !prompt.value;
    if (prompt.value)
      hint.textContent =
        'Review the prompt before pasting it into your client. It identifies the diagram without limiting account permissions.';
    else if (target)
      hint.textContent =
        'This page or workspace ID cannot be copied safely. Verify it manually in the workspace.';
    else
      hint.textContent =
        'Sign in to the hosted editor, open or save a cloud diagram and let it sync. Reopen this dialog to copy a prompt for the selected page.';
  }
  refreshPrompt();
  copyPrompt.onclick = () => {
    const reviewed = prompt.value;
    refreshPrompt();
    if (!reviewed || prompt.value !== reviewed) {
      status.textContent = 'The diagram changed. Check the target again.';
      return;
    }
    void copy(reviewed, prompt);
  };

  function close(): void {
    root.remove();
    release();
  }
  root.querySelector<HTMLButtonElement>('.icon-btn')!.onclick = close;
  root.addEventListener('click', (e) => {
    if (e.target === root) close();
  });
  document.body.append(root);
  const release = registerOverlay(root, { close, initialFocus: choices[0] });
}
