const $ = id => document.getElementById(id);
const date = new Intl.DateTimeFormat('pt-BR',{dateStyle:'short',timeStyle:'short',timeZone:'America/Fortaleza'});
function report(message, error = false) {
  const status = $('status');
  status.textContent = message;
  status.hidden = !message;
  status.toggleAttribute('data-error', error);
  for (const dialog of document.querySelectorAll('dialog')) {
    let feedback = dialog.querySelector('[role="alert"]');
    if (!feedback) {
      feedback = document.createElement('p');
      feedback.setAttribute('role', 'alert');
      dialog.prepend(feedback);
    }
    feedback.textContent = dialog.open && error ? message : '';
    feedback.hidden = !feedback.textContent;
  }
}
const data = form => Object.fromEntries(new FormData(form));
async function request(path,method='GET',input) {
  const response = await fetch('/api/admin/'+path,{method,headers:input?{'Content-Type':'application/json'}:{},body:input?JSON.stringify(input):undefined});
  const value = await response.json();
  if (!response.ok) throw Error(value.error);
  return value;
}
function run(action) {
  return async event => {
    event?.preventDefault();
    try { await action(event); }
    catch(error) { report(error.message, true); }
  };
}
function button(label,action) {
  const b = document.createElement('button');
  b.textContent = label;
  b.className = 'secondary';
  b.onclick = run(action);
  return b;
}
let selected;
let state = {servers: [], trials: []};
const sections = {'visao':'Visão geral','acessos':'Clientes e acessos','servidores':'Servidores IPTV'};
function navigate() {
  const hash = location.hash.slice(1);
  const current = Object.hasOwn(sections, hash) ? hash : 'visao';
  $('page-title').textContent = sections[current];
  for (const id of Object.keys(sections)) $(id).hidden = id !== current;
  for (const link of document.querySelectorAll('.sidebar nav a')) {
    if (link.hash === '#' + current) link.setAttribute('aria-current','page');
    else link.removeAttribute('aria-current');
  }
}
window.addEventListener('hashchange', navigate);
navigate();

function situation(trial, now) {
  if (trial.revoked) return 'Revogado';
  if (trial.expires <= now) return 'Vencido';
  if (trial.expires - now <= 86400000) return 'Vence em breve';
  return 'Ativo';
}
function emptyRow(columns, message) {
  const row = document.createElement('tr');
  const cell = row.insertCell();
  cell.colSpan = columns;
  cell.textContent = message;
  return row;
}
function normalize(value) {
  return value.normalize('NFD').replace(/\p{Diacritic}/gu,'').toLowerCase();
}
function choices(form, servers, current) {
  form.elements.server.replaceChildren(...servers.map((server,i) => new Option(server.name,i,false,i===current)));
}
async function refresh(renderServers=false) {
  state = await request('state');
  const {servers} = state;
  const filter = $('server-filter');
  const previous = filter.value;
  filter.replaceChildren(new Option('Todos',''), ...servers.map((server,i) => new Option(server.name,i)));
  filter.value = previous;
  choices($('trial'),servers,Number($('trial').elements.server.value || 0));
  if (renderServers) $('servers').replaceChildren(...servers.map((server,index) => {
    const form = $('serverTemplate').content.firstElementChild.cloneNode(true);
    form.querySelector('legend').textContent = 'Servidor ' + (index+1);
    for (const [key,value] of Object.entries(server)) form.elements[key].value = value;
    function toggle() {
      for (const label of form.querySelectorAll('[data-show]')) {
        label.hidden = !label.dataset.show.split(' ').includes(form.elements.mode.value);
        label.firstElementChild.disabled = label.hidden;
      }
    }
    form.elements.mode.onchange = toggle;
    form.elements.file.onchange = run(async () => {
      const file = form.elements.file.files[0];
      if (file && file.size > 2_000_000) throw Error('Arquivo acima de 2 MB.');
      if (file) form.elements.m3u.value = await file.text();
    });
    form.onsubmit = run(async () => {
      const input = data(form);
      delete input.file;
      await request('server/'+(index+1),'PUT',input);
      await refresh();
      report('Servidor salvo.');
    });
    toggle();
    return form;
  }));
  renderAccess();
}
function renderAccess() {
  const {servers,trials} = state;
  const now = Date.now();
  const statuses = trials.map(trial => [trial,situation(trial,now)]);
  const query = normalize($('query').value.trim());
  const chosenServer = $('server-filter').value;
  const chosenStatus = $('status-filter').value;
  const metrics = [['Total de acessos','',statuses.length],
    ['Ativos','Ativo',statuses.filter(([,value])=>value==='Ativo'||value==='Vence em breve').length],
    ['Vencem em 24 horas','Vence em breve',statuses.filter(([,value])=>value==='Vence em breve').length],
    ['Vencidos','Vencido',statuses.filter(([,value])=>value==='Vencido').length]];
  $('metrics').replaceChildren(...metrics.map(([label,status,count]) => {
    const item = document.createElement('button');
    item.type = 'button';
    item.className = 'metric';
    const value = document.createElement('strong');
    value.textContent = count;
    const caption = document.createElement('span');
    caption.textContent = label;
    item.append(value,caption);
    item.onclick = () => {
      $('query').value = '';
      $('server-filter').value = '';
      $('status-filter').value = status;
      renderAccess();
      location.hash = 'acessos';
    };
    return item;
  }));
  const upcoming = statuses.filter(([,value])=>value==='Vence em breve').map(([trial])=>trial)
    .sort((a,b)=>a.expires-b.expires).map(trial=>{
      const row = document.createElement('tr');
      for (const value of [trial.name,trial.contact,servers[trial.server].name,date.format(trial.expires)])
        row.insertCell().textContent = value;
      return row;
    });
  $('upcoming').replaceChildren(...(upcoming.length ? upcoming : [emptyRow(4,'Nenhum acesso vence nas próximas 24 horas.')]));
  const matches = statuses.filter(([trial,status]) =>
    (!query || [trial.name,trial.contact,trial.code].some(value=>normalize(value).includes(query))) &&
    (!chosenServer || String(trial.server)===chosenServer) &&
    (!chosenStatus || status===chosenStatus || chosenStatus==='Ativo' && status==='Vence em breve'));
  $('count').textContent = matches.length + (matches.length===1 ? ' acesso' : ' acessos');
  const rows = matches.map(([trial,status]) => {
    const row = document.createElement('tr');
    const customer = row.insertCell();
    customer.textContent = trial.name;
    const contact = document.createElement('small');
    contact.textContent = trial.contact;
    customer.append(contact);
    for (const value of [servers[trial.server].name,date.format(trial.created),date.format(trial.expires)]) row.insertCell().textContent = value;
    const badge = document.createElement('span');
    badge.className = 'tag';
    badge.dataset.state = status;
    badge.textContent = status;
    row.insertCell().append(badge);
    const actions = row.insertCell();
    const code = document.createElement('code'); code.textContent=trial.code;
    const toolbar = document.createElement('div'); toolbar.className='toolbar';
    toolbar.append(button('Copiar',async () => { await navigator.clipboard.writeText(trial.code); report('Código copiado.'); }),button('Editar',() => {
      selected=trial.code; report(''); $('editForm').reset(); choices($('editForm'),servers,trial.server); $('edit').showModal();
    }),button('Revogar',async () => {
      if (!confirm('Revogar este acesso agora?')) return;
      await request('trial/'+trial.code,'PUT',{revoke:true}); await refresh(); report('Acesso revogado.');
    }));
    actions.append(code,toolbar);
    return row;
  });
  $('trials').replaceChildren(...(rows.length ? rows : [emptyRow(6,'Nenhum acesso encontrado.')]));
}
$('query').addEventListener('input',renderAccess);
$('status-filter').addEventListener('change',renderAccess);
$('server-filter').addEventListener('change',renderAccess);
$('new-trial').onclick = () => { report(''); $('create').showModal(); };
$('cancel-create').onclick = () => $('create').close();
$('trial').onsubmit = run(async () => {
  const {name,contact,server,duration,unit}=data($('trial'));
  const result=await request('trial','POST',{name,contact,server,hours:Number(duration)*Number(unit)});
  $('create').close();
  $('trial').reset();
  await refresh();
  location.hash = 'acessos';
  report('Código gerado: '+result.code+' · Válido até '+date.format(result.expires)+' (Fortaleza).');
});
$('editForm').onsubmit = run(async () => {
  const {server,hours}=data($('editForm'));
  await request('trial/'+selected,'PUT',hours?{server,hours}:{server});
  $('edit').close(); await refresh(); report('Acesso atualizado.');
});
$('cancel').onclick=()=> $('edit').close();
run(()=>refresh(true))();
setInterval(renderAccess,60000);
