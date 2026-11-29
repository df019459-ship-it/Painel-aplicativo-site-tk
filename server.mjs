import http from 'node:http';
import { timingSafeEqual, randomBytes, createHash, createHmac } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync, renameSync, mkdirSync } from 'node:fs';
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
const verifyAccount = process.env.TWILIO_ACCOUNT_SID || '';
const verifyToken = process.env.TWILIO_AUTH_TOKEN || '';
const verifyService = process.env.TWILIO_VERIFY_SERVICE_SID || '';
const automaticServer = Number(process.env.TK_TRIAL_SERVER || 1) - 1;
const automaticMinutes = Number(process.env.TK_TRIAL_MINUTES || 120);
const smsAttempts = new Map();
const checkAttempts = new Map();
let smsWindow = {until:0,count:0};

function trialReady() {
  return /^AC[a-f0-9]{32}$/i.test(verifyAccount) && verifyToken &&
    /^VA[a-f0-9]{32}$/i.test(verifyService) &&
    [0,1].includes(automaticServer) && db.servers[automaticServer].mode &&
    Number.isInteger(automaticMinutes) && automaticMinutes >= 1 && automaticMinutes <= 1440;
}
function brazilianPhone(value) {
  const raw = String(value || '');
  if (!/^\+?[\d() .-]{10,25}$/.test(raw)) return '';
  const digits = raw.replace(/\D/g,'');
  const national = digits.length === 13 && digits.startsWith('55') ? digits.slice(2) : digits;
  return /^[1-9]\d9\d{8}$/.test(national) ? '+55' + national : '';
}
function consume(store, key, limit, ms) {
  const now = Date.now();
  for (const [previous,entry] of store) if (entry.until <= now) store.delete(previous);
  const entry = store.get(key) || {until:now+ms,count:0};
  if (entry.count >= limit || (!store.has(key) && store.size >= 5000)) return false;
  entry.count++;
  store.set(key,entry);
  return true;
}
async function verifySms(resource, fields) {
  const target = new URL('https://verify.twilio.com/v2/Services/' + verifyService + '/' + resource);
  const result = await fetch(target,{
    method:'POST',redirect:'error',signal:AbortSignal.timeout(10000),
    headers:{Authorization:'Basic ' + Buffer.from(verifyAccount+':'+verifyToken).toString('base64')},
    body:new URLSearchParams(fields)
  });
  return {ok:result.ok,status:result.status,data:await result.json()};
}
async function automaticTrial(req,res,path) {
  if (!trialReady()) return send(res,503,{error:'Teste automático indisponível. Fale com a equipe TK Play TV.'});
  const input = await body(req);
  const phone = brazilianPhone(input.phone);
  if (!phone) return send(res,400,{error:'Informe um celular brasileiro com DDD.'});
  try {
    if (path === '/api/trial/start') {
      const now = Date.now();
      if (smsWindow.until <= now) smsWindow = {until:now+3600000,count:0};
      if (smsWindow.count >= 30 || !consume(smsAttempts,phone,3,3600000))
        return send(res,429,{error:'Limite temporário de SMS. Tente mais tarde.'});
      smsWindow.count++;
      const result = await verifySms('Verifications',{To:phone,Channel:'sms'});
      if (!result.ok) return send(res,503,{error:'Não foi possível enviar o SMS. Confira o número ou tente mais tarde.'});
      return send(res,200,{ok:true});
    }
    const code = String(input.code || '');
    if (!/^\d{4,10}$/.test(code)) return send(res,400,{error:'Digite o código recebido por SMS.'});
    if (!consume(checkAttempts,phone,10,900000))
      return send(res,429,{error:'Limite de tentativas. Aguarde e peça outro SMS.'});
    const result = await verifySms('VerificationCheck',{To:phone,Code:code});
    if (!result.ok && ![400,404,429].includes(result.status))
      return send(res,503,{error:'Não foi possível verificar o SMS agora. Tente novamente.'});
    if (!result.ok || result.data.status !== 'approved' || result.data.to !== phone)
      return send(res,403,{error:'Código incorreto ou vencido. Confira o SMS ou peça outro.'});
    // Check and save without an await between them so concurrent verifications cannot mint two trials.
    const existing = db.trials.find(trial => trial.verifiedTrialPhone === phone);
    if (existing) return send(res,200,{code:existing.code});
    const created = Date.now();
    const trial = {code:randomBytes(12).toString('hex').toUpperCase(),name:'Teste automático',
      contact:phone,verifiedTrialPhone:phone,server:automaticServer,created,
      expires:created+automaticMinutes*60000,revoked:false};
    save({...db,trials:[trial,...db.trials]});
    return send(res,201,{code:trial.code});
  } catch {
    return send(res,503,{error:'Não foi possível concluir a verificação. Tente novamente.'});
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
    if (req.method === 'POST' && ['/api/trial/start','/api/trial/confirm'].includes(path))
      return await automaticTrial(req,res,path);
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
