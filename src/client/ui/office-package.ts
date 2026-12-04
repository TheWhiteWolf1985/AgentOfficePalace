import './connections.css';
import { OFFICE_PACKAGE_MAX_BYTES, type OfficePackageReport } from '../../shared/office-package';
import { t } from '../../shared/i18n';
import { h } from './dom';
import { connectionButton as button, connectionField as field, connectionSelect as select } from './connections-client';
import { getFloorManagement } from './floor-management';
import { officeImportControls } from './office-import';

/** Import drafts and export selection are independent of floor configuration edits. */
export function officePackagePanel() {
  const controller = new AbortController();
  let closed = false, exporting = false, verifying = false, ready = false, readVersion = 0, reloadPending = false;
  let importing: ReturnType<typeof officeImportControls> | undefined;
  const exportStatus = h('p.connection-status', { role: 'status', 'aria-live': 'polite' });
  const importStatus = h('p.connection-status', { role: 'status', 'aria-live': 'polite' });
  const picker = select(t('Office to export'), [{ id: '', name: t('Select an office') }]);
  picker.disabled = true;
  const exportButton = button(t('Export'), async () => {
    const id = picker.value;
    if (!ready || !id || exporting) return;
    exporting = true; paint(); exportStatus.textContent = t('Working…');
    try {
      const response = await request('/api/office-packages/export?floor=' + encodeURIComponent(id));
      const blob = await response.blob(); if (closed) return;
      const url = URL.createObjectURL(blob);
      const link = h('a', { href: url, download: 'office-' + id + '.zip' }) as HTMLAnchorElement;
      document.body.append(link); link.click(); link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      exportStatus.textContent = t('Office package exported');
    } catch (error) { if (!closed) exportStatus.textContent = (error as Error).message; }
    finally { exporting = false; paint(); if (reloadPending) void loadOffices(); }
  }, 'primary');
  const exportArea = h('section.connection-card', { 'aria-label': t('Office export') },
    h('h4', {}, t('Office export')), h('p.setting-note', {}, t('Select the office whose saved settings and permanent agents you want to export.')),
    field(t('Office to export'), picker), exportButton, exportStatus);
  const file = h('input', { type: 'file', accept: '.zip,application/zip', 'aria-label': t('Office package ZIP') }) as HTMLInputElement;
  const verify = button(t('Verify office ZIP'), async () => {
    if (verifying) return;
    const selected = file.files?.[0];
    if (!selected) { importStatus.textContent = t('Choose an office ZIP package'); return; }
    if (selected.size > OFFICE_PACKAGE_MAX_BYTES) { importStatus.textContent = t('Package exceeds 4 MiB'); return; }
    verifying = true; importArea.inert = true; importStatus.textContent = t('Working…');
    try {
      const report = await (await request('/api/office-packages/validate', selected)).json() as OfficePackageReport;
      if (closed || file.files?.[0] !== selected) return;
      importStatus.textContent = `${t('Valid package')} · ${report.office.name} · ${report.office.permanentAgents} ${t('Permanent')} · ${report.source.version}`
        + (report.warnings.length ? '\n' + report.warnings.join('\n') : '');
    } catch (error) { if (!closed && file.files?.[0] === selected) importStatus.textContent = (error as Error).message; }
    finally { verifying = false; importArea.inert = false; }
  });
  const importArea = h('section.connection-card', { 'aria-label': t('Office import') },
    h('h4', {}, t('Office import')), h('p.setting-note', {}, t('Choose an office ZIP package, review its preview, then confirm the import.')),
    field(t('Office package ZIP'), file), verify, importStatus);
  const element = h('div.connections', {}, importArea, exportArea);
  picker.onchange = () => { exportStatus.textContent = ''; paint(); };
  file.addEventListener('change', () => { importStatus.textContent = ''; }, { signal: controller.signal });
  function paint() {
    picker.disabled = !ready || exporting;
    exportButton.disabled = !ready || !picker.value || exporting;
  }
  async function request(url: string, body?: File) {
    const response = await fetch(url, { method: 'POST', credentials: 'same-origin', cache: 'no-store', signal: controller.signal,
      ...(body && { headers: { 'Content-Type': 'application/zip' }, body }) });
    if (!response.ok) throw Error((await response.json()).error ?? t('Connection failed'));
    return response;
  }
  async function loadOffices() {
    if (closed) return;
    if (exporting) { reloadPending = true; return; }
    reloadPending = false;
    const version = ++readVersion; ready = false; paint(); exportStatus.textContent = t('Loading offices…');
    try {
      const state = await getFloorManagement(); if (closed || version !== readVersion) return;
      const chosen = state.floors.some(f => f.id === picker.value) ? picker.value : '';
      const options = select(t('Office to export'), [{ id: '', name: t('Select an office') }, ...state.floors], chosen);
      picker.replaceChildren(...options.childNodes);
      picker.value = chosen;
      ready = state.floors.length > 0;
      exportStatus.textContent = ready ? '' : t('Create or import an office before exporting.');
    } catch (error) { if (!closed && version === readVersion) exportStatus.textContent = (error as Error).message; }
    finally { if (!closed && version === readVersion) paint(); }
  }
  paint();
  return {
    element,
    load: () => {
      if (closed) return;
      if (!importing) { importing = officeImportControls(file, () => true, () => { void loadOffices(); }); importArea.append(importing.element); }
      void loadOffices();
    },
    canDismiss: () => !exporting && !verifying && (!importing?.hasDraft() || window.confirm(t('Discard unapplied changes?'))),
    dispose: () => { closed = true; controller.abort(); importing?.dispose(); },
  };
}
