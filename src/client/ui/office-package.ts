import { OFFICE_PACKAGE_MAX_BYTES, type OfficePackageReport } from '../../shared/office-package';
import { t } from '../../shared/i18n';
import { h } from './dom';
import { connectionButton as button } from './connections-client';
import { officeImportControls } from './office-import';

export function officePackagePanel(floorId: string | undefined, saved: () => boolean, imported?: (id:string)=>void) {
  const controller = new AbortController(); let busy = false;
  const status = h('p.connection-status', { role: 'status', 'aria-live': 'polite' });
  const file = h('input', { type: 'file', accept: '.zip,application/zip', 'aria-label': t('Office package ZIP') }) as HTMLInputElement;
  const card = h('div.connection-card', {}, h('h4', {}, t('Office package')),
    h('p.setting-note', {}, t('Export permanent agents and office settings. Package verification does not import an office.')));
  async function run(work: () => Promise<void>) {
    if (busy) return; busy = true; card.inert = true; status.textContent = t('Working…');
    try { await work(); }
    catch (error) { if (!controller.signal.aborted) status.textContent = (error as Error).message; }
    finally { busy = false; card.inert = false; }
  }
  async function response(url: string, body?: File) {
    const r = await fetch(url, { method: 'POST', credentials: 'same-origin', cache: 'no-store', signal: controller.signal,
      ...(body && { headers: { 'Content-Type': 'application/zip' }, body }) });
    if (!r.ok) throw Error((await r.json()).error ?? t('Connection failed'));
    return r;
  }
  if (floorId) card.append(button(t('Export office ZIP'), () => run(async () => {
    if (!saved()) throw Error(t('Apply the office changes before exporting.'));
    const r = await response('/api/office-packages/export?floor=' + encodeURIComponent(floorId));
    const blob = await r.blob(); if (controller.signal.aborted) return;
    const url = URL.createObjectURL(blob), link = h('a', { href: url, download: 'office-' + floorId + '.zip' }) as HTMLAnchorElement;
    document.body.append(link); link.click(); link.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000);
    status.textContent = t('Office package exported');
  })));
  card.append(file, button(t('Verify office ZIP'), () => run(async () => {
    const selected = file.files?.[0];
    if (!selected) throw Error(t('Choose an office ZIP package'));
    if (selected.size > OFFICE_PACKAGE_MAX_BYTES) throw Error(t('Package exceeds 4 MiB'));
    const report = await (await response('/api/office-packages/validate', selected)).json() as OfficePackageReport;
    status.textContent = `${t('Valid package')} · ${report.office.name} · ${report.office.permanentAgents} ${t('Permanent')} · ${report.source.version}`
      + (report.warnings.length ? '\n' + report.warnings.join('\n') : '');
  })), status);
  const importing=officeImportControls(file,saved,imported);card.append(importing.element);
  return { element: card, hasDraft: importing.hasDraft, dispose: () => {controller.abort();importing.dispose();} };
}
