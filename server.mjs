import http from 'node:http';
import { timingSafeEqual, randomBytes, createHash } from 'node:crypto';
import { readFileSync, writeFileSync, renameSync, mkdirSync } from 'node:fs';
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
function playlist(server) {
  if (server.mode === 'text') return { text:server.m3u, base:server.base };
  if (server.mode === 'url') return { url:server.url };
  const endpoint = new URL(server.base.replace(/\/+$/, '') + '/get.php');
  endpoint.search = new URLSearchParams({username:server.user,password:server.password,type:'m3u_plus',output:'m3u8'}).toString();
  return {url:endpoint.href};
}
const files = new Map([
  ['/', ['index.html','text/html']], ['/marca.jpg',['marca.jpg','image/jpeg']],
  ['/tema.css',['tema.css','text/css']], ['/admin',['admin.html','text/html']],
  ['/admin.js',['admin.js','text/javascript']], ['/admin.css',['admin.css','text/css']]
]);
http.createServer(async (req,res) => {
  const path = req.url.split('?')[0];
  try {
    const admin = ['/admin','/admin.js','/admin.css'].includes(path) || path.startsWith('/api/admin');
    if (admin) {
      const expected = 'Basic ' + Buffer.from('admin:' + password).toString('base64');
      if (!timingSafeEqual(digest(req.headers.authorization || ''), digest(expected)))
        return send(res,401,{error:'Faça login.'},{'WWW-Authenticate':'Basic realm="TK Play TV"'});
      if (req.method !== 'GET' && !(req.headers['content-type'] || '').startsWith('application/json'))
        return send(res,415,{error:'Envie JSON.'});
    }
    if (req.method === 'GET' && files.has(path)) {
      const [file, type] = files.get(path);
      res.writeHead(200,{'Content-Type': type + (type.startsWith('text/') ? '; charset=utf-8' : ''), 'X-Content-Type-Options':'nosniff','Cache-Control':admin?'no-store':'public, max-age=300'});
      return res.end(readFileSync(root + file));
    }
    if (req.method === 'GET' && path === '/api/admin/state') return send(res,200,db);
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
      const next = structuredClone(db);
      next.servers[index] = server;
      save(next);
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
    if (req.method === 'POST' && path === '/api/access') {
      const input = await body(req);
      const trial = db.trials.find(x => x.code === clean(input.code,24).toUpperCase());
      if (!trial) return send(res,404,{status:'invalid',error:'Código inválido.'});
      const now = Date.now();
      const details = { expires:trial.expires,created:trial.created,now,name:trial.name };
      if (trial.revoked || trial.expires <= now) return send(res,403,{...details,status:'expired'});
      const server = db.servers[trial.server];
      return send(res,200,{...details,status:'active',server:server.name,playlist:playlist(server)});
    }
    send(res,404,{error:'Página não encontrada.'});
  } catch (error) {
    if (!res.headersSent) send(res,400,{error:error instanceof SyntaxError ? 'JSON inválido.' : error.message});
    else res.end();
  }
}).listen(Number(process.env.PORT || 8080),process.env.TK_BIND || (process.env.RENDER === 'true' ? '0.0.0.0' : '127.0.0.1'));
