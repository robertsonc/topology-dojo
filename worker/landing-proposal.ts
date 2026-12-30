import source from '../public/landing/kansas-city.json' with { type: 'json' };

const uplink = {
  type: 'line',
  fromPort: 's',
  toPort: 'n',
  color: source.palette.accent,
  strokeWidth: 2.2,
} as const;

export const proposedLinks = [
  { ...uplink, id: 'leaf2-app1', from: 'leaf2', to: 'app1' },
  { ...uplink, id: 'leaf3-db2', from: 'leaf3', to: 'db2' },
] as const;

/** Each checkbox sets one bit in the download number, in display order. */
export function reviewedDiagram(selection: 1 | 2 | 3): string {
  const diagram = structuredClone(source);
  const added = proposedLinks.filter((_, i) => selection & (1 << i));
  diagram.pages[0]!.links.push(...added);
  return JSON.stringify(diagram, null, 2) + '\n';
}
