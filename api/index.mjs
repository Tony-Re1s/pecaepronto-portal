// API do Portal Peça & Pronto (Neon Function "portal").
// Somente leitura nesta fase: nada é enviado ao Mercado Livre por aqui.
import crypto from 'node:crypto';
import https from 'node:https';
import tls from 'node:tls';

const DB = process.env.DATABASE_URL;
const ORIGENS = [/^https:\/\/([a-z0-9-]+\.)?pecaepronto-portal\.pages\.dev$/, /^https:\/\/(www\.)?lojapecaepronto\.com\.br$/, /^http:\/\/localhost(:\d+)?$/];

async function q(query, params = []) {
  const host = new URL(DB.replace(/^postgres(ql)?:/, 'https:')).hostname;
  const r = await fetch(`https://${host}/sql`, {
    method: 'POST',
    headers: { 'Neon-Connection-String': DB, 'content-type': 'application/json' },
    body: JSON.stringify({ query, params }),
  });
  const j = await r.json();
  if (!r.ok) throw new Error(j.message || 'erro sql');
  return j.rows;
}
const cfg = async (k) => (await q('select valor from app_config where chave=$1', [k]))[0]?.valor;

// ---------- sessão ----------
const b64u = (b) => Buffer.from(b).toString('base64url');
let SK = null; // chave de sessão: gerada no banco (app_config.portal_session_key), nunca no código
const chaveSessao = async () => (SK = SK || (await cfg('portal_session_key')));
async function assinar(obj) {
  const SESSION_KEY = await chaveSessao();
  const p = b64u(JSON.stringify(obj));
  return `${p}.${crypto.createHmac('sha256', SESSION_KEY).update(p).digest('base64url')}`;
}
async function lerSessao(tok) {
  if (!tok) return null;
  const SESSION_KEY = await chaveSessao();
  const [p, s] = tok.split('.');
  if (!p || !s) return null;
  const ok = crypto.createHmac('sha256', SESSION_KEY).update(p).digest('base64url');
  if (ok.length !== s.length || !crypto.timingSafeEqual(Buffer.from(ok), Buffer.from(s))) return null;
  const o = JSON.parse(Buffer.from(p, 'base64url').toString());
  return o.exp > Date.now() ? o : null;
}

// ---------- Google ID token ----------
let JWKS = null, JWKS_EM = 0;
async function chaveGoogle(kid) {
  if (!JWKS || Date.now() - JWKS_EM > 3600e3) {
    JWKS = (await (await fetch('https://www.googleapis.com/oauth2/v3/certs')).json()).keys;
    JWKS_EM = Date.now();
  }
  const k = JWKS.find((x) => x.kid === kid);
  return k && crypto.createPublicKey({ key: k, format: 'jwk' });
}
async function verificarGoogle(idToken) {
  const [h, p, s] = idToken.split('.');
  const head = JSON.parse(Buffer.from(h, 'base64url'));
  const body = JSON.parse(Buffer.from(p, 'base64url'));
  const key = await chaveGoogle(head.kid);
  if (!key || head.alg !== 'RS256') throw new Error('chave');
  const ok = crypto.verify('RSA-SHA256', Buffer.from(`${h}.${p}`), key, Buffer.from(s, 'base64url'));
  const cid = await cfg('google_client_id');
  if (!ok || body.aud !== cid || !['accounts.google.com', 'https://accounts.google.com'].includes(body.iss)
      || body.exp * 1000 < Date.now() || !body.email_verified) throw new Error('token');
  return body;
}

// ---------- helpers ----------
function cors(req) {
  const o = req.headers.get('origin') || '';
  return ORIGENS.some((r) => r.test(o))
    ? { 'access-control-allow-origin': o, 'access-control-allow-headers': 'authorization, content-type', 'access-control-allow-methods': 'GET, POST, OPTIONS', vary: 'origin' }
    : {};
}
const json = (req, data, status = 200) => Response.json(data, { status, headers: cors(req) });

async function lojasDo(uid) {
  return q(`select l.ml_user_id::text id, l.apelido, l.escrita_ativa, a.papel
            from acessos a join lojas l on l.ml_user_id=a.ml_user_id where a.usuario_id=$1 order by l.apelido`, [uid]);
}

// ---------- certificado A1 (cifrado AES-256-GCM; chave gerada no banco, nunca exibida) ----------
async function cifrar(buf) {
  const k = Buffer.from(await cfg('cert_cifra_key'), 'hex');
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', k, iv);
  const enc = Buffer.concat([c.update(buf), c.final()]);
  return [iv, c.getAuthTag(), enc].map((b) => b.toString('base64')).join('.');
}
async function decifrar(txt) {
  const k = Buffer.from(await cfg('cert_cifra_key'), 'hex');
  const [iv, tag, enc] = txt.split('.').map((x) => Buffer.from(x, 'base64'));
  const d = crypto.createDecipheriv('aes-256-gcm', k, iv); d.setAuthTag(tag);
  return Buffer.concat([d.update(enc), d.final()]);
}
const SEFAZ_SP = { 2: 'https://homologacao.nfe.fazenda.sp.gov.br/ws/nfestatusservico4.asmx', 1: 'https://nfe.fazenda.sp.gov.br/ws/nfestatusservico4.asmx' };
function soap(url, xml, cred, action) {
  return new Promise((ok, falha) => {
    const u = new URL(url);
    const r = https.request({ host: u.host, path: u.pathname, method: 'POST', key: cred.key, cert: cred.cert, ca: cred.ca, timeout: 20000,
      headers: { 'content-type': `application/soap+xml; charset=utf-8; action="${action}"` } }, (res) => {
      let b = ''; res.on('data', (c) => (b += c)); res.on('end', () => ok({ status: res.statusCode, corpo: b }));
    });
    r.on('timeout', () => r.destroy(new Error('timeout'))); r.on('error', falha); r.end(xml);
  });
}
async function certDaLoja(uid, loja) {
  const l = (await lojasDo(uid)).find((x) => x.id === String(loja));
  const [me] = await q('select admin_sistema from usuarios where id=$1', [uid]);
  if (!l || !(l.papel === 'dono' || me?.admin_sistema)) return null;
  const [c] = await q('select chave_cifrada, cadeia_pem from certificados where ml_user_id=$1 and ativo order by id desc limit 1', [l.id]);
  if (!c) return 'sem';
  if (!c.chave_cifrada) return 'reenviar';
  const icp = (await cfg('sefaz_ca_pem')) || '';
  return { key: (await decifrar(c.chave_cifrada)).toString('utf8'), cert: c.cadeia_pem, ca: icp ? [...tls.rootCertificates, icp] : undefined };
}

// ---------- rotas ----------
const ROTAS = {
  async 'GET /api/config'() {
    return { google_client_id: (await cfg('google_client_id')) || null };
  },
  async 'GET /api/me'(u) {
    const [me] = await q('select id, email, nome, admin_sistema from usuarios where id=$1', [u.uid]);
    return { ...me, lojas: await lojasDo(u.uid) };
  },
  async 'GET /api/painel'(u, url) {
    const lojas = await lojasDo(u.uid);
    const ids = lojas.map((l) => l.id);
    const [et] = await q(`select count(*) filter (where status in ('confirmada','corrigida'))::int gravadas,
        count(*) filter (where status='lida')::int a_conferir, count(*) filter (where status in ('corrigir','erro'))::int problema,
        count(distinct codigo) filter (where status in ('confirmada','corrigida'))::int codigos from etiquetas`);
    const [cat] = await q('select count(*)::int codigos, coalesce(sum(qtd_anuncios),0)::int anuncios from catalogo_anunciado');
    const [fila] = await q(`select count(*) filter (where status='pendente')::int pendentes, count(*) filter (where status='bloqueado')::int bloqueados,
        count(*) filter (where status='erro')::int erros, count(*) filter (where concluido_em > now()-interval '1 hour')::int ultima_hora
        from ml_jobs where ml_user_id = any($1::bigint[])`, [ids]);
    const [ev] = await q(`select count(*)::int hoje, max(recebido_em) ultimo from ml_eventos where user_id = any($1::bigint[]) and recebido_em > now()-interval '1 day'`, [ids]);
    const [trava] = await q(`select valor from app_config where chave='fila_escrita_ativa'`);
    return { lojas, etiquetas: et, catalogo: cat, fila, eventos: ev, escrita_global: trava?.valor === 'sim' };
  },
  async 'GET /api/etiquetas'() {
    return q(`select id, recebido_em, enviado_por, codigo, ean, texto_original, tipo, montadora, veiculos, ano_ini, ano_fim, portas,
              comprimento_m, perfil, linha, confianca, status from etiquetas order by recebido_em desc limit 200`);
  },
  async 'GET /api/fila'(u) {
    const ids = (await lojasDo(u.uid)).map((l) => l.id);
    return q(`select id, criado_em, tipo, referencia, metodo, status, tentativas, http_status, concluido_em
              from ml_jobs where ml_user_id = any($1::bigint[]) order by id desc limit 100`, [ids]);
  },
  async 'GET /api/historico'(u) {
    const ids = (await lojasDo(u.uid)).map((l) => l.id);
    return q(`select id, em, origem, metodo, caminho, http_status, desfeito_em
              from auditoria where ml_user_id = any($1::bigint[]) order by id desc limit 100`, [ids]);
  },
  async 'GET /api/certificado'(u) {
    const ids = (await lojasDo(u.uid)).map((l) => l.id);
    return q(`select c.id, c.ml_user_id::text loja, c.nome_arquivo, c.titular, c.cnpj, c.valido_de, c.valido_ate, c.enviado_em, c.ativo, us.nome enviado_por
              from certificados c left join usuarios us on us.id=c.enviado_por where c.ml_user_id = any($1::bigint[]) order by c.id desc limit 20`, [ids]);
  },
  async 'POST /api/certificado'(u, url, req) {
    const b = await req.json();
    const loja = (await lojasDo(u.uid)).find((l) => l.id === String(b.loja));
    const [me] = await q('select admin_sistema from usuarios where id=$1', [u.uid]);
    if (!loja || !(loja.papel === 'dono' || me?.admin_sistema)) return { erro: 'Só o dono da loja pode enviar o certificado.' };
    const der = Buffer.from(String(b.pfx_b64 || ''), 'base64');
    if (!der.length || der.length > 60000) return { erro: 'Arquivo inválido (envie o .pfx ou .p12 do certificado A1).' };
    if (!b.senha) return { erro: 'Informe a senha do certificado.' };
    // metadados lidos no navegador (que já conferiu a senha); a assinatura da NF-e revalida no uso
    const cnpj = String(b.cnpj || '').replace(/\D/g, '').slice(0, 14) || null;
    const info = { titular: String(b.titular || '').slice(0, 200), cnpj, de: b.valido_de ? new Date(b.valido_de) : null, ate: b.valido_ate ? new Date(b.valido_ate) : null };
    if (info.ate && info.ate < new Date()) return { erro: 'Este certificado está vencido.' };
    const kp = String(b.key_pem || ''), cp = String(b.cert_pem || '');
    if (!/BEGIN (RSA )?PRIVATE KEY/.test(kp) || !/BEGIN CERTIFICATE/.test(cp) || kp.length > 10000 || cp.length > 30000) return { erro: 'Não consegui ler a chave do certificado. Atualize a página e tente de novo.' };
    try { crypto.createPrivateKey(kp); } catch { return { erro: 'Chave do certificado inválida.' }; }
    const pfx = await cifrar(der), senha = await cifrar(Buffer.from(String(b.senha), 'utf8')), chave = await cifrar(Buffer.from(kp, 'utf8'));
    await q('update certificados set ativo=false where ml_user_id=$1 and ativo', [loja.id]);
    await q(`insert into certificados(ml_user_id, nome_arquivo, titular, cnpj, valido_de, valido_ate, pfx_cifrado, senha_cifrada, enviado_por, chave_cifrada, cadeia_pem)
             values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`, [loja.id, String(b.nome_arquivo || '').slice(0, 120), info.titular, info.cnpj, info.de, info.ate, pfx, senha, u.uid, chave, cp]);
    return { ok: true, titular: info.titular, cnpj: info.cnpj, valido_ate: info.ate };
  },
  async 'GET /api/sefaz/status'(u, url) {
    const amb = url.searchParams.get('amb') === '1' ? 1 : 2;
    const c = await certDaLoja(u.uid, url.searchParams.get('loja'));
    if (!c) return { erro: 'Só o dono da loja.' };
    if (c === 'sem') return { erro: 'Nenhum certificado enviado para esta loja.' };
    if (c === 'reenviar') return { erro: 'Envie o certificado de novo (formato atualizado).' };
    const corpo = `<consStatServ xmlns="http://www.portalfiscal.inf.br/nfe" versao="4.00"><tpAmb>${amb}</tpAmb><cUF>35</cUF><xServ>STATUS</xServ></consStatServ>`;
    const xml = `<?xml version="1.0" encoding="utf-8"?><soap12:Envelope xmlns:soap12="http://www.w3.org/2003/05/soap-envelope"><soap12:Body><nfeDadosMsg xmlns="http://www.portalfiscal.inf.br/nfe/wsdl/NFeStatusServico4">${corpo}</nfeDadosMsg></soap12:Body></soap12:Envelope>`;
    const t0 = Date.now();
    try {
      const r = await soap(SEFAZ_SP[amb], xml, c, 'http://www.portalfiscal.inf.br/nfe/wsdl/NFeStatusServico4/nfeStatusServicoNF');
      const tag = (n) => (r.corpo.match(new RegExp(`<${n}>([^<]*)</${n}>`)) || [])[1] || null;
      return { ambiente: amb === 2 ? 'homologação' : 'produção', http: r.status, cStat: tag('cStat'), xMotivo: tag('xMotivo'), dhRecbto: tag('dhRecbto'), tMed: tag('tMed'), ms: Date.now() - t0,
        trecho: tag('cStat') ? null : r.corpo.slice(0, 300) };
    } catch (e) { return { erro: 'conexão', detalhe: String(e.code || e.message).slice(0, 200), ms: Date.now() - t0 }; }
  },
  async 'GET /api/sefaz/cadeia'(u, url) {
    const [me] = await q('select admin_sistema from usuarios where id=$1', [u.uid]);
    if (!me?.admin_sistema) return { erro: 'só admin' };
    const host = url.searchParams.get('amb') === '1' ? 'nfe.fazenda.sp.gov.br' : 'homologacao.nfe.fazenda.sp.gov.br';
    return new Promise((ok) => {
      const so = tls.connect({ host, port: 443, servername: host, rejectUnauthorized: false, timeout: 15000 }, () => {
        const out = []; let c = so.getPeerCertificate(true); const vistos = new Set();
        while (c && c.raw && !vistos.has(c.fingerprint256)) {
          vistos.add(c.fingerprint256);
          out.push({ cn: c.subject?.CN, emissor: c.issuer?.CN, ate: c.valid_to, sha256: c.fingerprint256, pem: `-----BEGIN CERTIFICATE-----\n${c.raw.toString('base64').match(/.{1,64}/g).join('\n')}\n-----END CERTIFICATE-----\n` });
          c = c.issuerCertificate;
        }
        so.end(); ok({ host, autorizado: so.authorized, erro_tls: so.authorizationError || null, cadeia: out });
      });
      so.on('error', (e) => ok({ erro: String(e.code || e.message) }));
      so.on('timeout', () => { so.destroy(); ok({ erro: 'timeout' }); });
    });
  },
  async 'POST /api/sefaz/instalar-raiz'(u) {
    // baixa a raiz ICP-Brasil v10 do site oficial do ITI (HTTPS verificado) e só instala se ela assinar a cadeia da SEFAZ-SP
    const [me] = await q('select admin_sistema from usuarios where id=$1', [u.uid]);
    if (!me?.admin_sistema) return { erro: 'só admin' };
    const r = await fetch('https://acraiz.icpbrasil.gov.br/credenciadas/RAIZ/ICP-Brasilv10.crt');
    if (!r.ok) return { erro: 'download ' + r.status };
    const raiz = new crypto.X509Certificate(Buffer.from(await r.arrayBuffer()));
    if (!/CN=Autoridade Certificadora Raiz Brasileira v10/.test(raiz.subject) || !raiz.verify(raiz.publicKey)) return { erro: 'raiz inesperada', subject: raiz.subject };
    const cad = await ROTAS['GET /api/sefaz/cadeia'](u, new URL('http://x/?amb=2'));
    const inter = cad.cadeia?.find((c) => c.emissor === 'Autoridade Certificadora Raiz Brasileira v10');
    if (!inter || !new crypto.X509Certificate(inter.pem).verify(raiz.publicKey)) return { erro: 'raiz não assina a cadeia da SEFAZ' };
    await q(`insert into app_config(chave,valor,atualizado_em) values('sefaz_ca_pem',$1,now()) on conflict (chave) do update set valor=excluded.valor, atualizado_em=now()`, [raiz.toString()]);
    return { ok: true, raiz: raiz.subject.split('\n').find((x) => x.startsWith('CN=')), sha256: raiz.fingerprint256, valida_ate: raiz.validTo };
  },
  async 'GET /api/dominios'(u) {
    const [me] = await q('select admin_sistema from usuarios where id=$1', [u.uid]);
    if (!me?.admin_sistema) return { erro: 'só admin' };
    return q(`select dominio, nosso, principal, registrador, vence_em, (vence_em - current_date) dias_para_vencer, observacao from dominios order by vence_em`);
  },
};

export default {
  async fetch(req) {
    const url = new URL(req.url);
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors(req) });
    try {
      if (url.pathname === '/api/login' && req.method === 'POST') {
        const { credential } = await req.json();
        const g = await verificarGoogle(credential);
        const [u] = await q('select id, nome from usuarios where lower(email)=lower($1)', [g.email]);
        if (!u) return json(req, { erro: 'Este e-mail não tem acesso. Peça um convite ao dono da loja.' }, 403);
        if (!u.nome && g.name) await q('update usuarios set nome=$1 where id=$2', [g.name, u.id]);
        return json(req, { token: await assinar({ uid: u.id, exp: Date.now() + 12 * 3600e3 }), nome: u.nome || g.name });
      }
      const rota = ROTAS[`${req.method} ${url.pathname}`];
      if (!rota) return json(req, { ok: true, servico: 'Portal Peça & Pronto — API' });
      if (url.pathname === '/api/config') return json(req, await rota());
      const sess = await lerSessao((req.headers.get('authorization') || '').replace(/^Bearer /, ''));
      if (!sess) return json(req, { erro: 'login' }, 401);
      return json(req, await rota(sess, url, req));
    } catch (e) {
      console.error(e);
      return json(req, { erro: 'falha' }, 500);
    }
  },
};
