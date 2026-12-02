import { route } from '../../../shared/nav';

export interface Spot { x: number; y: number; z: number }

/** Both office rooms are on the ground floor; their current partitions define the route. */
export function wayTo(from: Spot, to: Spot, wing = 0): { x: number; z: number }[] {
  return route([from.x, from.z], [to.x, to.z], wing).slice(1).map(([x,z]) => ({x,z}));
}
