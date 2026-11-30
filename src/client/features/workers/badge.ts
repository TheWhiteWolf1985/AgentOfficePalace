import { t } from '../../../shared/i18n';
import type { WorkerInfo } from '../../../shared/protocol';
import type { AgentBadge } from '../../world/character/worker-badges';
import { modelName } from '../../ui/provider';

/** Public overhead identity only; task, activity and meeting text stay in their panels. */
export function agentBadge(w: WorkerInfo): AgentBadge | undefined {
  if (w.kind !== 'agent') return undefined;
  const model = w.usage?.model ?? w.containerEngine?.model ?? w.model;
  return {
    name: w.name,
    model: model ? modelName(w.provider, model) : t('Default'),
    available: (w.status === 'idle' || w.status === 'done') && !w.paused && !w.lost,
  };
}
