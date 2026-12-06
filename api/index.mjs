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
async function empresaDo(uid, id) {
  const [e] = await q('select id, dados from empresas where id=$1 and dono_id=$2', [id, uid]);
  return e || null;
}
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
    const ids = (await lojasDo(u.uid)).map((l) => l.id);
    return q(`select e.id, e.recebido_em, e.enviado_por, e.codigo, e.ean, e.texto_original, e.tipo, e.montadora, e.veiculos, e.ano_ini, e.ano_fim, e.portas,
              e.comprimento_m, e.perfil, e.linha, e.confianca, e.status
              from etiquetas e join bot_usuarios b on b.chat_id=e.chat_id
              where b.ml_user_id = any($1::bigint[]) order by e.recebido_em desc limit 200`, [ids]);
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
    return q(`select c.id, c.empresa_id::text empresa, c.nome_arquivo, c.titular, c.cnpj, c.valido_de, c.valido_ate, c.enviado_em, c.ativo, us.nome enviado_por
              from certificados c join empresas e on e.id=c.empresa_id left join usuarios us on us.id=c.enviado_por where e.dono_id=$1 order by c.id desc limit 30`, [u.uid]);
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
    const emps = await q('select id::text, dados, atualizado_em from empresas where dono_id=$1 order by id', [u.uid]);
    const lojas = (await lojasDo(u.uid)).filter((l) => l.papel === 'dono');
    const vinc = lojas.length ? await q('select ml_user_id::text id, empresa_id::text empresa from lojas where ml_user_id = any($1::bigint[])', [lojas.map((l) => l.id)]) : [];
    const certs = await q(`select distinct on (c.empresa_id) c.empresa_id::text empresa, c.valido_ate from certificados c join empresas e on e.id=c.empresa_id where e.dono_id=$1 and c.ativo order by c.empresa_id, c.id desc`, [u.uid]);
    return {
      empresas: emps.map((e) => ({ id: e.id, dados: e.dados, situacao: empresaCompleta(e.dados), certificado: certs.find((c) => c.empresa === e.id) || null })),
      lojas: lojas.map((l) => ({ id: l.id, apelido: l.apelido, empresa: vinc.find((v) => v.id === l.id)?.empresa || null })),
    };
  },
  async 'POST /api/empresas'(u, url, req) {
    const b = await req.json();
    const d = (v, n) => String(v || '').replace(/\D/g, '').slice(0, n);
    const txt = (v, n) => String(v || '').trim().replace(/\s+/g, ' ').slice(0, n);
    const dados = b.tipo === 'cpf'
      ? { tipo: 'cpf', xNome: txt(b.xNome, 60) }
      : { tipo: 'cnpj', cnpj: d(b.cnpj, 14), xNome: txt(b.xNome, 60), xFant: txt(b.xFant, 60), ie: d(b.ie, 14), crt: [1, 2, 3, 4].includes(+b.crt) ? +b.crt : 4,
          xLgr: txt(b.xLgr, 60), nro: txt(b.nro, 60), xCpl: txt(b.xCpl, 60), xBairro: txt(b.xBairro, 60), cMun: d(b.cMun, 7), xMun: txt(b.xMun, 60), UF: 'SP', CEP: d(b.CEP, 8),
          fone: d(b.fone, 14), email: txt(b.email, 60), contato: txt(b.contato, 60) };
    if (dados.xNome.length < 2) return { erro: 'Informe ao menos o nome / razão social.' };
    if (dados.cMun && !dados.cMun.startsWith('35')) return { erro: 'Por enquanto só empresas de SP.' };
    let id = b.id;
    if (id) {
      if (!(await empresaDo(u.uid, id))) return { erro: 'Empresa não encontrada.' };
      await q('update empresas set dados=$1, atualizado_em=now() where id=$2 and dono_id=$3', [JSON.stringify(dados), id, u.uid]);
    } else {
      [{ id }] = await q('insert into empresas(dono_id, dados) values ($1,$2) returning id::text', [u.uid, JSON.stringify(dados)]);
    }
    return { ok: true, id: String(id), situacao: empresaCompleta(dados) };
  },
  async 'POST /api/lojas/vincular'(u, url, req) {
    const b = await req.json();
    const loja = (await lojasDo(u.uid)).find((l) => l.id === String(b.loja) && l.papel === 'dono');
    if (!loja) return { erro: 'Só o dono da loja pode vincular.' };
    if (b.empresa && !(await empresaDo(u.uid, b.empresa))) return { erro: 'Empresa não encontrada.' };
    await q('update lojas set empresa_id=$1 where ml_user_id=$2', [b.empresa || null, loja.id]);
    return { ok: true };
  },
  async 'GET /api/nfe'(u) {
    return q(`select n.id, n.empresa_id::text empresa, n.criado_em, n.ambiente, n.serie, n.numero, n.chave, n.status, n.cstat, n.xmotivo, n.protocolo
              from nfe n join empresas e on e.id=n.empresa_id where e.dono_id=$1 order by n.id desc limit 20`, [u.uid]);
  },
  async 'GET /api/nfe/xml'(u, url) {
    const [n] = await q(`select n.xml_enviado, n.xml_retorno, n.protocolo, n.status, n.ambiente from nfe n join empresas e on e.id=n.empresa_id where n.id=$1 and e.dono_id=$2`, [url.searchParams.get('id'), u.uid]);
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
  async 'POST /api/ml/conectar'(u) {
    // pedido de conexão com o ML: state de uso único, válido por 10 minutos, amarrado a quem está logado
    const state = crypto.randomBytes(24).toString('base64url');
    await q("delete from ml_oauth_state where criado_em < now() - interval '1 day'");
    await q('insert into ml_oauth_state (state, usuario_id) values ($1, $2)', [state, u.uid]);
    const cid = await cfg('ml_client_id'), redir = await cfg('ml_redirect_uri');
    return { url: 'https://auth.mercadolivre.com.br/authorization?' + new URLSearchParams({ response_type: 'code', client_id: cid, redirect_uri: redir, state }) };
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
        let g;
        try { g = await verificarGoogle(String(credential || '')); } catch { return json(req, { erro: 'Login inválido.' }, 401); }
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
      // usuário removido perde o acesso na hora, mesmo com sessão ainda válida
      if (!(await q('select 1 from usuarios where id=$1', [sess.uid])).length) return json(req, { erro: 'login' }, 401);
      return json(req, await rota(sess, url, req));
    } catch (e) {
      console.error(e);
      return json(req, { erro: 'falha' }, 500);
    }
  },
};
