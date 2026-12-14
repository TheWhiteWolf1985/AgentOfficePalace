import { validators, validatorIds, type ValidatorSettings, type ValidatorPhase } from '../../shared/validators';
import './connections.css';
import { t } from '../../shared/i18n';
import { officeRepoName, type FloorManagementView } from '../../shared/floor-management';
import { connectionRequest as request, connectionButton as button, connectionField as field, connectionSelect as select } from './connections-client';
import { h, openModal } from './dom';

export const getFloorManagement = () => request<FloorManagementView>(undefined, {}, '?floor-management=1');

export function floorManagementPanel(initial = '') {
  const message = h('p.setting-note', { role: 'status', 'aria-live': 'polite' });
  const body = h('div.connections');
  const element = h('section.connections', {}, message, body);
  let selected = initial, busy = false, dirty = false, closed = false, loaded = false;
  let readVersion = 0, needsSave = false;
  const canDismiss = () => !busy && (!(dirty || needsSave) || window.confirm(t('Discard unapplied changes?')));
  async function load(notice = '') {
    if (closed) return;
    const version = ++readVersion;
    const current = () => !closed && !dirty && version === readVersion;
    try {
      const state = await getFloorManagement();
      if (!current()) return;
      loaded = true; render(state); message.textContent = notice;
    } catch (e) { if (current()) message.textContent = (e as Error).message; }
  }
  function render(state: FloorManagementView) {
    dirty = false; needsSave = false;
    const floor = state.floors.find(f => f.id === selected);
    selected = floor?.id ?? '';
    const picker = select(t('Office floor'), [{ id: '', name: t('New office floor') }, ...state.floors], selected);
    picker.onchange = () => {
      if (!canDismiss()) { picker.value = selected; return; }
      readVersion++;
      selected = picker.value; message.textContent = ''; render(state);
    };
    const name = h('input', { maxlength: '80', value: floor?.name ?? '', required: true }) as HTMLInputElement;
    const repo = h('input', { value: floor?.repo ?? '', spellcheck: 'false' }) as HTMLInputElement;
    const workspace = h('input', { value: floor?.dir ?? '', placeholder: state.root + '/…', spellcheck: 'false' }) as HTMLInputElement;
    const mode = select(t('Repository action'), [
      { id: 'new', name: t('Create private repository') }, { id: 'existing', name: t('Link existing private repository') }
    ], floor?.repo ? 'existing' : 'new');
    const save = button(t('Apply'), () => change(floor ? 'floor-update' : 'floor-create', {
      name: name.value.trim(), repository: repo.value.trim(), existing: mode.value === 'existing', workspace: workspace.value.trim()
    }), 'primary');
    save.disabled = true;
    const changed = () => { dirty = true; save.disabled = !name.value.trim(); message.textContent = t('Unapplied changes'); };
    name.oninput = () => { repo.placeholder = officeRepoName(name.value); changed(); };
    mode.onchange = changed; repo.oninput = changed; workspace.oninput = changed;
    body.replaceChildren(field(t('Office floor'), picker), field(t('Floor name'), name), field(t('Repository action'), mode),
      field(t('Remote repository'), repo), h('p.setting-note', {}, state.configured ? t('Forgejo organization') + ' · ' + state.organization : t('Private Forgejo is not configured')),
      field(t('Workspace on the VM'), workspace), h('p.setting-note', {}, t('Choose a new folder under the workspace root. Its previous copy is kept.')),
      h('p.setting-note', {}, state.root), save);
    if (!floor) return;
    const panel = h('details', {}, h('summary', {}, 'Validatori LLM Wiki'));
    body.append(panel);
    let controlsLoaded=false;
    panel.ontoggle=async()=>{
      if(!panel.open||controlsLoaded)return;
      controlsLoaded=true;
      const call=async(input:object)=>{
        const res=await fetch('/api/office-packages/validators',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({office:floor.id,...input})});
        const data=await res.json();
        if(!res.ok)throw Error(data.error);
        return data;
      };
      try{
        const data=await call({});
        const config:ValidatorSettings=data.value??data.proposal??{version:1,backlinks:false,checks:{}};
        if(data.proposal)panel.append(h('p.setting-note',{},'Proposta importata, ancora inattiva.'));
        panel.append(h('p.setting-note',{},'Solo per richieste documentali controllate. I controlli obbligatori bloccano anche PR e merge.'));
        const rows=validatorIds.map(id=>{
          const item=config.checks[id];
          const mode=select(validators[id],[{id:'off',name:'Disattivato'},{id:'optional',name:'Consultivo'},{id:'required',name:'Obbligatorio'}],!item?'off':item.required?'required':'optional');
          const phase=select('Fase',[{id:'analysis',name:'Analisi'},{id:'editing',name:'Editing'},{id:'pr',name:'Prima della PR'}],item?.phase??(id==='documents'?'editing':'analysis'));
          panel.append(field(validators[id],mode),field('Fase',phase));
          return {id,mode,phase};
        });
        const backlinks=h('input',{type:'checkbox'}) as HTMLInputElement;
        backlinks.checked=config.backlinks;
        const apply=button('Applica validatori',async()=>{
          if(busy)return;
          const value:ValidatorSettings={version:1,backlinks:backlinks.checked,checks:{}};
          for(const row of rows)if(row.mode.value!=='off')value.checks[row.id]={required:row.mode.value==='required',phase:row.phase.value as ValidatorPhase};
          if(value.backlinks&&!value.checks.wiki?.required){message.textContent='Rendi obbligatorio il controllo di integrità per aggiornare il registro.';return;}
          busy=true;apply.disabled=true;
          try{const saved=await call({value,expected:data.expected});data.expected=saved.expected;needsSave=false;message.textContent='Validatori salvati.';}
          catch(e){message.textContent=(e as Error).message;apply.disabled=false;}
          finally{busy=false;}
        });
        apply.disabled=!data.proposal;
        panel.onchange=()=>{needsSave=true;apply.disabled=false;};
        panel.append(h('label',{},backlinks,' Aggiorna i riferimenti delle fonti per le sole pagine modificate (richiede publisher compatibile)'),apply);
      }catch(e){controlsLoaded=false;message.textContent=(e as Error).message;}
    };
    const keep = select(t('When removing this floor'), [{ id: 'keep', name: t('Keep remote repository') },
      ...(floor.canDeleteRepo ? [{ id: 'delete', name: t('Also delete remote repository') }] : [])]);
    const confirmation = h('input', { placeholder: floor.repo, autocomplete: 'off' }) as HTMLInputElement;
    const check = field(t('Type the full repository name to delete it'), confirmation);
    check.hidden = true;
    const remove = button(t('Remove floor'), async () => {
      if (!canDismiss()) return;
      const dropping = keep.value === 'delete';
      const warning = dropping ? t('Permanently delete the remote repository and remove the floor?') + ' ' + floor.repo
        : t('Remove this floor and keep the repository and its local files?');
      if (window.confirm(warning)) await change('floor-delete', { deleteRemote: dropping, confirmation: confirmation.value });
    });
    function checkDelete() {
      check.hidden = keep.value !== 'delete';
      remove.disabled = !check.hidden && confirmation.value !== floor!.repo;
    }
    keep.onchange = checkDelete; confirmation.oninput = checkDelete;
    body.append(h('details', {}, h('summary', {}, t('Remove floor')), field(t('When removing this floor'), keep), check, remove));

    async function change(action: string, input: Record<string, unknown>) {
      if (busy) return;
      readVersion++;
      busy = true; body.inert = true; message.textContent = t('Working…');
      try {
        const result = await request(action, { ...input, floorId: floor?.id, version: floor?.version });
        selected = result.floorId ?? ''; dirty = false;
        await load(result.retained ? t('Local copy kept at') + ' ' + result.retained : t('Settings applied'));
      } catch (e) { message.textContent = (e as Error).message; }
      finally { busy = false; body.inert = false; }
    }
  }
  return { element, load: () => { if (!loaded || !dirty && !busy) void load(); }, canDismiss, dispose: () => { closed = true; } };
}
export function openFloorManagement(id = '') {
  const panel = floorManagementPanel(id);
  const close = h('button.btn', { type: 'button', 'aria-label': t('Close') }, '✕');
  const modal = openModal(h('div.modal.language-settings', { role: 'dialog', 'aria-label': t('Floor management') },
    h('header', {}, h('h2', {}, t('Floor management')), close), h('div.body', {}, panel.element)),
    { canDismiss: panel.canDismiss, onClose: panel.dispose });
  close.onclick = () => { if (panel.canDismiss()) modal.close(); };
  panel.load();
}
