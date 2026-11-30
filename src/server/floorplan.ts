import { canLabel, cleanLabel, rowDesks, signColor, type DeskLabel, type FloorPlan } from '../shared/floorplan.js';
import { DESK_BY_ID, WING } from '../shared/layout.js';
import { OfficePlanRegistry } from './floor-registry.js';

/**
 * A floor's own layout: the signs over its desks, and how far its back office is built out. Saved in
 * the central configuration database, keyed by office ID.
 */
export class FloorPlanStore {
  private plan: FloorPlan;
  private registry: OfficePlanRegistry;

  constructor(configurationDir: string,officeId: string) {
    this.registry = new OfficePlanRegistry(configurationDir,officeId);
    this.plan = this.registry.read();
  }

  state(): FloorPlan {
    return { wing: this.plan.wing, labels: { ...this.plan.labels } };
  }

  get wing(): number {
    return this.plan.wing;
  }

  /** Hangs a sign over a desk, or takes it down (no text). What it did, for the toast, or why it couldn't. */
  label(deskId: string, text: unknown, color: unknown, by: string): { label?: DeskLabel; old?: DeskLabel } | string {
    if (!canLabel(deskId)) return 'Only a desk can have a sign over it';
    const clean = cleanLabel(text);
    const old = this.plan.labels[deskId];
    if (!clean) {
      if (!old) return {};
      const labels={...this.plan.labels};delete labels[deskId];
      const error=this.save({...this.plan,labels});if (error) return error;
      return { old };
    }
    const label: DeskLabel = { text: clean, color: signColor(color), by, at: Date.now() };
    const error=this.save({...this.plan,labels:{...this.plan.labels,[deskId]:label}});if (error) return error;
    return { label, old };
  }

  /** Knocks the back office out another row: the ids of the desks that came with it, or why not. */
  expand(): string[] | string {
    if (this.plan.wing >= WING.rows) return "The back office can't go back any further";
    const error=this.save({...this.plan,wing:this.plan.wing+1});if (error) return error;
    return rowDesks(this.plan.wing).map((d) => d.id);
  }

  /** Walls up the back office's last row, unless someone's working there (`taken`). What went, or why not. */
  shrink(taken: (deskId: string) => boolean): string[] | string {
    if (this.plan.wing <= 0) return 'There is no back office to wall up';
    const desks = rowDesks(this.plan.wing);
    const busy = desks.find((d) => taken(d.id));
    if (busy) return `Someone's at ${DESK_BY_ID.get(busy.id)?.label ?? 'a desk'} back there: send them home first`;
    const error=this.save({...this.plan,wing:this.plan.wing-1});if (error) return error;
    return desks.map((d) => d.id);
  }

  private save(plan: FloorPlan): string | undefined {
    try { this.registry.write(plan);this.plan=plan;return undefined; }
    catch (error) { return (error as Error).message; }
  }
}
