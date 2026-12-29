import crypto from 'node:crypto';
const DB = process.env.DATABASE_URL;
async function q(query, params = []) {
  const host = new URL(DB.replace(/^postgres(ql)?:/, 'https:')).hostname;
  const r = await fetch(`https://${host}/sql`, { method: 'POST', headers: { 'Neon-Connection-String': DB, 'content-type': 'application/json' }, body: JSON.stringify({ query, params }) });
  const j = await r.json(); if (!r.ok) throw new Error(j.message || 'erro sql'); return j.rows;
}
function sql(strings, ...vals) { let s = strings[0]; vals.forEach((v, i) => { s += '$' + (i + 1) + strings[i + 1]; }); return q(s, vals.map(v => v === null || v === undefined ? null : String(v))); }
const cfg = async (k) => (await sql`select valor from app_config where chave=${k}`)[0]?.valor;

// Trabalho que continua depois da resposta. O runtime do Neon publica o waitUntil em NEON_REQUEST_CONTEXT
// (é o que o pacote @neon/functions chama por baixo); fora dele, a promessa roda do mesmo jeito, só não é acompanhada.
const temDepois = () => typeof globalThis.NEON_REQUEST_CONTEXT?.waitUntil === 'function';
const depois = (p) => { try { globalThis.NEON_REQUEST_CONTEXT?.waitUntil?.(p); } catch { /* segue sem acompanhar */ } return p; };
const dorme = (ms) => new Promise((r) => setTimeout(r, ms));
const verdade = (v) => v === true || v === 't' || v === 'true';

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

const html = (t, s = 200) => new Response(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><body style="font-family:system-ui;padding:24px;max-width:560px"><h2>Peça &amp; Pronto · Integração ML</h2><p>${t}</p></body>`, { status: s, headers: { 'content-type': 'text/html; charset=utf-8' } });

const jsonOuNulo = (x) => { try { return x ? JSON.stringify(JSON.parse(x)) : null; } catch { return null; } };
const KEY = process.env.TOKEN_KEY; // chave de criptografia dos tokens (variável secreta da função)

async function salvarTokens(userId, access, refresh, expiresIn, escopo) {
  await sql`insert into ml_tokens(user_id,access_token,refresh_token,access_token_enc,refresh_token_enc,expira_em,escopo,atualizado_em)
            values(${userId},null,null,pgp_sym_encrypt(${access},${KEY}),pgp_sym_encrypt(${refresh},${KEY}),now()+make_interval(secs=>${expiresIn}),${escopo},now())
            on conflict (user_id) do update set access_token=null, refresh_token=null, access_token_enc=excluded.access_token_enc, refresh_token_enc=excluded.refresh_token_enc,
              expira_em=excluded.expira_em, escopo=coalesce(excluded.escopo, ml_tokens.escopo), atualizado_em=now()`;
}

async function trocarCodigo(code, base) {
  const clientId = await seg('ml_client_id');
  const secret = await seg('ml_client_secret');
  const redirect = (await seg('ml_redirect_uri')) || `${base}/callback`;
  if (!secret) return { erro: 'Secret Key não configurada: defina a variável secreta ML_CLIENT_SECRET na função.' };
  const body = new URLSearchParams({ grant_type: 'authorization_code', client_id: clientId, client_secret: secret, code, redirect_uri: redirect });
  const r = await fetch('https://api.mercadolibre.com/oauth/token', { method: 'POST', headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' }, body });
  const j = await r.json();
  if (!r.ok) return { erro: `ML respondeu ${r.status}: ${j.message || j.error || 'erro'}` };
  return { user_id: j.user_id, j };
}

const igual = (a, b) => { const x = Buffer.from(String(a || '')), y = Buffer.from(String(b || '')); return x.length === y.length && x.length > 0 && crypto.timingSafeEqual(x, y); };
const ehAdmin = async (req) => igual(req.headers.get('x-admin-key'), await seg('admin_key'));

async function tokenValido(userId, incluirDesconectada = false) {
  // migra tokens antigos em texto para a forma criptografada
  await sql`update ml_tokens set access_token_enc=pgp_sym_encrypt(access_token,${KEY}), refresh_token_enc=pgp_sym_encrypt(refresh_token,${KEY}), access_token=null, refresh_token=null where access_token is not null`;
  const t = (await sql`select user_id, pgp_sym_decrypt(access_token_enc,${KEY}) access_token, pgp_sym_decrypt(refresh_token_enc,${KEY}) refresh_token,
      (expira_em < now() + interval '10 minutes') as vence from ml_tokens where user_id in (select ml_user_id from lojas where desconectada_em is null or ${incluirDesconectada}::boolean) and (${userId}::bigint is null or user_id=${userId}::bigint) order by user_id limit 1`)[0];
  if (!t) throw new Error('conta não conectada');
  if (t.vence !== true && t.vence !== 't' && t.vence !== 'true') return t;
  const body = new URLSearchParams({ grant_type: 'refresh_token', client_id: await seg('ml_client_id'), client_secret: await seg('ml_client_secret'), refresh_token: t.refresh_token });
  const r = await fetch('https://api.mercadolibre.com/oauth/token', { method: 'POST', headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' }, body });
  const j = await r.json(); if (!r.ok) throw new Error('refresh falhou: ' + (j.message || r.status));
  await salvarTokens(j.user_id, j.access_token, j.refresh_token, j.expires_in, null);
  return { user_id: j.user_id, access_token: j.access_token };
}

// Fila de chamadas à API do ML: os jobs entram pelo banco (ml_jobs) e o motor da fila executa em ritmo controlado.
// O motor acorda por evento (notificação do ML, portal ou bot que acabou de enfileirar) e o cron do /worker é só a
// rede de segurança. Sem nada para fazer ninguém consulta o banco, e ele pode dormir (ver motor(), mais abaixo).
// Desconectar loja: revoga a autorização no ML (DELETE /users/{id}/applications/{app}) e apaga os tokens.
// Só roda se a loja continuar desconectada (se o dono reconectou antes, não revoga a conexão nova).
async function revogar(j) {
  const [l] = await sql`select 1 from lojas where ml_user_id=${j.ml_user_id} and desconectada_em is not null`;
  if (!l) { await sql`update ml_jobs set status='cancelado', resposta='loja reconectada antes da revogação', concluido_em=now() where id=${j.id}`; return; }
  let st = 0, txt = '';
  try {
    const t = await tokenValido(j.ml_user_id, true);
    const r = await fetch('https://api.mercadolibre.com' + j.caminho, { method: 'DELETE', headers: { authorization: 'Bearer ' + t.access_token, 'content-type': 'application/json' } });
    st = r.status; txt = await r.text();
  } catch (e) { txt = String(e.message || e); }
  await sql`delete from ml_tokens where user_id=${j.ml_user_id}`;
  await sql`update ml_jobs set status=${st >= 200 && st < 300 ? 'ok' : 'erro'}, http_status=${st || null}, resposta=${('tokens apagados; ML: ' + txt).slice(0, 2000)}, concluido_em=now() where id=${j.id}`;
}

// Cria ou atualiza a empresa da loja com os dados do Mercado Livre (/users/me) e vincula à loja.
// Campos que o ML informa são atualizados; número, complemento, regime (CRT), telefone e contato preenchidos à mão são mantidos.
async function importarEmpresa(ml, me) {
  const c = me.company || {}, idf = me.identification || {}, a = me.address || {};
  const so = (v, n) => String(v || '').replace(/\D/g, '').slice(0, n), tx = (v, n) => String(v || '').trim().replace(/\s+/g, ' ').slice(0, n);
  const doc = so(c.identification || idf.number, 14);
  const tipo = idf.type === 'CNPJ' || doc.length === 14 ? 'cnpj' : 'cpf';
  const cep = so(a.zip_code, 8);
  let via = {};
  if (cep.length === 8) { try { via = await (await fetch(`https://viacep.com.br/ws/${cep}/json/`)).json(); } catch { via = {}; } }
  const end = tx(a.address, 120), m = end.match(/^(.*?)[,\s]+(\d+[A-Za-z]?)\b\s*(.*)$/);
  const novo = tipo === 'cpf'
    ? { tipo: 'cpf', xNome: tx([me.first_name, me.last_name].filter(Boolean).join(' ') || me.nickname, 60) }
    : { tipo: 'cnpj', cnpj: doc, xNome: tx(c.corporate_name, 60), xFant: tx(c.brand_name, 60), ie: so(c.state_tax_id, 14), im: so(c.city_tax_id, 15),
        xLgr: tx(via.logradouro || (m ? m[1] : end), 60), nro: m ? tx(m[2], 60) : '', xCpl: m ? tx(m[3], 60) : '', xBairro: tx(via.bairro, 60),
        cMun: so(via.ibge, 7), xMun: tx(via.localidade || a.city, 60), UF: tx(via.uf || String(a.state || '').replace(/^BR-/, ''), 2), CEP: cep };
  const [loja] = await sql`select l.empresa_id, (select usuario_id from acessos where ml_user_id=l.ml_user_id and papel='dono' limit 1) dono from lojas l where l.ml_user_id=${ml}`;
  if (!loja || !loja.dono) return;
  let emp = loja.empresa_id ? (await sql`select id, dados from empresas where id=${loja.empresa_id}`)[0] : null;
  if (!emp && tipo === 'cnpj' && doc) emp = (await sql`select id, dados from empresas where dono_id=${loja.dono} and dados->>'cnpj'=${doc} order by id limit 1`)[0];
  const velho = emp ? (typeof emp.dados === 'string' ? JSON.parse(emp.dados) : emp.dados) || {} : {};
  const manter = ['nro', 'xCpl', 'crt', 'fone', 'email', 'contato'];
  const dados = { ...velho };
  for (const [k, v] of Object.entries(novo)) if (v !== '' && v != null && !(manter.includes(k) && velho[k])) dados[k] = v;
  if (dados.tipo === 'cnpj' && !dados.crt) dados.crt = 4;
  dados.origem = 'mercadolivre'; dados.importado_em = new Date().toISOString();
  if (emp) await sql`update empresas set dados=${JSON.stringify(dados)}::jsonb, atualizado_em=now() where id=${emp.id}`;
  else emp = (await sql`insert into empresas(dono_id, dados) values (${loja.dono}, ${JSON.stringify(dados)}::jsonb) returning id`)[0];
  await sql`update lojas set empresa_id=${emp.id} where ml_user_id=${ml}`;
}


// ===== Sincronização (somente leitura, GET pela fila; só lojas da lista app_config.sync_lojas) =====
const ITEM_ATTR = 'id,title,price,status,sub_status,available_quantity,sold_quantity,listing_type_id,seller_custom_field,permalink,thumbnail,category_id,catalog_listing,health,shipping,user_product_id,date_created,last_updated,attributes,pictures,variations,tags';
const ITEM_ATTR_BULK = ITEM_ATTR.split(',').map((a) => 'body.' + a).join(',');
async function lojasSync() { return String((await cfg('sync_lojas')) || '').split(',').map((x) => x.trim()).filter(Boolean); }
async function enfileirar(tipo, ml, caminho, ref = null) {
  // não duplica o mesmo GET pendente
  await sql`insert into ml_jobs(tipo, metodo, caminho, ml_user_id, referencia, status)
    select ${tipo}, 'GET', ${caminho}, ${ml}, ${ref}, 'pendente'
    where not exists (select 1 from ml_jobs where caminho=${caminho} and ml_user_id=${ml} and status in ('pendente','executando'))`;
}
// Envio do ML (drop_off, xd_drop_off, cross_docking...) só libera a etiqueta quando o XML da nota entra pelo próprio envio (docs: /shipments/{id}/invoice_data).
// Só enfileira quando o envio está ready_to_ship + invoice_pending e já existe nota de venda autorizada em produção para o pedido. Não emite nota nova.
const MODOS_NF_ENVIO = ['drop_off', 'xd_drop_off', 'cross_docking', 'fulfillment', 'xd_same_day'];
// Quantas vezes o portal tenta mandar o XML da nota ao ML antes de desistir e avisar.
const NF_TENTATIVAS = 3;
async function agendarNfEnvio(ml, pedidoId, envioId) {
  const [nf] = await sql`select id from nfe where pedido_id=${String(pedidoId)} and ambiente=1 and status='autorizada' and tipo='venda' order by id desc limit 1`;
  if (!nf) return false;
  await sql`insert into ml_jobs(tipo, referencia, metodo, caminho, corpo, status, ml_user_id)
    select 'nf_envio', ${String(pedidoId)}, 'POST', ${'/shipments/' + envioId + '/invoice_data/?siteId=MLB'}, ${JSON.stringify({ nfe_id: String(nf.id) })}::jsonb, 'pendente', ${ml}
    where not exists (select 1 from ml_jobs where tipo='nf_envio' and referencia=${String(pedidoId)}
      and (status in ('pendente','executando','ok') or (status='erro' and concluido_em > now() - interval '6 hours') or (status='bloqueado' and concluido_em > now() - interval '1 hour')))`;
  return true;
}
const skuDe = (it) => it.seller_custom_field || ((it.attributes || []).find((a) => a.id === 'SELLER_SKU') || {}).value_name || null;
async function gravarDescricao(j, texto) {
  const m = /^\/items\/(MLB\d+)\/description/.exec(j.caminho || ''); if (!m) return;
  const t = String(texto || '');
  await q(`update ml_itens set dados = jsonb_set(coalesce(dados,'{}'::jsonb), '{raiox}', coalesce(dados->'raiox','{}'::jsonb) || jsonb_build_object('descricao_tam', $3::int, 'descricao_em', now(), 'desc_brinde', $4::boolean, 'desc_codfab', $5::boolean)) where id=$1 and ml_user_id=$2::bigint`,
    [m[1], String(j.ml_user_id), t.length, /brinde/i.test(t), /c[oó]digo do fabricante/i.test(t)]);
}
async function gravarRaioX(j, d) {
  if (j.referencia === 'descricao' && d && typeof d === 'object') await gravarDescricao(j, d.plain_text ?? d.text ?? '');
  if (j.referencia === 'item' && d && d.id && String(d.seller_id) === String(j.ml_user_id)) {
    await gravarItens(j.ml_user_id, [d]);
    await q(`update ml_itens set dados = jsonb_set(coalesce(dados,'{}'::jsonb), '{raiox}', coalesce(dados->'raiox','{}'::jsonb) || jsonb_build_object('item_em', now())) where id=$1 and ml_user_id=$2::bigint`, [d.id, String(j.ml_user_id)]);
  }
  if (j.referencia === 'visitas_loja' && d && typeof d === 'object') {
    const m = /[?&]last=(\d+)/.exec(j.caminho || ''), tot = Array.isArray(d.results) ? d.results.reduce((t, x) => t + Number(x.total || 0), 0) : Number(d.total_visits);
    if (m && Number.isFinite(tot)) await q(`insert into loja_visitas(ml_user_id, janela, total, lido_em) values ($1::bigint, $2::int, $3::int, now()) on conflict (ml_user_id, janela) do update set total=excluded.total, lido_em=now()`, [String(j.ml_user_id), Number(m[1]), Math.round(tot)]);
  }
  if ((j.referencia === 'visitas' || j.referencia === 'visitas_lote') && d && typeof d === 'object') {
    // O caminho com intervalo de datas responde uma lista ([{item_id, total_visits}]); o antigo respondia um mapa
    // ({MLB123: 45}). Lê as duas formas para não depender do formato exato da resposta.
    const pares = d.item_id ? [[d.item_id, d.total_visits]] : Array.isArray(d)
      ? d.map((x) => [x && (x.item_id || x.id), x && (x.total_visits ?? x.total ?? x.visits)])
      : Object.entries(d).map(([id, v]) => [id, v && typeof v === 'object' ? (v.total_visits ?? v.total ?? v.visits) : v]);
    for (const [id, v] of pares) if (/^MLB\d+$/.test(String(id || '')) && Number.isFinite(Number(v)))
      await q(`update ml_itens set dados = jsonb_set(coalesce(dados,'{}'::jsonb), '{raiox}', coalesce(dados->'raiox','{}'::jsonb) || jsonb_build_object('visitas', $3::int, 'visitas_em', now(), 'visitas_dias', 30)) where id=$1 and ml_user_id=$2::bigint`, [id, String(j.ml_user_id), Number(v)]);
  }
}

async function gravarItens(ml, lista) {
  const rows = lista.filter(Boolean).map((it) => ({
    id: it.id, titulo: it.title, preco: it.price, status: it.status, sub_status: (it.sub_status || []).join(','), estoque: it.available_quantity,
    vendidos: it.sold_quantity, tipo_anuncio: it.listing_type_id, sku: skuDe(it), permalink: it.permalink, thumb: it.thumbnail, categoria: it.category_id,
    catalogo: !!it.catalog_listing, saude: it.health ?? null, frete_gratis: !!(it.shipping && it.shipping.free_shipping), user_product_id: it.user_product_id || null,
    criado: it.date_created, atualizado: it.last_updated,
    // fotos_urls: as fotos já vêm nesta mesma resposta (ITEM_ATTR pede pictures) e eram descartadas. Guardar não custa
    // chamada nenhuma e é o que permite editar a lista de fotos sem apagar as que já estão no ar.
    dados: { attributes: (it.attributes || []).map((a) => ({ id: a.id, v: a.value_name })), fotos: (it.pictures || []).length, fotos_urls: (it.pictures || []).map((p) => p.secure_url || p.url).filter(Boolean).slice(0, 12), variacoes: (it.variations || []).length, tags: it.tags || [], logistica: it.shipping && it.shipping.logistic_type },
  }));
  if (!rows.length) return 0;
  await q(`insert into ml_itens(id,ml_user_id,titulo,preco,status,sub_status,estoque,vendidos,tipo_anuncio,sku,permalink,thumb,categoria,catalogo,saude,frete_gratis,user_product_id,criado,atualizado,sincronizado_em,dados)
    select r.id,$2::bigint,r.titulo,r.preco,r.status,r.sub_status,r.estoque,r.vendidos,r.tipo_anuncio,r.sku,r.permalink,r.thumb,r.categoria,r.catalogo,r.saude,r.frete_gratis,r.user_product_id,r.criado,r.atualizado,now(),r.dados
    from jsonb_to_recordset($1::jsonb) r(id text,titulo text,preco numeric,status text,sub_status text,estoque int,vendidos int,tipo_anuncio text,sku text,permalink text,thumb text,categoria text,catalogo boolean,saude numeric,frete_gratis boolean,user_product_id text,criado timestamptz,atualizado timestamptz,dados jsonb)
    on conflict(id) do update set titulo=excluded.titulo,preco=excluded.preco,status=excluded.status,sub_status=excluded.sub_status,estoque=excluded.estoque,vendidos=excluded.vendidos,
    tipo_anuncio=excluded.tipo_anuncio,sku=excluded.sku,permalink=excluded.permalink,thumb=excluded.thumb,categoria=excluded.categoria,catalogo=excluded.catalogo,saude=excluded.saude,
    frete_gratis=excluded.frete_gratis,user_product_id=excluded.user_product_id,criado=excluded.criado,atualizado=excluded.atualizado,sincronizado_em=now(),dados=case when ml_itens.dados ? 'raiox' then excluded.dados || jsonb_build_object('raiox', ml_itens.dados->'raiox') else excluded.dados end`, [JSON.stringify(rows), String(ml)]);
  return rows.length;
}
async function gravarPedidos(ml, lista) {
  // Sem dados pessoais: do comprador fica só o ID.
  const rows = lista.map((o) => ({
    id: o.id, criado: o.date_created, fechado: o.date_closed, status: o.status, total: o.total_amount, pago: o.paid_amount,
    tarifa: (o.order_items || []).reduce((s, i) => s + Number(i.sale_fee || 0) * Number(i.quantity || 1), 0),
    itens: (o.order_items || []).map((i) => ({ id: i.item && i.item.id, titulo: i.item && i.item.title, sku: i.item && i.item.seller_sku, qtd: i.quantity, unit: i.unit_price, tarifa: i.sale_fee, tipo: i.listing_type_id })),
    envio_id: o.shipping && o.shipping.id || null, comprador_id: o.buyer && o.buyer.id || null, pack_id: o.pack_id || null, tags: o.tags || [],
    dados: { cancelamento: o.cancel_detail ? { motivo: o.cancel_detail.description || o.cancel_detail.code } : null, mediacoes: (o.mediations || []).map((m) => m.id), pagamentos: (o.payments || []).map((p) => ({ status: p.status, metodo: p.payment_type, parcelas: p.installments, valor: p.transaction_amount, frete_pago: p.shipping_cost, total_pago: p.total_paid_amount, reembolsado: p.transaction_amount_refunded, bandeira: p.payment_method_id, autorizacao: p.authorization_code })) },
  }));
  if (!rows.length) return 0;
  await q(`insert into ml_pedidos(id,ml_user_id,criado,fechado,status,total,pago,tarifa,itens,envio_id,comprador_id,pack_id,tags,sincronizado_em,dados)
    select r.id,$2::bigint,r.criado,r.fechado,r.status,r.total,r.pago,r.tarifa,r.itens,r.envio_id,r.comprador_id,r.pack_id,r.tags,now(),r.dados
    from jsonb_to_recordset($1::jsonb) r(id bigint,criado timestamptz,fechado timestamptz,status text,total numeric,pago numeric,tarifa numeric,itens jsonb,envio_id bigint,comprador_id bigint,pack_id bigint,tags jsonb,dados jsonb)
    on conflict(id) do update set fechado=excluded.fechado,status=excluded.status,total=excluded.total,pago=excluded.pago,tarifa=excluded.tarifa,itens=excluded.itens,envio_id=excluded.envio_id,pack_id=excluded.pack_id,tags=excluded.tags,sincronizado_em=now(),dados=excluded.dados || coalesce((select jsonb_object_agg(e.k, e.v) from jsonb_each(ml_pedidos.dados) e(k, v) where e.k in ('envio','faturamento','mensagens','nf_ml','operacao')), '{}'::jsonb)`, [JSON.stringify(rows), String(ml)]);
  // dados do comprador para a nota: pedido pago e recente, sem nota e ainda sem os dados, entra na fila (2 consultas de leitura); sem o usuário clicar em nada
  for (const r of rows) if (r.status === 'paid' && Date.now() - new Date(r.criado).getTime() < 15 * 864e5) {
    const [p] = await sql`select 1 ok from ml_pedidos where id=${r.id} and not (coalesce(dados,'{}'::jsonb) ? 'faturamento') and not exists (select 1 from nfe where pedido_id=${String(r.id)} and status in ('autorizada','enviando'))`;
    if (p) await enfileirar('sync_fat_pedido', ml, '/orders/' + r.id, String(r.id));
  }
  // mensagens do comprador (só leitura, sem marcar como lida): pedido pago e recente, sem leitura ou com leitura de mais de 1 hora
  for (const r of rows) if (r.status === 'paid' && Date.now() - new Date(r.criado).getTime() < 15 * 864e5) {
    const [p] = await sql`select 1 ok from ml_pedidos where id=${r.id} and (not (coalesce(dados,'{}'::jsonb) ? 'mensagens') or (dados->'mensagens'->>'lido_em')::timestamptz < now() - interval '1 hour') and coalesce(envio_status,'') <> 'delivered'`;
    if (p) await enfileirar('sync_msgs', ml, `/messages/packs/${r.pack_id || r.id}/sellers/${ml}?tag=post_sale&mark_as_read=false&limit=50`, String(r.id));
  }
  // custo do frete pago pelo vendedor (1 GET por envio, só os que ainda não têm)
  for (const r of rows) if (r.envio_id) {
    const [p] = await sql`select frete_vendedor from ml_pedidos where id=${r.id}`;
    if (p && p.frete_vendedor === null) await enfileirar('sync_envio', ml, '/shipments/' + r.envio_id + '/costs', String(r.id));
    // pedido pago e ainda não entregue: busca prazo, modo, etiqueta e rastreio
    if (r.status === 'paid' && !(r.tags || []).includes('delivered') && Date.now() - new Date(r.criado).getTime() < 45 * 864e5) await enfileirar('sync_envio_det', ml, '/shipments/' + r.envio_id, String(r.id));
  }
  return rows.length;
}
async function gravarPerguntas(ml, lista) {
  const rows = lista.map((x) => ({ id: x.id, item_id: x.item_id, texto: x.text, status: x.status, criada: x.date_created, resposta: x.answer && x.answer.text || null, respondida: x.answer && x.answer.date_created || null, comprador_id: x.from && x.from.id || null }));
  if (!rows.length) return 0;
  await q(`insert into ml_perguntas(id,ml_user_id,item_id,texto,status,criada,resposta,respondida,comprador_id,sincronizado_em)
    select r.id,$2::bigint,r.item_id,r.texto,r.status,r.criada,r.resposta,r.respondida,r.comprador_id,now()
    from jsonb_to_recordset($1::jsonb) r(id bigint,item_id text,texto text,status text,criada timestamptz,resposta text,respondida timestamptz,comprador_id bigint)
    on conflict(id) do update set status=excluded.status,resposta=excluded.resposta,respondida=excluded.respondida,sincronizado_em=now()`, [JSON.stringify(rows), String(ml)]);
  return rows.length;
}
async function gravarReclamacoes(ml, lista) {
  const rows = lista.filter((c) => c && c.id).map((c) => {
    const res = c.resolution || null;
    return { id: c.id, tipo: c.type, status: c.status, etapa: c.stage, motivo: c.reason_id, pedido_id: /^\d+$/.test(String(c.resource_id)) ? c.resource_id : null, criada: c.date_created, atualizada: c.last_updated,
      dados: { recurso: c.resource, acoes: ((c.players || []).find((p) => p.role === 'respondent') || {}).available_actions || [],
        acoes_comprador: ((c.players || []).find((p) => p.role === 'complainant') || {}).available_actions || [],
        resolucao: res ? { motivo: res.reason || null, decisao: res.decision || res.benefited || null, em: res.date_created || null, fechada_por: res.closed_by || null } : null,
        quantidade: c.claimed_quantity ?? null, tipo_qtd: c.quantity_type || null, relacionados: c.related_entities || [], versao: c.claim_version ?? null } };
  });
  if (!rows.length) return 0;
  // motivo por extenso: busca uma vez cada código novo (tabela reclamacao_motivos)
  const cods = [...new Set(rows.map((r) => r.motivo).filter(Boolean))];
  if (cods.length) { const ja = await q('select id from reclamacao_motivos where id = any($1::text[])', ['{' + cods.join(',') + '}']);
    for (const m of cods.filter((m) => !ja.some((x) => x.id === m))) await enfileirar('sync_motivo', ml, '/post-purchase/v1/claims/reasons/' + encodeURIComponent(m), m); }
  await q(`insert into ml_reclamacoes(id,ml_user_id,tipo,status,etapa,motivo,pedido_id,criada,atualizada,dados)
    select r.id,$2::bigint,r.tipo,r.status,r.etapa,r.motivo,r.pedido_id,r.criada,r.atualizada,r.dados
    from jsonb_to_recordset($1::jsonb) r(id bigint,tipo text,status text,etapa text,motivo text,pedido_id bigint,criada timestamptz,atualizada timestamptz,dados jsonb)
    on conflict(id) do update set status=excluded.status,etapa=excluded.etapa,atualizada=excluded.atualizada,dados=excluded.dados`, [JSON.stringify(rows), String(ml)]);
  return rows.length;
}

// ===== Avisos no Telegram (mesmo bot central) =====
// Quem recebe: a conversa ligada a um usuário do portal (bot_usuarios.usuario_id) recebe de todas as lojas em que ele é dono,
// sócio ou gerente. Conversa sem usuário ligado continua recebendo só a loja dela (bot_usuarios.ml_user_id).
// Cada pessoa liga e desliga os assuntos no próprio bot, com /avisos (bot_usuarios.avisos_off guarda os desligados).
// Os assuntos são os mesmos da lista ASSUNTOS em bot/index.mjs.
const ASSUNTO_DO_AVISO = { venda: 'vendas', pergunta: 'perguntas', reclamacao: 'reclamacoes', reclamacao_prazo: 'reclamacoes', anuncio: 'anuncios', margem: 'anuncios',
  estoque_min: 'estoque', contas: 'financeiro', resumo: 'resumo' };
async function chatsDoAviso(a) {
  return sql`select b.chat_id, (select count(*)::int from acessos x where x.usuario_id=b.usuario_id and x.papel in ('dono','socio','gerente')) lojas,
      (select l.apelido from lojas l where l.ml_user_id=${a.ml_user_id}::bigint) loja
    from bot_usuarios b where b.ativo and not (${ASSUNTO_DO_AVISO[a.tipo] || 'sistema'}::text = any(b.avisos_off)) and (
      (b.usuario_id is null and b.ml_user_id=${a.ml_user_id}::bigint)
      or exists (select 1 from acessos ac join lojas l on l.ml_user_id=ac.ml_user_id where ac.usuario_id=b.usuario_id and ac.papel in ('dono','socio','gerente')
        and (ac.ml_user_id=${a.ml_user_id}::bigint or (${a.tipo}::text='contas' and l.empresa_id=(select empresa_id from lojas where ml_user_id=${a.ml_user_id}::bigint)))))`;
}
const escH = (t) => String(t ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const brl = (v) => 'R$ ' + Number(v || 0).toFixed(2).replace('.', ',');
async function aviso(ml, tipo, chave, texto, botoes = null) {
  await sql`insert into avisos(ml_user_id, tipo, chave, texto, botoes) values(${ml}, ${tipo}, ${chave}, ${texto}, ${botoes ? JSON.stringify(botoes) : null}::jsonb) on conflict (chave) do nothing`;
}
async function enviarAvisos() {
  const lista = await sql`select * from avisos where enviado_em is null and tentativas < 5 order by id limit 20`;
  if (!lista.length) return 0;
  const token = await seg('telegram_bot_token');
  if (!token) return 0;
  let n = 0;
  for (const a of lista) {
    const chats = await chatsDoAviso(a);
    let ok = !chats.length; // ninguém para receber (ou todos desligaram o assunto): descarta
    for (const c of chats) {
      const r = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ chat_id: c.chat_id, text: (c.lojas > 1 && c.loja ? `🏬 <b>${escH(c.loja)}</b>\n` : '') + a.texto, parse_mode: 'HTML', disable_web_page_preview: true, ...(a.botoes ? { reply_markup: { inline_keyboard: a.botoes } } : {}) }) });
      if (r.ok) ok = true; else console.error('telegram', r.status);
    }
    if (ok) { await sql`update avisos set enviado_em=now() where id=${a.id}`; n++; } else await sql`update avisos set tentativas=tentativas+1 where id=${a.id}`;
  }
  return n;
}
// Regra permanente de margem: quando um custo muda, quem tem a regra ligada é avisado no Telegram.
// O aviso só conta o que mudou e manda abrir o portal — nada é reprecificado, por decisão do Tony.
// A conta de margem continua só na API; aqui não há cópia da fórmula.
async function avisoMargem(ml) {
  const [r] = await sql`select margem_min from regras_margem where ml_user_id=${ml} and ativa`;
  if (!r) return;
  const [loja] = await sql`select dono_id from lojas where ml_user_id=${ml}`;
  if (!loja) return;
  const [m] = await sql`select count(*)::int produtos, count(*) filter (where custo_depois > custo_antes)::int subiram, max(em) ultimo
    from produtos_custo_hist where dono_id=${loja.dono_id} and custo_antes is not null and em > now() - interval '24 hours'`;
  if (!m || !m.produtos) return;
  const [an] = await sql`select count(*)::int n from pp_codigo pc join ml_itens i on upper(split_part(i.sku, '_', 1)) = upper(pc.pp)
    where pc.dono_id=${loja.dono_id} and i.ml_user_id=${ml} and i.status='active'
      and pc.codigo in (select codigo from produtos_custo_hist where dono_id=${loja.dono_id} and custo_antes is not null and em > now() - interval '24 hours')`;
  const chave = 'margem:' + ml + ':' + new Date(m.ultimo).toISOString().slice(0, 13);
  await aviso(ml, 'margem', chave,
    `💰 <b>Custo mudou</b>\n${m.produtos} produto(s) mudaram de custo nas últimas 24 h${m.subiram ? `, <b>${m.subiram} para cima</b>` : ''}.\n`
    + `${an ? an.n : 0} anúncio(s) ativos dependem desses códigos.\n\n`
    + `Sua regra pede no mínimo <b>${String(r.margem_min).replace('.', ',')}%</b> de margem. Abra <b>Anúncios › Edição em massa</b> para ver a prévia e decidir.\n`
    + `<i>Nada foi reprecificado.</i>`);
}
async function avisosPerguntas(ml, lista) {
  for (const x of lista) if (x.status === 'UNANSWERED' && x.id) {
    const [it] = await sql`select titulo from ml_itens where id=${x.item_id}`;
    await aviso(ml, 'pergunta', 'pergunta:' + x.id, `❓ <b>Pergunta nova</b> #${x.id}\n${escH(it ? it.titulo : x.item_id)}\n\n“${escH(String(x.text || '').slice(0, 800))}”`,
      [[{ text: '🤖 Sugerir com IA', callback_data: 'psug:' + x.id }, { text: '✍️ Responder', callback_data: 'presp:' + x.id }], [{ text: 'Ignorar', callback_data: 'pign:' + x.id }]]);
  }
}
async function avisosPedidos(ml, lista) {
  for (const o of lista) {
    if (!o.id || o.status !== 'paid' || Date.now() - new Date(o.date_created).getTime() > 2 * 864e5) continue;
    const itens = (o.order_items || []).map((i) => `${i.quantity}× ${escH(i.item && i.item.title)}${i.item && i.item.seller_sku ? ` <code>${escH(i.item.seller_sku)}</code>` : ''}`).join('\n');
    const tarifa = (o.order_items || []).reduce((s, i) => s + Number(i.sale_fee || 0) * Number(i.quantity || 1), 0);
    await aviso(ml, 'venda', 'venda:' + o.id, `💰 <b>Venda nova</b> — ${brl(o.total_amount)}\n${itens}\nTarifa ML: ${brl(tarifa)}\nPedido ${o.id}`);
  }
}
async function avisosReclamacoes(ml, lista) {
  for (const c of lista) if (c.id && c.status === 'opened')
    await aviso(ml, 'reclamacao', 'reclamacao:' + c.id, `⚠️ <b>${c.type === 'returns' ? 'Devolução' : 'Reclamação'} aberta</b>\nPedido ${escH(c.resource_id)} · motivo ${escH(c.reason_id)}\nEtapa: ${escH(c.stage)}. Responda no Mercado Livre.`);
}
async function avisosItens(ml, lista) {
  for (const it of lista) if (it && it.id && ['under_review', 'inactive'].includes(it.status))
    await aviso(ml, 'anuncio', `anuncio:${it.id}:${it.status}:${(it.sub_status || []).join(',')}`, `🚩 <b>Anúncio ${it.status === 'under_review' ? 'em revisão' : 'inativo'}</b>\n${escH(it.title)}\n${it.id}${(it.sub_status || []).length ? ' · ' + escH(it.sub_status.join(', ')) : ''}`);
}
// Contas a pagar: uma mensagem por empresa por dia, a partir das 8h, com o que vence em 7, 3 e 1 dia, o que vence hoje e o que já venceu.
async function avisosContas(dia) {
  const l = await sql`select f.empresa_id::text emp, (select min(l.ml_user_id)::text from lojas l where l.empresa_id=f.empresa_id and l.desconectada_em is null) ml,
      f.descricao, f.valor::float valor, to_char(f.vencimento,'DD/MM') venc, (f.vencimento - ${dia}::date)::int dias
    from fin_lancamentos f where f.tipo='pagar' and f.status='aberto' and not f.excluido
      and (f.vencimento < ${dia}::date or (f.vencimento - ${dia}::date) in (0,1,3,7))
      and not exists (select 1 from avisos a where a.chave='contas:' || f.empresa_id || ':' || ${dia}::text)
    order by f.vencimento, f.id`;
  const por = {}; for (const x of l) if (x.ml) (por[x.emp] = por[x.emp] || []).push(x);
  for (const [emp, contas] of Object.entries(por)) {
    const quando = (d) => (d < 0 ? `🔴 venceu há ${-d} dia${d < -1 ? 's' : ''}` : d === 0 ? '🟠 <b>vence hoje</b>' : d === 1 ? '🟡 vence amanhã' : `vence em ${d} dias`);
    const linhas = contas.slice(0, 20).map((c) => `• ${escH(c.descricao)} — <b>${brl(c.valor)}</b>\n   ${c.venc}, ${quando(c.dias)}`);
    await aviso(contas[0].ml, 'contas', `contas:${emp}:${dia}`, `📅 <b>Contas a pagar</b> — ${brl(contas.reduce((s, c) => s + c.valor, 0))}\n${linhas.join('\n')}`
      + `${contas.length > 20 ? `\n… e mais ${contas.length - 20}` : ''}\n\nJá pagou? Dê baixa em Financeiro. Para ligar ou desligar avisos: /avisos`);
  }
}
async function avisosRotina() {
  const lojas = await lojasSync();
  const agora = new Date(Date.now() - 3 * 3600e3); // horário de Brasília
  const dia = agora.toISOString().slice(0, 10), hora = agora.getUTCHours();
  if (hora >= 8) { try { await avisosContas(dia); } catch (e) { console.error('avisos contas', e.message); } }
  for (const ml of lojas) {
    // erros da fila: no máximo um aviso por hora
    const [e] = await sql`select count(*)::int n from ml_jobs where ml_user_id=${ml} and status='erro' and concluido_em > now() - interval '1 hour'`;
    if (e.n > 0) await aviso(ml, 'fila', `fila:${ml}:${dia}:${hora}`, `🛠 <b>Fila do ML</b>: ${e.n} chamada(s) com erro na última hora. Veja em Fila e histórico no portal.`);
    // resumo do dia às 8h
    if (hora >= 8) {
      const [r] = await sql`select count(*) filter (where status<>'cancelled')::int vendas, coalesce(sum(total) filter (where status<>'cancelled'),0) fat,
          (select count(*)::int from ml_perguntas where ml_user_id=${ml} and status='UNANSWERED') perg,
          (select count(*)::int from ml_reclamacoes where ml_user_id=${ml} and status='opened') recl
          from ml_pedidos where ml_user_id=${ml} and criado >= (${dia}::date - 1)::timestamp at time zone 'America/Sao_Paulo' and criado < ${dia}::date::timestamp at time zone 'America/Sao_Paulo'`;
      await aviso(ml, 'resumo', `resumo:${ml}:${dia}`, `☀️ <b>Resumo de ontem</b>\nVendas: ${r.vendas} · ${brl(r.fat)}\nPerguntas sem resposta: ${r.perg}\nReclamações abertas: ${r.recl}`);
    }
  }
}

// Depois de um GET de sincronização: grava e, se houver, agenda a próxima página.
// Tira da lista do portal os anúncios que não apareceram na última varredura completa (sumiram do ML).
// Trava de segurança: se a varredura veio curta demais, não apaga nada — provavelmente ela falhou no meio.
async function limparSumidos(j) {
  const ml = j.ml_user_id, inicio = j.referencia;
  const [c] = await q(`select count(*)::int total, count(*) filter (where sincronizado_em < $2::timestamptz)::int sumidos
      from ml_itens where ml_user_id=$1`, [ml, inicio]);
  let resposta;
  if (!c.total || c.sumidos === 0) resposta = 'nada a tirar';
  else if (c.sumidos > c.total / 2) resposta = `varredura curta (${c.sumidos} de ${c.total}): nada foi tirado`;
  else {
    const r = await q(`delete from ml_itens where ml_user_id=$1 and sincronizado_em < $2::timestamptz returning id`, [ml, inicio]);
    resposta = `${r.length} anúncio(s) saíram da lista (sumiram do ML)`;
  }
  await sql`update ml_jobs set status='ok', resposta=${resposta}, concluido_em=now() where id=${j.id}`;
  return resposta;
}

async function posSync(j, d) {
  const ml = j.ml_user_id, u = new URL('https://x' + j.caminho);
  if (j.tipo === 'sync_itens_ids') {
    const ids = d.results || [];
    const chaveVarredura = 'sync_varredura_' + ml;
    // a primeira página da varredura marca a hora de início; o que não for visto até o fim saiu do ML
    if (!u.searchParams.get('scroll_id')) await sql`insert into app_config(chave, valor) values(${chaveVarredura}, ${new Date().toISOString()}) on conflict (chave) do update set valor=excluded.valor`;
    // marcar como visto não depende do detalhe: a própria varredura já lista todos os ids da loja
    const soMlb = ids.filter((x) => /^MLB\d+$/.test(x));
    if (soMlb.length) await q(`update ml_itens set sincronizado_em=now() where ml_user_id=$1 and id = any($2::text[])`, [ml, '{' + soMlb.join(',') + '}']);
    if (ids.length && d.scroll_id) { u.searchParams.set('scroll_id', d.scroll_id); await sql`insert into ml_jobs(tipo,metodo,caminho,ml_user_id,status) values('sync_itens_ids','GET',${u.pathname + u.search},${ml},'pendente')`; }
    // multiget novo do ML: /items/bulk?ids= (até 20 por chamada; o limite conta chamadas, não o tamanho da resposta)
    for (let i = 0; i < ids.length; i += 20) await enfileirar('sync_itens_det', ml, '/items/bulk?ids=' + ids.slice(i, i + 20).join(',') + '&attributes=' + ITEM_ATTR_BULK);
    // fim da varredura: a limpeza entra depois dos detalhes porque a fila respeita a ordem dos ids
    if (!(ids.length && d.scroll_id)) {
      const inicio = await cfg(chaveVarredura);
      if (inicio) await enfileirar('sync_itens_limpar', ml, '/sync_itens_limpar', inicio);
    }
    return 'ids ' + ids.length;
  }
  if (j.tipo === 'sync_itens_det') { const l = (Array.isArray(d) ? d : [d]).map((x) => (x && x.body) ? (x.code === undefined || x.code === 200 ? x.body : null) : x); await avisosItens(ml, l); return 'itens ' + await gravarItens(ml, l); }
  if (j.tipo === 'sync_pedidos') {
    const n = await gravarPedidos(ml, d.results || []);
    await avisosPedidos(ml, d.results || []);
    const off = Number(u.searchParams.get('offset') || 0), lim = Number(u.searchParams.get('limit') || 50), tot = (d.paging && d.paging.total) || 0;
    if (off + lim < tot && off + lim < 5000) { u.searchParams.set('offset', off + lim); await enfileirar('sync_pedidos', ml, u.pathname + u.search); }
    return 'pedidos ' + n + '/' + tot;
  }
  if (j.tipo === 'sync_pedido') { await avisosPedidos(ml, [d]); return 'pedidos ' + await gravarPedidos(ml, [d]); }
  // dados do comprador para a NF-e: 1) /orders/{id} dá o billing_info.id; 2) /orders/billing-info/MLB/{id} dá nome, documento e endereço.
  // O resultado fica em ml_pedidos.dados.faturamento só até a tela ler (a API apaga) e nunca no texto do job.
  if (j.tipo === 'sync_fat_pedido') {
    const bid = d && d.buyer && d.buyer.billing_info && d.buyer.billing_info.id;
    if (!bid) return 'pedido sem billing_info';
    await enfileirar('sync_fat_comprador', ml, '/orders/billing-info/MLB/' + bid, j.referencia);
    return 'billing_info localizado';
  }
  if (j.tipo === 'sync_msgs') {
    // conversa pós-venda: guarda só o necessário para mostrar no Despachar (quem escreveu, texto, quando)
    if (!j.referencia) return 'sem pedido';
    const eu = String(j.ml_user_id);
    const itens = (d.messages || []).map((m) => ({ id: m.id, de: String((m.from || {}).user_id) === eu ? 'eu' : 'comprador', de_id: String((m.from || {}).user_id || ''), texto: String(m.text || '').slice(0, 3500), em: (m.message_date || {}).created || (m.message_date || {}).received || null, ok: !m.message_moderation || ['clean', null, undefined].includes(m.message_moderation.status) }))
      .sort((x, y) => String(x.em).localeCompare(String(y.em)));
    const ult = itens[itens.length - 1];
    const ultComp = itens.filter((x) => x.de === 'comprador').pop();
    const msgs = { itens: itens.slice(-30), aguardando: !!ult && ult.de === 'comprador', responder_para: ultComp ? ultComp.de_id : null, max: d.seller_max_message_length || 350, bloqueio: (d.conversation_status || {}).substatus || null, lido_em: new Date().toISOString() };
    await q(`update ml_pedidos set dados = coalesce(dados,'{}'::jsonb) || jsonb_build_object('mensagens', $1::jsonb) where id=$2::bigint`, [JSON.stringify(msgs), j.referencia]);
    return itens.length + ' mensagem(ns)' + (msgs.aguardando ? ', comprador aguardando resposta' : '');
  }
  if (j.tipo === 'sync_fat_comprador') {
    const bi = (d && d.buyer && d.buyer.billing_info) || {}, id = bi.identification || {}, ad = bi.address || {}, tx = bi.taxes || {};
    const doc = String(id.number || '').replace(/\D/g, '');
    if (!doc || !j.referencia) return 'sem documento';
    const uf = String((ad.state && (ad.state.code || ad.state.name)) || '').slice(-2).toUpperCase();
    const contrib = /^contribuinte$/i.test(String((tx.taxpayer_type && tx.taxpayer_type.description) || ''));
    const dest = { doc, xNome: [bi.name, bi.last_name].map((x) => String(x || '').trim()).filter(Boolean).join(' ').slice(0, 60), ie: contrib ? String((tx.inscriptions && tx.inscriptions.state_registration) || '').replace(/\D/g, '') : '', email: '',
      end: { CEP: String(ad.zip_code || '').replace(/\D/g, ''), xLgr: String(ad.street_name || '').slice(0, 60), nro: String(ad.street_number || 'SN').slice(0, 60), xCpl: '', xBairro: String(ad.neighborhood || '').slice(0, 60), xMun: String(ad.city_name || '').slice(0, 60), UF: uf, cMun: '' } };
    await q(`update ml_pedidos set dados = coalesce(dados,'{}'::jsonb) || jsonb_build_object('faturamento', $1::jsonb) where id=$2::bigint`, [JSON.stringify(dest), j.referencia]);
    return 'dados do comprador gravados para a nota (' + (id.type || '') + ')';
  }
  if (j.tipo === 'sync_envio_det') {
    // detalhe do envio para a tela de Expedição: situação, prazo de despacho, modo, etiqueta e rastreio (só leitura)
    const so = d.shipping_option || {}, lt = d.lead_time || {}, h = d.status_history || {};
    const envio = { status: d.status || null, substatus: d.substatus || null, modo: d.logistic_type || d.mode || null, metodo: so.name || (lt.shipping_method || {}).name || null,
      prazo_despacho: (so.estimated_handling_limit || {}).date || (lt.estimated_handling_limit || {}).date || null,
      previsao_entrega: (so.estimated_delivery_time || {}).date || (so.estimated_delivery_final || {}).date || (lt.estimated_delivery_time || {}).date || null,
      custo_lista: so.list_cost ?? lt.list_cost ?? null, custo_cliente: so.cost ?? lt.cost ?? null,
      rastreio: d.tracking_number || null, transportadora: d.tracking_method || null, etiqueta_impressa: d.date_first_printed || null,
      enviado_em: h.date_shipped || null, entregue_em: h.date_delivered || null, atualizado: new Date().toISOString() };
    if (j.referencia) await q(`update ml_pedidos set envio_status=$1, envio_modo=coalesce($2, envio_modo), dados=coalesce(dados,'{}'::jsonb) || jsonb_build_object('envio', $3::jsonb) where id=$4::bigint`, [envio.status, envio.modo, JSON.stringify(envio), j.referencia]);
    // ainda não despachado: prazo máximo de despacho (SLA) do ML
    if (j.referencia && ['pending', 'handling', 'ready_to_ship'].includes(envio.status)) await enfileirar('sync_envio_sla', ml, '/shipments/' + d.id + '/sla', j.referencia);
    if (j.referencia && envio.status === 'ready_to_ship' && envio.substatus === 'invoice_pending' && MODOS_NF_ENVIO.includes(String(envio.modo || ''))) await agendarNfEnvio(ml, j.referencia, d.id);
    return 'envio ' + envio.status;
  }
  if (j.tipo === 'sync_envio_sla') {
    if (j.referencia && d.expected_date) await q(`update ml_pedidos set dados=jsonb_set(jsonb_set(coalesce(dados,'{}'::jsonb), '{envio,prazo_despacho}', to_jsonb($1::text), true), '{envio,sla}', to_jsonb($2::text), true) where id=$3::bigint and dados ? 'envio'`, [d.expected_date, d.status || '', j.referencia]);
    return 'sla ' + (d.status || '') + ' ' + (d.expected_date || '');
  }
  if (j.tipo === 'sync_envio') {
    const custo = ((d.senders || [])[0] || {}).cost;
    if (custo !== undefined && j.referencia) await sql`update ml_pedidos set frete_vendedor=${custo}, envio_modo=coalesce(envio_modo, ${d.gross_amount !== undefined ? 'me2' : null}) where id=${j.referencia}::bigint`;
    return 'frete ' + custo;
  }
  if (j.tipo === 'sync_perguntas') {
    const n = await gravarPerguntas(ml, d.questions || []);
    await avisosPerguntas(ml, d.questions || []);
    const off = Number(u.searchParams.get('offset') || 0), lim = Number(u.searchParams.get('limit') || 50), tot = d.total || 0;
    if (off + lim < tot && off + lim < 1000) { u.searchParams.set('offset', off + lim); await enfileirar('sync_perguntas', ml, u.pathname + u.search); }
    return 'perguntas ' + n + '/' + tot;
  }
  if (j.tipo === 'sync_pergunta') { await avisosPerguntas(ml, [d]); return 'perguntas ' + await gravarPerguntas(ml, [d]); }
  if (j.tipo === 'sync_reclamacao') return 'reclamacoes ' + await gravarReclamacoes(ml, [d]);
  if (j.tipo === 'sync_infracoes') {
    const l = d.infractions || [];
    if (l.length) await q(`insert into ml_infracoes (id, ml_user_id, item_id, criado, tipo_elemento, grupo, motivo, correcao, dados)
        select r.id, $1::bigint, r.item_id, r.criado::timestamptz, r.tipo_elemento, r.grupo, r.motivo, r.correcao, r.dados from jsonb_to_recordset($2::jsonb) r(id text, item_id text, criado text, tipo_elemento text, grupo text, motivo text, correcao text, dados jsonb)
        on conflict (id) do update set motivo=excluded.motivo, correcao=excluded.correcao, dados=excluded.dados, sincronizado_em=now()`, [ml, JSON.stringify(l.map((x) => {
        const w = (t) => ((x.wordings || []).find((y) => y.type === t) || {}).value || null;
        return { id: String(x.id), item_id: x.related_item_id || null, criado: x.date_created || null, tipo_elemento: x.element_type || null, grupo: x.filter_subgroup || null, motivo: x.reason || w('REASON'), correcao: x.remedy || w('REMEDY'), dados: x };
      }))]);
    const off = Number(u.searchParams.get('offset') || 0), lim = Number(u.searchParams.get('limit') || 20);
    if (l.length >= lim && off + lim < 500) { u.searchParams.set('offset', off + lim); await enfileirar('sync_infracoes', ml, u.pathname + u.search); }
    return 'infracoes ' + l.length;
  }
  if (j.tipo === 'sync_moderacao') {
    const m = Array.isArray(d) ? d[0] : d;
    await q(`insert into ml_itens_qualidade (item_id, ml_user_id, moderacao, mod_em) values ($1,$2,$3,now()) on conflict (item_id) do update set moderacao=excluded.moderacao, mod_em=now()`, [j.referencia, ml, JSON.stringify(m || null)]);
    return 'moderacao ' + j.referencia;
  }
  if (j.tipo === 'sync_performance') {
    // junta o que está pendente (status diferente de COMPLETED) em qualquer nível da resposta, com o texto do próprio ML
    const pend = [];
    const andar = (o, pai) => {
      if (!o || typeof o !== 'object') return;
      if (Array.isArray(o)) { o.forEach((x) => andar(x, pai)); return; }
      const w = o.wordings || {};
      const titulo = w.title || w.label || o.title || o.name || o.key || null;
      if (o.status && String(o.status).toUpperCase() !== 'COMPLETED' && titulo) pend.push({ titulo, grupo: pai, status: o.status, acao: w.link_label || w.description || null, link: w.link || o.link || null });
      for (const [k, v] of Object.entries(o)) if (v && typeof v === 'object' && k !== 'wordings') andar(v, titulo || pai);
    };
    andar(d.buckets || d.variables || d, null);
    await q(`insert into ml_itens_qualidade (item_id, ml_user_id, score, nivel, pendencias, perf, perf_em, perf_404) values ($1,$2,$3,$4,$5,$6,now(),false)
        on conflict (item_id) do update set score=excluded.score, nivel=excluded.nivel, pendencias=excluded.pendencias, perf=excluded.perf, perf_em=now(), perf_404=false`,
      [j.referencia, ml, d.score ?? null, d.level_wording || d.level || null, JSON.stringify(pend.slice(0, 40)), JSON.stringify(d)]);
    return 'performance ' + j.referencia + ' ' + (d.score ?? '');
  }
  if (j.tipo === 'sync_motivo') {
    const nome = d.detail || d.name || d.description || null;
    await q(`insert into reclamacao_motivos (id, nome, dados) values ($1,$2,$3) on conflict (id) do update set nome=excluded.nome, dados=excluded.dados, atualizado_em=now()`, [j.referencia || d.id, nome, JSON.stringify(d)]);
    return 'motivo ' + (j.referencia || d.id);
  }
  if (j.tipo === 'sync_reclamacoes') {
    const n = await gravarReclamacoes(ml, d.data || []);
    await avisosReclamacoes(ml, d.data || []);
    const off = Number(u.searchParams.get('offset') || 0), lim = Number(u.searchParams.get('limit') || 30), tot = (d.paging && d.paging.total) || 0;
    if (off + lim < tot && off + lim < 600) { u.searchParams.set('offset', off + lim); await enfileirar('sync_reclamacoes', ml, u.pathname + u.search); }
    return 'reclamacoes ' + n;
  }
  return '';
}
// Rotina diária das lojas rápidas (madrugada, 03:30 a 08:00, horário de São Paulo, uma vez por dia): relê todos os anúncios (rede de segurança para aviso perdido),
// e visitas da loja de 7 e 30 dias. Tudo só leitura, pela fila, e gravado no banco.
async function rotinaDiaria(ml) {
  const sp = new Date(Date.now() - 3 * 3600e3), min = sp.getUTCHours() * 60 + sp.getUTCMinutes(), hoje = sp.toISOString().slice(0, 10);
  if (min < 3 * 60 + 30 || min >= 8 * 60) return;
  const chave = 'rotina_diaria_' + ml;
  if ((await cfg(chave)) === hoje) return;
  await sql`insert into app_config(chave, valor) values (${chave}, ${hoje}) on conflict (chave) do update set valor=excluded.valor`;
  const todos = (await sql`select id from ml_itens where ml_user_id=${ml} and status in ('active','paused') order by sincronizado_em nulls first, id`).map((x) => x.id);
  for (let i = 0; i < todos.length; i += 20) await enfileirar('sync_itens_det', ml, '/items/bulk?ids=' + todos.slice(i, i + 20).join(',') + '&attributes=' + ITEM_ATTR_BULK);
  // Visitas por anúncio saíram da rotina: o Mercado Livre só aceita 1 anúncio por chamada e a data sem hora; em lote
  // de 20 eram centenas de chamadas com erro 400 por dia. Ficam as visitas da loja (2 chamadas) e a consulta sob demanda.
  for (const dias of [7, 30]) await enfileirar('consulta', ml, `/users/${ml}/items_visits/time_window?last=${dias}&unit=day`, 'visitas_loja');
}
// Notificações recebidas viram GETs na fila (só lojas liberadas para sincronizar) + rotina periódica.
async function agendarSync() {
  const lojas = await lojasSync();
  if (!lojas.length) return;
  // mensagens do comprador: lê sozinho os pedidos pagos recentes que ainda não foram lidos ou cuja leitura tem mais de 1 hora (sem depender de clique nem de regravar a venda)
  try {
    const pend = await q(`select p.id::text id, p.pack_id::text pack, p.ml_user_id::text ml from ml_pedidos p
      where p.ml_user_id::text = any($1::text[]) and p.status='paid' and p.criado > now() - interval '15 days' and coalesce(p.envio_status,'') <> 'delivered'
        and (not (coalesce(p.dados,'{}'::jsonb) ? 'mensagens') or (p.dados->'mensagens'->>'lido_em')::timestamptz < now() - interval '1 hour')
        and not exists (select 1 from ml_jobs j where j.tipo='sync_msgs' and j.referencia=p.id::text and (j.status in ('pendente','executando') or j.criado_em > now() - interval '10 minutes'))
      order by p.criado desc limit 20`, ['{' + lojas.join(',') + '}']);
    for (const r of pend) await enfileirar('sync_msgs', r.ml, `/messages/packs/${r.pack || r.id}/sellers/${r.ml}?tag=post_sale&mark_as_read=false&limit=50`, r.id);
  } catch (e) { console.error('agendar mensagens', e.message); }
  // dados do comprador para a nota: pedido pago e recente, sem nota e sem os dados, é lido sozinho a cada ciclo (a emissão já abre completa)
  try {
    const pf = await q(`select p.id::text id, p.ml_user_id::text ml from ml_pedidos p
      where p.ml_user_id::text = any($1::text[]) and p.status='paid' and p.criado > now() - interval '15 days'
        and not (coalesce(p.dados,'{}'::jsonb) ? 'faturamento')
        and not exists (select 1 from nfe n where n.pedido_id=p.id::text and n.tipo='venda' and n.status in ('autorizada','enviando'))
        and not exists (select 1 from ml_jobs j where j.tipo in ('sync_fat_pedido','sync_fat_comprador') and j.referencia=p.id::text and (j.status in ('pendente','executando') or j.criado_em > now() - interval '30 minutes'))
      order by p.criado desc limit 20`, ['{' + lojas.join(',') + '}']);
    for (const r of pf) await enfileirar('sync_fat_pedido', r.ml, '/orders/' + r.id, r.id);
  } catch (e) { console.error('agendar faturamento', e.message); }
  const ev = await q(`select id, topico, recurso, user_id from ml_eventos where not coalesce(processado,false) and user_id::text = any($1::text[]) order by id limit 200`, ['{' + lojas.join(',') + '}']);
  for (const e of ev) {
    const r = String(e.recurso || ''), ml = e.user_id;
    let m;
    if (e.topico === 'items' && (m = r.match(/^\/items\/(MLB\d+)$/))) await enfileirar('sync_itens_det', ml, '/items/' + m[1] + '?attributes=' + ITEM_ATTR);
    else if (e.topico === 'orders_v2' && (m = r.match(/^\/orders\/(\d+)$/))) await enfileirar('sync_pedido', ml, '/orders/' + m[1]);
    else if (e.topico === 'questions' && (m = r.match(/^\/questions\/(\d+)$/))) await enfileirar('sync_pergunta', ml, '/questions/' + m[1] + '?api_version=4');
    // aviso de envio: relê o envio do pedido na hora (só leitura); sem pedido conhecido, a varredura do pedido pega depois
    else if (e.topico === 'shipments' && (m = r.match(/shipments\/(\d+)/))) {
      const [pd] = await sql`select id::text id from ml_pedidos where ml_user_id=${ml} and envio_id::text=${m[1]} limit 1`;
      if (pd) await enfileirar('sync_envio_det', ml, '/shipments/' + m[1], pd.id);
    }
    // aviso de reclamação/devolução: relê a reclamação na hora (só leitura)
    else if (/claims/.test(String(e.topico || '')) && (m = r.match(/claims\/(\d+)/))) await enfileirar('sync_reclamacao', ml, '/post-purchase/v1/claims/' + m[1]);
    await sql`update ml_eventos set processado=true where id=${e.id}`;
  }
  // ações do vendedor com prazo nas próximas 48 h (reclamações e devoluções): aviso no Telegram, um por ação e dia
  const prazos = await q(`select r.id::text id, r.ml_user_id::text ml, r.tipo, r.pedido_id::text pedido, a->>'action' acao, a->>'due_date' prazo from ml_reclamacoes r cross join lateral jsonb_array_elements(coalesce(r.dados->'acoes','[]'::jsonb)) a
      where r.ml_user_id::text = any($1::text[]) and (a->>'mandatory')::boolean is true and a->>'due_date' is not null and (a->>'due_date')::timestamptz between now() and now() + interval '48 hours'`, ['{' + lojas.join(',') + '}']);
  for (const p of prazos) await aviso(p.ml, 'reclamacao_prazo', 'recl_prazo:' + p.id + ':' + p.acao + ':' + new Date().toISOString().slice(0, 10),
    `⏰ <b>Prazo de ${p.tipo === 'returns' ? 'devolução' : 'reclamação'}</b>\nPedido ${escH(p.pedido)} · ação: ${escH(p.acao)}\nVence ${escH(new Date(p.prazo).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' }))}. Resolva no Mercado Livre.`);
  // a cada 6 h: vendas dos últimos 3 dias, perguntas sem resposta e reclamações abertas (pega o que a notificação perdeu)
  // lojas da lista app_config.sync_rapido_lojas (padrão: Peça & Pronto) são varridas de hora em hora; as demais, a cada 6 h
  const rapidas = String((await cfg('sync_rapido_lojas')) || '3858226365').split(',').map((x) => x.trim()).filter(Boolean);
  for (const ml of lojas) {
    if (rapidas.includes(String(ml))) { try { await rotinaDiaria(ml); } catch (e) { console.error('rotinaDiaria', e.message); } }
    try { await avisoMargem(ml); } catch (e) { console.error('avisoMargem', e.message); }
    const intervalo = rapidas.includes(String(ml)) ? '1 hour' : '6 hours';
    const [rec] = await sql`select 1 from ml_jobs where ml_user_id=${ml} and tipo='sync_pedidos' and criado_em > now() - ${intervalo}::interval limit 1`;
    if (rec) continue;
    const de = new Date(Date.now() - 3 * 864e5).toISOString().slice(0, 10) + 'T00:00:00.000-03:00';
    await enfileirar('sync_pedidos', ml, `/orders/search?seller=${ml}&order.date_created.from=${encodeURIComponent(de)}&sort=date_desc&limit=50&offset=0`);
    await enfileirar('sync_perguntas', ml, `/questions/search?seller_id=${ml}&status=UNANSWERED&api_version=4&limit=50&offset=0`);
    await enfileirar('sync_reclamacoes', ml, `/post-purchase/v1/claims/search?player_role=respondent&player_user_id=${ml}&status=opened&limit=30&offset=0`);
    // reclamações já fechadas que ainda têm ação do vendedor com prazo (ex.: revisar a devolução): atualiza uma a uma
    const comAcao = await q(`select r.id::text id from ml_reclamacoes r where r.ml_user_id=$1::bigint and r.status <> 'opened' and exists (select 1 from jsonb_array_elements(coalesce(r.dados->'acoes','[]'::jsonb)) a where a->>'due_date' is not null and (a->>'due_date')::timestamptz > now())`, [String(ml)]);
    for (const x of comAcao) await enfileirar('sync_reclamacao', ml, '/post-purchase/v1/claims/' + x.id);
    // uma vez por dia: infrações dos últimos 90 dias, motivo da moderação dos anúncios em revisão (até 150) e qualidade (performance) de até 200 anúncios,
    // primeiro os que venderam nos últimos 90 dias e os que nunca foram lidos ou estão há mais de 7 dias sem atualizar
    const [inf] = await sql`select 1 from ml_jobs where ml_user_id=${ml} and tipo='sync_infracoes' and criado_em > now() - interval '24 hours' limit 1`;
    if (!inf) {
      await enfileirar('sync_infracoes', ml, `/moderations/infractions/${ml}?date_created_since=${new Date(Date.now() - 90 * 864e5).toISOString().slice(0, 10)}&limit=20&offset=0`);
      const rev = await q(`select i.id from ml_itens i left join ml_itens_qualidade g on g.item_id=i.id where i.ml_user_id=$1 and i.status='under_review' and (g.mod_em is null or g.mod_em < now() - interval '3 days') order by g.mod_em nulls first limit 150`, [ml]);
      for (const x of rev) await enfileirar('sync_moderacao', ml, '/moderations/last_moderation/' + x.id + '-ITM', x.id);
      const perf = await q(`select i.id from ml_itens i left join ml_itens_qualidade g on g.item_id=i.id
          left join (select x->>'id' item, count(*) n from ml_pedidos p, jsonb_array_elements(p.itens) x where p.ml_user_id=$1 and p.criado > now() - interval '90 days' group by 1) v on v.item=i.id
          where i.ml_user_id=$1 and i.status='active' and (g.perf_em is null or g.perf_em < now() - interval '7 days')
          order by coalesce(v.n,0) desc, g.perf_em nulls first limit 200`, [ml]);
      for (const x of perf) await enfileirar('sync_performance', ml, '/item/' + x.id + '/performance', x.id);
    }
    // a cada varredura (1 h na loja rápida, 6 h nas demais): atualiza o envio dos pedidos pagos ainda não entregues (últimos 45 dias)
    const pend = await sql`select id::text id, envio_id::text envio_id from ml_pedidos where ml_user_id=${ml} and status='paid' and not (tags ? 'delivered') and envio_id is not null and coalesce(envio_status,'') not in ('delivered','not_delivered','cancelled') and criado > now() - interval '45 days' limit 300`;
    for (const x of pend) await enfileirar('sync_envio_det', ml, '/shipments/' + x.envio_id, x.id);
  }
}

// O que vai depois da criação de um anúncio clonado. Devolve um resumo para a resposta do job.
async function complementosDoClone(j, novo) {
  let [rs] = await q(`select dados->'clone' clone from rascunhos where job_id=$1 and dados ? 'clone' limit 1`, [j.id]);
  // o portal grava o job no rascunho logo depois de criar o job; se a fila chegou antes, acha pelo SKU e pela loja de destino
  if (!rs && j.referencia) [rs] = await q(`select r.dados->'clone' clone from rascunhos r join lojas l on l.dono_id=r.dono_id where l.ml_user_id=$1::bigint and r.sku=$2 and r.dados->>'loja'=$1::text and r.dados ? 'clone' limit 1`, [String(j.ml_user_id), j.referencia]);
  const c = rs && rs.clone;
  if (!c || !novo || !novo.id) return 'sem complementos de clone';
  const por = async (tipo, ref, caminho, corpo) => q(`insert into ml_jobs(tipo, referencia, metodo, caminho, corpo, status, ml_user_id, usuario_id) values($1,$2,'POST',$3,$4::jsonb,'pendente',$5,$6)`, [tipo, ref, caminho, JSON.stringify(corpo), String(j.ml_user_id), j.usuario_id || null]);
  const feito = [];
  if (c.descricao) { await por('descricao', novo.id, '/items/' + novo.id + '/description?api_version=2', { plain_text: String(c.descricao).slice(0, 50000) }); feito.push('descrição'); }
  const prods = (Array.isArray(c.compat) ? c.compat : []).filter((x) => /^MLB\d{4,14}$/.test(String(x)));
  if (prods.length && novo.user_product_id) {
    for (let k = 0; k < prods.length; k += 200) await por('compat_aplicar', novo.id, '/user-products/' + novo.user_product_id + '/compatibilities', { domain_id: 'MLB-CARS_AND_VANS', category_id: novo.category_id, products: prods.slice(k, k + 200).map((id) => ({ id, creation_source: 'DEFAULT' })) });
    feito.push(prods.length + ' veículo(s)');
  }
  if (c.fiscal && typeof c.fiscal === 'object' && j.referencia) {
    const [ja] = await q(`select 1 from ml_jobs where tipo='fiscal_ml' and ml_user_id=$1 and referencia=$2 and status in ('ok','pendente','executando') limit 1`, [String(j.ml_user_id), j.referencia]);
    // loja no Lucro Presumido: o ML recusou o CSOSN e pediu regra tributária (400, código 10240). O Real tem o mesmo CRT 3 e segue a mesma trava
    const [normal] = await q(`select 1 from lojas l join empresas e on e.id=l.empresa_id where l.ml_user_id=$1::bigint
        and (e.dados->>'regime' in ('presumido','real') or (coalesce(e.dados->>'regime','')='' and e.dados->>'crt'='3')) limit 1`, [String(j.ml_user_id)]);
    if (normal && c.fiscal.tax_information && c.fiscal.tax_information.csosn) feito.push('fiscal não enviado (loja fora do Simples: o ML pede regra tributária)');
    else if (!ja) { await por('fiscal_ml', j.referencia, '/items/fiscal_information', { ...c.fiscal, sku: j.referencia }); feito.push('fiscal'); }
  }
  return 'clone: na fila ' + (feito.join(', ') || 'nada');
}
// Uma passada da fila. sync: transforma notificações em leituras e roda as rotinas periódicas. teto: quantas chamadas
// ainda cabem no minuto (quem calcula é o motor); sem teto, vale o lote inteiro de app_config.fila_lote_por_minuto.
async function worker({ sync = true, teto = null } = {}) {
  if (sync) {
    try { await agendarSync(); } catch (e) { console.error('agendarSync', e.message); }
    try { await avisosRotina(); await enviarAvisos(); } catch (e) { console.error('avisos', e.message); }
  }
  const lote = teto ?? Number((await cfg('fila_lote_por_minuto')) || 30);
  await sql`update ml_jobs set status='pendente' where status='executando' and iniciado_em < now() - interval '10 minutes'`;
  if (lote <= 0) return { executados: 0 };
  const jobs = await sql`update ml_jobs set status='executando', iniciado_em=now() where id in (
      select id from ml_jobs where status='pendente' and (tentar_apos is null or tentar_apos<=now()) order by (tipo in ('consulta','responder')) desc, (tipo='sync_itens_ids') desc, id limit ${lote} for update skip locked) returning *`;
  if (!jobs.length) return { executados: 0 };
  const lojasLiberadas = new Set((await sql`select ml_user_id from lojas where escrita_ativa`).map((x) => String(x.ml_user_id)));
  const tokens = {};
  // Trava de segurança: escrita no ML só com app_config.fila_escrita_ativa = 'sim' (Admin)
  const escritaLiberada = (await cfg('fila_escrita_ativa')) === 'sim';
  let ok = 0, erro = 0;
  const syncOk = await lojasSync();
  for (const j of jobs) {
    // chamada sem tipo (gravada à mão, fora do portal) derrubava a passada inteira e prendia as outras do lote: marca erro e segue
    if (!j.tipo) { await sql`update ml_jobs set status='erro', resposta='chamada sem tipo: não foi criada pelo portal', concluido_em=now() where id=${j.id}`; erro++; continue; }
    if (j.tipo === 'revogar') { await revogar(j); continue; }
    // POST que só consulta o catálogo de veículos (não altera nada no ML) não conta como escrita
    const leituraPost = j.metodo === 'POST' && /^\/(catalog_domains\/[A-Z0-9_-]+\/attributes\/[A-Z_]+\/top_values|catalog_compatibilities\/products_search\/(chunks|count_family_products))(\?|$)/.test(j.caminho);
    // a etiqueta é um GET, mas baixar marca o envio como impresso no ML: passa pelas travas de escrita
    const escrita = (j.metodo !== 'GET' && !leituraPost) || j.tipo === 'etiqueta_pdf';
    if (escrita && (!escritaLiberada || !lojasLiberadas.has(String(j.ml_user_id)))) {
      await sql`update ml_jobs set status='bloqueado', resposta=${!escritaLiberada ? 'escrita geral desligada no Admin' : 'escrita desta loja desligada'}, concluido_em=now() where id=${j.id}`;
      continue;
    }
    if (j.tipo.startsWith('sync_') && !syncOk.includes(String(j.ml_user_id))) {
      await sql`update ml_jobs set status='bloqueado', resposta='loja fora da lista de sincronização', concluido_em=now() where id=${j.id}`;
      continue;
    }
    // limpeza da varredura: só mexe no banco do portal, não chama o Mercado Livre
    if (j.tipo === 'sync_itens_limpar') { await limparSumidos(j); ok++; continue; }
    const t = tokens[j.ml_user_id] || (tokens[j.ml_user_id] = await tokenValido(j.ml_user_id));
    // foto do "antes" para auditoria e desfazer
    let antes = null;
    const alvo = escrita ? (j.caminho.match(/^\/(items|user-products)\/[A-Z0-9]+/) || [])[0] : null;
    if (alvo && j.metodo !== 'POST' || (alvo && /compatibilities/.test(j.caminho))) {
      const g = await fetch('https://api.mercadolibre.com' + (/compatibilities/.test(j.caminho) ? alvo + '/compatibilities' : alvo), { headers: { authorization: 'Bearer ' + t.access_token } });
      antes = g.ok ? await g.text() : null;
    }
    const init = { method: j.metodo, headers: { authorization: 'Bearer ' + t.access_token, 'content-type': 'application/json' } };
    if (j.corpo && j.metodo !== 'GET') init.body = typeof j.corpo === 'string' ? j.corpo : JSON.stringify(j.corpo);
    // nota fiscal de venda: anexa o XML autorizado (nfeProc) ao pedido, em multipart (docs: /packs/{pack_id}/fiscal_documents)
    if (j.tipo === 'nf_ml' || j.tipo === 'nf_envio') {
      const [nf] = await sql`select xml_enviado, xml_retorno, status from nfe where id=${(j.corpo || {}).nfe_id}::bigint`;
      const NSF = 'http://www.portalfiscal.inf.br/nfe';
      const prot = ((nf && nf.xml_retorno || '').match(/<protNFe[\s\S]*?<\/protNFe>/) || [])[0] || '';
      if (!nf || nf.status !== 'autorizada' || !prot) {
        await sql`update ml_jobs set status='erro', resposta='nota não autorizada ou sem protocolo', concluido_em=now() where id=${j.id}`;
        // repetir não resolve (é estado da nota no portal, não recusa do ML), então avisa de uma vez
        if (j.referencia) { try { await aviso(j.ml_user_id, 'nf_ml', 'nfml:' + j.referencia + ':' + j.id, `⚠️ <b>Nota fiscal não enviada ao Mercado Livre</b>\nPedido ${j.referencia}\nA nota não está autorizada ou está sem protocolo da SEFAZ.`); } catch (e) { console.error('aviso nf', e.message); } }
        erro++; continue;
      }
      const proc = `<?xml version="1.0" encoding="UTF-8"?><nfeProc xmlns="${NSF}" versao="4.00">${nf.xml_enviado}${prot.replace(/^<protNFe(?![^>]*xmlns=)/, `<protNFe xmlns="${NSF}"`)}</nfeProc>`;
      if (j.tipo === 'nf_envio') { init.headers = { authorization: 'Bearer ' + t.access_token, 'content-type': 'application/xml' }; init.body = proc; }
      else {
        const fd = new FormData(); fd.append('fiscal_document', new Blob([proc], { type: 'application/xml' }), 'nota_fiscal.xml');
        init.headers = { authorization: 'Bearer ' + t.access_token }; init.body = fd;
      }
    }
    // Título no modelo User Products: o texto fica na FAMÍLIA, não no item. O portal guarda só o user_product_id, então
    // a família é descoberta aqui — reaproveitando a leitura do "antes", sem chamada extra — e guardada em ml_itens.dados
    // para que a próxima edição de título deste anúncio custe uma chamada só.
    if (j.tipo === 'titulo_familia') {
      let fam = null;
      try { fam = antes ? (JSON.parse(antes).family_id ?? null) : null; } catch { fam = null; }
      if (!fam) {
        const up = (j.corpo || {}).user_product_id;
        const g = up ? await fetch('https://api.mercadolibre.com/user-products/' + up, { headers: { authorization: 'Bearer ' + t.access_token } }) : null;
        if (g && g.ok) { try { fam = (await g.json()).family_id ?? null; } catch { fam = null; } }
      }
      if (!fam) {
        await sql`update ml_jobs set status='erro', resposta='não foi possível descobrir a família (family_id) deste anúncio', concluido_em=now() where id=${j.id}`;
        erro++; continue;
      }
      await sql`update ml_itens set dados = coalesce(dados,'{}'::jsonb) || jsonb_build_object('family_id', ${String(fam)}) where id=${j.referencia}`;
      j.caminho = '/user-products-families/' + fam;
      init.body = JSON.stringify({ family_name: (j.corpo || {}).family_name });
    }
    const r = await fetch('https://api.mercadolibre.com' + j.caminho, init);
    // etiqueta: a resposta é um PDF binário; guarda no banco para reimprimir sem chamar o ML de novo
    let pdfBuf = null, txt;
    if (j.tipo === 'etiqueta_pdf') {
      const ab = Buffer.from(await r.arrayBuffer());
      if (r.ok && ab.subarray(0, 4).toString() === '%PDF') { pdfBuf = ab; txt = 'pdf ' + ab.length + ' bytes'; } else txt = ab.toString('utf8').slice(0, 2000);
    } else txt = await r.text();
    if (pdfBuf && j.referencia) {
      const envioId = (j.caminho.match(/shipment_ids=(\d+)/) || [])[1] || null;
      await sql`insert into etiquetas_envio (pedido_id, ml_user_id, envio_id, pdf) values (${j.referencia}::bigint, ${j.ml_user_id}::bigint, ${envioId}::bigint, decode(${pdfBuf.toString('hex')}, 'hex'))
        on conflict (pedido_id) do update set pdf=excluded.pdf, criado_em=now()`;
      if (envioId) { try { await enfileirar('sync_envio_det', j.ml_user_id, '/shipments/' + envioId, j.referencia); } catch (e) { console.error('etiqueta', e.message); } }
    }
    if (r.ok && j.tipo === 'nf_envio' && j.referencia) { try { await enfileirar('sync_envio_det', j.ml_user_id, j.caminho.split('?')[0].replace('/invoice_data/', '').replace(/\/$/, ''), j.referencia); } catch (e) { console.error('nf_envio', e.message); } }
    if (r.ok && (j.tipo === 'nf_ml' || j.tipo === 'nf_envio') && j.referencia) await sql`update ml_pedidos set dados = coalesce(dados,'{}'::jsonb) || jsonb_build_object('nf_ml', jsonb_build_object('em', now(), 'nfe_id', ${String((j.corpo || {}).nfe_id)}::text, 'via', ${j.tipo}::text)) where id=${j.referencia}::bigint`;
    if (r.ok && j.tipo === 'msg_enviar' && j.referencia) { try { await enfileirar('sync_msgs', j.ml_user_id, j.caminho.split('?')[0] + '?tag=post_sale&mark_as_read=false&limit=50', j.referencia); } catch (e) { console.error('msg_enviar', e.message); } }
    if (r.status === 429) {
      const n = Number(j.tentativas || 0) + 1;
      await sql`update ml_jobs set status='pendente', tentativas=${n}, tentar_apos=now()+make_interval(secs=>${Math.min(3600, 30 * 2 ** n + Math.floor(Math.random() * 30))}), http_status=429 where id=${j.id}`;
      erro++;
      // devolve à fila os jobs do lote que ainda não rodaram
      const resto = jobs.slice(jobs.indexOf(j) + 1).map((x) => x.id);
      if (resto.length) await q(`update ml_jobs set status='pendente', iniciado_em=null where id = any($1::bigint[])`, ['{' + resto.join(',') + '}']);
      break;
    }
    let extra = '';
    // Anúncio novo nasce ativo no ML; o tipo 'criar_pausado' pausa na mesma hora, antes de qualquer outra coisa.
    if (r.ok && j.tipo === 'criar_pausado') {
      const novo = JSON.parse(txt);
      const p = await fetch('https://api.mercadolibre.com/items/' + novo.id, { method: 'PUT', headers: init.headers, body: JSON.stringify({ status: 'paused' }) });
      extra = '\n--PAUSA ' + p.status + ': ' + (await p.text()).slice(0, 2000);
    }
    // Rascunho clonado de outra loja: o anúncio acabou de nascer, então a fila já recebe o que veio junto no clone
    // (descrição, compatibilidade e dados fiscais). São as mesmas chamadas do Cadastro via API, sob as mesmas travas.
    if (r.ok && (j.tipo === 'criar_pausado' || j.tipo === 'criar_ativo')) {
      try { extra += '\n--' + await complementosDoClone(j, JSON.parse(txt)); } catch (e) { console.error('clone', e.message); extra += '\n--falha ao enfileirar os complementos do clone: ' + String(e.message).slice(0, 300); }
    }
    if (r.ok && j.tipo.startsWith('sync_')) { try { extra = '\n--' + await posSync(j, JSON.parse(txt)); } catch (e) { console.error('sync', e.message); extra = '\n--falha ao gravar: ' + String(e.message).slice(0, 300); } }
    // Edição em massa aceita pelo ML: grava no portal o que o anúncio passou a ter. Sem isso ml_itens fica com o preço
    // velho e a próxima rodada de margem calcula em cima dele — aplicando o aumento duas vezes. O valor vem da resposta
    // do próprio ML (o PUT devolve o anúncio), e só cai no que foi enviado se a resposta não trouxer o campo.
    if (r.ok && String(j.tipo || '').startsWith('massa_') && j.referencia) {
      try {
        let it = null; try { it = JSON.parse(txt); } catch { it = null; }
        const env = j.corpo || {};
        const preco = it && it.price != null ? Number(it.price) : env.price != null ? Number(env.price) : null;
        const estoque = it && it.available_quantity != null ? Number(it.available_quantity) : env.available_quantity != null ? Number(env.available_quantity) : null;
        const status = it && it.status ? String(it.status) : env.status ? String(env.status) : null;
        const sub = it && Array.isArray(it.sub_status) ? it.sub_status.join(',') : null;
        const atualizado = it && it.last_updated ? String(it.last_updated) : null;
        // preco_portal guarda o último preço que o portal mandou. A sincronização depois sobrescreve `preco` com o que
        // o ML informa, então uma diferença entre os dois quer dizer que o preço foi mexido fora do portal.
        await sql`update ml_itens set preco=coalesce(${preco}::numeric, preco), estoque=coalesce(${estoque}::int, estoque),
            status=coalesce(${status}::text, status), sub_status=coalesce(${sub}::text, sub_status),
            preco_portal=coalesce(${preco}::numeric, preco_portal),
            preco_portal_em=case when ${preco}::numeric is null then preco_portal_em else now() end,
            atualizado=coalesce(${atualizado}::timestamptz, atualizado), sincronizado_em=now()
          where id=${j.referencia} and ml_user_id=${j.ml_user_id}`;
        extra += '\n--portal atualizado: ' + [preco != null ? 'preço ' + preco : null, estoque != null ? 'estoque ' + estoque : null, status ? 'status ' + status : null].filter(Boolean).join(', ');
      } catch (e) { console.error('massa', e.message); extra += '\n--falha ao atualizar o portal: ' + String(e.message).slice(0, 300); }
    }
    // Raio-X: guarda no banco o resultado da consulta (anúncio e visitas), para não consultar o ML de novo sem precisar
    if (r.ok && j.tipo === 'consulta' && syncOk.includes(String(j.ml_user_id))) { try { await gravarRaioX(j, JSON.parse(txt)); } catch (e) { console.error('raiox', e.message); } }
    // estoque enviado: anota no portal o que o ML passou a ter, para a previa nao repetir o envio.
    // available_quantity 0 pausa o anuncio no ML (substatus out_of_stock) e um valor > 0 o reativa.
    if (r.ok && j.tipo === 'ativar' && j.referencia) {
      // ativado_em marca que o portal ja subiu este anuncio uma vez. Dali em diante,
      // se ele aparecer pausado a mao, e pausa do Tony: o estoque nao reativa.
      await sql`update ml_itens set status='active', sub_status=null, ativado_em=coalesce(ativado_em, now()), sincronizado_em=now() where id=${j.referencia}`;
    }
    // descrição enviada: anota no portal o tamanho gravado (o anúncio deixa de contar como sem descrição)
    if (r.ok && j.tipo === 'descricao' && j.referencia) {
      const tx = String((j.corpo || {}).plain_text || '');
      await sql`update ml_itens set dados = jsonb_set(coalesce(dados,'{}'::jsonb), '{raiox}', coalesce(dados->'raiox','{}'::jsonb) || jsonb_build_object('descricao_tam', ${tx.length}::int, 'descricao_em', now(), 'desc_brinde', true, 'desc_codfab', false)) where id=${j.referencia} and ml_user_id=${j.ml_user_id}::bigint`;
    }
    if (r.ok && j.tipo === 'estoque' && j.referencia) {
      const qt = Number((j.corpo || {}).available_quantity ?? 0);
      await sql`update ml_itens set estoque=${qt}, status=${qt > 0 ? 'active' : 'paused'}, sincronizado_em=now() where id=${j.referencia}`;
    }
    if (r.ok && j.tipo === 'responder' && j.referencia) { await sql`update ml_perguntas set status='ANSWERED', respondida=now() where id=${j.referencia}::bigint`; await enfileirar('sync_pergunta', j.ml_user_id, '/questions/' + j.referencia + '?api_version=4'); }
    if (r.ok && j.tipo === 'importar_empresa') { try { await importarEmpresa(j.ml_user_id, JSON.parse(txt)); extra = '\n--empresa importada'; } catch (e) { console.error('importar', e); extra = '\n--falha ao importar empresa'; } }
    // 404 na leitura da descrição = o anúncio não tem descrição: grava tamanho 0 (não repete a chamada)
    const semDesc = !r.ok && r.status === 404 && j.tipo === 'consulta' && j.referencia === 'descricao';
    if (semDesc && syncOk.includes(String(j.ml_user_id))) { try { await gravarDescricao(j, ''); } catch (e) { console.error('desc', e.message); } }
    const semDado = semDesc || (!r.ok && r.status === 404 && (j.tipo === 'sync_performance' || j.tipo === 'sync_moderacao'));
    if (semDado && j.tipo === 'sync_performance') await q(`insert into ml_itens_qualidade (item_id, ml_user_id, perf_em, perf_404) values ($1,$2,now(),true) on conflict (item_id) do update set perf_em=now(), perf_404=true`, [j.referencia, j.ml_user_id]);
    if (semDado && j.tipo === 'sync_moderacao') await q(`insert into ml_itens_qualidade (item_id, ml_user_id, mod_em) values ($1,$2,now()) on conflict (item_id) do update set mod_em=now()`, [j.referencia, j.ml_user_id]);
    // XML da nota que falhou: o portal tenta de novo sozinho, espaçado, antes de desistir. Boa parte das recusas é
    // passageira e passa na segunda. Só avisa quando desiste, senão o Telegram vira spam a cada tentativa.
    const nfFalhou = !r.ok && !semDado && (j.tipo === 'nf_ml' || j.tipo === 'nf_envio') && !!j.referencia;
    const tentativaNf = Number(j.tentativas || 0) + 1;
    const vaiRepetir = nfFalhou && tentativaNf < NF_TENTATIVAS;
    if (vaiRepetir) await sql`update ml_jobs set status='pendente', tentativas=${tentativaNf}, tentar_apos=now()+make_interval(mins=>${tentativaNf * 5}), http_status=${r.status}, resposta=${(txt + extra).slice(0, 200000)} where id=${j.id}`;
    else await sql`update ml_jobs set status=${r.ok || semDado ? 'ok' : 'erro'}, http_status=${r.status}, resposta=${(j.tipo.startsWith('sync_') && r.ok ? extra.trim() : txt + extra).slice(0, 200000)}, concluido_em=now() where id=${j.id}`;
    if (nfFalhou && !vaiRepetir) {
      try { await aviso(j.ml_user_id, 'nf_ml', 'nfml:' + j.referencia + ':' + j.id, `⚠️ <b>Nota fiscal não chegou ao Mercado Livre</b>\nPedido ${j.referencia}\nResposta ${r.status} após ${tentativaNf} tentativa(s)\nReenvie em Notas fiscais, no bloco de pendentes.`); } catch (e) { console.error('aviso nf', e.message); }
    }
    if (escrita) await sql`insert into auditoria(ml_user_id,usuario_id,origem,job_id,metodo,caminho,antes,depois,corpo,http_status)
        values(${j.ml_user_id},${j.usuario_id},${j.tipo},${j.id},${j.metodo},${j.caminho},${jsonOuNulo(antes)}::jsonb,${r.ok ? jsonOuNulo(txt) : null}::jsonb,${j.corpo ? JSON.stringify(j.corpo) : null}::jsonb,${r.status})`;
    r.ok ? ok++ : erro++;
    await new Promise((res) => setTimeout(res, 300));
  }
  try { await enviarAvisos(); } catch (e) { console.error('avisos', e.message); }
  return { executados: jobs.length, ok, erro };
}

// ---------- motor da fila ----------
// Antes o cron chamava o /worker a cada minuto, o dia inteiro, e por isso o banco nunca dormia. Agora quem dispara é o
// evento. Um motor por vez (trava em app_config.fila_motor): ele roda passadas enquanto houver notificação sem tratar
// ou chamada pronta, respeitando o mesmo limite de chamadas por minuto de sempre (janela móvel de 60 s), e para assim
// que a fila esvazia. Chamada agendada para logo (nova tentativa de nota, espera de 429) ele aguarda sem tocar no banco.
const MOTOR = { orcamentoMs: 13 * 60e3, esperaMaxSeg: 14 * 60, vaziasMax: 6 };
async function motorPegar(id) {
  const r = await q(`insert into app_config(chave, valor) values('fila_motor', $1 || '|' || now()::text)
      on conflict (chave) do update set valor = excluded.valor
      where coalesce(app_config.valor, '') = '' or split_part(app_config.valor, '|', 2)::timestamptz < now() - interval '5 minutes'
      returning chave`, [id]);
  return r.length > 0;
}
const motorBater = async (id) => (await q(`update app_config set valor = $1 || '|' || now()::text where chave='fila_motor' and valor like $1 || '|%' returning chave`, [id])).length > 0;
const motorSoltar = (id) => q(`update app_config set valor='' where chave='fila_motor' and valor like $1 || '|%'`, [id]).catch((e) => console.error('motor soltar', e.message));
async function filaSituacao() {
  const lojas = await lojasSync();
  const [r] = await q(`select
      exists(select 1 from ml_jobs where status='pendente' and (tentar_apos is null or tentar_apos <= now())) prontos,
      exists(select 1 from ml_eventos where not coalesce(processado,false) and user_id::text = any($1::text[])) eventos,
      (select ceil(extract(epoch from min(tentar_apos) - now()))::int from ml_jobs where status='pendente' and tentar_apos > now()) espera,
      (select count(*)::int from ml_jobs where iniciado_em > now() - interval '60 seconds') usados`, ['{' + lojas.join(',') + '}']);
  return { prontos: verdade(r.prontos), eventos: verdade(r.eventos), espera: r.espera == null ? null : Number(r.espera), usados: Number(r.usados || 0) };
}
async function motor(base) {
  const id = crypto.randomUUID(), t0 = Date.now();
  let passes = 0, executados = 0, vazias = 0, ultSync = 0, primeira = true;
  for (;;) {
    if (!(await motorPegar(id))) return { ocupado: true, passes, executados };
    let fim = 'sem trabalho', dormir = 0;
    try {
      for (;;) {
        if (Date.now() - t0 > MOTOR.orcamentoMs) { fim = 'orcamento'; break; }
        const s = await filaSituacao();
        if (!primeira && !s.prontos && !s.eventos) {
          if (s.espera != null && s.espera <= MOTOR.esperaMaxSeg) {
            if (Date.now() - t0 + s.espera * 1000 < MOTOR.orcamentoMs) { fim = 'espera'; dormir = s.espera; } else fim = 'orcamento';
          }
          break;
        }
        const sync = primeira || s.eventos || Date.now() - ultSync >= 55e3;
        const teto = Math.max(0, Number((await cfg('fila_lote_por_minuto')) || 30) - s.usados);
        primeira = false;
        // o minuto já está cheio e não há notificação para tratar: espera a janela andar
        if (!sync && teto <= 0) { await dorme(10e3); if (!(await motorBater(id))) return { perdeu: true, passes, executados }; continue; }
        let r;
        try { r = await worker({ sync, teto }); } catch (e) { console.error('worker', e.message); r = { executados: 0 }; }
        passes++; executados += r.executados || 0;
        if (sync) ultSync = Date.now();
        if (r.executados > 0) vazias = 0; else if (teto > 0) vazias++;
        if (!(await motorBater(id))) return { perdeu: true, passes, executados };
        // havia vaga e nada andou, várias vezes seguidas: sai e deixa o cron tentar depois, em vez de girar em falso
        if (vazias >= MOTOR.vaziasMax) { fim = 'vazio'; break; }
        await dorme(r.executados > 0 ? 2e3 : 5e3);
      }
    } finally { await motorSoltar(id); }
    if (fim === 'espera') { await dorme(dormir * 1000 + 500); continue; }
    if (fim === 'vazio') return { passes, executados, fim };
    // conferência depois de soltar a trava: pega o que entrou enquanto este motor terminava (o chute de quem entrou achou a trava ocupada)
    let resta = false;
    try { const s = await filaSituacao(); resta = s.prontos || s.eventos || (fim === 'orcamento' && s.espera != null && s.espera <= MOTOR.esperaMaxSeg); } catch (e) { console.error('motor conferencia', e.message); }
    if (!resta) return { passes, executados, fim };
    if (fim !== 'orcamento') continue;
    // acabou o tempo desta invocação e ainda há fila: passa o bastão para uma invocação nova
    try {
      const chave = await seg('admin_key');
      if (chave && base) await Promise.race([fetch(base + '/worker', { headers: { 'x-admin-key': chave } }).then((x) => x.body?.cancel()), dorme(3000)]);
    } catch (e) { console.error('motor bastao', e.message); }
    return { passes, executados, fim, continua: true };
  }
}
// De madrugada (0h às 6h de Brasília) o cron só passa na hora cheia. Notificação do ML e uso do portal continuam
// acordando o motor na hora; isto só vale para a chamada do agendador.
function cronPulaAgora() {
  const sp = new Date(Date.now() - 3 * 3600e3);
  return sp.getUTCHours() < 6 && sp.getUTCMinutes() >= 15;
}

export default async function handler(req) {
  const url = new URL(req.url);
  const base = `${url.protocol}//${url.host}`;
  try {
    if (url.pathname === '/api') {
      if (!(await ehAdmin(req))) return new Response('nao autorizado', { status: 401 });
      const path = url.searchParams.get('path') || '/users/me';
      const t = await tokenValido(url.searchParams.get('user'));
      const init = { method: req.method === 'GET' ? 'GET' : req.method, headers: { authorization: 'Bearer ' + t.access_token, 'content-type': 'application/json' } };
      if (req.method !== 'GET') init.body = await req.text();
      const r = await fetch('https://api.mercadolibre.com' + path, init);
      return new Response(await r.text(), { status: r.status, headers: { 'content-type': 'application/json' } });
    }
    if (req.method === 'GET' && url.pathname === '/callback') {
      const code = url.searchParams.get('code');
      const state = url.searchParams.get('state') || '';
      if (!code) return html('Nenhum código recebido do Mercado Livre.', 400);
      // Proteção contra falsificação: o pedido de conexão tem de ter saído do portal (state de uso único, válido por 10 minutos).
      const [st] = await sql`delete from ml_oauth_state where state=${state} and criado_em > now() - interval '10 minutes' returning usuario_id`;
      if (!st) return html('Pedido de conexão inválido ou expirado. Comece de novo pelo portal.', 403);
      const r = await trocarCodigo(code, base);
      if (r.erro) { console.error('callback', r.erro); return html('Não deu certo conectar a conta. Tente de novo pelo portal.', 500); }
      const uid = st.usuario_id, ml = r.user_id;
      const [loja] = await sql`select dono_id from lojas where ml_user_id=${ml}`;
      if (loja) {
        // loja já cadastrada: só quem é dono dela pode reconectar
        const [ok] = await sql`select 1 from acessos where usuario_id=${uid} and ml_user_id=${ml} and papel in ('dono','socio')`;
        if (!ok) return html('Esta conta do Mercado Livre já pertence a outra pessoa no portal.', 403);
      } else {
        // loja nova: quem conectou vira o dono
        const [d] = await sql`insert into donos(nome) select coalesce(nome, email) from usuarios where id=${uid} returning id`;
        await sql`insert into lojas(ml_user_id, dono_id) values(${ml}, ${d.id})`;
        await sql`insert into acessos(usuario_id, ml_user_id, papel, concedido_por) values(${uid}, ${ml}, 'dono', ${uid})`;
      }
      await sql`update ml_jobs set status='cancelado', resposta='loja reconectada', concluido_em=now() where ml_user_id=${ml} and tipo='revogar' and status='pendente'`;
      await sql`update lojas set desconectada_em=null where ml_user_id=${ml}`;
      await salvarTokens(ml, r.j.access_token, r.j.refresh_token, r.j.expires_in, r.j.scope);
      // nome da loja (apelido no ML) para aparecer no portal
      try { const me = await (await fetch('https://api.mercadolibre.com/users/me', { headers: { authorization: 'Bearer ' + r.j.access_token } })).json();
        if (me && me.nickname) await sql`update lojas set apelido=${String(me.nickname).slice(0, 80)} where ml_user_id=${ml}`;
        if (me && me.id) await importarEmpresa(ml, me); } catch (e) { console.error('apelido/empresa', e); }
      return html('Conta do Mercado Livre conectada com sucesso. Pode fechar esta página.');
    }
    if (url.pathname === '/worker') {
      // Neon remove qualquer cabeçalho X-Neon-* vindo de fora: este só existe em chamada real do agendador.
      const doCron = !!req.headers.get('x-neon-trigger-invocation-id');
      if (!doCron && !(await ehAdmin(req))) return new Response('nao autorizado', { status: 401 });
      if (doCron && cronPulaAgora()) return Response.json({ ok: true, pulado: 'madrugada' });
      const rodando = motor(base).catch((e) => { console.error('motor', e); return { erro: true }; });
      // com waitUntil a resposta sai na hora e o motor segue; sem ele, a chamada fica aberta até o motor terminar
      if (temDepois()) { depois(rodando); return Response.json({ ok: true, motor: 'iniciado' }); }
      return Response.json(await rodando);
    }
    if (req.method === 'POST') {
      const bruto = await req.text();
      if (bruto.length > 5000) return new Response('ok');
      let p; try { p = JSON.parse(bruto); } catch { return new Response('ok'); }
      // Só grava notificação do nosso aplicativo e de loja cadastrada (o ML exige resposta 200 mesmo assim).
      if (!/^\d{1,20}$/.test(String(p.user_id)) || !/^\d{1,20}$/.test(String(p.application_id))) return new Response('ok');
      // O client_id vem da variavel da funcao (seg), nao de app_config: a linha do banco
      // foi apagada na migracao dos segredos e esta comparacao passou a descartar
      // silenciosamente TODA notificacao do ML.
      const appId = await seg('ml_client_id');
      const valida = !!appId && String(p.application_id) === String(appId)
        && (await sql`select 1 from lojas where ml_user_id=${p.user_id}::bigint and desconectada_em is null`.catch(() => [])).length > 0;
      if (!valida) return new Response('ok');
      // O ML exige HTTP 200 em até 500 ms: a gravação corre em paralelo e a resposta sai no máximo em 300 ms.
      const grava = sql`insert into ml_eventos(topico,recurso,user_id,payload) values(${p.topic || null},${p.resource || null},${p.user_id || null},${JSON.stringify(p)})`.catch((e) => console.error('evento', e));
      // gravou o aviso, acorda o motor da fila: venda, pergunta e devolução são lidas na hora, sem esperar o cron
      depois(grava.then(() => motor(base)).catch((e) => console.error('motor evento', e)));
      await Promise.race([grava, new Promise((r) => setTimeout(r, 300))]);
      return new Response('ok');
    }
    if (url.pathname === '/status') {
      if (!(await ehAdmin(req))) return new Response('nao autorizado', { status: 401 });
      const t = await sql`select user_id, expira_em, atualizado_em from ml_tokens`;
      const e = await sql`select count(*)::int n from ml_eventos`;
      return Response.json({ conectado: t.length > 0, contas: t, eventos: e[0].n });
    }
    return html('Serviço ativo.');
  } catch (e) {
    console.error(e);
    return html('Erro interno.', 500);
  }
}
