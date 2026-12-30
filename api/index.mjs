// API do Portal Peça & Pronto (Neon Function "portal").
// Somente leitura nesta fase: nada é enviado ao Mercado Livre por aqui.
import crypto from 'node:crypto';
import https from 'node:https';
import tls from 'node:tls';
import zlib from 'node:zlib';

const DB = process.env.DATABASE_URL;
const ORIGENS = [/^https:\/\/([a-z0-9-]+\.)?pecaepronto-portal\.pages\.dev$/, /^https:\/\/(www\.|portal\.)?lojapecaepronto\.com\.br$/, /^http:\/\/localhost(:\d+)?$/];

// marca quando alguma consulta põe (ou devolve) chamada na fila do Mercado Livre; ver acordarFila()
let filaMexida = false;
const MEXE_FILA = /insert\s+into\s+ml_jobs|update\s+ml_jobs\s+set\s+status\s*=\s*'pendente'/i;
async function q(query, params = []) {
  if (MEXE_FILA.test(query)) filaMexida = true;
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

// ---------- segredos ----------
// Chaves e tokens NAO ficam no banco: cada um e uma variavel secreta da funcao no Neon.
// O banco (app_config) so e consultado como ponte enquanto a migracao nao termina;
// assim que a variavel existir, ela manda. Quando todas estiverem no Neon, as linhas
// correspondentes de app_config devem ser apagadas.
const ENV_SEGREDO = {
  admin_key: 'ADMIN_KEY',
  anthropic_api_key: 'ANTHROPIC_API_KEY',
  openai_api_key: 'OPENAI_API_KEY',
  gemini_api_key: 'GEMINI_API_KEY',
  ml_client_id: 'ML_CLIENT_ID',
  ml_client_secret: 'ML_CLIENT_SECRET',
  ml_redirect_uri: 'ML_REDIRECT_URI',
  telegram_bot_token: 'TELEGRAM_BOT_TOKEN',
  telegram_webhook_secret: 'TELEGRAM_WEBHOOK_SECRET',
  google_client_id: 'GOOGLE_CLIENT_ID',
};
const seg = async (k) => process.env[ENV_SEGREDO[k]] || (await cfg(k));


// ---------- sessão ----------
const b64u = (b) => Buffer.from(b).toString('base64url');
// Chave mestra: variável secreta da função (PORTAL_CHAVE_MESTRA), criada pelo dono no console do Neon.
// Não fica no banco nem no código; sem ela, quem tiver só o banco não decifra o certificado nem forja sessão.
const KEK = process.env.PORTAL_CHAVE_MESTRA && process.env.PORTAL_CHAVE_MESTRA.length >= 32
  ? crypto.createHash('sha256').update(process.env.PORTAL_CHAVE_MESTRA).digest() : null;
function fechar(k, buf) {
  const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', k, iv);
  const enc = Buffer.concat([c.update(buf), c.final()]);
  return [iv, c.getAuthTag(), enc].map((b) => b.toString('base64')).join('.');
}
function abrir(k, txt) {
  const [iv, tag, enc] = txt.split('.').map((x) => Buffer.from(x, 'base64'));
  const d = crypto.createDecipheriv('aes-256-gcm', k, iv); d.setAuthTag(tag);
  return Buffer.concat([d.update(enc), d.final()]);
}
let SK = null;
async function chaveSessao() {
  if (SK) return SK;
  if (KEK) {
    SK = crypto.createHmac('sha256', KEK).update('portal-sessao').digest('hex');
    await q("delete from app_config where chave='portal_session_key'");
    return SK;
  }
  return (SK = await cfg('portal_session_key'));
}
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
  const cid = await seg('google_client_id');
  if (!ok || body.aud !== cid || !['accounts.google.com', 'https://accounts.google.com'].includes(body.iss)
      || body.exp * 1000 < Date.now() || !body.email_verified) throw new Error('token');
  return body;
}

// ---------- helpers ----------
function cors(req) {
  const o = req.headers.get('origin') || '';
  return ORIGENS.some((r) => r.test(o))
    ? { 'access-control-allow-origin': o, 'access-control-allow-headers': 'authorization, content-type, x-loja', 'access-control-allow-methods': 'GET, POST, OPTIONS', vary: 'origin' }
    : {};
}
const json = (req, data, status = 200) => Response.json(data, { status, headers: cors(req) });

// loja: filtra pelas lojas escolhidas no topo do portal (cabeçalho X-Loja: uma loja, um grupo ou uma empresa); sem ela, todas as lojas da pessoa.
const lojasArr = (loja) => (loja == null ? null : '{' + [].concat(loja).map((x) => String(x).replace(/\D/g, '') || '0').join(',') + '}');
async function lojasDo(uid, loja = null) {
  return q(`select l.ml_user_id::text id, coalesce(l.apelido, 'Loja ' || l.ml_user_id) apelido, l.escrita_ativa, a.papel, l.empresa_id::text empresa,
              (select e.dados->>'xNome' from empresas e where e.id=l.empresa_id) empresa_nome
            from acessos a join lojas l on l.ml_user_id=a.ml_user_id where a.usuario_id=$1 and ($2::bigint[] is null or l.ml_user_id = any($2::bigint[])) order by l.apelido`, [uid, lojasArr(loja)]);
}
// escopo do topo: '123' (uma loja), 'g:minhas' (dono/sócio), 'g:gerencio' (lojas de outros que a pessoa gerencia), 'e:7' (lojas de uma empresa)
async function escopoLojas(uid, v) {
  if (/^\d{1,20}$/.test(v)) return [v];
  if (!/^(g:(minhas|gerencio)|e:\d{1,20})$/.test(v)) return null;
  const r = await q(`select l.ml_user_id::text id from acessos a join lojas l on l.ml_user_id=a.ml_user_id where a.usuario_id=$1
      and (case when $2='g:minhas' then a.papel in ('dono','socio') when $2='g:gerencio' then a.papel not in ('dono','socio') else l.empresa_id::text = substr($2,3) end)`, [uid, v]);
  return r.length ? r.map((x) => x.id) : ['0'];
}


// ---------- níveis de acesso ----------
// sócio = controle total (igual ao dono); gerente = dia a dia; operador = parte física; leitura = só vê
const EMAIL_NORM = `case when split_part(lower(email),'@',2) in ('gmail.com','googlemail.com') then replace(split_part(lower(email),'@',1),'.','') || '@gmail.com' else lower(email) end`;
function normEmail(e) { e = String(e || '').trim().toLowerCase(); const [l, d] = e.split('@'); return (d === 'gmail.com' || d === 'googlemail.com') ? l.replace(/\./g, '') + '@gmail.com' : e; }
const DONOS = ['dono', 'socio'];
const PAPEIS = ['socio', 'gerente', 'operador', 'leitura'];
const NIVEL_SQL = `case a.papel when 'dono' then 5 when 'socio' then 5 when 'gerente' then 3 when 'operador' then 2 when 'leitura' then 1 else 0 end`;
const ehAdmin = async (uid) => !!(await q('select admin_sistema from usuarios where id=$1', [uid]))[0]?.admin_sistema;
async function nivelLoja(uid, ml) {
  const [r] = await q(`select ${NIVEL_SQL} n from acessos a where a.usuario_id=$1 and a.ml_user_id=$2`, [uid, ml]);
  return r ? Number(r.n) : 0;
}
// nível no estoque: dono do estoque = 5; senão, o maior nível nas lojas que usam esse estoque
async function nivelEstoque(uid, eid) {
  const [r] = await q(`select greatest(case when e.usuario_id=$1 then 5 else 0 end,
      coalesce((select max(${NIVEL_SQL}) from acessos a join lojas l on l.ml_user_id=a.ml_user_id where l.estoque_id=e.id and a.usuario_id=$1),0)) n
      from estoques e where e.id=$2`, [uid, eid]);
  return r ? Number(r.n) : 0;
}
// dois estoques são "ligados" quando o dono de um tem acesso a alguma loja que usa o outro (vale nos dois sentidos)
async function ligados(a, b) {
  const [r] = await q(`select exists(select 1 from estoques ea, estoques eb, acessos x join lojas l on l.ml_user_id=x.ml_user_id
      where ea.id=$1 and eb.id=$2 and ((x.usuario_id=ea.usuario_id and l.estoque_id=eb.id) or (x.usuario_id=eb.usuario_id and l.estoque_id=ea.id))) ok`, [a, b]);
  return r?.ok === true || r?.ok === 't';
}
// estoques que o usuário enxerga (nível >= 1)
async function estoquesDo(uid) {
  return q(`select e.id::text id, e.nome, u.nome dono_nome, u.email dono_email, e.usuario_id=$1 meu, e.usuario_id::text dono_id,
      greatest(case when e.usuario_id=$1 then 5 else 0 end, coalesce((select max(${NIVEL_SQL}) from acessos a join lojas l on l.ml_user_id=a.ml_user_id where l.estoque_id=e.id and a.usuario_id=$1),0)) nivel,
      (select string_agg(coalesce(l.apelido, l.ml_user_id::text), ', ') from lojas l where l.estoque_id=e.id) lojas
      from estoques e join usuarios u on u.id=e.usuario_id
      where e.usuario_id=$1 or exists(select 1 from acessos a join lojas l on l.ml_user_id=a.ml_user_id where l.estoque_id=e.id and a.usuario_id=$1)
      order by (e.usuario_id=$1) desc, e.nome`, [uid]);
}
const numQtd = (v) => { const n = Number(String(v ?? '').replace(',', '.')); return Number.isFinite(n) && Math.abs(n) < 1e7 ? Math.round(n * 1000) / 1000 : null; };
// Campo opcional: em branco quer dizer "não informado". numQtd devolve 0 para string vazia
// (Number('') é 0), então usar numQtd direto num campo opcional transforma "em branco" em zero.
const numOpcional = (v) => (String(v ?? '').trim() === '' ? null : numQtd(v));
const limpaSku = (v) => String(v || '').trim().toUpperCase().slice(0, 60);

// ---------- estoque: lançamento e recálculo ----------
const TIPOS_MOV = ['entrada', 'saida', 'ajuste', 'inventario', 'transferencia'];
const ORIGENS_MOV = ['manual', 'nfe_entrada', 'nfe_saida', 'venda_ml', 'devolucao_cliente', 'devolucao_fornecedor', 'perda', 'uso_interno', 'inventario', 'transferencia'];
async function lancarEstoque(u, b) {
  const eid = String(b.estoque || ''), sku = limpaSku(b.sku), tipo = String(b.tipo || '');
  if ((await nivelEstoque(u.uid, eid)) < 2) return { erro: 'Seu nível não permite mexer neste estoque.' };
  if (!sku) return { erro: 'Informe o SKU / código da peça.' };
  if (!TIPOS_MOV.includes(tipo)) return { erro: 'Tipo inválido.' };
  const qtd = numQtd(b.qtd);
  if (qtd === null || (tipo !== 'inventario' && (qtd === 0 || (tipo !== 'ajuste' && qtd < 0))) || (tipo === 'inventario' && qtd < 0)) return { erro: 'Quantidade inválida.' };
  const custo = b.custo === '' || b.custo == null ? null : numQtd(b.custo);
  if (custo !== null && custo < 0) return { erro: 'Custo inválido.' };
  let origem = String(b.origem || (tipo === 'inventario' ? 'inventario' : tipo === 'transferencia' ? 'transferencia' : 'manual'));
  if (!ORIGENS_MOV.includes(origem)) origem = 'manual';
  const campos = { referencia: String(b.referencia || '').slice(0, 200), documento: String(b.documento || '').slice(0, 80) || null, fornecedor: String(b.fornecedor || '').slice(0, 120) || null, obs: String(b.obs || '').slice(0, 300) || null };
  const desc = String(b.descricao || '').slice(0, 200);
  await q(`insert into estoque_itens (estoque_id, sku, descricao, qtd) values ($1,$2,$3,0) on conflict (estoque_id, sku) do update set descricao=coalesce(nullif(excluded.descricao,''), estoque_itens.descricao)`, [eid, sku, desc]);
  const ins = (est, delta, t, c, extra = {}) => q(`insert into estoque_mov (estoque_id, sku, qtd, tipo, origem, custo_unit, referencia, documento, fornecedor, obs, usuario_id)
      values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) returning id::text id`, [est, sku, delta, t, extra.origem || origem, c, extra.referencia ?? campos.referencia, campos.documento, campos.fornecedor, campos.obs, u.uid]);
  if (tipo === 'inventario') {
    // contagem: lança a diferença entre o contado e o saldo do sistema
    const [it] = await q('select qtd::float qtd from estoque_itens where estoque_id=$1 and sku=$2', [eid, sku]);
    const delta = Math.round((qtd - Number(it?.qtd || 0)) * 1000) / 1000;
    if (delta === 0) return { ok: true, saldo: qtd, sem_diferenca: true };
    await ins(eid, delta, 'inventario', null, { referencia: campos.referencia || `contagem: ${qtd}` });
  } else if (tipo === 'transferencia') {
    const para = String(b.para || '');
    if (!para || para === eid) return { erro: 'Escolha o estoque de destino.' };
    const [ok] = await q('select (select usuario_id from estoques where id=$1) = (select usuario_id from estoques where id=$2) mesmo', [eid, para]);
    if (!(ok?.mesmo === true || ok?.mesmo === 't') || (await nivelEstoque(u.uid, para)) < 5) return { erro: 'Transferência só entre estoques do mesmo dono. Para outra pessoa, use o empréstimo.' };
    const [it] = await q('select custo_medio::float c from estoque_itens where estoque_id=$1 and sku=$2', [eid, sku]);
    await q(`insert into estoque_itens (estoque_id, sku, descricao, qtd) values ($1,$2,$3,0) on conflict (estoque_id, sku) do nothing`, [para, sku, desc]);
    await ins(eid, -qtd, 'transferencia', it?.c ?? null, { referencia: campos.referencia || 'transferência' });
    await ins(para, qtd, 'transferencia', it?.c ?? null, { referencia: campos.referencia || 'transferência' });
    await recalcularItem(para, sku);
  } else {
    const delta = tipo === 'saida' ? -qtd : qtd;
    await ins(eid, delta, tipo, tipo === 'saida' ? null : custo);
  }
  const r = await recalcularItem(eid, sku);
  return { ok: true, saldo: r.saldo, negativo: r.saldo < 0 };
}
// Baixa de estoque de uma nota (venda/devolução): para item cujo código em produtos é um kit (tipo='kit'),
// desce nos componentes da composição (ficha técnica), multiplicando qtd do componente pela qtd vendida — nunca no código do kit, que não existe fisicamente.
// Para item comum, mantém o comportamento de sempre (1 lançamento por item). Mesmo "documento" (chave da nota) em todos os lançamentos, pra cancelamento estornar certo.
async function baixarItensNota(u, eid, donoId, itens, tipoMov, origem, documento, referencia) {
  const lista = (itens || []).filter((i) => i.sku || i.cProd);
  const cods = [...new Set(lista.map((i) => String(i.cProd || i.sku)))];
  const prods = cods.length && donoId ? await q('select codigo, tipo, composicao from produtos where dono_id=$1::bigint and codigo = any($2::text[])', [donoId, cods]) : [];
  const porCodigo = Object.fromEntries(prods.map((p) => [p.codigo, p]));
  const res = [];
  for (const i of lista) {
    const cod = String(i.cProd || i.sku), p = porCodigo[cod];
    const linhas = (p?.tipo === 'kit' && Array.isArray(p.composicao) && p.composicao.length)
      ? p.composicao.map((comp) => ({ sku: comp.codigo, qtd: Number(comp.qtd || 1) * Number(i.qtd || 0), descricao: `${i.xProd || cod} (componente do kit ${cod})` }))
      : [{ sku: cod, qtd: Number(i.qtd || 0), descricao: i.xProd }];
    for (const l of linhas) {
      if (!(l.qtd > 0)) continue;
      const rr = await lancarEstoque(u, { estoque: eid, tipo: tipoMov, origem, sku: l.sku, qtd: l.qtd, descricao: l.descricao, documento, referencia });
      res.push(rr.erro ? `${l.sku}: ${rr.erro}` : null);
    }
  }
  return res;
}
// Reserva: vendas pagas no ML, ainda não despachadas e sem baixa no estoque, das lojas que usam este estoque.
// O SKU do anúncio casa com o SKU do estoque direto ou pelo de-para (pp_codigo) do dono do estoque.
async function reservasEstoque(eid) {
  return q(`with e as (select id, usuario_id from estoques where id=$1)
    select coalesce(pc.codigo, x->>'sku') sku, p.id::text pedido, (x->>'qtd')::int qtd, p.criado, l.apelido loja, x->>'titulo' titulo, p.envio_status
    from e join lojas l on l.estoque_id=e.id join ml_pedidos p on p.ml_user_id=l.ml_user_id cross join lateral jsonb_array_elements(p.itens) x
    left join pp_codigo pc on pc.dono_id=e.usuario_id and pc.pp=split_part(x->>'sku','_',1)
    where p.status='paid' and coalesce(p.envio_status,'') in ('pending','handling','ready_to_ship') and p.criado > now()-interval '60 days'
      and not exists (select 1 from estoque_mov m where m.estoque_id=e.id and m.origem='venda_ml' and m.documento=p.id::text and not m.cancelado)
    order by p.criado`, [eid]);
}
// refaz saldo, saldo após cada lançamento e custo médio ponderado a partir do histórico (o histórico é a verdade)
async function recalcularItem(eid, sku) {
  const movs = await q('select id::text id, qtd::float qtd, custo_unit::float custo_unit, cancelado from estoque_mov where estoque_id=$1 and sku=$2 order by id', [eid, sku]);
  let saldo = 0, custo = null; const saldos = [];
  for (const m of movs) {
    if (m.cancelado) { saldos.push({ id: m.id, s: null }); continue; }
    if (m.qtd > 0 && m.custo_unit != null) {
      const base = Math.max(saldo, 0);
      custo = custo == null || base === 0 ? m.custo_unit : (base * custo + m.qtd * m.custo_unit) / (base + m.qtd);
    }
    saldo = Math.round((saldo + m.qtd) * 1000) / 1000;
    saldos.push({ id: m.id, s: saldo });
  }
  if (saldos.length) await q(`update estoque_mov m set saldo_apos=r.s from jsonb_to_recordset($1::jsonb) r(id bigint, s numeric) where m.id=r.id`, [JSON.stringify(saldos)]);
  const [antes] = await q('select qtd::float qtd, estoque_min::float min, descricao from estoque_itens where estoque_id=$1 and sku=$2', [eid, sku]);
  await q('update estoque_itens set qtd=$3, custo_medio=$4, atualizado_em=now() where estoque_id=$1 and sku=$2', [eid, sku, saldo, custo == null ? null : Math.round(custo * 10000) / 10000]);
  if (antes && antes.min != null && antes.qtd > antes.min && saldo <= antes.min) {
    // aviso no Telegram (fila de avisos) para as lojas que usam este estoque; um por item por dia
    try {
      await q(`insert into avisos (ml_user_id, tipo, chave, texto) select l.ml_user_id, 'estoque_min', 'estoque_min:' || $1::text || ':' || $2::text || ':' || l.ml_user_id || ':' || to_char(now() at time zone 'America/Sao_Paulo','YYYY-MM-DD'), $3
          from lojas l where l.estoque_id=$1::bigint on conflict (chave) do nothing`,
        [eid, sku, `📦 <b>Estoque abaixo do mínimo</b>\n${sku}${antes.descricao ? ' · ' + antes.descricao.replace(/[<>&]/g, '') : ''}\nSaldo: ${saldo} (mínimo ${antes.min})`]);
    } catch (e) { console.error('aviso estoque', e.message); }
  }
  return { saldo, custo };
}


// ---------- certificado A1 (cifrado AES-256-GCM; chave gerada no banco, nunca exibida) ----------
// A chave de dados fica no banco só "embrulhada" pela chave mestra (cert_cifra_key_emb).
let DK = null;
async function chaveDados() {
  if (DK) return DK;
  const emb = await cfg('cert_cifra_key_emb');
  if (emb) {
    if (!KEK) throw new Error('chave mestra ausente');
    return (DK = abrir(KEK, emb));
  }
  const plana = await cfg('cert_cifra_key');
  if (!plana) throw new Error('chave de dados ausente');
  const k = Buffer.from(plana, 'hex');
  if (KEK) {
    const w = fechar(KEK, k);
    if (!abrir(KEK, w).equals(k)) throw new Error('falha ao proteger chave');
    await q("insert into app_config (chave, valor) values ('cert_cifra_key_emb', $1) on conflict (chave) do update set valor=excluded.valor", [w]);
    await q("delete from app_config where chave='cert_cifra_key'");
  }
  return (DK = k);
}
async function cifrar(buf) {
  const k = await chaveDados();
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', k, iv);
  const enc = Buffer.concat([c.update(buf), c.final()]);
  return [iv, c.getAuthTag(), enc].map((b) => b.toString('base64')).join('.');
}
async function decifrar(txt) {
  const k = await chaveDados();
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
// Há site da SEFAZ que não manda o certificado intermediário: a conexão cai em UNABLE_TO_GET_ISSUER_CERT_LOCALLY.
// Aqui o portal lê o certificado do site (sem enviar nada), busca quem o emitiu no endereço que o próprio certificado informa e só
// aceita se a corrente de assinaturas terminar numa raiz em que já confiamos. A verificação da conexão continua ligada.
const ERROS_CADEIA = ['UNABLE_TO_GET_ISSUER_CERT_LOCALLY', 'UNABLE_TO_GET_ISSUER_CERT', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'SELF_SIGNED_CERT_IN_CHAIN'];
const nomeCert = (dn) => (String(dn).split('\n').find((l) => l.startsWith('CN=')) || String(dn).split('\n').pop()).replace(/^CN=/, '').slice(0, 80);
// aceita DER, PEM ou pacote PKCS#7 (.p7b), comum na ICP-Brasil
function certsDoArquivo(buf) {
  const pems = buf.toString('latin1').match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g);
  if (pems) return pems.map((p) => new crypto.X509Certificate(p));
  const p7 = buf.toString('latin1').match(/-----BEGIN PKCS7-----([\s\S]+?)-----END PKCS7-----/);
  if (p7) buf = Buffer.from(p7[1], 'base64');
  const out = [];
  for (let i = 0; i + 4 < buf.length; i++) {
    if (buf[i] !== 0x30 || buf[i + 1] !== 0x82) continue;
    const fim = i + 4 + buf.readUInt16BE(i + 2); if (fim > buf.length) continue;
    try { out.push(new crypto.X509Certificate(buf.subarray(i, fim))); i = fim - 1; } catch { /* não é certificado: segue procurando */ }
  }
  return out;
}
const lerCertsDoSite = (host) => new Promise((ok, falha) => {
  const so = tls.connect({ host, port: 443, servername: host, rejectUnauthorized: false, timeout: 15000 }, () => {
    const out = [], vistos = new Set(); let c = so.getPeerCertificate(true);
    while (c && c.raw && !vistos.has(c.fingerprint256)) { vistos.add(c.fingerprint256); out.push(new crypto.X509Certificate(c.raw)); c = c.issuerCertificate; }
    so.destroy(); ok(out);
  });
  so.on('error', falha); so.on('timeout', () => so.destroy(new Error('timeout')));
});
async function baixarEmissor(cert) {
  const url = (String(cert.infoAccess || '').match(/CA Issuers - URI:"?(https?:\/\/[^\s"]+)/) || [])[1];
  if (!url) return [];
  const h = new URL(url).hostname; // o endereço vem de um certificado ainda não conferido: só nome público
  if (!/\.[a-z]{2,}$/i.test(h) || /\.(local|internal|localhost)$/i.test(h)) return [];
  const r = await fetch(url, { signal: AbortSignal.timeout(10000), redirect: 'error' });
  if (!r.ok || Number(r.headers.get('content-length') || 0) > 200000) return [];
  const b = Buffer.from(await r.arrayBuffer());
  return b.length > 200000 ? [] : certsDoArquivo(b);
}
async function completarCadeia(host, raizes) {
  const confia = raizes.map((p) => { try { return new crypto.X509Certificate(p); } catch { return null; } }).filter(Boolean);
  const emitiu = (pai, filho) => { try { return pai.ca && new Date(pai.validTo) > new Date() && filho.checkIssued(pai) && filho.verify(pai.publicKey); } catch { return false; } };
  const doSite = await lerCertsDoSite(host), extra = [];
  let c = doSite[0];
  for (let n = 0; c && n < 5; n++) {
    if (confia.some((r) => emitiu(r, c))) return { ok: true, extra };
    const pai = doSite.find((p) => p !== c && emitiu(p, c)) || (await baixarEmissor(c).catch(() => [])).find((p) => p.fingerprint256 !== c.fingerprint256 && emitiu(p, c));
    if (!pai) break;
    extra.push(pai.toString()); c = pai;
  }
  return { ok: false, emissor: c ? nomeCert(c.issuer) : 'não identificado' };
}
// Igual ao soap(), mas completa a cadeia do site e tenta mais uma vez quando a conexão cai por falta do emissor. Nessa queda
// nada foi enviado ainda (o erro é da abertura da conexão), então repetir não duplica o evento.
const cadeiasExtras = new Map();
async function soapCadeia(url, xml, cred, action) {
  const host = new URL(url).host, base = cred.ca || [...tls.rootCertificates];
  const com = (extra) => soap(url, xml, { ...cred, ca: [...base, ...extra] }, action);
  try { return await com(cadeiasExtras.get(host) || []); } catch (err) {
    if (!ERROS_CADEIA.includes(err.code)) throw err;
    const r = await completarCadeia(host, base).catch((e) => ({ ok: false, emissor: 'não deu para ler (' + String(e.code || e.message).slice(0, 40) + ')' }));
    if (!r.ok) throw new Error('o portal não reconhece o certificado do site. Emissor: ' + r.emissor);
    cadeiasExtras.set(host, r.extra);
    return com(r.extra);
  }
}
// Empresa que a pessoa pode EDITAR: a que ela criou, ou a vinculada a uma loja em que ela é dona ou sócia.
async function empresaDo(uid, id) {
  if (!/^\d{1,18}$/.test(String(id || ''))) return null;
  const [e] = await q(`select e.id, e.dados from empresas e where e.id=$1 and (e.dono_id=$2 or exists (select 1 from lojas l join acessos a on a.ml_user_id=l.ml_user_id
    where l.empresa_id=e.id and a.usuario_id=$2 and a.papel in ('dono','socio')))`, [id, uid]);
  return e || null;
}
// Empresa que a pessoa pode VER: a dela, ou a vinculada a qualquer loja a que ela tem acesso. n = posição do parâmetro do usuário.
const EMP_VISIVEL = (n) => `(e.dono_id=$${n} or exists (select 1 from lojas l join acessos a on a.ml_user_id=l.ml_user_id where l.empresa_id=e.id and a.usuario_id=$${n}))`;
function empresaCompleta(d) {
  if (d?.tipo === 'cpf') return { pode: false, falta: [], motivo: 'CPF — não emite nota fiscal' };
  const req = [['cnpj', 14, 'CNPJ'], ['ie', 2, 'Inscrição estadual'], ['xNome', 2, 'Razão social'], ['xLgr', 2, 'Rua'], ['nro', 1, 'Número'], ['xBairro', 2, 'Bairro'], ['cMun', 7, 'Código do município'], ['xMun', 2, 'Cidade'], ['CEP', 8, 'CEP']];
  const falta = req.filter(([k, n]) => String(d?.[k] || '').length < n).map((r) => r[2]);
  return { pode: !falta.length, falta, motivo: falta.length ? 'Falta completar: ' + falta.join(', ') : 'Pronta para emitir nota' };
}
async function certDaEmpresa(uid, empresaId) {
  const e = await empresaDo(uid, empresaId);
  if (!e) return null;
  const [c] = await q('select chave_cifrada, cadeia_pem from certificados where empresa_id=$1 and ativo order by id desc limit 1', [e.id]);
  if (!c) return 'sem';
  if (!c.chave_cifrada) return 'reenviar';
  const icp = (await cfg('sefaz_ca_pem')) || '';
  return { key: (await decifrar(c.chave_cifrada)).toString('utf8'), cert: c.cadeia_pem, ca: icp ? [...tls.rootCertificates, icp] : undefined, empresa: e };
}

// ---------- NF-e 4.00 (teste em homologação) ----------
const NS = 'http://www.portalfiscal.inf.br/nfe', DS = 'http://www.w3.org/2000/09/xmldsig#';
const C14N = 'http://www.w3.org/TR/2001/REC-xml-c14n-20010315';
const x = (v) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\r/g, '&#xD;');
const t = (n, v) => (v === undefined || v === null || v === '' ? '' : `<${n}>${x(v)}</${n}>`);
function dvChave(c) { let s = 0, p = 2; for (let i = c.length - 1; i >= 0; i--) { s += +c[i] * p; p = p === 9 ? 2 : p + 1; } const r = s % 11; return r < 2 ? 0 : 11 - r; }
function dhSP(d = new Date()) { const l = new Date(d.getTime() - 3 * 3600e3); return l.toISOString().slice(0, 19) + '-03:00'; }
function montarNFe(e, numero, serie) {
  const agora = new Date(), aamm = dhSP(agora).slice(2, 4) + dhSP(agora).slice(5, 7);
  const cNF = String(crypto.randomInt(10000000, 99999999));
  const base = `35${aamm}${e.cnpj}55${String(serie).padStart(3, '0')}${String(numero).padStart(9, '0')}1${cNF}`;
  const cDV = dvChave(base), chave = base + cDV;
  const end = (p) => t('xLgr', p.xLgr) + t('nro', p.nro) + t('xCpl', p.xCpl) + t('xBairro', p.xBairro) + t('cMun', p.cMun) + t('xMun', p.xMun) + t('UF', 'SP') + t('CEP', p.CEP) + t('cPais', '1058') + t('xPais', 'BRASIL') + t('fone', p.fone);
  const homolog = 'NF-E EMITIDA EM AMBIENTE DE HOMOLOGACAO - SEM VALOR FISCAL';
  const v = '10.00';
  const ide = `<ide>${t('cUF', 35)}${t('cNF', cNF)}${t('natOp', 'VENDA DE MERCADORIA')}${t('mod', 55)}${t('serie', serie)}${t('nNF', numero)}${t('dhEmi', dhSP(agora))}${t('tpNF', 1)}${t('idDest', 1)}${t('cMunFG', e.cMun)}${t('tpImp', 1)}${t('tpEmis', 1)}${t('cDV', cDV)}${t('tpAmb', 2)}${t('finNFe', 1)}${t('indFinal', 1)}${t('indPres', 2)}${t('indIntermed', 0)}${t('procEmi', 0)}${t('verProc', 'PecaEPronto 1.0')}</ide>`;
  const emit = `<emit>${t('CNPJ', e.cnpj)}${t('xNome', e.xNome)}${t('xFant', e.xFant)}<enderEmit>${end(e)}</enderEmit>${t('IE', e.ie)}${t('CRT', e.crt || 4)}</emit>`;
  const dest = `<dest>${t('CNPJ', e.cnpj)}${t('xNome', homolog)}<enderDest>${end({ ...e, fone: '' })}</enderDest>${t('indIEDest', 1)}${t('IE', e.ie)}</dest>`;
  const prod = `<prod>${t('cProd', 'TESTE-001')}${t('cEAN', 'SEM GTIN')}${t('xProd', homolog)}${t('NCM', '40169300')}${t('CFOP', '5102')}${t('uCom', 'UN')}${t('qCom', '1.0000')}${t('vUnCom', '10.0000000000')}${t('vProd', v)}${t('cEANTrib', 'SEM GTIN')}${t('uTrib', 'UN')}${t('qTrib', '1.0000')}${t('vUnTrib', '10.0000000000')}${t('indTot', 1)}</prod>`;
  const imp = `<imposto><ICMS><ICMSSN102>${t('orig', 0)}${t('CSOSN', 102)}</ICMSSN102></ICMS><PIS><PISOutr>${t('CST', 99)}${t('vBC', '0.00')}${t('pPIS', '0.0000')}${t('vPIS', '0.00')}</PISOutr></PIS><COFINS><COFINSOutr>${t('CST', 99)}${t('vBC', '0.00')}${t('pCOFINS', '0.0000')}${t('vCOFINS', '0.00')}</COFINSOutr></COFINS></imposto>`;
  const z = '0.00';
  const tot = `<total><ICMSTot>${['vBC', 'vICMS', 'vICMSDeson', 'vFCP', 'vBCST', 'vST', 'vFCPST', 'vFCPSTRet'].map((n) => t(n, z)).join('')}${t('vProd', v)}${['vFrete', 'vSeg', 'vDesc', 'vII', 'vIPI', 'vIPIDevol', 'vPIS', 'vCOFINS', 'vOutro'].map((n) => t(n, z)).join('')}${t('vNF', v)}</ICMSTot></total>`;
  const resto = `<transp>${t('modFrete', 9)}</transp><pag><detPag>${t('indPag', 0)}${t('tPag', '01')}${t('vPag', v)}</detPag></pag><infAdic>${t('infCpl', 'Nota de teste do Portal Peca e Pronto')}</infAdic><infRespTec>${t('CNPJ', e.cnpj)}${t('xContato', e.contato || e.xNome)}${t('email', e.email)}${t('fone', e.fone)}</infRespTec>`;
  const corpo = `${ide}${emit}${dest}<det nItem="1">${prod}${imp}</det>${tot}${resto}`;
  return { chave, corpo };
}
function assinarNFe(chave, corpo, key, certPem) {
  const id = 'NFe' + chave;
  const canon = `<infNFe xmlns="${NS}" Id="${id}" versao="4.00">${corpo}</infNFe>`;
  const digest = crypto.createHash('sha1').update(canon, 'utf8').digest('base64');
  const si = (ns) => `<SignedInfo${ns}><CanonicalizationMethod Algorithm="${C14N}"></CanonicalizationMethod><SignatureMethod Algorithm="${DS}rsa-sha1"></SignatureMethod><Reference URI="#${id}"><Transforms><Transform Algorithm="${DS}enveloped-signature"></Transform><Transform Algorithm="${C14N}"></Transform></Transforms><DigestMethod Algorithm="${DS}sha1"></DigestMethod><DigestValue>${digest}</DigestValue></Reference></SignedInfo>`;
  const sig = crypto.createSign('RSA-SHA1').update(si(` xmlns="${DS}"`), 'utf8').sign(key, 'base64');
  const leaf = certPem.split('-----END CERTIFICATE-----')[0].replace(/-----BEGIN CERTIFICATE-----|\s/g, '');
  return `<NFe xmlns="${NS}"><infNFe Id="${id}" versao="4.00">${corpo}</infNFe><Signature xmlns="${DS}">${si('')}<SignatureValue>${sig}</SignatureValue><KeyInfo><X509Data><X509Certificate>${leaf}</X509Certificate></X509Data></KeyInfo></Signature></NFe>`;
}
const SEFAZ_AUT = { 2: 'https://homologacao.nfe.fazenda.sp.gov.br/ws/nfeautorizacao4.asmx', 1: 'https://nfe.fazenda.sp.gov.br/ws/nfeautorizacao4.asmx' };


// ---------- financeiro: sincronização automática (vendas do ML e notas de compra) ----------
async function finHist(id, acao, antes, depois, motivo, uid) {
  await q('insert into fin_historico (lancamento_id, acao, antes, depois, motivo, usuario_id) values ($1,$2,$3,$4,$5,$6)', [id, acao, antes ? JSON.stringify(antes) : null, depois ? JSON.stringify(depois) : null, motivo, uid]);
}
async function finCategoria(empresaId, linha) {
  const [c] = await q(`select id from fin_categorias where (empresa_id=$1 or empresa_id is null) and linha_dre=$2 and ativo order by empresa_id nulls last, id limit 1`, [empresaId, linha]);
  return c?.id || null;
}
// cada venda paga do ML vira um "a receber" (bruto − tarifa − frete = líquido), com a data prevista de liberação;
// cancelada sai (status cancelado, com histórico); reclamação aberta retém; reembolso abate. Lançamento editado à mão não é sobrescrito.
async function finSincronizar(empresaId) {
  const lojas = (await q('select ml_user_id::text id from lojas where empresa_id=$1', [empresaId])).map((l) => l.id);
  const catVenda = await finCategoria(empresaId, 'receita_bruta');
  if (lojas.length) {
    const peds = await q(`select p.id::text id, p.ml_user_id::text loja, p.status, p.criado, coalesce(p.total,0)::float total, coalesce(p.tarifa,0)::float tarifa, coalesce(p.frete_vendedor,0)::float frete,
        p.dados->'envio'->>'entregue_em' entregue, (coalesce(p.tags,'[]'::jsonb) ? 'delivered' or p.envio_status='delivered') entregue_flag, (select coalesce(sum((g->>'reembolsado')::numeric),0)::float from jsonb_array_elements(coalesce(p.dados->'pagamentos','[]'::jsonb)) g) reembolsado,
        exists (select 1 from ml_reclamacoes r where r.pedido_id=p.id and r.status='opened') reclamacao,
        (select string_agg(x->>'titulo', ' + ') from jsonb_array_elements(coalesce(p.itens,'[]'::jsonb)) x) produto
        from ml_pedidos p where p.ml_user_id = any($1::bigint[]) and p.criado > now() - interval '120 days' and p.status in ('paid','cancelled','partially_refunded')`, ['{' + lojas.join(',') + '}']);
    const ex = {}; for (const l of await q(`select id, origem_ref, status, editado_manual, excluido, valor::float valor, detalhe from fin_lancamentos where empresa_id=$1 and origem='ml_venda'`, [empresaId])) ex[l.origem_ref] = l;
    const novos = [];
    for (const p of peds) {
      const liquido = Math.round((p.total - p.tarifa - p.frete - p.reembolsado) * 100) / 100;
      const venc = p.entregue ? p.entregue.slice(0, 10) : new Date(new Date(p.criado).getTime() + 10 * 864e5).toISOString().slice(0, 10);
      const det = { bruto: p.total, tarifa: p.tarifa, frete: p.frete, reembolsado: p.reembolsado, liberacao_estimada: !p.entregue, pedido: p.id };
      // entregue há mais de 15 dias e sem reclamação: o dinheiro já foi liberado no Mercado Pago (baixa automática, marcada no detalhe)
      const liberado = p.status !== 'cancelled' && !p.reclamacao && p.entregue_flag && new Date(venc) < new Date(Date.now() - 5 * 864e5) && new Date(p.criado) < new Date(Date.now() - 15 * 864e5);
      const st = p.status === 'cancelled' ? 'cancelado' : p.reclamacao ? 'retido' : liberado ? 'pago' : 'aberto';
      if (liberado) det.baixa_automatica = true;
      const l = ex[p.id];
      if (!l) {
        if (p.status !== 'cancelled') novos.push({ loja: p.loja, descricao: ('Venda ML ' + p.id + (p.produto ? ' · ' + p.produto : '')).slice(0, 200), valor: Math.max(liquido, 0.01), detalhe: det, vencimento: venc, competencia: new Date(p.criado).toISOString().slice(0, 10), status: st, ref: p.id, pago_em: st === 'pago' ? venc : null });
        continue;
      }
      if (l.excluido || l.editado_manual || l.status === 'pago') continue;
      if (l.status !== st || Math.abs(Number(l.valor) - liquido) >= 0.01) {
        await q(`update fin_lancamentos set status=$2, valor=$3, detalhe=$4, vencimento=$5, pago_em=case when $2='pago' then $5::date else null end, valor_pago=case when $2='pago' then $3::numeric else null end,
            conta_id=case when $2='pago' then coalesce(conta_id, (select id from fin_contas c where c.empresa_id=fin_lancamentos.empresa_id and c.tipo='mercadopago' and c.ativo order by id limit 1)) else conta_id end, atualizado_em=now() where id=$1`, [l.id, st, Math.max(liquido, 0.01), JSON.stringify(det), venc]);
        await finHist(l.id, st === 'cancelado' ? 'cancelar' : 'atualizar', { status: l.status, valor: l.valor }, { status: st, valor: liquido }, st === 'cancelado' ? 'venda cancelada no Mercado Livre' : p.reclamacao ? 'reclamação aberta: valor retido' : 'valores do pedido mudaram', null);
      }
    }
    // novas vendas entram de uma vez (uma consulta só), com o registro de criação no histórico
    if (novos.length) {
      const ids = await q(`insert into fin_lancamentos (empresa_id, loja, tipo, descricao, categoria_id, valor, detalhe, vencimento, competencia, status, origem, origem_ref)
          select $1, r.loja::bigint, 'receber', r.descricao, $2, r.valor, r.detalhe, r.vencimento::date, r.competencia::date, r.status, 'ml_venda', r.ref
          from jsonb_to_recordset($3::jsonb) r(loja text, descricao text, valor numeric, detalhe jsonb, vencimento text, competencia text, status text, ref text, pago_em text) on conflict do nothing returning id`, [empresaId, catVenda, JSON.stringify(novos)]);
      if (ids.length) await q(`insert into fin_historico (lancamento_id, acao, depois) select unnest($1::bigint[]), 'criar', '{"automatico":"venda ML"}'::jsonb`, ['{' + ids.map((x) => x.id).join(',') + '}']);
    }
    await q(`update fin_lancamentos l set pago_em=coalesce(l.pago_em, l.vencimento), valor_pago=coalesce(l.valor_pago, l.valor), conta_id=coalesce(l.conta_id, (select id from fin_contas c where c.empresa_id=l.empresa_id and c.tipo='mercadopago' and c.ativo order by id limit 1))
        where l.empresa_id=$1 and l.origem='ml_venda' and l.status='pago' and not l.editado_manual and (l.pago_em is null or l.conta_id is null)`, [empresaId]);
  }
  // notas de compra desta empresa: parcelas (duplicatas) viram "a pagar"
  const [emp] = await q('select dados from empresas where id=$1', [empresaId]);
  const cnpj = soDig(emp?.dados?.cnpj, 14);
  if (cnpj.length === 14) {
    const catCompra = await finCategoria(empresaId, 'cmv');
    const compras = await q(`select c.chave, c.xml, c.resumo from nfe_compras c where c.xml like '%' || $1 || '%' and not exists (select 1 from fin_lancamentos l where l.empresa_id=$2 and l.origem='nfe_compra' and l.origem_ref like c.chave || '%')`, [cnpj, empresaId]);
    for (const c of compras) {
      const n = lerNfeXml(c.xml); if (!n || soDig(n.dest_doc, 14) !== cnpj) continue;
      const dups = [...c.xml.matchAll(/<dup>([\s\S]*?)<\/dup>/g)].map(([, d]) => ({ n: tagXml(d, 'nDup'), venc: tagXml(d, 'dVenc'), valor: Number(tagXml(d, 'vDup') || 0) })).filter((d) => d.valor > 0);
      const lista = dups.length ? dups : [{ n: '1', venc: n.emissao, valor: n.total }];
      for (const [k, d] of lista.entries()) {
        const [r] = await q(`insert into fin_lancamentos (empresa_id, tipo, descricao, categoria_id, valor, vencimento, competencia, status, origem, origem_ref, parcela, parcelas, pessoa, documento)
            values ($1,'pagar',$2,$3,$4,$5,$6,'aberto','nfe_compra',$7,$8,$9,$10,$11) on conflict do nothing returning id`,
          [empresaId, `Compra NF ${n.numero} · ${n.emit.xNome}`.slice(0, 200), catCompra, d.valor, d.venc || n.emissao, n.emissao, c.chave + ':' + (d.n || k + 1), k + 1, lista.length, n.emit.xNome, 'NF ' + n.numero]);
        if (r) await finHist(r.id, 'criar', null, { automatico: 'nota de compra' }, null, null);
      }
    }
  }
}
// conciliação automática: casa linha do extrato com lançamento de mesmo valor, mesma conta (ou sem conta) e data a até 3 dias, quando há só um candidato
async function finConciliarAuto(contaId) {
  const [c] = await q('select id, empresa_id from fin_contas where id=$1', [contaId]); let n = 0;
  for (const x of await q(`select id, data, valor::float valor from fin_extrato where conta_id=$1 and status='pendente'`, [contaId])) {
    const cand = await q(`select id, status from fin_lancamentos l where l.empresa_id=$1 and not l.excluido and (l.conta_id is null or l.conta_id=$2) and abs(case when l.tipo='receber' then coalesce(l.valor_pago,l.valor) else -coalesce(l.valor_pago,l.valor) end - $3) < 0.01
        and abs(coalesce(l.pago_em, l.vencimento) - $4::date) <= 3 and l.status in ('aberto','retido','pago') and not exists (select 1 from fin_extrato y where y.lancamento_id=l.id) limit 2`, [c.empresa_id, contaId, x.valor, x.data]);
    if (cand.length !== 1) continue;
    if (cand[0].status !== 'pago') await q(`update fin_lancamentos set status='pago', pago_em=$2, valor_pago=$3, conta_id=$4, atualizado_em=now() where id=$1`, [cand[0].id, x.data, Math.abs(x.valor), contaId]);
    await q(`update fin_extrato set status='conciliado', lancamento_id=$2 where id=$1`, [x.id, cand[0].id]); n++;
  }
  return n;
}
// ---------- Notas emitidas contra o CNPJ: Distribuição DF-e (NT 2014.002) e manifestação do destinatário ----------
// Consulta em sequência (distNSU) guardando o último NSU; quando a fila esvazia (137 ou ultNSU = maxNSU), só pergunta de novo
// depois do intervalo do Admin (mínimo 1 h + folga), para não cair no "consumo indevido" (656), que bloqueia o CNPJ por 1 hora.
// A busca só traz o RESUMO: a ciência e as demais manifestações são sempre manuais, com confirmação.
const DFE_URL = 'https://www1.nfe.fazenda.gov.br/NFeDistribuicaoDFe/NFeDistribuicaoDFe.asmx';
const AN_EVENTO_URL = 'https://www.nfe.fazenda.gov.br/NFeRecepcaoEvento4/NFeRecepcaoEvento4.asmx';
const MANIF = { ciencia: [210210, 'Ciencia da Operacao'], confirmacao: [210200, 'Confirmacao da Operacao'], desconhecimento: [210220, 'Desconhecimento da Operacao'], nao_realizada: [210240, 'Operacao nao Realizada'] };
async function credEmpresa(id) {
  const [c] = await q('select chave_cifrada, cadeia_pem from certificados where empresa_id=$1 and ativo order by id desc limit 1', [id]);
  if (!c?.chave_cifrada) return null;
  const icp = (await cfg('sefaz_ca_pem')) || '';
  return { key: (await decifrar(c.chave_cifrada)).toString('utf8'), cert: c.cadeia_pem, ca: icp ? [...tls.rootCertificates, icp] : undefined };
}
// consulta pública do cadastro de contribuintes do ICMS (NfeConsultaCadastro), com o certificado A1 de uma empresa nossa.
// Gratuita. Só SP por enquanto (cada UF tem o próprio serviço). Resultado guardado 24 h para não repetir a consulta.
const CAD_URL = { SP: 'https://nfe.fazenda.sp.gov.br/ws/cadconsultacadastro4.asmx' };
async function sefazCadastro(cred, uf, campo, valor) {
  const corpo = `<consCad xmlns="${NS}" versao="2.00"><infCons><xServ>CONS-CAD</xServ><UF>${uf}</UF><${campo}>${valor}</${campo}></infCons></consCad>`;
  const env = `<?xml version="1.0" encoding="utf-8"?><soap12:Envelope xmlns:soap12="http://www.w3.org/2003/05/soap-envelope"><soap12:Body><nfeDadosMsg xmlns="http://www.portalfiscal.inf.br/nfe/wsdl/CadConsultaCadastro4">${corpo}</nfeDadosMsg></soap12:Body></soap12:Envelope>`;
  const r = await soap(CAD_URL[uf], env, cred, 'http://www.portalfiscal.inf.br/nfe/wsdl/CadConsultaCadastro4/consultaCadastro');
  const ret = (r.corpo.match(/<retConsCad[\s\S]*?<\/retConsCad>/) || [r.corpo])[0];
  const cads = [...ret.matchAll(/<infCad>([\s\S]*?)<\/infCad>/g)].map(([, c]) => {
    const t = (n) => tagXml(c, n) || '';
    const end = (c.match(/<ender>([\s\S]*?)<\/ender>/) || [, ''])[1];
    const te = (n) => tagXml(end, n) || '';
    return { ie: t('IE'), cnpj: t('CNPJ'), cpf: t('CPF'), uf: t('UF'), situacao: t('cSit') === '1' ? 'habilitado' : 'não habilitado', cSit: t('cSit'),
      nfe: { 0: 'não credenciado', 1: 'credenciado', 2: 'credenciado com obrigatoriedade total', 3: 'credenciado com obrigatoriedade parcial', 4: 'credenciamento obrigatório' }[t('indCredNFe')] || t('indCredNFe'),
      nome: t('xNome'), fantasia: t('xFant'), regime: t('xRegApur'), cnae: t('CNAE'), inicio: t('dIniAtiv'), ultima_situacao: t('dUltSit'), baixa: t('dBaixa'),
      endereco: { xLgr: te('xLgr'), nro: te('nro'), xCpl: te('xCpl'), xBairro: te('xBairro'), cMun: te('cMun'), xMun: te('xMun'), CEP: te('CEP') } };
  });
  return { http: r.status, cStat: tagXml(ret, 'cStat'), xMotivo: tagXml(ret, 'xMotivo'), cadastros: cads };
}
async function dfeChamar(cred, cnpj, pedido) {
  const corpo = `<distDFeInt xmlns="${NS}" versao="1.01"><tpAmb>1</tpAmb><cUFAutor>35</cUFAutor><CNPJ>${cnpj}</CNPJ>${pedido}</distDFeInt>`;
  const env = `<?xml version="1.0" encoding="utf-8"?><soap12:Envelope xmlns:soap12="http://www.w3.org/2003/05/soap-envelope"><soap12:Body><nfeDistDFeInteresse xmlns="http://www.portalfiscal.inf.br/nfe/wsdl/NFeDistribuicaoDFe"><nfeDadosMsg>${corpo}</nfeDadosMsg></nfeDistDFeInteresse></soap12:Body></soap12:Envelope>`;
  const r = await soap(DFE_URL, env, cred, 'http://www.portalfiscal.inf.br/nfe/wsdl/NFeDistribuicaoDFe/nfeDistDFeInteresse');
  const ret = (r.corpo.match(/<retDistDFeInt[\s\S]*?<\/retDistDFeInt>/) || [r.corpo])[0];
  const docs = [...ret.matchAll(/<docZip[^>]*NSU="(\d+)"[^>]*schema="([^"]+)"[^>]*>([^<]+)<\/docZip>/g)].map(([, nsu, schema, b64]) => {
    let xml = ''; try { xml = zlib.gunzipSync(Buffer.from(b64, 'base64')).toString('utf8'); } catch {}
    return { nsu, schema, xml };
  });
  return { cStat: tagXml(ret, 'cStat'), xMotivo: tagXml(ret, 'xMotivo'), ultNSU: tagXml(ret, 'ultNSU'), maxNSU: tagXml(ret, 'maxNSU'), docs, http: r.status };
}
// grava um documento recebido: resumo da NF-e, NF-e completa (vira nota de compra) ou evento (ex.: cancelamento pelo emitente)
async function dfeGravar(empresaId, d) {
  const tg = (n) => tagXml(d.xml, n) || '';
  if (/^resNFe/.test(d.schema)) {
    const r = await q(`insert into dfe_docs (empresa_id, chave, nsu, emit_doc, emit_nome, emit_ie, emissao, valor, situacao, tipo_nf)
        values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) on conflict (empresa_id, chave) do update set situacao=excluded.situacao, nsu=greatest(dfe_docs.nsu, excluded.nsu) returning (xmax = 0) novo`,
      [empresaId, tg('chNFe'), Number(d.nsu), tg('CNPJ') || tg('CPF'), tg('xNome'), tg('IE'), tg('dhEmi') || null, Number(tg('vNF') || 0), { 1: 'autorizada', 2: 'denegada', 3: 'cancelada' }[tg('cSitNFe')] || tg('cSitNFe'), tg('tpNF') === '0' ? 'entrada' : 'saida']);
    return r[0]?.novo ? 1 : 0;
  }
  if (/^procNFe/.test(d.schema)) {
    const n = lerNfeXml(d.xml); if (!n?.chave) return 0;
    const r = await q(`insert into dfe_docs (empresa_id, chave, nsu, emit_doc, emit_nome, emit_ie, emissao, valor, situacao, xml)
        values ($1,$2,$3,$4,$5,$6,$7,$8,'autorizada',$9) on conflict (empresa_id, chave) do update set xml=excluded.xml, nsu=greatest(dfe_docs.nsu, excluded.nsu) returning (xmax = 0) novo`,
      [empresaId, n.chave, Number(d.nsu), n.emit.doc, n.emit.xNome, n.emit.ie, tagXml(d.xml, 'dhEmi') || null, n.total, d.xml]);
    // vira nota de compra: base do lançamento no estoque e da devolução ao fornecedor
    const [est] = await q('select estoque_id from lojas where empresa_id=$1 and estoque_id is not null order by ml_user_id limit 1', [empresaId]);
    await q(`insert into nfe_compras (chave, estoque_id, usuario_id, xml, resumo) values ($1,$2,null,$3,$4) on conflict (chave) do update set xml=excluded.xml`,
      [n.chave, est?.estoque_id || null, d.xml, JSON.stringify({ numero: n.numero, serie: n.serie, emissao: n.emissao, fornecedor: n.emit.xNome, doc: n.emit.doc, total: n.total })]);
    return r[0]?.novo ? 1 : 0;
  }
  if (/^(resEvento|procEventoNFe)/.test(d.schema)) {
    const ch = tg('chNFe'), tp = tg('tpEvento'); if (!ch) return 0;
    const ev = { tp, desc: tg('xEvento') || tg('descEvento'), em: tg('dhEvento') || tg('dhRecbto'), nsu: d.nsu };
    await q(`update dfe_docs set eventos = coalesce(eventos,'[]'::jsonb) || $3::jsonb, situacao = case when $4 = '110111' then 'cancelada' else situacao end where empresa_id=$1 and chave=$2`, [empresaId, ch, JSON.stringify([ev]), tp]);
  }
  return 0;
}
async function dfeBaixarChave(empresaId, chave, cred = null) {
  const [ok] = await q(`update dfe_estado set cons_qtd = case when cons_janela > now() - interval '1 hour' then cons_qtd + 1 else 1 end,
      cons_janela = case when cons_janela > now() - interval '1 hour' then cons_janela else now() end
      where empresa_id=$1 and not (coalesce(cons_janela, 'epoch') > now() - interval '1 hour' and cons_qtd >= 15) returning cons_qtd`, [empresaId]);
  if (!ok) return { erro: 'Limite de downloads por chave nesta hora (a SEFAZ aceita 20 por hora). Tente mais tarde ou espere a próxima busca automática.' };
  cred = cred || (await credEmpresa(empresaId)); if (!cred) return { erro: 'Certificado da empresa indisponível.' };
  const [e] = await q('select dados from empresas where id=$1', [empresaId]);
  const r = await dfeChamar(cred, soDig(e.dados.cnpj, 14), `<consChNFe><chNFe>${soDig(chave, 44)}</chNFe></consChNFe>`);
  if (r.cStat === '656') await q(`update dfe_estado set prox_consulta = greatest(prox_consulta, now() + interval '65 minutes') where empresa_id=$1`, [empresaId]);
  if (r.cStat !== '138') return { erro: `SEFAZ: ${r.cStat} — ${r.xMotivo}` };
  for (const d of r.docs) await dfeGravar(empresaId, d);
  const completo = r.docs.some((d) => /^procNFe/.test(d.schema));
  return completo ? { ok: true } : { erro: 'A SEFAZ ainda mandou só o resumo. Depois da ciência pode levar alguns minutos; tente de novo daqui a pouco.' };
}
// uma rodada de busca para a empresa; respeita a trava (prox_consulta) gravada no banco, então chamar a mais não faz mal
async function dfeConsultar(empresaId) {
  const [emp] = await q('select id, dados from empresas where id=$1', [empresaId]);
  const cnpj = soDig(emp?.dados?.cnpj, 14); if (cnpj.length !== 14) return { erro: 'Empresa sem CNPJ.' };
  await q('insert into dfe_estado (empresa_id) values ($1) on conflict do nothing', [empresaId]);
  // reserva a vez (evita duas buscas ao mesmo tempo); se não está liberado ainda, devolve o horário
  const [vez] = await q(`update dfe_estado set prox_consulta = now() + interval '5 minutes' where empresa_id=$1 and (prox_consulta is null or prox_consulta <= now()) returning ult_nsu::text ult`, [empresaId]);
  if (!vez) { const [st] = await q('select prox_consulta from dfe_estado where empresa_id=$1', [empresaId]); return { espera: st.prox_consulta }; }
  const cred = await credEmpresa(empresaId);
  if (!cred) { await q(`update dfe_estado set prox_consulta = now() + interval '1 hour', ultimo_motivo='Sem certificado A1 ativo' where empresa_id=$1`, [empresaId]); return { erro: 'Envie o certificado A1 desta empresa.' }; }
  const horas = Math.max(1, Math.min(24, Number(await cfg('dfe_intervalo_horas')) || 2));
  let ult = Number(vez.ult || 0), max = null, novos = 0, cStat = null, xMotivo = null, chamadas = 0, proxMin;
  try {
    while (chamadas < 10) {
      chamadas++;
      const r = await dfeChamar(cred, cnpj, `<distNSU><ultNSU>${String(ult).padStart(15, '0')}</ultNSU></distNSU>`);
      cStat = r.cStat; xMotivo = r.xMotivo;
      if (r.ultNSU) ult = Number(r.ultNSU); if (r.maxNSU) max = Number(r.maxNSU);
      if (cStat === '138') for (const d of r.docs) novos += await dfeGravar(empresaId, d);
      if (cStat !== '138' || max == null || ult >= max) break;
    }
    if (cStat === '656') proxMin = 65;                              // consumo indevido: CNPJ bloqueado 1 h
    else if (cStat === '138' && max != null && ult < max) proxMin = 1; // ainda tem fila: continua na próxima rodada
    else if (['137', '138'].includes(cStat)) proxMin = horas * 60 + 5; // fila vazia: espera o intervalo (mín. 1 h + folga)
    else proxMin = 30;
  } catch (err) { xMotivo = 'Sem resposta da SEFAZ: ' + String(err.code || err.message).slice(0, 100); proxMin = 15; }
  await q(`update dfe_estado set ult_nsu=$2, max_nsu=coalesce($3, max_nsu), prox_consulta = now() + ($4 || ' minutes')::interval, ultimo_cstat=$5, ultimo_motivo=$6, consultado_em=now() where empresa_id=$1`,
    [empresaId, ult, max, String(proxMin), cStat, xMotivo]);
  const [st] = await q('select prox_consulta from dfe_estado where empresa_id=$1', [empresaId]);
  return { ok: ['137', '138'].includes(cStat), novos, cStat, xMotivo, proxima: st.prox_consulta };
}
// rotina automática (gatilho agendado): todas as empresas com certificado, cada uma na sua vez
async function dfeAuto() {
  if ((await cfg('dfe_busca_automatica')) === 'nao') return { ok: true, desligada: true };
  const emps = await q(`select distinct e.id::text id from empresas e join certificados c on c.empresa_id=e.id and c.ativo and c.chave_cifrada is not null
      left join dfe_estado s on s.empresa_id=e.id where coalesce(e.dados->>'tipo','cnpj') <> 'cpf' and (s.prox_consulta is null or s.prox_consulta <= now())`);
  const res = [];
  for (const e of emps.slice(0, 5)) {
    res.push({ empresa: e.id, ...(await dfeConsultar(e.id)) });
    // a nota de compra vira conta a pagar aqui também, sem depender de alguém abrir o Financeiro: o lembrete do Telegram precisa dela
    await finSincronizar(e.id).catch((err) => console.error('fin sync', err.message));
  }
  return { ok: true, res: res.map((r) => ({ empresa: r.empresa, novos: r.novos, cStat: r.cStat })) };
}
// ---------- NF-e: motor de emissão (venda, devolução e avulsa), séries, cancelamento e inutilização ----------
// Tudo dentro do portal, direto na SEFAZ-SP, com o certificado da empresa. Separado das telas para facilitar manutenção.
const ML_INTERMED_CNPJ = '03007331000141'; // Mercado Livre como intermediador (NT 2020.006), conforme a documentação do ML
const REGIMES = { mei: { crt: 4, nome: 'MEI' }, simples: { crt: 1, nome: 'Simples Nacional' }, simples_excesso: { crt: 2, nome: 'Simples Nacional — excesso de sublimite' }, presumido: { crt: 3, nome: 'Lucro Presumido' }, real: { crt: 3, nome: 'Lucro Real' } };
const regimeDe = (d) => d?.regime && REGIMES[d.regime] ? d.regime : ({ 4: 'mei', 1: 'simples', 2: 'simples_excesso', 3: 'presumido' })[d?.crt || 4];
// MEI (CRT 4): CSOSN 102 só com 5102/6102; CSOSN 900 com 1202/2202/5202/6202 (rejeições 782 e 337)
// Regras fiscais por operação: CFOP dentro e fora do estado. A empresa pode mudar no Fiscal; sem regra própria, vale o padrão.
const REGRAS_PADRAO = {
  venda: { nome: 'Venda de mercadoria', dentro: '5102', fora: '6102', natop: 'VENDA DE MERCADORIA' },
  venda_st: { nome: 'Venda de mercadoria com ICMS-ST já retido', dentro: '5405', fora: '6404', natop: 'VENDA DE MERCADORIA COM ST' },
  devolucao_venda: { nome: 'Devolução de venda (entrada)', dentro: '1202', fora: '2202', natop: 'DEVOLUCAO DE VENDA' },
  compra: { nome: 'Compra para revenda (entrada)', dentro: '1102', fora: '2102', natop: 'COMPRA PARA COMERCIALIZACAO' },
  devolucao_compra: { nome: 'Devolução de compra (saída)', dentro: '5202', fora: '6202', natop: 'DEVOLUCAO DE COMPRA PARA COMERCIALIZACAO' },
};
const CFOP_ST = ['5405', '6404', '5403', '6403'];
async function regrasDa(empresaId) {
  const r = JSON.parse(JSON.stringify(REGRAS_PADRAO));
  for (const x of await q('select operacao, cfop_dentro, cfop_fora, natop from regras_fiscais where empresa_id=$1', [empresaId]))
    if (r[x.operacao]) Object.assign(r[x.operacao], { dentro: x.cfop_dentro, fora: x.cfop_fora, natop: x.natop || r[x.operacao].natop, propria: true });
  return r;
}
// CFOP certo para o destino: usa o par dentro/fora das regras; sem par conhecido, troca o 1º dígito (5↔6, 1↔2)
function cfopParaDestino(cfop, interestadual, regras) {
  cfop = soDig(cfop, 4);
  for (const g of Object.values(regras || REGRAS_PADRAO)) {
    if (interestadual && g.dentro === cfop) return g.fora;
    if (!interestadual && g.fora === cfop) return g.dentro;
  }
  if (interestadual && /^[15]/.test(cfop)) return String(+cfop[0] + 1) + cfop.slice(1);
  if (!interestadual && /^[26]/.test(cfop)) return String(+cfop[0] - 1) + cfop.slice(1);
  return cfop;
}
const CFOP_MEI = ['5102', '6102', '1202', '2202', '5202', '6202'];
const SEFAZ_URL = (amb, srv) => `https://${amb === 1 ? 'nfe' : 'homologacao.nfe'}.fazenda.sp.gov.br/ws/${srv}.asmx`;
const HOMOLOG_DEST = 'NF-E EMITIDA EM AMBIENTE DE HOMOLOGACAO - SEM VALOR FISCAL';
const r2 = (v) => Math.round(Number(v || 0) * 100) / 100;
const f2 = (v) => r2(v).toFixed(2), f4 = (v) => Number(v || 0).toFixed(4), f10 = (v) => Number(v || 0).toFixed(10);
const soDig = (v, n = 60) => String(v || '').replace(/\D/g, '').slice(0, n);
const semAcento = (v, n = 120) => String(v || '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^\x20-\x7E]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);

function validaDoc(doc) {
  const d = soDig(doc, 14);
  const dv = (base, pesos) => { const s = base.split('').reduce((a, c, i) => a + +c * pesos[i], 0) % 11; return s < 2 ? 0 : 11 - s; };
  if (d.length === 11) { if (/^(\d)\1+$/.test(d)) return false; const p1 = [10, 9, 8, 7, 6, 5, 4, 3, 2], p2 = [11, 10, 9, 8, 7, 6, 5, 4, 3, 2];
    const a = (() => { const s = d.slice(0, 9).split('').reduce((x, c, i) => x + +c * p1[i], 0) % 11; return s < 2 ? 0 : 11 - s; })();
    const b = (() => { const s = (d.slice(0, 9) + a).split('').reduce((x, c, i) => x + +c * p2[i], 0) % 11; return s < 2 ? 0 : 11 - s; })();
    return d.endsWith(`${a}${b}`); }
  if (d.length === 14) { if (/^(\d)\1+$/.test(d)) return false; const a = dv(d.slice(0, 12), [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]); const b = dv(d.slice(0, 12) + a, [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]); return d.endsWith(`${a}${b}`); }
  return false;
}

// Lê uma NF-e (XML de compra) com o que a devolução ao fornecedor precisa: emitente, itens e impostos por item
function lerNfeXml(x) {
  x = String(x || '');
  if (x.length > 3e6 || !/<infNFe[\s>]/.test(x)) return null;
  const tg = (s, n) => { const m = String(s || '').match(new RegExp(`<${n}>([^<]*)</${n}>`)); return m ? m[1].trim() : ''; };
  const bloco = (s, n) => { const m = String(s || '').match(new RegExp(`<${n}[\\s>][\\s\\S]*?</${n}>`)); return m ? m[0] : ''; };
  const num = (v) => Number(v || 0);
  const chave = (x.match(/<infNFe[^>]*Id="NFe(\d{44})"/) || [])[1] || '';
  const emit = bloco(x, 'emit'), ee = bloco(emit, 'enderEmit'), ide = bloco(x, 'ide'), destB = bloco(x, 'dest');
  const itens = [...x.matchAll(/<det nItem="(\d+)"[^>]*>([\s\S]*?)<\/det>/g)].map(([, n, d]) => {
    const p = bloco(d, 'prod'), ic = bloco(d, 'ICMS'), ipi = bloco(d, 'IPI');
    return { nItem: Number(n), cProd: tg(p, 'cProd'), xProd: tg(p, 'xProd'), ean: tg(p, 'cEAN'), ncm: tg(p, 'NCM'), cfop: tg(p, 'CFOP'), orig: num(tg(ic, 'orig')),
      qtd: num(tg(p, 'qCom')), vUn: num(tg(p, 'vUnCom')), vProd: num(tg(p, 'vProd')), vDesc: num(tg(p, 'vDesc')), vFrete: num(tg(p, 'vFrete')), vSeg: num(tg(p, 'vSeg')), vOutro: num(tg(p, 'vOutro')),
      icms: { modBC: tg(ic, 'modBC'), vBC: num(tg(ic, 'vBC')), pICMS: num(tg(ic, 'pICMS')), vICMS: num(tg(ic, 'vICMS')) },
      st: { modBCST: tg(ic, 'modBCST'), pMVAST: num(tg(ic, 'pMVAST')), vBCST: num(tg(ic, 'vBCST')), pICMSST: num(tg(ic, 'pICMSST')), vICMSST: num(tg(ic, 'vICMSST')) },
      vIPI: num(tg(ipi, 'vIPI')) };
  });
  return { chave, numero: tg(ide, 'nNF'), serie: tg(ide, 'serie'), emissao: tg(ide, 'dhEmi').slice(0, 10), total: num(tg(bloco(x, 'ICMSTot'), 'vNF')),
    dest_doc: tg(destB, 'CNPJ') || tg(destB, 'CPF'),
    emit: { doc: tg(emit, 'CNPJ') || tg(emit, 'CPF'), ie: tg(emit, 'IE'), xNome: tg(emit, 'xNome'),
      end: { xLgr: tg(ee, 'xLgr'), nro: tg(ee, 'nro'), xCpl: tg(ee, 'xCpl'), xBairro: tg(ee, 'xBairro'), cMun: tg(ee, 'cMun'), xMun: tg(ee, 'xMun'), UF: tg(ee, 'UF'), CEP: tg(ee, 'CEP'), fone: tg(ee, 'fone') } },
    itens };
}
// Monta o XML (infNFe) de uma nota. nota = { tipo, natOp, finNFe, tpNF, dest, itens, frete, desconto, intermed, refNFe, infCpl, pag, modFrete }
function montarNota(e, nota, numero, serie, amb) {
  const agora = new Date(), dh = dhSP(agora), aamm = dh.slice(2, 4) + dh.slice(5, 7);
  const cNF = String(crypto.randomInt(10000000, 99999999));
  const base = `35${aamm}${e.cnpj}55${String(serie).padStart(3, '0')}${String(numero).padStart(9, '0')}1${cNF}`;
  const cDV = dvChave(base), chave = base + cDV;
  const UFd = (nota.dest?.end?.UF || 'SP').toUpperCase(), idDest = UFd === 'SP' ? 1 : 2;
  const end = (p, uf) => t('xLgr', semAcento(p.xLgr, 60)) + t('nro', semAcento(p.nro || 'SN', 60)) + t('xCpl', semAcento(p.xCpl, 60)) + t('xBairro', semAcento(p.xBairro, 60)) + t('cMun', p.cMun) + t('xMun', semAcento(p.xMun, 60)) + t('UF', uf) + t('CEP', soDig(p.CEP, 8)) + t('cPais', '1058') + t('xPais', 'BRASIL') + t('fone', soDig(p.fone, 14));
  const intermed = nota.intermed && nota.tpNF === 1;
  const docD = soDig(nota.dest?.doc, 14), contribD = docD.length === 14 && soDig(nota.dest?.ie, 14).length >= 2;
  const indFinal = contribD ? (nota.indFinal ?? 1) : 1; // não contribuinte é sempre consumidor final (rejeição 696)
  const ref = nota.refNFe ? `<NFref>${t('refNFe', nota.refNFe)}</NFref>` : '';
  const ide = `<ide>${t('cUF', 35)}${t('cNF', cNF)}${t('natOp', semAcento(nota.natOp, 60))}${t('mod', 55)}${t('serie', serie)}${t('nNF', numero)}${t('dhEmi', dh)}${t('dhSaiEnt', dh)}${t('tpNF', nota.tpNF)}${t('idDest', idDest)}${t('cMunFG', e.cMun)}${t('tpImp', 1)}${t('tpEmis', 1)}${t('cDV', cDV)}${t('tpAmb', amb)}${t('finNFe', nota.finNFe)}${t('indFinal', indFinal)}${t('indPres', nota.indPres ?? (intermed ? 2 : 9))}${t('indIntermed', intermed ? 1 : 0)}${t('procEmi', 0)}${t('verProc', 'PecaEPronto 2.0')}${ref}</ide>`;
  const crt = REGIMES[regimeDe(e)].crt;
  const emit = `<emit>${t('CNPJ', e.cnpj)}${t('xNome', semAcento(e.xNome, 60))}${t('xFant', semAcento(e.xFant, 60))}<enderEmit>${end(e, 'SP')}</enderEmit>${t('IE', e.ie)}${t('CRT', crt)}</emit>`;
  const d = nota.dest, doc = soDig(d.doc, 14);
  const ehPJ = doc.length === 14, contrib = ehPJ && soDig(d.ie, 14).length >= 2;
  const dest = `<dest>${t(ehPJ ? 'CNPJ' : 'CPF', doc)}${t('xNome', amb === 2 ? HOMOLOG_DEST : semAcento(d.xNome, 60))}<enderDest>${end(d.end, UFd)}</enderDest>${t('indIEDest', contrib ? 1 : 9)}${contrib ? t('IE', soDig(d.ie, 14)) : ''}${t('email', d.email)}</dest>`;
  // rateio de frete e desconto pelos itens (o último absorve a diferença de centavos)
  const vProds = nota.itens.map((i) => r2(i.qtd * i.vUn)), soma = vProds.reduce((a, b) => a + b, 0);
  const ratear = (tot) => { tot = r2(tot); if (!tot || !soma) return vProds.map(() => 0); let acc = 0; return vProds.map((v, k) => { if (k === vProds.length - 1) return r2(tot - acc); const p = r2((tot * v) / soma); acc = r2(acc + p); return p; }); };
  // devolução de compra: frete, desconto, seguro e outras despesas vêm de cada item da nota original (proporcionais); nas demais, rateio
  const porItem = (c) => nota.itens.map((i) => r2(i[c] || 0));
  const fr = nota.compra ? porItem('vFrete') : ratear(nota.frete), ds = nota.compra ? porItem('vDesc') : ratear(nota.desconto);
  const sg = porItem('vSeg'), ou = porItem('vOutro');
  const tt = { vBC: 0, vICMS: 0, vBCST: 0, vST: 0, vIPIDevol: 0 };
  const cfopAjust = (c) => cfopParaDestino(c, idDest === 2, nota.regras);
  const dets = nota.itens.map((i, k) => {
    const ean = /^\d{8}$|^\d{12,14}$/.test(soDig(i.ean, 14)) && soDig(i.ean, 14) === String(i.ean || '').trim() ? soDig(i.ean, 14) : 'SEM GTIN';
    const prod = `<prod>${t('cProd', semAcento(i.cProd, 60))}${t('cEAN', ean)}${t('xProd', semAcento(amb === 2 && k === 0 ? HOMOLOG_DEST : i.xProd, 120))}${t('NCM', soDig(i.ncm, 8))}${/^\d{7}$/.test(soDig(i.cest, 7)) ? t('CEST', soDig(i.cest, 7)) : ''}${t('CFOP', cfopAjust(i.cfop))}${t('uCom', 'UN')}${t('qCom', f4(i.qtd))}${t('vUnCom', f10(i.vUn))}${t('vProd', f2(vProds[k]))}${t('cEANTrib', ean)}${t('uTrib', 'UN')}${t('qTrib', f4(i.qtd))}${t('vUnTrib', f10(i.vUn))}${fr[k] ? t('vFrete', f2(fr[k])) : ''}${sg[k] ? t('vSeg', f2(sg[k])) : ''}${ds[k] ? t('vDesc', f2(ds[k])) : ''}${ou[k] ? t('vOutro', f2(ou[k])) : ''}${t('indTot', 1)}</prod>`;
    const orig = Number.isInteger(+i.orig) ? +i.orig : 0;
    let icms;
    if (nota.finNFe === 4) {
      // CSOSN 900: na devolução de compra repete o ICMS (e o ICMS-ST) que o fornecedor destacou, na proporção devolvida
      const ic = i.icms || {}, st = i.st || {};
      const gIc = ic.vICMS > 0 ? `${t('modBC', /^[0-3]$/.test(ic.modBC) ? ic.modBC : 3)}${t('vBC', f2(ic.vBC))}${t('pICMS', f4(ic.pICMS))}${t('vICMS', f2(ic.vICMS))}` : '';
      const gSt = st.vICMSST > 0 ? `${t('modBCST', /^[0-6]$/.test(st.modBCST) ? st.modBCST : 4)}${st.pMVAST ? t('pMVAST', f4(st.pMVAST)) : ''}${t('vBCST', f2(st.vBCST))}${t('pICMSST', f4(st.pICMSST))}${t('vICMSST', f2(st.vICMSST))}` : '';
      if (gIc) { tt.vBC += r2(ic.vBC); tt.vICMS += r2(ic.vICMS); }
      if (gSt) { tt.vBCST += r2(st.vBCST); tt.vST += r2(st.vICMSST); }
      icms = `<ICMSSN900>${t('orig', orig)}${t('CSOSN', 900)}${gIc}${gSt}</ICMSSN900>`;
    } else if (CFOP_ST.includes(cfopAjust(i.cfop)) && crt !== 4) icms = `<ICMSSN500>${t('orig', orig)}${t('CSOSN', 500)}</ICMSSN500>`; // ICMS já retido por ST
    // o grupo ICMSSN102 vale para CSOSN 102, 103, 300 e 400; sem CSOSN no produto, 102
    else icms = `<ICMSSN102>${t('orig', orig)}${t('CSOSN', /^(102|103|300|400)$/.test(String(i.csosn || '')) ? String(i.csosn) : 102)}</ICMSSN102>`;
    const devol = i.vIPIDevol > 0 ? `<impostoDevol>${t('pDevol', f2(i.pDevol || 100))}<IPI>${t('vIPIDevol', f2(i.vIPIDevol))}</IPI></impostoDevol>` : '';
    if (devol) tt.vIPIDevol += r2(i.vIPIDevol);
    const imp = `<imposto><ICMS>${icms}</ICMS><PIS><PISOutr>${t('CST', 99)}${t('vBC', '0.00')}${t('pPIS', '0.0000')}${t('vPIS', '0.00')}</PISOutr></PIS><COFINS><COFINSOutr>${t('CST', 99)}${t('vBC', '0.00')}${t('pCOFINS', '0.0000')}${t('vCOFINS', '0.00')}</COFINSOutr></COFINS></imposto>`;
    return `<det nItem="${k + 1}">${prod}${imp}${devol}</det>`;
  }).join('');
  const sum = (a) => r2(a.reduce((x, y) => x + y, 0));
  const vProd = r2(soma), vFrete = sum(fr), vDesc = sum(ds), vSeg = sum(sg), vOutro = sum(ou);
  Object.keys(tt).forEach((k) => { tt[k] = r2(tt[k]); });
  const vNF = r2(vProd - vDesc + tt.vST + vFrete + vSeg + vOutro + tt.vIPIDevol);
  const z = '0.00';
  const tot = `<total><ICMSTot>${t('vBC', f2(tt.vBC))}${t('vICMS', f2(tt.vICMS))}${t('vICMSDeson', z)}${t('vFCP', z)}${t('vBCST', f2(tt.vBCST))}${t('vST', f2(tt.vST))}${t('vFCPST', z)}${t('vFCPSTRet', z)}${t('vProd', f2(vProd))}${t('vFrete', f2(vFrete))}${t('vSeg', f2(vSeg))}${t('vDesc', f2(vDesc))}${t('vII', z)}${t('vIPI', z)}${t('vIPIDevol', f2(tt.vIPIDevol))}${t('vPIS', z)}${t('vCOFINS', z)}${t('vOutro', f2(vOutro))}${t('vNF', f2(vNF))}</ICMSTot></total>`;
  const transp = `<transp>${t('modFrete', nota.modFrete ?? 9)}</transp>`;
  const p = nota.pag || {};
  const tPag = nota.finNFe === 4 || nota.finNFe === 3 ? '90' : (p.tPag || '99');
  // Grupo de cartão (NT 2025.001): obrigatório em pagamento com cartão de crédito (03) ou débito (04).
  // CNPJ, tBand e cAut só podem ser informados com tpIntegra 1 (pagamento integrado). Sem bandeira ou sem código
  // de autorização — pedido sincronizado antes de o portal guardar esses campos — sai tpIntegra 2, que é válido
  // e não arrisca a rejeição 443 (bandeira inexistente) nem campo obrigatório vazio.
  const tBand = /^\d{2}$/.test(String(p.tBand || '')) ? String(p.tBand) : null;
  const cAut = semAcento(p.cAut, 128);
  const card = ['03', '04'].includes(tPag)
    ? `<card>${tBand && cAut ? `${t('tpIntegra', 1)}${t('CNPJ', ML_INTERMED_CNPJ)}${t('tBand', tBand)}${t('cAut', cAut)}` : t('tpIntegra', 2)}</card>`
    : '';
  // vTroco só existe quando o comprador pagou mais que a nota (rejeição 869). Com a nota pelo valor exato pago, é zero.
  const vTroco = r2(p.vTroco) > 0 ? t('vTroco', f2(r2(p.vTroco))) : '';
  const pag = `<pag><detPag>${tPag === '90' ? '' : t('indPag', 0)}${t('tPag', tPag)}${tPag === '99' ? t('xPag', semAcento(p.xPag || 'Mercado Pago', 60)) : ''}${t('vPag', tPag === '90' ? z : f2(vNF))}${card}</detPag>${vTroco}</pag>`;
  const inter = intermed ? `<infIntermed>${t('CNPJ', ML_INTERMED_CNPJ)}${t('idCadIntTran', semAcento(nota.intermed.id || e.xFant || e.xNome, 60))}</infIntermed>` : '';
  const adic = nota.infCpl ? `<infAdic>${t('infCpl', semAcento(nota.infCpl, 2000))}</infAdic>` : '';
  const resp = `<infRespTec>${t('CNPJ', e.cnpj)}${t('xContato', semAcento(e.contato || e.xNome, 60))}${t('email', e.email)}${t('fone', soDig(e.fone, 14))}</infRespTec>`;
  return { chave, corpo: `${ide}${emit}${dest}${dets}${tot}${transp}${pag}${inter}${adic}${resp}`, vNF };
}
// assinatura genérica (infEvento, infInut) no mesmo padrão já aprovado pela SEFAZ na NF-e
function assinarBloco(tag, id, corpo, key, certPem) {
  const canon = `<${tag} xmlns="${NS}" Id="${id}">${corpo}</${tag}>`;
  const digest = crypto.createHash('sha1').update(canon, 'utf8').digest('base64');
  const si = (ns) => `<SignedInfo${ns}><CanonicalizationMethod Algorithm="${C14N}"></CanonicalizationMethod><SignatureMethod Algorithm="${DS}rsa-sha1"></SignatureMethod><Reference URI="#${id}"><Transforms><Transform Algorithm="${DS}enveloped-signature"></Transform><Transform Algorithm="${C14N}"></Transform></Transforms><DigestMethod Algorithm="${DS}sha1"></DigestMethod><DigestValue>${digest}</DigestValue></Reference></SignedInfo>`;
  const sig = crypto.createSign('RSA-SHA1').update(si(` xmlns="${DS}"`), 'utf8').sign(key, 'base64');
  const leaf = certPem.split('-----END CERTIFICATE-----')[0].replace(/-----BEGIN CERTIFICATE-----|\s/g, '');
  return `<${tag} Id="${id}">${corpo}</${tag}><Signature xmlns="${DS}">${si('')}<SignatureValue>${sig}</SignatureValue><KeyInfo><X509Data><X509Certificate>${leaf}</X509Certificate></X509Data></KeyInfo></Signature>`;
}
const envelope = (wsdl, conteudo) => `<?xml version="1.0" encoding="utf-8"?><soap12:Envelope xmlns:soap12="http://www.w3.org/2003/05/soap-envelope"><soap12:Body><nfeDadosMsg xmlns="http://www.portalfiscal.inf.br/nfe/wsdl/${wsdl}">${conteudo}</nfeDadosMsg></soap12:Body></soap12:Envelope>`;
const tagXml = (txt, nm) => ((txt || '').match(new RegExp(`<${nm}>([^<]*)</${nm}>`)) || [])[1] || null;

// próxima numeração: maior entre a série cadastrada (última nota informada) e as notas já registradas no portal
async function proximoNumero(empresaId, amb, serie) {
  const [r] = await q(`select greatest(coalesce((select ultimo_numero from nfe_series where empresa_id=$1 and ambiente=$2 and serie=$3),0),
      coalesce((select max(numero) from nfe where empresa_id=$1 and ambiente=$2 and serie=$3 and not (status='rejeitada' and coalesce(cstat,'') not in ('204','539'))),0),
      coalesce((select max(ate) from nfe_inutil where empresa_id=$1 and ambiente=$2 and serie=$3 and status='ok'),0)) + 1 n`, [empresaId, amb, serie]);
  return Number(r.n);
}
async function serieParaUso(empresaId, amb, uso) {
  const ss = await q(`select serie, uso from nfe_series where empresa_id=$1 and ambiente=$2 and ativa order by (uso=$3) desc, (uso='todas') desc, serie`, [empresaId, amb, uso]);
  const s = ss.find((x) => x.uso === uso || x.uso === 'todas');
  return s ? s.serie : (ss.length ? null : 1); // sem série cadastrada: série 1 (empresa que nunca emitiu)
}
async function liberadoNf(chave) { return (await cfg(chave)) === 'sim'; }


// parâmetros que o Admin pode ver e mudar (lista fechada: nenhum segredo entra aqui)
const PARAMS = {
  dfe_intervalo_horas: { nome: 'Busca de notas recebidas: intervalo (horas)', tipo: 'numero', min: 1, max: 24, padrao: '2', ajuda: 'De quanto em quanto tempo o portal pergunta à SEFAZ Nacional pelas notas emitidas contra o CNPJ. A SEFAZ exige no mínimo 1 hora quando não há nota nova (senão bloqueia por 1 hora); o portal ainda soma 5 minutos de folga.' },
  dfe_busca_automatica: { nome: 'Busca automática de notas recebidas', tipo: 'simnao', padrao: 'sim', ajuda: 'Busca sozinha no intervalo acima. Só traz o resumo das notas; nenhuma manifestação é enviada sem clique.' },
  fila_escrita_ativa: { nome: 'Trava geral de escrita no Mercado Livre', tipo: 'simnao', padrao: 'nao', ajuda: '"sim" libera a fila a alterar anúncios no ML. Deixe "não" até aprovar.' },
  fila_lote_por_minuto: { nome: 'Chamadas ao ML por minuto (fila)', tipo: 'numero', min: 1, max: 120, padrao: '30', ajuda: 'Ritmo da fila de chamadas à API do ML.' },
  estoque_minimo_ativar: { nome: 'Estoque mínimo para ativar anúncio', tipo: 'numero', min: 0, max: 1000, padrao: '5', ajuda: 'Abaixo disso o anúncio fica pausado.' },
  estoque_sync_ml: { nome: 'Mandar o estoque para o Mercado Livre sozinho', tipo: 'sim_nao', padrao: 'nao', ajuda: '"sim" faz a rodada de hora em hora enfileirar o envio do estoque. A fila ainda obedece a trava geral de escrita e a da loja: as tres precisam estar ligadas para algo sair daqui.' },
  estoque_teto: { nome: 'Máximo de unidades publicado no anúncio', tipo: 'numero', min: 0, max: 9999, padrao: '0', ajuda: 'Teto do número que vai para o Mercado Livre. O fornecedor pode ter 900 peças, mas anunciar 900 convida compra em volume que talvez não dê para atender. 0 = sem teto, manda o estoque como está.' },
  nfe_producao_liberada: { nome: 'NF-e em produção (vale de verdade)', tipo: 'simnao', padrao: 'nao', ajuda: '"não" deixa toda emissão travada em homologação (sem valor fiscal). Só ligue depois dos testes.' },
  nfe_tipo_venda: { nome: 'Emitir nota de venda', tipo: 'simnao', padrao: 'sim', ajuda: 'Liga e desliga a emissão de notas de venda.' },
  nfe_tipo_devolucao: { nome: 'Emitir nota de devolução', tipo: 'simnao', padrao: 'sim', ajuda: 'Liga e desliga a emissão de notas de devolução.' },
  nfe_tipo_devolucao_fornecedor: { nome: 'Emitir devolução ao fornecedor', tipo: 'simnao', padrao: 'sim', ajuda: 'Liga e desliga a nota de devolução de compra (saída para o fornecedor, a partir do XML da nota de compra).' },
  nfe_tipo_avulsa: { nome: 'Emitir nota avulsa', tipo: 'simnao', padrao: 'sim', ajuda: 'Liga e desliga a emissão de notas avulsas (preenchidas à mão).' },
  checagem_estoque_horas: { nome: 'Intervalo da checagem de estoque (horas)', tipo: 'numero', min: 1, max: 48, padrao: '2', ajuda: 'De quanto em quanto tempo o estoque dos fornecedores é conferido.' },
};


// ---------- apoio das telas de operação ----------
// lojas do usuário com nível mínimo, respeitando a loja escolhida no topo
async function idsNivel(u, min) {
  const r = await q(`select a.ml_user_id::text id from acessos a where a.usuario_id=$1 and ($2::bigint[] is null or a.ml_user_id = any($2::bigint[])) and ${NIVEL_SQL} >= $3`, [u.uid, lojasArr(u.loja), min]);
  return r.map((x) => x.id);
}
// donos (empresa dona dos produtos) das lojas em que o usuário tem o nível mínimo
async function donosDo(uid, min) {
  const r = await q(`select distinct l.dono_id::text id from acessos a join lojas l on l.ml_user_id=a.ml_user_id where a.usuario_id=$1 and ${NIVEL_SQL} >= $2 order by 1`, [uid, min]);
  return r.map((x) => x.id);
}
// diz, em português, qual trava de escrita está desligada para essas lojas ('' = tudo liberado)
async function travasDesligadas(lojas) {
  const partes = [];
  if ((await cfg('fila_escrita_ativa')) !== 'sim') partes.push('a trava geral de escrita está desligada');
  const t = await q(`select coalesce(apelido, ml_user_id::text) n from lojas where ml_user_id = any($1::bigint[]) and not coalesce(escrita_ativa,false)`, ['{' + lojas.map((x) => String(x).replace(/\D/g, '') || '0').join(',') + '}']);
  if (t.length) partes.push('a escrita da loja ' + t.map((x) => x.n).join(', ') + ' está desligada');
  return partes.length ? partes.join(' e ') + ' (ligue no Admin).' : '';
}
async function lojasSyncPortal() { return String((await cfg('sync_lojas')) || '').split(',').map((x) => x.trim()).filter(Boolean); }
// consultas manuais (uma por clique, pela fila): lojas com a sincronização ligada ou com a consulta manual ligada
async function lojasConsultaPortal() { const m = String((await cfg('consulta_lojas')) || '').split(',').map((x) => x.trim()).filter(Boolean); return [...new Set([...(await lojasSyncPortal()), ...m])]; }
// código do fornecedor por item (PP-BP-0245_Uno… → pp_codigo → produtos.fornecedor), só para exibição na expedição
async function comCodigoFornecedor(peds) {
  const donos = [...new Set(peds.map((p) => String(p.dono_id)))];
  if (!donos.length) return peds;
  // o código do fornecedor vem de: pp_codigo (PP-BP-xxxx) → sku_mapa (de-para) → o próprio SKU quando já é um código do cadastro de produtos
  const pp = await q(`select dono_id::text dono, upper(pp) k, codigo from pp_codigo where dono_id = any($1::bigint[])`, [donos]);
  const mapa = await q(`select dono_id::text dono, upper(sku) k, codigo from sku_mapa where dono_id = any($1::bigint[])`, [donos]);
  const prods = await q(`select dono_id::text dono, codigo, fornecedor from produtos where dono_id = any($1::bigint[])`, [donos]);
  const ppc = {}; for (const r of pp) ppc[r.dono + '|' + r.k] = r.codigo;
  const mc = {}; for (const r of mapa) mc[r.dono + '|' + r.k] = r.codigo;
  const pf = {}; for (const r of prods) pf[r.dono + '|' + r.codigo] = r.fornecedor || null;
  return peds.map((p) => ({ ...p, dono_id: undefined, itens: (p.itens || []).map((i) => {
    if (!i.sku) return i;
    const d = String(p.dono_id), sku = limpaSku(i.sku), up = String(i.sku).toUpperCase();
    const cod = ppc[d + '|' + sku.split('_')[0]] || ppc[d + '|' + sku] || mc[d + '|' + up] || mc[d + '|' + sku] || ((d + '|' + i.sku) in pf ? i.sku : null);
    return cod ? { ...i, codigo_fornecedor: cod, fornecedor: pf[d + '|' + cod] || null } : i;
  }) }));
}
// custo unitário por SKU: PP-BP-0051_Gol… → PP-BP-0051 → código do fornecedor → custo; também SKU = código, de-para (sku_mapa) e kits
async function custoPorSku(lista, detalhe = false) {
  const pares = new Set();
  for (const p of lista) for (const i of p.itens || []) if (i.sku) pares.add(p.dono_id + '|' + limpaSku(i.sku));
  if (!pares.size) return {};
  const donos = [...new Set([...pares].map((k) => k.split('|')[0]))];
  const prods = await q(`select dono_id::text dono, codigo, custo, peso_kg from produtos where dono_id = any($1::bigint[]) and custo is not null`, [donos]);
  const pp = await q(`select dono_id::text dono, upper(pp) pp, codigo from pp_codigo where dono_id = any($1::bigint[])`, [donos]);
  const mapa = await q(`select dono_id::text dono, upper(sku) sku, codigo from sku_mapa where dono_id = any($1::bigint[])`, [donos]);
  const kits = await q(`select dono_id::text dono, upper(sku) sku, itens from kits where dono_id = any($1::bigint[]) and sku is not null`, [donos]);
  const custo = {}, peso = {}; for (const p of prods) { custo[p.dono + '|' + p.codigo] = Number(p.custo); peso[p.dono + '|' + p.codigo] = p.peso_kg == null ? null : Number(p.peso_kg); }
  const ppc = {}; for (const p of pp) ppc[p.dono + '|' + p.pp] = p.codigo;
  const mc = {}; for (const m of mapa) mc[m.dono + '|' + m.sku] = m.codigo;
  const kc = {}; for (const k of kits) { let s = 0, ok = true; for (const i of k.itens || []) { const c = custo[k.dono + '|' + i.codigo]; if (c == null) ok = false; else s += c * Number(i.qtd || 1); } if (ok) kc[k.dono + '|' + k.sku] = s; }
  const res = {};
  for (const k of pares) {
    const [d, sku] = [k.split('|')[0], k.slice(k.indexOf('|') + 1)];
    const base = sku.split('_')[0];
    const cod = ppc[d + '|' + base] || ppc[d + '|' + sku] || mc[d + '|' + sku] || sku;
    const c = kc[k] ?? custo[d + '|' + cod];
    if (c != null) res[k] = detalhe ? { custo: Math.round(c * 100) / 100, peso: kc[k] != null ? null : peso[d + '|' + cod], codigo: kc[k] != null ? 'kit' : cod } : Math.round(c * 100) / 100;
  }
  return res;
}

// Regras de preço do Tony (planilha de carga): tarifa % por tipo de anúncio, frete fixo até R$ 79, acima disso tabela por peso,
// adicional acima de R$ 200, embalagem fixa. Parâmetros no app_config (com estes padrões).
const TABELA_FRETE_PESO = [[0, 14], [0.3, 15], [0.5, 16.5], [1, 19.45], [1.5, 21], [2, 23], [3, 26], [4, 29], [5, 41], [6, 44], [8, 48], [10, 55], [15, 65], [20, 80]];
async function regrasPreco() {
  const n = async (k, d) => { const t = String((await cfg(k)) ?? '').trim().replace(',', '.'); const v = Number(t); return t !== '' && Number.isFinite(v) ? v : d; };
  // embalagem de uma loja só: preco_embalagem_<id da loja>. Loja sem valor próprio usa o preco_embalagem geral
  const embalagem_loja = {};
  for (const x of await q(`select chave, valor from app_config where chave ~ '^preco_embalagem_[0-9]+$'`)) {
    const t = String(x.valor ?? '').trim().replace(',', '.'), v = Number(t); if (t !== '' && Number.isFinite(v) && v >= 0) embalagem_loja[x.chave.slice(16)] = v; }
  return { embalagem_loja, premium_pct: await n('preco_tarifa_premium_pct', 17), classico_pct: await n('preco_tarifa_classico_pct', 12), frete_ate_79: await n('preco_frete_ate_79', 14.75),
    adicional_200: await n('preco_frete_adicional_200', 6), embalagem: await n('preco_embalagem', 0.6), tabela_peso: TABELA_FRETE_PESO,
    limite_frete_gratis: await n('preco_limite_frete_gratis', 79) };
}
// as regras de preço com a embalagem da loja do anúncio
const regrasDaLoja = ({ embalagem_loja, ...R }, loja) => ({ ...R, embalagem: embalagem_loja?.[String(loja)] ?? R.embalagem });
function decomporPreco(preco, tipo, info, R) {
  const r2 = (x) => Math.round(x * 100) / 100;
  preco = Number(preco || 0);
  const pct = tipo === 'gold_pro' ? R.premium_pct : R.classico_pct;
  const tarifa = r2(preco * pct / 100);
  let frete, regra;
  const limite = R.limite_frete_gratis ?? 79;
  if (preco < limite) {
    // com pedidos reais deste anúncio, vale o frete que o ML de fato cobrou do vendedor; sem pedido, a regra fixa do Admin
    if (info && info.frete_real != null) { frete = info.frete_real; regra = `média real dos pedidos (${info.frete_n})`; }
    else { frete = R.frete_ate_79; regra = `fixo abaixo de R$ ${limite}`; }
  }
  else if (info && info.peso != null) {
    const faixa = R.tabela_peso.filter(([kg]) => info.peso >= kg).pop();
    frete = faixa[1]; regra = `tabela por peso (${String(info.peso).replace('.', ',')} kg)`;
    if (preco > 200) { frete += R.adicional_200; regra += ' + adicional acima de R$ 200'; }
  } else { frete = null; regra = 'sem peso cadastrado'; }
  const custo = info ? info.custo : null;
  const liquido = frete == null ? null : r2(preco - tarifa - frete - R.embalagem);
  const lucro = liquido == null || custo == null ? null : r2(liquido - custo);
  return { tarifa_pct: pct, tarifa, frete: frete == null ? null : r2(frete), frete_regra: regra, embalagem: R.embalagem, custo, codigo: info ? info.codigo : null, peso: info ? info.peso : null,
    custo_total: lucro == null ? null : r2(tarifa + frete + R.embalagem + custo), liquido, margem: lucro, margem_pct: lucro == null || !preco ? null : Math.round((lucro / preco) * 1000) / 10 };
}
// Inverte decomporPreco: da margem desejada (% sobre o preço de venda, que é como o portal calcula margem em todas as
// telas) para o preço. preço = (custo + frete + embalagem) / (1 − tarifa% − margem%). O frete depende da faixa de preço,
// então itera até parar de mudar; no fim confere a margem que o preço realmente entrega e, se não fechar, devolve erro
// em vez de um preço que não dá a margem pedida. Arredonda para cima, para a margem nunca sair abaixo da pedida.
// Arredonda sempre para CIMA até a terminação escolhida. Para baixo derrubaria a margem pedida.
function arredondarPreco(preco, modo) {
  const p = r2(preco);
  if (modo === 'inteiro') return Math.ceil(p);
  const term = modo === '90' ? 0.9 : modo === '99' ? 0.99 : null;
  if (term == null) return p;
  const base = Math.floor(p), alvo = r2(base + term);
  return alvo + 1e-9 >= p ? alvo : r2(base + 1 + term);
}
const MODOS_ARREDONDAR = ['90', '99', 'inteiro'];
// Trava de variação: recusa o item quando a mudança passa do limite, para erro de custo não virar preço absurdo.
function variacaoDemais(antes, depois, limitePct) {
  if (!(limitePct > 0) || !(Number(antes) > 0)) return null;
  const v = ((Number(depois) - Number(antes)) / Number(antes)) * 100;
  return Math.abs(v) > limitePct ? `variação de ${v > 0 ? '+' : ''}${Math.round(v * 10) / 10}% passa da trava de ${limitePct}%` : null;
}
// precoAtual entra só para a trava do frete grátis: acima do limite (R$ 79) o frete grátis é obrigatório e o ML
// banca parte dele; abaixo, quem paga o envio é o ML e o vendedor paga tarifa por unidade. São dois regimes
// diferentes, então o cálculo não pode "achar" margem empurrando o anúncio para baixo da linha.
function precoParaMargem(tipo, info, R, margemPct, precoAtual) {
  if (!info || info.custo == null) return { erro: 'produto sem custo cadastrado' };
  const m = Number(margemPct), pct = tipo === 'gold_pro' ? R.premium_pct : R.classico_pct;
  const div = 1 - (pct + m) / 100;
  if (!(div > 0.01)) return { erro: `margem de ${m}% não cabe na tarifa de ${pct}% deste tipo de anúncio` };
  const precoCom = (frete) => Math.ceil(((Number(info.custo) + frete + R.embalagem) / div) * 100) / 100;
  let preco = precoCom(R.frete_ate_79);
  for (let k = 0; k < 8; k++) {
    const d = decomporPreco(preco, tipo, info, R);
    if (d.frete == null) return { erro: d.frete_regra };
    const novo = precoCom(d.frete);
    if (Math.abs(novo - preco) < 0.01) { preco = novo; break; }
    preco = novo;
  }
  const conf = decomporPreco(preco, tipo, info, R);
  if (conf.margem_pct == null) return { erro: conf.frete_regra };
  // na virada dos R$ 79 o frete muda de regra e o cálculo pode oscilar: tenta a faixa de cima antes de desistir
  if (conf.margem_pct + 0.05 < m) {
    const faixa = R.tabela_peso.filter(([kg]) => Number(info.peso || 0) >= kg).pop();
    const acima = precoCom(faixa[1] + R.adicional_200);
    const c2 = decomporPreco(acima, tipo, info, R);
    if (c2.margem_pct != null && c2.margem_pct + 0.05 >= m) return { preco: acima, margem_pct: c2.margem_pct };
    return { erro: `não fecha ${m}% neste anúncio (o melhor que dá é ${conf.margem_pct}%)` };
  }
  const limite = R.limite_frete_gratis ?? 79;
  if (precoAtual != null && Number(precoAtual) >= limite && preco < limite) {
    const rs = (x) => 'R$ ' + f2(x).replace('.', ',');
    return { erro: `para dar ${m}% o preço teria de cair de ${rs(Number(precoAtual))} para ${rs(preco)}, cruzando os ${rs(limite)}: o anúncio sairia do frete grátis obrigatório` };
  }
  return { preco, margem_pct: conf.margem_pct };
}
// Edição em massa: cada envio vira um "lote" e cada job guarda o valor que o anúncio tinha antes, que é o que permite desfazer.
async function novoLote(u, acao, parametros, itens, mlUserId) {
  const r = await q(`insert into ml_lotes(ml_user_id, usuario_id, acao, parametros, itens) values($1,$2,$3,$4::jsonb,$5) returning id::text id`,
    [mlUserId || null, u.uid, String(acao).slice(0, 40), JSON.stringify(parametros || {}), itens]);
  return r[0].id;
}
// o "antes" depende da ação: pausar/ativar volta o status, estoque volta a quantidade, o resto volta o preço
function valorAnterior(acao, i) {
  if (acao === 'pausar' || acao === 'ativar') return { status: i.status };
  if (acao === 'estoque') return { available_quantity: Number(i.estoque) };
  return { price: Number(i.preco) };
}
// frete médio pago pelo vendedor nos últimos 60 dias (se ainda não houver dado, usa o parâmetro)
async function estimativaFrete(ids) {
  const [r] = await q(`select round(avg(frete_vendedor),2) m, count(*)::int n from ml_pedidos where ml_user_id = any($1::bigint[]) and frete_vendedor > 0 and criado > now() - interval '60 days'`, [ids || []]);
  return r && r.n >= 5 ? Number(r.m) : Number((await cfg('dre_frete_padrao')) || 23);
}
async function parametrosDre(dono) {
  return {
    acrescimo_cartao: Number((await cfg('dre_acrescimo_cartao_' + dono)) ?? 0) || 0,
    frete_estimado: Number((await cfg('dre_frete_estimado_' + dono)) || 23),
    forma_pagamento: (await cfg('dre_forma_pagamento_' + dono)) === 'cartao' ? 'cartao' : 'avista',
  };
}
// IA de texto: chave própria do app_config (Anthropic/OpenAI/Gemini) ou o AI Gateway do Neon
async function iaTexto(prompt) {
  const kA = await seg('anthropic_api_key'), kO = await seg('openai_api_key'), kG = await seg('gemini_api_key');
  const AI_URL = process.env.NEON_AI_GATEWAY_BASE_URL, AI_TOKEN = process.env.NEON_AI_GATEWAY_TOKEN;
  if (kA || (!kO && !kG)) {
    if (!kA && !AI_URL) throw new Error('nenhuma IA configurada');
    const r = await fetch(kA ? 'https://api.anthropic.com/v1/messages' : `${AI_URL}/anthropic/v1/messages`, {
      method: 'POST', headers: { ...(kA ? { 'x-api-key': kA } : { authorization: `Bearer ${AI_TOKEN}` }), 'content-type': 'application/json', 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model: (await cfg('ia_modelo_texto')) || 'claude-haiku-5-5', max_tokens: 600, messages: [{ role: 'user', content: prompt }] }),
    });
    const j = await r.json(); if (!r.ok) throw new Error(j.error?.message || String(r.status));
    return (j.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('');
  }
  if (kO) {
    const r = await fetch('https://api.openai.com/v1/chat/completions', { method: 'POST', headers: { authorization: `Bearer ${kO}`, 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'gpt-4.1-mini', messages: [{ role: 'user', content: prompt }] }) });
    const j = await r.json(); if (!r.ok) throw new Error(j.error?.message || String(r.status));
    return j.choices?.[0]?.message?.content || '';
  }
  const r = await fetch('https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent', { method: 'POST', headers: { 'x-goog-api-key': kG, 'content-type': 'application/json' },
    body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }] }) });
  const j = await r.json(); if (!r.ok) throw new Error(j.error?.message || String(r.status));
  return (j.candidates?.[0]?.content?.parts || []).map((p) => p.text || '').join('');
}

// ---------- rotas ----------
// Monta o plano de estoque e enfileira um PUT por anúncio que precisa mudar.
// A fila (mlauth) só executa escrita com a trava geral e a da loja ligadas, então
// enfileirar aqui não envia nada por si só.
async function planoEstoque(ids) {
  const minimo = Number(await cfg('estoque_minimo_ativar')) || 5;
  const teto = Number(await cfg('estoque_teto')) || 0;
  const linhas = await q(`
    with anun as (
      select i.id, i.sku, i.status, i.sub_status, i.estoque, i.ativado_em, i.ml_user_id, split_part(i.sku,'_',1) pp
        from ml_itens i
       where i.ml_user_id = any($1::bigint[]) and i.status in ('active','paused')
    )
    select a.id, a.sku, a.status, a.sub_status, a.estoque, a.ativado_em, a.ml_user_id::text loja, a.pp,
           c.codigo, p.estoque_fornecedor, p.estoque_fornecedor_em
      from anun a
      left join pp_codigo c on c.pp = a.pp
      left join produtos p on p.codigo = c.codigo
     order by a.sku`, [ids]);
  const destino = (e) => (e < minimo ? 0 : teto > 0 ? Math.min(e, teto) : e);
  const mudar = [];
  const esperando = [];
  let iguais = 0, semCodigo = 0, semLeitura = 0, travados = 0;
  for (const l of linhas) {
    if (!l.codigo) { semCodigo++; continue; }
    if (l.estoque_fornecedor == null) { semLeitura++; continue; }
    // Três situações diferentes para um anúncio pausado:
    // 1) nunca foi ativado pelo portal (ativado_em nulo): está esperando a primeira subida.
    //    Entra na fila de primeira ativação assim que tiver estoque.
    // 2) já foi ativado e depois pausado à mão: TRAVA. Foi pausado por um motivo,
    //    e o estoque não reativa.
    // 3) pausado pelo próprio estoque (out_of_stock): volta sozinho quando o estoque voltar.
    const sub = String(l.sub_status || '');
    const pausadoAMao = l.status === 'paused' && sub.includes('paused_by_seller');
    if (pausadoAMao && l.ativado_em) { travados++; continue; }
    if (pausadoAMao && !l.ativado_em) {
      const e = Number(l.estoque_fornecedor);
      esperando.push({ id: l.id, sku: l.sku, loja: l.loja, codigo: l.codigo, estoque_fornecedor: e, pode: e >= minimo });
      continue;
    }
    const d = destino(Number(l.estoque_fornecedor)), atual = Number(l.estoque ?? 0);
    if (d === atual) { iguais++; continue; }
    mudar.push({ id: l.id, sku: l.sku, loja: l.loja, codigo: l.codigo, estoque_fornecedor: Number(l.estoque_fornecedor),
      atual, destino: d, lido_em: l.estoque_fornecedor_em,
      efeito: d === 0 ? 'pausa por falta de estoque' : atual === 0 ? 'volta a ficar ativo' : 'só muda a quantidade' });
  }
  return { minimo, teto, total: linhas.length, mudar, iguais, semCodigo, semLeitura, travados, esperando };
}

// Descrição de anúncio (texto simples, sem emoji) montada só com o que já está no título e na ficha do próprio anúncio.
// Monta o corpo do anúncio que vai para o Mercado Livre (POST /items), a partir de uma linha da planilha de carga
// ou do formulário "+ Novo anúncio". Fonte única: importação e cadastro individual montam exatamente o mesmo corpo.
// Campos exigidos pelo ML na criação (vistos nas recusas reais da fila): family_name, currency_id e available_quantity.
// Janela de 30 dias para a consulta de visitas por item. O Mercado Livre só aceita a data como AAAA-MM-DD
// (com hora devolve 400 "unknown date format") e 1 anúncio por chamada ("maximum amount of items to query is 1").
const DIAS_VISITAS = 30;
function janelaVisitas(dias = DIAS_VISITAS) {
  const ate = new Date(), de = new Date(Date.now() - dias * 864e5);
  return `date_from=${de.toISOString().slice(0, 10)}&date_to=${ate.toISOString().slice(0, 10)}`;
}
function montarCorpoAnuncio(l, cat) {
  const sku = String(l.sku || '').trim().slice(0, 60); // SKU fica como está (maiúsculas e minúsculas)
  const titulo = String(l.titulo || '').trim().slice(0, 200);
  const preco = numQtd(l.preco);
  if (!sku || !titulo || !(preco > 0)) return { erro: (sku || titulo || '?') + ': falta SKU, título ou preço' };
  const fotos = String(l.fotos || '').split(/[,;\s]+/).filter((x) => /^https:\/\//.test(x)).slice(0, 12);
  if (!fotos.length) return { erro: sku + ': sem foto' };
  const at = (id, v) => (v === undefined || v === null || v === '' || v === 'Selecionar' ? null : { id, value_name: String(v).slice(0, 255) });
  const comp = numQtd(l.comprimento);
  const corpo = {
    // conta no modelo User Products: o ML exige family_name (até 200) e monta o título a partir dele; "title" não é enviado
    family_name: titulo, category_id: cat, price: preco, currency_id: 'BRL', available_quantity: Math.max(1, Math.floor(numQtd(l.estoque) || 0)),
    buying_mode: 'buy_it_now', condition: /usad/i.test(l.condicao || '') ? 'used' : 'new', listing_type_id: /cl[aá]ssic/i.test(l.tipo || '') ? 'gold_special' : 'gold_pro',
    pictures: fotos.map((source) => ({ source })),
    description: { plain_text: String(l.descricao || '').slice(0, 50000) },
    shipping: { mode: 'me2', local_pick_up: false, free_shipping: /gr[aá]tis/i.test(l.frete || '') },
    sale_terms: [at('WARRANTY_TYPE', l.garantia_tipo), l.garantia_tempo ? at('WARRANTY_TIME', l.garantia_tempo + ' ' + (l.garantia_unid || 'dias')) : null].filter(Boolean),
    attributes: [at('BRAND', l.marca), at('PART_NUMBER', l.part_number || sku), at('SELLER_SKU', sku), at('MATERIAL', l.material), at('ORIGIN', l.origem), at('VEHICLE_PLACEMENT_SITE', l.lugar),
      comp ? { id: 'LENGTH', value_name: comp + ' ' + (l.comprimento_unid && l.comprimento_unid !== 'Selecionar' ? l.comprimento_unid : 'm') } : null, at('ITEM_CONDITION', 'Novo')].filter(Boolean),
  };
  return { sku, titulo, preco, fotos, corpo };
}
function montarDescricao(titulo, marca) {
  let t = String(titulo || '').replace(/\s+/g, ' ').trim();
  // Kit: o título é o do avulso com "Kit N - " na frente. Tira o prefixo, monta igual, e no fim
  // a abertura diz quantas peças e a quantidade deixa de ser 1 unidade.
  const km = /^Kit (\d+)\s*-\s*(.+)$/i.exec(t);
  const kit = km ? Number(km[1]) : 0;
  if (km) t = km[2];
  const tipos = [
    // alguns títulos trazem "- Carroceria" no lugar de "Para Carroceria" (corte para caber em 200 caracteres)
    [/^Borracha \(guarnição\)\s+(?:Para|-)\s+Carroceria \/ Coluna Da Porta (.+)$/i, 'Borracha de vedação (guarnição) da carroceria / coluna da porta'],
    [/^Borracha \(guarnição\) De Vedação Da Tampa Do Porta-malas (.+)$/i, 'Borracha de vedação (guarnição) da tampa do porta-malas'],
    [/^Borracha \(guarnição\) De Vedação Do Capô E Tampa Traseira \(porta-malas\) (.+)$/i, 'Borracha de vedação (guarnição) do capô e da tampa traseira (porta-malas)'],
  ];
  let peca = null, r = null;
  for (const [re, nome] of tipos) { const m = re.exec(t); if (m) { peca = nome; r = m[1]; break; } }
  if (!peca) return null;
  const lm = /\s+(Centerflex(?:\s+Premium)?)$/i.exec(r);
  const premium = !!lm && /premium/i.test(lm[1]);
  if (lm) r = r.slice(0, lm.index);
  const sm = /\s+(\d+(?:,\d+)?)\s?m$/i.exec(r);
  if (!sm) return null;
  const comprimento = sm[1];
  r = r.slice(0, sm.index);
  // último bloco de anos seguidos; o que vem antes é o veículo, o que vem depois é o perfil
  const re = /((?:\s(?:19|20)\d{2})+)(?=\s|$)/g; let ult = null, x;
  while ((x = re.exec(r))) ult = x;
  if (!ult) return null;
  const anos = ult[1].trim().split(/\s+/);
  let veic = r.slice(0, ult.index).trim(), cauda = r.slice(ult.index + ult[0].length).trim();
  let portas = null;
  for (const campo of ['veic', 'cauda']) {
    const s = campo === 'veic' ? veic : cauda; const pm = /(?:^|\s)([24])p(?=\s|$)/.exec(s);
    if (pm) { portas = pm[1]; const n = (s.slice(0, pm.index) + ' ' + s.slice(pm.index + pm[0].length)).replace(/\s+/g, ' ').trim(); if (campo === 'veic') veic = n; else cauda = n; }
  }
  if (!veic) return null;
  const lista = anos.length === 1 ? anos[0] : anos.slice(0, -1).join(', ') + ' e ' + anos[anos.length - 1];
  const faixa = anos.length === 1 ? anos[0] : `${anos[0]} a ${anos[anos.length - 1]}`;
  const L = [];
  L.push(`${kit ? `Kit com ${kit} peças — ` : ''}${peca} para ${veic}${portas ? ', ' + portas + ' portas' : ''}, anos ${faixa}.`, '');
  L.push('PARA QUAL VEÍCULO', `- Veículo e versões: ${veic}`);
  if (portas) L.push(`- Portas: ${portas} portas`);
  L.push(`- Anos: ${lista}`, '');
  L.push('SOBRE A PEÇA', `- Peça: ${peca}`, `- Marca: ${marca || 'Centerflex'}`);
  if (premium) L.push('- Linha: Premium');
  if (cauda) L.push(`- Modelo / perfil: ${cauda}`);
  L.push(`- Comprimento: ${comprimento} m`, '- Material: borracha',
    kit ? `- Quantidade: ${kit} unidades (kit com ${kit} borrachas iguais)` : '- Quantidade: 1 unidade',
    '- Produto novo, fabricado no Brasil', '- Garantia de fábrica: 90 dias', '');
  L.push('BRINDE', 'Acompanha 1 frasco de fluido limpador de para-brisa multiuso de 100 ml.', '');
  L.push('COMPATIBILIDADE', 'Confira na tabela de compatibilidade do anúncio se a peça serve no seu veículo. Em caso de dúvida, envie uma pergunta informando modelo, ano e número de portas.');
  return L.join('\n');
}

// Envio do ML (coleta/drop_off/cross_docking...) não aceita o anexo por pack: a nota entra pelo próprio envio quando ele estiver ready_to_ship + invoice_pending.
// Aqui só pede a leitura do envio; o mlauth envia o XML assim que o ML liberar (e já havendo nota autorizada).
async function aguardarEnvioNf(pd, pedidoId, modo) {
  if (!pd.envio) return 'não enviada: pedido sem envio no Mercado Livre (' + modo + ')';
  await q(`insert into ml_jobs(tipo, metodo, caminho, ml_user_id, referencia, status) select 'sync_envio_det','GET',$1,$2::bigint,$3,'pendente'
    where not exists (select 1 from ml_jobs where caminho=$1 and ml_user_id=$2::bigint and status in ('pendente','executando'))`, ['/shipments/' + pd.envio, pd.loja, String(pedidoId)]);
  return 'aguardando o envio (' + modo + ') liberar a nota no Mercado Livre; o portal envia o XML sozinho';
}
// Forma de pagamento da nota (tPag) a partir do meio de pagamento do pedido no ML, e bandeira do cartão (tBand)
// a partir do payment_method_id. Códigos conforme as tabelas do Portal Nacional da NF-e; o que não estiver nelas
// sai como 99 (Outros) com a descrição em xPag, que é o que o portal fazia para tudo até aqui.
const TPAG_POR_METODO = { credit_card: '03', debit_card: '04', bank_transfer: '17', account_money: '18', ticket: '15' };
const TBAND_POR_BANDEIRA = { visa: '01', debvisa: '01', master: '02', debmaster: '02', amex: '03', sorocred: '04', diners: '05', elo: '06', debelo: '06', hipercard: '07', hiper: '17', aura: '08', cabal: '09' };
// Lê o pagamento aprovado do pedido para montar o grupo de pagamento da nota. Não altera valor nenhum.
async function pagDoPedido(pedidoId) {
  const [x] = await q(`select x->>'metodo' metodo, x->>'bandeira' bandeira, x->>'autorizacao' autorizacao
      from ml_pedidos p, jsonb_array_elements(coalesce(p.dados->'pagamentos','[]'::jsonb)) x
      where p.id::text=$1 and x->>'status'='approved' order by (x->>'valor')::numeric desc nulls last limit 1`, [String(pedidoId)]);
  if (!x) return null;
  const tPag = TPAG_POR_METODO[String(x.metodo || '')] || '99';
  const tBand = TBAND_POR_BANDEIRA[String(x.bandeira || '').toLowerCase()] || (['03', '04'].includes(tPag) ? '99' : null);
  // xPag só vai com tPag 99: diz qual meio do ML era, para a contabilidade identificar depois
  return { tPag, tBand, cAut: x.autorizacao || null, xPag: 'Mercado Pago' + (x.metodo ? ' - ' + String(x.metodo).replace(/_/g, ' ') : '') };
}
// Por onde a nota de venda entra no ML, conforme o modo de envio do pedido:
// ESPERA  — o ML só aceita quando pede (ready_to_ship + invoice_pending); quem enfileira é o mlauth ao ler o envio.
// DIRETO  — Flex e Turbo (os dois com logistic_type self_service) e ME1 não passam por invoice_pending: o XML vai
//           assim que a nota é autorizada, pelo mesmo recurso de importação (/shipments/{id}/invoice_data).
// Qualquer outro caso, inclusive pedido sem envio do ML (retirada / a combinar), continua pelo anexo em
// /packs/{id}/fiscal_documents, que é o caminho que já funciona hoje e não muda.
const MODOS_NF_ESPERA = ['drop_off', 'xd_drop_off', 'cross_docking', 'fulfillment', 'xd_same_day'];
const MODOS_NF_DIRETO = ['self_service', 'me1'];
// Enfileira o envio do XML de uma nota JÁ autorizada. Nunca emite nota nem altera valor: a nota já está assinada aqui.
async function mandarNfAoMl(pd, pedidoId, nfeId, usuarioId) {
  const modo = String(pd.modo || pd.modo2 || '');
  if (MODOS_NF_ESPERA.includes(modo)) return aguardarEnvioNf(pd, pedidoId, modo);
  const porEnvio = !!pd.envio && MODOS_NF_DIRETO.includes(modo);
  const tipo = porEnvio ? 'nf_envio' : 'nf_ml';
  const caminho = porEnvio ? `/shipments/${pd.envio}/invoice_data/?siteId=MLB` : `/packs/${pd.pack || pedidoId}/fiscal_documents`;
  await q(`insert into ml_jobs(tipo, referencia, metodo, caminho, corpo, status, ml_user_id, usuario_id) select $6,$1,'POST',$2,$3::jsonb,'pendente',$4::bigint,$5
      where not exists (select 1 from ml_jobs where tipo in ('nf_ml','nf_envio') and referencia=$1 and status in ('pendente','executando','ok'))`,
    [String(pedidoId), caminho, JSON.stringify({ nfe_id: String(nfeId) }), pd.loja, usuarioId, tipo]);
  return porEnvio ? 'na fila para importar pelo envio (' + modo + ')' : 'na fila para enviar ao Mercado Livre';
}
async function enfileirarEstoqueMl(ids, soLoja) {
  const p = await planoEstoque(ids);
  const alvo = soLoja ? p.mudar.filter((m) => m.loja === soLoja) : p.mudar;
  let criados = 0, jaNaFila = 0;
  for (const m of alvo) {
    // não duplica: se já existe job pendente de estoque para este anúncio, deixa quieto
    const [ja] = await q(`select 1 from ml_jobs where tipo='estoque' and referencia=$1 and status in ('pendente','executando') limit 1`, [String(m.id)]);
    if (ja) { jaNaFila++; continue; }
    await q(`insert into ml_jobs (tipo, referencia, metodo, caminho, corpo, status, ml_user_id)
             values ('estoque', $1, 'PUT', $2, $3::jsonb, 'pendente', $4::bigint)`,
      [String(m.id), '/items/' + m.id, JSON.stringify({ available_quantity: m.destino }), m.loja]);
    criados++;
  }
  return { ok: true, criados, ja_na_fila: jaNaFila, mudancas: alvo.length,
    pausar: alvo.filter((m) => m.destino === 0).length, reativar: alvo.filter((m) => m.atual === 0 && m.destino > 0).length };
}

// Fotos do fornecedor: a VTEX troca o endereço da imagem quando atualiza o produto, e o anúncio
// fica com a foto quebrada (o Mercado Livre pausa com picture_download_pending). Relê os endereços
// atuais no catálogo e, para quem mudou, reenvia a lista de fotos.
// A capa é sempre a primeira foto do rascunho (arte nossa, hospedada no nosso repositório).
async function planoFotos(ids, soEste) {
  const [f] = await q(`select nome, api_base from fornecedores
    where api_tipo='vtex' and api_base is not null and ($1::text is null or nome=$1) order by nome limit 1`, [soEste || null]);
  if (!f) return { erro: 'Nenhum fornecedor com fonte VTEX configurada. Configure o endereço da loja em Produtos e fornecedores.' };
  const linhas = await q(`select i.id, i.ml_user_id::text loja, i.sku, c.codigo, r.corpo->'pictures' fotos
    from ml_itens i
    join lojas lj on lj.ml_user_id = i.ml_user_id
    join rascunhos r on r.sku = i.sku and r.dono_id = lj.dono_id and coalesce(r.dados->>'loja', i.ml_user_id::text) = i.ml_user_id::text
    join pp_codigo c on c.pp = split_part(i.sku, '_', 1) and c.dono_id = lj.dono_id
    where i.ml_user_id::text = any($1::text[]) and i.status <> 'closed'
      and jsonb_array_length(coalesce(r.corpo->'pictures','[]'::jsonb)) > 1`, [ids]);
  if (!linhas.length) return { fornecedor: f.nome, mudar: [], codigos: 0 };
  // uma consulta por código, não por anúncio: os anúncios compartilham as mesmas fotos
  const codigos = [...new Set(linhas.map((l) => l.codigo))];
  const fotosDe = {}, semResposta = [];
  for (const c of codigos) {
    const r = await vtexSkuDoCodigo(f.api_base, c);
    if (r.erro === 429) { await espera(60000); }
    if (r.fotos && r.fotos.length) fotosDe[c] = r.fotos; else semResposta.push(c);
    await espera(120);
  }
  const mudar = [];
  for (const l of linhas) {
    const novas = fotosDe[l.codigo];
    if (!novas || !novas.length) continue;
    const atuais = (l.fotos || []).map((p) => String(p.source || ''));
    const capa = atuais[0];
    if (!capa) continue;
    const doFornecedor = atuais.slice(1);
    // só mexe quando o endereço realmente mudou
    const igual = doFornecedor.length === novas.length && doFornecedor.every((u, i) => u === novas[i]);
    if (igual) continue;
    mudar.push({ id: l.id, loja: l.loja, sku: l.sku, codigo: l.codigo, pictures: [capa, ...novas] });
  }
  return { fornecedor: f.nome, codigos: codigos.length, sem_resposta: semResposta.length, mudar };
}

async function enfileirarFotosMl(ids, soEste) {
  const p = await planoFotos(ids, soEste);
  if (p.erro) return p;
  let criados = 0, jaNaFila = 0;
  for (const m of p.mudar) {
    const [ja] = await q(`select 1 from ml_jobs where tipo='fotos' and referencia=$1 and status in ('pendente','executando') limit 1`, [String(m.id)]);
    if (ja) { jaNaFila++; continue; }
    await q(`insert into ml_jobs (tipo, referencia, metodo, caminho, corpo, status, ml_user_id)
             values ('fotos', $1, 'PUT', $2, $3::jsonb, 'pendente', $4::bigint)`,
      [String(m.id), '/items/' + m.id, JSON.stringify({ pictures: m.pictures.map((source) => ({ source })) }), m.loja]);
    criados++;
  }
  return { ok: true, fornecedor: p.fornecedor, codigos: p.codigos, sem_resposta: p.sem_resposta, anuncios: p.mudar.length, criados, ja_na_fila: jaNaFila };
}

// Rodada automática: lê o estoque do fornecedor e, se o parâmetro estiver ligado, enfileira o envio.
async function estoqueAuto() {
  const ligado = (await cfg('estoque_sync_ml')) === 'sim';
  const donos = (await q(`select distinct dono_id::text d from fornecedores where api_tipo='vtex' and api_base is not null`)).map((x) => x.d);
  if (!donos.length) return { ok: true, aviso: 'nenhum fornecedor com fonte configurada' };
  const leitura = await consultarEstoqueFornecedor(donos, null, 0);
  if (!ligado) return { ok: true, leitura, envio: 'desligado no Admin' };
  const lojas = (await q(`select ml_user_id::text m from lojas where desconectada_em is null`)).map((x) => x.m);
  // primeiro sobe quem nunca foi ativado e agora tem estoque, depois acerta as quantidades
  const primeira = await enfileirarPrimeiraAtivacao(lojas);
  const envio = await enfileirarEstoqueMl(lojas, null);
  return { ok: true, leitura, primeira_ativacao: primeira, envio };
}

// Primeira ativação: anúncio que o portal nunca ativou e que já tem estoque.
// Não mexe em quem já foi ativado e depois pausado à mão — esse é trava.
async function enfileirarPrimeiraAtivacao(ids) {
  const minimo = Number(await cfg('estoque_minimo_ativar')) || 5;
  const l = await q(`
    with anun as (
      select i.id, i.ml_user_id, i.sub_status, i.ativado_em, split_part(i.sku,'_',1) pp
        from ml_itens i where i.ml_user_id = any($1::bigint[]) and i.status='paused'
    )
    select a.id, a.ml_user_id::text loja, p.estoque_fornecedor
      from anun a
      left join pp_codigo c on c.pp = a.pp
      left join produtos p on p.codigo = c.codigo
     where a.sub_status like '%paused_by_seller%' and a.ativado_em is null`, [ids]);
  const alvo = l.filter((x) => Number(x.estoque_fornecedor ?? 0) >= minimo);
  let criados = 0, jaNaFila = 0;
  for (const x of alvo) {
    const [ja] = await q(`select 1 from ml_jobs where tipo='ativar' and referencia=$1 and status in ('pendente','executando') limit 1`, [String(x.id)]);
    if (ja) { jaNaFila++; continue; }
    await q(`insert into ml_jobs (tipo, referencia, metodo, caminho, corpo, status, ml_user_id)
             values ('ativar', $1, 'PUT', $2, $3::jsonb, 'pendente', $4::bigint)`,
      [String(x.id), '/items/' + x.id, JSON.stringify({ status: 'active' }), x.loja]);
    criados++;
  }
  return { criados, ja_na_fila: jaNaFila, esperando: l.length, sem_estoque_ainda: l.length - alvo.length, minimo };
}

// ===== Estoque do fornecedor pela loja VTEX =====
// Caminho escolhido em 11/12: a busca pública de catálogo devolve só uma estimativa de estoque
// (a VTEX arredonda por ordem de grandeza desde set/2024), então a quantidade real sai da
// simulação de carrinho: pede-se muito de cada SKU e a resposta diz quanto dá para comprar.
const VTEX_LOTE = 20;          // SKUs por simulação
const VTEX_PEDE = 999;         // quantidade pedida para descobrir o teto
const espera = (ms) => new Promise((r) => setTimeout(r, ms));

async function vtexSkuDoCodigo(base, codigo) {
  const r = await fetch(`${base}/api/catalog_system/pub/products/search?fq=alternateIds_RefId:${encodeURIComponent(codigo)}`, { headers: { accept: 'application/json' } });
  if (r.status === 429) return { erro: 429 };
  if (!r.ok) return { erro: r.status };
  const l = await r.json().catch(() => []);
  const it = (l[0] || {}).items || [];
  if (!it.length) return { sku: null, fotos: [] };
  // a VTEX troca o id da imagem quando o produto é atualizado, então o endereço antigo passa a dar 404
  const fotos = (it[0].images || []).map((x) => String(x.imageUrl || '').split('?')[0]).filter((x) => /^https:\/\//.test(x));
  return { sku: String(it[0].itemId), fotos };
}

async function vtexSimular(base, skus) {
  const corpo = { items: skus.map((id) => ({ id: String(id), quantity: VTEX_PEDE, seller: '1' })), country: 'BRA' };
  const r = await fetch(`${base}/api/checkout/pub/orderForms/simulation`, {
    method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify(corpo),
  });
  if (r.status === 429) return { erro: 429, espera: Number(r.headers.get('retry-after')) || 60 };
  if (!r.ok) return { erro: r.status };
  const d = await r.json().catch(() => ({}));
  const fora = new Set(((d.logisticsInfo || []).length ? [] : skus));
  const qtd = {};
  for (const i of d.items || []) if (i.id) qtd[String(i.id)] = Number(i.quantity || 0);
  // SKU que a simulação devolve com quantidade 0, ou nem devolve, está sem estoque
  for (const s of skus) if (qtd[String(s)] == null) qtd[String(s)] = 0;
  return { qtd, fora };
}

async function consultarEstoqueFornecedor(donos, soEste, limite) {
  const forn = await q(`select dono_id::text dono, nome, api_tipo, api_base, estoque_auto from fornecedores
    where dono_id = any($1::bigint[]) and api_tipo='vtex' and api_base is not null and ($2::text is null or nome=$2)`, [donos, soEste]);
  if (!forn.length) return { erro: 'Nenhum fornecedor com fonte VTEX configurada. Configure o endereço da loja em Produtos e fornecedores.' };
  const saida = [];
  for (const f of forn) {
    const prods = await q(`select p.codigo from produtos p
      where p.dono_id=$1::bigint and p.fornecedor=$2 and coalesce(p.estoque_auto, $3::boolean, false)
      order by p.codigo` + (limite > 0 ? ` limit ${Math.min(limite, 2000)}` : ''), [f.dono, f.nome, f.estoque_auto]);
    const codigos = prods.map((p) => p.codigo);
    if (!codigos.length) { saida.push({ fornecedor: f.nome, lidos: 0, aviso: 'Nenhum produto com consulta automática ligada.' }); continue; }
    // código do fabricante -> SKU da loja
    const skuDe = {}, semSku = [];
    for (const c of codigos) {
      const r = await vtexSkuDoCodigo(f.api_base, c);
      if (r.erro === 429) { await espera(60000); }
      if (r.sku) skuDe[c] = r.sku; else semSku.push(c);
      await espera(120);
    }
    const skus = Object.values(skuDe);
    const qtdPorSku = {};
    for (let i = 0; i < skus.length; i += VTEX_LOTE) {
      const lote = skus.slice(i, i + VTEX_LOTE);
      const r = await vtexSimular(f.api_base, lote);
      if (r.erro === 429) { await espera((r.espera || 60) * 1000); i -= VTEX_LOTE; continue; }
      if (r.erro) { await q(`update fornecedores set ultima_consulta=now(), ultimo_status=$3 where dono_id=$1 and nome=$2`, [f.dono, f.nome, 'erro ' + r.erro]); return { erro: `A loja respondeu ${r.erro}.` }; }
      Object.assign(qtdPorSku, r.qtd);
      await espera(400);
    }
    // grava o que veio
    let gravados = 0;
    for (const [cod, sku] of Object.entries(skuDe)) {
      const qt = Number(qtdPorSku[sku] ?? 0);
      await q(`update produtos set estoque_fornecedor=$3, estoque_fornecedor_em=now() where dono_id=$1::bigint and codigo=$2`, [f.dono, cod, qt]);
      gravados++;
    }
    const st = `${gravados} código(s) lido(s)` + (semSku.length ? `, ${semSku.length} sem produto na loja` : '');
    await q(`update fornecedores set ultima_consulta=now(), ultimo_status=$3 where dono_id=$1 and nome=$2`, [f.dono, f.nome, st]);
    saida.push({ fornecedor: f.nome, lidos: gravados, sem_produto_na_loja: semSku, status: st });
  }
  return { ok: true, resultado: saida };
}

// ---------- clonar: copiar produtos e anúncios entre lojas conectadas (só dentro do portal) ----------
// Clonar não envia nada ao Mercado Livre. O anúncio clonado vira um rascunho da loja de destino, no mesmo formato dos
// rascunhos do Cadastro via API, e é publicado por lá. O que vai junto (descrição, compatibilidade e fiscal) fica em
// rascunhos.dados.clone e a fila grava sozinha depois que o anúncio é criado (ver mlauth, "rascunho clonado").
// Um rascunho por dono, SKU e loja de destino: troca a chave única antiga (dono, SKU) por (dono, SKU, loja).
// Se a troca não puder ser feita, tudo segue como antes e só fica de fora o clone de um SKU que o dono já tem em rascunho.
let rascunhoPorLoja = null;
async function garantirRascunhoPorLoja() {
  if (rascunhoPorLoja !== null) return rascunhoPorLoja;
  try {
    await q(`create unique index if not exists rascunhos_dono_sku_loja_key on rascunhos (dono_id, sku, (coalesce(dados->>'loja','')))`);
    await q(`alter table rascunhos drop constraint if exists rascunhos_dono_id_sku_key`);
    rascunhoPorLoja = true;
  } catch (e) { console.error('rascunho por loja', e.message); rascunhoPorLoja = false; }
  return rascunhoPorLoja;
}
const alvoRascunho = async () => ((await garantirRascunhoPorLoja()) ? `(dono_id, sku, (coalesce(dados->>'loja','')))` : '(dono_id, sku)');
const CRIADOS_SQL = `tipo in ('criar_pausado','criar_ativo') and status='ok'`;
const ITEM_DA_RESPOSTA = `substring(resposta from '"id":"(MLB[0-9]+)"')`;
const DIAS_SINCRONIZADA = 3;
// origem e destino: lê na origem com nível de gerente; clona para o destino só dono/sócio
async function parClone(u, origem, destino) {
  origem = String(origem || '').replace(/\D/g, ''); destino = String(destino || '').replace(/\D/g, '');
  if (!origem || !destino) return { erro: 'Escolha a loja de origem e a loja de destino.' };
  if (origem === destino) return { erro: 'A loja de destino tem que ser diferente da loja de origem.' };
  if ((await nivelLoja(u.uid, origem)) < 3) return { erro: 'Você não gerencia a loja de origem.' };
  if ((await nivelLoja(u.uid, destino)) < 5) return { erro: 'Só dono ou sócio da loja de destino pode clonar para ela.' };
  const ls = await q(`select ml_user_id::text id, dono_id::text dono, coalesce(apelido, ml_user_id::text) apelido, desconectada_em from lojas where ml_user_id = any($1::bigint[])`, [[origem, destino]]);
  const o = ls.find((x) => x.id === origem), d = ls.find((x) => x.id === destino);
  if (!o || !d) return { erro: 'Loja não encontrada.' };
  if (d.desconectada_em) return { erro: `A loja ${d.apelido} está desconectada do Mercado Livre. Conecte de novo em Empresas e lojas.` };
  return { origem, destino, o, d };
}
// SKU do anúncio → produto no cadastro de um dono (mesma ordem do custo: PP pela base, PP pelo SKU inteiro, vínculo de SKU, o próprio SKU)
const PRODUTO_DO_SKU = (dono, sku) => `(select p.codigo from produtos p where p.dono_id=${dono} and upper(p.codigo) = upper(coalesce(
    (select c.codigo from pp_codigo c where c.dono_id=${dono} and upper(c.pp)=upper(split_part(${sku},'_',1)) limit 1),
    (select c.codigo from pp_codigo c where c.dono_id=${dono} and upper(c.pp)=upper(${sku}) limit 1),
    (select m.codigo from sku_mapa m where m.dono_id=${dono} and upper(m.sku)=upper(${sku}) limit 1), ${sku})) limit 1)`;
const HORAS_VENDAS = 24;
// Loja 100% cadastrada (regra do dono, 22/12/2026): para clonar anúncios, a loja precisa ter no portal tudo o que tem no
// Mercado Livre em três frentes — anúncios, vendas e produtos. Financeiro e DRE ficam fora da trava.
//  anúncios: na lista de sincronização, sem varredura em andamento e nenhum ativo/pausado sem leitura há mais de 3 dias;
//  vendas:   última leitura de vendas nas últimas 24 horas e nada parado na fila;
//  produtos: todo anúncio ativo ou pausado amarrado a um produto do cadastro do dono da loja.
async function cadastroLojas(lojas) {
  const lista = await lojasSyncPortal();
  const r = await q(`select l.ml_user_id::text id, l.dono_id::text dono, coalesce(l.apelido, l.ml_user_id::text) apelido,
      (select count(*)::int from ml_itens i where i.ml_user_id=l.ml_user_id and i.status in ('active','paused')) anuncios,
      (select count(*)::int from ml_itens i where i.ml_user_id=l.ml_user_id and i.status in ('active','paused') and coalesce(i.sincronizado_em, 'epoch') < now() - make_interval(days => ${DIAS_SINCRONIZADA})) atrasados,
      (select count(*)::int from ml_jobs j where j.ml_user_id=l.ml_user_id and j.tipo in ('sync_itens_ids','sync_itens_limpar') and j.status in ('pendente','executando')) varrendo,
      exists (select 1 from app_config c where c.chave = 'sync_varredura_' || l.ml_user_id) varreu,
      (select max(j.concluido_em) from ml_jobs j where j.ml_user_id=l.ml_user_id and j.tipo='sync_pedidos' and j.status='ok') vendas_em,
      (select count(*)::int from ml_jobs j where j.ml_user_id=l.ml_user_id and j.tipo in ('sync_pedidos','sync_pedido') and j.status in ('pendente','executando')) vendas_fila,
      (select count(*)::int from ml_itens i where i.ml_user_id=l.ml_user_id and i.status in ('active','paused') and coalesce(trim(i.sku),'')='') sem_sku,
      (select coalesce(sum(s.n),0)::int from (select i.sku, count(*) n from ml_itens i where i.ml_user_id=l.ml_user_id and i.status in ('active','paused') and coalesce(trim(i.sku),'')<>'' group by i.sku) s
        where ${PRODUTO_DO_SKU('l.dono_id', 's.sku')} is null) sem_produto
    from lojas l where l.ml_user_id = any($1::bigint[])`, [lojas]);
  return r.map((x) => { const naLista = lista.includes(x.id);
    const an = !naLista ? 'a loja ainda não está liberada para sincronizar' : x.varrendo ? 'a sincronização está em andamento' : x.atrasados ? `${x.atrasados} anúncio(s) sem leitura há mais de ${DIAS_SINCRONIZADA} dias`
      : !x.anuncios && !x.varreu ? 'a loja ainda não foi sincronizada' : '';
    const ve = !naLista ? 'a loja ainda não está liberada para sincronizar' : x.vendas_fila ? 'a leitura de vendas está em andamento'
      : !x.vendas_em || Date.now() - new Date(x.vendas_em).getTime() > HORAS_VENDAS * 3600e3 ? `vendas sem leitura há mais de ${HORAS_VENDAS} horas` : '';
    const pr = x.sem_produto || x.sem_sku ? [x.sem_produto ? `${x.sem_produto} anúncio(s) sem produto no cadastro` : '', x.sem_sku ? `${x.sem_sku} anúncio(s) sem SKU no Mercado Livre` : ''].filter(Boolean).join(' e ') : '';
    return { id: x.id, apelido: x.apelido, na_lista: naLista, total_anuncios: x.anuncios, sem_produto: x.sem_produto, sem_sku: x.sem_sku, vendas_em: x.vendas_em,
      anuncios: { ok: !an, motivo: an }, vendas: { ok: !ve, motivo: ve }, produtos: { ok: !pr, motivo: pr }, ok: !an && !ve && !pr,
      motivo: [an && 'anúncios: ' + an, ve && 'vendas: ' + ve, pr && 'produtos: ' + pr].filter(Boolean).join('; ') }; });
}
const soAlfaNum = (v) => String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
// A "volta": monta o cadastro de produtos a partir dos anúncios da loja que ainda não têm produto.
// O SKU do anúncio não muda; o portal só amarra o SKU a um produto (vínculo de SKU).
//  - peça de fornecedor que já está cadastrada em alguma loja que a pessoa gerencia (mesmo número de peça): aproveita o código do fornecedor;
//  - peça que não existe em cadastro nenhum: produto novo, código = número de peça do anúncio (ou o SKU, se não houver), fornecedor = marca do anúncio, sem custo.
async function planoProdutosDosAnuncios(uid, loja, donoLoja) {
  const anuncios = await q(`select i.sku, count(*)::int n, min(i.titulo) titulo,
      (array_remove(array_agg((select x->>'v' from jsonb_array_elements(case when jsonb_typeof(i.dados->'attributes')='array' then i.dados->'attributes' else '[]'::jsonb end) x where x->>'id'='PART_NUMBER' limit 1)), null))[1] pn,
      (array_remove(array_agg((select x->>'v' from jsonb_array_elements(case when jsonb_typeof(i.dados->'attributes')='array' then i.dados->'attributes' else '[]'::jsonb end) x where x->>'id'='GTIN' limit 1)), null))[1] gtin,
      (array_remove(array_agg((select x->>'v' from jsonb_array_elements(case when jsonb_typeof(i.dados->'attributes')='array' then i.dados->'attributes' else '[]'::jsonb end) x where x->>'id'='BRAND' limit 1)), null))[1] marca
    from ml_itens i where i.ml_user_id=$1 and i.status in ('active','paused') and coalesce(trim(i.sku),'')<>'' and ${PRODUTO_DO_SKU('$2::bigint', 'i.sku')} is null group by i.sku order by i.sku`, [loja, donoLoja]);
  const donos = [...new Set([String(donoLoja), ...(await donosDo(uid, 3))])];
  const prods = await q(`select dono_id::text dono, fornecedor, codigo, marca from produtos where dono_id = any($1::bigint[])`, [donos]);
  // o cadastro do próprio dono vem primeiro: se a peça já está nele, só falta o vínculo
  prods.sort((a, b) => (a.dono === String(donoLoja) ? 0 : 1) - (b.dono === String(donoLoja) ? 0 : 1));
  const porCodigo = new Map(), fornDaMarca = new Map();
  for (const p of prods) { const k = soAlfaNum(p.codigo); if (k && !porCodigo.has(k)) porCodigo.set(k, p); const m = soAlfaNum(p.marca); if (m && !fornDaMarca.has(m)) fornDaMarca.set(m, p.fornecedor); }
  const vinculos = [], copiar = new Map(), novos = new Map();
  let anunciosCasam = 0, anunciosNovos = 0;
  for (const a of anuncios) {
    const achado = a.pn ? porCodigo.get(soAlfaNum(a.pn)) : null;
    if (achado) {
      anunciosCasam += a.n;
      if (achado.dono !== String(donoLoja)) copiar.set(achado.dono + '\u0001' + achado.fornecedor + '\u0001' + achado.codigo, achado);
      vinculos.push({ sku: a.sku, codigo: achado.codigo, fornecedor: achado.fornecedor, titulo: a.titulo });
    } else {
      anunciosNovos += a.n;
      const codigo = String(a.pn || a.sku).trim().slice(0, 60), marca = String(a.marca || '').trim().slice(0, 80);
      const fornecedor = (fornDaMarca.get(soAlfaNum(marca)) || marca || 'Sem fornecedor').slice(0, 80);
      const k = fornecedor + '\u0001' + codigo;
      if (!novos.has(k)) novos.set(k, { fornecedor, codigo, nome: String(a.titulo || codigo).slice(0, 200), marca: marca || null, ean: /^\d{8,14}$/.test(String(a.gtin || '')) ? a.gtin : null });
      vinculos.push({ sku: a.sku, codigo, fornecedor, titulo: a.titulo });
    }
  }
  return { skus: anuncios.length, anuncios_casam: anunciosCasam, anuncios_novos: anunciosNovos, vinculos, copiar: [...copiar.values()], novos: [...novos.values()] };
}
const MEDIDAS_EMBALAGEM = ['SELLER_PACKAGE_HEIGHT', 'SELLER_PACKAGE_WIDTH', 'SELLER_PACKAGE_LENGTH', 'SELLER_PACKAGE_WEIGHT'];
// ---------- fotos do clone: confere se cada arquivo ainda existe ----------
// O rascunho leva o endereço da foto, não a foto. Se o arquivo saiu do repositório de imagens, o ML cria o anúncio sem ela e não dá erro.
// Foi o que deixou 217 anúncios da UNI PLACE sem capa em 29/12/2026.
const REPO_IMAGENS = 'https://raw.githubusercontent.com/Tony-Re1s/pecaepronto-imagens/';
// última versão do repositório antes de as capas sem número de portas saírem de capas/ (09/12/2026); anúncios antigos ainda apontam para elas
const IMAGENS_ANTES_0912 = '0409369d03e1494029b2d0122778878ce280f60c';
const fotosVistas = new Map(); // endereço -> { existe, em }; evita repetir a conferência entre o resumo e a gravação
async function fotoExiste(url) {
  const v = fotosVistas.get(url);
  if (v && Date.now() - v.em < 10 * 60e3) return v.existe;
  let r;
  try { r = await fetch(url, { method: 'HEAD', signal: AbortSignal.timeout(5000) }); } catch { return true; } // sem resposta não é prova de que sumiu
  const existe = r.status !== 404 && r.status !== 410;
  if (r.ok || !existe) { if (fotosVistas.size > 5000) fotosVistas.clear(); fotosVistas.set(url, { existe, em: Date.now() }); }
  return existe;
}
// troca a foto que saiu de main pela versão antiga do mesmo arquivo; sem nenhuma das duas, o anúncio não é clonado e o motivo aparece no resumo
async function conferirFotos(montados) {
  const fontes = [...new Set(montados.filter((m) => !m.erro).flatMap((m) => m.corpo.pictures.map((f) => f && f.source)).filter((x) => /^https?:\/\//.test(x || '')))];
  const vale = new Map();
  let prox = 0;
  await Promise.all(Array.from({ length: 15 }, async () => {
    while (prox < fontes.length) {
      const url = fontes[prox++];
      if (await fotoExiste(url)) { vale.set(url, url); continue; }
      const antiga = url.startsWith(REPO_IMAGENS + 'main/') ? url.replace(REPO_IMAGENS + 'main/', REPO_IMAGENS + IMAGENS_ANTES_0912 + '/') : null;
      vale.set(url, antiga && await fotoExiste(antiga) ? antiga : null);
    }
  }));
  return montados.map((m) => {
    if (m.erro) return m;
    const sumiu = m.corpo.pictures.find((f) => f && f.source && vale.get(f.source) === null);
    if (sumiu) return { item: m.item, erro: 'foto não encontrada: ' + decodeURIComponent(String(sumiu.source).split('/').pop()).slice(0, 80) };
    m.corpo.pictures = m.corpo.pictures.map((f) => (f && f.source && vale.get(f.source) ? { ...f, source: vale.get(f.source) } : f));
    return m;
  });
}
// monta, para cada anúncio da origem criado pelo portal, o rascunho completo: corpo do anúncio e o que vai depois dele
async function montarClones(origem, ids) {
  const itens = await q(`select id, titulo, sku, preco, estoque, tipo_anuncio, frete_gratis, dados->'attributes' ficha from ml_itens where ml_user_id=$1 and id = any($2::text[]) and status in ('active','paused')`, [origem, ids]);
  if (!itens.length) return [];
  const skus = [...new Set(itens.map((i) => i.sku).filter(Boolean))];
  const criacao = new Map();
  for (const c of await q(`select ${ITEM_DA_RESPOSTA} item, corpo from ml_jobs where ml_user_id=$1 and ${CRIADOS_SQL} and referencia = any($2::text[]) order by id`, [origem, skus])) if (c.item && c.corpo) criacao.set(c.item, c.corpo);
  const fiscal = new Map();
  for (const f of await q(`select distinct on (referencia) referencia sku, corpo from ml_jobs where ml_user_id=$1 and tipo='fiscal_ml' and status='ok' and referencia = any($2::text[]) order by referencia, id desc`, [origem, skus])) fiscal.set(f.sku, f.corpo);
  // o que o portal mudou no anúncio depois de criar (fotos, ficha, título, descrição e compatibilidade), na ordem em que aconteceu
  const depois = await q(`select tipo, referencia, caminho, corpo from ml_jobs where ml_user_id=$1 and status='ok'
      and tipo in ('fotos','editar_fotos','editar_ficha','titulo','titulo_familia','descricao','compat_aplicar','compat_trocar')
      and (referencia = any($2::text[]) or caminho = any($3::text[])) order by id`, [origem, itens.map((i) => i.id), itens.map((i) => '/items/' + i.id)]);
  const porItem = new Map();
  for (const j of depois) { const id = /^MLB\d+$/.test(j.referencia || '') ? j.referencia : (String(j.caminho || '').match(/^\/items\/(MLB\d+)/) || [])[1]; if (!id) continue; if (!porItem.has(id)) porItem.set(id, []); porItem.get(id).push(j); }
  const saida = [];
  for (const i of itens) {
    const sku = String(i.sku || '').trim();
    if (!sku) { saida.push({ item: i.id, erro: 'sem SKU' }); continue; }
    const preco = Number(i.preco);
    if (!(preco > 0)) { saida.push({ item: i.id, erro: 'sem preço' }); continue; }
    const orig = criacao.get(i.id);
    // só o anúncio criado pelo portal tem tudo guardado; os outros não dá para clonar completo
    if (!orig) { saida.push({ item: i.id, erro: 'não foi criado pelo portal' }); continue; }
    const corpo = JSON.parse(JSON.stringify(orig));
    let descricao = corpo.description && corpo.description.plain_text ? String(corpo.description.plain_text) : null;
    const compat = new Set();
    for (const j of porItem.get(i.id) || []) { const c = j.corpo || {};
      if ((j.tipo === 'fotos' || j.tipo === 'editar_fotos') && Array.isArray(c.pictures) && c.pictures.length) corpo.pictures = c.pictures;
      if (j.tipo === 'editar_ficha' && Array.isArray(c.attributes)) for (const a of c.attributes) { if (!a || !a.id) continue; corpo.attributes = (corpo.attributes || []).filter((x) => x.id !== a.id); corpo.attributes.push(a); }
      if ((j.tipo === 'titulo' || j.tipo === 'titulo_familia') && c.family_name) corpo.family_name = String(c.family_name).slice(0, 200);
      if (j.tipo === 'descricao' && c.plain_text) descricao = String(c.plain_text);
      if (j.tipo === 'compat_aplicar' || j.tipo === 'compat_trocar') {
        for (const p of (c.delete && c.delete.products) || []) if (p && p.id) compat.delete(String(p.id));
        for (const p of [...(c.products || []), ...((c.create && c.create.products) || [])]) if (p && p.id) compat.add(String(p.id));
      } }
    // o que vale é o anúncio como está hoje: preço, tipo e frete grátis da última leitura; estoque no mínimo 1 (o ML não cria com zero)
    corpo.price = preco;
    corpo.available_quantity = Math.max(1, Math.floor(Number(i.estoque) || 0));
    if (i.tipo_anuncio) corpo.listing_type_id = i.tipo_anuncio; else if (!corpo.listing_type_id) corpo.listing_type_id = 'gold_pro';
    if (i.frete_gratis != null && corpo.shipping) corpo.shipping.free_shipping = !!i.frete_gratis;
    corpo.attributes = (corpo.attributes || []).filter((a) => a.id !== 'SELLER_SKU'); corpo.attributes.push({ id: 'SELLER_SKU', value_name: sku.slice(0, 60) });
    // medidas da embalagem: não estão no corpo da criação, só no anúncio lido depois; sem elas o ML recusa (400 item.attribute.missing.seller.package.dimensions)
    for (const m of MEDIDAS_EMBALAGEM) { if (corpo.attributes.some((a) => a.id === m && a.value_name)) continue;
      const v = ((Array.isArray(i.ficha) ? i.ficha : []).find((a) => a && a.id === m) || {}).v;
      if (v) { corpo.attributes = corpo.attributes.filter((a) => a.id !== m); corpo.attributes.push({ id: m, value_name: String(v) }); } }
    if (!descricao) descricao = montarDescricao(corpo.family_name, ((corpo.attributes || []).find((a) => a.id === 'BRAND') || {}).value_name) || null;
    if (descricao) corpo.description = { plain_text: descricao.slice(0, 50000) }; else delete corpo.description;
    if (!Array.isArray(corpo.pictures) || !corpo.pictures.length) { saida.push({ item: i.id, erro: 'sem fotos' }); continue; }
    saida.push({ item: i.id, sku, titulo: corpo.family_name, preco, corpo, extras: { origem_loja: origem, origem_item: i.id, descricao, compat: [...compat], fiscal: fiscal.get(sku) || null } });
  }
  return conferirFotos(saida);
}
const ROTAS = {
  async 'GET /api/config'() {
    return { google_client_id: (await seg('google_client_id')) || null };
  },
  async 'GET /api/me'(u) {
    const [me] = await q('select id, email, nome, admin_sistema from usuarios where id=$1', [u.uid]);
    return { ...me, lojas: await lojasDo(u.uid) };
  },
  async 'GET /api/painel'(u, url) {
    const lojas = await lojasDo(u.uid, u.loja);
    const ids = lojas.map((l) => l.id);
    const [et] = await q(`select count(*) filter (where status in ('confirmada','corrigida'))::int gravadas,
        count(*) filter (where status='lida')::int a_conferir, count(*) filter (where status in ('corrigir','erro'))::int problema,
        count(distinct codigo) filter (where status in ('confirmada','corrigida'))::int codigos
        from etiquetas e join bot_usuarios b on b.chat_id=e.chat_id where b.ml_user_id = any($1::bigint[])`, [ids]);
    const [cat] = await q('select count(*)::int codigos, coalesce(sum(qtd_anuncios),0)::int anuncios from catalogo_anunciado where ml_user_id = any($1::bigint[])', [ids]);
    const [fila] = await q(`select count(*) filter (where status='pendente')::int pendentes, count(*) filter (where status='bloqueado')::int bloqueados,
        count(*) filter (where status='erro')::int erros, count(*) filter (where concluido_em > now()-interval '1 hour')::int ultima_hora
        from ml_jobs where ml_user_id = any($1::bigint[])`, [ids]);
    const [ev] = await q(`select count(*)::int hoje, max(recebido_em) ultimo from ml_eventos where user_id = any($1::bigint[]) and recebido_em > now()-interval '1 day'`, [ids]);
    const [trava] = await q(`select valor from app_config where chave='fila_escrita_ativa'`);
    return { lojas, etiquetas: et, catalogo: cat, fila, eventos: ev, escrita_global: trava?.valor === 'sim' };
  },
  async 'GET /api/etiquetas'(u) {
    // cada usuário vê só as etiquetas enviadas para as lojas a que ele tem acesso
    const ids = (await lojasDo(u.uid, u.loja)).map((l) => l.id);
    return q(`select e.id, e.recebido_em, e.enviado_por, e.codigo, e.ean, e.texto_original, e.tipo, e.montadora, e.veiculos, e.ano_ini, e.ano_fim, e.portas,
              e.comprimento_m, e.perfil, e.linha, e.confianca, e.status
              from etiquetas e join bot_usuarios b on b.chat_id=e.chat_id
              where b.ml_user_id = any($1::bigint[]) order by e.recebido_em desc limit 200`, [ids]);
  },
  async 'GET /api/fila'(u) {
    const ids = (await lojasDo(u.uid, u.loja)).map((l) => l.id);
    return q(`select id::text id, criado_em, tipo, referencia, metodo, status, tentativas, http_status, concluido_em, case when status='bloqueado' then left(resposta, 120) when status='erro' and metodo<>'GET' then left(resposta, 200) end motivo
              from ml_jobs j where ml_user_id = any($1::bigint[]) order by j.id desc limit 100`, [ids]);
  },
  async 'POST /api/fila/reenviar'(u, url, req) {
    // devolve para a fila o que ficou bloqueado pela trava; só anda se as duas travas (geral e da loja) estiverem ligadas
    const b = await req.json().catch(() => ({}));
    const ids = await idsNivel(u, 5);
    const sel = (Array.isArray(b.ids) ? b.ids : []).map((x) => String(x)).filter((x) => /^\d{1,18}$/.test(x)).slice(0, 500);
    if (!sel.length) return { erro: 'Escolha o que tentar de novo.' };
    // 'erro' entra junto: o Mercado Livre devolve erro interno de vez em quando e o envio precisa poder ser repetido
    const jobs = await q(`select id::text id, ml_user_id::text loja from ml_jobs where id = any($1::bigint[]) and ml_user_id = any($2::bigint[]) and status in ('bloqueado','erro')`, ['{' + sel.join(',') + '}', ids]);
    if (!jobs.length) return { erro: 'Nada bloqueado nem com erro nessa seleção (só dono/sócio da loja reenvia).' };
    const falta = await travasDesligadas([...new Set(jobs.map((j) => j.loja))]);
    if (falta) return { erro: 'Ainda não dá para reenviar: ' + falta };
    await q(`update ml_jobs set status='pendente', resposta=null, http_status=null, tentativas=0, tentar_apos=null, iniciado_em=null, concluido_em=null where id = any($1::bigint[]) and status in ('bloqueado','erro')`, ['{' + jobs.map((j) => j.id).join(',') + '}']);
    return { ok: true, reenviados: jobs.length };
  },
  async 'GET /api/historico'(u) {
    const ids = (await lojasDo(u.uid, u.loja)).map((l) => l.id);
    return q(`select id, em, origem, metodo, caminho, http_status, desfeito_em
              from auditoria where ml_user_id = any($1::bigint[]) order by id desc limit 100`, [ids]);
  },
  async 'GET /api/certificado'(u) {
    return q(`select c.id, c.empresa_id::text empresa, c.nome_arquivo, c.titular, c.cnpj, c.valido_de, c.valido_ate, c.enviado_em, c.ativo, us.nome enviado_por
              from certificados c join empresas e on e.id=c.empresa_id left join usuarios us on us.id=c.enviado_por where ${EMP_VISIVEL(1)} order by c.id desc limit 30`, [u.uid]);
  },
  async 'POST /api/certificado'(u, url, req) {
    const b = await req.json();
    const emp = await empresaDo(u.uid, b.empresa);
    if (!emp) return { erro: 'Escolha uma empresa sua.' };
    const der = Buffer.from(String(b.pfx_b64 || ''), 'base64');
    if (!der.length || der.length > 60000) return { erro: 'Arquivo inválido (envie o .pfx ou .p12 do certificado A1).' };
    if (!b.senha) return { erro: 'Informe a senha do certificado.' };
    // Nada do que o navegador diz sobre o certificado é aceito: tudo é conferido aqui.
    const kp = String(b.key_pem || ''), cp = String(b.cert_pem || '');
    if (!/BEGIN (RSA )?PRIVATE KEY/.test(kp) || !/BEGIN CERTIFICATE/.test(cp) || kp.length > 10000 || cp.length > 30000) return { erro: 'Não consegui ler a chave do certificado. Atualize a página e tente de novo.' };
    let x509, chavePriv;
    try { x509 = new crypto.X509Certificate(cp.split('-----END CERTIFICATE-----')[0] + '-----END CERTIFICATE-----'); chavePriv = crypto.createPrivateKey(kp); } catch { return { erro: 'Certificado ou chave inválidos.' }; }
    const spki = (k) => k.export({ type: 'spki', format: 'der' });
    if (!spki(crypto.createPublicKey(chavePriv)).equals(spki(x509.publicKey))) return { erro: 'A chave não pertence a este certificado.' };
    const cn = (x509.subject.match(/CN=([^\n]+)/) || [])[1] || '';
    const cnpj = (cn.match(/:(\d{14})\s*$/) || [])[1] || null;
    const info = { titular: cn.replace(/:\d{14}\s*$/, '').slice(0, 200), cnpj, de: new Date(x509.validFrom), ate: new Date(x509.validTo) };
    if (!cnpj) return { erro: 'Este não é um certificado e-CNPJ (A1).' };
    if (info.ate < new Date() || info.de > new Date()) return { erro: 'Este certificado está fora da validade.' };
    if (!/O=ICP-Brasil/.test(x509.subject)) return { erro: 'Este certificado não é da ICP-Brasil.' };
    if (emp.dados?.cnpj && emp.dados.cnpj !== cnpj) return { erro: 'Este certificado é de outro CNPJ (' + cnpj + ').' };
    // Prova final: a SEFAZ só aceita conexão com certificado ICP-Brasil verdadeiro e com a chave correspondente.
    try {
      const icp = (await cfg('sefaz_ca_pem')) || '';
      const corpo = `<consStatServ xmlns="${NS}" versao="4.00"><tpAmb>2</tpAmb><cUF>35</cUF><xServ>STATUS</xServ></consStatServ>`;
      const xml = `<?xml version="1.0" encoding="utf-8"?><soap12:Envelope xmlns:soap12="http://www.w3.org/2003/05/soap-envelope"><soap12:Body><nfeDadosMsg xmlns="http://www.portalfiscal.inf.br/nfe/wsdl/NFeStatusServico4">${corpo}</nfeDadosMsg></soap12:Body></soap12:Envelope>`;
      const r = await soap(SEFAZ_SP[2], xml, { key: kp, cert: cp, ca: icp ? [...tls.rootCertificates, icp] : undefined }, 'http://www.portalfiscal.inf.br/nfe/wsdl/NFeStatusServico4/nfeStatusServicoNF');
      if (r.status !== 200 || !/<cStat>/.test(r.corpo)) return { erro: 'A SEFAZ recusou este certificado.' };
    } catch { return { erro: 'A SEFAZ recusou este certificado (conexão não aceita).' }; }
    const pfx = await cifrar(der), senha = await cifrar(Buffer.from(String(b.senha), 'utf8')), chave = await cifrar(Buffer.from(kp, 'utf8'));
    if (!emp.dados?.cnpj) await q(`update empresas set dados = dados || jsonb_build_object('cnpj', $1::text), atualizado_em=now() where id=$2`, [cnpj, emp.id]);
    await q('update certificados set ativo=false where empresa_id=$1 and ativo', [emp.id]);
    await q(`insert into certificados(empresa_id, nome_arquivo, titular, cnpj, valido_de, valido_ate, pfx_cifrado, senha_cifrada, enviado_por, chave_cifrada, cadeia_pem)
             values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`, [emp.id, String(b.nome_arquivo || '').slice(0, 120), info.titular, info.cnpj, info.de, info.ate, pfx, senha, u.uid, chave, cp]);
    return { ok: true, titular: info.titular, cnpj: info.cnpj, valido_ate: info.ate };
  },
  async 'GET /api/sefaz/status'(u, url) {
    const amb = url.searchParams.get('amb') === '1' ? 1 : 2;
    const c = await certDaEmpresa(u.uid, url.searchParams.get('empresa'));
    if (!c) return { erro: 'Escolha uma empresa sua.' };
    if (c === 'sem') return { erro: 'Nenhum certificado enviado para esta empresa.' };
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
  async 'GET /api/seguranca'(u) {
    const [me] = await q('select admin_sistema from usuarios where id=$1', [u.uid]);
    if (!me?.admin_sistema) return { erro: 'só admin' };
    let dados = 'ok';
    try { await chaveDados(); } catch (e) { dados = e.message; }
    await chaveSessao();
    const r = await q("select chave from app_config where chave in ('cert_cifra_key','cert_cifra_key_emb','portal_session_key')");
    const tem = (c) => r.some((x) => x.chave === c);
    return { chave_mestra: !!KEK, chave_dados: dados, chave_dados_aberta_no_banco: tem('cert_cifra_key'),
             chave_dados_protegida: tem('cert_cifra_key_emb'), chave_sessao_no_banco: tem('portal_session_key') };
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
  async 'GET /api/empresas'(u) {
    const lojas = await lojasDo(u.uid);
    const info = lojas.length ? await q('select ml_user_id::text id, empresa_id::text empresa, desconectada_em from lojas where ml_user_id = any($1::bigint[])', [lojas.map((l) => l.id)]) : [];
    const emps = await q(`select e.id::text, e.dados, e.atualizado_em, e.dono_id=$1 minha,
        (e.dono_id=$1 or exists (select 1 from lojas l join acessos a on a.ml_user_id=l.ml_user_id where l.empresa_id=e.id and a.usuario_id=$1 and a.papel in ('dono','socio'))) pode_editar
        from empresas e where ${EMP_VISIVEL(1)} order by e.id`, [u.uid]);
    const certs = emps.length ? await q(`select distinct on (c.empresa_id) c.empresa_id::text empresa, c.valido_ate from certificados c where c.empresa_id = any($1::bigint[]) and c.ativo order by c.empresa_id, c.id desc`, [emps.map((e) => e.id)]) : [];
    return {
      empresas: emps.map((e) => ({ id: e.id, dados: e.dados, minha: e.minha, pode_editar: e.pode_editar, situacao: empresaCompleta(e.dados), certificado: certs.find((c) => c.empresa === e.id) || null })),
      lojas: lojas.map((l) => { const v = info.find((x) => x.id === l.id); return { id: l.id, apelido: l.apelido, papel: l.papel, empresa: v?.empresa || null, desconectada_em: v?.desconectada_em || null }; }),
    };
  },
  // Busca de novo no Mercado Livre os dados da empresa da loja (pela fila; o mlauth grava em até 1 minuto).
  async 'POST /api/lojas/recarregar'(u, url, req) {
    const b = await req.json();
    const loja = (await lojasDo(u.uid)).find((l) => l.id === String(b.loja) && DONOS.includes(l.papel));
    if (!loja) return { erro: 'Só o dono ou um sócio da loja pode recarregar.' };
    await q(`insert into ml_jobs (tipo, metodo, caminho, status, ml_user_id, usuario_id)
             select 'importar_empresa', 'GET', '/users/me', 'pendente', $1::bigint, $2::bigint
             where not exists (select 1 from ml_jobs where ml_user_id=$1::bigint and tipo='importar_empresa' and status in ('pendente','executando'))`, [loja.id, u.uid]);
    return { ok: true };
  },
  async 'POST /api/empresas'(u, url, req) {
    const b = await req.json();
    const d = (v, n) => String(v || '').replace(/\D/g, '').slice(0, n);
    const txt = (v, n) => String(v || '').trim().replace(/\s+/g, ' ').slice(0, n);
    const dados = b.tipo === 'cpf'
      ? { tipo: 'cpf', xNome: txt(b.xNome, 60) }
      : { tipo: 'cnpj', cnpj: d(b.cnpj, 14), xNome: txt(b.xNome, 60), xFant: txt(b.xFant, 60), ie: d(b.ie, 14), regime: REGIMES[b.regime] ? b.regime : ({ 4: 'mei', 1: 'simples', 2: 'simples_excesso', 3: 'presumido' })[+b.crt] || 'mei', crt: REGIMES[b.regime] ? REGIMES[b.regime].crt : [1, 2, 3, 4].includes(+b.crt) ? +b.crt : 4,
          xLgr: txt(b.xLgr, 60), nro: txt(b.nro, 60), xCpl: txt(b.xCpl, 60), xBairro: txt(b.xBairro, 60), cMun: d(b.cMun, 7), xMun: txt(b.xMun, 60), UF: 'SP', CEP: d(b.CEP, 8),
          fone: d(b.fone, 14), email: txt(b.email, 60), contato: txt(b.contato, 60) };
    if (dados.xNome.length < 2) return { erro: 'Informe ao menos o nome / razão social.' };
    if (dados.cMun && !dados.cMun.startsWith('35')) return { erro: 'Por enquanto só empresas de SP.' };
    let id = b.id;
    if (id) {
      if (!(await empresaDo(u.uid, id))) return { erro: 'Empresa não encontrada.' };
      await q('update empresas set dados=$1, atualizado_em=now() where id=$2', [JSON.stringify({ ...(await empresaDo(u.uid, id)).dados, ...dados }), id]);
    } else {
      [{ id }] = await q('insert into empresas(dono_id, dados) values ($1,$2) returning id::text', [u.uid, JSON.stringify(dados)]);
    }
    return { ok: true, id: String(id), situacao: empresaCompleta(dados) };
  },
  async 'POST /api/lojas/vincular'(u, url, req) {
    const b = await req.json();
    const loja = (await lojasDo(u.uid)).find((l) => l.id === String(b.loja) && l.papel === 'dono');
    if (!loja) return { erro: 'Só o dono da loja pode trocar a empresa vinculada.' };
    if (b.empresa && !(await empresaDo(u.uid, b.empresa))) return { erro: 'Empresa não encontrada.' };
    await q('update lojas set empresa_id=$1 where ml_user_id=$2', [b.empresa || null, loja.id]);
    return { ok: true };
  },
  async 'POST /api/lojas/desconectar'(u, url, req) {
    const b = await req.json();
    const loja = (await lojasDo(u.uid)).find((l) => l.id === String(b.loja) && l.papel === 'dono');
    if (!loja) return { erro: 'Só o dono da loja pode desconectar.' };
    const cid = await seg('ml_client_id');
    // Marca a loja, tira o acesso de todos menos do dono, cancela a fila da loja e pede ao ML para revogar a autorização.
    await q(`with m as (update lojas set desconectada_em=now(), escrita_ativa=false where ml_user_id=$1 and desconectada_em is null returning ml_user_id),
        a as (delete from acessos where ml_user_id in (select ml_user_id from m) and papel<>'dono'),
        c as (update ml_jobs set status='cancelado', concluido_em=now() where ml_user_id in (select ml_user_id from m) and status in ('pendente','executando'))
        insert into ml_jobs (tipo, metodo, caminho, status, ml_user_id, usuario_id)
        select 'revogar', 'DELETE', '/users/' || ml_user_id || '/applications/' || $2, 'pendente', ml_user_id, $3::bigint from m`, [loja.id, cid, u.uid]);
    return { ok: true };
  },
  async 'GET /api/nfe'(u) {
    return q(`select n.id, n.empresa_id::text empresa, n.criado_em, n.ambiente, n.serie, n.numero, n.chave, n.status, n.cstat, n.xmotivo, n.protocolo
              from nfe n join empresas e on e.id=n.empresa_id where ${EMP_VISIVEL(1)} order by n.id desc limit 20`, [u.uid]);
  },
  async 'GET /api/nfe/xml'(u, url) {
    const [n] = await q(`select n.xml_enviado, n.xml_retorno, n.protocolo, n.status, n.ambiente from nfe n join empresas e on e.id=n.empresa_id where n.id=$1 and ${EMP_VISIVEL(2)}`, [url.searchParams.get('id'), u.uid]);
    if (!n) return { erro: 'Nota não encontrada.' };
    const dh = ((n.xml_retorno || '').match(/<infProt[\s\S]*?<dhRecbto>([^<]*)<\/dhRecbto>/) || [])[1] || null;
    const prot = ((n.xml_retorno || '').match(/<protNFe[\s\S]*?<\/protNFe>/) || [])[0] || '';
    const proc = prot ? `<?xml version="1.0" encoding="UTF-8"?><nfeProc xmlns="${NS}" versao="4.00">${n.xml_enviado}${prot.replace(/^<protNFe(?![^>]*xmlns=)/, `<protNFe xmlns="${NS}"`)}</nfeProc>` : null;
    return { xml: n.xml_enviado, proc, protocolo: n.protocolo, dhRecbto: dh, status: n.status, ambiente: n.ambiente };
  },
  async 'POST /api/nfe/teste'(u, url, req) {
    const b = await req.json().catch(() => ({}));
    const c = await certDaEmpresa(u.uid, b.empresa);
    if (!c) return { erro: 'Escolha uma empresa sua.' };
    if (typeof c === 'string') return { erro: c === 'sem' ? 'Nenhum certificado enviado para esta empresa.' : 'Envie o certificado de novo.' };
    const emit = c.empresa.dados, sit = empresaCompleta(emit);
    if (!sit.pode) return { erro: sit.motivo };
    const serie = 1;
    const [{ n }] = await q(`select coalesce(max(numero),0)+1 n from nfe where empresa_id=$1 and ambiente=2 and serie=$2`, [c.empresa.id, serie]);
    const { chave, corpo } = montarNFe(emit, n, serie);
    const nfeXml = assinarNFe(chave, corpo, c.key, c.cert);
    const lote = String(Date.now()).slice(-15);
    const env = `<enviNFe xmlns="${NS}" versao="4.00"><idLote>${lote}</idLote><indSinc>1</indSinc>${nfeXml}</enviNFe>`;
    const soapXml = `<?xml version="1.0" encoding="utf-8"?><soap12:Envelope xmlns:soap12="http://www.w3.org/2003/05/soap-envelope"><soap12:Body><nfeDadosMsg xmlns="http://www.portalfiscal.inf.br/nfe/wsdl/NFeAutorizacao4">${env}</nfeDadosMsg></soap12:Body></soap12:Envelope>`;
    const [reg] = await q(`insert into nfe(empresa_id, ambiente, serie, numero, chave, status, xml_enviado, criado_por) values ($1,2,$2,$3,$4,'enviando',$5,$6) returning id`, [c.empresa.id, serie, n, chave, nfeXml, u.uid]);
    try {
      const r = await soap(SEFAZ_AUT[2], soapXml, c, 'http://www.portalfiscal.inf.br/nfe/wsdl/NFeAutorizacao4/nfeAutorizacaoLote');
      const prot = (r.corpo.match(/<infProt[\s\S]*?<\/infProt>/) || [''])[0];
      const tag = (txt, nm) => (txt.match(new RegExp(`<${nm}>([^<]*)</${nm}>`)) || [])[1] || null;
      const cStat = tag(prot, 'cStat') || tag(r.corpo, 'cStat'), xMotivo = tag(prot, 'xMotivo') || tag(r.corpo, 'xMotivo'), nProt = tag(prot, 'nProt');
      const status = cStat === '100' ? 'autorizada' : 'rejeitada';
      await q(`update nfe set status=$1, cstat=$2, xmotivo=$3, protocolo=$4, xml_retorno=$5 where id=$6`, [status, cStat, xMotivo, nProt, r.corpo.slice(0, 20000), reg.id]);
      return { status, numero: n, serie, chave, cStat, xMotivo, protocolo: nProt, http: r.status };
    } catch (e) {
      await q(`update nfe set status='erro', xmotivo=$1 where id=$2`, [String(e.code || e.message).slice(0, 200), reg.id]);
      return { erro: 'conexão', detalhe: String(e.code || e.message).slice(0, 200) };
    }
  },
  // ---------- notas fiscais: painel, séries, emissão, cancelamento e inutilização ----------
  async 'GET /api/nfe/config'(u) {
    const emps = await q(`select e.id::text id, e.dados, (e.dono_id=$1 or exists (select 1 from lojas l join acessos a on a.ml_user_id=l.ml_user_id where l.empresa_id=e.id and a.usuario_id=$1 and a.papel in ('dono','socio','gerente'))) pode_emitir
        from empresas e where ${EMP_VISIVEL(1)} order by e.id`, [u.uid]);
    const ids = emps.map((e) => e.id);
    const series = ids.length ? await q(`select s.id::text id, s.empresa_id::text empresa, s.ambiente, s.serie, s.ultimo_numero, s.uso, s.origem, s.ativa, s.obs,
        greatest(s.ultimo_numero, coalesce((select max(numero) from nfe n where n.empresa_id=s.empresa_id and n.ambiente=s.ambiente and n.serie=s.serie),0)) atual
        from nfe_series s where s.empresa_id = any($1::bigint[]) order by s.empresa_id, s.ambiente, s.serie`, ['{' + ids.join(',') + '}']) : [];
    const certs = ids.length ? await q(`select distinct on (empresa_id) empresa_id::text empresa, valido_ate from certificados where empresa_id = any($1::bigint[]) and ativo order by empresa_id, id desc`, ['{' + ids.join(',') + '}']) : [];
    const lojas = await q(`select l.ml_user_id::text id, coalesce(l.apelido,'Loja '||l.ml_user_id) apelido, l.empresa_id::text empresa, l.estoque_id::text estoque from lojas l join acessos a on a.ml_user_id=l.ml_user_id where a.usuario_id=$1`, [u.uid]);
    return {
      producao: await liberadoNf('nfe_producao_liberada'),
      tipos: { venda: await liberadoNf('nfe_tipo_venda'), devolucao: await liberadoNf('nfe_tipo_devolucao'), avulsa: await liberadoNf('nfe_tipo_avulsa'), devolucao_fornecedor: await liberadoNf('nfe_tipo_devolucao_fornecedor') },
      regimes: Object.entries(REGIMES).map(([k, v]) => ({ id: k, ...v })),
      empresas: emps.filter((e) => e.dados?.tipo !== 'cpf').map((e) => ({ id: e.id, nome: e.dados.xNome, cnpj: e.dados.cnpj, regime: regimeDe(e.dados), pode_emitir: e.pode_emitir,
        situacao: empresaCompleta(e.dados), certificado: certs.find((c) => c.empresa === e.id) || null, emite_aqui: ['mei', 'simples'].includes(regimeDe(e.dados)) })),
      series, lojas,
    };
  },
  async 'POST /api/nfe/series'(u, url, req) {
    const b = await req.json();
    if (!(await empresaDo(u.uid, b.empresa))) return { erro: 'Só o dono ou um sócio da empresa cadastra séries.' };
    const amb = Number(b.ambiente) === 1 ? 1 : 2, serie = Number(b.serie), ult = Number(b.ultimo_numero || 0);
    if (!Number.isInteger(serie) || serie < 0 || serie > 889) return { erro: 'Série de 0 a 889 (890 a 999 são reservadas à SEFAZ).' };
    if (!Number.isInteger(ult) || ult < 0 || ult > 999999998) return { erro: 'Última nota inválida.' };
    const uso = ['todas', 'venda', 'devolucao', 'avulsa'].includes(b.uso) ? b.uso : 'todas';
    const origem = b.origem === 'outro_emissor' ? 'outro_emissor' : 'portal';
    const [ja] = await q('select coalesce(max(numero),0) m from nfe where empresa_id=$1 and ambiente=$2 and serie=$3', [b.empresa, amb, serie]);
    if (Number(ja.m) > ult && b.ultimo_numero !== undefined && b.ultimo_numero !== '' && !b.id) return { erro: `O portal já emitiu até a nota ${ja.m} nesta série; a última nota não pode ser menor.` };
    await q(`insert into nfe_series (empresa_id, ambiente, serie, ultimo_numero, uso, origem, ativa, obs) values ($1,$2,$3,$4,$5,$6,$7,nullif($8,''))
        on conflict (empresa_id, ambiente, serie) do update set ultimo_numero=greatest(excluded.ultimo_numero, (select coalesce(max(numero),0) from nfe where empresa_id=$1 and ambiente=$2 and serie=$3)),
        uso=excluded.uso, origem=excluded.origem, ativa=excluded.ativa, obs=excluded.obs`,
      [b.empresa, amb, serie, ult, uso, origem, b.ativa !== false, String(b.obs || '').slice(0, 300)]);
    return { ok: true };
  },
  async 'GET /api/nfe/painel'(u) {
    return q(`select n.id::text id, n.empresa_id::text empresa, e.dados->>'xNome' empresa_nome, n.criado_em, n.ambiente, n.serie, n.numero, n.chave, n.status, n.cstat, n.xmotivo, n.protocolo,
        coalesce(n.tipo,'teste') tipo, n.natop, n.ref_chave, n.pedido_id, n.dest->>'xNome' dest_nome, n.dest->>'doc' dest_doc, n.total::float total, n.cancelada_em, n.motivo_canc,
        (select count(*)::int from nfe d where d.ref_chave=n.chave and d.status='autorizada') devolucoes
        from nfe n join empresas e on e.id=n.empresa_id where ${EMP_VISIVEL(1)} order by n.id desc limit 500`, [u.uid]);
  },
  async 'GET /api/nfe/inutilizacoes'(u) {
    return q(`select i.id::text id, i.empresa_id::text empresa, i.ambiente, i.serie, i.de, i.ate, i.motivo, i.status, i.cstat, i.xmotivo, i.criado_em from nfe_inutil i join empresas e on e.id=i.empresa_id where ${EMP_VISIVEL(1)} order by i.id desc limit 100`, [u.uid]);
  },
  // dados de um pedido do ML para pré-preencher a nota de venda (itens, valores e dados fiscais do produto)
  async 'GET /api/nfe/pedido'(u, url) {
    const ids = await idsNivel({ ...u, loja: null }, 3);
    const [p] = await q(`select p.id::text id, p.ml_user_id::text loja, p.itens, p.total::float total, p.criado, p.status, l.empresa_id::text empresa, l.dono_id::text dono, coalesce(l.apelido,'') apelido,
        coalesce((select sum(coalesce((x->>'total_pago')::numeric, (x->>'valor')::numeric + coalesce((x->>'frete_pago')::numeric, 0)))
          from jsonb_array_elements(coalesce(p.dados->'pagamentos','[]'::jsonb)) x where x->>'status'='approved'), p.pago)::float pago,
        coalesce((select sum((x->>'frete_pago')::numeric) from jsonb_array_elements(coalesce(p.dados->'pagamentos','[]'::jsonb)) x where x->>'status'='approved'), (p.dados->'envio'->>'custo_cliente')::numeric, 0)::float frete_comprador
        from ml_pedidos p join lojas l on l.ml_user_id=p.ml_user_id where p.id::text=$1 and p.ml_user_id = any($2::bigint[])`, [String(url.searchParams.get('id') || '').replace(/\D/g, ''), ids]);
    if (!p) return { erro: 'Pedido não encontrado nas suas lojas.' };
    const itens = [], regrasV = p.empresa ? await regrasDa(p.empresa) : REGRAS_PADRAO;
    for (const i of p.itens || []) {
      const sku = limpaSku(i.sku), base = sku.split('_')[0];
      const [pc] = await q('select codigo from pp_codigo where dono_id=$1 and upper(pp)=$2', [p.dono, base]);
      const cod = pc?.codigo || sku.replace(/\D/g, '');
      const [pr] = cod ? await q('select codigo, nome, ncm, ean, origem, cfop, csosn, cest, tipo, composicao from produtos where dono_id=$1 and codigo=$2', [p.dono, cod]) : [];
      if (pr?.tipo === 'kit' && Array.isArray(pr.composicao) && pr.composicao.length) {
        // kit não é produto fiscal: cada componente tem seu próprio NCM e sai em linha própria na nota, quantidade da
        // composição (receita) vezes quantidade de kits vendidos (ex.: combo do McDonald's — uma linha por item, cada um com seu NCM).
        // Valor do kit é rateado entre as linhas proporcional ao custo de cada componente, última linha pega o resto (sem sobra de centavos).
        const compCods = [...new Set(pr.composicao.map((c) => c.codigo))];
        const comps = compCods.length ? await q('select codigo, nome, ncm, ean, origem, cfop, csosn, cest, custo from produtos where dono_id=$1 and codigo = any($2::text[])', [p.dono, compCods]) : [];
        const porCodigo = Object.fromEntries(comps.map((c) => [c.codigo, c]));
        const custoTotal = pr.composicao.reduce((s, c) => s + Number(porCodigo[c.codigo]?.custo || 0) * Number(c.qtd || 1), 0);
        const vTotalKit = Math.round(Number(i.unit) * Number(i.qtd) * 100) / 100;
        let vRestante = vTotalKit;
        pr.composicao.forEach((c, idx) => {
          const cp = porCodigo[c.codigo], qtdLinha = Number(c.qtd || 1) * Number(i.qtd);
          const peso = custoTotal > 0 ? (Number(cp?.custo || 0) * Number(c.qtd || 1)) / custoTotal : 1 / pr.composicao.length;
          const isUltima = idx === pr.composicao.length - 1;
          const vLinha = isUltima ? vRestante : Math.round(vTotalKit * peso * 100) / 100;
          vRestante = Math.round((vRestante - vLinha) * 100) / 100;
          itens.push({ sku, cProd: cp?.codigo || c.codigo, xProd: `${cp?.nome || c.codigo} (componente do kit ${i.titulo})`, ncm: cp?.ncm || '', ean: cp?.ean || '', orig: cp?.origem ?? 0, cfop: cp?.cfop || regrasV.venda.dentro, csosn: cp?.csosn || '', cest: cp?.cest || '', qtd: qtdLinha, vUn: qtdLinha > 0 ? vLinha / qtdLinha : 0, falta_ncm: !cp?.ncm, falta_cfop: !cp?.cfop });
        });
      } else {
        itens.push({ sku, cProd: pr?.codigo || sku, xProd: i.titulo, ncm: pr?.ncm || '', ean: pr?.ean || '', orig: pr?.origem ?? 0, cfop: pr?.cfop || regrasV.venda.dentro, csosn: pr?.csosn || '', cest: pr?.cest || '', qtd: Number(i.qtd), vUn: Number(i.unit), falta_ncm: !pr?.ncm, falta_cfop: !pr?.cfop });
      }
    }
    const [nota] = await q(`select id::text id, status, numero from nfe where pedido_id=$1 and tipo='venda' and status in ('autorizada','enviando') order by id desc limit 1`, [p.id]);
    // dados do comprador para a nota (billing_info do ML): a fila busca sozinha quando a venda entra e grava em dados.faturamento; saem do banco quando a nota é autorizada. Se faltar, pedimos agora.
    const [fat] = await q(`select dados->'faturamento' f from ml_pedidos where id=$1::bigint`, [p.id]);
    let dest = fat?.f || null, aguardando = false;
    if (!dest) {
      aguardando = true;
      await q(`insert into ml_jobs(tipo, metodo, caminho, ml_user_id, referencia, status) select 'sync_fat_pedido','GET',$1,$2::bigint,$3,'pendente'
        where not exists (select 1 from ml_jobs where tipo in ('sync_fat_pedido','sync_fat_comprador') and referencia=$3 and status in ('pendente','executando'))`, ['/orders/' + p.id, p.loja, p.id]);
    }
    // Valor pago pelo comprador: a nota de venda tem de fechar com ele (frete pago pelo comprador entra; cupom/desconto abate).
    // Fontes: pagamentos aprovados do pedido (total_pago, ou valor + frete_pago) e, na falta deles, o valor pago do pedido e o custo do envio cobrado do comprador.
    // Vale o valor pago na compra, sem descontar reembolso posterior: `pago` do pedido já vem líquido de reembolso e faria a nota sair menor que a venda.
    const somaItens = r2(itens.reduce((s, i) => s + Number(i.qtd || 0) * Number(i.vUn || 0), 0));
    // pago zerado é pedido cancelado ou pagamento ainda não sincronizado: trata como sem informação, para não sugerir desconto errado
    const frete = r2(p.frete_comprador), pago = p.pago > 0 ? r2(p.pago) : null;
    const desconto = pago == null ? 0 : Math.max(0, r2(somaItens + frete - pago));
    const acrescimo = pago == null ? 0 : Math.max(0, r2(pago - somaItens - frete));
    return { pedido: p.id, loja: p.loja, apelido: p.apelido, empresa: p.empresa, total: p.total, pago, frete, desconto, acrescimo, itens, nota_existente: nota || null, dest, aguardando };
  },
  // ---------- financeiro: contas a pagar e a receber, contas (bancos/caixas), transferências, conciliação e fluxo de caixa ----------
  async 'GET /api/financeiro'(u, url) {
    const emps = await q(`select e.id::text id, e.dados->>'xNome' nome, (e.dono_id=$1 or exists (select 1 from lojas l join acessos a on a.ml_user_id=l.ml_user_id where l.empresa_id=e.id and a.usuario_id=$1 and a.papel in ('dono','socio'))) pode
        from empresas e where ${EMP_VISIVEL(1)} and coalesce(e.dados->>'tipo','cnpj') <> 'cpf' order by e.id`, [u.uid]);
    const ids = emps.map((e) => e.id); if (!ids.length) return { empresas: [], lancamentos: [], contas: [], categorias: [] };
    const arr = '{' + ids.join(',') + '}';
    for (const e of emps) await finSincronizar(e.id).catch((err) => console.error('fin sync', err.message));
    const contas = await q(`select c.id::text id, c.empresa_id::text empresa, c.nome, c.tipo, c.saldo_inicial::float saldo_inicial, c.saldo_inicial_em, c.ativo,
        (c.saldo_inicial + coalesce((select sum(case when l.tipo='receber' then coalesce(l.valor_pago,l.valor) when l.tipo='pagar' then -coalesce(l.valor_pago,l.valor) else -l.valor end) from fin_lancamentos l where l.conta_id=c.id and l.status='pago' and not l.excluido and l.pago_em >= c.saldo_inicial_em),0)
          + coalesce((select sum(l.valor) from fin_lancamentos l where l.conta_destino_id=c.id and l.tipo='transferencia' and l.status='pago' and not l.excluido and l.pago_em >= c.saldo_inicial_em),0))::float saldo,
        (select max(x.data) from fin_extrato x where x.conta_id=c.id) extrato_ate, (select count(*)::int from fin_extrato x where x.conta_id=c.id and x.status='pendente') extrato_pendente
        from fin_contas c where c.empresa_id = any($1::bigint[]) order by c.empresa_id, c.nome`, [arr]);
    const lanc = await q(`select l.id::text id, l.empresa_id::text empresa, l.loja::text loja, l.tipo, l.descricao, l.categoria_id::text categoria, l.valor::float valor, l.detalhe, l.vencimento, l.competencia, l.status, l.pago_em, l.valor_pago::float valor_pago,
        l.conta_id::text conta, l.conta_destino_id::text conta_destino, l.origem, l.origem_ref, l.grupo, l.parcela, l.parcelas, l.pessoa, l.documento, l.anexo_url, l.obs, l.editado_manual, l.criado_em
        from fin_lancamentos l where not l.excluido and (l.empresa_id = any($1::bigint[]) or l.conta_destino_id in (select id from fin_contas where empresa_id = any($1::bigint[])))
          and (l.status in ('aberto','retido') or l.vencimento > current_date - interval '400 days' or l.pago_em > current_date - interval '400 days') order by l.vencimento, l.id limit 5000`, [arr]);
    const cats = await q(`select id::text id, empresa_id::text empresa, nome, tipo, linha_dre, ativo from fin_categorias where empresa_id is null or empresa_id = any($1::bigint[]) order by tipo, nome`, [arr]);
    return { empresas: emps, contas, lancamentos: lanc, categorias: cats, lojas: await q(`select ml_user_id::text id, coalesce(apelido, ml_user_id::text) apelido, empresa_id::text empresa from lojas where empresa_id = any($1::bigint[])`, [arr]) };
  },
  async 'POST /api/financeiro/lancamento'(u, url, req) {
    const b = await req.json();
    if (!(await empresaDo(u.uid, b.empresa))) return { erro: 'Só o dono ou um sócio da empresa lança no financeiro.' };
    const tipo = ['pagar', 'receber', 'transferencia'].includes(b.tipo) ? b.tipo : null; if (!tipo) return { erro: 'Tipo inválido.' };
    const valor = Math.round(Number(String(b.valor || '').replace(',', '.')) * 100) / 100;
    if (!(valor > 0)) return { erro: 'Informe o valor.' };
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(b.vencimento || ''))) return { erro: 'Informe a data.' };
    const desc = String(b.descricao || '').trim().slice(0, 200); if (desc.length < 2) return { erro: 'Informe a descrição.' };
    const conta = b.conta ? (await q('select id, empresa_id from fin_contas where id=$1', [b.conta]))[0] : null;
    if (b.conta && (!conta || String(conta.empresa_id) !== String(b.empresa))) return { erro: 'A conta não é desta empresa.' };
    if (tipo === 'transferencia') {
      const dest = (await q('select id, empresa_id from fin_contas where id=$1', [b.conta_destino]))[0];
      if (!conta || !dest || conta.id === dest.id) return { erro: 'Escolha a conta de origem e a de destino.' };
      if (!(await empresaDo(u.uid, dest.empresa_id))) return { erro: 'Você não mexe na empresa da conta de destino.' };
    }
    const n = tipo === 'transferencia' ? 1 : Math.max(1, Math.min(120, Number(b.repetir || 1)));
    const grupo = n > 1 ? crypto.randomUUID() : null, ids = [];
    for (let k = 0; k < n; k++) {
      const d = new Date(b.vencimento + 'T12:00:00Z'); d.setUTCMonth(d.getUTCMonth() + k * (b.frequencia === 'anual' ? 12 : b.frequencia === 'semanal' ? 0 : 1)); if (b.frequencia === 'semanal') d.setUTCDate(d.getUTCDate() + 7 * k);
      const pago = tipo === 'transferencia' || (b.pago && k === 0);
      const [r] = await q(`insert into fin_lancamentos (empresa_id, loja, tipo, descricao, categoria_id, valor, vencimento, competencia, status, pago_em, valor_pago, conta_id, conta_destino_id, origem, grupo, parcela, parcelas, pessoa, documento, anexo_url, obs, criado_por)
          values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,'manual',$14,$15,$16,$17,$18,$19,$20,$21) returning id::text id`,
        [b.empresa, b.loja || null, tipo, n > 1 ? `${desc} (${k + 1}/${n})` : desc, b.categoria || null, valor, d.toISOString().slice(0, 10), b.competencia || null, pago ? 'pago' : 'aberto', pago ? (b.pago_em || d.toISOString().slice(0, 10)) : null, pago ? valor : null,
          b.conta || null, tipo === 'transferencia' ? b.conta_destino : null, grupo, n > 1 ? k + 1 : null, n > 1 ? n : null, String(b.pessoa || '').slice(0, 120) || null, String(b.documento || '').slice(0, 80) || null, String(b.anexo_url || '').slice(0, 500) || null, String(b.obs || '').slice(0, 500) || null, u.uid]);
      await finHist(r.id, 'criar', null, null, null, u.uid); ids.push(r.id);
    }
    return { ok: true, ids };
  },
  // alterar, dar baixa, estornar, excluir (lançamentos manuais e automáticos); "aplicar" = esta ou esta e as próximas do grupo
  async 'POST /api/financeiro/acao'(u, url, req) {
    const b = await req.json();
    const [l] = await q('select * from fin_lancamentos where id=$1 and not excluido', [b.id]);
    if (!l || !(await empresaDo(u.uid, l.empresa_id))) return { erro: 'Lançamento não encontrado ou sem permissão.' };
    const alvo = b.aplicar === 'proximas' && l.grupo ? await q('select * from fin_lancamentos where grupo=$1 and not excluido and vencimento >= $2 order by vencimento', [l.grupo, l.vencimento]) : [l];
    const motivo = String(b.motivo || '').slice(0, 300) || null;
    for (const x of alvo) {
      const antes = { valor: x.valor, vencimento: x.vencimento, status: x.status, descricao: x.descricao, categoria_id: x.categoria_id, conta_id: x.conta_id, pago_em: x.pago_em, valor_pago: x.valor_pago };
      if (b.acao === 'excluir') { await q('update fin_lancamentos set excluido=true, atualizado_em=now() where id=$1', [x.id]); await finHist(x.id, 'excluir', antes, null, motivo, u.uid); continue; }
      if (b.acao === 'baixar') {
        const vp = b.valor_pago ? Math.round(Number(String(b.valor_pago).replace(',', '.')) * 100) / 100 : Number(x.valor);
        if (!b.conta && !x.conta_id) return { erro: 'Escolha a conta em que o dinheiro entrou ou saiu.' };
        await q(`update fin_lancamentos set status='pago', pago_em=$2, valor_pago=$3, conta_id=coalesce($4, conta_id), editado_manual=true, atualizado_em=now() where id=$1`, [x.id, b.pago_em || new Date().toISOString().slice(0, 10), vp, b.conta || null]);
        await finHist(x.id, 'baixar', antes, { pago_em: b.pago_em, valor_pago: vp, conta_id: b.conta }, motivo, u.uid); continue;
      }
      if (b.acao === 'estornar') { await q(`update fin_lancamentos set status='aberto', pago_em=null, valor_pago=null, editado_manual=true, atualizado_em=now() where id=$1`, [x.id]); await q('update fin_extrato set lancamento_id=null, status=\'pendente\' where lancamento_id=$1', [x.id]); await finHist(x.id, 'estornar', antes, null, motivo, u.uid); continue; }
      if (b.acao === 'editar') {
        const c = b.campos || {}, sets = [], vals = [x.id];
        const add = (col, v) => { vals.push(v); sets.push(`${col}=$${vals.length}`); };
        if (c.descricao !== undefined && alvo.length === 1) add('descricao', String(c.descricao).slice(0, 200));
        if (c.valor !== undefined) { const v = Math.round(Number(String(c.valor).replace(',', '.')) * 100) / 100; if (!(v > 0)) return { erro: 'Valor inválido.' }; add('valor', v); }
        if (c.vencimento && alvo.length === 1) add('vencimento', c.vencimento);
        if (c.categoria !== undefined) add('categoria_id', c.categoria || null);
        if (c.conta !== undefined) add('conta_id', c.conta || null);
        for (const k of ['pessoa', 'documento', 'anexo_url', 'obs']) if (c[k] !== undefined) add(k, String(c[k]).slice(0, 500) || null);
        if (!sets.length) return { erro: 'Nada para alterar.' };
        await q(`update fin_lancamentos set ${sets.join(', ')}, editado_manual=true, atualizado_em=now() where id=$1`, vals);
        await finHist(x.id, 'editar', antes, c, motivo, u.uid); continue;
      }
      return { erro: 'Ação inválida.' };
    }
    return { ok: true, afetados: alvo.length };
  },
  async 'GET /api/financeiro/historico'(u, url) {
    const [l] = await q(`select l.id, l.empresa_id from fin_lancamentos l join empresas e on e.id=l.empresa_id where l.id=$1 and ${EMP_VISIVEL(2)}`, [url.searchParams.get('id'), u.uid]);
    if (!l) return [];
    return q(`select h.acao, h.antes, h.depois, h.motivo, h.em, us.email por from fin_historico h left join usuarios us on us.id=h.usuario_id where h.lancamento_id=$1 order by h.id desc`, [l.id]);
  },
  async 'POST /api/financeiro/conta'(u, url, req) {
    const b = await req.json();
    if (!(await empresaDo(u.uid, b.empresa))) return { erro: 'Só o dono ou um sócio da empresa cria contas.' };
    const nome = String(b.nome || '').trim().slice(0, 80); if (nome.length < 2) return { erro: 'Dê um nome à conta.' };
    const tipo = ['mercadopago', 'banco', 'caixa', 'cartao'].includes(b.tipo) ? b.tipo : 'banco';
    const si = Math.round(Number(String(b.saldo_inicial || 0).replace(',', '.')) * 100) / 100;
    if (b.id) { await q('update fin_contas set nome=$2, tipo=$3, saldo_inicial=$4, saldo_inicial_em=$5, ativo=$6 where id=$1 and empresa_id=$7', [b.id, nome, tipo, si, b.saldo_inicial_em || new Date().toISOString().slice(0, 10), b.ativo !== false, b.empresa]); return { ok: true }; }
    const [r] = await q('insert into fin_contas (empresa_id, nome, tipo, saldo_inicial, saldo_inicial_em) values ($1,$2,$3,$4,$5) returning id::text id', [b.empresa, nome, tipo, si, b.saldo_inicial_em || new Date().toISOString().slice(0, 10)]);
    return { ok: true, id: r.id };
  },
  async 'POST /api/financeiro/categoria'(u, url, req) {
    const b = await req.json();
    if (!(await empresaDo(u.uid, b.empresa))) return { erro: 'Só o dono ou um sócio cria categorias.' };
    const nome = String(b.nome || '').trim().slice(0, 80); if (nome.length < 2) return { erro: 'Nome da categoria.' };
    const [r] = await q('insert into fin_categorias (empresa_id, nome, tipo, linha_dre) values ($1,$2,$3,$4) returning id::text id', [b.empresa, nome, b.tipo === 'receita' ? 'receita' : 'despesa', String(b.linha_dre || 'outras_despesas').slice(0, 40)]);
    return { ok: true, id: r.id };
  },
  // extrato do banco (OFX ou CSV data;descrição;valor) para conciliar
  async 'POST /api/financeiro/extrato'(u, url, req) {
    const b = await req.json();
    const [c] = await q('select id, empresa_id from fin_contas where id=$1', [b.conta]);
    if (!c || !(await empresaDo(u.uid, c.empresa_id))) return { erro: 'Conta não encontrada.' };
    const txt = String(b.texto || '').slice(0, 5e6); const linhas = [];
    if (/<STMTTRN>/i.test(txt)) {
      for (const m of txt.matchAll(/<STMTTRN>([\s\S]*?)(?:<\/STMTTRN>|(?=<STMTTRN>)|<\/BANKTRANLIST>)/gi)) {
        const g = (t) => ((m[1].match(new RegExp(`<${t}>([^<\\r\\n]*)`, 'i')) || [])[1] || '').trim();
        const d = g('DTPOSTED'); if (!/^\d{8}/.test(d)) continue;
        linhas.push({ data: `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}`, valor: Number(g('TRNAMT').replace(',', '.')), descricao: (g('MEMO') || g('NAME')).slice(0, 200), fitid: g('FITID') || null });
      }
    } else {
      for (const ln of txt.split(/\r?\n/).slice(0, 5000)) {
        const p = ln.split(/;|\t/); if (p.length < 3) continue;
        const dm = p[0].trim().match(/^(\d{2})\/(\d{2})\/(\d{4})$/) || p[0].trim().match(/^(\d{4})-(\d{2})-(\d{2})$/); if (!dm) continue;
        const data = dm[0].includes('/') ? `${dm[3]}-${dm[2]}-${dm[1]}` : dm[0];
        const v = Number(p[2].trim().replace(/\./g, '').replace(',', '.')); if (!Number.isFinite(v)) continue;
        linhas.push({ data, valor: v, descricao: p[1].trim().slice(0, 200), fitid: null });
      }
    }
    if (!linhas.length) return { erro: 'Não encontrei lançamentos no arquivo (OFX, ou CSV com data;descrição;valor).' };
    let novos = 0;
    for (const x of linhas) {
      const fit = x.fitid || `${x.data}|${x.valor}|${x.descricao}`;
      novos += (await q(`insert into fin_extrato (conta_id, data, valor, descricao, fitid) values ($1,$2,$3,$4,$5) on conflict (conta_id, fitid) do nothing returning 1`, [c.id, x.data, x.valor, x.descricao, fit])).length;
    }
    const auto = await finConciliarAuto(c.id);
    return { ok: true, lidos: linhas.length, novos, conciliados: auto };
  },
  async 'GET /api/financeiro/extrato'(u, url) {
    const [c] = await q('select id, empresa_id from fin_contas where id=$1', [url.searchParams.get('conta')]);
    if (!c || !(await q(`select 1 from empresas e where e.id=$1 and ${EMP_VISIVEL(2)}`, [c.empresa_id, u.uid])).length) return { erro: 'Conta não encontrada.' };
    const ext = await q(`select x.id::text id, x.data, x.valor::float valor, x.descricao, x.status, x.lancamento_id::text lancamento, l.descricao lanc_desc from fin_extrato x left join fin_lancamentos l on l.id=x.lancamento_id where x.conta_id=$1 order by x.data desc, x.id desc limit 500`, [c.id]);
    // sugestões: lançamento aberto (ou pago nesta conta sem extrato) com mesmo valor e data a até 5 dias
    const sug = await q(`select x.id::text extrato, l.id::text lancamento, l.descricao, l.vencimento, l.valor::float valor, l.tipo from fin_extrato x join fin_lancamentos l on not l.excluido and l.empresa_id=$2
        and abs(case when l.tipo='receber' then l.valor else -l.valor end - x.valor) < 0.01 and abs(l.vencimento - x.data) <= 5 and (l.status in ('aberto','retido') or (l.status='pago' and l.conta_id=x.conta_id))
        and not exists (select 1 from fin_extrato y where y.lancamento_id=l.id) where x.conta_id=$1 and x.status='pendente' order by x.id`, [c.id, c.empresa_id]);
    return { extrato: ext, sugestoes: sug };
  },
  async 'POST /api/financeiro/conciliar'(u, url, req) {
    const b = await req.json();
    const [x] = await q('select x.*, c.empresa_id from fin_extrato x join fin_contas c on c.id=x.conta_id where x.id=$1', [b.extrato]);
    if (!x || !(await empresaDo(u.uid, x.empresa_id))) return { erro: 'Linha do extrato não encontrada.' };
    if (b.acao === 'ignorar') { await q(`update fin_extrato set status='ignorado' where id=$1`, [x.id]); return { ok: true }; }
    if (b.acao === 'desfazer') { await q(`update fin_extrato set status='pendente', lancamento_id=null where id=$1`, [x.id]); return { ok: true }; }
    let lid = b.lancamento;
    if (b.acao === 'criar') { // cria o lançamento a partir da linha do extrato, já pago
      const [r] = await q(`insert into fin_lancamentos (empresa_id, tipo, descricao, categoria_id, valor, vencimento, status, pago_em, valor_pago, conta_id, origem, origem_ref, criado_por)
          values ($1,$2,$3,$4,$5,$6,'pago',$6,$5,$7,'extrato',$8,$9) returning id`, [x.empresa_id, Number(x.valor) >= 0 ? 'receber' : 'pagar', String(b.descricao || x.descricao || 'Extrato').slice(0, 200), b.categoria || null, Math.abs(Number(x.valor)), x.data, x.conta_id, 'x' + x.id, u.uid]);
      lid = r.id; await finHist(lid, 'criar', null, { de_extrato: String(x.id) }, null, u.uid);
    }
    const [l] = await q('select * from fin_lancamentos where id=$1 and empresa_id=$2 and not excluido', [lid, x.empresa_id]);
    if (!l) return { erro: 'Lançamento não encontrado.' };
    if (l.status !== 'pago') { await q(`update fin_lancamentos set status='pago', pago_em=$2, valor_pago=$3, conta_id=$4, atualizado_em=now() where id=$1`, [l.id, x.data, Math.abs(Number(x.valor)), x.conta_id]); await finHist(l.id, 'baixar', null, { pelo_extrato: String(x.id) }, null, u.uid); }
    await q(`update fin_extrato set status='conciliado', lancamento_id=$2 where id=$1`, [x.id, l.id]);
    return { ok: true };
  },
  // notas emitidas contra o CNPJ das empresas que a pessoa vê
  async 'GET /api/dfe'(u) {
    const emps = await q(`select e.id::text id, e.dados->>'xNome' nome, e.dados->>'cnpj' cnpj, s.ult_nsu::text ult_nsu, s.max_nsu::text max_nsu, s.prox_consulta, s.consultado_em, s.ultimo_cstat, s.ultimo_motivo,
        exists (select 1 from certificados c where c.empresa_id=e.id and c.ativo and c.chave_cifrada is not null) certificado,
        (e.dono_id=$1 or exists (select 1 from lojas l join acessos a on a.ml_user_id=l.ml_user_id where l.empresa_id=e.id and a.usuario_id=$1 and a.papel in ('dono','socio','gerente'))) pode
        from empresas e left join dfe_estado s on s.empresa_id=e.id where ${EMP_VISIVEL(1)} and coalesce(e.dados->>'tipo','cnpj') <> 'cpf' order by e.id`, [u.uid]);
    const ids = emps.map((e) => e.id);
    const docs = ids.length ? await q(`select d.id::text id, d.empresa_id::text empresa, d.chave, d.emit_doc, d.emit_nome, d.emissao, d.valor::float valor, d.situacao, d.tipo_nf, d.manifestacao, d.manifestado_em, d.manif_motivo, d.eventos, d.criado_em,
        (d.xml is not null) tem_xml, exists (select 1 from estoque_mov m where m.documento=d.chave and m.origem='nfe_entrada' and not m.cancelado) lancada,
        (select count(*)::int from nfe n where n.ref_chave=d.chave and n.tipo='devolucao_fornecedor' and n.status='autorizada') devolucoes
        from dfe_docs d where d.empresa_id = any($1::bigint[]) order by d.emissao desc nulls last, d.id desc limit 500`, ['{' + ids.join(',') + '}']) : [];
    return { empresas: emps, docs, intervalo: Number(await cfg('dfe_intervalo_horas')) || 2, automatica: (await cfg('dfe_busca_automatica')) !== 'nao' };
  },
  async 'POST /api/dfe/consultar'(u, url, req) {
    const b = await req.json();
    const [perm] = await q(`select 1 from empresas e where e.id=$1 and (e.dono_id=$2 or exists (select 1 from lojas l join acessos a on a.ml_user_id=l.ml_user_id where l.empresa_id=e.id and a.usuario_id=$2 and a.papel in ('dono','socio','gerente')))`, [b.empresa, u.uid]);
    if (!perm) return { erro: 'Você não pode buscar as notas desta empresa.' };
    return dfeConsultar(String(b.empresa));
  },
  // manifestação do destinatário: sempre a pedido, uma nota por vez
  async 'POST /api/dfe/manifestar'(u, url, req) {
    const b = await req.json();
    const [d] = await q('select id, empresa_id, chave, manifestacao from dfe_docs where id=$1', [b.id]);
    if (!d || !(await empresaDo(u.uid, d.empresa_id))) return { erro: 'Só o dono ou um sócio da empresa manifesta notas.' };
    const m = MANIF[b.tipo]; if (!m) return { erro: 'Tipo de manifestação inválido.' };
    if (b.tipo === 'ciencia' && d.manifestacao && d.manifestacao !== 'ciencia') return { erro: 'Esta nota já tem manifestação final; a ciência não cabe mais.' };
    const just = semAcento(b.justificativa, 255);
    if (b.tipo === 'nao_realizada' && just.length < 15) return { erro: 'Operação não realizada pede justificativa com pelo menos 15 caracteres.' };
    const cred = await credEmpresa(d.empresa_id); if (!cred) return { erro: 'Certificado da empresa indisponível.' };
    const [e] = await q('select dados from empresas where id=$1', [d.empresa_id]);
    const cnpj = soDig(e.dados.cnpj, 14), id = `ID${m[0]}${d.chave}01`;
    const corpo = `${t('cOrgao', 91)}${t('tpAmb', 1)}${t('CNPJ', cnpj)}${t('chNFe', d.chave)}${t('dhEvento', dhSP())}${t('tpEvento', m[0])}${t('nSeqEvento', 1)}${t('verEvento', '1.00')}<detEvento versao="1.00">${t('descEvento', m[1])}${b.tipo === 'nao_realizada' ? t('xJust', just) : ''}</detEvento>`;
    const evento = `<evento xmlns="${NS}" versao="1.00">${assinarBloco('infEvento', id, corpo, cred.key, cred.cert)}</evento>`;
    const env = `<envEvento xmlns="${NS}" versao="1.00"><idLote>${String(Date.now()).slice(-15)}</idLote>${evento}</envEvento>`;
    try {
      const r = await soapCadeia(AN_EVENTO_URL, envelope('NFeRecepcaoEvento4', env), cred, 'http://www.portalfiscal.inf.br/nfe/wsdl/NFeRecepcaoEvento4/nfeRecepcaoEvento');
      const ret = (r.corpo.match(/<retEvento[\s\S]*?<\/retEvento>/) || [r.corpo])[0];
      const cStat = tagXml(ret, 'cStat'), xMotivo = tagXml(ret, 'xMotivo');
      if (!['135', '136', '573'].includes(cStat)) return { erro: `SEFAZ: ${cStat} — ${xMotivo}` };
      await q(`update dfe_docs set manifestacao=$2, manifestado_em=now(), manif_motivo=nullif($3,''), manif_protocolo=$4, manif_por=$5 where id=$1`, [d.id, b.tipo, just, tagXml(ret, 'nProt'), u.uid]);
      // com a ciência (ou confirmação), o XML completo fica disponível: tenta baixar já pela chave
      let xml = null;
      if (['ciencia', 'confirmacao'].includes(b.tipo)) { await new Promise((ok) => setTimeout(ok, 2500)); xml = await dfeBaixarChave(d.empresa_id, d.chave, cred).catch(() => null); }
      return { ok: true, cStat, xMotivo, xml_baixado: !!xml?.ok, aviso: xml && !xml.ok ? xml.erro : null };
    } catch (err) { return { erro: 'Sem resposta da SEFAZ: ' + String(err.code || err.message).slice(0, 220) }; }
  },
  async 'POST /api/dfe/baixar'(u, url, req) {
    const b = await req.json();
    const [d] = await q('select id, empresa_id, chave from dfe_docs where id=$1', [b.id]);
    const [perm] = d ? await q(`select 1 from empresas e where e.id=$1 and (e.dono_id=$2 or exists (select 1 from lojas l join acessos a on a.ml_user_id=l.ml_user_id where l.empresa_id=e.id and a.usuario_id=$2 and a.papel in ('dono','socio','gerente')))`, [d.empresa_id, u.uid]) : [];
    if (!perm) return { erro: 'Nota não encontrada.' };
    return dfeBaixarChave(d.empresa_id, d.chave);
  },
  async 'GET /api/dfe/xml'(u, url) {
    const [d] = await q(`select d.xml, d.chave from dfe_docs d join empresas e on e.id=d.empresa_id where d.id=$1 and ${EMP_VISIVEL(2)}`, [url.searchParams.get('id'), u.uid]);
    if (!d?.xml) return { erro: 'XML ainda não baixado (precisa da ciência).' };
    return { chave: d.chave, xml: d.xml };
  },
  // notas de compra (XML) que já entraram nos estoques que o usuário mexe: base da devolução ao fornecedor
  async 'GET /api/nfe/compras'(u) {
    const ests = (await estoquesDo(u.uid)).filter((e) => Number(e.nivel) >= 2).map((e) => e.id);
    if (!ests.length) return [];
    return q(`select c.chave, c.estoque_id::text estoque, c.resumo, c.criado_em,
        (select count(*)::int from nfe n where n.ref_chave=c.chave and n.tipo='devolucao_fornecedor' and n.status='autorizada') devolucoes
        from nfe_compras c where c.estoque_id = any($1::bigint[]) order by c.criado_em desc limit 300`, ['{' + ests.join(',') + '}']);
  },
  // abre uma nota de compra para devolver: pelo XML enviado agora (e guarda) ou pela chave já guardada
  async 'POST /api/nfe/compra'(u, url, req) {
    const b = await req.json();
    let reg = null, xml = b.xml ? String(b.xml) : null;
    if (!xml) { [reg] = await q('select chave, estoque_id::text estoque, xml from nfe_compras where chave=$1', [soDig(b.chave, 44)]); if (!reg) return { erro: 'Nota de compra não encontrada. Envie o XML.' }; xml = reg.xml; }
    const n = lerNfeXml(xml); if (!n || n.chave.length !== 44) return { erro: 'Arquivo não parece um XML de NF-e.' };
    if (!n.itens.length) return { erro: 'Nenhum item encontrado na nota.' };
    // estoque onde a nota entrou (pelo lançamento com a chave), senão o escolhido
    const [mv] = await q(`select estoque_id::text e from estoque_mov where documento=$1 and origem='nfe_entrada' and not cancelado order by id limit 1`, [n.chave]);
    const eid = mv?.e || reg?.estoque || String(b.estoque || '');
    if (eid && (await nivelEstoque(u.uid, eid)) < 2) return { erro: 'Você não mexe no estoque desta nota.' };
    if (b.xml) await q(`insert into nfe_compras (chave, estoque_id, usuario_id, xml, resumo) values ($1,$2,$3,$4,$5) on conflict (chave) do update set xml=excluded.xml, resumo=excluded.resumo, estoque_id=coalesce(nfe_compras.estoque_id, excluded.estoque_id)`,
      [n.chave, eid || null, u.uid, xml, JSON.stringify({ numero: n.numero, serie: n.serie, emissao: n.emissao, fornecedor: n.emit.xNome, doc: n.emit.doc, total: n.total })]);
    // quanto de cada item já foi devolvido em notas autorizadas
    const devs = await q(`select itens from nfe where ref_chave=$1 and tipo='devolucao_fornecedor' and status in ('autorizada','enviando')`, [n.chave]);
    const ja = {}; for (const d of devs) for (const i of d.itens || []) ja[i.nItem] = (ja[i.nItem] || 0) + Number(i.qtd || 0);
    // SKU: o mesmo que entrou no estoque por essa nota (mesma descrição/código), senão código do fornecedor cadastrado
    const movs = eid ? await q(`select sku, referencia from estoque_mov where estoque_id=$1 and documento=$2 and origem='nfe_entrada' and not cancelado order by id`, [eid, n.chave]) : [];
    const cods = n.itens.map((i) => i.cProd.replace(/\D/g, '')).filter(Boolean);
    const prods = cods.length ? await q('select codigo from produtos where codigo = any($1::text[])', ['{' + cods.join(',') + '}']) : [];
    const itens = n.itens.map((i, k) => {
      const c = i.cProd.replace(/\D/g, '');
      const sku = (movs[k] && (movs[k].referencia || '').includes(i.xProd.slice(0, 20)) ? movs[k].sku : null) || (prods.some((p) => p.codigo === c) ? c : null) || movs[k]?.sku || limpaSku(i.cProd);
      return { nItem: i.nItem, sku, cProd: i.cProd, xProd: i.xProd, ncm: i.ncm, cfop_compra: i.cfop, orig: i.orig, qtd: i.qtd, vUn: i.vUn, ja_devolvido: ja[i.nItem] || 0,
        disponivel: Math.max(0, Math.round((i.qtd - (ja[i.nItem] || 0)) * 10000) / 10000), tem_icms: i.icms.vICMS > 0, tem_st: i.st.vICMSST > 0, tem_ipi: i.vIPI > 0 };
    });
    return { chave: n.chave, numero: n.numero, serie: n.serie, emissao: n.emissao, total: n.total, estoque: eid || null, dest_doc: n.dest_doc, fornecedor: n.emit, itens };
  },
  // itens da nota original para montar a devolução
  async 'GET /api/nfe/origem'(u, url) {
    const [n] = await q(`select n.id::text id, n.chave, n.empresa_id::text empresa, n.itens, n.dest, n.status, n.tipo, n.pedido_id, n.ml_user_id_loja::text loja, n.xml_enviado from nfe n join empresas e on e.id=n.empresa_id where n.id=$1 and ${EMP_VISIVEL(2)}`, [url.searchParams.get('id'), u.uid]);
    if (!n) return { erro: 'Nota não encontrada.' };
    if (n.status !== 'autorizada') return { erro: 'Só dá para devolver nota autorizada.' };
    return { id: n.id, chave: n.chave, empresa: n.empresa, itens: n.itens || [], dest: n.dest, pedido: n.pedido_id, loja: n.loja };
  },
  async 'POST /api/nfe/emitir'(u, url, req) {
    const b = await req.json();
    const tipo = ['venda', 'devolucao', 'devolucao_fornecedor', 'avulsa'].includes(b.tipo) ? b.tipo : null;
    if (!tipo) return { erro: 'Tipo de nota inválido.' };
    if (!(await liberadoNf('nfe_tipo_' + tipo))) return { erro: `A emissão de nota de ${{ devolucao: 'devolução', devolucao_fornecedor: 'devolução ao fornecedor' }[tipo] || tipo} está desligada no Admin.` };
    // o ambiente vem só do Admin (nfe_producao_liberada): liberado = produção, travado = homologação; a tela não escolhe
    const amb = (await liberadoNf('nfe_producao_liberada')) ? 1 : 2;
    // quem pode emitir: dono/sócio da empresa ou gerente de uma loja ligada a ela
    const [perm] = await q(`select 1 ok from empresas e where e.id=$1 and (e.dono_id=$2 or exists (select 1 from lojas l join acessos a on a.ml_user_id=l.ml_user_id where l.empresa_id=e.id and a.usuario_id=$2 and a.papel in ('dono','socio','gerente')))`, [b.empresa, u.uid]);
    if (!perm) return { erro: 'Você não pode emitir nota por esta empresa.' };
    const [emp] = await q('select id, dados, dono_id from empresas where id=$1', [b.empresa]);
    const e = emp.dados, regime = regimeDe(e);
    if (!['mei', 'simples'].includes(regime)) return { erro: `Emissão para ${REGIMES[regime].nome} ainda não está pronta no portal (precisa das alíquotas de ICMS/PIS/COFINS por produto).` };
    const sit = empresaCompleta(e); if (!sit.pode) return { erro: sit.motivo };
    const [cr] = await q('select chave_cifrada, cadeia_pem from certificados where empresa_id=$1 and ativo order by id desc limit 1', [emp.id]);
    if (!cr?.chave_cifrada) return { erro: 'Envie o certificado A1 desta empresa.' };
    // devolução ao fornecedor: destinatário, itens e impostos saem do XML da compra; o usuário só escolhe as quantidades
    let compra = null;
    if (tipo === 'devolucao_fornecedor') {
      const [c] = await q('select chave, estoque_id::text estoque, xml from nfe_compras where chave=$1', [soDig(b.ref_chave, 44)]);
      if (!c) return { erro: 'Abra a nota de compra (XML) antes de devolver.' };
      if (c.estoque && (await nivelEstoque(u.uid, c.estoque)) < 2) return { erro: 'Você não mexe no estoque desta nota de compra.' };
      const n = lerNfeXml(c.xml);
      if (soDig(n.dest_doc, 14) && soDig(n.dest_doc, 14) !== soDig(e.cnpj, 14)) return { erro: 'Essa nota de compra não foi emitida para esta empresa (o destinatário dela é outro CNPJ).' };
      // devolução de compra sai com CSOSN 900, que a SEFAZ não aceita para destinatário não contribuinte (rejeição 600)
      const ieForn = soDig(b.ie_fornecedor || n.emit.ie, 14);
      if (ieForn.length < 2) return { erro: 'A nota de compra não traz a inscrição estadual do fornecedor. A devolução de compra sai com CSOSN 900, que a SEFAZ não aceita para quem não é contribuinte (rejeição 600). Confira a inscrição estadual com o fornecedor e informe no campo da nota.', pede_ie: true };
      n.emit.ie = ieForn;
      const devs = await q(`select itens from nfe where ref_chave=$1 and tipo='devolucao_fornecedor' and status in ('autorizada','enviando')`, [n.chave]);
      const ja = {}; for (const d of devs) for (const i of d.itens || []) ja[i.nItem] = (ja[i.nItem] || 0) + Number(i.qtd || 0);
      const pedidos = (Array.isArray(b.itens) ? b.itens : []).map((i) => ({ nItem: Number(i.nItem), qtd: Number(String(i.qtd).replace(',', '.')), sku: limpaSku(i.sku) })).filter((i) => i.qtd > 0);
      if (!pedidos.length) return { erro: 'Informe a quantidade de ao menos um item a devolver.' };
      const its = [];
      for (const pdi of pedidos) {
        const o = n.itens.find((i) => i.nItem === pdi.nItem); if (!o) return { erro: `Item ${pdi.nItem} não existe na nota de compra.` };
        const livre = Math.round((o.qtd - (ja[o.nItem] || 0)) * 10000) / 10000;
        if (pdi.qtd > livre + 1e-9) return { erro: `Item ${o.nItem} (${o.cProd}): só ${livre} disponível para devolver (comprado ${o.qtd}, já devolvido ${ja[o.nItem] || 0}).` };
        const f = o.qtd ? pdi.qtd / o.qtd : 0, pr = (v) => r2(v * f);
        its.push({ nItem: o.nItem, sku: pdi.sku || limpaSku(o.cProd), cProd: o.cProd, xProd: o.xProd, ncm: soDig(o.ncm, 8), ean: o.ean, cfop: '5202', qtd: pdi.qtd, vUn: o.vUn, orig: o.orig,
          vDesc: pr(o.vDesc), vFrete: pr(o.vFrete), vSeg: pr(o.vSeg), vOutro: pr(o.vOutro),
          icms: o.icms.vICMS > 0 ? { modBC: o.icms.modBC, vBC: pr(o.icms.vBC), pICMS: o.icms.pICMS, vICMS: pr(o.icms.vICMS) } : null,
          st: o.st.vICMSST > 0 ? { modBCST: o.st.modBCST, pMVAST: o.st.pMVAST, vBCST: pr(o.st.vBCST), pICMSST: o.st.pICMSST, vICMSST: pr(o.st.vICMSST) } : null,
          vIPIDevol: pr(o.vIPI), pDevol: Math.min(100, r2(f * 100)) });
      }
      b.itens = its; b.dest = { ...n.emit, email: '' }; compra = { chave: n.chave, estoque: c.estoque, numero: n.numero, serie: n.serie };
    }
    // destinatário
    const dd = b.dest || {}, doc = soDig(dd.doc, 14);
    if (!validaDoc(doc)) return { erro: 'CPF/CNPJ do destinatário inválido.' };
    const de = dd.end || {};
    if (!de.xLgr || !de.xBairro || soDig(de.cMun, 7).length !== 7 || !de.xMun || soDig(de.CEP, 8).length !== 8 || !/^[A-Z]{2}$/.test(String(de.UF || '').toUpperCase())) return { erro: 'Endereço do destinatário incompleto (rua, bairro, cidade, código IBGE do município, UF e CEP).' };
    // itens
    const itens = (Array.isArray(b.itens) ? b.itens : []).slice(0, 990).map((i) => ({ sku: limpaSku(i.sku), cProd: String(i.cProd || i.sku || '').trim(), xProd: String(i.xProd || '').trim(), ncm: soDig(i.ncm, 8), ean: String(i.ean || '').trim(),
      cfop: soDig(i.cfop, 4), qtd: Number(String(i.qtd).replace(',', '.')), vUn: Number(String(i.vUn).replace(',', '.')), orig: Number(i.orig ?? 0),
      ...(tipo === 'devolucao_fornecedor' ? { nItem: i.nItem, vDesc: i.vDesc, vFrete: i.vFrete, vSeg: i.vSeg, vOutro: i.vOutro, icms: i.icms, st: i.st, vIPIDevol: i.vIPIDevol, pDevol: i.pDevol } : {}) }));
    if (!itens.length) return { erro: 'Inclua ao menos um item.' };
    for (const [k, i] of itens.entries()) {
      if (!i.cProd || !i.xProd) return { erro: `Item ${k + 1}: código e descrição.` };
      if (i.ncm.length !== 8) return { erro: `Item ${k + 1} (${i.cProd}): NCM com 8 dígitos.` };
      if (!(i.qtd > 0) || !(i.vUn > 0)) return { erro: `Item ${k + 1} (${i.cProd}): quantidade e valor.` };
      if (i.cfop.length !== 4 && tipo === 'avulsa') return { erro: `Item ${k + 1} (${i.cProd}): CFOP.` }; // venda e devoluções: o CFOP vem da regra quando falta
    }
    let finNFe = 1, tpNF = 1, natOp = String(b.natOp || '').trim(), refNFe = null, intermed = null, pagoPedido = null, modFrete = Number.isInteger(+b.modFrete) ? +b.modFrete : 9;
    const regras = await regrasDa(emp.id);
    if (tipo === 'venda') {
      // CFOP de venda: o do item (vem do cadastro do produto) ou o automático da regra "venda"; tem de ser de saída (5/6)
      itens.forEach((i) => { if (!/^[56]\d{3}$/.test(i.cfop)) i.cfop = regras.venda.dentro; i.cfop = cfopParaDestino(i.cfop, false, regras); if (regime === 'mei' && CFOP_ST.includes(i.cfop)) i.cfop = regras.venda.dentro; });
      natOp = natOp || (itens.every((i) => CFOP_ST.includes(i.cfop)) ? regras.venda_st.natop : regras.venda.natop);
      if (b.loja) { const [l] = await q('select coalesce(apelido, ml_user_id::text) apelido from lojas where ml_user_id=$1 and empresa_id=$2', [b.loja, emp.id]); if (l) { intermed = { id: l.apelido }; modFrete = 0; } }
    } else if (tipo === 'devolucao') {
      const [orig] = await q('select chave, empresa_id::text empresa, status from nfe where chave=$1', [soDig(b.ref_chave, 44)]);
      if (!orig || orig.empresa !== String(emp.id) || orig.status !== 'autorizada') return { erro: 'A devolução precisa da nota de venda autorizada desta empresa.' };
      refNFe = orig.chave; finNFe = 4; tpNF = 0; natOp = natOp || 'DEVOLUCAO DE VENDA'; modFrete = 9;
      const [ov] = await q('select itens from nfe where chave=$1', [orig.chave]);
      const prev = await q(`select itens from nfe where ref_chave=$1 and tipo='devolucao' and status in ('autorizada','enviando')`, [orig.chave]);
      const vendido = {}, devolvido = {};
      for (const i of ov?.itens || []) vendido[i.cProd] = (vendido[i.cProd] || 0) + Number(i.qtd || 0);
      for (const d of prev) for (const i of d.itens || []) devolvido[i.cProd] = (devolvido[i.cProd] || 0) + Number(i.qtd || 0);
      const pedido = {}; for (const i of itens) pedido[i.cProd] = (pedido[i.cProd] || 0) + i.qtd;
      for (const [c, qd] of Object.entries(pedido)) {
        if (!(c in vendido)) return { erro: `O item ${c} não está na nota de venda.` };
        const livre = Math.round((vendido[c] - (devolvido[c] || 0)) * 10000) / 10000;
        if (qd > livre + 1e-9) return { erro: `Item ${c}: só ${livre} pode ser devolvido (vendido ${vendido[c]}, já devolvido ${devolvido[c] || 0}).` };
      }
      itens.forEach((i) => { i.cfop = regras.devolucao_venda.dentro; });
    } else if (tipo === 'devolucao_fornecedor') {
      refNFe = compra.chave; finNFe = 4; tpNF = 1; natOp = natOp || 'DEVOLUCAO DE COMPRA PARA COMERCIALIZACAO'; modFrete = Number.isInteger(+b.modFrete) ? +b.modFrete : 9;
      itens.forEach((i) => { i.cfop = regras.devolucao_compra.dentro; });
    } else {
      natOp = natOp || 'VENDA DE MERCADORIA';
      if (soDig(b.ref_chave, 44).length === 44) { refNFe = soDig(b.ref_chave, 44); finNFe = Number(b.finNFe) === 4 ? 4 : 1; }
      tpNF = Number(b.tpNF) === 0 ? 0 : 1;
    }
    if (regime === 'mei') { const ruim = itens.find((i) => !CFOP_MEI.includes(i.cfop) && !CFOP_MEI.includes(String(+i.cfop[0] + 1) + i.cfop.slice(1))); if (ruim) return { erro: `CFOP ${ruim.cfop} (item ${ruim.cProd}) não é aceito para MEI. MEI só emite com ${CFOP_MEI.join(', ')} (NT 2024.001)${CFOP_ST.includes(ruim.cfop) ? '; produto com ST sai como 5102 no MEI' : ''}. Ajuste o CFOP do produto no Fiscal.` }; }
    if (tipo === 'venda' && b.pedido) {
      const [ja] = await q(`select numero from nfe where pedido_id=$1 and tipo='venda' and status in ('autorizada','enviando') and empresa_id=$2`, [String(b.pedido), emp.id]);
      if (ja && !b.forcar) return { erro: `O pedido ${b.pedido} já tem a nota ${ja.numero}.`, duplicada: true };
      // nota que ficou em "erro" (conexão caiu) pode ter sido autorizada na SEFAZ sem o portal saber: emitir outra duplicaria a venda. Não passa nem com "forçar"; resolve com "Consultar na SEFAZ".
      const [pend] = await q(`select numero, serie from nfe where pedido_id=$1 and tipo='venda' and status='erro' and ambiente=$2 and empresa_id=$3 order by id desc limit 1`, [String(b.pedido), amb, emp.id]);
      if (pend) return { erro: `O pedido ${b.pedido} tem a nota ${pend.serie}/${pend.numero} em erro (sem resposta da SEFAZ). Ela pode ter sido autorizada. Consulte na SEFAZ (botão na lista de notas) antes de emitir de novo.`, pendente_consulta: true };
      // valor pago pelo comprador, para conferir contra o total da nota antes de emitir
      const [pg] = await q(`select coalesce((select sum(coalesce((x->>'total_pago')::numeric, (x->>'valor')::numeric + coalesce((x->>'frete_pago')::numeric, 0)))
        from jsonb_array_elements(coalesce(dados->'pagamentos','[]'::jsonb)) x where x->>'status'='approved'), pago)::float pago from ml_pedidos where id=$1::bigint`, [String(b.pedido)]);
      if (pg && pg.pago > 0) pagoPedido = r2(pg.pago); // zerado (cancelado ou ainda sem sincronizar) não serve de referência
    }
    // série e número
    const usoSerie = tipo === 'devolucao' || tipo === 'devolucao_fornecedor' ? 'devolucao' : tipo === 'avulsa' ? 'avulsa' : 'venda';
    const serie = b.serie !== undefined && b.serie !== '' ? Number(b.serie) : await serieParaUso(emp.id, amb, usoSerie);
    if (serie === null || !Number.isInteger(serie) || serie < 0 || serie > 889) return { erro: 'Nenhuma série ativa para este tipo de nota. Cadastre em Séries.' };
    const numero = await proximoNumero(emp.id, amb, serie);
    const dest = { doc, xNome: String(dd.xNome || '').trim(), ie: soDig(dd.ie, 14), email: String(dd.email || '').trim().slice(0, 60), end: { ...de, UF: String(de.UF).toUpperCase(), cMun: soDig(de.cMun, 7) } };
    if (dest.xNome.length < 2) return { erro: 'Nome do destinatário.' };
    // grupo de pagamento: em venda de pedido do ML vem do próprio pagamento aprovado (cartão: bandeira e autorização)
    const pagNota = b.pag || (tipo === 'venda' && b.pedido ? await pagDoPedido(b.pedido) : null);
    const nota = { tipo, natOp, finNFe, tpNF, dest, itens, frete: compra ? 0 : Number(b.frete || 0), desconto: compra ? 0 : Number(b.desconto || 0), intermed, refNFe, modFrete, regras, compra: !!compra, indFinal: compra ? 0 : 1,
      infCpl: [b.infCpl, refNFe && tipo === 'devolucao' ? `Devolucao referente a NF-e ${refNFe}` : '', compra ? `Devolucao de compra referente a NF-e ${compra.numero}/${compra.serie} chave ${compra.chave}` : '', b.pedido ? `Pedido Mercado Livre ${b.pedido}` : ''].filter(Boolean).join(' | '), pag: pagNota };
    const { chave, corpo, vNF } = montarNota(e, nota, numero, serie, amb);
    // A nota de venda tem de fechar com o valor pago pelo comprador (frete pago por ele incluído). Nota abaixo do pago fica
    // devendo NF-e complementar ao Mercado Livre e, acima do limite, tem a importação recusada e o envio travado.
    if (pagoPedido != null && !b.forcar_valor) {
      const dif = r2(vNF - pagoPedido);
      if (Math.abs(dif) > 0.009) return { erro: `O total da nota (R$ ${vNF.toFixed(2)}) não fecha com o valor pago pelo comprador no pedido ${b.pedido} (R$ ${pagoPedido.toFixed(2)}): diferença de R$ ${dif.toFixed(2)}. Confira o frete e o desconto antes de emitir.`, divergencia_valor: true, vNF, pago: pagoPedido };
    }
    const key = (await decifrar(cr.chave_cifrada)).toString('utf8');
    const icp = (await cfg('sefaz_ca_pem')) || '';
    const cred = { key, cert: cr.cadeia_pem, ca: icp ? [...tls.rootCertificates, icp] : undefined };
    const nfeXml = assinarNFe(chave, corpo, key, cr.cadeia_pem);
    const env = `<enviNFe xmlns="${NS}" versao="4.00"><idLote>${String(Date.now()).slice(-15)}</idLote><indSinc>1</indSinc>${nfeXml}</enviNFe>`;
    const [reg] = await q(`insert into nfe(empresa_id, ambiente, serie, numero, chave, status, xml_enviado, criado_por, tipo, natop, finalidade, ref_chave, pedido_id, ml_user_id_loja, dest, itens, total)
        values ($1,$2,$3,$4,$5,'enviando',$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) returning id`,
      [emp.id, amb, serie, numero, chave, nfeXml, u.uid, tipo, natOp, finNFe, refNFe, b.pedido ? String(b.pedido) : null, b.loja || null, JSON.stringify(dest), JSON.stringify(itens), vNF]);
    let status, cStat, xMotivo, nProt;
    try {
      const r = await soap(SEFAZ_URL(amb, 'nfeautorizacao4'), envelope('NFeAutorizacao4', env), cred, 'http://www.portalfiscal.inf.br/nfe/wsdl/NFeAutorizacao4/nfeAutorizacaoLote');
      const prot = (r.corpo.match(/<infProt[\s\S]*?<\/infProt>/) || [''])[0];
      cStat = tagXml(prot, 'cStat') || tagXml(r.corpo, 'cStat'); xMotivo = tagXml(prot, 'xMotivo') || tagXml(r.corpo, 'xMotivo'); nProt = tagXml(prot, 'nProt');
      status = cStat === '100' ? 'autorizada' : 'rejeitada';
      await q('update nfe set status=$1, cstat=$2, xmotivo=$3, protocolo=$4, xml_retorno=$5 where id=$6', [status, cStat, xMotivo, nProt, r.corpo.slice(0, 20000), reg.id]);
    } catch (err) {
      await q(`update nfe set status='erro', xmotivo=$1 where id=$2`, [String(err.code || err.message).slice(0, 200), reg.id]);
      return { erro: 'Sem resposta da SEFAZ agora. A nota ficou registrada como "erro"; confira antes de emitir de novo.', id: String(reg.id) };
    }
    // estoque: venda autorizada dá saída; devolução autorizada dá entrada (no estoque da loja ligada)
    let estoque = null;
    if (status === 'autorizada' && b.mexer_estoque !== false && amb === 1) {
      const [l] = b.loja ? await q('select estoque_id::text e from lojas where ml_user_id=$1', [b.loja]) : [null];
      const eid = compra?.estoque || l?.e || (await q('select l.estoque_id::text e from lojas l where l.empresa_id=$1 and l.estoque_id is not null limit 1', [emp.id]))[0]?.e;
      if (eid) {
        const ja = b.pedido ? (await q(`select 1 from estoque_mov where estoque_id=$1 and origem='venda_ml' and documento=$2 and not cancelado limit 1`, [eid, String(b.pedido)])).length : 0;
        if (!(tipo !== 'devolucao' && ja)) {
          const res = await baixarItensNota(u, eid, emp.dono_id, itens, tpNF === 1 ? 'saida' : 'entrada', tipo === 'devolucao_fornecedor' ? 'devolucao_fornecedor' : tpNF === 1 ? 'nfe_saida' : 'devolucao_cliente', chave, `NF ${numero}/${serie}`);
          await q('update nfe set estoque_id=$1 where id=$2', [eid, reg.id]);
          estoque = res.filter(Boolean).length ? 'com avisos: ' + res.filter(Boolean).join('; ') : 'lançado';
        } else estoque = 'já baixado pelo pedido';
      } else estoque = 'loja sem estoque vinculado';
    }
    if (status === 'autorizada' && b.pedido) await q(`update ml_pedidos set dados = dados - 'faturamento' where id::text=$1`, [String(b.pedido)]).catch(() => {});
    // nota de venda autorizada em produção: anexa o XML ao pedido no Mercado Livre (só retirada/envio próprio; drop_off, cross_docking e Full não aceitam este envio)
    let enviadaML = null;
    if (status === 'autorizada' && b.pedido && amb === 1 && tipo === 'venda') {
      const [pd] = await q(`select p.ml_user_id::text loja, p.pack_id::text pack, p.envio_id::text envio, p.envio_modo modo, p.dados->'envio'->>'modo' modo2 from ml_pedidos p where p.id::text=$1`, [String(b.pedido)]);
      if (pd) {
        enviadaML = await mandarNfAoMl(pd, b.pedido, reg.id, u.uid);
      }
    }
    return { id: String(reg.id), status, numero, serie, chave, cStat, xMotivo, protocolo: nProt, ambiente: amb, estoque, enviada_ml: enviadaML };
  },
  // Consulta a situação de uma nota pela chave (NFeConsultaProtocolo4). Só lê da SEFAZ; serve para nota que ficou em "erro" ou "enviando" quando a conexão caiu.
  async 'POST /api/nfe/consultar'(u, url, req) {
    const b = await req.json();
    const [n] = await q('select n.id, n.empresa_id, n.ambiente, n.serie, n.numero, n.chave, n.status, n.tipo, n.pedido_id, n.ml_user_id_loja, n.itens, n.xmotivo envio_erro, e.dono_id from nfe n join empresas e on e.id=n.empresa_id where n.id=$1', [b.id]);
    if (!n) return { erro: 'Nota não encontrada.' };
    const [perm] = await q(`select 1 ok from empresas e where e.id=$1 and (e.dono_id=$2 or exists (select 1 from lojas l join acessos a on a.ml_user_id=l.ml_user_id where l.empresa_id=e.id and a.usuario_id=$2 and a.papel in ('dono','socio','gerente')))`, [n.empresa_id, u.uid]);
    if (!perm) return { erro: 'Você não pode consultar nota desta empresa.' };
    if (!['erro', 'enviando'].includes(n.status)) return { erro: `Esta nota está "${n.status}"; a consulta serve só para nota em erro ou enviando.` };
    if (soDig(n.chave, 44).length !== 44) return { erro: 'Nota sem chave de acesso.' };
    const c = await certDaEmpresa(u.uid, n.empresa_id); if (!c || typeof c === 'string') return { erro: 'Certificado da empresa indisponível.' };
    const corpo = `<consSitNFe xmlns="${NS}" versao="4.00"><tpAmb>${n.ambiente}</tpAmb><xServ>CONSULTAR</xServ><chNFe>${n.chave}</chNFe></consSitNFe>`;
    let r;
    try { r = await soap(SEFAZ_URL(n.ambiente, 'nfeconsultaprotocolo4'), envelope('NFeConsultaProtocolo4', corpo), c, 'http://www.portalfiscal.inf.br/nfe/wsdl/NFeConsultaProtocolo4/nfeConsultaNF'); }
    catch (err) { return { erro: 'Sem resposta da SEFAZ agora (' + String(err.code || err.message).slice(0, 80) + '). Nada foi alterado; tente de novo em alguns minutos.' }; }
    const ret = (r.corpo.match(/<retConsSitNFe[\s\S]*?<\/retConsSitNFe>/) || [r.corpo])[0];
    const prot = (ret.match(/<protNFe[\s\S]*?<\/protNFe>/) || [''])[0];
    const cStat = tagXml(ret, 'cStat'), xMotivo = tagXml(ret, 'xMotivo');
    const cStatProt = tagXml(prot, 'cStat'), nProt = tagXml(prot, 'nProt');
    if (cStat === '217') { await q(`update nfe set status='nao_enviada', cstat='217', xmotivo=$1 where id=$2`, [(xMotivo + (n.envio_erro ? ' · erro no envio: ' + n.envio_erro : '')).slice(0, 300), n.id]); return { situacao: 'nao_consta', cStat, xMotivo, numero: n.numero, serie: n.serie, tipo: n.tipo, pedido: n.pedido_id, mensagem: `A SEFAZ não tem a nota ${n.serie}/${n.numero}: ela não foi autorizada. O número fica pulado (desde 01/11/2026 a SEFAZ-SP não pede inutilização) e a próxima emissão pega o número seguinte.` }; }
    if (cStat === '100' && cStatProt === '100' && nProt) {
      await q('update nfe set status=$1, cstat=$2, xmotivo=$3, protocolo=$4, xml_retorno=$5 where id=$6', ['autorizada', '100', xMotivo, nProt, r.corpo.slice(0, 20000), n.id]);
      let estoque = null, enviadaML = null;
      if (n.ambiente === 1 && n.tipo === 'venda') {
        const [l] = n.ml_user_id_loja ? await q('select estoque_id::text e from lojas where ml_user_id=$1', [n.ml_user_id_loja]) : [null];
        const eid = l?.e || (await q('select l.estoque_id::text e from lojas l where l.empresa_id=$1 and l.estoque_id is not null limit 1', [n.empresa_id]))[0]?.e;
        if (eid) {
          const ja = n.pedido_id ? (await q(`select 1 from estoque_mov where estoque_id=$1 and origem='venda_ml' and documento=$2 and not cancelado limit 1`, [eid, String(n.pedido_id)])).length : 0;
          const jaNota = (await q(`select 1 from estoque_mov where estoque_id=$1 and documento=$2 and not cancelado limit 1`, [eid, n.chave])).length;
          if (!ja && !jaNota) {
            const res = await baixarItensNota(u, eid, n.dono_id, n.itens, 'saida', 'nfe_saida', n.chave, `NF ${n.numero}/${n.serie}`);
            await q('update nfe set estoque_id=$1 where id=$2', [eid, n.id]);
            estoque = res.filter(Boolean).length ? 'com avisos: ' + res.filter(Boolean).join('; ') : 'lançado';
          } else estoque = 'já baixado';
        } else estoque = 'loja sem estoque vinculado';
        if (n.pedido_id) {
          const [pd] = await q(`select p.ml_user_id::text loja, p.pack_id::text pack, p.envio_id::text envio, p.envio_modo modo, p.dados->'envio'->>'modo' modo2 from ml_pedidos p where p.id::text=$1`, [String(n.pedido_id)]);
          if (pd) {
            enviadaML = await mandarNfAoMl(pd, n.pedido_id, n.id, u.uid);
          }
          await q(`update ml_pedidos set dados = dados - 'faturamento' where id::text=$1`, [String(n.pedido_id)]).catch(() => {});
        }
      } else if (n.tipo !== 'venda') estoque = 'não lançado automaticamente (nota de ' + n.tipo + '): confira o estoque';
      return { situacao: 'autorizada', cStat, xMotivo, protocolo: nProt, numero: n.numero, serie: n.serie, estoque, enviada_ml: enviadaML, mensagem: `A nota ${n.serie}/${n.numero} estava autorizada na SEFAZ. Protocolo ${nProt} gravado.` };
    }
    if (cStat === '101') { await q(`update nfe set status='cancelada', cancelada_em=now(), xml_retorno=$1 where id=$2`, [r.corpo.slice(0, 20000), n.id]); return { situacao: 'cancelada', cStat, xMotivo, mensagem: 'A SEFAZ informa que a nota está cancelada.' }; }
    return { situacao: 'outra', cStat, xMotivo, mensagem: `SEFAZ respondeu ${cStat} — ${xMotivo}. Nada foi alterado.` };
  },
  // Notas de venda autorizadas em produção cujo XML ainda não chegou ao Mercado Livre.
  // A marca é dados->'nf_ml' no pedido, gravada pelo mlauth quando o envio do XML dá certo.
  async 'GET /api/nfe/pendentes-ml'(u) {
    return q(`select n.id::text id, n.numero, n.serie, n.criado_em, n.pedido_id, n.total::float total,
          coalesce(p.envio_modo, p.dados->'envio'->>'modo') modo, p.envio_id::text envio, p.dados->'envio'->>'status' envio_status,
          p.dados->'envio'->>'substatus' envio_substatus, j.tipo job_tipo, j.status job_status, j.http_status, left(j.resposta, 300) job_resposta
        from nfe n join empresas e on e.id=n.empresa_id
        left join ml_pedidos p on p.id::text = n.pedido_id
        left join lateral (select tipo, status, http_status, resposta from ml_jobs where tipo in ('nf_ml','nf_envio') and referencia=n.pedido_id order by id desc limit 1) j on true
        where n.ambiente=1 and n.tipo='venda' and n.status='autorizada' and n.pedido_id is not null
          and (p.dados -> 'nf_ml') is null
          and not exists (select 1 from ml_jobs where tipo in ('nf_ml','nf_envio') and referencia=n.pedido_id and status='ok')
          and ${EMP_VISIVEL(1)}
        order by n.numero desc limit 50`, [u.uid]);
  },
  // Reenvia ao ML o XML de uma nota já autorizada. Não emite nota nova nem mexe em valor.
  async 'POST /api/nfe/reenviar-ml'(u, url, req) {
    const b = await req.json();
    const [n] = await q(`select n.id::text id, n.numero, n.serie, n.pedido_id, n.status, n.ambiente, n.tipo
        from nfe n join empresas e on e.id=n.empresa_id where n.id=$1 and ${EMP_VISIVEL(2)}`, [b.id, u.uid]);
    if (!n) return { erro: 'Nota não encontrada.' };
    if (n.ambiente !== 1 || n.tipo !== 'venda' || n.status !== 'autorizada') return { erro: 'Só reenvia nota de venda autorizada em produção.' };
    if (!n.pedido_id) return { erro: 'Essa nota não está ligada a um pedido do Mercado Livre.' };
    const [pd] = await q(`select p.ml_user_id::text loja, p.pack_id::text pack, p.envio_id::text envio, p.envio_modo modo, p.dados->'envio'->>'modo' modo2,
        (p.dados->'nf_ml') is not null ja from ml_pedidos p where p.id::text=$1`, [String(n.pedido_id)]);
    if (!pd) return { erro: 'Pedido não encontrado no portal.' };
    if (pd.ja) return { erro: 'O XML dessa nota já consta como enviado ao Mercado Livre.' };
    // envio que já deu certo antes de o portal passar a registrar a marca: não reenvia (o ML recusaria por nota duplicada)
    const [okAntes] = await q(`select tipo, http_status from ml_jobs where tipo in ('nf_ml','nf_envio') and referencia=$1 and status='ok' order by id desc limit 1`, [String(n.pedido_id)]);
    if (okAntes) return { erro: `O Mercado Livre já aceitou o XML dessa nota (${okAntes.tipo}, HTTP ${okAntes.http_status}). Nada a reenviar.` };
    return { nota: n.serie + '/' + n.numero, pedido: n.pedido_id, resultado: await mandarNfAoMl(pd, n.pedido_id, n.id, u.uid) };
  },
  async 'POST /api/nfe/cancelar'(u, url, req) {
    const b = await req.json();
    const [n] = await q('select id, empresa_id, ambiente, chave, protocolo, status, criado_em, estoque_id::text eid, itens, tipo, numero, serie from nfe where id=$1', [b.id]);
    if (!n || !(await empresaDo(u.uid, n.empresa_id))) return { erro: 'Só o dono ou um sócio da empresa cancela nota.' };
    if (n.status !== 'autorizada') return { erro: 'Só nota autorizada pode ser cancelada.' };
    const just = semAcento(b.justificativa, 255);
    if (just.length < 15) return { erro: 'Justificativa com pelo menos 15 caracteres.' };
    const c = await certDaEmpresa(u.uid, n.empresa_id); if (!c || typeof c === 'string') return { erro: 'Certificado da empresa indisponível.' };
    const cnpj = c.empresa.dados.cnpj, id = `ID110111${n.chave}01`;
    const corpo = `${t('cOrgao', 35)}${t('tpAmb', n.ambiente)}${t('CNPJ', cnpj)}${t('chNFe', n.chave)}${t('dhEvento', dhSP())}${t('tpEvento', 110111)}${t('nSeqEvento', 1)}${t('verEvento', '1.00')}<detEvento versao="1.00">${t('descEvento', 'Cancelamento')}${t('nProt', n.protocolo)}${t('xJust', just)}</detEvento>`;
    const evento = `<evento xmlns="${NS}" versao="1.00">${assinarBloco('infEvento', id, corpo, c.key, c.cert)}</evento>`;
    const env = `<envEvento xmlns="${NS}" versao="1.00"><idLote>${String(Date.now()).slice(-15)}</idLote>${evento}</envEvento>`;
    try {
      const r = await soap(SEFAZ_URL(n.ambiente, 'nferecepcaoevento4'), envelope('NFeRecepcaoEvento4', env), c, 'http://www.portalfiscal.inf.br/nfe/wsdl/NFeRecepcaoEvento4/nfeRecepcaoEvento');
      const ret = (r.corpo.match(/<retEvento[\s\S]*?<\/retEvento>/) || [r.corpo])[0];
      const cStat = tagXml(ret, 'cStat'), xMotivo = tagXml(ret, 'xMotivo'), nProt = tagXml(ret, 'nProt');
      if (!['135', '155'].includes(cStat)) return { erro: `SEFAZ: ${cStat} — ${xMotivo}` };
      await q(`update nfe set status='cancelada', cancelada_em=now(), protocolo_canc=$1, motivo_canc=$2, xml_evento=$3 where id=$4`, [nProt, just, evento + ret, n.id]);
      // estorna o estoque que a nota tinha movimentado — recalcula pelos SKUs que o movimento realmente usou
      // (com kit, pode ser o(s) componente(s) da composição, não o código do item vendido na nota)
      if (n.eid) { const movs = await q(`select id, sku from estoque_mov where estoque_id=$1 and documento=$2 and not cancelado`, [n.eid, n.chave]);
        for (const m of movs) { await q('update estoque_mov set cancelado=true, editado_em=now(), editado_por=$2 where id=$1', [m.id, u.uid]); await q('insert into estoque_mov_hist (mov_id, acao, motivo, usuario_id) values ($1,$2,$3,$4)', [m.id, 'cancelar', 'nota cancelada: ' + just, u.uid]); }
        for (const sku of [...new Set(movs.map((m) => m.sku))]) await recalcularItem(n.eid, sku); }
      return { ok: true, cStat, xMotivo };
    } catch (err) { return { erro: 'Sem resposta da SEFAZ: ' + String(err.code || err.message).slice(0, 120) }; }
  },
  async 'POST /api/nfe/inutilizar'(u, url, req) {
    const b = await req.json();
    // SP encerrou o serviço de inutilização (Ajustes SINIEF 38/2026 e 40/2026; NT 2023.002 v1.02): a SEFAZ responde 998
    if (!b.forcar_teste) return { erro: 'São Paulo não aceita mais inutilização de numeração desde novembro de 2026 (a SEFAZ responde 998 – Serviço Desativado). Número pulado não precisa ser inutilizado.' };
    if (!(await empresaDo(u.uid, b.empresa))) return { erro: 'Só o dono ou um sócio da empresa inutiliza numeração.' };
    const amb = Number(b.ambiente) === 1 ? 1 : 2;
    if (amb === 1 && !(await liberadoNf('nfe_producao_liberada'))) return { erro: 'Produção travada no Admin.' };
    const serie = Number(b.serie), de = Number(b.de), ate = Number(b.ate || b.de);
    if (!Number.isInteger(serie) || serie < 0 || serie > 889 || !(de > 0) || !(ate >= de) || ate - de > 9999) return { erro: 'Série e faixa de números inválidas.' };
    const [usada] = await q(`select numero from nfe where empresa_id=$1 and ambiente=$2 and serie=$3 and numero between $4 and $5 and status in ('autorizada','cancelada','enviando') limit 1`, [b.empresa, amb, serie, de, ate]);
    if (usada) return { erro: `A nota ${usada.numero} dessa faixa já foi usada; não pode ser inutilizada.` };
    const just = semAcento(b.justificativa, 255);
    if (just.length < 15) return { erro: 'Justificativa com pelo menos 15 caracteres.' };
    const c = await certDaEmpresa(u.uid, b.empresa); if (!c || typeof c === 'string') return { erro: 'Certificado da empresa indisponível.' };
    const cnpj = c.empresa.dados.cnpj, ano = dhSP().slice(2, 4);
    const id = `ID35${ano}${cnpj}55${String(serie).padStart(3, '0')}${String(de).padStart(9, '0')}${String(ate).padStart(9, '0')}`;
    const corpo = `${t('tpAmb', amb)}${t('xServ', 'INUTILIZAR')}${t('cUF', 35)}${t('ano', ano)}${t('CNPJ', cnpj)}${t('mod', 55)}${t('serie', serie)}${t('nNFIni', de)}${t('nNFFin', ate)}${t('xJust', just)}`;
    const xml = `<inutNFe xmlns="${NS}" versao="4.00">${assinarBloco('infInut', id, corpo, c.key, c.cert)}</inutNFe>`;
    const [reg] = await q(`insert into nfe_inutil (empresa_id, ambiente, serie, de, ate, motivo, status, criado_por) values ($1,$2,$3,$4,$5,$6,'enviando',$7) returning id`, [b.empresa, amb, serie, de, ate, just, u.uid]);
    try {
      const r = await soap(SEFAZ_URL(amb, 'nfeinutilizacao4'), envelope('NFeInutilizacao4', xml), c, 'http://www.portalfiscal.inf.br/nfe/wsdl/NFeInutilizacao4/nfeInutilizacaoNF');
      const cStat = tagXml(r.corpo, 'cStat'), xMotivo = tagXml(r.corpo, 'xMotivo'), nProt = tagXml(r.corpo, 'nProt');
      const ok = cStat === '102';
      await q('update nfe_inutil set status=$1, cstat=$2, xmotivo=$3, protocolo=$4, xml_retorno=$5 where id=$6', [ok ? 'ok' : 'rejeitada', cStat, xMotivo, nProt, r.corpo.slice(0, 20000), reg.id]);
      return ok ? { ok: true, cStat, xMotivo } : { erro: `SEFAZ: ${cStat} — ${xMotivo}` };
    } catch (err) { await q(`update nfe_inutil set status='erro', xmotivo=$1 where id=$2`, [String(err.code || err.message).slice(0, 200), reg.id]); return { erro: 'Sem resposta da SEFAZ.' }; }
  },
  async 'POST /api/ml/conectar'(u) {
    // pedido de conexão com o ML: state de uso único, válido por 10 minutos, amarrado a quem está logado
    const state = crypto.randomBytes(24).toString('base64url');
    await q("delete from ml_oauth_state where criado_em < now() - interval '1 day'");
    await q('insert into ml_oauth_state (state, usuario_id) values ($1, $2)', [state, u.uid]);
    const cid = await seg('ml_client_id'), redir = await seg('ml_redirect_uri');
    return { url: 'https://auth.mercadolivre.com.br/authorization?' + new URLSearchParams({ response_type: 'code', client_id: cid, redirect_uri: redir, state }) };
  },

  // ---------- acessos e convites ----------
  async 'GET /api/acessos'(u) {
    const lojas = await lojasDo(u.uid);
    const res = [];
    for (const l of lojas) {
      const pessoas = DONOS.includes(l.papel) || l.papel === 'gerente'
        ? await q(`select a.usuario_id::text id, us.email, us.nome, a.papel, a.criado_em from acessos a join usuarios us on us.id=a.usuario_id where a.ml_user_id=$1 order by case a.papel when 'dono' then 0 when 'socio' then 1 when 'gerente' then 2 when 'operador' then 3 else 4 end, us.email`, [l.id])
        : await q(`select a.usuario_id::text id, us.email, us.nome, a.papel from acessos a join usuarios us on us.id=a.usuario_id where a.ml_user_id=$1 and a.papel in ('dono','socio')`, [l.id]);
      res.push({ ...l, pode_gerir: DONOS.includes(l.papel), pessoas });
    }
    return { eu: u.uid, lojas: res, papeis: PAPEIS };
  },
  async 'POST /api/acessos'(u, url, req) {
    const b = await req.json();
    const ml = String(b.loja || ''), papel = String(b.papel || '');
    const email = String(b.email || '').trim().toLowerCase();
    if ((await nivelLoja(u.uid, ml)) < 5) return { erro: 'Só o dono ou um sócio da loja libera acessos.' };
    if (!PAPEIS.includes(papel)) return { erro: 'Nível inválido.' };
    if (!/^[^\s@<>"']{1,64}@[^\s@<>"']{1,190}\.[a-z]{2,}$/.test(email)) return { erro: 'E-mail inválido (use o Gmail com que a pessoa vai entrar).' };
    let [us] = await q(`select id from usuarios where ${EMAIL_NORM}=$1`, [normEmail(email)]);
    if (!us) [us] = await q('insert into usuarios (email) values ($1) returning id', [email]);
    const [atual] = await q('select papel from acessos where usuario_id=$1 and ml_user_id=$2', [us.id, ml]);
    if (atual?.papel === 'dono') return { erro: 'Essa pessoa já é a dona da loja.' };
    await q(`insert into acessos (usuario_id, ml_user_id, papel, concedido_por) values ($1,$2,$3,$4)
             on conflict (usuario_id, ml_user_id) do update set papel=excluded.papel, concedido_por=excluded.concedido_por`, [us.id, ml, papel, u.uid]);
    return { ok: true };
  },
  async 'POST /api/acessos/remover'(u, url, req) {
    const b = await req.json();
    const ml = String(b.loja || ''), alvo = String(b.usuario || '');
    const proprio = alvo === String(u.uid);
    if (!proprio && (await nivelLoja(u.uid, ml)) < 5) return { erro: 'Só o dono ou um sócio da loja tira acessos.' };
    const [a] = await q('select papel from acessos where usuario_id=$1 and ml_user_id=$2', [alvo, ml]);
    if (!a) return { erro: 'Acesso não encontrado.' };
    if (a.papel === 'dono') return { erro: 'O dono da loja não pode ser removido.' };
    await q('delete from acessos where usuario_id=$1 and ml_user_id=$2', [alvo, ml]);
    return { ok: true };
  },
  // ---------- estoque físico ----------
  async 'GET /api/estoques'(u) {
    const ests = await estoquesDo(u.uid);
    const minhas = (await lojasDo(u.uid)).filter((l) => DONOS.includes(l.papel));
    const vinc = minhas.length ? await q(`select l.ml_user_id::text id, coalesce(l.apelido, 'Loja ' || l.ml_user_id) apelido, l.estoque_id::text estoque,
        (select a.usuario_id::text from acessos a where a.ml_user_id=l.ml_user_id and a.papel='dono' limit 1) dono_id from lojas l where l.ml_user_id = any($1::bigint[])`, ['{' + minhas.map((l) => l.id).join(',') + '}']) : [];
    // estoque de cada loja que a pessoa enxerga (para a tela abrir no estoque da loja escolhida no topo)
    const todas = await q(`select l.ml_user_id::text id, coalesce(l.apelido, 'Loja ' || l.ml_user_id) apelido, l.estoque_id::text estoque, a.papel from acessos a join lojas l on l.ml_user_id=a.ml_user_id where a.usuario_id=$1`, [u.uid]);
    return { estoques: ests, lojas_para_vincular: vinc, lojas: todas };
  },
  async 'POST /api/estoques'(u, url, req) {
    const b = await req.json();
    const nome = String(b.nome || '').trim().slice(0, 80);
    if (nome.length < 2) return { erro: 'Dê um nome ao estoque.' };
    // estoque de uma loja: dono ou sócio cria no nome do DONO da loja e já liga (não mistura com o estoque de quem clicou)
    if (b.loja) {
      if ((await nivelLoja(u.uid, String(b.loja))) < 5) return { erro: 'Só o dono ou um sócio da loja cria o estoque dela.' };
      const [d] = await q(`select a.usuario_id from acessos a where a.ml_user_id=$1 and a.papel='dono' limit 1`, [b.loja]);
      if (!d) return { erro: 'A loja não tem dono cadastrado no portal.' };
      const [e] = await q('insert into estoques (usuario_id, nome) values ($1,$2) returning id::text id', [d.usuario_id, nome]);
      await q('update lojas set estoque_id=$1 where ml_user_id=$2 and estoque_id is null', [e.id, b.loja]);
      return { ok: true, id: e.id };
    }
    const [e] = await q('insert into estoques (usuario_id, nome) values ($1,$2) returning id::text id', [u.uid, nome]);
    return { ok: true, id: e.id };
  },
  async 'POST /api/estoques/vincular'(u, url, req) {
    // estoque só agrupa lojas da mesma pessoa: o estoque tem de ser seu e você tem de ser dono/sócio da loja
    const b = await req.json();
    if ((await nivelLoja(u.uid, String(b.loja || ''))) < 5) return { erro: 'Só o dono ou um sócio da loja escolhe o estoque dela.' };
    if (b.estoque) {
      const [e] = await q(`select 1 from estoques e where e.id=$1 and (e.usuario_id=$2 or e.usuario_id = (select a.usuario_id from acessos a where a.ml_user_id=$3 and a.papel='dono' limit 1))`, [b.estoque, u.uid, b.loja]);
      if (!e) return { erro: 'Escolha um estoque seu ou do dono da loja.' };
    }
    await q('update lojas set estoque_id=$1 where ml_user_id=$2', [b.estoque || null, b.loja]);
    return { ok: true };
  },
  async 'GET /api/estoque'(u, url) {
    const eid = url.searchParams.get('e');
    const nivel = await nivelEstoque(u.uid, eid);
    if (nivel < 1) return { erro: 'Estoque não encontrado.' };
    const itens = await q(`select i.sku, i.descricao, i.qtd::float qtd, i.custo_medio::float custo_medio, i.estoque_min::float estoque_min, i.localizacao, i.atualizado_em,
        (select max(m.criado_em) from estoque_mov m where m.estoque_id=i.estoque_id and m.sku=i.sku and not m.cancelado and m.qtd>0) ultima_entrada,
        (select max(m.criado_em) from estoque_mov m where m.estoque_id=i.estoque_id and m.sku=i.sku and not m.cancelado and m.qtd<0) ultima_saida,
        (select coalesce(-sum(m.qtd),0)::float from estoque_mov m where m.estoque_id=i.estoque_id and m.sku=i.sku and not m.cancelado and m.qtd<0 and m.criado_em > now()-interval '90 days' and m.tipo not in ('ajuste','inventario')) saidas90
        from estoque_itens i where i.estoque_id=$1 order by (i.qtd < 0) desc, i.sku`, [eid]);
    const movs = await q(`select m.id::text id, m.criado_em, m.sku, m.qtd::float qtd, m.tipo, m.origem, m.documento, m.fornecedor, m.custo_unit::float custo_unit, m.saldo_apos::float saldo_apos,
        m.referencia, m.obs, m.cancelado, m.editado_em, m.emprestimo_id is not null emprestimo, us.email por
        from estoque_mov m left join usuarios us on us.id=m.usuario_id where m.estoque_id=$1 order by m.id desc limit 500`, [eid]);
    const outros = (await estoquesDo(u.uid)).filter((e) => e.meu && e.id !== String(eid)).map((e) => ({ id: e.id, nome: e.nome }));
    const reservas = await reservasEstoque(eid);
    return { nivel, itens, movs, reservas, transferir_para: nivel >= 5 ? outros : [] };
  },
  async 'GET /api/estoque/kardex'(u, url) {
    const eid = url.searchParams.get('e'), sku = limpaSku(url.searchParams.get('sku'));
    if ((await nivelEstoque(u.uid, eid)) < 1) return { erro: 'Estoque não encontrado.' };
    const movs = await q(`select m.id::text id, m.criado_em, m.qtd::float qtd, m.tipo, m.origem, m.documento, m.fornecedor, m.custo_unit::float custo_unit, m.saldo_apos::float saldo_apos,
        m.referencia, m.obs, m.cancelado, m.editado_em, us.email por from estoque_mov m left join usuarios us on us.id=m.usuario_id where m.estoque_id=$1 and m.sku=$2 order by m.id`, [eid, sku]);
    const hist = await q(`select h.mov_id::text mov_id, h.acao, h.antes, h.depois, h.motivo, h.em, us.email por from estoque_mov_hist h join estoque_mov m on m.id=h.mov_id left join usuarios us on us.id=h.usuario_id
        where m.estoque_id=$1 and m.sku=$2 order by h.id desc`, [eid, sku]);
    return { movs, hist };
  },
  async 'POST /api/estoque/mov'(u, url, req) {
    const b = await req.json();
    const r = await lancarEstoque(u, b);
    return r;
  },
  // vários lançamentos de uma vez (ex.: itens de uma nota de entrada); para no primeiro erro e diz qual
  async 'POST /api/estoque/lote'(u, url, req) {
    const b = await req.json();
    const itens = Array.isArray(b.itens) ? b.itens.slice(0, 300) : [];
    if (!itens.length) return { erro: 'Nenhum item para lançar.' };
    if ((await nivelEstoque(u.uid, String(b.estoque || ''))) < 2) return { erro: 'Seu nível não permite mexer neste estoque.' };
    const tipoLote = ['entrada', 'saida', 'ajuste', 'inventario'].includes(b.tipo) ? b.tipo : 'entrada';
    const origemLote = b.origem || (tipoLote === 'inventario' ? 'inventario' : tipoLote === 'entrada' ? 'nfe_entrada' : 'manual');
    if (b.documento && origemLote === 'nfe_entrada') {
      const [ja] = await q(`select count(*)::int n from estoque_mov where estoque_id=$1 and documento=$2 and origem='nfe_entrada' and not cancelado`, [b.estoque, String(b.documento)]);
      if (ja.n && !b.forcar) return { erro: 'Esta nota já foi lançada neste estoque.', duplicada: true };
    }
    let feitos = 0, iguais = 0;
    for (const it of itens) {
      const r = await lancarEstoque(u, { ...it, estoque: b.estoque, tipo: tipoLote, origem: origemLote, documento: b.documento, fornecedor: b.fornecedor, referencia: it.referencia || b.referencia });
      if (r.erro) return { erro: `Item ${feitos + iguais + 1} (${it.sku || 'sem SKU'}): ${r.erro}`, feitos };
      if (r.sem_diferenca) iguais++; else feitos++;
    }
    // nota de compra: o NCM que veio no XML completa o cadastro do produto que ainda está sem NCM
    let ncms = 0;
    if (origemLote === 'nfe_entrada') {
      const donos = await donosDo(u.uid, 2);
      for (const it of itens) { const ncm = String(it.ncm || '').replace(/\D/g, '');
        if (ncm.length === 8 && it.sku && donos.length) ncms += (await q(`update produtos set ncm=$3, atualizado_em=now() where dono_id = any($1::bigint[]) and codigo=$2 and (ncm is null or ncm='') returning 1`, [donos, String(it.sku), ncm])).length; }
    }
    return { ok: true, feitos, iguais, ncms };
  },
  async 'POST /api/estoque/mov/editar'(u, url, req) {
    const b = await req.json();
    const [m] = await q('select id::text id, estoque_id::text eid, sku, qtd::float qtd, tipo, custo_unit::float custo_unit, referencia, documento, fornecedor, obs, cancelado, emprestimo_id from estoque_mov where id=$1', [b.id]);
    if (!m) return { erro: 'Lançamento não encontrado.' };
    if ((await nivelEstoque(u.uid, m.eid)) < 2) return { erro: 'Seu nível não permite mexer neste estoque.' };
    if (m.cancelado) return { erro: 'Lançamento cancelado não pode ser editado.' };
    if (m.emprestimo_id) return { erro: 'Movimento de empréstimo se corrige pela tela de empréstimos.' };
    const motivo = String(b.motivo || '').trim().slice(0, 300);
    if (motivo.length < 3) return { erro: 'Diga o motivo da correção.' };
    const qn = numQtd(b.qtd);
    if (qn === null || qn <= 0) return { erro: 'Quantidade inválida.' };
    const sinal = m.qtd < 0 ? -1 : 1;
    const novo = { qtd: m.tipo === 'ajuste' || m.tipo === 'inventario' ? (numQtd(b.qtd_sinal) ?? sinal * qn) : sinal * qn,
      custo_unit: b.custo === '' || b.custo == null ? null : numQtd(b.custo), referencia: String(b.referencia ?? m.referencia ?? '').slice(0, 200),
      documento: String(b.documento ?? m.documento ?? '').slice(0, 80), fornecedor: String(b.fornecedor ?? m.fornecedor ?? '').slice(0, 120), obs: String(b.obs ?? m.obs ?? '').slice(0, 300) };
    await q(`update estoque_mov set qtd=$2, custo_unit=$3, referencia=$4, documento=nullif($5,''), fornecedor=nullif($6,''), obs=nullif($7,''), editado_em=now(), editado_por=$8 where id=$1`,
      [m.id, novo.qtd, novo.custo_unit, novo.referencia, novo.documento, novo.fornecedor, novo.obs, u.uid]);
    await q('insert into estoque_mov_hist (mov_id, acao, antes, depois, motivo, usuario_id) values ($1,$2,$3,$4,$5,$6)', [m.id, 'editar', JSON.stringify(m), JSON.stringify(novo), motivo, u.uid]);
    const r = await recalcularItem(m.eid, m.sku);
    return { ok: true, saldo: r.saldo };
  },
  async 'POST /api/estoque/mov/cancelar'(u, url, req) {
    const b = await req.json();
    const [m] = await q('select id::text id, estoque_id::text eid, sku, qtd::float qtd, tipo, cancelado, emprestimo_id from estoque_mov where id=$1', [b.id]);
    if (!m) return { erro: 'Lançamento não encontrado.' };
    if ((await nivelEstoque(u.uid, m.eid)) < 2) return { erro: 'Seu nível não permite mexer neste estoque.' };
    if (m.cancelado) return { erro: 'Já está cancelado.' };
    if (m.emprestimo_id) return { erro: 'Movimento de empréstimo se corrige pela tela de empréstimos.' };
    const motivo = String(b.motivo || '').trim().slice(0, 300);
    if (motivo.length < 3) return { erro: 'Diga o motivo do cancelamento.' };
    await q('update estoque_mov set cancelado=true, editado_em=now(), editado_por=$2 where id=$1', [m.id, u.uid]);
    await q('insert into estoque_mov_hist (mov_id, acao, antes, motivo, usuario_id) values ($1,$2,$3,$4,$5)', [m.id, 'cancelar', JSON.stringify(m), motivo, u.uid]);
    const r = await recalcularItem(m.eid, m.sku);
    return { ok: true, saldo: r.saldo };
  },
  async 'POST /api/estoque/item'(u, url, req) {
    const b = await req.json();
    const eid = String(b.estoque || ''), sku = limpaSku(b.sku);
    if ((await nivelEstoque(u.uid, eid)) < 2) return { erro: 'Seu nível não permite mexer neste estoque.' };
    const min = b.estoque_min === '' || b.estoque_min == null ? null : numQtd(b.estoque_min);
    await q('update estoque_itens set estoque_min=$3, localizacao=nullif($4,\'\'), descricao=coalesce(nullif($5,\'\'), descricao) where estoque_id=$1 and sku=$2',
      [eid, sku, min, String(b.localizacao || '').slice(0, 60), String(b.descricao || '').slice(0, 200)]);
    return { ok: true };
  },
  // lê o XML de uma NF-e de compra e devolve os itens para conferir antes de lançar (nada é gravado aqui)
  async 'POST /api/estoque/xml'(u, url, req) {
    const b = await req.json();
    if ((await nivelEstoque(u.uid, String(b.estoque || ''))) < 2) return { erro: 'Seu nível não permite mexer neste estoque.' };
    const x = String(b.xml || '');
    if (x.length > 3e6 || !/<infNFe[\s>]/.test(x)) return { erro: 'Arquivo não parece um XML de NF-e.' };
    const tg = (s, t) => { const m = s.match(new RegExp(`<${t}>([^<]*)</${t}>`)); return m ? m[1].trim() : ''; };
    const bloco = (s, t) => { const m = s.match(new RegExp(`<${t}[\\s>][\\s\\S]*?</${t}>`)); return m ? m[0] : ''; };
    const chave = (x.match(/<infNFe[^>]*Id="NFe(\d{44})"/) || [])[1] || '';
    const emit = bloco(x, 'emit'), ide = bloco(x, 'ide');
    const dets = [...x.matchAll(/<det nItem="(\d+)"[^>]*>([\s\S]*?)<\/det>/g)].map(([, n, d]) => {
      const p = bloco(d, 'prod');
      const qtd = Number(tg(p, 'qCom')), vProd = Number(tg(p, 'vProd')), vDesc = Number(tg(p, 'vDesc') || 0), vFrete = Number(tg(p, 'vFrete') || 0), vOutro = Number(tg(p, 'vOutro') || 0);
      const ipi = Number(tg(bloco(d, 'IPI'), 'vIPI') || 0), st = Number(tg(bloco(d, 'ICMS'), 'vICMSST') || 0);
      const total = vProd - vDesc + vFrete + vOutro + ipi + st;
      return { item: Number(n), codigo: tg(p, 'cProd'), descricao: tg(p, 'xProd'), ean: tg(p, 'cEAN'), ncm: tg(p, 'NCM'), cfop: tg(p, 'CFOP'), unidade: tg(p, 'uCom'),
        qtd, valor_unit: Number(tg(p, 'vUnCom')), custo_unit: qtd ? Math.round((total / qtd) * 10000) / 10000 : null };
    });
    if (!dets.length) return { erro: 'Nenhum item encontrado na nota.' };
    // sugere o SKU: código do fornecedor já cadastrado nos produtos, ou o EAN
    const cods = dets.map((d) => d.codigo.replace(/\D/g, '')).filter(Boolean), eans = dets.map((d) => d.ean).filter((e) => /^\d{8,14}$/.test(e));
    const conhecidos = cods.length || eans.length ? await q(`select codigo, ean, nome from produtos where codigo = any($1::text[]) or ean = any($2::text[])`, ['{' + cods.join(',') + '}', '{' + eans.join(',') + '}']) : [];
    for (const d of dets) {
      const c = d.codigo.replace(/\D/g, '');
      const p = conhecidos.find((k) => k.codigo === c) || conhecidos.find((k) => d.ean && k.ean === d.ean);
      d.sku = p ? p.codigo : limpaSku(d.codigo);
      d.cadastrado = !!p;
    }
    const [ja] = chave ? await q(`select count(*)::int n from estoque_mov where estoque_id=$1 and documento=$2 and origem='nfe_entrada' and not cancelado`, [b.estoque, chave]) : [{ n: 0 }];
    // guarda o XML: é a base da nota de devolução ao fornecedor
    if (chave) await q(`insert into nfe_compras (chave, estoque_id, usuario_id, xml, resumo) values ($1,$2,$3,$4,$5) on conflict (chave) do nothing`,
      [chave, b.estoque, u.uid, x, JSON.stringify({ numero: tg(ide, 'nNF'), serie: tg(ide, 'serie'), emissao: tg(ide, 'dhEmi').slice(0, 10), fornecedor: tg(emit, 'xNome'), doc: tg(emit, 'CNPJ') || tg(emit, 'CPF'), total: Number(tg(bloco(x, 'ICMSTot'), 'vNF')) })]);
    return { chave, numero: tg(ide, 'nNF'), serie: tg(ide, 'serie'), emissao: tg(ide, 'dhEmi').slice(0, 10), fornecedor: tg(emit, 'xNome'), cnpj: tg(emit, 'CNPJ'),
      total: Number(tg(bloco(x, 'ICMSTot'), 'vNF')), itens: dets, ja_lancada: ja.n > 0 };
  },
  // onde tem a peça: nos estoques ligados ao seu pelo gerenciamento
  async 'GET /api/estoque/onde'(u, url) {
    const para = url.searchParams.get('para'), sku = limpaSku(url.searchParams.get('sku'));
    if ((await nivelEstoque(u.uid, para)) < 2) return { erro: 'Estoque não encontrado.' };
    const cand = await q(`select e.id::text id, e.nome, us.nome dono_nome, us.email dono_email, i.qtd::float qtd from estoque_itens i join estoques e on e.id=i.estoque_id join usuarios us on us.id=e.usuario_id
        where i.sku=$1 and i.qtd > 0 and e.id <> $2`, [sku, para]);
    const ok = [];
    for (const c of cand) if (await ligados(c.id, para)) ok.push(c);
    return ok;
  },
  // ---------- empréstimos de estoque ----------
  async 'POST /api/emprestimos'(u, url, req) {
    const b = await req.json();
    const de = String(b.de || ''), para = String(b.para || ''), sku = limpaSku(b.sku), qtd = numQtd(b.qtd);
    if (!de || de === para) return { erro: 'Escolha de qual estoque vem a peça.' };
    if ((await nivelEstoque(u.uid, para)) < 2) return { erro: 'Seu nível não permite mexer neste estoque.' };
    if (!(await ligados(de, para))) return { erro: 'Esses estoques não estão ligados por gerenciamento.' };
    if (!sku || !qtd || qtd <= 0) return { erro: 'Informe peça e quantidade.' };
    const [tem] = await q('select qtd::float qtd, descricao from estoque_itens where estoque_id=$1 and sku=$2', [de, sku]);
    if (!tem || tem.qtd < qtd) return { erro: 'O outro estoque não tem essa quantidade.' };
    const [r] = await q(`with e as (insert into emprestimos (de_estoque, para_estoque, sku, qtd, referencia, criado_por) values ($1,$2,$3,$4,$5,$6) returning id),
        a as (update estoque_itens set qtd=qtd-$4, atualizado_em=now() where estoque_id=$1 and sku=$3 returning 1),
        b as (insert into estoque_itens (estoque_id, sku, descricao, qtd) values ($2,$3,$7,$4) on conflict (estoque_id, sku) do update set qtd=estoque_itens.qtd+excluded.qtd, atualizado_em=now() returning 1),
        m as (insert into estoque_mov (estoque_id, sku, qtd, tipo, referencia, emprestimo_id, usuario_id, origem)
              select $1::bigint,$3,-$4::numeric,'emprestimo_saida',$5,e.id,$6::bigint,'emprestimo' from e union all select $2::bigint,$3,$4::numeric,'emprestimo_entrada',$5,e.id,$6::bigint,'emprestimo' from e returning 1)
      select id::text id, (select count(*) from a) a, (select count(*) from b) b, (select count(*) from m) m from e`,
      [de, para, sku, qtd, String(b.referencia || '').slice(0, 200), u.uid, tem.descricao || '']);
    await recalcularItem(de, sku); await recalcularItem(para, sku);
    return { ok: true, id: r.id };
  },
  async 'GET /api/emprestimos'(u) {
    const ids = (await estoquesDo(u.uid)).map((e) => e.id);
    if (!ids.length) return { emprestimos: [], saldos: [] };
    const arr = '{' + ids.join(',') + '}';
    const emprestimos = await q(`select p.id::text id, p.sku, p.qtd::float qtd, p.devolvido::float devolvido, p.referencia, p.criado_em, p.quitado_em,
        p.de_estoque::text de_id, ed.nome de_nome, p.para_estoque::text para_id, ep.nome para_nome, us.email por
        from emprestimos p join estoques ed on ed.id=p.de_estoque join estoques ep on ep.id=p.para_estoque left join usuarios us on us.id=p.criado_por
        where p.de_estoque = any($1::bigint[]) or p.para_estoque = any($1::bigint[]) order by p.quitado_em is not null, p.id desc limit 300`, [arr]);
    const saldos = await q(`select ep.nome recebeu, ed.nome origem, p.sku, sum(p.qtd-p.devolvido)::float qtd
        from emprestimos p join estoques ed on ed.id=p.de_estoque join estoques ep on ep.id=p.para_estoque
        where (p.de_estoque = any($1::bigint[]) or p.para_estoque = any($1::bigint[])) and p.qtd > p.devolvido
        group by 1,2,3 order by 1,2,3`, [arr]);
    return { emprestimos, saldos, meus: ids };
  },
  async 'POST /api/emprestimos/devolver'(u, url, req) {
    const b = await req.json();
    const [p] = await q('select id, de_estoque::text de, para_estoque::text para, sku, (qtd-devolvido)::float falta from emprestimos where id=$1', [b.id]);
    if (!p) return { erro: 'Empréstimo não encontrado.' };
    if ((await nivelEstoque(u.uid, p.para)) < 2 && (await nivelEstoque(u.uid, p.de)) < 2) return { erro: 'Empréstimo não encontrado.' };
    const qtd = b.qtd === undefined ? p.falta : numQtd(b.qtd);
    if (!qtd || qtd <= 0 || qtd > p.falta) return { erro: 'Quantidade inválida (faltam ' + p.falta + ').' };
    await q(`with e as (update emprestimos set devolvido=devolvido+$2, quitado_em=case when devolvido+$2>=qtd then now() end where id=$1 returning id),
        a as (update estoque_itens set qtd=qtd-$2, atualizado_em=now() where estoque_id=$3 and sku=$5 returning 1),
        b as (insert into estoque_itens (estoque_id, sku, qtd) values ($4,$5,$2) on conflict (estoque_id, sku) do update set qtd=estoque_itens.qtd+excluded.qtd, atualizado_em=now() returning 1),
        m as (insert into estoque_mov (estoque_id, sku, qtd, tipo, referencia, emprestimo_id, usuario_id, origem)
              select $3::bigint,$5,-$2::numeric,'devolucao_saida','devolução do empréstimo',e.id,$6::bigint,'emprestimo' from e union all select $4::bigint,$5,$2::numeric,'devolucao_entrada','devolução do empréstimo',e.id,$6::bigint,'emprestimo' from e returning 1)
      select (select count(*) from m) m`, [p.id, qtd, p.para, p.de, p.sku, u.uid]);
    await recalcularItem(p.para, p.sku); await recalcularItem(p.de, p.sku);
    return { ok: true };
  },
  // ---------- admin (parâmetros) ----------
  async 'GET /api/admin/parametros'(u) {
    if (!(await ehAdmin(u.uid))) return { erro: 'só admin' };
    const chaves = Object.keys(PARAMS);
    const r = await q('select chave, valor from app_config where chave = any($1::text[])', ['{' + chaves.join(',') + '}']);
    const usuarios = await q(`select us.id::text id, us.email, us.nome, us.admin_sistema, us.criado_em, (select count(*)::int from acessos a where a.usuario_id=us.id) lojas from usuarios us order by us.id`);
    const sinc = await lojasSyncPortal();
    const cons = String((await cfg('consulta_lojas')) || '').split(',').map((x) => x.trim()).filter(Boolean);
    const lojas = (await q(`select ml_user_id::text id, coalesce(apelido, 'Loja ' || ml_user_id) apelido, coalesce(escrita_ativa,false) escrita from lojas where desconectada_em is null order by apelido`)).map((l) => ({ ...l, sincroniza: sinc.includes(l.id), consulta: cons.includes(l.id) }));
    return { parametros: chaves.map((k) => ({ chave: k, ...PARAMS[k], valor: r.find((x) => x.chave === k)?.valor ?? PARAMS[k].padrao })), usuarios, lojas };
  },
  async 'POST /api/admin/loja'(u, url, req) {
    // travas por loja: escrita no ML (lojas.escrita_ativa), sincronização automática (app_config.sync_lojas) e consulta manual (app_config.consulta_lojas)
    if (!(await ehAdmin(u.uid))) return { erro: 'só admin' };
    const b = await req.json().catch(() => ({}));
    const [loja] = await q(`select ml_user_id::text id from lojas where ml_user_id::text=$1 and desconectada_em is null`, [String(b.loja || '')]);
    if (!loja) return { erro: 'Loja não encontrada.' };
    if (typeof b.escrita === 'boolean') await q('update lojas set escrita_ativa=$1 where ml_user_id=$2', [b.escrita, loja.id]);
    if (typeof b.sincroniza === 'boolean') {
      const atual = (await lojasSyncPortal()).filter((x) => x !== loja.id);
      if (b.sincroniza) atual.push(loja.id);
      await q(`insert into app_config (chave, valor) values ('sync_lojas',$1) on conflict (chave) do update set valor=excluded.valor`, [atual.join(',')]);
    }
    if (typeof b.consulta === 'boolean') {
      const atual = String((await cfg('consulta_lojas')) || '').split(',').map((x) => x.trim()).filter((x) => x && x !== loja.id);
      if (b.consulta) atual.push(loja.id);
      await q(`insert into app_config (chave, valor) values ('consulta_lojas',$1) on conflict (chave) do update set valor=excluded.valor`, [atual.join(',')]);
    }
    return { ok: true };
  },
  async 'POST /api/admin/parametros'(u, url, req) {
    if (!(await ehAdmin(u.uid))) return { erro: 'só admin' };
    const b = await req.json();
    const def = PARAMS[b.chave];
    if (!def) return { erro: 'Parâmetro desconhecido.' };
    const v = String(b.valor ?? '').trim();
    if (def.tipo === 'simnao' && !['sim', 'nao'].includes(v)) return { erro: 'Use sim ou não.' };
    if (def.tipo === 'numero' && !(Number(v) >= def.min && Number(v) <= def.max)) return { erro: `Use um número entre ${def.min} e ${def.max}.` };
    await q('insert into app_config (chave, valor) values ($1,$2) on conflict (chave) do update set valor=excluded.valor', [b.chave, v]);
    return { ok: true };
  },
  async 'GET /api/dominios'(u) {
    const [me] = await q('select admin_sistema from usuarios where id=$1', [u.uid]);
    if (!me?.admin_sistema) return { erro: 'só admin' };
    return q(`select dominio, nosso, principal, registrador, vence_em, (vence_em - current_date) dias_para_vencer, observacao from dominios order by vence_em`);
  },
  // =====================================================================
  // Telas de operação (06/12/2026). Tudo lido do banco, que é preenchido pela fila (só GET, só lojas da lista
  // app_config.sync_lojas). Qualquer alteração no ML vira job na fila e passa pela trava de escrita.
  // =====================================================================
  // pede ao Mercado Livre as mensagens do comprador deste pedido (só leitura; não marca como lida). O resultado aparece no pedido em cerca de 1 minuto.
  async 'POST /api/pedidos/mensagens/atualizar'(u, url, req) {
    const b = await req.json().catch(() => ({}));
    const ids = await idsNivel(u, 1);
    const [p] = await q(`select id::text id, ml_user_id::text loja, pack_id::text pack from ml_pedidos where id::text=$1 and ml_user_id = any($2::bigint[])`, [String(b.pedido || '').replace(/\D/g, ''), ids]);
    if (!p) return { erro: 'Pedido não encontrado nas suas lojas.' };
    const caminho = `/messages/packs/${p.pack || p.id}/sellers/${p.loja}?tag=post_sale&mark_as_read=false&limit=50`;
    await q(`insert into ml_jobs(tipo, metodo, caminho, ml_user_id, referencia, status) select 'sync_msgs','GET',$1,$2::bigint,$3,'pendente'
      where not exists (select 1 from ml_jobs where caminho=$1 and ml_user_id=$2::bigint and status in ('pendente','executando'))`, [caminho, p.loja, p.id]);
    return { ok: true };
  },
  // responde ao comprador (cada envio é um clique seu, com o texto que você escreveu; nada automático). Só quando o comprador já escreveu.
  async 'POST /api/pedidos/mensagens/responder'(u, url, req) {
    const b = await req.json().catch(() => ({}));
    const texto = String(b.texto || '').trim();
    if (texto.length < 2) return { erro: 'Escreva a mensagem.' };
    if (texto.length > 350) return { erro: 'O Mercado Livre aceita até 350 caracteres (você escreveu ' + texto.length + ').' };
    if (/[^\u0000-\u00ff]/.test(texto)) return { erro: 'Use só letras e símbolos comuns (sem emojis ou caracteres especiais): o Mercado Livre bloqueia o resto.' };
    if (/https?:|www\.|\.com\b|@|\d{8,}/i.test(texto)) return { erro: 'Mensagem com link, e-mail ou telefone é bloqueada pelo Mercado Livre. Tire isso e tente de novo.' };
    const ids = await idsNivel(u, 3);
    const [p] = await q(`select id::text id, ml_user_id::text loja, pack_id::text pack, dados->'mensagens'->>'responder_para' para, dados->'mensagens'->>'lido_em' lido from ml_pedidos where id::text=$1 and ml_user_id = any($2::bigint[])`, [String(b.pedido || '').replace(/\D/g, ''), ids]);
    if (!p) return { erro: 'Pedido não encontrado nas suas lojas (ou você não tem permissão para responder).' };
    // comprador ainda não escreveu: a primeira mensagem do vendedor só sai por um motivo de contato (action guide, opção OTHER, texto livre, 1 por pedido até o comprador responder)
    if (!p.para && !p.lido) return { erro: 'As mensagens deste pedido ainda não foram lidas. Clique em Atualizar mensagens e tente de novo.' };
    if (!p.para) {
      const [j0] = await q(`insert into ml_jobs(tipo, referencia, metodo, caminho, corpo, status, ml_user_id, usuario_id)
        select 'msg_enviar',$1,'POST',$2,$3::jsonb,'pendente',$4::bigint,$5
        where not exists (select 1 from ml_jobs where tipo='msg_enviar' and referencia=$1 and status in ('pendente','executando')) returning id`,
        [p.id, `/messages/action_guide/packs/${p.pack || p.id}/option?tag=post_sale`, JSON.stringify({ option_id: 'OTHER', text: texto }), p.loja, u.uid]);
      if (!j0) return { erro: 'Já existe uma mensagem deste pedido esperando na fila.' };
      return { ok: true, job: j0.id, aviso: (await travasDesligadas([p.loja])) ? 'Guardada na fila, mas há trava de escrita desligada no Admin: não vai ao Mercado Livre até ser liberada.' : 'Na fila: sai em cerca de 1 minuto. O Mercado Livre permite uma mensagem sua até o comprador responder.' };
    }
    const caminho = `/messages/packs/${p.pack || p.id}/sellers/${p.loja}?tag=post_sale`;
    const [j] = await q(`insert into ml_jobs(tipo, referencia, metodo, caminho, corpo, status, ml_user_id, usuario_id)
      select 'msg_enviar',$1,'POST',$2,$3::jsonb,'pendente',$4::bigint,$5
      where not exists (select 1 from ml_jobs where tipo='msg_enviar' and referencia=$1 and status in ('pendente','executando')) returning id`,
      [p.id, caminho, JSON.stringify({ from: { user_id: p.loja }, to: { user_id: p.para }, text: texto }), p.loja, u.uid]);
    if (!j) return { erro: 'Já existe uma resposta deste pedido esperando na fila.' };
    return { ok: true, job: j.id, aviso: (await travasDesligadas([p.loja])) ? 'Guardada na fila, mas há trava de escrita desligada no Admin: não vai ao Mercado Livre até ser liberada.' : 'Na fila: sai em cerca de 1 minuto.' };
  },
  // etapas manuais de um pedido de retirada: separado e entregue (o Mercado Livre não avisa o portal quando a retirada acontece)
  async 'POST /api/pedidos/operacao'(u, url, req) {
    const b = await req.json().catch(() => ({}));
    const ev = String(b.evento || '');
    if (!['separado', 'entregue', 'avisado', 'desfazer'].includes(ev)) return { erro: 'Ação inválida.' };
    const ids = await idsNivel(u, 2);
    const [p] = await q(`select id::text id, tags from ml_pedidos where id::text=$1 and ml_user_id = any($2::bigint[])`, [String(b.pedido || '').replace(/\D/g, ''), ids]);
    if (!p) return { erro: 'Pedido não encontrado nas suas lojas (ou sem permissão de operador).' };
    if (!(p.tags || []).includes('no_shipping')) return { erro: 'Estas etapas valem só para pedido de retirada (sem envio).' };
    const campos = ev === 'separado' ? { separado_em: new Date().toISOString(), separado_por: u.uid } : ev === 'entregue' ? { entregue_em: new Date().toISOString(), entregue_por: u.uid } : ev === 'avisado' ? { avisado_em: new Date().toISOString(), avisado_por: u.uid } : null;
    if (campos) await q(`update ml_pedidos set dados = coalesce(dados,'{}'::jsonb) || jsonb_build_object('operacao', coalesce(dados->'operacao','{}'::jsonb) || $1::jsonb) where id::text=$2`, [JSON.stringify(campos), p.id]);
    else await q(`update ml_pedidos set dados = jsonb_set(coalesce(dados,'{}'::jsonb), '{operacao}', coalesce(dados->'operacao','{}'::jsonb) - 'separado_em' - 'separado_por' - 'entregue_em' - 'entregue_por' - 'avisado_em' - 'avisado_por') where id::text=$1`, [p.id]);
    return { ok: true };
  },
  // ---------- etiqueta de envio dentro do portal ----------
  // O PDF é pedido ao ML por um job do mlauth (GET /shipment_labels) e guardado no banco; a reimpressão sai da cópia guardada.
  // Baixar do ML marca o envio como impresso lá, por isso passa pelas mesmas travas de escrita.
  async 'POST /api/etiqueta/pedir'(u, url, req) {
    const b = await req.json().catch(() => ({}));
    const ids = await idsNivel(u, 2);
    const [p] = await q(`select p.id::text id, p.envio_id::text envio_id, p.ml_user_id::text loja, p.tags, coalesce(p.dados->'envio'->>'status', p.envio_status) status, p.dados->'envio'->>'substatus' sub, coalesce(p.dados->'envio'->>'modo', p.envio_modo) modo,
        exists(select 1 from nfe n where n.pedido_id=p.id::text and n.tipo='venda' and n.status='autorizada') tem_nf, exists(select 1 from etiquetas_envio ee where ee.pedido_id=p.id) salva
        from ml_pedidos p where p.id::text=$1 and p.ml_user_id = any($2::bigint[])`, [String(b.pedido || '').replace(/\D/g, ''), ids]);
    if (!p) return { erro: 'Pedido não encontrado nas suas lojas (ou sem permissão de operador).' };
    if (p.salva) return { ok: true, pronto: true };
    if ((p.tags || []).includes('no_shipping')) return { erro: 'Pedido de retirada em pessoa não tem etiqueta.' };
    if (p.modo === 'self_service') return { erro: 'Flex não tem etiqueta.' };
    if (!p.envio_id) return { erro: 'Pedido sem envio no Mercado Livre.' };
    if (!p.tem_nf) return { erro: 'Emita a nota fiscal antes de imprimir a etiqueta.' };
    // ready_to_ship com invoice_pending = o ML ainda espera a nota; a etiqueta só existe em ready_to_print (ou printed, para baixar de novo)
    if (p.status === 'shipped' || p.status === 'delivered') return { erro: 'Este envio já foi despachado.' };
    if (p.status !== 'ready_to_ship' || !['ready_to_print', 'printed'].includes(p.sub)) return { erro: 'O Mercado Livre ainda não liberou a etiqueta.' };
    const falta = await travasDesligadas([p.loja]);
    if (falta) return { erro: 'Não dá para buscar a etiqueta agora: ' + falta + '.' };
    const [ja] = await q(`select 1 from ml_jobs where tipo='etiqueta_pdf' and referencia=$1 and status in ('pendente','executando') limit 1`, [p.id]);
    if (!ja) await q(`insert into ml_jobs (tipo, referencia, metodo, caminho, status, ml_user_id, usuario_id) values ('etiqueta_pdf', $1, 'GET', $2, 'pendente', $3::bigint, $4)`,
      [p.id, '/shipment_labels?shipment_ids=' + p.envio_id + '&response_type=pdf', p.loja, u.uid]);
    return { ok: true, pronto: false };
  },
  async 'GET /api/etiqueta'(u, url) {
    const ids = await idsNivel(u, 2);
    const pid = String(url.searchParams.get('pedido') || '').replace(/\D/g, '');
    const [p] = await q(`select p.id::text id from ml_pedidos p where p.id::text=$1 and p.ml_user_id = any($2::bigint[])`, [pid, ids]);
    if (!p) return { erro: 'Pedido não encontrado nas suas lojas.' };
    const [e] = await q(`select encode(pdf,'base64') pdf from etiquetas_envio where pedido_id=$1::bigint`, [pid]);
    if (e) return { pronto: true, pdf: e.pdf };
    const [j] = await q(`select status, resposta from ml_jobs where tipo='etiqueta_pdf' and referencia=$1 order by id desc limit 1`, [pid]);
    if (j && (j.status === 'erro' || j.status === 'bloqueado')) return { erro: 'O Mercado Livre não entregou a etiqueta (' + String(j.resposta || j.status).slice(0, 160) + ').' };
    return { pronto: false };
  },
  async 'GET /api/vendas'(u, url) {
    const ids = await idsNivel(u, 1);
    const dias = Math.min(400, Math.max(1, Number(url.searchParams.get('dias')) || 30));
    const peds = await q(`select p.id::text id, p.criado, p.status, p.total, p.pago, p.tarifa, p.frete_vendedor, p.itens, p.envio_id::text envio_id, p.envio_status, p.pack_id::text pack_id, p.tags, p.dados, l.dono_id, exists(select 1 from etiquetas_envio ee where ee.pedido_id=p.id) etiqueta_salva,
        (select jsonb_build_object('id', n.id::text, 'numero', n.numero, 'serie', n.serie, 'ambiente', n.ambiente, 'status', n.status) from nfe n where n.pedido_id=p.id::text and n.tipo='venda' and n.status in ('autorizada','enviando') order by n.id desc limit 1) nf
        from ml_pedidos p join lojas l on l.ml_user_id=p.ml_user_id
        where p.ml_user_id = any($1::bigint[]) and p.criado > now() - make_interval(days => $2) order by p.criado desc limit 2000`, [ids, dias]);
    const custos = await custoPorSku(peds);
    const freteEst = await estimativaFrete(ids);
    const comCod = await comCodigoFornecedor(peds);
    const lista = peds.map((p, ix) => {
      let custo = 0, semCusto = false;
      for (const i of p.itens || []) { const c = custos[p.dono_id + '|' + limpaSku(i.sku)]; if (c == null) semCusto = true; else custo += c * Number(i.qtd || 1); }
      const frete = p.frete_vendedor != null ? Number(p.frete_vendedor) : null;
      const cancel = p.status === 'cancelled';
      const lucro = cancel ? 0 : Number(p.total || 0) - Number(p.tarifa || 0) - (frete ?? 0) - custo;
      return { ...p, itens: comCod[ix].itens, dono_id: undefined, custo: Math.round(custo * 100) / 100, sem_custo: semCusto, frete_vendedor: frete, lucro: Math.round(lucro * 100) / 100, frete_pendente: frete == null && !!p.envio_id };
    });
    const ok = lista.filter((p) => p.status !== 'cancelled');
    const soma = (k) => Math.round(ok.reduce((s, p) => s + Number(p[k] || 0), 0) * 100) / 100;
    return { dias, pedidos: lista, resumo: { qtd: ok.length, cancelados: lista.length - ok.length, faturamento: soma('total'), tarifas: soma('tarifa'), frete: soma('frete_vendedor'), custo: soma('custo'), lucro: soma('lucro') }, frete_estimado: freteEst };
  },
  async 'GET /api/analise'(u, url) {
    const ids = await idsNivel(u, 1);
    const dias = Math.min(400, Math.max(7, Number(url.searchParams.get('dias')) || 90));
    const porItem = await q(`select i->>'id' item, max(i->>'titulo') titulo, max(i->>'sku') sku, sum((i->>'qtd')::numeric)::int qtd, round(sum((i->>'qtd')::numeric*(i->>'unit')::numeric),2) faturamento,
        round(sum((i->>'qtd')::numeric*coalesce((i->>'tarifa')::numeric,0)),2) tarifas, count(distinct p.id)::int pedidos, round(avg(p.frete_vendedor),2) frete_medio
        from ml_pedidos p, jsonb_array_elements(p.itens) i where p.ml_user_id = any($1::bigint[]) and p.status<>'cancelled' and p.criado > now() - make_interval(days => $2)
        group by 1 order by faturamento desc nulls last limit 300`, [ids, dias]);
    const porDia = await q(`select to_char(date_trunc('day', criado at time zone 'America/Sao_Paulo'),'YYYY-MM-DD') dia, count(*)::int pedidos, round(sum(total),2) faturamento
        from ml_pedidos where ml_user_id = any($1::bigint[]) and status<>'cancelled' and criado > now() - make_interval(days => $2) group by 1 order by 1`, [ids, dias]);
    const porFaixa = await q(`select case when frete_vendedor is null then 'sem dado' when frete_vendedor=0 then 'R$ 0' when frete_vendedor<20 then 'até R$ 20' when frete_vendedor<35 then 'R$ 20–35' when frete_vendedor<60 then 'R$ 35–60' else 'acima de R$ 60' end faixa,
        count(*)::int pedidos, round(avg(total),2) ticket from ml_pedidos where ml_user_id = any($1::bigint[]) and status<>'cancelled' and criado > now() - make_interval(days => $2) group by 1 order by 2 desc`, [ids, dias]);
    return { dias, porItem, porDia, porFaixa };
  },
  async 'GET /api/expedicao'(u) {
    const ids = await idsNivel(u, 2);
    const peds = await q(`select p.id::text id, p.criado, p.status, p.itens, p.envio_id::text envio_id, p.envio_status, p.pack_id::text pack_id, p.tags, l.dono_id
        from ml_pedidos p join lojas l on l.ml_user_id=p.ml_user_id where p.ml_user_id = any($1::bigint[]) and p.status='paid' and not (p.tags ? 'delivered') and p.envio_id is not null
        and p.criado > now() - interval '30 days' order by p.criado limit 300`, [ids]);
    return comCodigoFornecedor(peds);
  },
  async 'GET /api/devolucoes'(u) {
    const ids = await idsNivel(u, 2);
    const recl = await q(`select id::text id, tipo, status, etapa, motivo, pedido_id::text pedido_id, criada, atualizada, dados from ml_reclamacoes where ml_user_id = any($1::bigint[]) order by criada desc limit 300`, [ids]);
    const canc = await q(`select id::text id, criado, total, itens, dados from ml_pedidos where ml_user_id = any($1::bigint[]) and ((status='cancelled' and not (coalesce(tags,'[]'::jsonb) ? 'not_paid')) or dados->'pagamentos' @> '[{"status":"refunded"}]') order by criado desc limit 200`, [ids]);
    return { reclamacoes: recl, cancelados: canc };
  },

  // ---------- perguntas ----------
  async 'GET /api/perguntas'(u, url) {
    const ids = await idsNivel(u, 3);
    const st = url.searchParams.get('status') === 'todas' ? null : 'UNANSWERED';
    return q(`select g.id::text id, g.ml_user_id::text loja, g.item_id, g.texto, g.status, g.criada, g.resposta, g.respondida, g.sugestao, g.sugestao_em, i.titulo, i.thumb, i.permalink, i.preco, i.estoque,
        (select j.status from ml_jobs j where j.tipo='responder' and j.referencia=g.id::text order by j.id desc limit 1) envio
        from ml_perguntas g left join ml_itens i on i.id=g.item_id where g.ml_user_id = any($1::bigint[]) and ($2::text is null or g.status=$2) order by g.criada desc limit 300`, [ids, st]);
  },
  async 'POST /api/perguntas/sugerir'(u, url, req) {
    const b = await req.json().catch(() => ({}));
    const ids = await idsNivel(u, 3);
    const [g] = await q(`select g.*, i.titulo, i.preco, i.estoque, i.dados, i.sku, l.dono_id from ml_perguntas g join lojas l on l.ml_user_id=g.ml_user_id left join ml_itens i on i.id=g.item_id where g.id=$1::bigint and g.ml_user_id = any($2::bigint[])`, [b.id, ids]);
    if (!g) return { erro: 'Pergunta não encontrada.' };
    // respostas-modelo: só as que têm alguma "palavra que ativa" na pergunta; se nenhuma combinar, todas (até 30)
    const norm = (t) => String(t || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    const todosMod = await q(`select titulo, texto, palavras from respostas_modelo where dono_id=$1 and ativo order by id limit 200`, [g.dono_id]);
    const perg = norm(g.texto);
    const casou = todosMod.filter((m) => norm(m.palavras).split(/[,;\n]+/).map((w) => w.trim()).filter((w) => w.length >= 2).some((w) => perg.includes(w)));
    const modelos = (casou.length ? casou : todosMod).slice(0, 30);
    const attrs = ((g.dados && g.dados.attributes) || []).filter((a) => a.v).slice(0, 40).map((a) => a.id + ': ' + a.v).join('; ');
    const prompt = `Você responde perguntas de compradores no Mercado Livre para a loja Peça & Pronto (autopeças, borrachas de porta).
Regras: português do Brasil, cordial e curto (até 350 caracteres), sem e-mail, telefone, link ou pedido para comprar fora do ML. Não invente: se a informação não estiver no anúncio, diga que vai confirmar ou peça o ano/modelo/versão do carro. Termine com "Equipe Peça & Pronto".
Anúncio: ${g.titulo || g.item_id}. Preço: R$ ${g.preco ?? '?'}. Estoque: ${g.estoque ?? '?'}. Ficha técnica: ${attrs || '—'}.
${modelos.length ? 'Respostas-modelo da loja (use quando servirem):\n' + modelos.map((m) => '- ' + m.titulo + ': ' + m.texto).join('\n') : ''}
Pergunta do comprador: "${String(g.texto || '').slice(0, 1000)}"
Responda só com o texto da resposta.`;
    let txt;
    try { txt = await iaTexto(prompt); } catch (e) { return { erro: 'A IA não respondeu agora (' + String(e.message).slice(0, 120) + ').' }; }
    txt = String(txt || '').trim().slice(0, 2000);
    await q(`update ml_perguntas set sugestao=$1, sugestao_em=now() where id=$2::bigint`, [txt, b.id]);
    return { sugestao: txt };
  },
  async 'POST /api/perguntas/responder'(u, url, req) {
    const b = await req.json().catch(() => ({}));
    const texto = String(b.texto || '').trim();
    if (texto.length < 2 || texto.length > 2000) return { erro: 'Escreva a resposta (até 2000 caracteres).' };
    const ids = await idsNivel(u, 3);
    const [g] = await q(`select id, ml_user_id from ml_perguntas where id=$1::bigint and ml_user_id = any($2::bigint[]) and status='UNANSWERED'`, [b.id, ids]);
    if (!g) return { erro: 'Pergunta não encontrada ou já respondida.' };
    const [j] = await q(`insert into ml_jobs(tipo, referencia, metodo, caminho, corpo, status, ml_user_id, usuario_id) values('responder',$1,'POST','/answers',$2::jsonb,'pendente',$3,$4) returning id`,
      [String(g.id), JSON.stringify({ question_id: Number(g.id), text: texto }), g.ml_user_id, u.uid]);
    return { ok: true, job: j.id, aviso: (await cfg('fila_escrita_ativa')) === 'sim' ? 'Enviada para a fila.' : 'Guardada na fila, mas a trava de escrita está desligada: não vai ao ML até ser liberada no Admin.' };
  },
  async 'GET /api/respostas'(u) {
    const donos = await donosDo(u.uid, 3);
    return q(`select id::text id, titulo, texto, palavras, ativo, criado_em from respostas_modelo where dono_id = any($1::bigint[]) order by titulo`, [donos]);
  },
  async 'POST /api/respostas'(u, url, req) {
    const b = await req.json().catch(() => ({}));
    const donos = await donosDo(u.uid, 3);
    if (!donos.length) return { erro: 'Sem permissão.' };
    if (b.apagar) { await q(`delete from respostas_modelo where id=$1::bigint and dono_id = any($2::bigint[])`, [b.id, donos]); return { ok: true }; }
    const titulo = String(b.titulo || '').trim().slice(0, 80), texto = String(b.texto || '').trim().slice(0, 2000), palavras = String(b.palavras || '').trim().slice(0, 300);
    if (!titulo || !texto) return { erro: 'Preencha título e texto.' };
    if (b.id) await q(`update respostas_modelo set titulo=$1, texto=$2, palavras=$3, ativo=$4 where id=$5::bigint and dono_id = any($6::bigint[])`, [titulo, texto, palavras, b.ativo !== false, b.id, donos]);
    else await q(`insert into respostas_modelo(dono_id, titulo, texto, palavras, ativo) values($1,$2,$3,$4,true)`, [donos[0], titulo, texto, palavras]);
    return { ok: true };
  },
  async 'GET /api/reclamacoes'(u) {
    const ids = await idsNivel(u, 3);
    // motivo por extenso, produto e valores do pedido; ações com prazo vêm em dados.acoes
    return q(`select r.id::text id, r.ml_user_id::text loja, coalesce(l.apelido, r.ml_user_id::text) loja_nome, r.tipo, r.status, r.etapa, r.motivo, m.nome motivo_nome, r.pedido_id::text pedido_id, r.criada, r.atualizada, r.dados,
        p.total::float pedido_total, (select string_agg(x->>'titulo', ' + ') from jsonb_array_elements(coalesce(p.itens,'[]'::jsonb)) x) produto,
        (select coalesce(sum((g->>'reembolsado')::numeric),0)::float from jsonb_array_elements(coalesce(p.dados->'pagamentos','[]'::jsonb)) g) reembolsado
        from ml_reclamacoes r left join reclamacao_motivos m on m.id=r.motivo left join ml_pedidos p on p.id=r.pedido_id left join lojas l on l.ml_user_id=r.ml_user_id
        where r.ml_user_id = any($1::bigint[]) order by (r.status='opened') desc, r.atualizada desc limit 1000`, [ids]);
  },

  // ---------- produtos ----------
  // fornecedores: consulta automática de estoque (chave por fornecedor), última consulta e números de giro
  async 'GET /api/fornecedores'(u) {
    const donos = await donosDo(u.uid, 3), ids = await idsNivel(u, 3);
    if (!donos.length) return [];
    return q(`with vend as (select split_part(x->>'sku','_',1) base, sum((x->>'qtd')::numeric) qtd from ml_pedidos p cross join lateral jsonb_array_elements(coalesce(p.itens,'[]'::jsonb)) x
        where p.ml_user_id = any($2::bigint[]) and p.status='paid' and p.criado > now() - interval '90 days' group by 1)
      select f.dono_id::text dono, f.nome, f.estoque_auto, f.api_tipo, f.api_base, f.ultima_consulta, f.ultimo_status,
        count(p.codigo)::int produtos, count(p.codigo) filter (where coalesce(p.estoque_fornecedor,0) > 0)::int com_estoque,
        count(p.codigo) filter (where coalesce(p.estoque_fornecedor,0) between 1 and 19)::int estoque_baixo,
        coalesce(sum(p.estoque_fornecedor),0)::int estoque_total,
        coalesce((select sum(v.qtd) from vend v where v.base in (select c.pp from pp_codigo c where c.dono_id=f.dono_id and c.codigo in (select codigo from produtos where dono_id=f.dono_id and fornecedor=f.nome)) or v.base in (select codigo from produtos where dono_id=f.dono_id and fornecedor=f.nome)),0)::float vendas90
      from fornecedores f left join produtos p on p.dono_id=f.dono_id and p.fornecedor=f.nome where f.dono_id = any($1::bigint[]) group by f.dono_id, f.nome order by f.nome`, [donos, ids]);
  },
  // ---------- estoque do fornecedor (leitura da loja VTEX; nada é enviado ao Mercado Livre) ----------
  async 'POST /api/fornecedores/fonte'(u, url, req) {
    const b = await req.json();
    const donos = await donosDo(u.uid, 5);
    if (!donos.includes(String(b.dono))) return { erro: 'Só o dono ou um sócio muda a configuração do fornecedor.' };
    const tipo = b.api_tipo ? String(b.api_tipo).slice(0, 20) : null;
    if (tipo && tipo !== 'vtex') return { erro: 'Hoje só a fonte "vtex" está implementada.' };
    let base = b.api_base ? String(b.api_base).trim().replace(/\/+$/, '') : null;
    if (base && !/^https:\/\/[a-z0-9.-]+$/i.test(base)) return { erro: 'Endereço inválido. Use o endereço da loja, por exemplo https://www.exemplo.com.br' };
    await q(`update fornecedores set api_tipo=$3, api_base=$4 where dono_id=$1 and nome=$2`, [b.dono, String(b.nome).slice(0, 60), tipo, base]);
    return { ok: true };
  },
  // ---------- estoque -> Mercado Livre: previa (nada e enviado) ----------
  async 'GET /api/estoque/plano'(u, url) {
    const ids = await idsNivel(u, 3);
    const minimo = Number(await cfg('estoque_minimo_ativar')) || 5;
    const teto = Number(await cfg('estoque_teto')) || 0; // 0 = sem teto
    const linhas = await q(`
      with anun as (
        select i.id, i.sku, i.status, i.sub_status, i.estoque, i.ativado_em, i.user_product_id, i.ml_user_id,
               split_part(i.sku,'_',1) pp
          from ml_itens i
         where i.ml_user_id = any($1::bigint[]) and i.status in ('active','paused')
      )
      select a.id, a.sku, a.status, a.sub_status, a.estoque, a.ativado_em, a.user_product_id, a.ml_user_id::text loja,
             c.codigo, p.estoque_fornecedor, p.estoque_fornecedor_em
        from anun a
        left join pp_codigo c on c.pp = a.pp
        left join produtos p on p.codigo = c.codigo
       order by a.sku`, [ids]);
    const destino = (e) => { if (e == null) return null; if (e < minimo) return 0; return teto > 0 ? Math.min(e, teto) : e; };
    const mudar = [], iguais = [], semCodigo = [], semLeitura = [], travados = [], esperando = [];
    for (const l of linhas) {
      if (!l.codigo) { semCodigo.push(l); continue; }
      if (l.estoque_fornecedor == null) { semLeitura.push(l); continue; }
      const pausadoAMao = l.status === 'paused' && String(l.sub_status || '').includes('paused_by_seller');
      if (pausadoAMao && l.ativado_em) { travados.push(l); continue; }
      if (pausadoAMao && !l.ativado_em) { esperando.push({ ...l, pode: Number(l.estoque_fornecedor) >= minimo }); continue; }
      const d = destino(Number(l.estoque_fornecedor));
      const atual = Number(l.estoque ?? 0);
      if (d === atual) { iguais.push(l); continue; }
      mudar.push({ id: l.id, sku: l.sku, loja: l.loja, user_product_id: l.user_product_id, codigo: l.codigo,
        estoque_fornecedor: Number(l.estoque_fornecedor), atual, destino: d, lido_em: l.estoque_fornecedor_em,
        efeito: d === 0 ? 'pausa por falta de estoque' : atual === 0 ? 'volta a ficar ativo' : 'só muda a quantidade' });
    }
    return { minimo, teto, total: linhas.length,
      resumo: { mudam: mudar.length, iguais: iguais.length, sem_codigo: semCodigo.length, sem_leitura: semLeitura.length, travados: travados.length,
        esperando: esperando.length, esperando_podem: esperando.filter((x) => x.pode).length,
        pausar: mudar.filter((m) => m.destino === 0).length, reativar: mudar.filter((m) => m.atual === 0 && m.destino > 0).length,
        user_products: new Set(mudar.map((m) => m.user_product_id).filter(Boolean)).size },
      mudancas: mudar.slice(0, 500),
      sem_codigo: [...new Set(semCodigo.map((l) => l.pp || String(l.sku).split('_')[0]))].slice(0, 40) };
  },
  // ---------- estoque -> Mercado Livre: enfileira o envio (a fila so executa com as travas ligadas) ----------
  // Largada: ativa de uma vez os anuncios pausados a mao. Depois disso, o estoque so atualiza
  // e so pausa/reativa o que ele mesmo pausou. Nao e chamado por rotina nenhuma.
  async 'POST /api/estoque/ativar-pausados'(u, url, req) {
    const ids = await idsNivel(u, 5);
    if (!ids.length) return { erro: 'Só o dono ou um sócio pode ativar anúncios.' };
    return { ok: true, ...(await enfileirarPrimeiraAtivacao(ids)) };
  },
  // ---------- descrições dos anúncios: exemplos e envio em massa (a fila só executa com as duas travas ligadas) ----------
  async 'POST /api/descricoes/exemplos'(u) {
    const ids = await idsNivel(u, 5);
    if (!ids.length) return { erro: 'Só o dono ou um sócio vê os exemplos.' };
    const l = await q(`select id, titulo, dados->'attributes' atr from ml_itens where ml_user_id = any($1::bigint[]) and status in ('active','paused') order by id`, [ids]);
    const marcaDe = (i) => ((i.atr || []).find((a) => a.id === 'BRAND') || {}).v;
    const grupos = [(t) => /Coluna Da Porta/i.test(t) && /\b2p\b/.test(t), (t) => /Coluna Da Porta/i.test(t) && /\b4p\b/.test(t), (t) => /Porta-malas/i.test(t) && !/Premium$/i.test(t), (t) => /Premium$/i.test(t), (t) => /Capô/i.test(t) || /Sem Aba/i.test(t)];
    const out = [];
    for (const g of grupos) { const i = l.find((x) => g(x.titulo) && !out.some((o) => o.id === x.id) && montarDescricao(x.titulo, marcaDe(x))); if (i) out.push({ id: i.id, titulo: i.titulo, texto: montarDescricao(i.titulo, marcaDe(i)) }); }
    const sem = l.filter((x) => !montarDescricao(x.titulo, marcaDe(x))).length;
    return { exemplos: out, sem_modelo: sem, total: l.length };
  },
  async 'POST /api/descricoes/enviar'(u, url, req) {
    const b = await req.json().catch(() => ({}));
    const ids = await idsNivel(u, 5);
    if (!ids.length) return { erro: 'Só o dono ou um sócio pode enviar descrições.' };
    const loja = String(b.loja || '');
    const lojas = loja ? ids.filter((x) => String(x) === loja) : ids;
    if (!lojas.length) return { erro: 'Escolha uma loja sua no topo.' };
    // só anúncios ativos ou pausados que ainda não têm descrição (ou nunca foram conferidos); 100 por vez
    const l = await q(`select id, ml_user_id::text loja, titulo, dados->'attributes' atr, (dados->'raiox'->>'descricao_tam')::int tam from ml_itens
        where ml_user_id = any($1::bigint[]) and status in ('active','paused') and coalesce((dados->'raiox'->>'descricao_tam')::int, 0) = 0
          and not exists (select 1 from ml_jobs j where j.tipo='descricao' and j.referencia=ml_itens.id and j.status in ('pendente','executando'))
        order by id limit 400`, [lojas]);
    let criados = 0, semModelo = 0;
    for (const i of l) {
      if (criados >= 100) break;
      const texto = montarDescricao(i.titulo, ((i.atr || []).find((a) => a.id === 'BRAND') || {}).v);
      if (!texto) { semModelo++; continue; }
      await q(`insert into ml_jobs (tipo, referencia, metodo, caminho, corpo, status, ml_user_id) values ('descricao', $1, 'POST', $2, $3::jsonb, 'pendente', $4::bigint)`,
        [i.id, '/items/' + i.id + '/description?api_version=2', JSON.stringify({ plain_text: texto }), i.loja]);
      criados++;
    }
    return { ok: true, enfileirados: criados, sem_modelo: semModelo, restantes: Math.max(0, l.length - criados - semModelo) };
  },
  async 'POST /api/estoque/aplicar'(u, url, req) {
    const b = await req.json().catch(() => ({}));
    const ids = await idsNivel(u, 5);
    if (!ids.length) return { erro: 'Só o dono ou um sócio pode mandar estoque para o Mercado Livre.' };
    return enfileirarEstoqueMl(ids, b.loja ? String(b.loja) : null);
  },
  async 'GET /api/estoque/fotos'(u, url) {
    const ids = await idsNivel(u, 3);
    if (!ids.length) return { erro: 'Sem permissão.' };
    return planoFotos(ids, url.searchParams.get('fornecedor'));
  },
  async 'POST /api/estoque/fotos'(u, url, req) {
    const b = await req.json().catch(() => ({}));
    const ids = await idsNivel(u, 5);
    if (!ids.length) return { erro: 'Só o dono ou um sócio pode mandar fotos para o Mercado Livre.' };
    return enfileirarFotosMl(ids, b.fornecedor ? String(b.fornecedor) : null);
  },
  async 'POST /api/estoque/consultar'(u, url, req) {
    const b = await req.json().catch(() => ({}));
    const donos = await donosDo(u.uid, 3);
    if (!donos.length) return { erro: 'Sem permissão.' };
    return consultarEstoqueFornecedor(donos, b.fornecedor ? String(b.fornecedor) : null, Number(b.limite) || 0);
  },
  async 'POST /api/fornecedores'(u, url, req) {
    const b = await req.json();
    const donos = await donosDo(u.uid, 5);
    if (!donos.includes(String(b.dono))) return { erro: 'Só o dono ou um sócio muda a configuração do fornecedor.' };
    await q(`insert into fornecedores (dono_id, nome, estoque_auto) values ($1,$2,$3) on conflict (dono_id, nome) do update set estoque_auto=excluded.estoque_auto`, [b.dono, String(b.nome).slice(0, 60), !!b.estoque_auto]);
    return { ok: true };
  },
  // exceção por produto: null = segue o fornecedor; true/false = liga/desliga só este produto
  async 'POST /api/produtos/estoque-auto'(u, url, req) {
    const b = await req.json();
    const donos = await donosDo(u.uid, 5);
    if (!donos.length) return { erro: 'Só o dono ou um sócio muda isso.' };
    const v = b.valor === 'sim' ? true : b.valor === 'nao' ? false : null;
    const r = await q('update produtos set estoque_auto=$3 where dono_id = any($1::bigint[]) and codigo=$2 returning 1', [donos, String(b.codigo), v]);
    return r.length ? { ok: true } : { erro: 'Produto não encontrado.' };
  },
  async 'GET /api/produtos'(u) {
    const donos = await donosDo(u.uid, 3), ids = await idsNivel(u, 3);
    return q(`with vend as (select split_part(x->>'sku','_',1) base, sum((x->>'qtd')::numeric) filter (where p.criado > now() - interval '30 days') q30, sum((x->>'qtd')::numeric) q90
        from ml_pedidos p cross join lateral jsonb_array_elements(coalesce(p.itens,'[]'::jsonb)) x where p.ml_user_id = any($2::bigint[]) and p.status='paid' and p.criado > now() - interval '90 days' group by 1),
      proprio as (select i.sku, sum(i.qtd)::float qtd from estoque_itens i where i.estoque_id in (select l.estoque_id from lojas l where l.ml_user_id = any($2::bigint[])) group by 1)
      select p.codigo, p.fornecedor, p.nome, p.linha, p.marca, p.custo, p.estoque_fornecedor, p.estoque_fornecedor_em, p.estoque_auto, coalesce(p.estoque_auto, f.estoque_auto, false) auto_efetivo, p.multiplo, p.peso_kg, p.ean, p.ncm, p.cfop, p.origem, p.csosn, p.cest, p.atualizado_em, coalesce(p.tipo, 'simples') tipo, p.composicao,
        coalesce((select sum(v.q30) from vend v where v.base = p.codigo or v.base in (select c.pp from pp_codigo c where c.dono_id=p.dono_id and c.codigo=p.codigo)),0)::float vendas30,
        coalesce((select sum(v.q90) from vend v where v.base = p.codigo or v.base in (select c.pp from pp_codigo c where c.dono_id=p.dono_id and c.codigo=p.codigo)),0)::float vendas90,
        coalesce((select sum(o.qtd) from proprio o where o.sku = p.codigo or o.sku in (select c.pp from pp_codigo c where c.dono_id=p.dono_id and c.codigo=p.codigo)),0)::float estoque_proprio,
        exists (select 1 from kits k where k.dono_id=p.dono_id and k.itens::text like '%"' || p.codigo || '"%') em_kit,
        (select string_agg(c.pp, ', ' order by c.pp) from pp_codigo c where c.dono_id=p.dono_id and c.codigo=p.codigo) pp,
        (select count(*)::int from ml_itens i where i.ml_user_id = any($2::bigint[]) and (i.sku in (select c.pp from pp_codigo c where c.dono_id=p.dono_id and c.codigo=p.codigo) or split_part(i.sku,'_',1) in (select c.pp from pp_codigo c where c.dono_id=p.dono_id and c.codigo=p.codigo) or i.sku=p.codigo)) anuncios,
        (select count(*)::int from ml_itens i where i.ml_user_id = any($2::bigint[]) and i.status='active' and (split_part(i.sku,'_',1) in (select c.pp from pp_codigo c where c.dono_id=p.dono_id and c.codigo=p.codigo) or i.sku=p.codigo)) ativos
        from produtos p left join fornecedores f on f.dono_id=p.dono_id and f.nome=p.fornecedor where p.dono_id = any($1::bigint[]) order by p.codigo`, [donos, ids]);
  },
  async 'POST /api/produtos'(u, url, req) {
    const b = await req.json().catch(() => ({}));
    const donos = await donosDo(u.uid, 3);
    if (!donos.length) return { erro: 'Sem permissão.' };
    const lista = Array.isArray(b.itens) ? b.itens.slice(0, 500) : [b];
    let n = 0, nPp = 0;
    for (const it of lista) {
      const cod = String(it.codigo || '').trim().slice(0, 40);
      if (!cod) continue;
      const custo = it.custo === undefined || it.custo === '' ? null : numQtd(it.custo);
      const ncm = it.ncm === undefined ? undefined : String(it.ncm).replace(/\D/g, '').slice(0, 8);
      if (ncm && ncm.length !== 8) return { erro: 'NCM tem 8 dígitos (' + cod + ').' };
      const peso = it.peso === undefined || it.peso === '' ? null : numQtd(it.peso);
      const estoque = it.estoque === undefined || it.estoque === '' ? null : Math.round(numQtd(it.estoque));
      const ean = it.ean === undefined ? null : String(it.ean).replace(/\D/g, '').slice(0, 14) || null;
      // dados fiscais por produto: cada família de produto (e cada fornecedor) tem os seus
      const csosn = it.csosn === undefined ? undefined : String(it.csosn).replace(/\D/g, '').slice(0, 3);
      if (csosn && !/^(102|103|300|400|500|900)$/.test(csosn)) return { erro: 'CSOSN inválido (' + cod + '). Use 102, 103, 300, 400, 500 ou 900.' };
      const cest = it.cest === undefined ? undefined : String(it.cest).replace(/\D/g, '').slice(0, 7);
      if (cest && cest.length !== 7) return { erro: 'CEST tem 7 dígitos (' + cod + ').' };
      // kit: produto sem fornecedor, com ficha técnica (composicao = [{codigo do componente, qtd}]) em vez de estoque sincronizado
      const tipo = it.tipo === 'kit' ? 'kit' : it.tipo === 'simples' ? 'simples' : undefined;
      if (tipo === 'kit' && !(Array.isArray(it.composicao) && it.composicao.length)) return { erro: 'Kit precisa de ao menos um componente na composição (' + cod + ').' };
      const composicao = it.composicao === undefined ? undefined
        : JSON.stringify((Array.isArray(it.composicao) ? it.composicao : []).slice(0, 30).map((x) => ({ codigo: String(x.codigo || '').trim().slice(0, 40), qtd: Math.max(1, Number(x.qtd) || 1) })).filter((x) => x.codigo));
      const r = await q(`update produtos set custo=coalesce($3::numeric, custo), ncm=coalesce($4, ncm), cfop=coalesce($5, cfop), origem=coalesce($6, origem), nome=coalesce($7, nome),
            peso_kg=coalesce($8::numeric, peso_kg), estoque_fornecedor=coalesce($9::int, estoque_fornecedor), estoque_fornecedor_em=case when $9::int is null then estoque_fornecedor_em else now() end,
            ean=coalesce($10, ean), marca=coalesce($11, marca), linha=coalesce($12, linha), csosn=coalesce($13, csosn), cest=coalesce($14, cest), tipo=coalesce($15, tipo), composicao=coalesce($16::jsonb, composicao), atualizado_em=now()
          where dono_id = any($1::bigint[]) and codigo=$2 returning 1`, [donos, cod, custo, ncm || null, it.cfop ? String(it.cfop).replace(/\D/g, '').slice(0, 4) : null, it.origem !== undefined && it.origem !== '' ? String(it.origem).slice(0, 1) : null, it.nome ? String(it.nome).slice(0, 200) : null,
          peso, estoque, ean, it.marca ? String(it.marca).slice(0, 60) : null, it.linha ? String(it.linha).slice(0, 60) : null, csosn || null, cest || null, tipo || null, composicao ?? null]);
      if (!r.length && it.novo) {
        await q(`insert into produtos(dono_id, codigo, fornecedor, nome, custo, ncm, cfop, origem, peso_kg, estoque_fornecedor, estoque_fornecedor_em, ean, marca, linha, csosn, cest, tipo, composicao, atualizado_em)
            values($1,$2,$3,$4,$5,$6,$7,$8,$9::numeric,$10::int,case when $10::int is null then null else now() end,$11,$12,$13,$14,$15,coalesce($16,'simples'),$17::jsonb,now()) on conflict do nothing`,
          [donos[0], cod, String(it.fornecedor || 'CenterParts').slice(0, 60), String(it.nome || cod).slice(0, 200), custo, ncm || null, it.cfop ? soDig(it.cfop, 4) : null,
           it.origem !== undefined && it.origem !== '' ? String(it.origem).slice(0, 1) : null, peso, estoque, ean, it.marca ? String(it.marca).slice(0, 60) : null, it.linha ? String(it.linha).slice(0, 60) : null,
           csosn || null, cest || null, tipo || null, composicao ?? null]);
      }
      // estoque automático: tri-estado (true/false/null = segue o fornecedor); só mexe quando o campo veio no pedido
      if (it.estoque_auto !== undefined) {
        const v = it.estoque_auto === 'sim' || it.estoque_auto === true ? true : it.estoque_auto === 'nao' || it.estoque_auto === false ? false : null;
        await q('update produtos set estoque_auto=$3 where dono_id = any($1::bigint[]) and codigo=$2', [donos, cod, v]);
      }
      const pp = String(it.pp || '').trim().toUpperCase().slice(0, 40);
      if (pp) {
        await q(`insert into pp_codigo(dono_id, pp, codigo) values($1,$2,$3)
            on conflict (dono_id, pp) do update set codigo=excluded.codigo`, [donos[0], pp, cod]);
        nPp++;
      }
      n++;
    }
    return { ok: true, atualizados: n, pp: nPp };
  },
  async 'GET /api/kits'(u) {
    const donos = await donosDo(u.uid, 3);
    const kits = await q(`select id::text id, nome, itens, preco, sku, observacao, criado_em from kits where dono_id = any($1::bigint[]) order by nome`, [donos]);
    const prods = await q(`select codigo, nome, custo, estoque_fornecedor, multiplo from produtos where dono_id = any($1::bigint[])`, [donos]);
    const m = Object.fromEntries(prods.map((p) => [p.codigo, p]));
    return kits.map((k) => {
      const its = (k.itens || []).map((i) => ({ ...i, nome: m[i.codigo]?.nome || '?', custo: m[i.codigo]?.custo ?? null, estoque: m[i.codigo]?.estoque_fornecedor ?? null }));
      const custo = its.reduce((s, i) => s + Number(i.custo || 0) * Number(i.qtd || 1), 0);
      const montaveis = its.length ? Math.min(...its.map((i) => Math.floor(Number(i.estoque || 0) / Number(i.qtd || 1)))) : 0;
      return { ...k, itens: its, custo: Math.round(custo * 100) / 100, montaveis };
    });
  },
  async 'POST /api/kits'(u, url, req) {
    const b = await req.json().catch(() => ({}));
    const donos = await donosDo(u.uid, 3);
    if (!donos.length) return { erro: 'Sem permissão.' };
    if (b.apagar) { await q(`delete from kits where id=$1::bigint and dono_id = any($2::bigint[])`, [b.id, donos]); return { ok: true }; }
    const nome = String(b.nome || '').trim().slice(0, 120);
    const itens = String(b.itens || '').split(/[\n,;]+/).map((s) => s.trim()).filter(Boolean).map((s) => { const [c, qd] = s.split(/\s*[x×*]\s*|\s+/); return { codigo: c, qtd: Math.max(1, Number(qd) || 1) }; }).slice(0, 30);
    if (!nome || !itens.length) return { erro: 'Dê um nome e pelo menos um código (ex.: 8450515 x2).' };
    const exist = await q(`select codigo, custo from produtos where dono_id = any($1::bigint[]) and codigo = any($2::text[])`, [donos, itens.map((i) => i.codigo)]);
    const falta = itens.filter((i) => !exist.some((e) => e.codigo === i.codigo)).map((i) => i.codigo);
    if (falta.length) return { erro: 'Código não cadastrado em Produtos: ' + falta.join(', ') };
    const preco = b.preco ? numQtd(b.preco) : null;
    if (b.id) await q(`update kits set nome=$1, itens=$2::jsonb, preco=$3, sku=$4, observacao=$5 where id=$6::bigint and dono_id = any($7::bigint[])`, [nome, JSON.stringify(itens), preco, limpaSku(b.sku) || null, String(b.observacao || '').slice(0, 500), b.id, donos]);
    else await q(`insert into kits(dono_id, nome, itens, preco, sku, observacao) values($1,$2,$3::jsonb,$4,$5,$6)`, [donos[0], nome, JSON.stringify(itens), preco, limpaSku(b.sku) || null, String(b.observacao || '').slice(0, 500)]);
    // SKU do kit = o código PP dele (ex.: PP-BP-0051-K2): vira produto próprio (tipo='kit', composicao=itens) e pp_codigo,
    // pra entrar nos mesmos trilhos que peça avulsa (nota automática, envio de estoque pro ML, ativação) sem código extra nessas rotas.
    const kitCodigo = limpaSku(b.sku);
    let registrado = false;
    if (kitCodigo) {
      // a chave primária de produtos é (dono_id, fornecedor, codigo) — "kit" como fornecedor evita colidir com código de peça avulsa de verdade
      const [ja] = await q(`select tipo from produtos where dono_id=$1::bigint and codigo=$2 and fornecedor<>'kit'`, [donos[0], kitCodigo]);
      if (ja) return { erro: `O SKU do kit (${kitCodigo}) já é usado por um produto que não é kit. Escolha outro código.` };
      const custoSoma = itens.reduce((s, i) => s + Number((exist.find((e) => e.codigo === i.codigo) || {}).custo || 0) * Number(i.qtd || 1), 0);
      await q(`insert into produtos(dono_id, codigo, fornecedor, nome, custo, tipo, composicao, atualizado_em)
          values($1,$2,'kit',$3,$4::numeric,'kit',$5::jsonb,now())
          on conflict (dono_id, fornecedor, codigo) do update set nome=excluded.nome, custo=excluded.custo, tipo='kit', composicao=excluded.composicao, atualizado_em=now()`,
        [donos[0], kitCodigo, nome, Math.round(custoSoma * 100) / 100, JSON.stringify(itens)]);
      await q(`insert into pp_codigo(dono_id, pp, codigo) values($1,$2,$2) on conflict (dono_id, pp) do update set codigo=excluded.codigo`, [donos[0], kitCodigo]);
      registrado = true;
    }
    return { ok: true, registrado };
  },
  async 'GET /api/capas'(u) {
    const donos = await donosDo(u.uid, 2);
    return q(`select capa, carro, situacao, base, atualizado_em from capas where dono_id = any($1::bigint[]) order by situacao, carro`, [donos]);
  },
  async 'POST /api/capas'(u, url, req) {
    const b = await req.json().catch(() => ({}));
    const donos = await donosDo(u.uid, 2);
    const sit = ['pronta', 'compor', 'gerar', 'revisar'];
    if (!sit.includes(b.situacao)) return { erro: 'Situação inválida.' };
    await q(`update capas set situacao=$1, atualizado_em=now() where capa=$2 and dono_id = any($3::bigint[])`, [b.situacao, String(b.capa || ''), donos]);
    return { ok: true };
  },

  // ---------- anúncios ----------
  async 'GET /api/anuncios'(u) {
    const ids = await idsNivel(u, 1);
    const itens = await q(`select i.id, i.ml_user_id::text loja, i.titulo, i.preco, i.preco_portal, i.preco_portal_em, i.status, i.sub_status, i.estoque, i.vendidos, i.tipo_anuncio, i.sku, i.permalink, i.thumb, i.catalogo, i.saude, i.frete_gratis,
        i.atualizado, i.sincronizado_em, (i.dados->>'fotos')::int fotos, i.dados->'fotos_urls' fotos_urls, i.dados->'tags' tags, i.dados->>'logistica' logistica, l.dono_id,
        (i.dados->'raiox'->>'visitas')::int visitas, i.dados->'raiox'->>'visitas_em' visitas_em,
        (i.dados->'raiox'->>'descricao_tam')::int descricao_tam, i.dados->'raiox'->>'descricao_em' descricao_em, (i.dados->'raiox'->>'desc_brinde')::boolean desc_brinde, (i.dados->'raiox'->>'desc_codfab')::boolean desc_codfab,
        (select count(*)::int from ml_perguntas g where g.item_id=i.id and g.status='UNANSWERED') perguntas_abertas, coalesce(i.dados->'attributes' @> '[{"id":"HAS_COMPATIBILITIES","v":"Sim"}]', false) compat
        from ml_itens i join lojas l on l.ml_user_id=i.ml_user_id where i.ml_user_id = any($1::bigint[]) order by i.status, i.titulo limit 5000`, [ids]);
    const info = await custoPorSku(itens.map((i) => ({ dono_id: i.dono_id, itens: [{ sku: i.sku }] })), true);
    const R = await regrasPreco();
    // frete real pago pelo vendedor por anúncio (pedidos sem cancelamento, últimos 120 dias, com envio)
    const fr = await q(`select x->>'id' item, round(avg(p.frete_vendedor),2) m, count(*)::int n from ml_pedidos p, jsonb_array_elements(p.itens) x
        where p.ml_user_id = any($1::bigint[]) and p.status<>'cancelled' and p.frete_vendedor is not null and p.criado > now() - interval '120 days' group by 1`, [ids]);
    const freteReal = {}; for (const f of fr) freteReal[f.item] = f;
    // vendas dos últimos 90 dias por anúncio: serve para separar o que vende do que está parado antes de reprecificar
    const vd = await q(`select x->>'id' item, sum(coalesce((x->>'qtd')::int, 1))::int qtd from ml_pedidos p, jsonb_array_elements(p.itens) x
        where p.ml_user_id = any($1::bigint[]) and p.status<>'cancelled' and p.criado > now() - interval '90 days' group by 1`, [ids]);
    const vendas90 = Object.fromEntries(vd.map((v) => [v.item, v.qtd]));
    return { regras: regrasDaLoja(R, ids.length === 1 ? ids[0] : null), itens: itens.map((i) => { const base = info[i.dono_id + '|' + limpaSku(i.sku)], f = freteReal[i.id];
      const inf = f ? { ...(base || { custo: null, codigo: null, peso: null }), frete_real: Number(f.m), frete_n: f.n } : base;
      return { ...i, dono_id: undefined, vendas90: vendas90[i.id] || 0, ...decomporPreco(i.preco, i.tipo_anuncio, inf, regrasDaLoja(R, i.loja)) }; }) };
  },
  async 'GET /api/sync'(u) {
    const ids = await idsNivel(u, 1);
    const lista = await lojasSyncPortal();
    return q(`select l.ml_user_id::text loja, coalesce(l.apelido, l.ml_user_id::text) apelido, l.ml_user_id::text = any($2::text[]) liberada,
        (select max(sincronizado_em) from ml_itens i where i.ml_user_id=l.ml_user_id) itens_em, (select count(*)::int from ml_itens i where i.ml_user_id=l.ml_user_id and i.status in ('active','paused')) itens, (select count(*)::int from ml_itens i where i.ml_user_id=l.ml_user_id and i.status='closed') fechados,
        (select count(*)::int from ml_pedidos p where p.ml_user_id=l.ml_user_id) pedidos, (select count(*)::int from ml_perguntas g where g.ml_user_id=l.ml_user_id) perguntas,
        (select count(*)::int from ml_jobs j where j.ml_user_id=l.ml_user_id and j.status='pendente' and j.tipo like 'sync%') na_fila
        from lojas l where l.ml_user_id = any($1::bigint[])`, [ids, lista]);
  },
  // hora da última leitura do ML por assunto, das lojas que o usuário vê (a mais antiga, para não prometer fresco demais)
  async 'GET /api/atualizacao'(u) {
    const ids = await idsNivel(u, 1);
    const ult = async (tipo) => (await q(`select min(ult) em from (select max(concluido_em) ult from ml_jobs where tipo=$1 and status='ok' and ml_user_id = any($2::bigint[]) group by ml_user_id) x`, [tipo, ids]))[0]?.em || null;
    const [pedidos, envios, perguntas, reclamacoes] = await Promise.all([ult('sync_pedidos'), ult('sync_envio_det'), ult('sync_perguntas'), ult('sync_reclamacoes')]);
    const [it] = await q(`select min(sincronizado_em) de, max(sincronizado_em) ate from ml_itens where ml_user_id = any($1::bigint[]) and status in ('active','paused')`, [ids]);
    return { pedidos, envios, perguntas, reclamacoes, itens_de: it?.de || null, itens_ate: it?.ate || null };
  },
  // visitas da loja (7 e 30 dias) gravadas pela rotina diária ou pela consulta manual; soma as lojas que o usuário vê
  async 'GET /api/visitas-loja'(u) {
    const ids = await idsNivel(u, 1);
    const l = await q(`select janela, sum(total)::int total, min(lido_em) em from loja_visitas where ml_user_id = any($1::bigint[]) group by janela`, [ids]);
    const g = (j) => l.find((x) => Number(x.janela) === j);
    return { v7: g(7)?.total ?? null, em_v7: g(7)?.em ?? null, v30: g(30)?.total ?? null, em_v30: g(30)?.em ?? null };
  },
  async 'POST /api/sync'(u, url, req) {
    // pede uma sincronização completa (só GETs, só loja liberada)
    const b = await req.json().catch(() => ({}));
    const loja = String(b.loja || '');
    if ((await nivelLoja(u.uid, loja)) < 3) return { erro: 'Sem permissão.' };
    if (!(await lojasSyncPortal()).includes(loja)) return { erro: 'Esta loja ainda não está liberada para sincronizar.' };
    const [rec] = await q(`select 1 from ml_jobs where ml_user_id=$1 and tipo='sync_itens_ids' and criado_em > now() - interval '1 hour'`, [loja]);
    if (rec) return { erro: 'Já foi pedida na última hora. Aguarde a fila.' };
    const L = String(Number(loja));
    for (const [tipo, cam] of [['sync_itens_ids', `/users/${L}/items/search?search_type=scan&limit=100`], ['sync_pedidos', `/orders/search?seller=${L}&sort=date_desc&limit=50&offset=0`],
      ['sync_perguntas', `/questions/search?seller_id=${L}&api_version=4&sort_fields=date_created&sort_types=DESC&limit=50&offset=0`], ['sync_reclamacoes', `/post-purchase/v1/claims/search?player_role=respondent&player_user_id=${L}&limit=30&offset=0`]])
      await q(`insert into ml_jobs(tipo, metodo, caminho, ml_user_id, usuario_id, status) values($1,'GET',$2,$3,$4,'pendente')`, [tipo, cam, L, u.uid]);
    return { ok: true };
  },
  async 'POST /api/massa'(u, url, req) {
    // Edição em massa: cada anúncio vira um job PUT na fila (bloqueado enquanto a trava estiver desligada).
    const b = await req.json().catch(() => ({}));
    const ids = await idsNivel(u, 3);
    const alvo = Array.isArray(b.itens) ? b.itens.filter((x) => /^MLB\d{6,14}$/.test(x)).slice(0, 500) : [];
    if (!alvo.length) return { erro: 'Escolha os anúncios.' };
    const acao = b.acao, v = numQtd(b.valor);
    // opções de segurança e de agendamento, valem para qualquer ação de preço
    const arredondar = MODOS_ARREDONDAR.includes(String(b.arredondar || '')) ? String(b.arredondar) : null;
    const pisoMargem = numOpcional(b.piso_margem);
    if (pisoMargem !== null && !(pisoMargem >= 0 && pisoMargem <= 90)) return { erro: 'Margem mínima inválida (de 0 a 90%).' };
    const travaPct = numOpcional(b.trava_pct);
    if (travaPct !== null && !(travaPct > 0 && travaPct <= 500)) return { erro: 'Trava de variação inválida (maior que 0 e até 500%).' };
    // agendamento: a fila já respeita tentar_apos, então agendar é só nascer com a data no job
    let quando = null;
    if (b.quando) {
      const d = new Date(b.quando);
      if (isNaN(d.getTime())) return { erro: 'Data do agendamento inválida.' };
      if (d.getTime() > Date.now() + 2 * 60 * 1000) quando = d.toISOString();
      if (d.getTime() > Date.now() + 365 * 864e5) return { erro: 'Agendamento muito longe: no máximo um ano.' };
    }
    const jobs = [];
    // Margem fixa: o preço é calculado por anúncio, a partir do custo do produto, do frete da faixa, da embalagem e da
    // tarifa do tipo do anúncio. Com previa=true nada entra na fila: devolve antes/depois para conferir na tela.
    if (acao === 'margem') {
      if (v === null || !(v > 0) || v > 90) return { erro: 'Informe a margem desejada em % (maior que 0 e até 90).' };
      const im = await q(`select i.id, i.ml_user_id, i.preco, i.titulo, i.sku, i.tipo_anuncio, l.dono_id
          from ml_itens i join lojas l on l.ml_user_id=i.ml_user_id where i.id = any($1::text[]) and i.ml_user_id = any($2::bigint[])`, [alvo, ids]);
      if (!im.length) return { erro: 'Escolha os anúncios.' };
      const Rg = await regrasPreco();
      const info = await custoPorSku(im.map((i) => ({ dono_id: i.dono_id, itens: [{ sku: i.sku }] })), true);
      const fr = await q(`select x->>'id' item, round(avg(p.frete_vendedor),2) m, count(*)::int n from ml_pedidos p, jsonb_array_elements(p.itens) x
          where p.ml_user_id = any($1::bigint[]) and p.status<>'cancelled' and p.frete_vendedor is not null and p.criado > now() - interval '120 days' group by 1`, [ids]);
      const freteReal = Object.fromEntries(fr.map((f) => [f.item, f]));
      const linhas = im.map((i) => {
        const base = info[i.dono_id + '|' + limpaSku(i.sku)], f = freteReal[i.id];
        const inf = f ? { ...(base || { custo: null, codigo: null, peso: null }), frete_real: Number(f.m), frete_n: f.n } : base;
        const R = regrasDaLoja(Rg, i.ml_user_id);
        const antes = decomporPreco(i.preco, i.tipo_anuncio, inf, R);
        const novo = precoParaMargem(i.tipo_anuncio, inf, R, v, Number(i.preco));
        const linha = { id: i.id, titulo: i.titulo, loja: String(i.ml_user_id), tipo: i.tipo_anuncio, custo: inf ? inf.custo : null,
          preco: Number(i.preco), margem_pct: antes.margem_pct, preco_novo: novo.preco ?? null, margem_nova: novo.margem_pct ?? null, erro: novo.erro || null };
        if (linha.erro || linha.preco_novo == null) return linha;
        // arredondar é sempre para cima, então a margem só sobe; mesmo assim é conferida de novo
        if (arredondar) {
          const cru = linha.preco_novo;
          linha.preco_novo = arredondarPreco(cru, arredondar);
          if (linha.preco_novo !== cru) linha.preco_cru = cru;
          linha.margem_nova = decomporPreco(linha.preco_novo, i.tipo_anuncio, inf, R).margem_pct;
        }
        if (pisoMargem !== null && linha.margem_nova != null && linha.margem_nova < pisoMargem) linha.erro = `ficaria em ${linha.margem_nova}%, abaixo da margem mínima de ${pisoMargem}%`;
        const tv = linha.erro ? null : variacaoDemais(linha.preco, linha.preco_novo, travaPct);
        if (tv) linha.erro = tv;
        return linha;
      });
      const aplicar = linhas.filter((l) => l.preco_novo != null && Math.abs(l.preco_novo - l.preco) >= 0.01);
      if (b.previa) return { previa: true, margem: v, linhas, vao: aplicar.length, iguais: linhas.filter((l) => l.preco_novo != null && Math.abs(l.preco_novo - l.preco) < 0.01).length, fora: linhas.filter((l) => l.erro).length };
      if (!aplicar.length) return { erro: 'Nenhum preço a mudar: ' + (linhas.find((l) => l.erro)?.erro || 'os anúncios escolhidos já estão nessa margem.') };
      const lote = await novoLote(u, 'margem', { margem: v, arredondar, piso_margem: pisoMargem, trava_pct: travaPct, quando }, aplicar.length, Number(aplicar[0].loja));
      for (const l of aplicar) await q(`insert into ml_jobs(tipo, referencia, metodo, caminho, corpo, antes, lote, status, ml_user_id, usuario_id, tentar_apos) values('massa_margem', $1, 'PUT', '/items/' || $1, $2::jsonb, $3::jsonb, $4::bigint, 'pendente', $5, $6, $7::timestamptz)`,
        [l.id, JSON.stringify({ price: l.preco_novo }), JSON.stringify({ price: Number(l.preco) }), lote, Number(l.loja), u.uid, quando]);
      await q(`delete from massa_cesto where usuario_id=$1 and item_id = any($2::text[])`, [u.uid, aplicar.map((l) => l.id)]);
      return { ok: true, jobs: aplicar.length, lote, fora: linhas.filter((l) => l.erro).length,
        aviso: ((await cfg('fila_escrita_ativa')) === 'sim' ? (quando ? 'Agendado na fila.' : 'Na fila.') : 'Na fila, mas a trava de escrita está desligada: nada muda no ML até liberar no Admin.') };
    }
    const itens = await q(`select i.id, i.ml_user_id, i.preco, i.estoque, i.status, i.titulo, i.sku, i.tipo_anuncio, l.dono_id
        from ml_itens i join lojas l on l.ml_user_id=i.ml_user_id where i.id = any($1::text[]) and i.ml_user_id = any($2::bigint[])`, [alvo, ids]);
    if (!itens.length) return { erro: 'Escolha os anúncios.' };
    const mexePreco = acao === 'preco_pct' || acao === 'preco';
    // a margem mínima só pode ser conferida com custo e frete na mão, então o enriquecimento é feito
    // apenas quando a ação mexe no preço e o piso foi pedido
    let Rp = null, infoP = null, freteP = {};
    if (mexePreco) Rp = await regrasPreco();
    if (mexePreco && pisoMargem !== null) {
      infoP = await custoPorSku(itens.map((i) => ({ dono_id: i.dono_id, itens: [{ sku: i.sku }] })), true);
      const fp = await q(`select x->>'id' item, round(avg(p.frete_vendedor),2) m, count(*)::int n from ml_pedidos p, jsonb_array_elements(p.itens) x
          where p.ml_user_id = any($1::bigint[]) and p.status<>'cancelled' and p.frete_vendedor is not null and p.criado > now() - interval '120 days' group by 1`, [ids]);
      freteP = Object.fromEntries(fp.map((f) => [f.item, f]));
    }
    const recusados = [];
    for (const i of itens) {
      let corpo;
      if (acao === 'pausar') corpo = { status: 'paused' };
      else if (acao === 'ativar') corpo = { status: 'active' };
      else if (acao === 'preco_pct' && v !== null && Math.abs(v) <= 50) corpo = { price: r2(Number(i.preco) * (1 + v / 100)) };
      else if (acao === 'preco' && v !== null && v > 0) corpo = { price: v };
      else if (acao === 'estoque' && v !== null && v >= 0 && v <= 99999) corpo = { available_quantity: Math.floor(v) };
      else return { erro: 'Ação ou valor inválido (preço em % aceita de -50 a 50).' };
      if (mexePreco) {
        if (arredondar) corpo.price = arredondarPreco(corpo.price, arredondar);
        // mesma trava da margem: acima do limite o frete grátis é obrigatório e o ML banca parte; abaixo é outro regime
        const lim = Rp.limite_frete_gratis ?? 79;
        if (Number(i.preco) >= lim && corpo.price < lim) {
          recusados.push({ id: i.id, titulo: i.titulo, erro: `cairia de R$ ${f2(i.preco).replace('.', ',')} para R$ ${f2(corpo.price).replace('.', ',')}, cruzando os R$ ${lim}: sairia do frete grátis obrigatório` });
          continue;
        }
        if (pisoMargem !== null) {
          const base = infoP[i.dono_id + '|' + limpaSku(i.sku)], f = freteP[i.id];
          const inf = f ? { ...(base || { custo: null, codigo: null, peso: null }), frete_real: Number(f.m), frete_n: f.n } : base;
          const d = decomporPreco(corpo.price, i.tipo_anuncio, inf, regrasDaLoja(Rp, i.ml_user_id));
          if (d.margem_pct == null) { recusados.push({ id: i.id, titulo: i.titulo, erro: 'sem custo ou peso para conferir a margem mínima' }); continue; }
          if (d.margem_pct < pisoMargem) { recusados.push({ id: i.id, titulo: i.titulo, erro: `ficaria em ${d.margem_pct}%, abaixo da margem mínima de ${pisoMargem}%` }); continue; }
        }
        const tv = variacaoDemais(i.preco, corpo.price, travaPct);
        if (tv) { recusados.push({ id: i.id, titulo: i.titulo, erro: tv }); continue; }
      }
      jobs.push([i.id, i.ml_user_id, corpo, valorAnterior(acao, i)]);
    }
    if (!jobs.length) return { erro: `Nenhum anúncio passou nas travas: ${recusados[0] ? recusados[0].erro : 'nada a mudar'}.`, recusados: recusados.slice(0, 50) };
    const lote = await novoLote(u, acao, { valor: v, arredondar, piso_margem: pisoMargem, trava_pct: travaPct, quando }, jobs.length, itens[0].ml_user_id);
    for (const [id, ml, corpo, antes] of jobs) await q(`insert into ml_jobs(tipo, referencia, metodo, caminho, corpo, antes, lote, status, ml_user_id, usuario_id, tentar_apos) values('massa_' || $1, $2, 'PUT', '/items/' || $2, $3::jsonb, $4::jsonb, $5::bigint, 'pendente', $6, $7, $8::timestamptz)`,
      [acao, id, JSON.stringify(corpo), JSON.stringify(antes), lote, ml, u.uid, quando]);
    await q(`delete from massa_cesto where usuario_id=$1 and item_id = any($2::text[])`, [u.uid, jobs.map(([id]) => id)]);
    return { ok: true, jobs: jobs.length, lote, recusados: recusados.slice(0, 50), fora: recusados.length,
      aviso: ((await cfg('fila_escrita_ativa')) === 'sim' ? (quando ? 'Agendado na fila.' : 'Na fila.') : 'Na fila, mas a trava de escrita está desligada: nada muda no ML até liberar no Admin.') };
  },
  async 'GET /api/massa/regra'(u) {
    // regra permanente de margem: guardada por loja. O portal só avisa; nada é reprecificado sozinho.
    const ids = await idsNivel(u, 3);
    if (!ids.length) return { regras: [] };
    const regras = await q(`select l.ml_user_id::text ml_user_id, coalesce(l.apelido, l.ml_user_id::text) apelido,
        r.ativa, r.margem_min::float margem_min, r.piso_margem::float piso_margem, r.arredondar, r.trava_pct::float trava_pct, r.atualizado_em
      from lojas l left join regras_margem r on r.ml_user_id=l.ml_user_id
      where l.ml_user_id = any($1::bigint[]) order by l.ml_user_id`, [ids]);
    return { regras };
  },
  async 'POST /api/massa/regra'(u, url, req) {
    const b = await req.json().catch(() => ({}));
    const ids = await idsNivel(u, 3);
    const ml = String(b.ml_user_id || '');
    if (!ids.includes(ml)) return { erro: 'Loja fora do seu acesso.' };
    if (b.desligar) { await q(`update regras_margem set ativa=false, atualizado_em=now(), usuario_id=$2 where ml_user_id=$1::bigint`, [ml, u.uid]); return { ok: true, ativa: false }; }
    const margem = numQtd(b.margem_min);
    if (margem === null || !(margem > 0 && margem <= 90)) return { erro: 'Informe a margem mínima em % (maior que 0 e até 90).' };
    const piso = numOpcional(b.piso_margem), trava = numOpcional(b.trava_pct);
    if (piso !== null && !(piso >= 0 && piso <= 90)) return { erro: 'Piso de margem inválido (de 0 a 90%).' };
    if (trava !== null && !(trava > 0 && trava <= 500)) return { erro: 'Trava de variação inválida (maior que 0 e até 500%).' };
    const arred = MODOS_ARREDONDAR.includes(String(b.arredondar || '')) ? String(b.arredondar) : null;
    await q(`insert into regras_margem(ml_user_id, ativa, margem_min, piso_margem, arredondar, trava_pct, atualizado_em, usuario_id)
        values($1::bigint, true, $2, $3, $4, $5, now(), $6)
      on conflict (ml_user_id) do update set ativa=true, margem_min=excluded.margem_min, piso_margem=excluded.piso_margem,
        arredondar=excluded.arredondar, trava_pct=excluded.trava_pct, atualizado_em=now(), usuario_id=excluded.usuario_id`,
      [ml, margem, piso, arred, trava, u.uid]);
    return { ok: true, ativa: true };
  },
  async 'GET /api/custos/mudancas'(u, url) {
    // custos que mudaram e os anúncios que dependem deles. O histórico é gravado por gatilho no banco,
    // então pega qualquer caminho de escrita: edição na tela, importação de planilha ou kit recalculado.
    const ids = await idsNivel(u, 3);
    const donos = await donosDo(u.uid, 3);
    if (!ids.length || !donos.length) return { mudancas: [], anuncios: 0 };
    const dias = Math.min(365, Math.max(1, Number(url.searchParams.get('dias')) || 30));
    const h = await q(`select h.codigo, h.custo_antes::float antes, h.custo_depois::float depois, h.em, p.nome,
        round(((h.custo_depois - h.custo_antes) / nullif(h.custo_antes,0) * 100)::numeric, 1)::float var_pct
      from produtos_custo_hist h left join produtos p on p.dono_id=h.dono_id and p.codigo=h.codigo
      where h.dono_id = any($1::bigint[]) and h.custo_antes is not null and h.em > now() - make_interval(days => $2::int)
      order by h.em desc limit 500`, [donos, dias]);
    if (!h.length) return { mudancas: [], anuncios: 0, dias };
    // de-para do código para os anúncios: o SKU do anúncio começa pelo código PP
    const codigos = [...new Set(h.map((x) => x.codigo))];
    const an = await q(`select pc.codigo, i.id, i.titulo, i.preco
      from pp_codigo pc join ml_itens i on upper(split_part(i.sku, '_', 1)) = upper(pc.pp)
      where pc.dono_id = any($1::bigint[]) and pc.codigo = any($2::text[]) and i.ml_user_id = any($3::bigint[]) and i.status='active'`, [donos, codigos, ids]);
    const porCodigo = {};
    for (const a of an) (porCodigo[a.codigo] = porCodigo[a.codigo] || []).push(a.id);
    return { dias, anuncios: an.length,
      mudancas: h.map((x) => ({ ...x, anuncios: (porCodigo[x.codigo] || []).length, itens: (porCodigo[x.codigo] || []).slice(0, 500) })) };
  },
  async 'GET /api/massa/cesto'(u) {
    // etapa 2: os anúncios que o usuário juntou para mudar. Fica guardado por pessoa e sobrevive a fechar a tela.
    const ids = await idsNivel(u, 3);
    if (!ids.length) return { itens: [] };
    const itens = await q(`select c.item_id id, c.criado_em, c.ml_user_id::text loja, i.titulo, i.sku, i.preco, i.estoque, i.status, i.tipo_anuncio
      from massa_cesto c left join ml_itens i on i.id=c.item_id
      where c.usuario_id=$1 and c.ml_user_id = any($2::bigint[]) order by c.criado_em desc, c.item_id limit 2000`, [u.uid, ids]);
    // o que já aconteceu com cada anúncio numa edição em massa anterior (último job de edição em massa, com ou sem lote), só para filtrar e avisar na tela
    if (itens.length) {
      const ult = await q(`select distinct on (referencia) referencia, status, tipo, coalesce(concluido_em, criado_em) em from ml_jobs
        where left(tipo, 6) = 'massa_' and referencia = any($1::text[]) order by referencia, id desc`, [itens.map((i) => i.id)]);
      const por = new Map(ult.map((x) => [x.referencia, x]));
      for (const i of itens) {
        const x = por.get(i.id); if (!x) continue;
        i.envio = x.tipo === 'massa_desfazer' && x.status === 'ok' ? 'desfeito' : x.status === 'ok' ? 'enviado' : ['pendente', 'executando', 'bloqueado'].includes(x.status) ? 'fila' : x.status === 'erro' ? 'erro' : null;
        i.envio_tipo = String(x.tipo).replace(/^massa_/, ''); i.envio_em = x.em;
      }
    }
    return { itens };
  },
  async 'POST /api/massa/cesto'(u, url, req) {
    // acao: juntar (adiciona), tirar (remove os informados) ou limpar (esvazia)
    const b = await req.json().catch(() => ({}));
    const ids = await idsNivel(u, 3);
    if (!ids.length) return { erro: 'Sem acesso para editar em massa.' };
    if (b.acao === 'limpar') {
      const r = await q(`delete from massa_cesto where usuario_id=$1 and ml_user_id = any($2::bigint[]) returning item_id`, [u.uid, ids]);
      return { ok: true, tirados: r.length, total: 0 };
    }
    const alvo = Array.isArray(b.itens) ? [...new Set(b.itens.map((x) => String(x).toUpperCase()).filter((x) => /^MLB\d{6,14}$/.test(x)))].slice(0, 2000) : [];
    if (!alvo.length) return { erro: 'Escolha os anúncios.' };
    if (b.acao === 'tirar') {
      const r = await q(`delete from massa_cesto where usuario_id=$1 and item_id = any($2::text[]) returning item_id`, [u.uid, alvo]);
      const [t] = await q(`select count(*)::int total from massa_cesto where usuario_id=$1`, [u.uid]);
      return { ok: true, tirados: r.length, total: t.total };
    }
    // só entra anúncio de loja que o usuário pode editar
    const validos = await q(`select id, ml_user_id from ml_itens where id = any($1::text[]) and ml_user_id = any($2::bigint[])`, [alvo, ids]);
    if (!validos.length) return { erro: 'Nenhum dos anúncios escolhidos está nas suas lojas.' };
    for (const v of validos) await q(`insert into massa_cesto(usuario_id, ml_user_id, item_id) values($1,$2,$3) on conflict (usuario_id, item_id) do nothing`, [u.uid, v.ml_user_id, v.id]);
    const [t] = await q(`select count(*)::int total from massa_cesto where usuario_id=$1`, [u.uid]);
    return { ok: true, juntados: validos.length, fora: alvo.length - validos.length, total: t.total };
  },
  async 'GET /api/massa/fila'(u) {
    // etapa 3: o que saiu do cesto e está esperando o Mercado Livre
    const ids = await idsNivel(u, 3);
    if (!ids.length) return { itens: [] };
    const itens = await q(`select j.id::text id, j.criado_em, j.referencia item, j.tipo, j.corpo depois, j.antes, j.status, j.tentativas, j.tentar_apos, j.lote::text lote,
        (select titulo from ml_itens i where i.id=j.referencia) titulo, (select sku from ml_itens i where i.id=j.referencia) sku
      from ml_jobs j where j.tipo like 'massa_%' and j.status in ('pendente','executando','bloqueado') and j.ml_user_id = any($1::bigint[])
      order by j.id limit 1000`, [ids]);
    const [c] = await q(`select count(*)::int total from ml_jobs where tipo like 'massa_%' and status in ('pendente','executando','bloqueado') and ml_user_id = any($1::bigint[])`, [ids]);
    return { itens, total: c.total, escrita: (await cfg('fila_escrita_ativa')) === 'sim' };
  },
  async 'GET /api/massa/lotes'(u) {
    // histórico da edição em massa: um lote por envio, com o que o ML respondeu em cada item
    const ids = await idsNivel(u, 3);
    if (!ids.length) return [];
    return q(`select l.id::text id, l.criado_em, l.acao, l.parametros, l.itens, l.desfaz_lote::text desfaz_lote, l.desfeito_em,
        coalesce(us.nome, us.email, 'portal') quem,
        count(j.id) filter (where j.status='ok')::int ok,
        count(j.id) filter (where j.status='erro')::int erro,
        count(j.id) filter (where j.status in ('pendente','executando'))::int fila,
        count(j.id) filter (where j.status='bloqueado')::int bloqueado
      from ml_lotes l left join ml_jobs j on j.lote=l.id left join usuarios us on us.id=l.usuario_id
      where l.ml_user_id = any($1::bigint[]) group by l.id, us.nome, us.email order by l.criado_em desc limit 200`, [ids]);
  },
  async 'GET /api/massa/lote'(u, url) {
    // os itens de um lote, com antes e depois, para conferir e para o desfazer
    const ids = await idsNivel(u, 3);
    const id = String(url.searchParams.get('id') || '');
    if (!ids.length || !/^\d{1,18}$/.test(id)) return { erro: 'Lote inválido.' };
    const [l] = await q(`select id::text id, acao, parametros, desfeito_em, desfaz_lote::text desfaz_lote from ml_lotes where id=$1::bigint and ml_user_id = any($2::bigint[])`, [id, ids]);
    if (!l) return { erro: 'Lote não encontrado.' };
    const itens = await q(`select j.referencia id, j.corpo depois, j.antes, j.status, j.http_status, j.concluido_em, left(coalesce(j.resposta,''), 300) resposta,
        (select titulo from ml_itens i where i.id=j.referencia) titulo, (select sku from ml_itens i where i.id=j.referencia) sku
      from ml_jobs j where j.lote=$1::bigint order by j.id limit 2000`, [id]);
    return { ...l, itens };
  },
  async 'POST /api/massa/desfazer'(u, url, req) {
    // devolve cada anúncio ao valor que tinha antes do lote. Só o que o ML aceitou precisa voltar;
    // o que ainda está na fila é cancelado, porque desfazer algo que nem saiu seria mandar duas vezes.
    const b = await req.json().catch(() => ({}));
    const ids = await idsNivel(u, 3);
    const id = String(b.lote || '');
    if (!ids.length || !/^\d{1,18}$/.test(id)) return { erro: 'Lote inválido.' };
    const [l] = await q(`select id::text id, acao, ml_user_id::text ml_user_id, desfeito_em, desfaz_lote::text desfaz_lote from ml_lotes where id=$1::bigint and ml_user_id = any($2::bigint[])`, [id, ids]);
    if (!l) return { erro: 'Lote não encontrado.' };
    if (l.desfeito_em) return { erro: 'Este lote já foi desfeito.' };
    const jobs = await q(`select referencia, corpo, antes, status, ml_user_id::text ml_user_id from ml_jobs where lote=$1::bigint`, [id]);
    const voltar = jobs.filter((j) => j.status === 'ok' && j.antes);
    const cancelar = jobs.filter((j) => ['pendente', 'bloqueado'].includes(j.status));
    if (!voltar.length && !cancelar.length) return { erro: 'Não há o que desfazer neste lote: nada foi aceito pelo Mercado Livre e nada está na fila.' };
    if (cancelar.length) await q(`update ml_jobs set status='cancelado', resposta='cancelado pelo desfazer do lote ' || $1 where lote=$2::bigint and status in ('pendente','bloqueado')`, [id, id]);
    let lote = null;
    if (voltar.length) {
      lote = await novoLote(u, 'desfazer', { lote: id, acao: l.acao }, voltar.length, Number(l.ml_user_id));
      for (const j of voltar) await q(`insert into ml_jobs(tipo, referencia, metodo, caminho, corpo, antes, lote, status, ml_user_id, usuario_id) values('massa_desfazer', $1, 'PUT', '/items/' || $1, $2::jsonb, $3::jsonb, $4::bigint, 'pendente', $5, $6)`,
        [j.referencia, JSON.stringify(j.antes), JSON.stringify(j.corpo), lote, Number(j.ml_user_id), u.uid]);
      await q(`update ml_lotes set desfaz_lote=$1::bigint where id=$2::bigint`, [id, lote]);
    }
    await q(`update ml_lotes set desfeito_em=now(), desfeito_por=$1 where id=$2::bigint`, [u.uid, id]);
    return { ok: true, lote, voltando: voltar.length, cancelados: cancelar.length,
      aviso: (await cfg('fila_escrita_ativa')) === 'sim' ? 'Na fila para voltar ao valor anterior.' : 'Na fila, mas a trava de escrita está desligada: nada muda no ML até liberar no Admin.' };
  },
  async 'GET /api/rascunhos'(u) {
    const donos = await donosDo(u.uid, 3);
    return q(`select id::text id, sku, titulo, preco, grupo, capa, situacao, job_id::text job_id, (select status from ml_jobs j where j.id=r.job_id) job_status, (select left(j.resposta, 300) from ml_jobs j where j.id=r.job_id and j.status='erro') job_erro,
        (corpo->>'available_quantity')::int estoque, corpo->>'listing_type_id' tipo, jsonb_array_length(coalesce(corpo->'pictures','[]'::jsonb)) fotos, corpo->'pictures'->0->>'source' capa_url,
        length(coalesce(corpo->'description'->>'plain_text','')) descricao_tam, (corpo->'shipping'->>'free_shipping')::boolean frete_gratis,
        (select a->>'value_name' from jsonb_array_elements(corpo->'attributes') a where a->>'id'='BRAND') marca,
        (select a->>'value_name' from jsonb_array_elements(corpo->'attributes') a where a->>'id'='PART_NUMBER') part_number,
        dados->>'loja' loja, (select coalesce(l.apelido, l.ml_user_id::text) from lojas l where l.ml_user_id::text = r.dados->>'loja') loja_nome,
        case when dados ? 'clone' then jsonb_array_length(coalesce(dados->'clone'->'compat','[]'::jsonb)) end clone_veiculos
        from rascunhos r where dono_id = any($1::bigint[]) order by r.id desc limit 20000`, [donos]);
  },
  async 'POST /api/rascunhos/importar'(u, url, req) {
    // linhas lidas no navegador da planilha de carga do ML (mesmo arquivo do upload em massa); o corpo do anúncio é montado aqui
    const b = await req.json().catch(() => ({}));
    const donos = await donosDo(u.uid, 5);
    if (!donos.length) return { erro: 'Só dono/sócio importa cadastro.' };
    const linhas = Array.isArray(b.linhas) ? b.linhas.slice(0, 2000) : [];
    if (!linhas.length) return { erro: 'Nenhuma linha válida na planilha.' };
    const cat = /^MLB\d{3,9}$/.test(String(b.categoria || '')) ? b.categoria : 'MLB191717';
    let n = 0; const erros = [];
    const alvo = await alvoRascunho();
    for (const l of linhas) {
      const m = montarCorpoAnuncio(l, cat);
      if (m.erro) { erros.push(m.erro); continue; }
      const { sku, titulo, preco, fotos, corpo } = m;
      await q(`insert into rascunhos(dono_id, sku, titulo, preco, grupo, capa, situacao, dados, corpo) values($1,$2,$3,$4,$5,$6,'rascunho',$7::jsonb,$8::jsonb)
          on conflict ${alvo} do update set titulo=excluded.titulo, preco=excluded.preco, grupo=excluded.grupo, capa=excluded.capa, dados=excluded.dados, corpo=excluded.corpo, situacao=case when rascunhos.job_id is null then 'rascunho' else rascunhos.situacao end`,
        [donos[0], sku, titulo, preco, String(b.arquivo || 'planilha').slice(0, 80), sku, JSON.stringify({ fotos: fotos.length, frete: l.frete || null }), JSON.stringify(corpo)]);
      n++;
    }
    return { ok: true, importados: n, erros: erros.slice(0, 50) };
  },
  // cadastro de um anúncio pelo formulário "+ Novo anúncio" (tela Anúncios): vira rascunho, igual ao que a importação cria.
  // Nada é enviado ao Mercado Livre aqui: o envio continua sendo o botão "Enviar selecionados" em Cadastro via API, sob as travas.
  async 'POST /api/rascunhos/novo'(u, url, req) {
    const b = await req.json().catch(() => ({}));
    const donos = await donosDo(u.uid, 5);
    if (!donos.length) return { erro: 'Só dono/sócio cadastra anúncio.' };
    const cat = /^MLB\d{3,9}$/.test(String(b.categoria || '')) ? b.categoria : 'MLB191717';
    const m = montarCorpoAnuncio(b, cat);
    if (m.erro) return { erro: m.erro };
    const { sku, titulo, preco, fotos, corpo } = m;
    // O SKU é o que distingue um anúncio do outro (produto + veículo + fase). Se já existe anúncio no ar com ele,
    // isto é edição, não criação: recusa aqui para não nascer duplicata, mesmo que a tela não tenha barrado.
    const ids = await idsNivel(u, 5);
    const [noAr] = await q(`select id, titulo from ml_itens where ml_user_id = any($1::bigint[]) and lower(sku)=lower($2) and status in ('active','paused','under_review') limit 1`, [ids, sku]);
    if (noAr) return { erro: `O SKU ${sku} já é do anúncio ${noAr.id}. Para mudar o que está no ar, use o botão Editar na linha dele; para um anúncio novo, mude o complemento do SKU (veículo e fase).` };
    const [ja] = await q(`select job_id::text job_id from rascunhos where dono_id = any($1::bigint[]) and sku=$2 and dados->>'loja' is null`, [donos, sku]);
    if (ja && ja.job_id) return { erro: `Já existe rascunho enviado para o SKU ${sku}. Para refazer, apague o rascunho antigo em Cadastro via API.` };
    const [r] = await q(`insert into rascunhos(dono_id, sku, titulo, preco, grupo, capa, situacao, dados, corpo) values($1,$2,$3,$4,'formulário',$5,'rascunho',$6::jsonb,$7::jsonb)
        on conflict ${await alvoRascunho()} do update set titulo=excluded.titulo, preco=excluded.preco, grupo=excluded.grupo, capa=excluded.capa, dados=excluded.dados, corpo=excluded.corpo, situacao='rascunho'
        returning id::text id`,
      [donos[0], sku, titulo, preco, sku, JSON.stringify({ fotos: fotos.length, frete: b.frete || null }), JSON.stringify(corpo)]);
    return { ok: true, id: r.id, sku, aviso: `Rascunho do SKU ${sku} ${ja ? 'atualizado' : 'criado'}. Nada foi enviado ao Mercado Livre: o envio é em Cadastro via API, no botão "Enviar selecionados".` };
  },
  // Edição de um anúncio já criado: compara com o que o portal tem e enfileira só o que mudou — cada bloco é uma chamada.
  // Preço, estoque e pausar/ativar vão juntos num PUT /items. Fotos e descrição só entram se foram preenchidas (em branco = não mexe).
  // O título mora na família (modelo User Products): com o family_id já guardado é 1 chamada; sem ele o worker descobre a família.
  async 'POST /api/anuncios/editar'(u, url, req) {
    const b = await req.json().catch(() => ({}));
    const ids = await idsNivel(u, 5);
    const id = String(b.id || '');
    if (!/^MLB\d{6,14}$/.test(id)) return { erro: 'Anúncio inválido.' };
    const [i] = await q(`select id, ml_user_id, titulo, preco, estoque, status, vendidos, user_product_id, dados->>'family_id' family_id
        from ml_itens where id=$1 and ml_user_id = any($2::bigint[])`, [id, ids]);
    if (!i) return { erro: 'Anúncio não encontrado nesta conta.' };
    const jobs = [], mudou = [];
    const enfileirar = (tipo, metodo, caminho, corpo) => jobs.push([tipo, metodo, caminho, corpo]);

    // preço, estoque e situação: um PUT só
    const item = {};
    const preco = numQtd(b.preco);
    if (preco !== null && preco > 0 && Number(preco) !== Number(i.preco)) { item.price = preco; mudou.push(`preço ${i.preco} → ${preco}`); }
    const estoque = b.estoque === '' || b.estoque === undefined || b.estoque === null ? null : Math.floor(numQtd(b.estoque) ?? NaN);
    if (estoque !== null && Number.isFinite(estoque) && estoque >= 0 && estoque !== Number(i.estoque)) { item.available_quantity = estoque; mudou.push(`estoque ${i.estoque} → ${estoque}`); }
    if ((b.situacao === 'active' || b.situacao === 'paused') && b.situacao !== i.status) { item.status = b.situacao; mudou.push(i.status + ' → ' + (b.situacao === 'active' ? 'ativo' : 'pausado')); }
    if (Object.keys(item).length) enfileirar('editar_item', 'PUT', '/items/' + id, item);

    // fotos: em branco não mexe; a primeira da lista é a capa
    const fotos = String(b.fotos || '').split(/[,;\s]+/).filter((x) => /^https:\/\//.test(x)).slice(0, 12);
    if (fotos.length) { enfileirar('fotos', 'PUT', '/items/' + id, { pictures: fotos.map((source) => ({ source })) }); mudou.push(`${fotos.length} foto(s)`); }

    // descrição: em branco não mexe
    const desc = String(b.descricao || '').trim();
    if (desc) { enfileirar('descricao', 'POST', `/items/${id}/description?api_version=2`, { plain_text: desc.slice(0, 50000) }); mudou.push('descrição'); }

    // título: PUT na família. Sem family_id guardado, o worker descobre a família antes de gravar (2 chamadas).
    const titulo = String(b.titulo || '').trim().slice(0, 200);
    if (titulo && titulo !== String(i.titulo || '')) {
      // Regra do ML (documentação de sincronização de publicações): anúncio com venda não troca de título.
      // Travar aqui evita gastar as chamadas e receber a recusa depois, na fila.
      if (Number(i.vendidos) > 0) return { erro: `O Mercado Livre não permite trocar o título de anúncio que já teve venda (este tem ${i.vendidos}). Os outros campos podem ser alterados normalmente.` };
      if (i.family_id) enfileirar('titulo', 'PUT', '/user-products-families/' + i.family_id, { family_name: titulo });
      else if (i.user_product_id) enfileirar('titulo_familia', 'PUT', '/user-products/' + i.user_product_id, { family_name: titulo, user_product_id: i.user_product_id });
      else return { erro: 'Este anúncio não tem user product guardado, então o título não pode ser alterado por aqui. Sincronize o anúncio e tente de novo.' };
      mudou.push('título');
    }

    if (!jobs.length) return { erro: 'Nada mudou — nenhuma chamada foi feita ao Mercado Livre.' };
    for (const [tipo, metodo, caminho, corpo] of jobs) {
      await q(`insert into ml_jobs(tipo, referencia, metodo, caminho, corpo, status, ml_user_id, usuario_id)
          values($1,$2,$3,$4,$5::jsonb,'pendente',$6,$7)`, [tipo, id, metodo, caminho, JSON.stringify(corpo), i.ml_user_id, u.uid]);
    }
    const falta = await travasDesligadas([String(i.ml_user_id)]);
    return { ok: true, enfileirados: jobs.length, mudou,
      aviso: (falta ? 'Guardado na fila, mas nada é gravado no Mercado Livre agora: ' + falta + ' Depois de ligar, use "Tentar de novo" em Fila e histórico.' : 'Na fila: ')
        + (falta ? '' : `${jobs.length} alteração(ões) sendo gravadas — ${mudou.join(', ')}.`) };
  },
  async 'POST /api/rascunhos/apagar'(u, url, req) {
    const b = await req.json().catch(() => ({}));
    const donos = await donosDo(u.uid, 5);
    // apaga rascunho que ainda não foi enviado, ou cujo envio ficou bloqueado pela trava (cancelado junto) ou deu erro no ML (nada foi criado)
    // com enviados=true o dono pode tirar da lista o rascunho já criado no ML (o anúncio lá não é tocado)
    const sts = b.enviados ? ['bloqueado', 'erro', 'ok'] : ['bloqueado', 'erro'];
    const r = await q(`delete from rascunhos r where id = any($1::bigint[]) and dono_id = any($2::bigint[])
        and (job_id is null or exists (select 1 from ml_jobs j where j.id=r.job_id and j.status = any($3::text[]))) returning job_id`, [Array.isArray(b.ids) ? b.ids.slice(0, 2000) : [], donos, sts]);
    const jobs = r.map((x) => x.job_id).filter(Boolean);
    if (jobs.length) await q(`update ml_jobs set status='cancelado', resposta='rascunho apagado', concluido_em=now() where id = any($1::bigint[]) and status='bloqueado'`, ['{' + jobs.join(',') + '}']);
    return { ok: true, apagados: r.length };
  },
  async 'POST /api/rascunhos/enviar'(u, url, req) {
    const b = await req.json().catch(() => ({}));
    const donos = await donosDo(u.uid, 5);
    const loja = String(b.loja || '');
    if ((await nivelLoja(u.uid, loja)) < 5) return { erro: 'Só o dono/sócio da loja envia cadastro.' };
    const sel = Array.isArray(b.ids) ? b.ids.slice(0, 200) : [];
    const rs = await q(`select * from rascunhos where id = any($1::bigint[]) and dono_id = any($2::bigint[]) and job_id is null`, [sel, donos]);
    // escolha de quem envia: nasce pausado (padrão, 2 chamadas: cria e pausa) ou nasce ativo (1 chamada, fica no ar)
    const tipoCriar = b.situacao === 'ativo' ? 'criar_ativo' : 'criar_pausado';
    let n = 0, outraLoja = 0;
    for (const r of rs) {
      if (!r.corpo) continue;
      // rascunho clonado pertence à loja de destino do clone: não sobe em outra
      if (r.dados && r.dados.loja && String(r.dados.loja) !== loja) { outraLoja++; continue; }
      const [j] = await q(`insert into ml_jobs(tipo, referencia, metodo, caminho, corpo, status, ml_user_id, usuario_id) values($5,$1,'POST','/items',$2::jsonb,'pendente',$3,$4) returning id`, [r.sku, JSON.stringify(r.corpo), loja, u.uid, tipoCriar]);
      await q(`update rascunhos set job_id=$1, situacao='na fila' where id=$2`, [j.id, r.id]); n++;
    }
    const falta = await travasDesligadas([loja]);
    if (!n && outraLoja) return { erro: `Os ${outraLoja} rascunho(s) marcados foram clonados para outra loja. Escolha a loja certa ao lado do botão de enviar.` };
    return { ok: true, enviados: n, outra_loja: outraLoja, travado: !!falta, aviso: (outraLoja ? `${outraLoja} rascunho(s) ficaram de fora porque foram clonados para outra loja. ` : '') + (falta ? 'Guardado na fila, mas nada é criado no Mercado Livre agora: ' + falta + ' Depois de ligar, use "Tentar de novo" em Fila e histórico.'
      : tipoCriar === 'criar_ativo' ? 'Na fila: cada anúncio é criado e fica ATIVO no Mercado Livre.' : 'Na fila: cada anúncio é criado e pausado em seguida.') };
  },
  // infrações e qualidade: o que o portal deduz do anúncio + o que o próprio ML informa (moderação com motivo e correção, infrações, /performance)
  async 'GET /api/qualidade'(u) {
    const ids = await idsNivel(u, 3);
    const itens = await q(`select i.id, i.ml_user_id::text loja, i.titulo, i.status, i.sub_status, i.saude, i.estoque, i.vendidos, i.preco, i.permalink, i.thumb, i.categoria,
        (i.dados->>'fotos')::int fotos, i.dados->'tags' tags, length(i.titulo) tam_titulo,
        (select coalesce(json_agg(a->>'id'), '[]') from jsonb_array_elements(coalesce(i.dados->'attributes','[]'::jsonb)) a where a->>'v' is null) vazios,
        g.score::float score, g.nivel, g.pendencias, g.perf_em, g.perf_404, g.moderacao, g.mod_em,
        (select count(*)::int from ml_pedidos p, jsonb_array_elements(p.itens) x where p.ml_user_id=i.ml_user_id and x->>'id'=i.id and p.criado > now() - interval '90 days' and p.status <> 'cancelled') vendas90,
        (select json_agg(json_build_object('id', f.id, 'criado', f.criado, 'grupo', f.grupo, 'motivo', f.motivo, 'correcao', f.correcao) order by f.criado desc) from ml_infracoes f where f.item_id=i.id and f.criado > now() - interval '90 days') infracoes
        from ml_itens i left join ml_itens_qualidade g on g.item_id=i.id
        where i.ml_user_id = any($1::bigint[]) and (i.status in ('under_review','inactive') or coalesce(i.sub_status,'')<>'' or i.saude < 0.75 or g.score < 70 or jsonb_array_length(coalesce(g.pendencias,'[]'::jsonb)) > 0
          or exists (select 1 from ml_infracoes f where f.item_id=i.id and f.criado > now() - interval '90 days')
          or (i.dados->'tags') ?| array['poor_quality_thumbnail','poor_quality_picture','incomplete_technical_specs','moderation_penalty','unknown_quality_picture','incomplete_compatibilities','pending_compatibilities']
          or coalesce((i.dados->>'fotos')::int,0) < 2)
        order by (i.status='under_review') desc, vendas90 desc, i.vendidos desc nulls last limit 1500`, [ids]);
    const [res] = await q(`select (select count(*)::int from ml_itens where ml_user_id = any($1::bigint[]) and status='active') ativos,
        (select count(*)::int from ml_itens i join ml_itens_qualidade g on g.item_id=i.id where i.ml_user_id = any($1::bigint[]) and g.score is not null) com_score,
        (select max(perf_em) from ml_itens_qualidade where ml_user_id = any($1::bigint[])) perf_em,
        (select max(sincronizado_em) from ml_infracoes where ml_user_id = any($1::bigint[])) infr_em`, [ids]);
    return { itens, resumo: res, sincroniza: await lojasSyncPortal() };
  },
  // pede ao ML agora a qualidade e o motivo da moderação de um anúncio (GET pela fila)
  async 'POST /api/qualidade/atualizar'(u, url, req) {
    const b = await req.json().catch(() => ({}));
    const item = String(b.item || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    const ids = await idsNivel(u, 3);
    const [i] = await q('select id, ml_user_id::text loja, status from ml_itens where id=$1 and ml_user_id = any($2::bigint[])', [item, ids]);
    if (!i) return { erro: 'Anúncio não encontrado nas suas lojas.' };
    if (!(await lojasSyncPortal()).includes(i.loja)) return { erro: 'Esta loja ainda não está liberada para sincronizar com o ML.' };
    const ins = async (tipo, cam) => q(`insert into ml_jobs(tipo, metodo, caminho, ml_user_id, referencia, status, usuario_id) select $1,'GET',$2,$3,$4,'pendente',$5
        where not exists (select 1 from ml_jobs where caminho=$2 and ml_user_id=$3 and status in ('pendente','executando'))`, [tipo, cam, i.loja, i.id, u.uid]);
    await ins('sync_performance', '/item/' + i.id + '/performance');
    await ins('sync_moderacao', '/moderations/last_moderation/' + i.id + '-ITM');
    return { ok: true, aviso: 'Pedido na fila. Em cerca de 1 minuto, atualize a tela.' };
  },

  // ---------- consultas pontuais ao ML (GET pela fila, prioridade) ----------
  async 'POST /api/consulta'(u, url, req) {
    const b = await req.json().catch(() => ({}));
    let loja = String(b.loja || (u.loja?.length === 1 ? u.loja[0] : '') || '');
    // o catálogo de veículos é o mesmo para todos: usa qualquer loja liberada da pessoa
    if (/^veic_/.test(String(b.tipo)) && !(await lojasConsultaPortal()).includes(loja)) {
      const sy = await lojasConsultaPortal();
      const [x] = await q(`select ml_user_id::text id from acessos where usuario_id=$1 and ml_user_id::text = any($2::text[]) limit 1`, [u.uid, '{' + sy.join(',') + '}']);
      if (x) loja = x.id;
    }
    if ((await nivelLoja(u.uid, loja)) < 1) return { erro: 'Escolha uma loja sua no topo.' };
    if (!(await lojasConsultaPortal()).includes(loja)) return { erro: 'Esta loja não está liberada para consultas. Ligue a consulta manual ou a sincronização dela no Admin.' };
    const item = String(b.item || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    // visitas (só leitura): da loja numa janela de dias, e de 1 anúncio por chamada (limite do Mercado Livre)
    const lote = (Array.isArray(b.itens) ? b.itens : []).map((x) => String(x).toUpperCase()).filter((x) => /^MLB\d{6,14}$/.test(x)).slice(0, 1);
    const caminhos = {
      visitas_loja: () => [7, 30].includes(Number(b.dias)) && `/users/${loja}/items_visits/time_window?last=${Number(b.dias)}&unit=day`,
      // O Mercado Livre aceita 1 item por chamada nos dois caminhos de visitas; as da tabela são as dos últimos 30 dias.
      visitas_lote: () => lote.length > 0 && `/items/visits?ids=${lote.join(',')}&${janelaVisitas()}`,
      item: () => /^MLB\d{6,14}$/.test(item) && `/items/${item}?include_attributes=all`,
      visitas: () => /^MLB\d{6,14}$/.test(item) && `/items/visits?ids=${item}&${janelaVisitas()}`,
      compat: () => /^MLB\d{6,14}$/.test(item) && `/items/${item}/compatibilities`,
      descricao: () => /^MLB\d{6,14}$/.test(item) && `/items/${item}/description`,
      // vídeos (Clips) do anúncio. A API de Clips só está documentada no devsite do Global Selling, para item CBT
      // (POST/GET/DELETE em /marketplace/items/{cbt_item_id}/clips). Nenhum exemplo da doc usa item MLB, então os dois
      // caminhos abaixo são leitura para descobrir se existe para vendedor local: 404 = não existe; 200/403 = existe e é permissão.
      clips: () => /^MLB\d{6,14}$/.test(item) && `/items/${item}/clips`,
      clips_marketplace: () => /^MLB\d{6,14}$/.test(item) && `/marketplace/items/${item}/clips`,
      // desempate do 403 do clips_marketplace: este caminho é documentado, de leitura, e recebe user_id em vez de item CBT.
      // Mesmo 403 ("At least one policy returned UNAUTHORIZED") = o portão é o namespace /marketplace inteiro.
      // 200 ou 404 = o namespace responde e o 403 do Clips é do próprio recurso.
      marketplace_usuario: () => `/marketplace/users/${loja}`,
      promocoes: () => `/seller-promotions/users/${loja}?app_version=v2`,
      mercado: () => { const t = String(b.termo || '').trim().slice(0, 80); return t.length >= 3 && `/sites/MLB/search?q=${encodeURIComponent(t)}&limit=50`; },
      reputacao: () => `/users/${loja}`,
      reclamacao: () => /^\d{5,20}$/.test(String(b.claim)) && `/post-purchase/v1/claims/${b.claim}`,
      reclamacao_msgs: () => /^\d{5,20}$/.test(String(b.claim)) && `/post-purchase/v1/claims/${b.claim}/messages`,
      reclamacao_hist: () => /^\d{5,20}$/.test(String(b.claim)) && `/post-purchase/v1/claims/${b.claim}/status_history`,
    };
    // catálogo de veículos do ML (POST que só consulta): marcas, modelos, anos e versões; guardado 30 dias
    const idv = (x) => (/^\d{1,12}$/.test(String(x || '')) ? String(x) : null);
    const DOM = 'MLB-CARS_AND_VANS';
    const veic = {
      veic_marcas: () => ({ cam: `/catalog_domains/${DOM}/attributes/BRAND/top_values`, corpo: {} }),
      veic_modelos: () => idv(b.marca) && { cam: `/catalog_domains/${DOM}/attributes/MODEL/top_values`, corpo: { known_attributes: [{ id: 'BRAND', value_id: idv(b.marca) }] } },
      veic_anos: () => idv(b.marca) && idv(b.modelo) && { cam: `/catalog_domains/${DOM}/attributes/VEHICLE_YEAR/top_values`, corpo: { known_attributes: [{ id: 'BRAND', value_id: idv(b.marca) }, { id: 'MODEL', value_id: idv(b.modelo) }] } },
      veic_busca: () => idv(b.marca) && idv(b.modelo) && { cam: '/catalog_compatibilities/products_search/chunks', corpo: { domain_id: DOM, site_id: 'MLB', limit: 50, offset: Math.max(0, Math.min(5000, Number(b.offset) || 0)),
        known_attributes: [{ id: 'BRAND', value_ids: [idv(b.marca)] }, { id: 'MODEL', value_ids: [idv(b.modelo)] }, ...((b.anos || []).map(idv).filter(Boolean).length ? [{ id: 'VEHICLE_YEAR', value_ids: (b.anos || []).map(idv).filter(Boolean).slice(0, 40) }] : [])],
        sort: { attribute_id: 'VEHICLE_YEAR', order: 'desc' } } },
    };
    if (veic[b.tipo]) {
      const v = veic[b.tipo](); if (!v) return { erro: 'Escolha a marca e o modelo.' };
      const chave = 'veic:' + v.cam + ':' + JSON.stringify(v.corpo);
      const [c] = await q(`select dados from cache_ml where chave=$1 and em > now() - interval '30 days'`, [chave]);
      if (c) return { pronto: true, dados: c.dados, cache: true };
      const [j] = await q(`insert into ml_jobs(tipo, referencia, metodo, caminho, corpo, status, ml_user_id, usuario_id) values('consulta',$1,'POST',$2,$3::jsonb,'pendente',$4,$5) returning id`, [chave.slice(0, 900), v.cam, JSON.stringify(v.corpo), loja, u.uid]);
      return { job: j.id };
    }
    // auditoria de descrições (só leitura): enfileira a leitura da descrição de até 100 anúncios; o resultado é gravado no Raio-X de cada um
    if (b.tipo === 'descricao_fila') {
      const ids = [...new Set((Array.isArray(b.itens) ? b.itens : []).map((x) => String(x).toUpperCase()).filter((x) => /^MLB\d{6,14}$/.test(x)))].slice(0, 100);
      if (!ids.length) return { erro: 'Nenhum anúncio para consultar.' };
      let n = 0;
      for (const id of ids) {
        const r = await q(`insert into ml_jobs(tipo, referencia, metodo, caminho, status, ml_user_id, usuario_id)
          select 'consulta','descricao','GET',$1,'pendente',$2,$3 where exists (select 1 from ml_itens where id=$4 and ml_user_id=$2::bigint)
          and not exists (select 1 from ml_jobs where caminho=$1 and ml_user_id=$2::bigint and status in ('pendente','executando')) returning id`, ['/items/' + id + '/description', loja, u.uid, id]);
        n += r.length;
      }
      return { ok: true, enfileirados: n };
    }
    const f = caminhos[b.tipo];
    const cam = f && f();
    if (!cam) return { erro: 'Consulta inválida.' };
    const [j] = await q(`insert into ml_jobs(tipo, referencia, metodo, caminho, status, ml_user_id, usuario_id) values('consulta',$1,'GET',$2,'pendente',$3,$4) returning id`, [b.tipo, cam, loja, u.uid]);
    return { job: j.id };
  },
  async 'GET /api/consulta'(u, url) {
    const ids = await idsNivel(u, 1);
    const [j] = await q(`select status, http_status, resposta, referencia from ml_jobs where id=$1::bigint and tipo='consulta' and ml_user_id = any($2::bigint[]) and usuario_id=$3`, [url.searchParams.get('id'), ids, u.uid]);
    if (!j) return { erro: 'Consulta não encontrada.' };
    if (j.status === 'pendente' || j.status === 'executando') return { pronto: false };
    let dados = null; try { dados = JSON.parse(j.resposta); } catch {}
    if (dados && j.http_status === 200 && String(j.referencia || '').startsWith('veic:')) await q(`insert into cache_ml (chave, dados, em) values ($1,$2,now()) on conflict (chave) do update set dados=excluded.dados, em=now()`, [j.referencia, JSON.stringify(dados)]);
    return { pronto: true, http: j.http_status, dados };
  },
  // compatibilidade: lista dos anúncios com a situação e aplicação em massa (grava pela fila, respeitando a trava de escrita)
  async 'GET /api/compat'(u) {
    const ids = await idsNivel(u, 1);
    return q(`select i.id, i.ml_user_id::text loja, i.titulo, i.sku, i.status, i.vendidos, i.permalink, i.categoria,
        coalesce(i.dados->'attributes' @> '[{"id":"HAS_COMPATIBILITIES","v":"Sim"}]', false) compat,
        coalesce(i.dados->'tags' ? 'incomplete_compatibilities', false) incompleta, coalesce(i.dados->'tags' ? 'pending_compatibilities', false) sugestoes,
        coalesce(i.dados->'tags' ? 'incomplete_position_compatibilities', false) posicao,
        (select max(j.concluido_em) from ml_jobs j where j.tipo='compat_aplicar' and j.referencia = i.id and j.status='ok') aplicado_em
        from ml_itens i where i.ml_user_id = any($1::bigint[]) order by incompleta desc, sugestoes desc, compat, i.vendidos desc nulls last, i.titulo limit 5000`, [ids]);
  },
  // exclusão em massa de anúncios no ML, uma loja por vez: encerra (status closed) e depois apaga (deleted true), como manda a documentação.
  // Só admin que é dono da loja. "simular" só conta. Cada chamada registra o que a fila já fez e pede o próximo lote; não repete o que deu erro por 6 horas.
  async 'POST /api/anuncios/excluir-lote'(u, url, req) {
    if (!(await ehAdmin(u.uid))) return { erro: 'só admin' };
    const b = await req.json().catch(() => ({}));
    const loja = String(b.loja || '').replace(/\D/g, '');
    const [lj] = await q(`select l.ml_user_id::text id, coalesce(l.apelido, l.ml_user_id::text) apelido from lojas l join acessos a on a.ml_user_id=l.ml_user_id
        where l.ml_user_id::text=$1 and a.usuario_id=$2 and a.papel='dono' and l.desconectada_em is null`, [loja, u.uid]);
    if (!lj) return { erro: 'Escolha uma loja da qual você é dono.' };
    const ids = Array.isArray(b.ids) && b.ids.length ? [...new Set(b.ids.map((x) => String(x).toUpperCase()).filter((x) => /^MLB\d{6,14}$/.test(x)))].slice(0, 5000) : null;
    // só os encerrados: alvo seguro para limpar lote antigo sem precisar colar centenas de códigos
    const soEnc = b.so_encerrados === true;
    if (!ids && !soEnc && b.todos !== true) return { erro: 'Informe os códigos dos anúncios, marque só os encerrados ou marque todos.' };
    const alvo = ids ? '{' + ids.join(',') + '}' : null;
    const filtro = soEnc ? ` and i.status='closed'` : '';
    const conta = async () => (await q(`select count(*)::int n, count(*) filter (where status='closed')::int enc from ml_itens i where ml_user_id=$1 and ($2::text[] is null or id = any($2::text[]))${soEnc ? ` and status='closed'` : ''}`, [lj.id, alvo]))[0];
    if (b.simular) { const c = await conta(); return { ok: true, simulado: true, loja: lj.apelido, restantes: c.n }; }
    if (String(b.confirma || '') !== lj.apelido) return { erro: 'Confirmação da loja não confere.' };
    const trava = await travasDesligadas([lj.id]);
    if (trava) return { erro: 'Nada foi enviado: ' + trava };
    // registra no portal o que a fila já concluiu
    const apag = await q(`delete from ml_itens i using ml_jobs j where i.ml_user_id=$1 and j.tipo='excluir_apagar' and j.referencia=i.id and j.ml_user_id=i.ml_user_id and j.status='ok' returning i.id`, [lj.id]);
    await q(`update ml_itens i set status='closed' from ml_jobs j where i.ml_user_id=$1 and j.tipo='excluir_fechar' and j.referencia=i.id and j.ml_user_id=i.ml_user_id and j.status='ok' and i.status<>'closed'`, [lj.id]);
    const semJob = (tipo) => `not exists (select 1 from ml_jobs j where j.tipo='${tipo}' and j.referencia=i.id and j.ml_user_id=i.ml_user_id and (j.status in ('pendente','executando','ok') or (j.status in ('erro','bloqueado') and j.criado_em > now() - interval '6 hours')))`;
    const f1 = await q(`insert into ml_jobs(tipo, referencia, metodo, caminho, corpo, status, ml_user_id, usuario_id)
        select 'excluir_fechar', i.id, 'PUT', '/items/' || i.id, '{"status":"closed"}'::jsonb, 'pendente', i.ml_user_id, $3 from ml_itens i
        where i.ml_user_id=$1 and ($2::text[] is null or i.id = any($2::text[]))${filtro} and i.status<>'closed' and ${semJob('excluir_fechar')} order by i.id limit 150 returning referencia`, [lj.id, alvo, u.uid]);
    const f2 = await q(`insert into ml_jobs(tipo, referencia, metodo, caminho, corpo, status, ml_user_id, usuario_id)
        select 'excluir_apagar', i.id, 'PUT', '/items/' || i.id, '{"deleted":"true"}'::jsonb, 'pendente', i.ml_user_id, $3 from ml_itens i
        where i.ml_user_id=$1 and ($2::text[] is null or i.id = any($2::text[]))${filtro} and i.status='closed' and ${semJob('excluir_apagar')} order by i.id limit 150 returning referencia`, [lj.id, alvo, u.uid]);
    const c = await conta();
    const [fl] = await q(`select count(*) filter (where status in ('pendente','executando'))::int na_fila,
        count(distinct referencia) filter (where status in ('erro','bloqueado') and criado_em > now() - interval '6 hours')::int falhas,
        count(distinct referencia) filter (where tipo='excluir_apagar' and status='ok')::int apagados
        from ml_jobs where ml_user_id=$1 and tipo in ('excluir_fechar','excluir_apagar')`, [lj.id]);
    return { ok: true, loja: lj.apelido, restantes: c.n, encerrados: c.enc, apagados_agora: apag.length, apagados: fl.apagados, novos: f1.length + f2.length, na_fila: fl.na_fila, falhas: fl.falhas };
  },
  // catálogo de veículos do ML em massa (dicionário de compatibilidade): guarda o que a fila já trouxe e pede o que falta, sem repetir consulta
  async 'POST /api/veiculos/carga'(u, url, req) {
    if (!(await ehAdmin(u.uid))) return { erro: 'só admin' };
    const b = await req.json().catch(() => ({}));
    const idv = (x) => (/^\d{1,12}$/.test(String(x || '')) ? String(x) : null);
    const DOM = 'MLB-CARS_AND_VANS';
    const cons = await lojasConsultaPortal();
    const [lj] = await q(`select ml_user_id::text id from acessos where usuario_id=$1 and ml_user_id::text = any($2::text[]) limit 1`, [u.uid, '{' + cons.join(',') + '}']);
    if (!lj) return { erro: 'Nenhuma loja sua está liberada para consultas. Ligue a consulta manual no Admin.' };
    await q(`insert into cache_ml (chave, dados, em) select distinct on (j.referencia) j.referencia, j.resposta::jsonb, now() from ml_jobs j
      where j.tipo='consulta' and j.status='ok' and j.http_status=200 and j.referencia like 'veic:%' and j.criado_em > now() - interval '3 days' and left(j.resposta,1) in ('{','[') and length(j.resposta) < 200000
        and not exists (select 1 from cache_ml c where c.chave=j.referencia and c.em >= j.concluido_em)
      order by j.referencia, j.id desc on conflict (chave) do update set dados=excluded.dados, em=now()`);
    let novos = 0, falhas = 0;
    const LIM = 60;
    // uma leitura só do que já está guardado e do que já está na fila, para não consultar o banco a cada página
    const guard = new Map((await q(`select chave, case when jsonb_typeof(dados)='array' then jsonb_array_length(dados) else coalesce((dados->>'total')::int, jsonb_array_length(dados->'results')) end n from cache_ml where chave like 'veic:%' and em > now() - interval '30 days'`)).map((x) => [x.chave, Number(x.n) || 0]));
    const fila = new Map((await q(`select distinct on (referencia) referencia, status from ml_jobs where tipo='consulta' and referencia like 'veic:%' and (status in ('pendente','executando') or (status in ('erro','bloqueado') and criado_em > now() - interval '6 hours')) order by referencia, id desc`)).map((x) => [x.referencia, x.status]));
    // a fila guarda no máximo 200 mil caracteres por resposta: página que passou disso chegou cortada e não serve
    const cortadas = new Set((await q(`select distinct referencia from ml_jobs where tipo='consulta' and status='ok' and referencia like 'veic:%' and length(resposta) >= 200000 and criado_em > now() - interval '30 days'`)).map((x) => x.referencia));
    // devolve a quantidade guardada (modelos da marca ou total de versões) ou null se ainda não chegou
    const pedir = async (cam, corpo) => {
      const chave = 'veic:' + cam + ':' + JSON.stringify(corpo);
      if (guard.has(chave)) return guard.get(chave);
      if (cortadas.has(chave)) { falhas++; return null; }
      const st = fila.get(chave);
      if (st) { if (st === 'erro' || st === 'bloqueado') falhas++; return null; }
      if (novos < LIM) { await q(`insert into ml_jobs(tipo, referencia, metodo, caminho, corpo, status, ml_user_id, usuario_id) values('consulta',$1,'POST',$2,$3::jsonb,'pendente',$4,$5)`, [chave, cam, JSON.stringify(corpo), lj.id, u.uid]); novos++; fila.set(chave, 'pendente'); }
      return null;
    };
    const marcas = [];
    for (const m of [...new Set((b.marcas || []).map(idv).filter(Boolean))].slice(0, 150)) {
      const d = await pedir(`/catalog_domains/${DOM}/attributes/MODEL/top_values`, { known_attributes: [{ id: 'BRAND', value_id: m }] });
      marcas.push({ marca: m, modelos: d });
    }
    const modelos = [];
    const vistos = new Set();
    for (const x of (b.modelos || []).slice(0, 400)) {
      const ma = idv(x.marca), mo = idv(x.modelo); if (!ma || !mo || vistos.has(ma + ';' + mo)) continue; vistos.add(ma + ';' + mo);
      // o ML ignora limit/offset no corpo desta busca e pagina pela query string; a primeira página (sem query) já guardada continua valendo
      const CH = '/catalog_compatibilities/products_search/chunks';
      const filtro = { known_attributes: [{ id: 'BRAND', value_ids: [ma] }, { id: 'MODEL', value_ids: [mo] }], sort: { attribute_id: 'VEHICLE_YEAR', order: 'desc' } };
      const req1 = (off, lim) => (off === 0 && lim === 50 ? [CH, { domain_id: DOM, site_id: 'MLB', limit: 50, offset: 0, ...filtro }] : [`${CH}?limit=${lim}&offset=${off}`, { domain_id: DOM, site_id: 'MLB', ...filtro }]);
      // faixa de 50 versões a partir de "off": inteira, ou em duas metades de 25 quando a inteira chegou cortada
      const pagina = async (off) => {
        const [c, k] = req1(off, 50);
        if (!cortadas.has('veic:' + c + ':' + JSON.stringify(k))) return pedir(c, k);
        const m1 = await pedir(...req1(off, 25)), m2 = await pedir(...req1(off + 25, 25));
        return m1 != null && m2 != null ? m1 : null;
      };
      const d0 = await pagina(0);
      if (d0 == null) { modelos.push({ marca: ma, modelo: mo, total: null, paginas: null, prontas: 0 }); continue; }
      const total = Math.min(5000, d0), paginas = Math.max(1, Math.ceil(total / 50));
      let prontas = 1;
      for (let k = 1; k < paginas; k++) if ((await pagina(k * 50)) != null) prontas++;
      modelos.push({ marca: ma, modelo: mo, total, paginas, prontas });
    }
    const [f] = await q(`select count(*)::int n from ml_jobs where tipo='consulta' and referencia like 'veic:%' and status in ('pendente','executando')`);
    return { ok: true, marcas, modelos, novos, falhas, na_fila: f.n };
  },
  async 'POST /api/compat/aplicar'(u, url, req) {
    const b = await req.json().catch(() => ({}));
    const itens = [...new Set((b.itens || []).map((x) => String(x).toUpperCase()).filter((x) => /^MLB\d{6,14}$/.test(x)))].slice(0, 500);
    const prods = [...new Set((b.produtos || []).map((x) => String(x).toUpperCase()).filter((x) => /^MLB\d{4,14}$/.test(x)))];
    if (!itens.length) return { erro: 'Escolha os anúncios.' };
    if (!prods.length) return { erro: 'Escolha os veículos.' };
    const nota = String(b.nota || '').trim().slice(0, 500);
    const ids = await idsNivel(u, 3);
    const meus = await q(`select id, ml_user_id::text loja, user_product_id up, categoria from ml_itens where id = any($1::text[]) and ml_user_id = any($2::bigint[])`, [itens, ids]);
    if (meus.length !== itens.length) return { erro: 'Algum anúncio não é de uma loja que você gerencia.' };
    const travadas = await q(`select coalesce(apelido, ml_user_id::text) n from lojas where ml_user_id = any($1::bigint[]) and not coalesce(escrita_ativa,false)`, ['{' + [...new Set(meus.map((x) => x.loja))].join(',') + '}']);
    if ((await cfg('fila_escrita_ativa')) !== 'sim' || travadas.length) return { erro: 'A gravação no Mercado Livre está travada' + (travadas.length ? ' para ' + travadas.map((x) => x.n).join(', ') : '') + '. Nada foi enviado. Libere no Admin quando for a hora.' };
    let n = 0;
    for (const it of meus) for (let k = 0; k < prods.length; k += 200) {
      const lista = prods.slice(k, k + 200).map((id) => (nota ? { id, creation_source: 'DEFAULT', note: nota } : { id, creation_source: 'DEFAULT' }));
      // conta no modelo User Products: o ML recusa /items/{id}/compatibilities e exige o caminho do user product, com domain_id fora da lista
      const porUp = /^MLBU\d{4,14}$/.test(String(it.up || ''));
      const corpo = porUp ? { domain_id: 'MLB-CARS_AND_VANS', category_id: it.categoria, products: lista } : { products: lista };
      const cam = porUp ? '/user-products/' + it.up + '/compatibilities' : '/items/' + it.id + '/compatibilities';
      await q(`insert into ml_jobs(tipo, referencia, metodo, caminho, corpo, status, ml_user_id, usuario_id) values('compat_aplicar',$1,'POST',$2,$3::jsonb,'pendente',$4,$5)`, [it.id, cam, JSON.stringify(corpo), it.loja, u.uid]);
      n++;
    }
    return { ok: true, enviados: n, aviso: `${n} envio(s) na fila: ${prods.length} veículo(s) em ${meus.length} anúncio(s).` };
  },
  async 'POST /api/compat/aplicar-lote'(u, url, req) {
    // compatibilidade em massa para anúncios criados pelo portal: acha o anúncio pelo SKU na fila de criação (não depende da sincronização)
    const b = await req.json().catch(() => ({}));
    const loja = String(b.loja || '');
    if (!/^\d{3,18}$/.test(loja)) return { erro: 'Escolha a loja.' };
    const ids = await idsNivel(u, 5);
    if (!ids.map(String).includes(loja)) return { erro: 'Só dono ou sócio da loja grava compatibilidade em massa.' };
    const mapa = new Map();
    for (const l of (Array.isArray(b.linhas) ? b.linhas : []).slice(0, 2000)) {
      const sku = String(l?.sku || '').trim().slice(0, 80);
      const pr = [...new Set((Array.isArray(l?.produtos) ? l.produtos : []).map((x) => String(x).toUpperCase()).filter((x) => /^MLB\d{4,14}$/.test(x)))].slice(0, 2000);
      if (sku && pr.length) mapa.set(sku, pr);
    }
    if (!mapa.size) return { erro: 'Nenhuma linha válida. Formato: SKU;MLB111,MLB222 (uma linha por anúncio).' };
    const skus = [...mapa.keys()];
    const criados = await q(`select distinct on (referencia) referencia sku, substring(resposta from '"id":"(MLB[0-9]+)"') item, substring(resposta from '"user_product_id":"(MLBU[0-9]+)"') up, coalesce(substring(resposta from '"category_id":"(MLB[0-9]+)"'),'MLB191717') cat
      from ml_jobs where tipo in ('criar_pausado','criar_ativo') and status='ok' and ml_user_id=$1 and referencia = any($2::text[]) order by referencia, id desc`, [loja, skus]);
    const validos = criados.filter((x) => x.item && x.up);
    const trocar = !!b.trocar;
    const jaTem = new Set((await q(`select distinct referencia r from ml_jobs where tipo='compat_aplicar' and status in ('ok','pendente','executando') and ml_user_id=$1 and referencia = any($2::text[])`, [loja, validos.map((x) => x.item)])).map((x) => x.r));
    // trocar: regrava mesmo quem já tem, apagando antes a compatibilidade que o próprio vendedor criou
    const fazer = trocar ? validos : validos.filter((x) => !jaTem.has(x.item));
    const achados = new Set(criados.map((x) => x.sku));
    const resumo = { trocar, linhas: mapa.size, para_gravar: fazer.length, ja_gravados: trocar ? 0 : validos.length - fazer.length, para_trocar: trocar ? validos.filter((x) => jaTem.has(x.item)).length : 0, sem_anuncio: skus.filter((s) => !achados.has(s)).length, sem_dados: criados.length - validos.length, veiculos: fazer.reduce((a, x) => a + mapa.get(x.sku).length, 0) };
    if (b.simular) return { ok: true, simulacao: true, ...resumo, exemplo_sem_anuncio: skus.filter((s) => !achados.has(s)).slice(0, 5) };
    if (!fazer.length) return { erro: 'Nada para gravar: ' + (resumo.ja_gravados ? resumo.ja_gravados + ' já gravados; ' : '') + resumo.sem_anuncio + ' SKU(s) sem anúncio criado pelo portal.' };
    const trav = await q(`select coalesce(apelido, ml_user_id::text) n from lojas where ml_user_id=$1 and not coalesce(escrita_ativa,false)`, [loja]);
    if ((await cfg('fila_escrita_ativa')) !== 'sim' || trav.length) return { erro: 'A gravação no Mercado Livre está travada' + (trav.length ? ' para ' + trav[0].n : '') + '. Nada foi enviado. Libere no Admin quando for a hora.' };
    let n = 0;
    for (const it of fazer) { const prods = mapa.get(it.sku);
      // Trocar: o ML não aceita DELETE sem corpo nem pelo caminho do item. O documentado é
      // PUT /user-products/{up}/compatibilities com { create, delete }, e o delete exige a lista de ids.
      // O portal sabe o que ele mesmo gravou: tira do corpo dos envios de compatibilidade que deram certo.
      if (trocar && jaTem.has(it.item)) {
        const ant = await q(`select corpo from ml_jobs where tipo in ('compat_aplicar','compat_trocar') and status='ok' and ml_user_id=$1 and referencia=$2`, [loja, it.item]);
        const antes = new Set();
        for (const a of ant) for (const pr of ((a.corpo && (a.corpo.products || (a.corpo.create && a.corpo.create.products))) || [])) if (pr && pr.id) antes.add(String(pr.id));
        const tirar = [...antes].filter((id) => !prods.includes(id));
        for (let k = 0; k < tirar.length; k += 200) {
          const corpo = { domain_id: 'MLB-CARS_AND_VANS', category_id: it.cat, delete: { products: tirar.slice(k, k + 200).map((id) => ({ id })) } };
          await q(`insert into ml_jobs(tipo, referencia, metodo, caminho, corpo, status, ml_user_id, usuario_id) values('compat_trocar',$1,'PUT',$2,$3::jsonb,'pendente',$4,$5)`, [it.item, '/user-products/' + it.up + '/compatibilities', JSON.stringify(corpo), loja, u.uid]);
          n++;
        }
      }
      for (let k = 0; k < prods.length; k += 200) {
        const corpo = { domain_id: 'MLB-CARS_AND_VANS', category_id: it.cat, products: prods.slice(k, k + 200).map((id) => ({ id, creation_source: 'DEFAULT' })) };
        await q(`insert into ml_jobs(tipo, referencia, metodo, caminho, corpo, status, ml_user_id, usuario_id) values('compat_aplicar',$1,'POST',$2,$3::jsonb,'pendente',$4,$5)`, [it.item, '/user-products/' + it.up + '/compatibilities', JSON.stringify(corpo), loja, u.uid]);
        n++;
      } }
    return { ok: true, enviados: n, ...resumo, aviso: `${n} envio(s) na fila para ${fazer.length} anúncio(s).` };
  },
  async 'POST /api/anuncios/limpar-lista'(u, url, req) {
    // tira da lista do portal os anúncios que não existem mais no ML (a sincronização só acrescenta e atualiza)
    if (!(await ehAdmin(u.uid))) return { erro: 'só admin' };
    const b = await req.json().catch(() => ({}));
    const loja = String(b.loja || '').replace(/\D/g, '');
    const [lj] = await q(`select l.ml_user_id::text id, coalesce(l.apelido, l.ml_user_id::text) apelido from lojas l join acessos a on a.ml_user_id=l.ml_user_id
        where l.ml_user_id::text=$1 and a.usuario_id=$2 and a.papel='dono' and l.desconectada_em is null`, [loja, u.uid]);
    if (!lj) return { erro: 'Escolha uma loja da qual você é dono.' };
    // o que o próprio portal criou continua na lista; o resto é a cópia velha
    const criados = `select substring(j.resposta from '"id":"(MLB[0-9]+)"') from ml_jobs j where j.tipo in ('criar_pausado','criar_ativo') and j.status='ok' and j.ml_user_id=$1`;
    const [c] = await q(`select count(*)::int total, count(*) filter (where id not in (${criados}))::int apagar from ml_itens where ml_user_id=$1`, [lj.id]);
    if (b.simular) return { ok: true, simulado: true, loja: lj.apelido, total: c.total, apagar: c.apagar, ficam: c.total - c.apagar };
    if (String(b.confirma || '') !== lj.apelido) return { erro: 'Confirmação da loja não confere.' };
    const r = await q(`delete from ml_itens where ml_user_id=$1 and id not in (${criados}) returning id`, [lj.id]);
    return { ok: true, loja: lj.apelido, apagados: r.length, ficam: c.total - r.length, aviso: `${r.length} anúncio(s) saíram da lista do portal. Nada foi tocado no Mercado Livre.` };
  },
  async 'POST /api/fiscal/enviar-ml'(u, url, req) {
    // envia ao Mercado Livre os dados fiscais por SKU (POST /items/fiscal_information), usados pelo faturador do ML
    const b = await req.json().catch(() => ({}));
    const loja = String(b.loja || '').replace(/\D/g, '');
    const ids = await idsNivel(u, 5);
    if (!loja || !ids.map(String).includes(loja)) return { erro: 'Escolha uma loja da qual você é dono ou sócio.' };
    // loja no Lucro Presumido: o ML recusou o CSOSN e pediu regra tributária (400, código 10240). O Real tem o mesmo CRT 3 e segue a mesma trava
    const [emp] = await q('select e.dados from lojas l join empresas e on e.id=l.empresa_id where l.ml_user_id=$1', [loja]);
    if (emp && REGIMES[regimeDe(emp.dados)].crt === 3) return { erro: `A empresa desta loja está no ${REGIMES[regimeDe(emp.dados)].nome}. Nesse regime o Mercado Livre pede regra tributária no lugar do CSOSN, e o portal ainda não envia. Nada foi enviado.` };
    const ncmPadrao = String(b.ncm || '').replace(/\D/g, '').slice(0, 8);
    if (ncmPadrao && ncmPadrao.length !== 8) return { erro: 'NCM tem 8 dígitos.' };
    const csosn = String(b.csosn || '').replace(/\D/g, '').slice(0, 3);
    if (!/^(102|103|300|400|500|900)$/.test(csosn)) return { erro: 'CSOSN inválido. MEI aceita 102, 300, 400 ou 900.' };
    const cest = String(b.cest || '').replace(/\D/g, '').slice(0, 7);
    if (cest && cest.length !== 7) return { erro: 'CEST tem 7 dígitos.' };
    const origemTipo = String(b.origin_type || 'reseller');
    if (!['manufacturer', 'reseller', 'imported'].includes(origemTipo)) return { erro: 'Origem inválida.' };
    const origemDet = String(b.origin_detail ?? '0').replace(/\D/g, '').slice(0, 1) || '0';
    const linhas = await q(`select distinct on (r.sku) r.sku, r.titulo,
        (select a->>'value_name' from jsonb_array_elements(r.corpo->'attributes') a where a->>'id'='PART_NUMBER' limit 1) codigo
      from rascunhos r join ml_jobs j on j.id=r.job_id
      where j.tipo in ('criar_pausado','criar_ativo') and j.status='ok' and j.ml_user_id=$1 order by r.sku, r.id desc`, [loja]);
    if (!linhas.length) return { erro: 'Nenhum anúncio criado por este portal nesta loja.' };
    const cods = [...new Set(linhas.map((x) => x.codigo).filter(Boolean))];
    const prods = cods.length ? await q(`select codigo, custo, ncm, csosn, cest from produtos where codigo = any($1::text[])`, ['{' + cods.join(',') + '}']) : [];
    const porCod = new Map(prods.map((p) => [p.codigo, p]));
    const jaTem = new Set((await q(`select distinct referencia r from ml_jobs where tipo='fiscal_ml' and ml_user_id=$1 and (status in ('ok','pendente','executando') or (status in ('erro','bloqueado') and criado_em > now() - interval '6 hours'))`, [loja])).map((x) => x.r));
    const monta = (x) => {
      const pr = porCod.get(x.codigo) || {};
      const ncm = String(pr.ncm || '').replace(/\D/g, '').length === 8 ? String(pr.ncm).replace(/\D/g, '') : ncmPadrao;
      if (!ncm) return null;
      // o que estiver no cadastro do produto manda; o formulário só preenche o que falta
      const cs = /^(102|103|300|400|500|900)$/.test(String(pr.csosn || '')) ? String(pr.csosn) : csosn;
      const ce = String(pr.cest || '').replace(/\D/g, '').length === 7 ? String(pr.cest).replace(/\D/g, '') : cest;
      const tax = { ncm, origin_type: origemTipo, origin_detail: origemDet, csosn: cs };
      if (ce) tax.cest = ce;
      const corpo = { sku: x.sku, title: String(x.titulo || x.sku).slice(0, 120), type: 'single', measurement_unit: 'UN', tax_information: tax };
      if (pr.custo != null) corpo.cost = Number(pr.custo);
      return corpo;
    };
    const fazer = [], semNcm = [];
    for (const x of linhas) { if (jaTem.has(x.sku)) continue; const c = monta(x); if (c) fazer.push([x.sku, c]); else semNcm.push(x.sku); }
    const resumo = { skus: linhas.length, para_enviar: fazer.length, ja_enviados: linhas.length - fazer.length - semNcm.length, sem_ncm: semNcm.length, com_custo: fazer.filter(([, c]) => c.cost != null).length };
    if (b.simular) return { ok: true, simulacao: true, ...resumo, exemplo: fazer.length ? fazer[0][1] : null };
    if (!fazer.length) return { erro: 'Nada para enviar. ' + resumo.ja_enviados + ' já enviado(s), ' + resumo.sem_ncm + ' sem NCM.' };
    const trava = await travasDesligadas([loja]);
    if (trava) return { erro: 'Nada foi enviado: ' + trava };
    for (const [sku, corpo] of fazer)
      await q(`insert into ml_jobs(tipo, referencia, metodo, caminho, corpo, status, ml_user_id, usuario_id) values('fiscal_ml',$1,'POST','/items/fiscal_information',$2::jsonb,'pendente',$3,$4)`, [sku, JSON.stringify(corpo), loja, u.uid]);
    return { ok: true, enviados: fazer.length, ...resumo, aviso: `${fazer.length} envio(s) de dados fiscais na fila.` };
  },
  async 'GET /api/raiox'(u, url) {
    const ids = await idsNivel(u, 1);
    const id = String(url.searchParams.get('item') || '').toUpperCase();
    const [i] = await q(`select * from ml_itens where id=$1 and ml_user_id = any($2::bigint[])`, [id, ids]);
    const vendas = await q(`select count(distinct p.id)::int pedidos, coalesce(sum((x->>'qtd')::int),0)::int qtd, min(p.criado) primeira, max(p.criado) ultima from ml_pedidos p, jsonb_array_elements(p.itens) x where x->>'id'=$1 and p.ml_user_id = any($2::bigint[]) and p.status<>'cancelled'`, [id, ids]);
    const perg = await q(`select count(*)::int total, count(*) filter (where status='UNANSWERED')::int abertas from ml_perguntas where item_id=$1 and ml_user_id = any($2::bigint[])`, [id, ids]);
    return { item: i || null, vendas: vendas[0], perguntas: perg[0] };
  },

  // ---------- financeiro ----------
  async 'GET /api/dre'(u, url) {
    const ids = await idsNivel(u, 3);
    const mes = /^\d{4}-\d{2}$/.test(url.searchParams.get('mes') || '') ? url.searchParams.get('mes') : new Date(Date.now() - 3 * 3600e3).toISOString().slice(0, 7);
    const ini = mes + '-01', fim = new Date(Date.UTC(+mes.slice(0, 4), +mes.slice(5, 7), 1)).toISOString().slice(0, 10);
    // escopo do topo: as lojas escolhidas definem os donos (produtos/custos) e as empresas (financeiro)
    const esc = ids.length ? await q(`select distinct dono_id::text dono, empresa_id::text empresa from lojas where ml_user_id = any($1::bigint[])`, ['{' + ids.join(',') + '}']) : [];
    const donos = [...new Set(esc.map((x) => x.dono).filter(Boolean))], emps = [...new Set(esc.map((x) => x.empresa).filter(Boolean))];
    const peds = await q(`select p.id, p.status, p.total, p.tarifa, p.frete_vendedor, p.itens, p.envio_id, p.dados, l.dono_id,
        (select coalesce(sum((g->>'reembolsado')::numeric),0)::float from jsonb_array_elements(coalesce(p.dados->'pagamentos','[]'::jsonb)) g) reembolsado
        from ml_pedidos p join lojas l on l.ml_user_id=p.ml_user_id
        where p.ml_user_id = any($1::bigint[]) and p.criado >= ($2::date::timestamp at time zone 'America/Sao_Paulo') and p.criado < ($3::date::timestamp at time zone 'America/Sao_Paulo')`, [ids, ini, fim]);
    const custos = await custoPorSku(peds);
    const par = await parametrosDre(donos[0]);
    let bruta = 0, cancel = 0, tarifas = 0, frete = 0, freteEstimado = 0, cmv = 0, semCusto = 0, unidades = 0, reemb = 0;
    for (const p of peds) {
      if (p.status === 'cancelled') { cancel += Number(p.total || 0); continue; }
      bruta += Number(p.total || 0); tarifas += Number(p.tarifa || 0); reemb += Number(p.reembolsado || 0);
      if (p.frete_vendedor != null) frete += Number(p.frete_vendedor); else if (p.envio_id && Number(p.total) >= 79) freteEstimado += par.frete_estimado;
      for (const i of p.itens || []) { const c = custos[p.dono_id + '|' + limpaSku(i.sku)]; unidades += Number(i.qtd || 1); if (c == null) semCusto += Number(i.qtd || 1); else cmv += c * Number(i.qtd || 1); }
    }
    // custos lançados direto na DRE (sem passar pelo caixa)
    const lanc = donos.length ? await q(`select id::text id, data, categoria, descricao, valor, rateio, referencia from custos where dono_id = any($1::bigint[]) and data >= $2::date and data < $3::date order by data, id`, ['{' + donos.join(',') + '}', ini, fim]) : [];
    const porCat = {}; for (const c of lanc) porCat[c.categoria] = (porCat[c.categoria] || 0) + Number(c.valor);
    // contas a pagar e a receber do financeiro, pela competência (vendas do ML e notas de compra já entram por outro caminho)
    const fin = emps.length ? await q(`select l.id::text id, l.tipo, l.descricao, l.valor::float valor, coalesce(l.competencia, l.vencimento) data, l.status, l.empresa_id::text empresa, c.nome categoria, coalesce(c.linha_dre, case when l.tipo='receber' then 'outras_receitas' else 'outras_despesas' end) linha
        from fin_lancamentos l left join fin_categorias c on c.id=l.categoria_id
        where not l.excluido and l.tipo in ('pagar','receber') and l.status <> 'cancelado' and l.origem not in ('ml_venda','nfe_compra') and l.empresa_id = any($1::bigint[])
          and coalesce(l.competencia, l.vencimento) >= $2::date and coalesce(l.competencia, l.vencimento) < $3::date order by 5, l.id`, ['{' + emps.join(',') + '}', ini, fim]) : [];
    const pf = {}; for (const l of fin) pf[l.linha] = (pf[l.linha] || 0) + (l.tipo === 'receber' ? 1 : -1) * Number(l.valor) * (l.linha === 'receita_bruta' || l.linha === 'outras_receitas' ? 1 : -1);
    const aj = donos.length ? await q(`select a.id::text id, a.linha, a.valor::float valor, a.motivo, a.criado_em, us.nome criado_por from dre_ajustes a left join usuarios us on us.id=a.criado_por where a.dono_id = any($1::bigint[]) and a.mes=$2 and not a.excluido order by a.id`, ['{' + donos.join(',') + '}', mes]) : [];
    const ajustes = aj.reduce((s, a) => s + Number(a.valor), 0);
    const r2 = (x) => Math.round(x * 100) / 100;
    // custo dos produtos no cartão = à vista + acréscimo do cartão do fornecedor; o frete da compra é rateado pelo custo vendido
    const cmvCartao = cmv * (1 + par.acrescimo_cartao / 100), cmvUsado = par.forma_pagamento === 'cartao' ? cmvCartao : cmv;
    const freteCompra = (porCat.frete_compra || 0) + (pf.frete_compra || 0), compras = (porCat.compra_mercadoria || 0) + (pf.cmv || 0);
    const rateioFrete = compras > 0 ? freteCompra * Math.min(1, cmv / compras) : freteCompra;
    const brutaTot = bruta + (pf.receita_bruta || 0);
    const liquida = brutaTot - reemb - tarifas - frete - freteEstimado - (pf.frete_venda || 0);
    const lucroBruto = liquida - cmvUsado - rateioFrete;
    const desp = [
      ['(−) Taxas bancárias, cartão e tarifas', (porCat.taxa_banco || 0) + (porCat.taxa_cartao || 0) + (pf.tarifas || 0)],
      ['(−) Impostos', (porCat.imposto || 0) + (pf.impostos || 0)],
      ['(−) Embalagem', (porCat.embalagem || 0) + (pf.embalagem || 0)],
      ['(−) Marketing e Ads', (porCat.publicidade || 0) + (pf.marketing || 0)],
      ['(−) Despesas fixas', pf.despesa_fixa || 0],
      ['(−) Outras despesas', (porCat.outros || 0) + (pf.outras_despesas || 0)],
    ];
    const resultadoOp = lucroBruto - desp.reduce((s, d) => s + d[1], 0) + (pf.outras_receitas || 0);
    const resultado = resultadoOp + ajustes;
    const linhas = [
      ['Receita bruta de vendas', r2(brutaTot)],
      ['(−) Reembolsos e devoluções', -r2(reemb)],
      ['(−) Tarifas de venda do ML', -r2(tarifas)],
      ['(−) Frete pago pelo vendedor (ML)', -r2(frete)],
      ['(−) Frete estimado (vendas ainda sem custo do ML)', -r2(freteEstimado)],
      ['(−) Frete de venda fora do ML', -r2(pf.frete_venda || 0)],
      ['(=) Receita líquida', r2(liquida)],
      [`(−) Custo dos produtos vendidos (${par.forma_pagamento === 'cartao' ? 'no cartão' : 'à vista'})`, -r2(cmvUsado)],
      ['(−) Frete da compra (fornecedores) rateado', -r2(rateioFrete)],
      ['(=) Lucro bruto', r2(lucroBruto)],
      ...desp.map(([t, v]) => [t, -r2(v)]),
      ['(+) Outras receitas', r2(pf.outras_receitas || 0)],
      ['(=) Resultado operacional', r2(resultadoOp)],
      ['(±) Ajustes manuais', r2(ajustes)],
      ['(=) Resultado do mês', r2(resultado)],
      ['(−) Retiradas e pró-labore', -r2(pf.retiradas || 0)],
      ['(=) Resultado após retiradas', r2(resultado - (pf.retiradas || 0))],
    ];
    return { mes, linhas, lancamentos: lanc, financeiro: fin, ajustes: aj, parametros: par, donos, empresas: emps,
      info: { pedidos: peds.length, cancelados_valor: r2(cancel), reembolsos: r2(reemb), unidades, unidades_sem_custo: semCusto, cmv_avista: r2(cmv), cmv_cartao: r2(cmvCartao), compras_mes: r2(compras), frete_compra_mes: r2(freteCompra) } };
  },
  // ajuste manual da DRE: valor com sinal (positivo aumenta o resultado), motivo obrigatório; excluir só marca (fica o registro)
  async 'POST /api/dre/ajuste'(u, url, req) {
    const b = await req.json().catch(() => ({}));
    const ids = await idsNivel(u, 5);
    const donos = ids.length ? (await q(`select distinct dono_id::text d from lojas where ml_user_id = any($1::bigint[]) order by 1`, ['{' + ids.join(',') + '}'])).map((x) => x.d) : [];
    if (!donos.length) return { erro: 'Só dono ou sócio ajusta a DRE.' };
    if (b.excluir) {
      const r = await q(`update dre_ajustes set excluido=true, excluido_por=$3, excluido_em=now() where id=$1::bigint and dono_id = any($2::bigint[]) and not excluido returning id`, [b.id, '{' + donos.join(',') + '}', u.uid]);
      return r.length ? { ok: true } : { erro: 'Ajuste não encontrado.' };
    }
    if (donos.length > 1) return { erro: 'Escolha uma loja só no topo para lançar o ajuste.' };
    if (!/^\d{4}-\d{2}$/.test(String(b.mes || ''))) return { erro: 'Mês inválido.' };
    const v = Math.round(Number(String(b.valor || '').replace(/\./g, '').replace(',', '.')) * 100) / 100;
    if (!Number.isFinite(v) || v === 0 || Math.abs(v) > 1e8) return { erro: 'Informe o valor (negativo diminui o resultado).' };
    const motivo = String(b.motivo || '').trim().slice(0, 300); if (motivo.length < 5) return { erro: 'Explique o motivo do ajuste.' };
    const linha = String(b.linha || 'geral').slice(0, 60);
    await q('insert into dre_ajustes (dono_id, mes, linha, valor, motivo, criado_por) values ($1,$2,$3,$4,$5,$6)', [donos[0], b.mes, linha, v, motivo, u.uid]);
    return { ok: true };
  },
  // balancete do mês (contas e categorias: previsto x realizado) e balanço gerencial de hoje, por empresa
  async 'GET /api/dre/balancete'(u, url) {
    const ids = await idsNivel(u, 3);
    const mes = /^\d{4}-\d{2}$/.test(url.searchParams.get('mes') || '') ? url.searchParams.get('mes') : new Date(Date.now() - 3 * 3600e3).toISOString().slice(0, 7);
    const ini = mes + '-01', fim = new Date(Date.UTC(+mes.slice(0, 4), +mes.slice(5, 7), 1)).toISOString().slice(0, 10);
    const emps = ids.length ? await q(`select distinct e.id::text id, e.dados->>'xNome' nome from lojas l join empresas e on e.id=l.empresa_id where l.ml_user_id = any($1::bigint[]) order by 1`, ['{' + ids.join(',') + '}']) : [];
    const out = [];
    const mov = `case when l.tipo='receber' then coalesce(l.valor_pago,l.valor) when l.tipo='pagar' then -coalesce(l.valor_pago,l.valor) else -l.valor end`;
    for (const e of emps) {
      const contas = await q(`select c.id::text id, c.nome, c.tipo,
          (c.saldo_inicial + coalesce((select sum(${mov}) from fin_lancamentos l where l.conta_id=c.id and l.status='pago' and not l.excluido and l.pago_em >= c.saldo_inicial_em and l.pago_em < $2::date),0)
            + coalesce((select sum(l.valor) from fin_lancamentos l where l.conta_destino_id=c.id and l.tipo='transferencia' and l.status='pago' and not l.excluido and l.pago_em >= c.saldo_inicial_em and l.pago_em < $2::date),0))::float inicial,
          (coalesce((select sum(coalesce(l.valor_pago,l.valor)) from fin_lancamentos l where l.conta_id=c.id and l.tipo='receber' and l.status='pago' and not l.excluido and l.pago_em >= greatest($2::date, c.saldo_inicial_em) and l.pago_em < $3::date),0)
            + coalesce((select sum(l.valor) from fin_lancamentos l where l.conta_destino_id=c.id and l.tipo='transferencia' and l.status='pago' and not l.excluido and l.pago_em >= greatest($2::date, c.saldo_inicial_em) and l.pago_em < $3::date),0))::float entradas,
          coalesce((select sum(case when l.tipo='pagar' then coalesce(l.valor_pago,l.valor) else l.valor end) from fin_lancamentos l where l.conta_id=c.id and l.tipo in ('pagar','transferencia') and l.status='pago' and not l.excluido and l.pago_em >= greatest($2::date, c.saldo_inicial_em) and l.pago_em < $3::date),0)::float saidas
          from fin_contas c where c.empresa_id=$1 and (c.ativo or c.saldo_inicial_em < $3::date) order by c.nome`, [e.id, ini, fim]);
      for (const c of contas) { c.inicial = r2(c.inicial); c.entradas = r2(c.entradas); c.saidas = r2(c.saidas); c.final = r2(c.inicial + c.entradas - c.saidas); }
      const cats = await q(`select coalesce(c.nome,'Sem categoria') categoria, l.tipo, coalesce(c.linha_dre,'') linha,
          sum(case when coalesce(l.competencia,l.vencimento) >= $2::date and coalesce(l.competencia,l.vencimento) < $3::date and l.status <> 'cancelado' then l.valor else 0 end)::float previsto,
          sum(case when l.status='pago' and l.pago_em >= $2::date and l.pago_em < $3::date then coalesce(l.valor_pago,l.valor) else 0 end)::float realizado
          from fin_lancamentos l left join fin_categorias c on c.id=l.categoria_id
          where l.empresa_id=$1 and not l.excluido and l.tipo in ('pagar','receber')
            and ((coalesce(l.competencia,l.vencimento) >= $2::date and coalesce(l.competencia,l.vencimento) < $3::date) or (l.pago_em >= $2::date and l.pago_em < $3::date))
          group by 1,2,3 order by 2 desc, 1`, [e.id, ini, fim]);
      for (const c of cats) { c.previsto = r2(c.previsto); c.realizado = r2(c.realizado); }
      // balanço gerencial de hoje: disponível + a receber + estoque pelo custo − a pagar
      const disponivel = r2((await q(`select coalesce(sum(c.saldo_inicial + coalesce((select sum(${mov}) from fin_lancamentos l where l.conta_id=c.id and l.status='pago' and not l.excluido and l.pago_em >= c.saldo_inicial_em),0)
          + coalesce((select sum(l.valor) from fin_lancamentos l where l.conta_destino_id=c.id and l.tipo='transferencia' and l.status='pago' and not l.excluido and l.pago_em >= c.saldo_inicial_em),0)),0)::float v from fin_contas c where c.empresa_id=$1 and c.ativo`, [e.id]))[0].v);
      const [ab] = await q(`select coalesce(sum(case when tipo='receber' and status='aberto' then valor end),0)::float receber, coalesce(sum(case when tipo='receber' and status='retido' then valor end),0)::float retido,
          coalesce(sum(case when tipo='pagar' and status in ('aberto','retido') then valor end),0)::float pagar from fin_lancamentos where empresa_id=$1 and not excluido`, [e.id]);
      const [est] = await q(`select coalesce(sum(greatest(i.qtd,0) * coalesce(i.custo_medio,0)),0)::float valor, count(*) filter (where i.qtd > 0 and i.custo_medio is null)::int sem_custo
          from estoque_itens i where i.estoque_id in (select estoque_id from lojas where empresa_id=$1 and estoque_id is not null)`, [e.id]);
      const ativo = r2(disponivel + ab.receber + ab.retido + est.valor);
      out.push({ id: e.id, nome: e.nome, contas, categorias: cats,
        balanco: { disponivel, a_receber: r2(ab.receber), retido: r2(ab.retido), estoque: r2(est.valor), estoque_sem_custo: est.sem_custo, ativo, a_pagar: r2(ab.pagar), patrimonio: r2(ativo - ab.pagar) } });
    }
    return { mes, empresas: out };
  },
  async 'POST /api/custos'(u, url, req) {
    const b = await req.json().catch(() => ({}));
    const idsC = await idsNivel(u, 3);
    const donos = idsC.length ? (await q(`select distinct dono_id::text d from lojas where ml_user_id = any($1::bigint[]) order by 1`, ['{' + idsC.join(',') + '}'])).map((x) => x.d) : [];
    if (!donos.length) return { erro: 'Sem permissão.' };
    if (!b.apagar && donos.length > 1) return { erro: 'Escolha uma loja só no topo para lançar o custo.' };
    if (b.apagar) { await q(`delete from custos where id=$1::bigint and dono_id = any($2::bigint[])`, [b.id, donos]); return { ok: true }; }
    const CATS = ['compra_mercadoria', 'frete_compra', 'taxa_banco', 'taxa_cartao', 'imposto', 'embalagem', 'publicidade', 'outros'];
    if (!CATS.includes(b.categoria)) return { erro: 'Categoria inválida.' };
    const v = numQtd(b.valor); if (v === null || v < 0) return { erro: 'Valor inválido.' };
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(b.data || ''))) return { erro: 'Data inválida.' };
    await q(`insert into custos(dono_id, data, categoria, descricao, valor, referencia, criado_por) values($1,$2,$3,$4,$5,$6,$7)`, [donos[0], b.data, b.categoria, String(b.descricao || '').slice(0, 200), v, String(b.referencia || '').slice(0, 80), u.uid]);
    return { ok: true };
  },
  async 'POST /api/dre/parametros'(u, url, req) {
    const b = await req.json().catch(() => ({}));
    const idsP = await idsNivel(u, 5);
    const donos = idsP.length ? (await q(`select distinct dono_id::text d from lojas where ml_user_id = any($1::bigint[]) order by 1`, ['{' + idsP.join(',') + '}'])).map((x) => x.d) : [];
    if (!donos.length) return { erro: 'Só dono/sócio.' };
    if (donos.length > 1) return { erro: 'Escolha uma loja só no topo para salvar os parâmetros.' };
    const a = numQtd(b.acrescimo_cartao), f = numQtd(b.frete_estimado);
    if (a === null || a < 0 || a > 30 || f === null || f < 0 || f > 200) return { erro: 'Valores fora do limite.' };
    const forma = b.forma_pagamento === 'cartao' ? 'cartao' : 'avista';
    for (const [k, v] of [['dre_acrescimo_cartao', a], ['dre_frete_estimado', f], ['dre_forma_pagamento', forma]]) await q('insert into app_config (chave, valor) values ($1,$2) on conflict (chave) do update set valor=excluded.valor', [k + '_' + donos[0], String(v)]);
    return { ok: true };
  },
  async 'GET /api/fiscal'(u) {
    const donos = await donosDo(u.uid, 3);
    return q(`select codigo, nome, ncm, cfop, csosn, cest, origem, ean from produtos where dono_id = any($1::bigint[]) order by (ncm is null or ncm='') desc, (cfop is null or cfop='') desc, codigo`, [donos]);
  },
  // regras fiscais por operação de cada empresa (CFOP dentro/fora do estado)
  // consulta de cadastro na SEFAZ (gratuita, com o certificado de uma empresa da pessoa)
  async 'POST /api/fiscal/cadastro'(u, url, req) {
    const b = await req.json().catch(() => ({}));
    const uf = String(b.uf || 'SP').toUpperCase();
    if (!CAD_URL[uf]) return { erro: `A consulta automática ainda é só para SP. Para ${uf}, consulte no Cadastro Centralizado de Contribuintes (CCC) da SEFAZ.` };
    const dig = String(b.doc || '').replace(/\D/g, '');
    const campo = dig.length === 14 ? 'CNPJ' : dig.length === 11 ? 'CPF' : (dig.length >= 8 && dig.length <= 14) ? 'IE' : null;
    if (!campo) return { erro: 'Informe um CNPJ, CPF ou inscrição estadual.' };
    const [cache] = await q(`select resultado, cstat, consultado_em from cad_consultas where uf=$1 and doc=$2 and consultado_em > now() - interval '24 hours' and cstat in ('111','112','259') order by id desc limit 1`, [uf, dig]);
    if (cache && !b.atualizar) return { ...cache.resultado, cache: true, consultado_em: cache.consultado_em };
    // limite simples: até 30 consultas por pessoa por hora
    const [{ n: feitas }] = await q(`select count(*)::int n from cad_consultas where usuario_id=$1 and consultado_em > now() - interval '1 hour'`, [u.uid]);
    if (feitas >= 30) return { erro: 'Muitas consultas na última hora. Tente daqui a pouco.' };
    const emps = await q(`select e.id from empresas e join certificados c on c.empresa_id=e.id and c.ativo where ${EMP_VISIVEL(1)} order by (e.id::text = $2) desc, e.id limit 1`, [u.uid, String(b.empresa || '')]);
    if (!emps.length) return { erro: 'Nenhuma empresa sua tem certificado A1 cadastrado no portal.' };
    const cred = await credEmpresa(emps[0].id); if (!cred) return { erro: 'Certificado da empresa indisponível.' };
    let r;
    try { r = await sefazCadastro(cred, uf, campo, dig); } catch (e) { return { erro: 'A SEFAZ não respondeu agora (' + e.message + '). Esse serviço tem instabilidade; tente de novo ou informe a IE à mão.' }; }
    if (!r.cStat) return { erro: `A SEFAZ não respondeu agora (HTTP ${r.http}). Tente de novo ou informe a IE à mão.` };
    const res = { uf, doc: dig, cStat: r.cStat, xMotivo: r.xMotivo, cadastros: r.cadastros };
    await q('insert into cad_consultas (uf, doc, resultado, cstat, empresa_id, usuario_id) values ($1,$2,$3,$4,$5,$6)', [uf, dig, JSON.stringify(res), r.cStat, emps[0].id, u.uid]);
    return res;
  },
  async 'GET /api/fiscal/regras'(u) {
    const emps = await q(`select e.id::text id, e.dados from empresas e where ${EMP_VISIVEL(1)} and coalesce(e.dados->>'tipo','cnpj') <> 'cpf' order by e.id`, [u.uid]);
    const out = [];
    for (const e of emps) out.push({ id: e.id, nome: e.dados.xNome, regime: regimeDe(e.dados), regras: await regrasDa(e.id) });
    return { empresas: out, cfop_mei: CFOP_MEI };
  },
  async 'POST /api/fiscal/regras'(u, url, req) {
    const b = await req.json();
    if (!(await empresaDo(u.uid, b.empresa))) return { erro: 'Só o dono ou um sócio da empresa muda as regras fiscais.' };
    if (!REGRAS_PADRAO[b.operacao]) return { erro: 'Operação inválida.' };
    if (b.padrao) { await q('delete from regras_fiscais where empresa_id=$1 and operacao=$2', [b.empresa, b.operacao]); return { ok: true }; }
    const d = soDig(b.cfop_dentro, 4), f = soDig(b.cfop_fora, 4);
    if (d.length !== 4 || f.length !== 4) return { erro: 'CFOP tem 4 dígitos.' };
    const saida = ['venda', 'venda_st', 'devolucao_compra'].includes(b.operacao);
    if (saida ? !(/^5/.test(d) && /^6/.test(f)) : !(/^1/.test(d) && /^2/.test(f))) return { erro: saida ? 'Saída: dentro do estado começa com 5 e fora com 6.' : 'Entrada: dentro do estado começa com 1 e fora com 2.' };
    await q(`insert into regras_fiscais (empresa_id, operacao, cfop_dentro, cfop_fora, natop) values ($1,$2,$3,$4,nullif($5,''))
        on conflict (empresa_id, operacao) do update set cfop_dentro=excluded.cfop_dentro, cfop_fora=excluded.cfop_fora, natop=excluded.natop`, [b.empresa, b.operacao, d, f, semAcento(b.natop, 60)]);
    return { ok: true };
  },
  // ---------- clonar (só dentro do portal: nada vai ao Mercado Livre por estas rotas) ----------
  async 'GET /api/clonar'(u, url) {
    const lojas = (await q(`select l.ml_user_id::text id, coalesce(l.apelido, 'Loja ' || l.ml_user_id) apelido, l.dono_id::text dono, ${NIVEL_SQL} nivel
        from acessos a join lojas l on l.ml_user_id=a.ml_user_id where a.usuario_id=$1 and l.desconectada_em is null and ${NIVEL_SQL} >= 3 order by l.apelido`, [u.uid])).map((l) => ({ ...l, nivel: Number(l.nivel) }));
    const base = { lojas };
    if (!url.searchParams.get('origem') || !url.searchParams.get('destino')) return base;
    const p = await parClone(u, url.searchParams.get('origem'), url.searchParams.get('destino'));
    if (p.erro) return { ...base, erro: p.erro };
    const cadastro = await cadastroLojas([p.origem, p.destino]);
    if (url.searchParams.get('so') === 'cadastro') return { ...base, origem: p.origem, destino: p.destino, mesmo_dono: p.o.dono === p.d.dono, cadastro };
    const itens = await q(`with cri as (select distinct ${ITEM_DA_RESPOSTA} item from ml_jobs where ml_user_id=$1 and ${CRIADOS_SQL}),
        dst as (select distinct lower(sku) sku from ml_itens where ml_user_id=$2 and status in ('active','paused','under_review') and sku is not null)
      select i.id, i.titulo, i.sku, i.preco, i.status, i.estoque, i.vendidos, i.permalink, (cri.item is not null) completo, (dst.sku is not null) no_destino,
        ${PRODUTO_DO_SKU('$3::bigint', 'i.sku')} produto_destino, ${PRODUTO_DO_SKU('$4::bigint', 'i.sku')} produto_origem,
        (select case when r.job_id is null then 'rascunho' else coalesce((select case j.status when 'ok' then 'enviado' when 'pendente' then 'na fila' when 'executando' then 'na fila' else 'erro' end from ml_jobs j where j.id=r.job_id), 'erro') end
          from rascunhos r where r.dono_id=$3::bigint and r.sku=i.sku and r.dados->>'loja'=$2::text limit 1) clone
      from ml_itens i left join cri on cri.item=i.id left join dst on dst.sku=lower(i.sku)
      where i.ml_user_id=$1 and i.status in ('active','paused') order by i.titulo limit 10000`, [p.origem, p.destino, p.d.dono, p.o.dono]);
    return { ...base, origem: p.origem, destino: p.destino, mesmo_dono: p.o.dono === p.d.dono, cadastro, itens };
  },
  // clona os anúncios marcados como rascunhos da loja de destino. Regras: as duas lojas 100% cadastradas e o produto do anúncio já no cadastro do destino.
  async 'POST /api/clonar/anuncios'(u, url, req) {
    const b = await req.json().catch(() => ({}));
    const p = await parClone(u, b.origem, b.destino);
    if (p.erro) return { erro: p.erro };
    const fora = (await cadastroLojas([p.origem, p.destino])).filter((s) => !s.ok);
    if (fora.length) return { erro: 'Clonar anúncios só fica liberado com as duas lojas 100% cadastradas (anúncios, vendas e produtos). ' + fora.map((s) => `${s.apelido} — ${s.motivo}`).join('. ') + '.' };
    const ids = [...new Set((Array.isArray(b.itens) ? b.itens : []).map((x) => String(x).toUpperCase()).filter((x) => /^MLB\d{6,14}$/.test(x)))].slice(0, 500);
    if (!ids.length) return { erro: 'Marque os anúncios que quer clonar.' };
    const montados = await montarClones(p.origem, ids);
    const bons = montados.filter((m) => !m.erro), skus = bons.map((m) => m.sku);
    const noDestino = new Set((await q(`select distinct lower(sku) sku from ml_itens where ml_user_id=$1 and status in ('active','paused','under_review') and lower(sku) = any($2::text[])`, [p.destino, skus.map((s) => s.toLowerCase())])).map((x) => x.sku));
    const prod = new Map((await q(`select s sku, ${PRODUTO_DO_SKU('$1::bigint', 's')} destino, ${PRODUTO_DO_SKU('$2::bigint', 's')} origem from unnest($3::text[]) s`, [p.d.dono, p.o.dono, skus])).map((x) => [x.sku, x]));
    const ja = new Map((await q(`select sku, (job_id is not null) enviado from rascunhos where dono_id=$1 and sku = any($2::text[]) and dados->>'loja'=$3`, [p.d.dono, skus, p.destino])).map((x) => [x.sku, x.enviado]));
    const r = { pedidos: ids.length, clonados: 0, sem_produto: 0, ja_no_destino: 0, ja_clonados: 0, incompletos: 0, sem_compatibilidade: 0, conflito: 0, fora_da_origem: ids.length - montados.length, produtos_faltando: [], motivos: [] };
    const faltam = new Set();
    const alvo = b.simular ? null : await alvoRascunho(), grupo = ('Clone de ' + p.o.apelido).slice(0, 80);
    for (const m of montados) {
      if (m.erro) { r.incompletos++; if (r.motivos.length < 20) r.motivos.push(m.item + ': ' + m.erro); continue; }
      if (ja.get(m.sku) === true) { r.ja_clonados++; continue; }
      if (noDestino.has(m.sku.toLowerCase())) { r.ja_no_destino++; continue; }
      const pr = prod.get(m.sku) || {};
      if (!pr.destino) { r.sem_produto++; faltam.add(pr.origem || m.sku.split('_')[0]); continue; }
      if (!m.extras.compat.length) r.sem_compatibilidade++;
      if (b.simular) { r.clonados++; continue; }
      const dados = { fotos: m.corpo.pictures.length, frete: m.corpo.shipping && m.corpo.shipping.free_shipping ? 'Frete grátis' : null, loja: p.destino, produto: pr.destino, clone: m.extras };
      try {
        await q(`insert into rascunhos(dono_id, sku, titulo, preco, grupo, capa, situacao, dados, corpo) values($1,$2,$3,$4,$5,$6,'rascunho',$7::jsonb,$8::jsonb)
            on conflict ${alvo} do update set titulo=excluded.titulo, preco=excluded.preco, grupo=excluded.grupo, capa=excluded.capa, dados=excluded.dados, corpo=excluded.corpo, situacao='rascunho'
            where rascunhos.job_id is null and rascunhos.dados->>'loja' = excluded.dados->>'loja'`, [p.d.dono, m.sku, m.titulo, m.preco, grupo, m.sku, JSON.stringify(dados), JSON.stringify(m.corpo)]);
        const [ok] = await q(`select 1 ok from rascunhos where dono_id=$1 and sku=$2 and dados->>'loja'=$3`, [p.d.dono, m.sku, p.destino]);
        if (ok) r.clonados++; else r.conflito++;
      } catch (e) { r.conflito++; }
    }
    r.produtos_faltando = [...faltam].slice(0, 200);
    return { ok: true, simulacao: !!b.simular, destino: p.d.apelido, ...r };
  },
  async 'POST /api/clonar/produtos-dos-anuncios'(u, url, req) {
    const b = await req.json().catch(() => ({}));
    const loja = String(b.loja || '').replace(/\D/g, '');
    if ((await nivelLoja(u.uid, loja)) < 5) return { erro: 'Só dono ou sócio da loja cadastra os produtos dela.' };
    const [lj] = await q(`select dono_id::text dono, coalesce(apelido, ml_user_id::text) apelido from lojas where ml_user_id=$1`, [loja]);
    if (!lj) return { erro: 'Loja não encontrada.' };
    const pl = await planoProdutosDosAnuncios(u.uid, loja, lj.dono);
    const [ss] = await q(`select count(*)::int n from ml_itens where ml_user_id=$1 and status in ('active','paused') and coalesce(trim(sku),'')=''`, [loja]);
    const resumo = { loja: lj.apelido, skus: pl.skus, anuncios_casam: pl.anuncios_casam, anuncios_novos: pl.anuncios_novos, produtos_aproveitados: new Set(pl.vinculos.filter((v) => !pl.novos.some((n) => n.codigo === v.codigo && n.fornecedor === v.fornecedor)).map((v) => v.fornecedor + '|' + v.codigo)).size,
      produtos_novos: pl.novos.length, sem_sku: ss.n, exemplos_novos: pl.novos.slice(0, 5).map((n) => `${n.codigo} (${n.fornecedor})`) };
    if (b.simular) return { ok: true, simulacao: true, ...resumo };
    if (!pl.vinculos.length) return { erro: 'Nenhum anúncio com SKU está sem produto nesta loja.' };
    // 1) peças que já existem no cadastro de outra loja: copia o produto (e o fornecedor) como está, com custo, peso e fiscal
    for (const dono of [...new Set(pl.copiar.map((c) => c.dono))]) {
      const cs = pl.copiar.filter((c) => c.dono === dono), forn = cs.map((c) => c.fornecedor), cod = cs.map((c) => c.codigo);
      await q(`insert into fornecedores(dono_id, nome, estoque_auto, api_tipo, api_base, obs) select $2, f.nome, f.estoque_auto, f.api_tipo, f.api_base, f.obs from fornecedores f
          where f.dono_id=$1 and f.nome = any($3::text[]) on conflict (dono_id, nome) do nothing`, [dono, lj.dono, [...new Set(forn)]]);
      await q(`insert into produtos(dono_id, codigo, fornecedor, nome, marca, linha, grupo, custo, estoque_fornecedor, multiplo, peso_kg, medidas, ean, ncm, cfop, origem, fotos, atualizado_em, estoque_auto, estoque_fornecedor_em, csosn, cest, tipo, composicao)
          select $2, p.codigo, p.fornecedor, p.nome, p.marca, p.linha, p.grupo, p.custo, p.estoque_fornecedor, p.multiplo, p.peso_kg, p.medidas, p.ean, p.ncm, p.cfop, p.origem, p.fotos, now(), p.estoque_auto, p.estoque_fornecedor_em, p.csosn, p.cest, p.tipo, p.composicao
          from produtos p join unnest($3::text[], $4::text[]) s(fornecedor, codigo) on s.fornecedor=p.fornecedor and s.codigo=p.codigo where p.dono_id=$1
          on conflict (dono_id, fornecedor, codigo) do nothing`, [dono, lj.dono, forn, cod]);
    }
    // 2) peças que não existem em cadastro nenhum: produto novo, sem custo
    if (pl.novos.length) {
      await q(`insert into fornecedores(dono_id, nome) select $1, x from unnest($2::text[]) x on conflict (dono_id, nome) do nothing`, [lj.dono, [...new Set(pl.novos.map((n) => n.fornecedor))]]);
      await q(`insert into produtos(dono_id, fornecedor, codigo, nome, marca, ean, tipo, atualizado_em)
          select $1, s.fornecedor, s.codigo, s.nome, s.marca, s.ean, 'simples', now() from unnest($2::text[], $3::text[], $4::text[], $5::text[], $6::text[]) s(fornecedor, codigo, nome, marca, ean)
          on conflict (dono_id, fornecedor, codigo) do nothing`, [lj.dono, pl.novos.map((n) => n.fornecedor), pl.novos.map((n) => n.codigo), pl.novos.map((n) => n.nome), pl.novos.map((n) => n.marca), pl.novos.map((n) => n.ean)]);
    }
    // 3) amarra cada SKU ao produto (o SKU do anúncio fica como está no Mercado Livre)
    const vinc = await q(`insert into sku_mapa(dono_id, sku, codigo, fornecedor, titulo, origem) select $1, s.sku, s.codigo, s.fornecedor, left(s.titulo, 200), 'anúncio'
        from unnest($2::text[], $3::text[], $4::text[], $5::text[]) s(sku, codigo, fornecedor, titulo) on conflict (dono_id, sku) do nothing returning sku`,
      [lj.dono, pl.vinculos.map((v) => v.sku), pl.vinculos.map((v) => v.codigo), pl.vinculos.map((v) => v.fornecedor), pl.vinculos.map((v) => String(v.titulo || ''))]);
    const [falta] = await cadastroLojas([loja]);
    return { ok: true, ...resumo, vinculos: vinc.length, ainda_sem_produto: falta ? falta.sem_produto : null,
      aviso: `${pl.anuncios_casam + pl.anuncios_novos} anúncio(s) de ${lj.apelido} amarrados a produto: ${resumo.produtos_aproveitados} produto(s) aproveitados do cadastro que já existe e ${resumo.produtos_novos} produto(s) novos, sem custo.${ss.n ? ` ${ss.n} anúncio(s) continuam sem SKU no Mercado Livre e não têm como ser amarrados.` : ''}` };
  },
  // produtos: o cadastro é por dono. Lojas do mesmo dono já usam o mesmo cadastro; para outro dono, copia produto, fornecedor e os vínculos de SKU.
  async 'GET /api/clonar/produtos'(u, url) {
    const p = await parClone(u, url.searchParams.get('origem'), url.searchParams.get('destino'));
    if (p.erro) return { erro: p.erro };
    if (p.o.dono === p.d.dono) return { mesmo_dono: true, produtos: [] };
    const produtos = await q(`select p.fornecedor, p.codigo, p.nome, p.marca, p.linha, p.custo, coalesce(p.tipo,'simples') tipo,
        (select string_agg(c.pp, ', ' order by c.pp) from pp_codigo c where c.dono_id=p.dono_id and c.codigo=p.codigo) pp,
        exists (select 1 from produtos d where d.dono_id=$2 and d.fornecedor=p.fornecedor and d.codigo=p.codigo) no_destino
      from produtos p where p.dono_id=$1 order by p.fornecedor, p.codigo limit 10000`, [p.o.dono, p.d.dono]);
    return { mesmo_dono: false, produtos };
  },
  async 'POST /api/clonar/produtos'(u, url, req) {
    const b = await req.json().catch(() => ({}));
    const p = await parClone(u, b.origem, b.destino);
    if (p.erro) return { erro: p.erro };
    if (p.o.dono === p.d.dono) return { erro: 'As duas lojas são do mesmo dono e já usam o mesmo cadastro de produtos. Não há o que clonar.' };
    const pares = [...new Map((Array.isArray(b.produtos) ? b.produtos : []).slice(0, 5000).map((x) => [String(x?.fornecedor || '').slice(0, 80) + '\u0001' + String(x?.codigo || '').slice(0, 60), x])).keys()].filter((k) => !k.startsWith('\u0001') && !k.endsWith('\u0001'));
    if (!pares.length) return { erro: 'Marque os produtos que quer clonar.' };
    let forn = pares.map((k) => k.split('\u0001')[0]), cod = pares.map((k) => k.split('\u0001')[1]);
    // kit leva junto os produtos que o compõem: sem eles o kit fica sem custo no destino
    const comp = await q(`select distinct c.fornecedor, c.codigo from produtos p join unnest($2::text[], $3::text[]) s(fornecedor, codigo) on s.fornecedor=p.fornecedor and s.codigo=p.codigo
        cross join lateral jsonb_array_elements(case when jsonb_typeof(p.composicao)='array' then p.composicao else '[]'::jsonb end) x join produtos c on c.dono_id=p.dono_id and c.codigo = x->>'codigo' where p.dono_id=$1`, [p.o.dono, forn, cod]);
    const tem = new Set(pares); let componentes = 0;
    for (const c of comp) { const k = c.fornecedor + '\u0001' + c.codigo; if (!tem.has(k)) { tem.add(k); forn.push(c.fornecedor); cod.push(c.codigo); componentes++; } }
    const sel = `from produtos p join unnest($3::text[], $4::text[]) s(fornecedor, codigo) on s.fornecedor=p.fornecedor and s.codigo=p.codigo where p.dono_id=$1`;
    const [c] = await q(`select count(*)::int achados, count(*) filter (where exists (select 1 from produtos d where d.dono_id=$2 and d.fornecedor=p.fornecedor and d.codigo=p.codigo))::int ja ${sel}`, [p.o.dono, p.d.dono, forn, cod]);
    if (b.simular) return { ok: true, simulacao: true, marcados: pares.length, componentes, para_copiar: c.achados - c.ja, ja_no_destino: c.ja, destino: p.d.apelido };
    await q(`insert into fornecedores(dono_id, nome, estoque_auto, api_tipo, api_base, obs) select $2, f.nome, f.estoque_auto, f.api_tipo, f.api_base, f.obs from fornecedores f
        where f.dono_id=$1 and f.nome = any($3::text[]) on conflict (dono_id, nome) do nothing`, [p.o.dono, p.d.dono, [...new Set(forn)]]);
    const novos = await q(`insert into produtos(dono_id, codigo, fornecedor, nome, marca, linha, grupo, custo, estoque_fornecedor, multiplo, peso_kg, medidas, ean, ncm, cfop, origem, fotos, atualizado_em, estoque_auto, estoque_fornecedor_em, csosn, cest, tipo, composicao)
        select $2, p.codigo, p.fornecedor, p.nome, p.marca, p.linha, p.grupo, p.custo, p.estoque_fornecedor, p.multiplo, p.peso_kg, p.medidas, p.ean, p.ncm, p.cfop, p.origem, p.fotos, now(), p.estoque_auto, p.estoque_fornecedor_em, p.csosn, p.cest, p.tipo, p.composicao
        ${sel} on conflict (dono_id, fornecedor, codigo) do nothing returning codigo`, [p.o.dono, p.d.dono, forn, cod]);
    // vínculos de SKU dos códigos marcados (PP → código e SKU → código): é por eles que o anúncio se amarra ao produto
    const codigos = [...new Set(cod)];
    const pp = await q(`insert into pp_codigo(dono_id, pp, codigo) select $2, c.pp, c.codigo from pp_codigo c where c.dono_id=$1 and c.codigo = any($3::text[]) on conflict (dono_id, pp) do nothing returning pp`, [p.o.dono, p.d.dono, codigos]);
    const mapa = await q(`insert into sku_mapa(dono_id, sku, codigo, fornecedor, titulo, linha, carro, ano_ini, ano_fim, preco_planejado, origem)
        select $2, m.sku, m.codigo, m.fornecedor, m.titulo, m.linha, m.carro, m.ano_ini, m.ano_fim, m.preco_planejado, m.origem from sku_mapa m where m.dono_id=$1 and m.codigo = any($3::text[]) on conflict (dono_id, sku) do nothing returning sku`, [p.o.dono, p.d.dono, codigos]);
    return { ok: true, copiados: novos.length, ja_no_destino: c.ja, vinculos: pp.length + mapa.length, aviso: `${novos.length} produto(s) clonados para o cadastro de ${p.d.apelido}${componentes ? ` (com ${componentes} componente(s) de kit)` : ''}${c.ja ? `; ${c.ja} já existiam lá e não foram alterados` : ''}. ${pp.length + mapa.length} vínculo(s) de SKU clonados.` };
  },
};

// Quem põe chamada na fila do Mercado Livre acorda o motor da fila (função mlauth) logo depois de responder.
// O endereço sai do próprio endereço desta função (mesmo branch, outro slug); a chave é a de admin, só em variável.
async function acordarFila(req) {
  try {
    const host = new URL(req.url).host;
    if (!host.includes('-portal.compute.')) return;
    const chave = await seg('admin_key');
    if (!chave) return;
    const r = await fetch(`https://${host.replace('-portal.compute.', '-mlauth.compute.')}/worker`, { headers: { 'x-admin-key': chave } });
    await r.body?.cancel();
  } catch (e) { console.error('acordar fila', e.message); }
}
async function depoisDaResposta(req) {
  if (!filaMexida) return;
  filaMexida = false;
  const p = acordarFila(req);
  const ctx = globalThis.NEON_REQUEST_CONTEXT;
  if (typeof ctx?.waitUntil === 'function') { try { ctx.waitUntil(p); return; } catch { /* cai na espera curta */ } }
  await Promise.race([p, new Promise((r) => setTimeout(r, 400))]);
}
const servico = {
  async fetch(req) {
    const url = new URL(req.url);
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors(req) });
    try {
      if (url.pathname === '/api/login' && req.method === 'POST') {
        const { credential } = await req.json();
        let g;
        try { g = await verificarGoogle(String(credential || '')); } catch { return json(req, { erro: 'Login inválido.' }, 401); }
        const [u] = await q(`select id, nome from usuarios where ${EMAIL_NORM}=$1`, [normEmail(g.email)]);
        if (!u) return json(req, { erro: 'Este e-mail não tem acesso. Peça um convite ao dono da loja.' }, 403);
        if (!u.nome && g.name) await q('update usuarios set nome=$1 where id=$2', [g.name, u.id]);
        return json(req, { token: await assinar({ uid: u.id, exp: Date.now() + 12 * 3600e3 }), nome: u.nome || g.name });
      }
      if (url.pathname === '/interno/dfe') {
        // Só o agendador do Neon (que manda este cabeçalho, removido em chamada externa)
        // ou quem tiver a chave de admin. Aberta, qualquer um dispararia consultas na
        // SEFAZ ate ela bloquear a empresa por 1 hora.
        const chave = await seg('admin_key');
        const vinda = req.headers.get('x-admin-key') || '';
        const iguais = chave && vinda.length === chave.length && vinda.length > 0
          && crypto.timingSafeEqual(Buffer.from(vinda), Buffer.from(chave));
        if (!req.headers.get('x-neon-trigger-invocation-id') && !iguais) return json(req, { erro: 'nao autorizado' }, 401);
        return json(req, await dfeAuto());
      }
      if (url.pathname === '/interno/estoque') {
        // Mesma proteção da rota do DFe: só o agendador do Neon ou quem tem a chave de admin.
        const chave = await seg('admin_key');
        const vinda = req.headers.get('x-admin-key') || '';
        const iguais = chave && vinda.length === chave.length && vinda.length > 0
          && crypto.timingSafeEqual(Buffer.from(vinda), Buffer.from(chave));
        if (!req.headers.get('x-neon-trigger-invocation-id') && !iguais) return json(req, { erro: 'nao autorizado' }, 401);
        return json(req, await estoqueAuto());
      }
      const rota = ROTAS[`${req.method} ${url.pathname}`];
      if (!rota) return json(req, { ok: true, servico: 'Portal Peça & Pronto — API' });
      if (url.pathname === '/api/config') return json(req, await rota());
      const sess = await lerSessao((req.headers.get('authorization') || '').replace(/^Bearer /, ''));
      if (!sess) return json(req, { erro: 'login' }, 401);
      // usuário removido perde o acesso na hora, mesmo com sessão ainda válida
      if (!(await q('select 1 from usuarios where id=$1', [sess.uid])).length) return json(req, { erro: 'login' }, 401);
      const xl = req.headers.get('x-loja') || '';
      sess.loja = await escopoLojas(sess.uid, xl);
      return json(req, await rota(sess, url, req));
    } catch (e) {
      console.error(e);
      return json(req, { erro: 'falha' }, 500);
    }
  },
};

export default {
  async fetch(req) {
    try { return await servico.fetch(req); } finally { await depoisDaResposta(req); }
  },
};
