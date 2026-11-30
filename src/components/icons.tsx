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
