// Icons that lucide doesn't have, drawn the same way so they match the rest.

import { createLucideIcon } from 'lucide-react';

// The six corners of a hexagon around (12, 12), top first, going clockwise.
const corners = [
  [12, 2.75],
  [20, 7.4],
  [20, 16.6],
  [12, 21.25],
  [4, 16.6],
  [4, 7.4],
] as const;

/** The GraphQL logo: a hexagon around a triangle, with a dot on each corner. */
export const GraphqlIcon = createLucideIcon('graphql', [
  ['path', { d: 'M12 2.75 20 7.4v9.2l-8 4.65-8-4.65V7.4Z', key: 'hex' }],
  ['path', { d: 'M12 2.75 20 16.6H4Z', key: 'tri' }],
  ...corners.map(([cx, cy], i) => ['circle', { cx, cy, r: 1.7, fill: 'currentColor', stroke: 'none', key: `dot${i}` }] as ['circle', Record<string, string | number>]),
]);

/** The GitHub mark (Octicons, MIT), for links to the project on GitHub. */
export function GithubIcon({ size = 16 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="currentColor" aria-hidden>
      <path d="M8 0c4.42 0 8 3.58 8 8a8.013 8.013 0 0 1-5.45 7.59c-.4.08-.55-.17-.55-.38 0-.27.01-1.13.01-2.2 0-.75-.25-1.23-.54-1.48 1.78-.2 3.65-.88 3.65-3.95 0-.88-.31-1.59-.82-2.15.08-.2.36-1.02-.08-2.12 0 0-.67-.22-2.2.82-.64-.18-1.32-.27-2-.27-.68 0-1.36.09-2 .27-1.53-1.03-2.2-.82-2.2-.82-.44 1.1-.16 1.92-.08 2.12-.51.56-.82 1.28-.82 2.15 0 3.06 1.86 3.75 3.64 3.95-.23.2-.44.55-.51 1.07-.46.21-1.61.55-2.33-.66-.15-.24-.6-.83-1.23-.82-.67.01-.27.38.01.53.34.19.73.9.82 1.13.16.45.68 1.31 2.69.94 0 .67.01 1.3.01 1.49 0 .21-.15.45-.55.38A7.995 7.995 0 0 1 0 8c0-4.42 3.58-8 8-8Z" />
    </svg>
  );
}
