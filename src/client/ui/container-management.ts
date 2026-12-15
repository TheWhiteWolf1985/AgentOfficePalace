import './connections.css';
import { t } from '../../shared/i18n';
import { containerOperations, containerSnapshot, eligible, occupied, type ContainerOperation, type ContainerResult } from '../../shared/container-control';
import type { WorkerInfo } from '../../shared/protocol';
import { h, STATUS_LABEL } from './dom';
import { confirmDialog } from './prompt';
import { connectionButton as button, connectionRequest, connectionSelect as select, loadConnections } from './connections-client';

type Row = { floorId: string; office: string; worker: WorkerInfo; outdated: boolean };
const results: Record<ContainerResult, string> = {
  started: 'Start requested', restarted: 'Restart requested', stopped: 'Stopped',
  changed: 'Status changed', busy: 'Busy', unchanged: 'Already in the requested state', failed: 'Failed',
};

export function containerManagementPanel() {
  const labels = { start: t('Start'), restart: t('Restart'), stop: t('Stop') };
  const status = h('p.connection-status', { role: 'status' });
  const element = h('section.agent-management.container-management');
  const scope = select(t('Office'), [], '');
  const refresh = button(t('Refresh'), () => load());
  const all = h('input', { type: 'checkbox' });
  const interrupt = h('input', { type: 'checkbox' });
  const summary = h('span', { 'aria-live': 'polite' });
  const table = h('div.agent-table-wrap');
  const buttons = containerOperations.map(op => button(labels[op], () => confirm(op)));
  const toolbar = h('div.connection-card', {},
    h('div.connection-actions', {}, scope, refresh),
    h('div.connection-actions', {}, h('label', {}, all, t('Select all visible')), summary),
    h('label', {}, interrupt, t('Include busy agents and those waiting for input')),
    h('div.connection-actions', {}, ...buttons));
  element.append(toolbar, status, table);

  let rows: Row[] = [], disposed = false, running = false, loading = false;
  const selected = new Set<Row>();
  const outcome = new Map<string, string>();
  const visible = () => rows.filter(row => !scope.value || scope.value === row.floorId);
  const selectable = (w: WorkerInfo) => w.status !== 'starting' && (!occupied(w) || interrupt.checked);
  const targets = (op: ContainerOperation) => visible().filter(row => selected.has(row) && eligible(row.worker, op, interrupt.checked));
  const resultKey = (row: Row) => row.floorId + '/' + row.worker.id;

  function controls() {
    const count = visible().filter(row => selectable(row.worker)).length;
    all.disabled = !count;
    all.checked = count > 0 && selected.size === count;
    all.indeterminate = selected.size > 0 && !all.checked;
    summary.textContent = t('Selected') + ' ' + selected.size + ' / ' + visible().length;
    buttons.forEach((b, i) => {
      const op = containerOperations[i], count = targets(op).length;
      b.disabled = !count;
      b.textContent = labels[op] + ' (' + count + ')';
    });
  }

  function paint() {
    controls();
    const filtered = visible();
    if (!filtered.length) { table.replaceChildren(h('p', {}, t('No agent containers in this office.'))); return; }
    table.replaceChildren(h('table', {},
      h('thead', {}, h('tr', {}, ...['Agent', 'Office', 'Status', 'Shared Codex sign-in', 'Result'].map(s => h('th', {}, t(s))))),
      h('tbody', {}, ...filtered.map(row => {
        const w = row.worker;
        const check = h('input', { type: 'checkbox', disabled: !selectable(w), checked: selected.has(row) });
        check.onchange = () => { if (check.checked) selected.add(row); else selected.delete(row); controls(); };
        return h('tr', {},
          h('td', {}, h('label', {}, check, w.name)), h('td', {}, row.office),
          h('td', {}, w.paused ? t('Container stopped') : STATUS_LABEL[w.status]),
          h('td', {}, row.outdated ? t('Restart to apply the new account') : w.sharedCodexLogin ? t('Configured') : '—'),
          h('td', {}, outcome.get(resultKey(row)) ?? '—'));
      }))));
  }

  async function load(keepResults = false) {
    if (disposed || loading || running) return;
    loading = true;
    element.inert = true;
    if (!keepResults) { status.textContent = t('Working…'); outcome.clear(); }
    try {
      const data = await loadConnections(true);
      if (disposed) return;
      rows = data.floors.flatMap(f => f.workers.filter(w => w.runtime === 'docker' && w.kind === 'agent').map(worker => {
        const accounts = data.codexAccounts?.[worker.id];
        const a = accounts?.active, c = accounts?.configured;
        const outdated = !!worker.sharedCodexLogin && typeof a === 'object' && typeof c === 'object'
          && (a.method !== c.method || !!(a.method === 'chatgpt' && c.method === 'chatgpt' && a.email && c.email && a.email !== c.email));
        return { floorId: f.id, office: f.name, worker, outdated };
      }));
      const previous = scope.value;
      scope.replaceChildren(new Option(t('All offices'), ''), ...data.floors.map(f => new Option(f.name, f.id)));
      if (data.floors.some(f => f.id === previous)) scope.value = previous;
      selected.clear();
      interrupt.checked = false;
      if (!keepResults) status.textContent = '';
      paint();
    } catch {
      status.textContent = (keepResults ? status.textContent + ' · ' : '') + t('Refresh failed. Check the current state before retrying.');
      selected.clear();
      controls();
      table.inert = true;
      all.disabled = true;
      scope.disabled = interrupt.disabled = true;
      return;
    } finally { loading = false; element.inert = false; }
    table.inert = scope.disabled = interrupt.disabled = false;
  }

  function confirm(op: ContainerOperation) {
    const list = targets(op);
    if (running || loading || !list.length) return;
    const active = list.filter(row => occupied(row.worker)).length;
    const title = labels[op] + ' · ' + list.length + ' · ' + scope.selectedOptions[0].textContent;
    const names = list.map(row => row.office + ' / ' + row.worker.name).join(', ');
    const warning = active ? t('This will interrupt active turns. Automatic resumption is not guaranteed.') + ' (' + active + ') ' : '';
    confirmDialog(title, warning + names, labels[op], () => void run(op, list));
  }

  async function run(op: ContainerOperation, list: Row[]) {
    if (disposed || loading || running) return;
    running = true;
    element.inert = true;
    outcome.clear();
    let done = 0, accepted = 0;
    for (const row of list) {
      if (disposed) break;
      status.textContent = labels[op] + ' ' + (done + 1) + '/' + list.length + ' · ' + row.worker.name;
      try {
        const { result } = await connectionRequest<{result: ContainerResult}>('container-control', {
          floorId: row.floorId, workerId: row.worker.id, operation: op,
          snapshot: containerSnapshot(row.worker), interrupt: interrupt.checked && occupied(row.worker),
        });
        if (result === 'started' || result === 'stopped' || result === 'restarted') accepted++;
        outcome.set(resultKey(row), t(results[result]));
      } catch {
        outcome.set(resultKey(row), t('Outcome unknown. Refresh before retrying.'));
      }
      done++;
      paint();
    }
    status.textContent = t('Commands accepted') + ' ' + accepted + ' / ' + done;
    running = false;
    await load(true);
  }

  scope.onchange = interrupt.onchange = () => { selected.clear(); paint(); };
  all.onchange = () => {
    selected.clear();
    if (all.checked) for (const row of visible()) if (selectable(row.worker)) selected.add(row);
    paint();
  };
  return { element, load, canDismiss: () => !running, dispose() { disposed = true; } };
}
