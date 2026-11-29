import http from 'node:http';
import { timingSafeEqual, randomBytes, createHash, createHmac } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync, renameSync, mkdirSync, createReadStream, openSync, unlinkSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { StringDecoder } from 'node:string_decoder';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('.', import.meta.url));
const dir = process.env.TK_DATA || root + 'dados';
const password = process.env.TK_ADMIN_PASSWORD;
if (!password || password.length < 16) throw Error('Defina TK_ADMIN_PASSWORD com pelo menos 16 caracteres.');
mkdirSync(dir, { recursive: true, mode: 0o700 });
const dbFile = dir + '/db.json';
let db;
try { db = JSON.parse(readFileSync(dbFile, 'utf8')); }
catch (error) {
  if (error.code !== 'ENOENT') throw error;
  db = { servers: [{name:'Servidor 1'}, {name:'Servidor 2'}], trials: [] };
}
const digest = value => createHash('sha256').update(value).digest();
function save(next) {
  const tmp = dbFile + '.tmp';
  writeFileSync(tmp, JSON.stringify(next), { mode: 0o600 });
  renameSync(tmp, dbFile);
  db = next;
}
function send(res, status, value, headers = {}) {
  res.writeHead(status, { 'Content-Type':'application/json; charset=utf-8', 'Cache-Control':'no-store', 'X-Content-Type-Options':'nosniff', ...headers });
  res.end(JSON.stringify(value));
}
async function body(req) {
  let size = 0;
  const parts = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 3_000_000) throw Error('Limite de 3 MB.');
    parts.push(chunk);
  }
  return JSON.parse(Buffer.concat(parts).toString());
}
function url(value) {
  const parsed = new URL(value);
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password)
    throw Error('Use um endereço HTTP ou HTTPS válido.');
  return parsed;
}
const clean = (value, limit = 160) => String(value ?? '').trim().slice(0, limit);
function playlist(server,trial) {
  if (server.mode === 'managed') {
    const id = trialRef(trial.code);
    const key = id + '.' + server.fileId;
    const path = '/api/catalog/' + key + '.' + catalogSignature(key);
    return {url:publicOrigin + path};
  }
  if (server.mode === 'text') return { text:server.m3u, base:server.base };
  if (server.mode === 'url') return { url:server.url };
  const endpoint = new URL(server.base.replace(/\/+$/, '') + '/get.php');
  endpoint.search = new URLSearchParams({username:server.user,password:server.password,type:'m3u_plus',output:'m3u8'}).toString();
  return {url:endpoint.href};
}
const automaticServer = Number(process.env.TK_TRIAL_SERVER || 1) - 1;
const automaticMinutes = Number(process.env.TK_TRIAL_MINUTES || 120);
let trialWindow = {until:0,count:0};
async function automaticTrial(req,res) {
  if (![0,1].includes(automaticServer) || !db.servers[automaticServer].mode ||
      !Number.isInteger(automaticMinutes) || automaticMinutes < 1 || automaticMinutes > 1440) {
    return send(res,503,{error:'Teste automático indisponível. Fale com a equipe TK Play TV.'});
  }
  const input = await body(req);
  const device = typeof input.device === 'string' ? input.device : '';
  if (!/^[a-f0-9]{64}$/.test(device)) return send(res,400,{error:'Não foi possível identificar o aparelho.'});

  const existing = db.trials.find(trial => trial.automaticDevice === device);
  if (existing) return send(res,200,{code:existing.code});
  const created = Date.now();
  if (trialWindow.until <= created) trialWindow = {until:created+3600000,count:0};
  if (trialWindow.count >= 60)
    return send(res,429,{error:'Limite temporário de novos testes. Tente mais tarde.'});
  const trial = {code:randomBytes(12).toString('hex').toUpperCase(),name:'Teste automático',
    contact:'Sem telefone',automaticDevice:device,server:automaticServer,created,
    expires:created+automaticMinutes*60000,revoked:false};
  save({...db,trials:[trial,...db.trials]});
  trialWindow.count++;
  return send(res,201,{code:trial.code});
}
const publicOrigin = (process.env.TK_PUBLIC_ORIGIN || process.env.RENDER_EXTERNAL_URL ||
  'http://127.0.0.1:' + (process.env.PORT || 8080)).replace(/\/+$/, '');
const catalogDir = dir + '/catalogos';
const maxImportBytes = 100 * 1024 * 1024;
const maxImportItems = 249999;
mkdirSync(catalogDir,{recursive:true,mode:0o700});
const catalogStats = db.servers.map(() => ({active:0,delivered:0,failed:0,checked:0}));
const catalogEvents = [];
const trialRef = code => digest(code).toString('hex').slice(0,32);
const filePath = id => catalogDir + '/' + id + '.m3u';
function catalogSignature(key) {
  return createHmac('sha256',sessionKey).update('catalog:' + key).digest('hex');
}
function event(index,type,message) {
  catalogEvents.unshift({at:Date.now(),server:index+1,type,message});
  if (catalogEvents.length>40) catalogEvents.pop();
}
function replaceServer(index,server) {
  const previous = db.servers[index];
  const next = {...db,servers:db.servers.slice()};
  next.servers[index] = server;
  save(next);
  if (previous.mode === 'managed' && previous.fileId !== server.fileId) {
    try { unlinkSync(filePath(previous.fileId)); }
    catch (error) { if (error.code !== 'ENOENT') event(index,'aviso','Não foi possível limpar o arquivo anterior.'); }
  }
}
async function importCatalog(req,res,index) {
  if (Number(req.headers['content-length']) > maxImportBytes)
    return send(res,413,{error:'O arquivo ultrapassa 100 MiB.'});
  const fileId = randomBytes(16).toString('hex');
  const target = filePath(fileId);
  const name = clean(decodeURIComponent(req.headers['x-tk-server-name'] || '')) || db.servers[index].name;
  const input = await open(target,'wx',0o600);
  const decoder = new StringDecoder('utf8');
  let pending = '', bytes = 0, entries = 0, header = false, complete = false;
  function inspect(raw) {
    const line = raw.trim();
    if (!line) return;
    if (!header) {
      if (!/^#EXTM3U\b/.test(line)) throw Error('O arquivo deve começar com #EXTM3U.');
      header = true;
      return;
    }
    if (line.startsWith('#EXT-X-STREAM-INF:') || line.startsWith('#EXT-X-TARGETDURATION:'))
      throw Error('Para um stream HLS direto, configure a URL em Servidores IPTV.');
    if (line.startsWith('#')) return;
    if (!/^https?:\/\//i.test(line)) throw Error('Use um arquivo M3U com endereços HTTP ou HTTPS completos.');
    if (++entries > maxImportItems) throw Error('A lista excede 249.999 itens.');
  }
  try {
    try {
      for await (const chunk of req.iterator({destroyOnReturn:false})) {
        bytes += chunk.length;
        if (bytes > maxImportBytes) throw Error('O arquivo ultrapassa 100 MiB.');
        let offset = 0;
        while (offset < chunk.length) {
          const {bytesWritten} = await input.write(chunk,offset,chunk.length-offset);
          if (!bytesWritten) throw Error('Gravação incompleta.');
          offset += bytesWritten;
        }
        pending += decoder.write(chunk);
        const lines = pending.split('\n');
        pending = lines.pop();
        for (const line of lines) inspect(line);
        if (pending.length > 1_000_000) throw Error('A lista contém uma linha longa demais.');
      }
      inspect(pending + decoder.end());
      if (!entries) throw Error('Nenhum item válido foi encontrado.');
      await input.sync();
    } finally {
      await input.close();
    }
    const server = {name,mode:'managed',fileId,entries,bytes,importedAt:Date.now()};
    replaceServer(index,server);
    complete = true;
    event(index,'importação',entries.toLocaleString('pt-BR') + ' itens importados.');
    return send(res,201,{ok:true,entries,bytes});
  } catch (error) {
    event(index,'erro','A importação não foi concluída.');
    req.resume();
    throw error;
  } finally {
    if (!complete) {
      try { unlinkSync(target); } catch {}
    }
  }
}
async function deliverCatalog(req,res,path) {
  const match = /^\/api\/catalog\/([a-f0-9]{32})\.([a-f0-9]{32})\.([a-f0-9]{64})$/.exec(path);
  if (!match || !equal(match[3],catalogSignature(match[1]+'.'+match[2])))
    return send(res,403,{error:'Lista protegida.'});
  const trial = db.trials.find(item => trialRef(item.code) === match[1]);
  if (!trial || trial.revoked || trial.expires <= Date.now())
    return send(res,403,{error:'Acesso vencido ou revogado.'});
  const index = trial.server;
  const server = db.servers[index];
  const stats = catalogStats[index];
  if (server.mode !== 'managed' || server.fileId !== match[2])
    return send(res,409,{error:'A lista mudou. Atualize o catálogo.'});
  let fd;
  try { fd = openSync(filePath(server.fileId),'r'); }
  catch {
    stats.failed++;
    event(index,'erro','Arquivo indisponível no armazenamento.');
    return send(res,503,{error:'Arquivo da lista indisponível.'});
  }
  stats.active++;
  try {
    res.writeHead(200,{
      'Content-Type':'application/x-mpegURL; charset=utf-8','Content-Length':server.bytes,
      'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer'
    });
    await pipeline(createReadStream(filePath(server.fileId),{fd}),res);
    stats.delivered++;
    event(index,'entrega','Lista enviada ao aplicativo.');
  } catch {
    stats.failed++;
    event(index,'erro','Transferência interrompida.');
  } finally {
    stats.active--;
  }
}
const flat = existsSync(root + 'admin.html');
const files = new Map([
  ['/', [flat ? 'index.html' : 'public/index.html', 'text/html']],
  ['/marca.jpg', [flat ? 'marca.jpg' : 'public/marca.jpg', 'image/jpeg']],
  ['/tema.css', [flat ? 'tema.css' : 'public/tema.css', 'text/css']],
  ['/admin', [flat ? 'admin.html' : 'admin/index.html', 'text/html']],
  ['/admin.js', [flat ? 'admin.js' : 'admin/admin.js', 'text/javascript']],
  ['/admin.css', [flat ? 'admin.css' : 'admin/admin.css', 'text/css']]
]);
const sessionSeconds = 8 * 60 * 60;
const sessionKey = createHmac('sha256', password).update('TK Play TV admin session v1').digest();
const sign = value => createHmac('sha256', sessionKey).update(value).digest('hex');
const equal = (a,b) => timingSafeEqual(digest(a),digest(b));
const secureCookie = process.env.RENDER === 'true' || process.env.NODE_ENV === 'production' ? '; Secure' : '';
function authorized(req) {
  const expected = 'Basic ' + Buffer.from('admin:' + password).toString('base64');
  if (equal(req.headers.authorization || '', expected)) return true;
  const match = (req.headers.cookie || '').match(/(?:^|; *)tk_admin=(\d{13}\.[a-f0-9]{32})\.([a-f0-9]{64})(?:;|$)/);
  return !!match && Number(match[1].split('.')[0]) > Date.now() && equal(match[2],sign(match[1]));
}
function loginPage(res, failed = false) {
  res.writeHead(failed ? 401 : 200,{
    'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store',
    'X-Content-Type-Options':'nosniff',
    'Content-Security-Policy':"default-src 'self'; frame-ancestors 'none'; form-action 'self'; base-uri 'none'"
  });
  res.end(`<!doctype html><html lang="pt-BR"><meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>Entrar · TK Play TV</title><link rel="stylesheet" href="/tema.css">
  <body><header><a href="/"><img src="/marca.jpg" alt=""><b>TK Play TV</b></a></header>
  <main class="admin"><article><h1>Entrar no painel</h1>
  ${failed ? '<p role="alert">Usuário ou senha inválidos.</p>' : ''}
  <form method="post" action="/admin/login">
  <label>Usuário<input name="username" autocomplete="username" autocapitalize="none" spellcheck="false" value="admin" required></label>
  <label>Senha<input name="password" type="password" autocomplete="current-password" required></label>
  <button>Entrar</button></form></article></main></body></html>`);
}
async function login(req,res) {
  if (req.headers['sec-fetch-site'] === 'cross-site' ||
      !req.headers['content-type']?.startsWith('application/x-www-form-urlencoded')) {
    return send(res,403,{error:'Abra o formulário em /admin.'});
  }
  let raw = '';
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 8192) return send(res,413,{error:'Formulário acima do limite.'});
  }
  const form = new URLSearchParams(raw);
  const validPassword = equal(form.get('password') || '',password);
  const username = (form.get('username') || '').trim().toLowerCase();
  if (username !== 'admin' || !validPassword) return loginPage(res,true);
  const token = (Date.now()+sessionSeconds*1000) + '.' + randomBytes(16).toString('hex');
  res.writeHead(303,{'Location':'/admin','Cache-Control':'no-store',
    'Set-Cookie':`tk_admin=${token}.${sign(token)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${sessionSeconds}${secureCookie}`});
  res.end();
}
http.createServer(async (req,res) => {
  const path = req.url.split('?')[0];
  try {
    if (path === '/admin/' && req.method === 'GET') {
      res.writeHead(308,{'Location':'/admin'});
      return res.end();
    }
    if (path === '/admin/login' && req.method === 'POST') return await login(req,res);
    const admin = ['/admin','/admin.js','/admin.css'].includes(path) || path.startsWith('/api/admin');
    if (admin) {
      if (!authorized(req)) {
        if (req.method === 'GET' && path === '/admin') return loginPage(res);
        return send(res,401,{error:'Faça login.'});
      }
      if (req.method === 'PUT' && /^\/api\/admin\/catalog\/[12]$/.test(path)) {
        if (req.headers['content-type'] !== 'application/octet-stream')
          return send(res,415,{error:'Envie um arquivo M3U.'});
        return await importCatalog(req,res,Number(path.at(-1))-1);
      }
      if (req.method !== 'GET' && !(req.headers['content-type'] || '').startsWith('application/json'))
        return send(res,415,{error:'Envie JSON.'});
    }
    if (req.method === 'GET' && files.has(path)) {
      const [file, type] = files.get(path);
      res.writeHead(200,{'Content-Type': type + (type.startsWith('text/') ? '; charset=utf-8' : ''), 'X-Content-Type-Options':'nosniff','Cache-Control':admin?'no-store':'public, max-age=300'});
      return res.end(readFileSync(root + file));
    }
    if (req.method === 'GET' && path === '/api/admin/state') return send(res,200,db);
    if (req.method === 'GET' && path === '/api/admin/diagnostics') {
      const now = Date.now();
      const servers = db.servers.map((server,index)=>({
        name:server.name,mode:server.mode || '',entries:server.entries || 0,bytes:server.bytes || 0,
        importedAt:server.importedAt || null,available:server.mode === 'managed' && existsSync(filePath(server.fileId)),
        accesses:db.trials.filter(trial=>trial.server===index && !trial.revoked && trial.expires>now).length,
        ...catalogStats[index]
      }));
      return send(res,200,{now,servers,events:catalogEvents});
    }
    if (req.method === 'GET' && path.startsWith('/api/catalog/')) return await deliverCatalog(req,res,path);
    if (req.method === 'PUT' && /^\/api\/admin\/server\/[12]$/.test(path)) {
      const index = Number(path.at(-1)) - 1;
      const input = await body(req);
      const server = { name:clean(input.name) || 'Servidor ' + (index+1), mode:input.mode };
      if (input.mode === 'xtream') {
        const base = url(input.base);
        if (base.search || base.hash) throw Error('Informe a URL base sem parâmetros.');
        Object.assign(server,{base:base.href,user:clean(input.user),password:clean(input.password)});
        if (!server.user || !server.password) throw Error('Preencha usuário e senha do IPTV.');
      } else if (input.mode === 'url') {
        server.url = url(input.url).href;
      } else if (input.mode === 'text') {
        server.m3u = String(input.m3u || '').trim();
        if (!/^#EXTM3U\b/.test(server.m3u)) throw Error('A lista deve começar com #EXTM3U.');
        server.base = input.base ? url(input.base).href : '';
      } else throw Error('Selecione o tipo de lista.');
      replaceServer(index,server);
      event(index,'configuração','Fonte do servidor atualizada.');
      return send(res,200,{ok:true});
    }
    if (req.method === 'POST' && path === '/api/admin/trial') {
      const input = await body(req);
      const server = Number(input.server);
      const hours = Number(input.hours);
      const name = clean(input.name), contact = clean(input.contact);
      if (![0,1].includes(server) || !db.servers[server].mode) throw Error('Configure e selecione um servidor.');
      if (!name || !contact || !Number.isFinite(hours) || hours < 1/60 || hours > 8760) throw Error('Preencha nome, contato e validade entre 1 minuto e 365 dias.');
      const created = Date.now();
      const trial = {code:randomBytes(12).toString('hex').toUpperCase(),name,contact,server,created,expires:created+Math.round(hours*3600000),revoked:false};
      save({...db,trials:[trial,...db.trials]});
      return send(res,201,trial);
    }
    if (req.method === 'PUT' && /^\/api\/admin\/trial\/[A-F0-9]{24}$/.test(path)) {
      const input = await body(req);
      const next = structuredClone(db);
      const trial = next.trials.find(x => x.code === path.split('/').at(-1));
      if (!trial) return send(res,404,{error:'Código desconhecido.'});
      if (input.revoke === true) trial.revoked = true;
      else {
        const server = Number(input.server);
        if (![0,1].includes(server) || !db.servers[server].mode) throw Error('Servidor indisponível.');
        trial.server = server;
        if (input.hours !== undefined) {
          const hours = Number(input.hours);
          if (!Number.isFinite(hours) || hours < 1/60 || hours > 8760) throw Error('Validade fora do intervalo.');
          trial.expires = Date.now() + Math.round(hours*3600000);
          trial.revoked = false;
        }
      }
      save(next);
      return send(res,200,trial);
    }
    if (req.method === 'POST' && path === '/api/trial/device') return await automaticTrial(req,res);
    if (req.method === 'POST' && path === '/api/access') {
      const input = await body(req);
      const trial = db.trials.find(x => x.code === clean(input.code,24).toUpperCase());
      if (!trial) return send(res,404,{status:'invalid',error:'Código inválido.'});
      const now = Date.now();
      const details = { expires:trial.expires,created:trial.created,now,name:trial.name };
      if (trial.revoked || trial.expires <= now) return send(res,403,{...details,status:'expired'});
      const server = db.servers[trial.server];
      catalogStats[trial.server].checked++;
      return send(res,200,{...details,status:'active',server:server.name,playlist:playlist(server,trial)});
    }
    send(res,404,{error:'Página não encontrada.'});
  } catch (error) {
    if (!res.headersSent) send(res,400,{error:error instanceof SyntaxError ? 'JSON inválido.' : error.message});
    else res.end();
  }
}).listen(Number(process.env.PORT || 8080),process.env.TK_BIND || (process.env.RENDER === 'true' ? '0.0.0.0' : '127.0.0.1'));
