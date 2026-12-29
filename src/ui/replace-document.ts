/**
 * What the editor asks before a document that was just imported or converted
 * takes the place of the one on the canvas.
 *
 * The question has to be true and complete: it used to count the nodes and
 * links of the first page only, however many pages the file had, and "Load
 * it?" never said that loading means the current diagram is replaced.
 */

/** As many lines as a browser message lists before the rest are counted: it
 * cannot scroll. */
const MAX_SHOWN = 8;
/** The same for the import question, whose dialog scrolls: what is listed is
 * how someone finds the rows to correct, so only a flood is cut short. */
const MAX_WARNINGS_SHOWN = 200;

/** "1 node", "2 nodes" — and "1 link", "0 links". */
function counted(n: number, noun: string): string {
  return `${n} ${noun}${n === 1 ? '' : 's'}`;
}

/** The parts of an imported document the summary counts. */
export interface ImportedPages {
  pages: readonly {
    nodes: readonly unknown[];
    links: readonly unknown[];
  }[];
}

/** `items` as a list, the ones past the first `max` only counted. */
function listed(items: readonly string[], max = MAX_SHOWN): string {
  const shown = items.slice(0, max);
  const rest = items.length - shown.length;
  return (
    shown.map((item) => `- ${item}`).join('\n') +
    (rest > 0 ? `\n+ ${rest} more` : '')
  );
}

/**
 * What to say about a Topology Dojo file that opens, but not as it was
 * written: what of it was left out (`lost`), and the errors in what is there.
 * Null when there is nothing to say.
 */
export function openedFileText(
  lost: readonly string[],
  errors: readonly { where: string; message: string }[],
): string | null {
  const parts: string[] = [];
  if (lost.length)
    parts.push(`Some of this file was not opened:\n${listed(lost)}`);
  if (errors.length)
    parts.push(
      `Loaded with ${counted(errors.length, 'issue')}:\n` +
        listed(errors.map((e) => `${e.where}: ${e.message}`)),
    );
  return parts.length ? parts.join('\n\n') : null;
}

/**
 * The confirmation text for replacing the current diagram with an imported
 * one. `source` names what the file was, as it reads after "this": "Mermaid
 * flowchart", "draw.io diagram", "CSV data".
 */
export function importConfirmText(
  source: string,
  document: ImportedPages,
  warnings: readonly string[],
): string {
  const pages = document.pages.length;
  const nodes = document.pages.reduce((sum, p) => sum + p.nodes.length, 0);
  const links = document.pages.reduce((sum, p) => sum + p.links.length, 0);
  const contents =
    (pages > 1 ? `${counted(pages, 'page')}, ` : '') +
    `${counted(nodes, 'node')} and ${counted(links, 'link')}` +
    (pages > 1 ? ' in total' : '');

  let text =
    `Replace the current diagram with this ${source}?\n\n` +
    `It has ${contents}.`;
  if (warnings.length)
    text +=
      `\n\n${counted(warnings.length, 'warning')} from the import:\n` +
      listed(warnings, MAX_WARNINGS_SHOWN);
  return text;
}
