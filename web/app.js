// Portal Peça & Pronto — fase 1: login Google + telas de leitura com dados reais.
const API = 'https://br-super-snow-bedc2d1d-portal.compute.c-9.us-east-2.aws.neon.tech';
const MOCK = 'https://claude.ai/artifact/WmUS8b3kWbtGDNQa6Bj6gK';

const guardar = { get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch {} }, del(k) { try { localStorage.removeItem(k); } catch {} } };
const MASSA_MAX = 500; // mesmo teto da rota /api/massa na API
let TOKEN = guardar.get('pp_token');
let EU = null;

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const fornTxt = (i) => i.codigo_fornecedor ? ` - ${esc(String(i.fornecedor || "Fornecedor").replace(/([a-z])([A-Z])/g, "$1 $2"))}: COD FABR ${esc(i.codigo_fornecedor)}` : "";
const dt = (s) => (s ? new Date(s).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }) : '—');
// etiqueta "atualizado às" por página: hora da última leitura completa do ML (as mudanças chegam por aviso do ML em minutos)
const ASSUNTO_TELA = { painel: ['pedidos', 'itens'], opdia: ['pedidos', 'envios'], despachar: ['pedidos', 'envios'], opvendas: ['pedidos', 'envios'], vendas: ['pedidos', 'envios'],
  opperguntas: ['perguntas'], perguntas: ['perguntas'], opdevolucoes: ['reclamacoes'], devolucoes: ['reclamacoes'], anuncios: ['itens'] };
const hhmm = (s) => { const d = new Date(s), h = new Date(); const hora = d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
  return d.toDateString() === h.toDateString() ? hora : d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' }) + ' ' + hora; };
const dataHoraLonga = (s) => { const d = new Date(s), hora = d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
  return d.toDateString() === new Date().toDateString() ? `hoje às ${hora}` : `em ${d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' })} às ${hora}`; };
async function etiquetaHora(rota) {
  const a = ASSUNTO_TELA[rota]; if (!a) return;
  try {
    const r = await api('/api/atualizacao'); if (!r || r.erro) return;
    const NOME = { pedidos: 'vendas', envios: 'envios', perguntas: 'perguntas', reclamacoes: 'devoluções' };
    const partes = a.map((k) => k === 'itens' ? (r.itens_de ? `anúncios: o mais antigo foi lido ${dataHoraLonga(r.itens_de)} · o mais recente ${dataHoraLonga(r.itens_ate)}` : null) : (r[k] ? `${NOME[k]} lidas às ${hhmm(r[k])}` : null)).filter(Boolean);
    const main = document.querySelector('main'); if (!main || !partes.length) return;
    main.insertAdjacentHTML('afterbegin', `<div class="atualizado-em">Atualizado: ${partes.join(' · ')}${a.includes('itens') ? '' : ' · mudanças novas chegam por aviso do ML em minutos'}</div>`);
  } catch {}
}
const n = (x) => (x ?? 0).toLocaleString('pt-BR');
const $app = () => document.getElementById('app');

// loja escolhida no topo (vale para painel, etiquetas, fila e histórico); vazio = todas as lojas
function lojaSel() { try { const v = localStorage.getItem('pp_loja') || ''; return escoposLoja().some((o) => o.v === v) ? v : ''; } catch { return ''; } }
// opções do seletor do topo: todas, grupos (minhas, que gerencio, por empresa) e cada loja
function escoposLoja() {
  const ls = EU?.lojas || [], out = [];
  const minhas = ls.filter((l) => ['dono', 'socio'].includes(l.papel)), outras = ls.filter((l) => !['dono', 'socio'].includes(l.papel));
  if (minhas.length && outras.length) { out.push({ v: 'g:minhas', t: `Minhas lojas (${minhas.length})`, g: 'Grupos' }); out.push({ v: 'g:gerencio', t: `Lojas que gerencio (${outras.length})`, g: 'Grupos' }); }
  const emps = {}; for (const l of ls) if (l.empresa) (emps[l.empresa] ||= { nome: l.empresa_nome || 'Empresa ' + l.empresa, n: 0 }).n++;
  if (Object.keys(emps).length > 1 || Object.values(emps).some((e) => e.n > 1 && e.n < ls.length)) for (const [id, e] of Object.entries(emps)) out.push({ v: 'e:' + id, t: `${e.nome} (${e.n} loja${e.n > 1 ? 's' : ''})`, g: 'Por empresa' });
  for (const l of ls) out.push({ v: l.id, t: `${l.apelido} · ${NOME_PAPEL[l.papel] || l.papel}`, g: 'Lojas' });
  return out;
}
function nomeEscopo() { const v = lojaSel(); return v ? (escoposLoja().find((o) => o.v === v)?.t || '').replace(/ · .*$/, '') : 'todas as lojas'; }
// ---------- modo simulação (liga/desliga no Admin; vale só neste navegador) ----------
// Mistura vendas de exemplo às respostas das telas. Nada é gravado no banco nem enviado ao Mercado Livre.
const simLigado = () => guardar.get('pp_simulacao') === 'sim';
let SIM_ITENS = null;
async function simBase(dias = SIM_DIAS) {
  if (!SIM_ITENS) SIM_ITENS = ((await apiReal('/api/anuncios')).itens || []);
  return { itens: SIM_ITENS, peds: pedidosSimulados(SIM_ITENS, dias) };
}
function simLucro(p, cad) {
  let custo = 0, semCusto = false;
  for (const i of p.itens) { const c = cad[i.id]?.custo; if (c == null) semCusto = true; else custo += Number(c) * i.qtd; }
  const lucro = p.status === 'cancelled' ? 0 : p.total - p.tarifa - p.frete_vendedor - custo;
  return { ...p, custo: Math.round(custo * 100) / 100, sem_custo: semCusto, lucro: Math.round(lucro * 100) / 100, frete_pendente: false };
}
async function simMisturar(caminho, real) {
  const u = new URL(caminho, 'https://x'), rota = u.pathname, diasQ = Number(u.searchParams.get('dias')) || 0;
  const SIM_ROTAS = ['/api/vendas', '/api/analise', '/api/expedicao', '/api/devolucoes', '/api/reclamacoes', '/api/dre', '/api/anuncios'];
  if (!SIM_ROTAS.includes(rota) || !real || real.erro) return real;
  const { itens, peds } = await simBase();
  const cad = {}; for (const i of itens) cad[i.id] = i;
  const doPeriodo = (d) => peds.filter((p) => Date.now() - new Date(p.criado).getTime() <= d * 86400e3);
  const r2 = (x) => Math.round(x * 100) / 100;
  if (rota === '/api/vendas') {
    const lista = [...doPeriodo(diasQ || 30).map((p) => simLucro(p, cad)), ...(real.pedidos || [])].sort((a, b) => String(b.criado).localeCompare(String(a.criado)));
    const ok = lista.filter((p) => p.status !== 'cancelled'), soma = (k) => r2(ok.reduce((s, p) => s + Number(p[k] || 0), 0));
    return { ...real, pedidos: lista, resumo: { qtd: ok.length, cancelados: lista.length - ok.length, faturamento: soma('total'), tarifas: soma('tarifa'), frete: soma('frete_vendedor'), custo: soma('custo'), lucro: soma('lucro') } };
  }
  if (rota === '/api/analise') {
    const dia = {}; for (const p of doPeriodo(diasQ || 90)) { if (p.status === 'cancelled') continue; const k = new Date(p.criado).toLocaleDateString('sv-SE', { timeZone: 'America/Sao_Paulo' }); const o = dia[k] || (dia[k] = { dia: k, pedidos: 0, faturamento: 0 }); o.pedidos++; o.faturamento = r2(o.faturamento + p.total); }
    for (const d of real.porDia || []) { const o = dia[d.dia] || (dia[d.dia] = { dia: d.dia, pedidos: 0, faturamento: 0 }); o.pedidos += Number(d.pedidos); o.faturamento = r2(o.faturamento + Number(d.faturamento)); }
    return { ...real, porDia: Object.values(dia).sort((a, b) => a.dia.localeCompare(b.dia)) };
  }
  if (rota === '/api/expedicao') return [...doPeriodo(30).filter((p) => p.status === 'paid' && p.envio_status !== 'delivered'), ...real];
  const recl = peds.filter((p) => p.status === 'paid').slice(-40).filter((_, k) => k % 13 === 0).map((p, k) => ({ id: 'SIMREC' + (k + 1), tipo: k % 2 ? 'returns' : 'mediations', status: k === 0 ? 'opened' : 'closed', etapa: k === 0 ? 'claim' : 'dispute',
    motivo: ['Peça não serviu no carro', 'Produto diferente do anúncio', 'Chegou danificado'][k % 3] + ' (simulação)', pedido_id: p.id, criada: p.criado, atualizada: p.criado, dados: {} }));
  if (rota === '/api/reclamacoes') return [...recl, ...real];
  if (rota === '/api/devolucoes') return { ...real, reclamacoes: [...recl, ...(real.reclamacoes || [])], cancelados: [...peds.filter((p) => p.status === 'cancelled').reverse(), ...(real.cancelados || [])] };
  if (rota === '/api/anuncios') {
    const vend = {}; for (const p of peds) if (p.status !== 'cancelled') for (const i of p.itens) vend[i.id] = (vend[i.id] || 0) + i.qtd;
    return { ...real, itens: (real.itens || []).map((i) => (vend[i.id] ? { ...i, vendidos: Number(i.vendidos || 0) + vend[i.id] } : i)) };
  }
  if (rota === '/api/dre') {
    const mes = real.mes, doMes = peds.filter((p) => new Date(p.criado).toLocaleDateString('sv-SE', { timeZone: 'America/Sao_Paulo' }).slice(0, 7) === mes);
    let bruta = 0, tar = 0, fre = 0, cmv = 0, uni = 0, canc = 0;
    for (const p of doMes) { if (p.status === 'cancelled') { canc += p.total; continue; } bruta += p.total; tar += p.tarifa; fre += p.frete_vendedor; for (const i of p.itens) { uni += i.qtd; cmv += Number(cad[i.id]?.custo || 0) * i.qtd; } }
    const par = real.parametros || {}, cmvF = par.forma_pagamento === 'cartao' ? cmv * (1 + Number(par.acrescimo_cartao || 0) / 100) : cmv;
    const delta = { 'Receita bruta de vendas': bruta, '(−) Tarifas de venda do ML': -tar, '(−) Frete pago pelo vendedor (ML)': -fre, '(=) Receita líquida': bruta - tar - fre, '(=) Lucro bruto': bruta - tar - fre - cmvF, '(=) Resultado do mês': bruta - tar - fre - cmvF, '(=) Resultado operacional': bruta - tar - fre - cmvF, '(=) Resultado após retiradas': bruta - tar - fre - cmvF };
    const linhas = real.linhas.map(([t, v]) => [t, r2(Number(v) + (t.startsWith('(−) Custo dos produtos') ? -cmvF : (delta[t] || 0)))]);
    return { ...real, linhas, info: { ...real.info, pedidos: real.info.pedidos + doMes.length, unidades: real.info.unidades + uni, cancelados_valor: r2(real.info.cancelados_valor + canc), cmv_avista: r2(real.info.cmv_avista + cmv) } };
  }
  return real;
}
async function api(caminho, opts = {}) {
  const real = await apiReal(caminho, opts);
  return simLigado() && (!opts.method || opts.method === 'GET') ? simMisturar(caminho, real) : real;
}
async function apiReal(caminho, opts = {}) {
  const r = await fetch(API + caminho, { ...opts, headers: { 'content-type': 'application/json', ...(TOKEN ? { authorization: 'Bearer ' + TOKEN } : {}), ...(lojaSel() ? { 'x-loja': lojaSel() } : {}), ...(opts.headers || {}) } });
  if (r.status === 401) { sair(); throw new Error('login'); }
  return r.json();
}

// ---------- menu (mesma organização do mock) ----------
const GRUPOS = [
  ['Operação', [['Painel do dia', 'opdia'], ['Despachar', 'despachar'], ['Vendas', 'opvendas'], ['Perguntas', 'opperguntas'], ['Devoluções', 'opdevolucoes']]],
  ['Vendas', [['Vendas, envios e lucro', 'vendas'], ['Análise de vendas e frete', 'analise'], ['Frete: previsto × cobrado', 'frete'], ['Expedição', 'expedicao'], ['Devoluções', 'devolucoes']]],
  ['Comunicação', [['Perguntas (IA)', 'perguntas'], ['Respostas e automações', 'respostas'], ['Mensagens e reclamações', 'reclamacoes']]],
  ['Produtos', [['Produtos e fornecedores', 'produtos'], ['Estoque e compras', 'estoque'], ['Estoque → Mercado Livre', 'estoqueml'], ['Notas recebidas (compras)', 'compras'], ['Empréstimos de estoque', 'emprestimos'], ['Kits', 'kits'], ['Fotos e capas', 'capas'], ['Etiquetas (bot)', 'etiquetas']]],
  ['Anúncios', [['Anúncios', 'anuncios'], ['Cadastro via API', 'cadastro'], ['Edição em massa', 'massa'], ['Compatibilidade', 'compat'], ['Promoções e Ads', 'promocoes'], ['Infrações e qualidade', 'qualidade']]],
  ['Clonar', [['1. Clonar produtos', 'clonarprod'], ['2. Clonar anúncios', 'clonar']]],
  ['Financeiro', [['Financeiro (contas a pagar e receber)', 'financeiro'], ['DRE', 'dre'], ['Notas fiscais', 'notas'], ['Fiscal (NCM)', 'fiscal'], ['Certificado digital (A1)', 'certificado']]],
  ['Métricas', [['Raio-X do anúncio', 'raiox'], ['Concorrência e mercado', 'concorrencia'], ['Relatórios', 'relatorios']]],
  ['Conta', [['Empresas e lojas', 'empresas'], ['Fila e histórico', 'fila'], ['Domínios', 'dominios'], ['Acessos e convites', 'acessos'], ['Admin (parâmetros)', 'admin'], ['FAQ e links oficiais', 'faq']]],
];
// nível mínimo para ver cada tela (5 = dono/sócio, 3 = gerente, 2 = operador, 1 = leitura, 9 = só admin do sistema).
// O servidor confere tudo de novo: esconder do menu é só conforto, não é a proteção.
const NIVEL = { 'dono': 5, 'socio': 5, 'gerente': 3, 'operador': 2, 'leitura': 1 };
const NOME_PAPEL = { dono: 'dono', socio: 'sócio', gerente: 'gerente', operador: 'operador', leitura: 'leitura' };
const MIN_TELA = {
  'Painel do dia': 2, 'Despachar': 2, 'Estoque → Mercado Livre': 3, 'Vendas': 2, 'Perguntas': 3, 'Devoluções': 2,
  'Expedição': 2, 'Devoluções': 2, 'Fotos e capas': 2,
  'Perguntas (IA)': 3, 'Respostas e automações': 3, 'Mensagens e reclamações': 3, 'Produtos e fornecedores': 3, 'Kits': 3,
  'Cadastro via API': 3, 'Edição em massa': 3, 'Compatibilidade': 3, '1. Clonar produtos': 5, '2. Clonar anúncios': 5, 'Promoções e Ads': 3, 'Infrações e qualidade': 3,
  'Financeiro e DRE': 3, 'DRE': 3, 'Financeiro (contas a pagar e receber)': 3, 'Notas fiscais': 3, 'Notas recebidas (compras)': 3, 'Fiscal (NCM)': 3,
  'Domínios': 9, 'Admin (parâmetros)': 9,
};
function meuNivel() {
  const ls = EU?.lojas || [];
  const n = ls.length ? Math.max(...ls.map((l) => NIVEL[l.papel] || 0)) : 5; // sem loja: mexe só nas próprias coisas
  return EU?.admin_sistema ? 9 : n;
}
function grupoDa(rota) { for (const [g, it] of GRUPOS) if (it.some((i) => i[1] === rota)) return g; return null; }
function topo(rota) {
  const ag = grupoDa(rota);
  const ls = EU?.lojas || [], sel = lojaSel();
  const ops = escoposLoja(), grupos = [...new Set(ops.map((o) => o.g))];
  const lojas = ls.length ? (ls.length > 1 ? `<option value="" ${sel ? '' : 'selected'}>Todas as lojas (${ls.length})</option>` : '') +
    (grupos.length > 1 ? grupos.map((g) => `<optgroup label="${esc(g)}">${ops.filter((o) => o.g === g).map((o) => `<option value="${esc(o.v)}" ${o.v === sel ? 'selected' : ''}>${esc(o.t)}</option>`).join('')}</optgroup>`).join('')
      : ops.map((o) => `<option value="${esc(o.v)}" ${o.v === sel ? 'selected' : ''}>${esc(o.t)}</option>`).join('')) : '';
  return `<header class="topo"><a class="marca" href="#painel"><span class="selo">P&amp;</span>Peça &amp; Pronto</a>
    <div class="usuario">${lojas ? `<select aria-label="Loja" id="sel-loja">${lojas}</select>` : ''}<span class="so-pc">${esc(EU?.nome || EU?.email || '')}</span><button class="btn so-pc" data-acao="sair">Sair</button></div>
    <button class="btn-menu so-cel" data-acao="menu" aria-label="Abrir menu" aria-expanded="false">☰</button></header>
  <nav class="menu" aria-label="Menu principal"><a href="#painel" class="${rota === 'painel' ? 'ativo' : ''}">Painel</a>
  ${GRUPOS.map(([g, todos]) => [g, todos.filter(([t]) => (MIN_TELA[t] || 1) <= meuNivel())]).filter(([, it]) => it.length).map(([g, it]) => `<details${g === ag && matchMedia('(max-width:720px)').matches ? ' open' : ''}><summary class="${g === ag ? 'ativo' : ''}">${g} ▾</summary><div class="sub">
    ${it.map(([t, r]) => (r ? `<a href="#${r}">${t}</a>` : `<a class="em-breve" href="#em-breve">${t} · em breve</a>`)).join('')}</div></details>`).join('')}
  <div class="menu-rodape so-cel"><span>${esc(EU?.nome || EU?.email || '')}</span><button class="btn" data-acao="sair">Sair</button></div></nav>
  <nav class="abas so-cel" aria-label="Atalhos">${[['painel', '⌂', 'Painel'], ['vendas', '$', 'Vendas'], ['perguntas', '?', 'Perguntas'], ['anuncios', '▤', 'Anúncios']].map(([r, i, t]) => `<a href="#${r}" class="${rota === r ? 'ativo' : ''}"><b>${i}</b>${t}</a>`).join('')}<a href="#" data-acao="menu"><b>☰</b>Menu</a></nav>`;
}
document.addEventListener('click', (e) => { if (document.body.classList.contains('menu-aberto')) return; document.querySelectorAll('nav.menu details[open]').forEach((d) => { if (!d.contains(e.target) || e.target.closest('.sub a')) d.open = false; }); });
document.addEventListener('toggle', (e) => { if (e.target.matches?.('nav.menu details') && e.target.open && !document.body.classList.contains('menu-aberto')) document.querySelectorAll('nav.menu details[open]').forEach((d) => d !== e.target && (d.open = false)); }, true);


// gráficos simples do painel (HTML/CSS puro, sem biblioteca)
function barrasH(itens, fmt = n) {
  const max = Math.max(1, ...itens.map((i) => Number(i.v) || 0));
  return `<div class="barrash">${itens.map((i) => `<div class="bh"><span class="bh-n" title="${esc(i.t)}">${esc(i.t)}</span><span class="bh-b"><i style="width:${Math.max(2, Math.round(((Number(i.v) || 0) / max) * 100))}%;${i.c ? 'background:' + i.c : ''}"></i></span><span class="bh-v">${fmt(i.v)}</span></div>`).join('')}</div>`;
}
function graficosPainel(an, ads) {
  const dias = (an && an.porDia) || [];
  const max = Math.max(1, ...dias.map((d) => Number(d.faturamento)));
  const fat = dias.reduce((s, d) => s + Number(d.faturamento || 0), 0), ped = dias.reduce((s, d) => s + Number(d.pedidos || 0), 0);
  const ST = [['active', 'Ativos', '#16A34A'], ['paused', 'Pausados', '#F59E0B'], ['under_review', 'Em revisão', '#DC2626'], ['inactive', 'Inativos', '#991B1B'], ['closed', 'Finalizados', '#9CA3AF']];
  const status = ST.map(([k, t, c]) => ({ t, v: ads.filter((a) => a.status === k).length, c })).filter((x) => x.v);
  const top = [...ads].filter((a) => a.vendidos > 0).sort((a, b) => b.vendidos - a.vendidos).slice(0, 8).map((a) => ({ t: a.titulo, v: a.vendidos }));
  const margens = ads.filter((a) => a.margem_pct != null);
  const faixas = [['negativa', (m) => m < 0, '#DC2626'], ['0–10%', (m) => m >= 0 && m < 10, '#F59E0B'], ['10–20%', (m) => m >= 10 && m < 20, '#2563EB'], ['20% ou mais', (m) => m >= 20, '#16A34A']]
    .map(([t, f, c]) => ({ t, v: margens.filter((a) => f(a.margem_pct)).length, c }));
  return `<div class="grade2">
    <div class="bloco"><h2>Faturamento — últimos 30 dias</h2>${dias.length ? `<div class="sub-titulo">${brl(fat)} em ${n(ped)} pedidos</div><div class="barras">${dias.map((d) => `<div class="barra" title="${esc(d.dia)}: ${brl(d.faturamento)} (${d.pedidos} pedidos)"><span style="height:${Math.round((Number(d.faturamento) / max) * 100)}%"></span></div>`).join('')}</div><div class="legenda"><span>${esc(dias[0].dia)}</span><span>${esc(dias[dias.length - 1].dia)}</span></div>` : '<div class="vazio">Nenhuma venda nos últimos 30 dias.</div>'}</div>
    <div class="bloco"><h2>Situação dos anúncios</h2>${status.length ? barrasH(status) : '<div class="vazio">Sem anúncios sincronizados.</div>'}</div>
    <div class="bloco"><h2>Mais vendidos (desde a criação)</h2>${top.length ? barrasH(top) : '<div class="vazio">Nenhum anúncio com venda ainda.</div>'}</div>
    <div class="bloco"><h2>Margem estimada dos anúncios</h2>${margens.length ? barrasH(faixas) + `<small>${n(ads.length - margens.length)} anúncio(s) sem custo ligado ao SKU.</small>` : '<div class="vazio">Sem custo ligado aos anúncios.</div>'}</div>
  </div>`;
}

// ---------- vendas: linhas por pedido, filtros e resumo (tudo no navegador, sobre o que já está no banco) ----------
const TIPO_AN = { gold_pro: 'Premium', gold_special: 'Clássico', free: 'Grátis' };
// pedido que o Mercado Livre cancelou por falta de pagamento (comprador desistiu ou o pagamento não passou) não é venda cancelada
const naoPago = (p) => p.status === 'cancelled' && (p.tags || []).includes('not_paid');
// O ML só muda para "shipped" quando o pacote sai do centro de distribuição. Nestas subsituações ele já está com o Mercado
// Livre, mesmo com o envio ainda em ready_to_ship: para a loja, já foi despachado.
const COM_O_ML = { dropped_off: 'entregue na agência', picked_up: 'coletado pelo Mercado Livre', in_hub: 'no centro de distribuição', in_packing_list: 'separado para seguir viagem', in_transit: 'em trânsito' };
const jaComML = (p) => { const e = (p.dados || {}).envio || {}; return (e.status || p.envio_status) === 'ready_to_ship' && p.envio_status === 'ready_to_ship' ? COM_O_ML[e.substatus] || null : null; };
function faseEnvio(p) {
  if (p.status === 'cancelled') return naoPago(p) ? 'não pago' : 'cancelada';
  const op = (p.dados || {}).operacao || {};
  if (op.entregue_em) return 'entregue'; // confirmado pelo vendedor no portal (retirada)
  if (p.envio_status === 'delivered' || (p.tags || []).includes('delivered')) return 'entregue';
  if ((p.tags || []).includes('no_shipping') && op.separado_em && p.status === 'paid') return 'pronto para retirada';
  if (p.envio_status === 'shipped' || jaComML(p)) return 'enviada';
  if (p.envio_status === 'not_delivered') return 'não entregue';
  if (p.envio_status === 'ready_to_ship' || p.envio_status === 'pending' || p.envio_status === 'handling') return 'a enviar';
  if (p.status === 'paid') return 'em andamento'; // pago e ainda não entregue (o portal não acompanha cada envio)
  return p.status || '—';
}
// mensagens do comprador no cartão do pedido (só leitura nesta etapa)
function msgsHtml(p) {
  const m = (p.dados || {}).mensagens, it = (m && m.itens) || [];
  const quando = (x) => (x ? dt(x) : '');
  const lista = it.slice(-5).map((x) => `<div class="msg ${x.de === 'eu' ? 'eu' : 'comp'}"><small>${x.de === 'eu' ? 'Você' : 'Comprador'} · ${esc(quando(x.em))}</small><div>${esc(x.texto)}</div></div>`).join('');
  const nova = !!(m && m.aguardando);
  const resumo = `Conversa com o comprador${it.length ? ` (${n(it.length)})` : ''}${nova ? ' <b class="msg-nova">● nova mensagem</b>' : ''}`;
  return `<details class="op-msgs"${nova ? ' open' : ''}><summary>${resumo}</summary>${nova ? '<div class="op-nf falta">Comprador aguardando sua resposta</div>' : ''}${lista || (m ? '<small>Sem mensagens do comprador.</small>' : '<small>Mensagens ainda não lidas do Mercado Livre.</small>')}
    ${m && (m.responder_para || (m.lido_em && !m.bloqueio)) ? `<div class="msg-resp"><textarea data-msg-txt="${esc(p.id)}" maxlength="350" rows="2" placeholder="${m.responder_para ? 'Responder ao comprador' : 'Avisar o comprador (primeira mensagem: o ML permite só uma até ele responder)'} — até 350 caracteres, sem link, e-mail ou telefone"></textarea><a class="btn primario" href="#despachar" data-acao="msg-enviar" data-id="${esc(p.id)}">${m.responder_para ? 'Enviar resposta' : 'Avisar o comprador'}</a></div>` : ''}
    <a class="btn" href="#despachar" data-acao="msg-atualizar" data-id="${esc(p.id)}">Atualizar mensagens</a>${m && m.lido_em ? ` <small>lidas em ${esc(dt(m.lido_em))}</small>` : ''}</details>`;
}
function linhaPedido(p) {
  const itens = p.itens || [], unid = itens.reduce((s, i) => s + Number(i.qtd || 1), 0);
  const tipos = [...new Set(itens.map((i) => TIPO_AN[i.tipo] || i.tipo).filter(Boolean))];
  const total = Number(p.total || 0), tarifa = Number(p.tarifa || 0);
  const pg = ((p.dados || {}).pagamentos || [])[0] || {};
  return { ...p, unid, tipos, fase: faseEnvio(p), total, tarifa, tarifa_pct: total ? tarifa / total : null, margem: p.status === 'cancelled' || !total || p.sem_custo ? null : p.lucro / total,
    frete_cliente: pg.frete_pago != null ? Number(pg.frete_pago) : null, parcelas: pg.parcelas || null, metodo: pg.metodo || null,
    busca: [p.id, p.pack_id, ...itens.flatMap((i) => [i.titulo, i.sku, i.id])].join(' ').toLowerCase() };
}
const VF_PADRAO = { dias: '30', de: '', ate: '', fase: '', custo: '', frete: '', tipo: '', vmin: '', vmax: '', busca: '', unid: '' };
function filtrarPedidos(l, f) {
  const de = f.de ? new Date(f.de + 'T00:00:00-03:00') : null, ate = f.ate ? new Date(f.ate + 'T23:59:59-03:00') : null, b = (f.busca || '').toLowerCase().trim();
  return l.filter((p) => {
    const c = new Date(p.criado);
    if (de && c < de) return false;
    if (ate && c > ate) return false;
    if (f.fase && p.fase !== f.fase) return false;
    if (f.custo === 'com' && p.sem_custo) return false;
    if (f.custo === 'sem' && !p.sem_custo) return false;
    if (f.frete === 'pago' && !(p.frete_vendedor > 0)) return false;
    if (f.frete === 'zero' && p.frete_vendedor !== 0) return false;
    if (f.frete === 'pendente' && p.frete_vendedor != null) return false;
    if (f.tipo && !p.tipos.includes(f.tipo)) return false;
    if (f.unid === '1' && p.unid !== 1) return false;
    if (f.unid === '2' && p.unid < 2) return false;
    if (f.vmin !== '' && p.total < Number(f.vmin)) return false;
    if (f.vmax !== '' && p.total > Number(f.vmax)) return false;
    if (b && !p.busca.includes(b)) return false;
    return true;
  });
}
function resumoPedidos(l) {
  const ok = l.filter((p) => p.status !== 'cancelled'), soma = (arr, k) => arr.reduce((s, p) => s + Number(p[k] || 0), 0);
  const fat = soma(ok, 'total'), tar = soma(ok, 'tarifa'), fre = soma(ok, 'frete_vendedor'), cus = soma(ok, 'custo'), luc = soma(ok, 'lucro');
  const nPago = l.filter(naoPago).length, canc = l.length - ok.length - nPago;
  return { pedidos: ok.length, cancelados: canc, nao_pagos: nPago, unidades: soma(ok, 'unid'), fat, tar, fre, cus, luc, ticket: ok.length ? fat / ok.length : 0,
    margem: fat ? luc / fat : null, sem_custo: ok.filter((p) => p.sem_custo).length, frete_pend: ok.filter((p) => p.frete_vendedor == null).length,
    taxa_cancel: (l.length - nPago) ? canc / (l.length - nPago) : null };
}
const variacao = (a, b) => (b ? `<span class="${a >= b ? 'sobe' : 'desce'}">${a >= b ? '▲' : '▼'} ${pct(Math.abs(a - b) / b)}</span>` : '');
const dv = (x) => (x == null || x === '' ? '' : ` data-v="${esc(x)}"`);

// ---------- tabelas: clique no cabeçalho para ordenar (vale para todas as tabelas do portal) ----------
function valorCelula(td) {
  if (td.dataset.v !== undefined) { const x = Number(td.dataset.v); return Number.isFinite(x) && td.dataset.v !== '' ? x : td.dataset.v.toLowerCase(); }
  const t = (td.innerText || '').trim().split('\n')[0].trim();
  if (!t || t === '—') return null;
  let m = t.match(/^(\d{2})\/(\d{2})\/(\d{4})(?:,?\s*(\d{2}):(\d{2}))?/);
  if (m) return new Date(+m[3], +m[2] - 1, +m[1], +(m[4] || 0), +(m[5] || 0)).getTime();
  m = t.replace(/\s/g, '').match(/^(-?)R\$(-?[\d.]+(?:,\d+)?)/);
  if (m) return Number((m[1] + m[2]).replace(/\./g, '').replace(',', '.'));
  m = t.match(/^(-?[\d.]+(?:,\d+)?)\s*(%|dias?|unid\.?)?$/);
  if (m) return Number(m[1].replace(/\./g, '').replace(',', '.'));
  return t.toLowerCase();
}
function ordenarTabela(t, col, dir) {
  const corpo = t.tBodies[0]; if (!corpo) return;
  const linhas = [...corpo.rows].filter((r) => !r.querySelector('td.vazio'));
  if (linhas.length < 2) return;
  const vals = new Map(linhas.map((r) => [r, r.cells[col] ? valorCelula(r.cells[col]) : null]));
  linhas.sort((a, b) => {
    const x = vals.get(a), y = vals.get(b);
    if (x == null && y == null) return 0; if (x == null) return 1; if (y == null) return -1;
    const r = typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), 'pt-BR', { numeric: true });
    return dir === 'asc' ? r : -r;
  });
  linhas.forEach((r) => corpo.appendChild(r));
  t.querySelectorAll('thead th').forEach((th, i) => { th.dataset.ord = i === col ? dir : ''; });
}
function prepararOrdenacao() {
  const rota = (location.hash || '#painel').slice(1);
  document.querySelectorAll('main table').forEach((t, k) => {
    if (!t.tHead || t.classList.contains('sem-ordem')) return;
    const chave = rota + ':' + (t.id || k);
    t.dataset.chave = chave;
    t.querySelectorAll('thead th').forEach((th, i) => { if (th.textContent.trim() && !th.querySelector('input')) { th.classList.add('ordenavel'); th.title = 'Clique para ordenar'; th.dataset.col = i; } });
    const salvo = (window.__ORD_TAB || {})[chave];
    if (salvo) ordenarTabela(t, salvo.col, salvo.dir);
  });
}
document.addEventListener('click', (ev) => {
  const th = ev.target.closest('th.ordenavel'); if (!th) return;
  const t = th.closest('table'), col = Number(th.dataset.col);
  const dir = th.dataset.ord === 'desc' ? 'asc' : 'desc';
  window.__ORD_TAB = { ...(window.__ORD_TAB || {}), [t.dataset.chave]: { col, dir } };
  ordenarTabela(t, col, dir);
});
// filtros das telas de vendas e painel
document.addEventListener('change', (ev) => {
  const el = ev.target.closest('[data-vf]'); if (!el) return;
  window.__VF = { ...VF_PADRAO, ...(window.__VF || {}), [el.dataset.vf]: el.value };
  if (el.dataset.vf === 'dias') { window.__VF.de = ''; window.__VF.ate = ''; }
  rotear();
});
document.addEventListener('click', (ev) => { const b = ev.target.closest('[data-ovf]'); if (!b) return; window.__OVF = { ...(window.__OVF || {}), [b.dataset.ovf]: b.dataset.val }; rotear(); });
document.addEventListener('click', (ev) => { const b = ev.target.closest('.op-fmt button[data-opf]'); if (!b) return; window.__OPF = { ...(window.__OPF || {}), [b.dataset.opf]: b.dataset.val }; rotear(); });
document.addEventListener('change', (ev) => { const el = ev.target.closest('[data-exf],[data-dvf],[data-opf]'); if (!el) return; if (el.dataset.exf) window.__EXF = { ...(window.__EXF || {}), [el.dataset.exf]: el.value }; else if (el.dataset.opf) window.__OPF = { ...(window.__OPF || {}), [el.dataset.opf]: el.value }; else window.__DVF = { ...(window.__DVF || {}), [el.dataset.dvf]: el.value }; rotear(); });
document.addEventListener('click', (ev) => { if (!ev.target.closest('[data-acao="csv-exp"]')) return; baixarCsv('expedicao.csv', (window.__EX_LINHAS || []).map((p) => ({ data: p.criado, dias_esperando: diasDe(p.criado), pedido: p.id, itens: (p.itens || []).map((i) => i.qtd + 'x ' + i.titulo).join(' | '), sku: (p.itens || []).map((i) => i.sku).join(' | '), unidades: p.unid, total: p.total, situacao: p.fase }))); });
document.addEventListener('click', (ev) => { if (!ev.target.closest('[data-acao="csv-dev"]')) return; baixarCsv('devolucoes.csv', (window.__DV_LINHAS || []).map((c) => ({ aberta: c.criada, tipo: TIPO_RECL[c.tipo] || c.tipo, situacao: c.status, pedido: c.pedido_id, produto: c.produto, anuncio: c.item, valor: c.valor, motivo: c.grupo, codigo: c.motivo, etapa: c.etapa, atualizada: c.atualizada, dias: c.dias }))); });
document.addEventListener('click', (ev) => { if (!ev.target.closest('[data-acao="vf-limpar"]')) return; window.__VF = { ...VF_PADRAO }; rotear(); });
document.addEventListener('click', (ev) => { if (!ev.target.closest('[data-acao="csv-pedidos"]')) return; baixarCsv('pedidos.csv', (window.__VF_LINHAS || []).map((p) => ({ data: p.criado, pedido: p.id, itens: (p.itens || []).map((i) => i.qtd + 'x ' + i.titulo).join(' | '), sku: (p.itens || []).map((i) => i.sku).join(' | '), tipo: p.tipos.join('/'), unidades: p.unid, total: p.total, tarifa: p.tarifa, frete_vendedor: p.frete_vendedor, custo: p.sem_custo ? '' : p.custo, lucro: p.lucro, margem: p.margem, situacao: p.fase }))); });

// ---------- painel: gráficos e ilustração ----------
const svgIc = (ic) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${ICONES[ic] || ICONES.grafico}</svg>`;
function graficoArea(a, b) {
  const W = 640, H = 200, max = Math.max(1, ...a, ...b), k = a.length;
  const pts = (v) => v.map((y, i) => [(i / Math.max(1, k - 1)) * W, H - 10 - (y / max) * (H - 30)]);
  const linha = (P) => P.map((q, i) => (i ? 'L' : 'M') + q[0].toFixed(1) + ' ' + q[1].toFixed(1)).join(' ');
  const pa = pts(a), pb = pts(b);
  return `<svg class="area" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none"><defs><linearGradient id="gA" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#4F46E5" stop-opacity=".35"/><stop offset="1" stop-color="#4F46E5" stop-opacity="0"/></linearGradient></defs>
    ${[0.25, 0.5, 0.75].map((f) => `<line x1="0" x2="${W}" y1="${(H - 10 - f * (H - 30)).toFixed(0)}" y2="${(H - 10 - f * (H - 30)).toFixed(0)}" class="grid"/>`).join('')}
    <path d="${linha(pb)}" class="ant"/><path d="${linha(pa)} L${W} ${H} L0 ${H} Z" fill="url(#gA)"/><path d="${linha(pa)}" class="atu"/></svg>
    <div class="area-eixo"><span>máx. ${brl(max)}/dia</span><span>hoje</span></div>`;
}
function rosca(itens) {
  const tot = itens.reduce((s, x) => s + x.v, 0);
  if (!tot) return '<div class="vazio">—</div>';
  let ang = 0; const R = 42, C = 2 * Math.PI * R;
  const arcos = itens.filter((x) => x.v).map((x) => { const f = x.v / tot, s = `<circle r="${R}" cx="60" cy="60" fill="none" stroke="${x.c}" stroke-width="16" stroke-dasharray="${(f * C).toFixed(2)} ${C.toFixed(2)}" stroke-dashoffset="${(-ang * C).toFixed(2)}" transform="rotate(-90 60 60)"/>`; ang += f; return s; }).join('');
  return `<div class="rosca"><svg viewBox="0 0 120 120"><circle r="${R}" cx="60" cy="60" fill="none" stroke="#EEF2F7" stroke-width="16"/>${arcos}<text x="60" y="58" text-anchor="middle" class="r-n">${n(tot)}</text><text x="60" y="74" text-anchor="middle" class="r-t">total</text></svg>
    <ul>${itens.map((x) => `<li><i style="background:${x.c}"></i>${esc(x.t)}<b>${n(x.v)}</b><small>${pct(x.v / tot)}</small></li>`).join('')}</ul></div>`;
}
const ILUSTRA_PAINEL = `<svg class="hero-ilu" viewBox="0 0 260 170" aria-hidden="true">
  <defs><linearGradient id="hl1" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#FDE68A"/><stop offset="1" stop-color="#F59E0B"/></linearGradient>
  <linearGradient id="hl2" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#A5B4FC"/><stop offset="1" stop-color="#6366F1"/></linearGradient></defs>
  <ellipse cx="135" cy="158" rx="110" ry="9" fill="#0F172A" opacity=".18"/>
  <rect x="150" y="20" width="96" height="66" rx="10" fill="#fff" opacity=".96"/>
  <path d="M162 72l16-18 14 10 20-26 22 14" fill="none" stroke="url(#hl2)" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/>
  <circle cx="234" cy="52" r="5" fill="#6366F1"/>
  <rect x="162" y="30" width="34" height="6" rx="3" fill="#E2E8F0"/>
  <path d="M40 92l52-22 52 22-52 22z" fill="url(#hl1)"/><path d="M40 92v44l52 22v-44z" fill="#F59E0B"/><path d="M144 92v44l-52 22v-44z" fill="#D97706"/>
  <path d="M66 81l52 22v14" fill="none" stroke="#FFF7ED" stroke-width="6"/>
  <rect x="104" y="128" width="26" height="8" rx="3" fill="#FFF7ED" opacity=".8" transform="rotate(-22 117 132)"/>
  <circle cx="30" cy="40" r="14" fill="#fff" opacity=".12"/><circle cx="120" cy="24" r="8" fill="#fff" opacity=".18"/>
</svg>`;
document.addEventListener('click', (ev) => { const b = ev.target.closest('[data-pf]'); if (!b) return; window.__PF = Number(b.dataset.pf); rotear(); });

// ---------- arrumação visual: grades sem buraco, filtros em linha e botões com ícone ----------
const IC_EXCEL = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="3" fill="#16A34A"/><path d="M8 7.5l8 9M16 7.5l-8 9" stroke="#fff" stroke-width="2.2" stroke-linecap="round"/></svg>';
const IC_LIMPAR = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 5h18l-7 8v6l-4-2v-4z"/><path d="M16 16l5 5M21 16l-5 5"/></svg>';
function arrumarLayout() {
  document.querySelectorAll('main .grade, main .pk-grade').forEach((g) => {
    const qtd = [...g.children].filter((c) => !c.hidden).length; if (!qtd) return;
    const linhas = Math.ceil(qtd / 6), cols = Math.ceil(qtd / linhas);
    g.style.setProperty('--cols', cols);
    g.classList.toggle('impar', cols > 1 && qtd % 2 === 1);
  });
  document.querySelectorAll('main .grade2').forEach((g) => { const f = [...g.children]; f.forEach((c) => (c.style.gridColumn = '')); if (f.length % 2 === 1) f[f.length - 1].style.gridColumn = '1 / -1'; });
  // blocos que só têm um seletor ou um campo de busca viram barra de filtros no mesmo padrão
  document.querySelectorAll('main .bloco:not(.filtros)').forEach((b) => {
    const f = [...b.children];
    if (f.length && f.every((c) => c.matches('label.sel-emp, input.filtro, select, button, a.btn'))) b.classList.add('filtros');
  });
  document.querySelectorAll('main .bloco.filtros > label.sel-emp').forEach((l) => l.classList.remove('sel-emp'));
  document.querySelectorAll('main .filtros').forEach((f) => {
    if (f.dataset.ok) return; f.dataset.ok = '1';
    const acoes = [...f.children].filter((c) => c.matches('button, a.btn, small'));
    if (!acoes.length) return;
    const box = document.createElement('div'); box.className = 'f-acoes';
    acoes.forEach((b) => {
      const ac = b.dataset?.acao || '';
      if (/^csv/.test(ac) || /planilha/i.test(b.textContent)) { b.classList.add('btn-ic'); b.title = 'Baixar planilha (Excel/CSV)'; b.innerHTML = IC_EXCEL + '<span>Planilha</span>'; }
      else if (/limpar/i.test(b.textContent)) { const t = b.textContent.match(/\((\d+)\)/); b.classList.add('btn-ic'); b.title = 'Limpar filtros'; b.innerHTML = IC_LIMPAR + (t ? `<b class="badge">${t[1]}</b>` : '') + '<span>Limpar</span>'; }
      box.appendChild(b);
    });
    f.appendChild(box);
  });
}

// ---------- expedição e devoluções: tudo a partir das vendas já gravadas ----------
const MOTIVO_GRUPO = (m) => (/^PNR/.test(m || '') ? 'produto não chegou' : /^PDD/.test(m || '') ? 'produto com defeito, diferente ou incompleto' : /^CS|^PCS/.test(m || '') ? 'cancelamento' : 'outro motivo');
const TIPO_RECL = { mediations: 'reclamação', returns: 'devolução', cancel_purchase: 'cancelamento', fulfillment: 'full' };
const diasDe = (x) => Math.floor((Date.now() - new Date(x)) / 864e5);
// ---------- telas ----------
const TELAS = {
  // ---------- Operação: telas do trabalho do dia (grupo novo, não substitui nada) ----------
  async opdia() {
    const [r, vdb] = await Promise.all([api('/api/vendas?dias=30'), api('/api/visitas-loja').catch(() => null)]);
    visLojaMisturar(vdb);
    const peds = (r.pedidos || []).map(linhaPedido);
    const pend = peds.filter((p) => p.fase === 'a enviar' || p.fase === 'em andamento');
    const comPrazo = pend.map((p) => { const e = (p.dados || {}).envio || {}; const pz = e.prazo_despacho ? new Date(e.prazo_despacho) : null;
      return { ...p, horas: pz ? (pz - Date.now()) / 36e5 : null }; });
    const atras = comPrazo.filter((p) => p.horas != null && p.horas < 0).length;
    const hoje24 = comPrazo.filter((p) => p.horas != null && p.horas >= 0 && p.horas < 24).length;
    const unid = pend.reduce((s, p) => s + p.unid, 0);
    const entregues = peds.filter((p) => p.fase === 'entregue').length;
    const aCaminho = peds.filter((p) => p.fase === 'enviada').length;
    const probl = peds.filter((p) => p.fase === 'cancelada' || p.fase === 'não entregue').length;
    const sep = {}; for (const p of pend.filter((x) => x.fase !== 'pronto para retirada' && x.fase !== 'entregue')) for (const i of p.itens || []) { const k = i.sku || i.id; (sep[k] = sep[k] || { t: i.titulo, q: 0, i }).q += Number(i.qtd || 1); }
    const prods = Object.keys(sep).length;
    const hora = new Date().getHours(), saud = hora < 12 ? 'Bom dia' : hora < 18 ? 'Boa tarde' : 'Boa noite';
    const linhas = [atras ? `<b class="ruim">${n(atras)} atrasado(s)</b>` : null, hoje24 ? `${n(hoje24)} vence(m) em 24 h` : null].filter(Boolean).join(' · ');
    return `<div class="op-hero">
      <small>${saud}, ${esc((EU?.nome || '').split(' ')[0] || 'tudo bem')}</small>
      <h1>${n(pend.length)} ${pend.length === 1 ? 'pedido para despachar' : 'pedidos para despachar'}</h1>
      <p>${linhas || 'Nenhum pedido com prazo apertado.'}</p>
      <a class="btn primario" href="#despachar">Começar a despachar</a>
    </div>
    <div class="grade">
      <div class="kpi"><span>Peças a separar</span><strong>${n(unid)}</strong><small>${n(prods)} produto(s) diferente(s)</small></div>
      <div class="kpi"><span>A caminho do comprador</span><strong>${n(aCaminho)}</strong><small>já despachados, em trânsito</small></div>
      <div class="kpi"><span>Entregues nos 30 dias</span><strong>${n(entregues)}</strong><small>de ${n(peds.length)} pedido(s)</small></div>
      <div class="kpi ${probl ? 'ruim' : ''}"><span>Com problema</span><strong>${n(probl)}</strong><small>cancelados ou não entregues</small></div>
    </div>
    <div class="bloco"><h2>O que separar no estoque</h2>
      <div class="sub-titulo">Somado por produto, considerando todos os pedidos a despachar.</div>
      <div class="tabela"><table class="sem-ordem compacta"><thead><tr><th>Produto</th><th>Peças</th></tr></thead><tbody>
      ${Object.entries(sep).sort((a, b) => b[1].q - a[1].q).slice(0, 10).map(([k, v]) => `<tr><td>${esc(v.t || '')}<br><small>${esc(k)}${fornTxt(v.i || {})}</small></td><td><b>${n(v.q)}</b></td></tr>`).join('') || '<tr><td colspan="2" class="vazio">Nada a separar agora.</td></tr>'}
      </tbody></table></div>
      <div class="acoes"><a class="btn" href="#despachar">Abrir o Despachar</a><a class="btn" href="#vendas">Relatório de vendas e lucro</a></div>
    </div>
    <div class="bloco"><h2>Visitas da loja</h2>
      <div class="sub-titulo">Quantas vezes os anúncios foram abertos. O portal lê sozinho todo dia de madrugada (03:30); o botão consulta agora, só leitura, e pode levar alguns minutos.</div>
      <div id="vis-loja">${visLojaHtml(visLojaLer(), false)}</div>
      <div class="acoes"><button class="btn" type="button" data-acao="visitas-loja">Ver visitas da loja</button></div>
    </div>`;
  },
  async opvendas() {
    const f = { fase: '', ...(window.__OVF || {}) };
    const r = await api('/api/vendas?dias=30');
    const peds = (r.pedidos || []).map(linhaPedido).filter((p) => p.fase !== 'não pago').map((p) => { const e = (p.dados || {}).envio || {};
      return { ...p, e, rastreio: e.rastreio || null }; });
    const SIT = { 'a enviar': ['A DESPACHAR', 'erro'], 'em andamento': ['A DESPACHAR', 'erro'], 'enviada': ['A CAMINHO', 'info'],
      'entregue': ['ENTREGUE', 'ok'], 'pronto para retirada': ['PRONTO PARA RETIRAR', 'info'], 'não entregue': ['NÃO ENTREGUE', 'alerta'], 'cancelada': ['CANCELADA', 'alerta'] };
    const grupos = [['', 'Todos'], ['a despachar', 'A despachar'], ['a caminho', 'A caminho'], ['entregues', 'Entregues'], ['problemas', 'Problemas']];
    const doGrupo = (p) => (p.fase === 'a enviar' || p.fase === 'em andamento' || p.fase === 'pronto para retirada' ? 'a despachar' : p.fase === 'enviada' ? 'a caminho' : p.fase === 'entregue' ? 'entregues' : 'problemas');
    const conta = (g) => peds.filter((p) => doGrupo(p) === g).length;
    const lista = f.fase ? peds.filter((p) => doGrupo(p) === f.fase) : peds;
    const onde = (p) => { if (p.fase === 'entregue') return 'entregue ao comprador';
      if (jaComML(p)) return `já com o Mercado Livre — ${jaComML(p)}${p.rastreio ? `<br>rastreio ${esc(p.rastreio)}` : ''}`;
      if (p.fase === 'enviada') return p.rastreio ? `rastreio ${esc(p.rastreio)}` : 'a caminho do comprador';
      if (p.fase === 'cancelada') return 'pedido cancelado';
      if (p.fase === 'não entregue') return 'não entregue — ver devoluções';
      const pz = p.e.prazo_despacho ? new Date(p.e.prazo_despacho) : null;
      if (!pz) return 'esperando despacho';
      const h = (pz - Date.now()) / 36e5;
      return h < 0 ? `<b class="ruim">prazo vencido</b>` : h < 24 ? `prazo vence em ${Math.max(1, Math.round(h))} h` : `despachar até ${dt(pz)}`; };
    return `<div class="op-cab">
      <div class="op-cab-t"><h1>Vendas</h1><div class="sub-titulo">Últimos 30 dias · <b>${n(peds.length)} pedido(s)</b></div></div>
      <a class="btn" href="#vendas">Relatório de lucro</a>
      <a class="btn" href="#despachar">Ir para o Despachar</a>
    </div>
    <div class="op-chips">${grupos.map(([v, t]) => `<button class="chip ${f.fase === v ? 'on' : ''}" data-ovf="fase" data-val="${v}">${t}${v ? ` (${n(conta(v))})` : ` (${n(peds.length)})`}</button>`).join('')}</div>
    <div class="bloco"><div class="tabela"><table><thead><tr><th>Situação</th><th>Pedido</th><th>Produto</th><th>Onde está</th><th>Valor</th></tr></thead><tbody>
      ${lista.slice(0, 300).map((p) => { const [t, c] = SIT[p.fase] || [String(p.fase || '').toUpperCase(), '']; return `<tr>
        <td><span class="pill ${c}">${t}</span></td>
        <td><small>${esc(p.id)}<br>${dt(p.criado)}</small></td>
        <td>${(p.itens || []).slice(0, 2).map((i) => `${n(i.qtd || 1)}&times; ${esc(i.titulo || '')}`).join('<br>')}${(p.itens || []).length > 2 ? `<br><small>e mais ${n((p.itens || []).length - 2)}</small>` : ''}</td>
        <td><small>${onde(p)}</small></td>
        <td${dv(p.total)}>${brl(p.total)}</td></tr>`; }).join('') || `<tr><td colspan="5" class="vazio">Nenhuma venda nesse filtro.</td></tr>`}
    </tbody></table></div></div>`;
  },
  async opperguntas() {
    const l = await api('/api/perguntas');
    const abertas = l.filter((g) => g.status === 'UNANSWERED');
    const antiga = abertas.length ? abertas.reduce((a, g) => (new Date(g.criada) < new Date(a.criada) ? g : a)) : null;
    const horas = antiga ? Math.floor((Date.now() - new Date(antiga.criada)) / 36e5) : 0;
    return `<div class="op-cab"><div class="op-cab-t"><h1>Perguntas</h1>
      <div class="sub-titulo">${abertas.length ? `<b>${n(abertas.length)} esperando resposta</b>${antiga ? ` · a mais antiga há ${horas < 1 ? 'menos de 1 h' : n(horas) + ' h'}` : ''}` : 'Nenhuma pergunta esperando resposta.'}</div></div></div>
    ${abertas.length ? `<div class="aviso">Responder rápido vende. A pergunta sem resposta é alguém com a carteira na mão esperando — e o Mercado Livre olha o tempo de resposta na reputação.</div>` : ''}
    ${abertas.map((g) => `<div class="op-card">
      <div class="op-corpo">
        <div class="op-selos"><span class="op-ped">${esc(g.titulo || g.item_id)}</span><small>${dt(g.criada)}</small></div>
        <p class="perg-texto">“${esc(g.texto)}”</p>
        <label class="op-rot">Resposta sugerida</label>
        <textarea id="resp-${esc(g.id)}" rows="3" maxlength="2000" placeholder="Escreva a resposta">${esc(g.sugestao || '')}</textarea>
        <div class="acoes">
          <button class="btn primario" data-acao="responder" data-id="${esc(g.id)}">Enviar</button>
          <button class="btn" data-acao="sugerir" data-id="${esc(g.id)}">${g.sugestao ? 'Nova sugestão da IA' : 'Sugerir com IA'}</button>
          ${g.permalink ? `<a class="btn" href="${esc(https(g.permalink))}" target="_blank" rel="noopener">Ver o anúncio</a>` : ''}
          ${g.envio ? `<span class="pill ${g.envio === 'ok' ? 'ok' : 'alerta'}">envio: ${esc(g.envio)}</span>` : ''}
        </div><div id="mresp-${esc(g.id)}"></div>
      </div></div>`).join('')}
    ${abertas.length ? '' : '<div class="bloco"><div class="vazio">Nada esperando agora. Quando chegar uma pergunta, ela aparece aqui.</div></div>'}
    <div class="sub-titulo">A sugestão vem da IA que o portal já usa, mas nada é enviado sozinho. Compatibilidade é o tipo de pergunta em que um erro vira devolução.</div>`;
  },
  async opdevolucoes() {
    const [r, vd] = await Promise.all([api('/api/devolucoes'), api('/api/vendas?dias=365').catch(() => ({ pedidos: [] }))]);
    const ped = {}; for (const p of vd.pedidos || []) ped[p.id] = p;
    const base = (r.reclamacoes || []).map((c) => { const p = ped[c.pedido_id];
      return { ...c, produto: p ? (p.itens || []).map((i) => i.titulo).join(' + ') : '', valor: p ? Number(p.total || 0) : null,
        grupo: MOTIVO_GRUPO(c.motivo), acoes: acoesComPrazo(c), dias: diasDe(c.criada) }; });
    const esperando = base.filter((c) => c.status === 'opened' && c.acoes.length);
    const abertas = base.filter((c) => c.status === 'opened' && !c.acoes.length);
    const dev30 = base.filter((c) => c.tipo === 'returns' && diasDe(c.criada) <= 30).length;
    const ped30 = (vd.pedidos || []).filter((p) => diasDe(p.criado) <= 30).length;
    const passo = (c) => { const a = c.acoes[0];
      if (a) return esc(RECL_ACAO[a.action] || a.action || 'responder no Mercado Livre');
      if (c.tipo === 'returns') return 'conferir a peça quando chegar';
      if (c.status === 'opened') return 'acompanhar';
      return 'resolvida'; };
    const cartao = (c, destaque) => `<div class="op-card">
      <div class="op-faixa" style="background:${destaque ? '#b91c1c' : '#1d4ed8'}">${destaque ? 'ESPERANDO VOCÊ' : String(RECL_TIPO[c.tipo] || c.tipo).toUpperCase()}${c.acoes[0] && c.acoes[0].due_date ? ` · até ${dt(c.acoes[0].due_date)}` : ''}</div>
      <div class="op-corpo">
        <div class="op-selos"><span class="op-ped">Pedido ${esc(c.pedido_id || '—')}</span><small>há ${n(c.dias)} dia(s)</small></div>
        <div class="op-itens"><div>${esc(c.produto || 'produto não identificado')}</div></div>
        <div class="op-quem">Motivo: ${esc(c.grupo)}${c.valor ? ` · ${brl(c.valor)}` : ''}</div>
        <div class="op-nf ${destaque ? 'falta' : 'ok'}">O que fazer agora: ${passo(c)}</div>
      </div>
      ${c.pedido_id ? `<div class="op-pe"><a class="btn ${destaque ? 'op-b-nf' : ''}" href="https://www.mercadolivre.com.br/vendas/${esc(c.pedido_id)}/detalhe" target="_blank" rel="noopener">Abrir no Mercado Livre</a></div>` : ''}
    </div>`;
    return `<div class="op-cab"><div class="op-cab-t"><h1>Devoluções</h1>
      <div class="sub-titulo">${esperando.length ? `<b class="ruim">${n(esperando.length)} esperando você</b>` : 'Nada esperando você'} · ${n(abertas.length)} em andamento</div></div>
      <a class="btn" href="#reclamacoes">Ver todas, com histórico</a></div>
    <div class="grade">
      <div class="kpi ${esperando.length ? 'ruim' : 'calmo'}"><span>Esperando você</span><strong>${n(esperando.length)}</strong><small>${esperando.length ? 'tem prazo do Mercado Livre' : 'nenhuma pendência sua'}</small></div>
      <div class="kpi"><span>Em andamento</span><strong>${n(abertas.length)}</strong><small>acompanhar</small></div>
      <div class="kpi"><span>Devoluções em 30 dias</span><strong>${n(dev30)}</strong><small>de ${n(ped30)} pedido(s)</small></div>
    </div>
    ${esperando.map((c) => cartao(c, true)).join('')}
    ${abertas.map((c) => cartao(c, false)).join('')}
    ${esperando.length || abertas.length ? '' : '<div class="bloco"><div class="vazio">Nenhuma devolução aberta. Quando entrar uma, ela aparece aqui com o motivo.</div></div>'}
    <div class="sub-titulo">Devolução por peça errada quase sempre começa numa compatibilidade mal respondida. Vendo o motivo aqui, dá para corrigir o anúncio antes da terceira do mesmo código.</div>`;
  },
  async estoqueml() {
    const r = await api('/api/estoque/plano');
    if (r.erro) return `<div class="aviso erro">${esc(r.erro)}</div>`;
    const s = r.resumo || {};
    const m = r.mudancas || [];
    return `<div><h1>Estoque → Mercado Livre</h1><div class="sub-titulo">O que o portal <b>faria</b> com o estoque lido do fornecedor. Esta tela é só a prévia: <b>nada é enviado ao Mercado Livre aqui</b>.</div></div>
    <div class="bloco"><div class="sub-titulo">Regra em uso: abaixo de <b>${n(r.minimo)}</b> no fornecedor, o anúncio vai a <b>zero</b> e o Mercado Livre pausa sozinho. De ${n(r.minimo)} para cima, vai a quantidade ${r.teto ? `limitada a <b>${n(r.teto)}</b>` : 'como está no fornecedor'}. Os dois números se mudam em Admin (parâmetros).</div></div>
    <div class="grade">
      <div class="kpi ${s.mudam ? 'alerta' : 'calmo'}"><span>Anúncios que mudariam</span><strong>${n(s.mudam)}</strong><small>${n(s.user_products)} produto(s) no Mercado Livre</small></div>
      <div class="kpi ${s.pausar ? 'ruim' : 'calmo'}"><span>Seriam pausados</span><strong>${n(s.pausar)}</strong><small>estoque abaixo de ${n(r.minimo)}</small></div>
      <div class="kpi calmo"><span>Voltariam a ficar ativos</span><strong>${n(s.reativar)}</strong><small>estavam zerados e têm estoque</small></div>
      <div class="kpi"><span>Já estão certos</span><strong>${n(s.iguais)}</strong><small>nada a fazer</small></div>
      <div class="kpi ${s.esperando ? 'alerta' : 'calmo'}"><span>Esperando a 1ª ativação</span><strong>${n(s.esperando)}</strong><small>${n(s.esperando_podem)} já podem subir</small></div>
      <div class="kpi"><span>Pausados por você</span><strong>${n(s.travados)}</strong><small>trava: o estoque não reativa</small></div>
      <div class="kpi ${s.sem_codigo ? 'ruim' : ''}"><span>Sem código do fornecedor</span><strong>${n(s.sem_codigo)}</strong><small>ficam de fora: o portal não sabe o estoque</small></div>
      <div class="kpi ${s.sem_leitura ? 'alerta' : ''}"><span>Sem leitura de estoque</span><strong>${n(s.sem_leitura)}</strong><small>código ligado, mas nunca consultado</small></div>
    </div>
    ${s.sem_codigo ? `<div class="aviso">Estes códigos PP não têm produto do fornecedor vinculado, então o estoque deles não é conhecido e eles não entram na sincronização: <b>${(r.sem_codigo || []).map(esc).join(', ')}</b>. Para incluí-los, vincule o código CenterParts em Produtos e fornecedores.</div>` : ''}
    ${s.esperando ? `<div class="bloco"><h2>Aguardando a primeira ativação</h2>
      <div class="sub-titulo"><b>${n(s.esperando)} anúncio(s)</b> nunca foram ativados pelo portal. Destes, <b>${n(s.esperando_podem)}</b> já têm estoque de ${n(r.minimo)} ou mais e podem subir agora; os outros ${n(s.esperando - s.esperando_podem)} sobem sozinhos assim que o fornecedor repuser.
      Esta lista some conforme os anúncios vão sendo ativados.</div>
      <div class="acoes"><button class="btn primario" data-acao="estoque-largada">Ativar os ${n(s.esperando_podem)} que já têm estoque</button></div>
      <div id="mlargada"></div></div>` : ''}
    <div class="bloco"><h2>Fotos do fornecedor</h2>
      <div class="sub-titulo">O fornecedor troca o endereço da foto quando atualiza o produto, e o anúncio fica com a foto quebrada: o Mercado Livre pausa o anúncio ou ele segue ativo só com a capa.
      Esta ação relê os endereços atuais no catálogo do fornecedor e reenvia a lista de fotos de quem mudou. A capa continua sendo a nossa arte.</div>
      <div class="acoes"><button class="btn" data-acao="fotos-conferir">Conferir as fotos</button>
      <button class="btn primario" data-acao="fotos-aplicar">Mandar as fotos para a fila</button></div>
      <div id="mfotos"></div></div>
    <div class="bloco"><div class="acoes">
      <button class="btn primario" data-acao="estoque-aplicar">Mandar estas mudanças para a fila (${n(s.mudam)})</button>
      <span class="suave">A fila só executa com a trava geral de escrita e a da loja ligadas. Sem isso, os envios ficam marcados como bloqueados.</span></div>
      <div id="mestoqueml"></div></div>
    <div class="bloco"><h2>O que mudaria</h2><div class="sub-titulo">${n(s.mudam)} anúncio(s). Mostrando até 500.</div>
      <div class="tabela"><table><thead><tr><th>Anúncio</th><th>Código</th><th>No fornecedor</th><th>Hoje no ML</th><th>Passaria a</th><th>Efeito</th><th>Lido em</th></tr></thead><tbody>
      ${m.map((x) => `<tr><td><small>${esc(x.sku)}</small><br><small>${esc(x.id)}</small></td><td>${esc(x.codigo)}</td>
        <td${dv(x.estoque_fornecedor)}>${n(x.estoque_fornecedor)}</td><td${dv(x.atual)}>${n(x.atual)}</td>
        <td${dv(x.destino)}><b>${n(x.destino)}</b></td>
        <td><span class="pill ${x.destino === 0 ? 'erro' : x.atual === 0 ? 'ok' : ''}">${esc(x.efeito)}</span></td>
        <td><small>${x.lido_em ? dt(x.lido_em) : '—'}</small></td></tr>`).join('') || '<tr><td colspan="7" class="vazio">Nada mudaria: o Mercado Livre já está igual ao estoque lido.</td></tr>'}
      </tbody></table></div>

    </div>`;
  },
  async despachar() {
    const f = { ped: '', fmt: 'a4', ...(window.__OPF || {}) };
    const r = await api('/api/vendas?dias=30');
    const MODO = { 'xd_drop_off': 'Levar na agência', 'drop_off': 'Levar nos Correios ou agência', 'cross_docking': 'Coleta — eles buscam aqui', 'self_service': 'Flex', 'fulfillment': 'Full', 'custom': 'Envio por conta própria', 'not_specified': 'envio a combinar' };
    const peds = (r.pedidos || []).map(linhaPedido).map((p) => { const e = (p.dados || {}).envio || {}, c = (p.dados || {}).comprador || {}; const pz = e.prazo_despacho ? new Date(e.prazo_despacho) : null;
      // o prazo so vale se a leitura do envio for recente: um dado de dias atras nao prova atraso nenhum
      const lido = e.atualizado ? new Date(e.atualizado) : null, horasLido = lido ? (Date.now() - lido) / 36e5 : null;
      const velho = horasLido == null || horasLido > 12;
      // o proprio ML diz se esta no prazo (sla) e se ainda nem liberou o envio (buffered)
      const naoLiberado = e.substatus === 'buffered';
      const noPrazoML = e.sla === 'on_time';
      const horas = pz ? (pz - Date.now()) / 36e5 : null;
      const atrasado = horas != null && horas < 0 && !naoLiberado && !noPrazoML && !velho;
      const retirada = (p.tags || []).includes('no_shipping'), op = (p.dados || {}).operacao || {};
      return { ...p, e, c, pz, op, horas, atrasado, velho, naoLiberado, noPrazoML, retirada, semEnvio: !e.status && !retirada,
        impressa: !!(e.etiqueta_impressa || e.substatus === 'printed'), nf: p.nf || null }; });
    const pend = peds.filter((p) => p.fase === 'a enviar' || p.fase === 'em andamento' || p.fase === 'pronto para retirada' || (p.retirada && p.op.entregue_em && !p.op.avisado_em && p.status === 'paid'));
    const ordenados = pend.slice().sort((x, y) => (x.pz ? x.pz.getTime() : 9e15) - (y.pz ? y.pz.getTime() : 9e15));
    const lista = f.ped ? ordenados.filter((p) => String(p.id) === String(f.ped)) : ordenados;
    const resumo = (p) => { const it = p.itens || [], t = String((it[0] || {}).titulo || 'pedido');
      return `${esc(t.length > 42 ? t.slice(0, 42) + '…' : t)}${it.length > 1 ? ` + ${n(it.length - 1)}` : ''}`; };
    const atras = pend.filter((p) => p.atrasado).length;
    const h24 = pend.filter((p) => !p.atrasado && p.horas != null && p.horas >= 0 && p.horas < 24).length;
    const semSync = pend.filter((p) => p.semEnvio || p.velho).length;
    const semNf = pend.filter((p) => !p.nf).length, semEtq = pend.filter((p) => !p.retirada && !p.impressa).length;
    const folhas = f.fmt === 'a4tres' ? Math.ceil(semEtq / 3) : semEtq;
    // faixa de prazo no topo do cartao, como no mock: cor + frase em palavras
    const ate = (p) => (p.pz ? ` — despachar até ${dt(p.pz)}` : '');
    const faixa = (p) => { const r = faixaBase(p); return [r[0], r[1] + (p.e.enviado_em ? '' : ate(p))]; };
    const faixaBase = (p) => { if (p.e.enviado_em) return ['#15803d', 'DESPACHADO — o Mercado Livre avisou'];
      if (p.retirada && p.op.entregue_em) return ['#15803d', 'RETIRADA — entregue ao comprador'];
      if (p.retirada && p.op.separado_em) return ['#0f766e', 'PRONTO PARA RETIRAR — aguardando o comprador'];
      if (p.retirada) return ['#0f766e', 'RETIRADA — separar a peça para o comprador buscar (sem envio)'];
      if (p.semEnvio) return ['#475569', 'ENVIO AINDA NÃO SINCRONIZADO — confira no Mercado Livre'];
      if (p.naoLiberado) return ['#475569', 'O MERCADO LIVRE AINDA NÃO LIBEROU ESTE ENVIO'];
      if (p.horas == null) return ['#475569', 'SEM PRAZO INFORMADO'];
      if (p.atrasado) { const d = Math.ceil(-p.horas / 24); return ['#b91c1c', `ATRASADO HÁ ${d} DIA${d > 1 ? 'S' : ''}`]; }
      if (p.horas < 0 && p.noPrazoML) return ['#334155', 'O MERCADO LIVRE AINDA CONSIDERA NO PRAZO'];
      if (p.horas < 0 && p.velho) return ['#475569', 'PRAZO VENCIDO PELA ÚLTIMA LEITURA — confira'];
      if (p.horas < 24) return ['#d97706', 'VENCE HOJE'];
      const d = Math.floor(p.horas / 24); return ['#334155', d === 1 ? 'VENCE AMANHÃ' : `VENCE EM ${d} DIAS`]; };
    // pedido com muitos itens vem recolhido, como no mock
    const itensTxt = (p) => { const it = p.itens || [];
      if (it.length <= 2) return it.map((i) => `<div><b>${n(i.qtd || 1)}&times;</b> ${esc(i.titulo || '')} <small>· ${esc(i.sku || i.id || '')}${fornTxt(i)}</small></div>`).join('');
      const nomes = it.slice(0, 3).map((i) => esc(String(i.titulo || '').split(' ').slice(-2).join(' '))).join(', ');
      return `<div>${nomes} <small>e mais ${n(it.length - 3)}</small></div>`; };
    const acao = (p) => { const url = p.e && p.envio_id ? `https://www.mercadolivre.com.br/vendas/${esc(p.id)}/detalhe` : null;
      if (!p.nf) return `<a class="btn op-b-nf" href="#notas" data-acao="nf-do-pedido" data-id="${esc(p.id)}">Emitir nota fiscal</a>`;
      if (p.retirada) return p.op.entregue_em
        ? `<a class="btn primario" href="https://vendedores.mercadolivre.com.br/vendas/${esc(p.id)}/detalhe" target="_blank" rel="noopener">Abrir no Mercado Livre ↗ e clicar em Avisar entrega</a> <a class="btn" href="#despachar" data-acao="op-estado" data-id="${esc(p.id)}" data-ev="avisado">Já avisei no Mercado Livre</a>`
        : p.op.separado_em
        ? `<a class="btn primario" href="#despachar" data-acao="op-estado" data-id="${esc(p.id)}" data-ev="entregue">Entreguei ao comprador</a> <a class="btn" href="#despachar" data-acao="op-estado" data-id="${esc(p.id)}" data-ev="desfazer">Desfazer separado</a>`
        : `<a class="btn primario" href="#despachar" data-acao="op-estado" data-id="${esc(p.id)}" data-ev="separado">Separei a peça — pronto para retirar</a>`;
      if (p.e.modo === 'self_service') return `<span class="pill">Flex não tem etiqueta</span>`;
      if (p.etiqueta_salva) return `<a class="btn op-b-etq" href="#despachar" data-acao="etq-abrir" data-id="${esc(p.id)}">Reimprimir etiqueta</a>`;
      if (!url) return `<span class="pill">sem envio no Mercado Livre</span>`;
      if (!((p.e.status || p.envio_status) === 'ready_to_ship' && ['ready_to_print', 'printed'].includes(p.e.substatus))) return `<button class="btn op-b-etq" disabled style="opacity:.5" title="O Mercado Livre ainda não liberou a etiqueta">Imprimir etiqueta</button> <small>O Mercado Livre ainda não liberou a etiqueta</small>`;
      return `<a class="btn op-b-etq" href="#despachar" data-acao="etq-abrir" data-id="${esc(p.id)}">Imprimir etiqueta</a>`; };
    const sep = {}; for (const p of pend.filter((x) => x.fase !== 'pronto para retirada' && x.fase !== 'entregue')) for (const i of p.itens || []) { const k = i.sku || i.id; (sep[k] = sep[k] || { t: i.titulo, q: 0 }).q += Number(i.qtd || 1); }
    const linhaTopo = pend.length ? `${n(pend.length)} ${pend.length === 1 ? 'pedido esperando' : 'pedidos esperando'}.${atras ? ` <b class="ruim">${n(atras)} atrasado(s).</b>` : ''}${semNf ? ` ${n(semNf)} sem nota.` : ''}` : 'Nada a despachar agora.';
    return `${semSync ? `<div class="aviso">${n(semSync)} pedido(s) com dado de envio desatualizado ou ausente. O prazo mostrado é o da última leitura do Mercado Livre — confira lá antes de tratar como atraso.</div>` : ''}
    <div class="op-cab">
      <div class="op-cab-t"><h1>Despachar</h1><div class="sub-titulo">${linhaTopo}</div></div>
      <select class="op-ped-sel" data-opf="ped" aria-label="Escolher um pedido">
        <option value="" ${f.ped ? '' : 'selected'}>Todos os pedidos (${n(pend.length)})</option>
        ${ordenados.map((p) => `<option value="${esc(p.id)}" ${String(f.ped) === String(p.id) ? 'selected' : ''}>${esc(p.id)} · ${resumo(p)}</option>`).join('')}
      </select>
      <a class="btn primario" href="#despachar-etq">Imprimir etiquetas (${n(semEtq)})</a>
      <div class="op-fmt">${[['a4', 'A4 inteira'], ['a4tres', 'A4 · 3 por folha'], ['termica', 'Térmica 10 × 15']].map(([v, t]) => `<button class="${f.fmt === v ? 'on' : ''}" data-opf="fmt" data-val="${v}">${t}</button>`).join('')}</div>
    </div>
    <div class="grade">
      <div class="kpi"><span>A despachar</span><strong>${n(pend.length)}</strong><small>${n(pend.reduce((s, p) => s + p.unid, 0))} peça(s)</small></div>
      <div class="kpi ${atras ? 'ruim' : 'calmo'}"><span>Prazo vencido</span><strong>${n(atras)}</strong><small>${atras ? 'despache hoje: atraso derruba a reputação' : 'nenhum atrasado segundo o Mercado Livre'}</small></div>
      <div class="kpi ${h24 ? 'alerta' : 'calmo'}"><span>Vence em 24 h</span><strong>${n(h24)}</strong><small>de ${n(pend.length)} pedido(s)</small></div>
      <div class="kpi ${semNf ? 'ruim' : 'calmo'}"><span>Sem nota fiscal</span><strong>${n(semNf)}</strong><small>${semNf ? 'etiqueta bloqueada até emitir' : 'todas com nota'}</small></div>
      <div class="kpi ${semEtq ? 'alerta' : 'calmo'}"><span>Etiqueta não impressa</span><strong>${n(semEtq)}</strong><small>${folhas ? n(folhas) + ' folha(s) no formato escolhido' : 'nenhuma pendente'}</small></div>
    </div>
    <div class="op-grade">
      <div>
        ${lista.slice(0, 200).map((p) => { const [cor, txt] = faixa(p); return `<div class="op-card">
          <div class="op-faixa" style="background:${cor}">${txt}</div>
          <div class="op-corpo">
            <div class="op-selos"><span class="op-ped">Pedido ${esc(p.id)}</span>${(p.itens || []).length > 1 ? `<span class="op-multi">${n((p.itens || []).length)} itens na mesma caixa</span>` : ''}</div>
            <div class="op-itens">${itensTxt(p)}</div>
            <div class="op-quem"><b>${n(p.unid)} peça(s)</b> · ${esc(MODO[p.e.modo] || p.e.modo || 'envio a combinar')}${p.c.nome ? ` · ${esc(p.c.nome)}` : ''}${p.c.cidade ? ` · ${esc(p.c.cidade)}${p.c.uf ? '/' + esc(p.c.uf) : ''}` : ''}</div>
            ${p.velho && p.e.atualizado ? `<div class="op-prazo"><small>Dado lido do Mercado Livre em ${dt(p.e.atualizado)}</small></div>` : ''}
            ${msgsHtml(p)}
            ${p.retirada ? `<div class="op-passos"><span class="${p.nf ? 'ok' : ''}">${p.nf ? '✓' : '○'} Nota fiscal</span> <span class="${p.op.separado_em ? 'ok' : ''}">${p.op.separado_em ? '✓' : '○'} Separado</span> <span class="${p.op.entregue_em ? 'ok' : ''}">${p.op.entregue_em ? '✓' : '○'} Entregue</span></div>` : ''}
            <div class="op-nf ${p.nf ? 'ok' : 'falta'}">${p.nf ? `&check; NF-e ${esc(p.nf.numero || '')} emitida${p.nf.ambiente === 2 ? ' (homologação — teste)' : ''}${(p.dados || {}).nf_ml ? ' · enviada ao Mercado Livre' : ''}` : 'Sem nota fiscal — etiqueta bloqueada'}</div>
          </div>
          <div class="op-pe">${acao(p)}</div>
        </div>`; }).join('') || '<div class="bloco"><div class="vazio">Nada a despachar agora. Quando entrar uma venda, ela aparece aqui.</div></div>'}
      </div>
      <div class="bloco op-sep"><h2>Lista de separação</h2>
        <div class="sub-titulo">Uma volta só no estoque: somado por produto.</div>
        <div class="tabela"><table class="sem-ordem compacta"><thead><tr><th>Produto</th><th>Peças</th></tr></thead><tbody>
        ${Object.entries(sep).sort((a, b) => b[1].q - a[1].q).map(([k, v]) => `<tr><td>${esc(v.t || '')}<br><small>${esc(k)}</small></td><td><b>${n(v.q)}</b></td></tr>`).join('') || '<tr><td colspan="2" class="vazio">Nada a separar.</td></tr>'}
        </tbody></table></div>
      </div>
    </div>`;
  },
  async painel() {
    const per = Number(window.__PF || 30);
    const [p, adsR, vd, perg, recl] = await Promise.all([api('/api/painel'), api('/api/anuncios').catch(() => ({})),
      api('/api/vendas?dias=' + Math.max(365, per * 2)).catch(() => ({ pedidos: [] })), api('/api/perguntas').catch(() => []), api('/api/reclamacoes').catch(() => [])]);
    const ads = adsR.itens || [];
    const peds = (vd.pedidos || []).map(linhaPedido);
    const agora = Date.now(), dia = 864e5;
    const doPer = (ini, fim) => peds.filter((x) => { const c = new Date(x.criado).getTime(); return c >= ini && c < fim; });
    const atual = doPer(agora - per * dia, agora + 1), antes = doPer(agora - 2 * per * dia, agora - per * dia);
    const A = resumoPedidos(atual), B = resumoPedidos(antes);
    const lojaNome = lojaSel() ? nomeEscopo() : (p.lojas.length === 1 ? p.lojas[0].apelido : 'todas as lojas');
    // série diária do período e do anterior (para o gráfico de área)
    const serie = (lista, ini) => { const v = Array(per).fill(0); for (const x of lista) { if (x.status === 'cancelled') continue; const i = Math.floor((new Date(x.criado).getTime() - ini) / dia); if (i >= 0 && i < per) v[i] += x.total; } return v; };
    const sA = serie(atual, agora - per * dia), sB = serie(antes, agora - 2 * per * dia);
    // mês a mês (12 meses)
    const meses = []; for (let k = 11; k >= 0; k--) { const d = new Date(); d.setDate(1); d.setMonth(d.getMonth() - k); meses.push(d.toISOString().slice(0, 7)); }
    const porMes = Object.fromEntries(meses.map((m) => [m, 0]));
    for (const x of peds) { if (x.status === 'cancelled') continue; const m = new Date(x.criado).toLocaleDateString('sv-SE', { timeZone: 'America/Sao_Paulo' }).slice(0, 7); if (m in porMes) porMes[m] += x.total; }
    const vm = meses.map((m) => porMes[m]);
    // situação dos pedidos do período
    const fases = [['em andamento', '#6366F1'], ['pronto para retirada', '#0D9488'], ['a enviar', '#F59E0B'], ['enviada', '#0EA5E9'], ['entregue', '#16A34A'], ['cancelada', '#E11D48']].map(([t, c]) => ({ t, c, v: atual.filter((x) => x.fase === t).length }));
    // anúncios
    const ultVenda = {}, vend30 = {};
    for (const x of peds) if (x.status !== 'cancelled') for (const i of x.itens || []) { if (!ultVenda[i.id] || x.criado > ultVenda[i.id]) ultVenda[i.id] = x.criado; if (agora - new Date(x.criado) < 30 * dia) vend30[i.id] = (vend30[i.id] || 0) + Number(i.qtd || 1); }
    const ativos = ads.filter((a) => a.status === 'active');
    const stAds = [['active', 'Ativos', '#16A34A'], ['paused', 'Pausados', '#F59E0B'], ['under_review', 'Em revisão', '#E11D48'], ['inactive', 'Inativos', '#7C3AED'], ['closed', 'Finalizados', '#94A3B8']].map(([k, t, c]) => ({ t, c, v: ads.filter((a) => a.status === k).length }));
    const semEstoque = ativos.filter((a) => !(a.estoque > 0)).length, parados60 = ativos.filter((a) => !ultVenda[a.id] || agora - new Date(ultVenda[a.id]) > 60 * dia).length, nunca = ads.filter((a) => !(a.vendidos > 0)).length;
    // curva A: dias de estoque
    const fat30 = {}; for (const x of peds) if (x.status !== 'cancelled' && agora - new Date(x.criado) < 30 * dia) for (const i of x.itens || []) fat30[i.id] = (fat30[i.id] || 0) + Number(i.qtd || 1) * Number(i.unit || 0);
    const ordem = Object.entries(fat30).sort((a, b) => b[1] - a[1]), totF = ordem.reduce((s, [, v]) => s + v, 0);
    let acc = 0; const curvaA = []; for (const [id, v] of ordem) { if (acc >= totF * 0.8) break; acc += v; curvaA.push(id); }
    const porId = Object.fromEntries(ads.map((a) => [a.id, a]));
    const cobertura = curvaA.map((id) => { const a = porId[id] || {}, vd = (vend30[id] || 0) / 30; return { id, titulo: a.titulo || id, estoque: a.estoque, vdia: vd, dias: vd ? Math.floor((a.estoque || 0) / vd) : null, status: a.status }; }).sort((a, b) => (a.dias ?? 1e9) - (b.dias ?? 1e9));
    // pendências
    const aEnviar = peds.filter((x) => x.fase === 'a enviar' || x.fase === 'em andamento'), atrasados = aEnviar.filter((x) => agora - new Date(x.criado) > 10 * dia).length;
    const pergAbertas = Array.isArray(perg) ? perg.filter((g) => g.status === 'UNANSWERED').length : 0;
    const reclAbertas = Array.isArray(recl) ? recl.filter((c) => c.status === 'opened') : [];
    const top = {}; for (const x of atual) if (x.status !== 'cancelled') for (const i of x.itens || []) { const t = top[i.id] || (top[i.id] = { t: i.titulo, v: 0, f: 0 }); t.v += Number(i.qtd || 1); t.f += Number(i.qtd || 1) * Number(i.unit || 0); }
    const top5 = Object.values(top).sort((a, b) => b.f - a.f).slice(0, 5);
    const rotPer = { 7: 'últimos 7 dias', 30: 'últimos 30 dias', 90: 'últimos 90 dias', 180: 'últimos 6 meses', 365: 'últimos 12 meses' }[per] || per + ' dias';
    const cartao = (cls, ic, tit, val, sub, varx, serieV) => `<div class="pk ${cls}"><div class="pk-topo"><span class="pk-ic">${svgIc(ic)}</span><span class="pk-tit">${tit}</span>${varx || ''}</div><strong>${val}</strong><small>${sub}</small>${serieV ? sparkline(String(serieV).split(','), 'currentColor') : ''}</div>`;
    const varia = (a, b, inverso) => (a === b ? '<span class="pk-var">= igual</span>' : b ? `<span class="pk-var ${(a >= b) !== !!inverso ? 'bom' : 'ruim'}">${a >= b ? '▲' : '▼'} ${pct(Math.abs(a - b) / b)}</span>` : '');
    const mesNome = (m) => new Date(m + '-15').toLocaleDateString('pt-BR', { month: 'short' }).replace('.', '');
    const hojeSP = new Date(new Date().toLocaleString('en-US', { timeZone: 'America/Sao_Paulo' })), diaMes = hojeSP.getDate();
    let mtdAnt = 0; for (const x of peds) { if (x.status === 'cancelled') continue; const c = new Date(new Date(x.criado).toLocaleString('en-US', { timeZone: 'America/Sao_Paulo' })); if (c.toISOString().slice(0, 7) === meses[10] && c.getDate() <= diaMes) mtdAnt += x.total; }
    const cresc = mtdAnt ? (vm[11] - mtdAnt) / mtdAnt : null;
    return `<section class="hero">
      <div class="hero-txt"><small>Painel · ${esc(lojaNome)}</small><h1>Como a loja está indo</h1>
        <p>${esc(rotPer)}: <b>${brl(A.fat)}</b> em <b>${n(A.pedidos)}</b> pedidos ${B.fat ? (A.fat >= B.fat ? '— <b class="hero-sobe">acima</b> do período anterior' : '— <b class="hero-desce">abaixo</b> do período anterior') : ''}.</p>
        <div class="hero-filtros">${[7, 30, 90, 180, 365].map((d) => `<button class="chip ${d === per ? 'on' : ''}" data-pf="${d}">${{ 7: '7 dias', 30: '30 dias', 90: '90 dias', 180: '6 meses', 365: '12 meses' }[d]}</button>`).join('')}</div></div>
      ${ILUSTRA_PAINEL}
    </section>
    <div class="pk-grade">
      ${cartao('azul', 'dinheiro', 'Faturamento', brl(A.fat), 'antes: ' + brl(B.fat), varia(A.fat, B.fat), sA.join(','))}
      ${cartao('indigo', 'carrinho', 'Pedidos', n(A.pedidos), n(A.unidades) + ' unidades', varia(A.pedidos, B.pedidos))}
      ${cartao('ciano', 'estrela', 'Ticket médio', brl(A.ticket), 'antes: ' + brl(B.ticket), varia(A.ticket, B.ticket))}
      ${cartao('verde', 'grafico', 'Lucro', brl(A.luc), A.sem_custo ? n(A.sem_custo) + ' pedido(s) sem custo' : 'margem ' + (A.margem == null ? '—' : pct(A.margem)), varia(A.luc, B.luc))}
      ${cartao('ambar', 'caminhao', 'Tarifas + frete', brl(A.tar + A.fre), A.fat ? pct((A.tar + A.fre) / A.fat) + ' do faturamento' : '—', varia(A.fat ? (A.tar + A.fre) / A.fat : 0, B.fat ? (B.tar + B.fre) / B.fat : 0, true))}
      ${cartao('rosa', 'alerta', 'Cancelamentos', n(A.cancelados), A.taxa_cancel == null ? '—' : pct(A.taxa_cancel) + ' dos pedidos', varia(A.cancelados, B.cancelados, true))}
    </div>
    <div class="pg2">
      <div class="pc larga"><div class="pc-cab"><h2>Faturamento por dia</h2><span class="leg"><i class="l1"></i>período <i class="l2"></i>anterior</span></div>${graficoArea(sA, sB)}</div>
      <div class="pc"><div class="pc-cab"><h2>Situação dos pedidos</h2></div>${rosca(fases)}</div>
    </div>
    <div class="pg2">
      <div class="pc larga"><div class="pc-cab"><h2>Mês a mês</h2>${cresc == null ? '' : `<span class="pk-var ${cresc >= 0 ? 'bom' : 'ruim'}">${cresc >= 0 ? '▲' : '▼'} ${pct(Math.abs(cresc))} contra os mesmos ${diaMes} dias do mês passado</span>`}</div>
        <div class="colunas">${vm.map((v, i) => `<div class="col${i === 11 ? ' atual' : ''}" title="${esc(meses[i])}: ${brl(v)}"><b style="height:${Math.round((v / Math.max(1, ...vm)) * 100)}%"></b><span>${mesNome(meses[i])}</span></div>`).join('')}</div></div>
      <div class="pc"><div class="pc-cab"><h2>Pendências</h2></div><div class="pend">
        <a href="#expedicao" class="pd ${atrasados ? 'ruim' : ''}">${svgIc('caixa')}<b>${n(aEnviar.length)}</b><span>pagos e ainda não entregues${atrasados ? ` · ${n(atrasados)} há mais de 10 dias` : ''}</span></a>
        <a href="#perguntas" class="pd ${pergAbertas ? 'atencao' : ''}">${svgIc('olho')}<b>${n(pergAbertas)}</b><span>perguntas sem resposta</span></a>
        <a href="#reclamacoes" class="pd ${reclAbertas.length ? 'ruim' : ''}">${svgIc('alerta')}<b>${n(reclAbertas.length)}</b><span>reclamações abertas</span></a>
        <a href="#fila" class="pd ${p.fila.erros ? 'ruim' : ''}">${svgIc('fila')}<b>${n(p.fila.pendentes)}</b><span>na fila do ML${p.fila.erros ? ` · ${n(p.fila.erros)} erro(s)` : ''}</span></a>
      </div></div>
    </div>
    <div class="pg2">
      <div class="pc"><div class="pc-cab"><h2>Anúncios</h2><a href="#anuncios">ver todos →</a></div>${rosca(stAds.filter((x) => x.v))}
        <div class="mini3"><div><b>${n(semEstoque)}</b><span>ativos sem estoque</span></div><div><b>${n(parados60)}</b><span>sem venda há 60 dias</span></div><div><b>${n(nunca)}</b><span>nunca venderam</span></div></div></div>
      <div class="pc larga"><div class="pc-cab"><h2>Top 5 do período</h2><a href="#analise">ranking completo →</a></div>${top5.length ? barrasH(top5.map((x) => ({ t: x.t + ' · ' + n(x.v) + ' unid.', v: x.f, c: '#4F46E5' })), brl) : '<div class="vazio">Nenhuma venda no período.</div>'}</div>
    </div>
    <div class="pc"><div class="pc-cab"><h2>Curva A — quantos dias o estoque aguenta</h2><small>Anúncios que fazem 80% do faturamento dos últimos 30 dias, pelo ritmo de venda atual.</small></div>
      <div class="tabela"><table><thead><tr><th>Anúncio</th><th>Vendas/dia</th><th>Estoque</th><th>Dura</th></tr></thead><tbody>
      ${cobertura.slice(0, 15).map((c) => `<tr><td>${esc(c.titulo)}<br><small>${esc(c.id)}</small></td><td${dv(c.vdia)}>${c.vdia.toLocaleString('pt-BR', { maximumFractionDigits: 1 })}</td><td>${n(c.estoque)}</td><td${dv(c.dias)}>${c.dias == null ? '—' : `<span class="pill ${c.dias < 7 ? 'erro' : c.dias < 20 ? 'alerta' : 'ok'}">${n(c.dias)} dias</span>`}</td></tr>`).join('') || '<tr><td colspan="4" class="vazio">Sem vendas nos últimos 30 dias.</td></tr>'}
      </tbody></table></div></div>
    <div class="pc"><div class="pc-cab"><h2>Últimas vendas</h2><a href="#vendas">todas as vendas →</a></div><div class="tabela"><table class="sem-ordem"><thead><tr><th>Data</th><th>Itens</th><th>Total</th><th>Situação</th></tr></thead><tbody>
      ${peds.slice(0, 8).map((x) => `<tr><td>${dt(x.criado)}</td><td>${(x.itens || []).map((i) => `${n(i.qtd)}× ${esc(i.titulo)}`).join('<br>')}</td><td>${brl(x.total)}</td><td><span class="pill ${{ 'a enviar': 'alerta', 'em andamento': 'alerta', 'pronto para retirada': 'alerta', entregue: 'ok', cancelada: 'erro' }[x.fase] || ''}">${esc(x.fase)}</span></td></tr>`).join('') || '<tr><td colspan="4" class="vazio">—</td></tr>'}
    </tbody></table></div></div>
    <small class="rodape-painel">Dados já gravados no portal (abrir o painel não consulta o ML). Escrita no ML: ${p.escrita_global ? 'ligada' : 'desligada (trava geral)'} · avisos do ML nas últimas 24 h: ${n(p.eventos.hoje)}${p.etiquetas.gravadas ? ` · etiquetas do bot: ${n(p.etiquetas.gravadas)}` : ''}${p.catalogo.codigos ? ` · códigos no catálogo: ${n(p.catalogo.codigos)}` : ''}</small>`;
  },
  async etiquetas() {
    const l = await api('/api/etiquetas');
    const cor = { confirmada: 'ok', corrigida: 'ok', lida: 'alerta', corrigir: 'erro', erro: 'erro' };
    return `<div><h1>Etiquetas (bot)</h1><div class="sub-titulo">O que chegou pelo Telegram. Nada vai ao ML sem aprovação.</div></div>
    <div class="bloco"><div class="tabela"><table><thead><tr><th>Recebida</th><th>Código</th><th>Descrição</th><th>Linha</th><th>Anos</th><th>Portas</th><th>Confiança</th><th>Status</th></tr></thead><tbody>
    ${l.map((e) => `<tr><td>${dt(e.recebido_em)}</td><td>${esc(e.codigo)}</td><td>${esc(e.texto_original)}</td><td>${esc(e.linha)}</td><td>${e.ano_ini ?? ''}${e.ano_fim ? '–' + e.ano_fim : e.ano_ini ? '+' : ''}</td><td>${esc(e.portas)}</td><td>${esc(e.confianca)}</td><td><span class="pill ${cor[e.status] || ''}">${esc(e.status)}</span></td></tr>`).join('') || '<tr><td colspan="8" class="vazio">Nenhuma etiqueta ainda.</td></tr>'}
    </tbody></table></div></div>`;
  },
  async fila() {
    const [f, h] = await Promise.all([api('/api/fila'), api('/api/historico')]);
    const cor = { concluido: 'ok', pendente: 'alerta', bloqueado: '', erro: 'erro', executando: 'alerta' };
    return `<div><h1>Fila e histórico</h1><div class="sub-titulo">Tudo que o sistema pediu ao ML e o que de fato foi feito.</div></div>
    <div class="grade2">
    <div class="bloco"><h2>Fila</h2>${avisoFixo('__MFILA')}<div class="tabela"><table><thead><tr><th>#</th><th>Quando</th><th>Tipo</th><th>Referência</th><th>Status</th><th>HTTP</th><th></th></tr></thead><tbody>
      ${f.map((j) => `<tr><td>${esc(j.id)}</td><td>${dt(j.criado_em)}</td><td>${esc(j.tipo)}</td><td>${esc(j.referencia)}</td><td><span class="pill ${cor[j.status] || ''}">${esc(j.status)}</span>${j.motivo ? `<br><small>${esc(j.motivo)}</small>` : ''}</td><td>${j.http_status ?? ''}</td>
        <td>${(j.status === 'bloqueado' || j.status === 'erro') && j.metodo !== 'GET' ? `<button class="btn" data-acao="fila-reenviar" data-id="${esc(j.id)}">Tentar de novo</button>` : ''}</td></tr>`).join('') || '<tr><td colspan="7" class="vazio">Fila vazia.</td></tr>'}
    </tbody></table></div></div>
    <div class="bloco"><h2>Histórico (auditoria)</h2><div class="tabela"><table><thead><tr><th>#</th><th>Quando</th><th>Origem</th><th>Ação</th><th>HTTP</th></tr></thead><tbody>
      ${h.map((a) => `<tr><td>${a.id}</td><td>${dt(a.em)}</td><td>${esc(a.origem)}</td><td>${esc(a.metodo)} ${esc(a.caminho)}</td><td>${a.http_status ?? ''}</td></tr>`).join('') || '<tr><td colspan="5" class="vazio">Sem registros.</td></tr>'}
    </tbody></table></div></div></div>`;
  },
  async dominios() {
    const d = await api('/api/dominios');
    if (d.erro) return `<h1>Domínios</h1><div class="aviso">Só o administrador do sistema vê esta tela.</div>`;
    return `<div><h1>Domínios</h1><div class="sub-titulo">Aviso no Telegram 60, 30 e 7 dias antes de vencer.</div></div>
    <div class="bloco"><div class="tabela"><table><thead><tr><th>Domínio</th><th>Nosso</th><th>Registrador</th><th>Vence</th><th>Faltam</th><th>Obs.</th></tr></thead><tbody>
    ${d.map((x) => `<tr><td>${esc(x.dominio)}${x.principal ? ' <span class="pill ok">principal</span>' : ''}</td><td>${x.nosso ? 'sim' : 'não'}</td><td>${esc(x.registrador)}</td><td>${x.vence_em ? new Date(x.vence_em + 'T12:00').toLocaleDateString('pt-BR') : '—'}</td><td><span class="pill ${x.dias_para_vencer < 30 ? 'erro' : x.dias_para_vencer < 60 ? 'alerta' : 'ok'}">${x.dias_para_vencer} dias</span></td><td>${esc(x.observacao)}</td></tr>`).join('')}
    </tbody></table></div></div>`;
  },
  async certificado() {
    const { empresas } = await api('/api/empresas');
    const cnpjs = empresas.filter((e) => e.dados?.tipo !== 'cpf');
    const lista = await api('/api/certificado');
    const d = (x) => (x ? new Date(x).toLocaleDateString('pt-BR') : '—');
    const dias = (x) => (x ? Math.floor((new Date(x) - Date.now()) / 864e5) : null);
    const nomeEmp = (id) => esc(empresas.find((e) => e.id === id)?.dados?.xNome || '—');
    if (!cnpjs.length) return `<h1>Certificado digital (A1)</h1><div class="aviso">Cadastre primeiro uma empresa com CNPJ em <a href="#empresas">Empresas e lojas</a>.</div>`;
    setTimeout(prepararCert, 0);
    return `<div><h1>Certificado digital (A1)</h1><div class="sub-titulo">Usado só para assinar a NF-e. O arquivo e a senha ficam cifrados no banco e nunca aparecem em tela.</div></div>
    <div class="bloco"><label class="sel-emp">Empresa<select id="selemp">${cnpjs.map((e) => `<option value="${esc(e.id)}">${esc(e.dados.xNome)} · CNPJ ${esc(e.dados.cnpj || '—')}</option>`).join('')}</select></label>
      <div id="sitemp"></div></div>
    <div class="bloco"><h2>Enviar certificado</h2><form id="fcert" class="form-cert" autocomplete="off">
      <label>Arquivo do certificado (.pfx ou .p12)<input type="file" name="arq" accept=".pfx,.p12" required></label>
      <label>Senha do certificado<input type="password" name="senha" required autocomplete="new-password"></label>
      <button class="btn primario" type="submit">Conferir e salvar</button><div id="mcert"></div></form></div>
    <div class="bloco"><h2>Teste de conexão com a SEFAZ-SP</h2><div class="sub-titulo">Só pergunta se o serviço está no ar, usando o certificado. Não emite nota.</div>
      <p><button class="btn primario" id="btsefaz" type="button">Testar homologação</button></p><div id="msefaz"></div></div>
    <div class="bloco"><h2>Nota fiscal de teste (homologação)</h2><div class="sub-titulo">Emite uma NF-e de R$ 10,00 sem valor fiscal, só para testar a emissão.</div>
      <p><button class="btn primario" id="btnfe" type="button">Emitir nota de teste</button></p><div id="mnfe"></div>
      <div class="tabela"><table><thead><tr><th>Quando</th><th>Empresa</th><th>Nº</th><th>Chave</th><th>Resultado</th><th>Protocolo</th></tr></thead><tbody id="lnfe"><tr><td colspan="6" class="vazio">Carregando…</td></tr></tbody></table></div></div>
    <div class="bloco"><h2>Certificados enviados</h2><div class="tabela"><table><thead><tr><th>Enviado</th><th>Empresa</th><th>Titular</th><th>CNPJ</th><th>Válido até</th><th>Situação</th><th>Por</th></tr></thead><tbody>
    ${lista.map((c) => { const f = dias(c.valido_ate); return `<tr><td>${dt(c.enviado_em)}</td><td>${nomeEmp(c.empresa)}</td><td>${esc(c.titular)}</td><td>${esc(c.cnpj)}</td><td>${d(c.valido_ate)}${f != null ? ` <span class="pill ${f < 30 ? 'erro' : f < 60 ? 'alerta' : 'ok'}">${f} dias</span>` : ''}</td><td>${c.ativo ? '<span class="pill ok">em uso</span>' : '<span class="pill">substituído</span>'}</td><td>${esc(c.enviado_por)}</td></tr>`; }).join('') || '<tr><td colspan="7" class="vazio">Nenhum certificado enviado.</td></tr>'}
    </tbody></table></div></div>`;
  },
  async empresas() {
    const r = await api('/api/empresas');
    window.__EMP = r;
    setTimeout(prepararEmpresa, 0);
    const opcoes = (sel) => `<option value="">— sem empresa vinculada —</option>` + r.empresas.filter((e) => e.minha || e.id === sel).map((e) => `<option value="${esc(e.id)}" ${e.id === sel ? 'selected' : ''}>${esc(e.dados.xNome)}${e.dados.cnpj ? ' · ' + esc(e.dados.cnpj) : ' · CPF'}</option>`).join('');
    const sitLoja = (l) => { const e = r.empresas.find((x) => x.id === l.empresa);
      if (!e) return '<span class="pill alerta">Falta vincular uma empresa para emitir nota</span>';
      if (e.dados.tipo === 'cpf') return '<span class="pill">CPF — não emite nota</span>';
      if (!e.situacao.pode) return `<span class="pill alerta">${esc(e.situacao.motivo)}</span>`;
      return e.certificado ? '<span class="pill ok">Pronta para emitir nota</span>' : '<span class="pill alerta">Falta o certificado digital</span>'; };
    return `<div><h1>Empresas e lojas</h1><div class="sub-titulo">Ao conectar uma conta do Mercado Livre, o portal já traz a empresa dela (CNPJ, razão social, inscrições e endereço) e vincula à loja. Complete o que faltar. Quem tem acesso à loja vê a empresa dela; dono e sócio podem editar; só o dono troca a empresa vinculada.</div></div>
    <div class="bloco"><h2>Lojas do Mercado Livre</h2><div class="tabela"><table><thead><tr><th>Loja</th><th>Empresa vinculada</th><th>Situação para nota fiscal</th><th></th></tr></thead><tbody>
      ${r.lojas.map((l) => l.desconectada_em
        ? `<tr><td>${esc(l.apelido)}</td><td colspan="2"><span class="pill alerta">Desconectada em ${new Date(l.desconectada_em).toLocaleDateString('pt-BR')}</span> Os dados ficam guardados até ${new Date(new Date(l.desconectada_em).getTime() + 90 * 864e5).toLocaleDateString('pt-BR')} e depois podem ser apagados. Para voltar, use "Conectar conta do Mercado Livre".</td><td></td></tr>`
        : `<tr><td>${esc(l.apelido)}<br><small>${esc(NOME_PAPEL[l.papel] || l.papel)}</small></td><td>${l.papel === 'dono' ? `<select class="vinc" data-loja="${esc(l.id)}">${opcoes(l.empresa)}</select>` : esc(r.empresas.find((e) => e.id === l.empresa)?.dados?.xNome || '— sem empresa vinculada —')}</td><td>${sitLoja(l)}</td><td>${['dono', 'socio'].includes(l.papel) ? `<button class="btn" type="button" data-acao="recarregar" data-loja="${esc(l.id)}">Recarregar dados do Mercado Livre</button> ` : ''}${l.papel === 'dono' ? `<button class="btn" type="button" data-acao="desconectar" data-loja="${esc(l.id)}" data-nome="${esc(l.apelido)}">Desconectar</button>` : ''}</td></tr>`).join('') || '<tr><td colspan="4" class="vazio">Nenhuma loja conectada em seu nome.</td></tr>'}
    </tbody></table></div><div id="mvinc"></div><p><button class="btn" id="btconml" type="button">Conectar conta do Mercado Livre</button></p></div>
    <div class="bloco"><h2>Empresas</h2><div class="tabela"><table><thead><tr><th>Empresa</th><th>Tipo</th><th>Situação</th><th>Certificado</th><th></th></tr></thead><tbody>
      ${r.empresas.map((e) => `<tr><td>${esc(e.dados.xNome)}${e.dados.cnpj ? '<br><small>CNPJ ' + esc(e.dados.cnpj) + '</small>' : ''}</td><td>${e.dados.tipo === 'cpf' ? 'CPF' : 'CNPJ'}</td><td><span class="pill ${e.situacao.pode ? 'ok' : e.dados.tipo === 'cpf' ? '' : 'alerta'}">${esc(e.situacao.motivo)}</span></td><td>${e.dados.tipo === 'cpf' ? '—' : e.certificado ? 'até ' + new Date(e.certificado.valido_ate).toLocaleDateString('pt-BR') : '<a href="#certificado">enviar</a>'}</td><td>${e.pode_editar ? `<button class="btn editar" type="button" data-id="${esc(e.id)}">Editar</button>` : '<small>só leitura</small>'}</td></tr>`).join('') || '<tr><td colspan="5" class="vazio">Nenhuma empresa cadastrada.</td></tr>'}
    </tbody></table></div><p><button class="btn primario" id="btnova" type="button">+ Nova empresa</button></p></div>
    <div class="bloco" id="blocoform" style="display:none"><h2 id="tituloform">Nova empresa</h2><div class="sub-titulo">Os dados precisam ser iguais ao cadastro na SEFAZ (CADESP). Pode salvar incompleto e terminar depois. O CEP preenche o endereço e o código do município.</div>
      <form id="femit" class="form-cert form-emit" autocomplete="off"><input type="hidden" name="id">
        <label>Tipo<select name="tipo"><option value="cnpj">CNPJ — emite nota fiscal</option><option value="cpf">CPF — não emite nota fiscal</option></select></label>
        <label>Razão social / nome do titular<input name="xNome" maxlength="60" required></label>
        <label>Nome fantasia<input name="xFant" maxlength="60"></label>
        <label>CNPJ<input name="cnpj" inputmode="numeric"></label>
        <label>Inscrição estadual<input name="ie" inputmode="numeric"></label>
        <label>Regime tributário<select name="regime"><option value="mei">MEI (CRT 4)</option><option value="simples">Simples Nacional (CRT 1)</option><option value="simples_excesso">Simples — excesso de sublimite (CRT 2)</option><option value="presumido">Lucro Presumido (CRT 3)</option><option value="real">Lucro Real (CRT 3)</option></select></label>
        <label>CEP<input name="CEP" inputmode="numeric"></label>
        <label>Rua<input name="xLgr" maxlength="60"></label>
        <label>Número<input name="nro" maxlength="60"></label>
        <label>Complemento<input name="xCpl" maxlength="60"></label>
        <label>Bairro<input name="xBairro" maxlength="60"></label>
        <label>Cidade<input name="xMun" maxlength="60"></label>
        <label>Código IBGE do município<input name="cMun" inputmode="numeric"></label>
        <label>Telefone<input name="fone" inputmode="tel"></label>
        <label>E-mail<input name="email" type="email" maxlength="60"></label>
        <button class="btn primario" type="submit">Salvar empresa</button><div id="memit"></div></form></div>`;
  },

  async acessos() {
    const r = await api('/api/acessos');
    const minhas = r.lojas.filter((l) => l.pode_gerir), gerencio = r.lojas.filter((l) => !l.pode_gerir);
    const opc = (sel) => r.papeis.map((p) => `<option value="${p}" ${p === sel ? 'selected' : ''}>${NOME_PAPEL[p]}</option>`).join('');
    const pessoa = (l, x) => `<tr><td>${esc(x.email)}${x.nome ? '<br><small>' + esc(x.nome) + '</small>' : ''}</td><td>${x.papel === 'dono' ? '<span class="pill ok">dono</span>' : l.pode_gerir && x.id !== String(r.eu) ? `<select class="mpapel" data-loja="${esc(l.id)}" data-email="${esc(x.email)}">${opc(x.papel)}</select>` : esc(NOME_PAPEL[x.papel])}</td>
      <td>${x.papel !== 'dono' && (l.pode_gerir || x.id === String(r.eu)) ? `<button class="btn" data-acao="tirar-acesso" data-loja="${esc(l.id)}" data-usuario="${esc(x.id)}">${x.id === String(r.eu) ? 'Sair desta loja' : 'Tirar acesso'}</button>` : ''}</td></tr>`;
    return `<div><h1>Acessos e convites</h1><div class="sub-titulo">Sócio: controle total, igual ao dono. Gerente: dia a dia (anúncios, estoque, vendas, notas, empréstimos), sem acessos, certificado e configurações. Operador: parte física (estoque, expedição, etiquetas). Leitura: só vê.</div></div>
    ${minhas.map((l) => { const outros = l.pessoas.filter((x) => x.id !== String(r.eu));
      return `<div class="bloco"><h2>${esc(l.apelido)} <small>(${esc(NOME_PAPEL[l.papel])})</small></h2>
      ${outros.length ? `<div class="aviso">Esta loja também é gerenciada por: ${outros.map((x) => esc(x.email) + ' (' + esc(NOME_PAPEL[x.papel]) + ')').join(', ')}.</div>` : '<div class="aviso ok">Só você acessa esta loja.</div>'}
      <div class="tabela"><table><thead><tr><th>Pessoa</th><th>Nível</th><th></th></tr></thead><tbody>${l.pessoas.map((x) => pessoa(l, x)).join('')}</tbody></table></div>
      <form class="form-cert fconv" data-loja="${esc(l.id)}" autocomplete="off"><label>Gmail da pessoa<input name="email" type="email" required placeholder="nome@gmail.com"></label>
      <label>Nível<select name="papel">${opc('gerente')}</select></label><button class="btn primario" type="submit">Liberar acesso</button><div class="mconv"></div></form></div>`; }).join('') || '<div class="aviso">Você não é dono nem sócio de nenhuma loja.</div>'}
    <div class="bloco"><h2>Lojas que você gerencia</h2><div class="tabela"><table><thead><tr><th>Loja</th><th>Seu nível</th><th>Dono / sócios</th><th></th></tr></thead><tbody>
      ${gerencio.map((l) => `<tr><td>${esc(l.apelido)}</td><td>${esc(NOME_PAPEL[l.papel])}</td><td>${l.pessoas.filter((x) => ['dono', 'socio'].includes(x.papel)).map((x) => esc(x.email) + ' (' + esc(NOME_PAPEL[x.papel]) + ')').join('<br>')}</td>
        <td><button class="btn" data-acao="tirar-acesso" data-loja="${esc(l.id)}" data-usuario="${esc(r.eu)}">Sair desta loja</button></td></tr>`).join('') || '<tr><td colspan="4" class="vazio">Você não gerencia loja de outra pessoa.</td></tr>'}
    </tbody></table></div></div>
    <div class="bloco"><h2>Telas por nível</h2><div class="sub-titulo">Leitura: painel, vendas, anúncios, métricas, estoque, empréstimos e etiquetas (só ver). Operador: + expedição, devoluções, fotos. Gerente: + comunicação, produtos, kits, anúncios (alterar), financeiro e notas. Dono/sócio: tudo da loja, inclusive acessos e certificado. Domínios e Admin: só o administrador do sistema.</div></div>`;
  },
  async estoque() {
    const r = await api('/api/estoques');
    const ests = r.estoques;
    if (!ests.length) return `<div><h1>Estoque e compras</h1></div><div class="bloco"><h2>Criar meu estoque</h2><div class="sub-titulo">O estoque físico é a peça que existe de verdade com você. Um estoque pode servir a várias lojas suas.</div>
      <form id="fnovoest" class="form-cert">${(() => { const lt = /^\d+$/.test(lojaSel()) ? (r.lojas || []).find((l) => l.id === lojaSel() && ['dono', 'socio'].includes(l.papel) && !l.estoque) : null; return lt ? `<input type="hidden" name="loja" value="${esc(lt.id)}"><label>Nome<input name="nome" required value="Estoque ${esc(lt.apelido)}"></label>` : '<label>Nome<input name="nome" required value="Meu estoque"></label>'; })()}<button class="btn primario">Criar</button><div id="mnovoest"></div></form></div>`;
    // abre no estoque da loja escolhida no topo (se ela tiver); senão no último escolhido
    const lojaTopo = /^\d+$/.test(lojaSel()) ? (r.lojas || []).find((l) => l.id === lojaSel()) : null;
    if (lojaTopo?.estoque && window.__EST_LOJA !== lojaTopo.id && ests.some((e) => e.id === lojaTopo.estoque)) { window.__EST = lojaTopo.estoque; window.__EST_LOJA = lojaTopo.id; }
    const sel = window.__EST && ests.some((e) => e.id === window.__EST) ? window.__EST : ests[0].id;
    const semEst = lojaTopo && !lojaTopo.estoque && ['dono', 'socio'].includes(lojaTopo.papel) ? lojaTopo : null;
    window.__EST = sel;
    const d = await api('/api/estoque?e=' + encodeURIComponent(sel));
    window.__ESTD = d;
    const pode = d.nivel >= 2;
    const resv = {}; (d.reservas || []).forEach((r) => { resv[r.sku] = (resv[r.sku] || 0) + Number(r.qtd || 0); });
    const itens = d.itens.map((i) => ({ ...i, reservado: resv[i.sku] || 0, valor: i.qtd > 0 && i.custo_medio != null ? i.qtd * i.custo_medio : 0,
      sit: i.qtd < 0 ? 'negativo' : i.qtd === 0 ? 'zerado' : i.estoque_min != null && i.qtd <= i.estoque_min ? 'baixo' : 'ok' }));
    const tot = { itens: itens.length, unid: itens.reduce((s, i) => s + Math.max(i.qtd, 0), 0), valor: itens.reduce((s, i) => s + i.valor, 0),
      neg: itens.filter((i) => i.sit === 'negativo').length, baixo: itens.filter((i) => i.sit === 'baixo').length, semGiro: itens.filter((i) => i.qtd > 0 && !i.saidas90).length,
      semCusto: itens.filter((i) => i.qtd > 0 && i.custo_medio == null).length, resv: (d.reservas || []).reduce((t, r) => t + Number(r.qtd || 0), 0) };
    const sitPill = { negativo: 'erro', zerado: 'alerta', baixo: 'alerta', ok: 'ok' }, sitTxt = { negativo: 'negativo', zerado: 'zerado', baixo: 'abaixo do mínimo', ok: 'ok' };
    const opt = (l) => l.map(([v, t]) => `<option value="${v}">${t}</option>`).join('');
    const listaSku = `<datalist id="dl-sku">${itens.map((i) => `<option value="${esc(i.sku)}">${esc(i.descricao || '')}</option>`).join('')}</datalist>`;
    return `<div><h1>Estoque e compras</h1><div class="sub-titulo">Estoque físico (peça que existe de verdade), separado do estoque anunciado no ML. Todo lançamento fica no histórico com quem fez, quando, origem e documento; correções guardam o antes e o depois.</div></div>
    ${semEst ? `<div class="aviso">A loja <b>${esc(semEst.apelido)}</b> ainda não tem estoque próprio. <form id="fnovoest" class="form-cert" style="margin-top:8px"><input type="hidden" name="loja" value="${esc(semEst.id)}"><label>Nome<input name="nome" required value="Estoque ${esc(semEst.apelido)}"></label><button class="btn primario">Criar estoque desta loja</button><div id="mnovoest"></div></form><small>Fica no nome do dono da loja e já é ligado a ela, sem misturar com outro estoque.</small></div>` : ''}
    <div class="bloco filtros"><label class="largo">Estoque <select id="selest">${ests.map((e) => `<option value="${e.id}" ${e.id === sel ? 'selected' : ''}>${esc(e.nome)}${e.meu ? '' : ' — de ' + esc(e.dono_nome || e.dono_email)}${e.lojas ? ' · ' + esc(e.lojas) : ''}</option>`).join('')}</select></label></div>
    <div class="grade">
      <div class="kpi"><span>Itens</span><strong>${n(tot.itens)}</strong><small>${n(tot.unid)} unidades</small></div>
      <div class="kpi"><span>Valor em estoque</span><strong>${brl(tot.valor)}</strong><small>pelo custo médio${tot.semCusto ? ` · ${tot.semCusto} sem custo` : ''}</small></div>
      <div class="kpi"><span>Reservado</span><strong>${n(tot.resv)}</strong><small>vendas pagas ainda não enviadas</small></div>
      <div class="kpi"><span>Negativos</span><strong>${n(tot.neg)}</strong><small>saída sem saldo</small></div>
      <div class="kpi"><span>Abaixo do mínimo</span><strong>${n(tot.baixo)}</strong><small>repor</small></div>
      <div class="kpi"><span>Sem giro (90 dias)</span><strong>${n(tot.semGiro)}</strong><small>com saldo e sem saída</small></div>
    </div>
    ${tot.neg ? `<div class="aviso">${tot.neg} item(ns) com estoque negativo: saída registrada sem saldo; regulariza na próxima entrada.</div>` : ''}
    ${pode ? `<div class="grade2"><div class="bloco"><h2>Lançar movimento</h2><form id="fmov" class="form-cert" autocomplete="off">${listaSku}
      <label>Tipo<select name="tipo" id="mov-tipo">${opt([['entrada', 'Entrada'], ['saida', 'Saída'], ['ajuste', 'Ajuste (+ ou −)'], ['inventario', 'Contagem (inventário)'], ...((d.transferir_para || []).length ? [['transferencia', 'Transferência entre meus estoques']] : [])])}</select></label>
      <label>Origem<select name="origem" id="mov-origem"></select></label>
      <label>SKU / código<input name="sku" required maxlength="60" list="dl-sku"></label><label>Descrição<input name="descricao" maxlength="200"></label>
      <label><span id="mov-qtd-rot">Quantidade</span><input name="qtd" required inputmode="decimal"></label>
      <label data-so="entrada ajuste">Custo unitário (R$)<input name="custo" inputmode="decimal" placeholder="opcional"></label>
      <label data-so="transferencia">Para o estoque<select name="para">${(d.transferir_para || []).map((e) => `<option value="${e.id}">${esc(e.nome)}</option>`).join('')}</select></label>
      <label data-so="entrada saida ajuste">Nota / documento<input name="documento" maxlength="80" placeholder="nº ou chave da NF"></label>
      <label data-so="entrada saida">Fornecedor / cliente<input name="fornecedor" maxlength="120"></label>
      <label>Referência<input name="referencia" maxlength="200" placeholder="pedido, motivo…"></label>
      <button class="btn primario" type="submit">Lançar</button><div id="mmov"></div></form></div>
      <div class="bloco"><h2>Entrada por nota fiscal (XML)</h2><div class="sub-titulo">Escolha o XML da nota de compra. O portal lê os itens, sugere o SKU e o custo (com IPI, ST, frete e desconto da nota) para você conferir antes de lançar.</div>
        <form id="fxml" class="form-cert"><label>Arquivo XML<input type="file" name="arq" accept=".xml,text/xml" required></label><button class="btn" type="submit">Ler nota</button><div id="mxml"></div></form><div id="rxml"></div></div></div>
      <div class="bloco" id="bedit" hidden><h2>Corrigir lançamento</h2><form id="fedit" class="form-cert" autocomplete="off"><input type="hidden" name="id">
        <label>Quantidade<input name="qtd" required inputmode="decimal"></label><label>Custo unitário (R$)<input name="custo" inputmode="decimal"></label>
        <label>Nota / documento<input name="documento" maxlength="80"></label><label>Fornecedor / cliente<input name="fornecedor" maxlength="120"></label><label>Referência<input name="referencia" maxlength="200"></label>
        <label class="largo">Motivo da correção (obrigatório)<input name="motivo" required maxlength="300"></label>
        <button class="btn primario" type="submit">Salvar correção</button><button class="btn" type="button" data-acao="mov-cancelar">Cancelar lançamento</button><button class="btn" type="button" data-acao="mov-fechar">Fechar</button><div id="medit"></div></form></div>` : '<div class="aviso">Seu nível neste estoque é só leitura.</div>'}
    ${(d.reservas || []).length ? `<div class="bloco"><h2>Reservado para vendas</h2><div class="sub-titulo">Vendas pagas no Mercado Livre que ainda não foram despachadas. A peça continua no saldo, mas já tem dono: o disponível é o saldo menos o reservado. Ao despachar, dê baixa.</div>
      <div class="tabela"><table><thead><tr><th>Pedido</th><th>Data</th><th>Loja</th><th>SKU</th><th>Anúncio</th><th>Qtd</th><th>Envio</th><th></th></tr></thead><tbody>
      ${d.reservas.map((r) => `<tr><td>${esc(r.pedido)}</td><td data-v="${esc(r.criado)}">${dt(r.criado)}</td><td>${esc(r.loja || '')}</td><td>${esc(r.sku || '')}</td><td>${esc(r.titulo || '')}</td><td>${n(r.qtd)}</td><td>${esc(r.envio_status || '')}</td>
        <td>${pode ? `<button class="btn" data-acao="dar-baixa" data-j="${esc(JSON.stringify({ pedido: r.pedido, sku: r.sku, qtd: r.qtd, titulo: r.titulo }))}">Dar baixa</button>` : ''}</td></tr>`).join('')}
      </tbody></table></div><div id="mbaixa"></div></div>` : ''}
    <div class="bloco"><h2>Itens</h2>
      <div class="filtros-linha"><label class="largo">Buscar <input id="fi-busca" placeholder="SKU, descrição ou local"></label>
        <label>Situação <select id="fi-sit">${opt([['', 'todas'], ['negativo', 'negativos'], ['zerado', 'zerados'], ['baixo', 'abaixo do mínimo'], ['ok', 'ok'], ['semgiro', 'sem giro 90 dias'], ['semcusto', 'sem custo']])}</select></label>
        <button class="btn btn-ic" data-acao="csv-estoque" title="Baixar planilha">${IC_EXCEL}</button>
        ${pode ? '<button class="btn" data-acao="massa-abrir">Editar em massa</button><button class="btn" data-acao="planilha-abrir">Importar planilha</button>' : ''}</div>
      ${pode ? `<div id="massa-barra" class="filtros-linha massa" hidden><label>Lançar como <select id="massa-tipo"><option value="inventario">Contagem (digite o saldo contado)</option><option value="entrada">Entrada (soma ao saldo)</option><option value="saida">Saída (tira do saldo)</option></select></label>
        <label class="largo">Referência <input id="massa-ref" maxlength="200" placeholder="ex.: balanço de dezembro"></label>
        <button class="btn primario" data-acao="massa-lancar">Lançar alterações</button><button class="btn" data-acao="massa-fechar">Fechar</button><div id="mmassa"></div></div>
      <div id="planilha-barra" class="bloco-interno" hidden><div class="sub-titulo">Planilha CSV (Excel: Salvar como › CSV) com as colunas <b>sku</b>, <b>qtd</b> e, se quiser, <b>custo</b> e <b>descricao</b>. Separador ponto e vírgula ou vírgula. Antes de gravar, o portal mostra cada linha e aponta erros.</div>
        <div class="filtros-linha"><label>Lançar como <select id="pl-tipo"><option value="inventario">Contagem (saldo contado)</option><option value="entrada">Entrada (soma)</option><option value="saida">Saída (tira)</option></select></label>
        <label>Arquivo <input type="file" id="pl-arq" accept=".csv,text/csv,text/plain"></label><label class="largo">Referência <input id="pl-ref" maxlength="200"></label>
        <button class="btn" data-acao="planilha-modelo">Baixar modelo</button><button class="btn" data-acao="planilha-fechar">Fechar</button></div><div id="rplan"></div></div>` : ''}
      <div class="tabela"><table id="tab-itens"><thead><tr><th>SKU</th><th>Descrição</th><th>Local</th><th>Qtd</th><th>Reservado</th><th>Disponível</th><th class="col-massa" hidden>Novo valor</th><th>Mínimo</th><th>Custo médio</th><th>Valor</th><th>Saídas 90d</th><th>Última entrada</th><th>Última saída</th><th></th></tr></thead><tbody>
      ${itens.map((i) => `<tr data-busca="${esc((i.sku + ' ' + (i.descricao || '') + ' ' + (i.localizacao || '')).toLowerCase())}" data-sit="${i.sit}" data-semgiro="${i.qtd > 0 && !i.saidas90 ? 1 : 0}" data-semcusto="${i.qtd > 0 && i.custo_medio == null ? 1 : 0}">
        <td>${esc(i.sku)}</td><td>${esc(i.descricao)}</td><td>${esc(i.localizacao || '')}</td><td data-v="${i.qtd}"><span class="pill ${sitPill[i.sit]}" title="${sitTxt[i.sit]}">${n(i.qtd)}</span></td>
        <td data-v="${i.reservado}">${i.reservado ? n(i.reservado) : '—'}</td><td data-v="${i.qtd - i.reservado}">${n(i.qtd - i.reservado)}</td>
        <td class="col-massa" hidden><input class="massa-in" data-sku="${esc(i.sku)}" inputmode="decimal" size="6" aria-label="Novo valor de ${esc(i.sku)}"></td>
        <td data-v="${i.estoque_min ?? ''}">${i.estoque_min != null ? n(i.estoque_min) : '—'}</td><td data-v="${i.custo_medio ?? ''}">${brl(i.custo_medio)}</td><td data-v="${i.valor}">${brl(i.valor)}</td>
        <td data-v="${i.saidas90}">${n(i.saidas90)}</td><td data-v="${i.ultima_entrada || ''}">${dt(i.ultima_entrada)}</td><td data-v="${i.ultima_saida || ''}">${dt(i.ultima_saida)}</td>
        <td><button class="btn" data-acao="kardex" data-sku="${esc(i.sku)}">Histórico</button>${pode ? ` <button class="btn" data-acao="item-cfg" data-sku="${esc(i.sku)}" data-min="${i.estoque_min ?? ''}" data-local="${esc(i.localizacao || '')}">Mínimo/local</button>` : ''}</td></tr>`).join('') || '<tr><td colspan="14" class="vazio">Nenhum item ainda.</td></tr>'}
      </tbody></table></div></div>
    <div id="rkardex"></div>
    <div class="bloco"><h2>Movimentos</h2>
      <div class="filtros-linha"><label class="largo">Buscar <input id="fm-busca" placeholder="SKU, nota, fornecedor, referência"></label>
        <label>Tipo <select id="fm-tipo">${opt([['', 'todos'], ...Object.entries(TIPO_MOV)])}</select></label>
        <label>Origem <select id="fm-origem">${opt([['', 'todas'], ...Object.entries(ORIGEM_MOV)])}</select></label>
        <label>Período <select id="fm-dias">${opt([['', 'tudo'], ['7', '7 dias'], ['30', '30 dias'], ['90', '90 dias']])}</select></label>
        <label>Situação <select id="fm-canc">${opt([['', 'válidos'], ['todos', 'incluir cancelados']])}</select></label></div>
      <div class="tabela"><table id="tab-movs"><thead><tr><th>Quando</th><th>SKU</th><th>Tipo</th><th>Origem</th><th>Qtd</th><th>Custo unit.</th><th>Saldo após</th><th>Nota / fornecedor</th><th>Referência</th><th>Por</th><th></th></tr></thead><tbody>
      ${d.movs.map((m) => `<tr class="${m.cancelado ? 'cancelado' : ''}" data-busca="${esc((m.sku + ' ' + (m.documento || '') + ' ' + (m.fornecedor || '') + ' ' + (m.referencia || '')).toLowerCase())}" data-tipo="${esc(m.tipo)}" data-origem="${esc(m.origem || '')}" data-quando="${esc(m.criado_em)}" data-canc="${m.cancelado ? 1 : 0}" ${m.cancelado ? 'hidden' : ''}>
        <td data-v="${esc(m.criado_em)}">${dt(m.criado_em)}${m.editado_em ? ' <small title="corrigido">✎</small>' : ''}</td><td>${esc(m.sku)}</td><td>${esc(TIPO_MOV[m.tipo] || m.tipo)}${m.cancelado ? ' <small>(cancelado)</small>' : ''}</td><td>${esc(ORIGEM_MOV[m.origem] || m.origem || '')}</td>
        <td data-v="${m.qtd}">${m.qtd > 0 ? '+' : ''}${n(m.qtd)}</td><td data-v="${m.custo_unit ?? ''}">${brl(m.custo_unit)}</td><td data-v="${m.saldo_apos ?? ''}">${m.saldo_apos != null ? n(m.saldo_apos) : '—'}</td>
        <td>${esc([m.documento, m.fornecedor].filter(Boolean).join(' · '))}</td><td>${esc(m.referencia || '')}${m.obs ? `<br><small>${esc(m.obs)}</small>` : ''}</td><td>${esc(m.por || '')}</td>
        <td>${pode && !m.cancelado && !m.emprestimo ? `<button class="btn" data-acao="mov-editar" data-j="${esc(JSON.stringify({ id: m.id, qtd: Math.abs(m.qtd), custo: m.custo_unit ?? '', documento: m.documento || '', fornecedor: m.fornecedor || '', referencia: m.referencia || '' }))}">Corrigir</button>` : ''}</td></tr>`).join('') || '<tr><td colspan="11" class="vazio">Sem movimentos.</td></tr>'}
      </tbody></table></div></div>
    ${r.lojas_para_vincular.length ? `<div class="bloco"><h2>Qual estoque cada loja usa</h2><div class="sub-titulo">Cada loja usa um estoque seu ou do dono dela. Para usar a peça de outra pessoa, faça um empréstimo.</div><div class="tabela"><table><thead><tr><th>Loja</th><th>Estoque</th></tr></thead><tbody>
      ${r.lojas_para_vincular.map((l) => `<tr><td>${esc(l.apelido)}</td><td><select class="vincest" data-loja="${esc(l.id)}"><option value="">— nenhum —</option>${ests.filter((e) => e.meu || e.dono_id === l.dono_id).map((e) => `<option value="${e.id}" ${e.id === l.estoque ? 'selected' : ''}>${esc(e.nome)}</option>`).join('')}</select></td></tr>`).join('')}
    </tbody></table></div><form id="fnovoest" class="form-cert"><label>Novo estoque<input name="nome" required placeholder="Ex.: Estoque loja 2"></label><button class="btn">Criar estoque</button><div id="mnovoest"></div></form></div>` : ''}`;
  },
  async emprestimos() {
    const [r, es] = await Promise.all([api('/api/emprestimos'), api('/api/estoques')]);
    const meus = es.estoques.filter((e) => e.nivel >= 2);
    return `<div><h1>Empréstimos de estoque</h1><div class="sub-titulo">Quem usou a peça física de quem. Entre contas ligadas por gerenciamento não precisa de aprovação do outro dono.</div></div>
    <div class="bloco"><h2>Empréstimos em aberto</h2><div class="tabela"><table><thead><tr><th>Estoque que recebeu</th><th>Estoque de origem</th><th>SKU</th><th>Qtd</th></tr></thead><tbody>
      ${r.saldos.map((s) => `<tr><td>${esc(s.recebeu)}</td><td>${esc(s.origem)}</td><td>${esc(s.sku)}</td><td><span class="pill alerta">${n(s.qtd)}</span></td></tr>`).join('') || '<tr><td colspan="4" class="vazio">Nenhum empréstimo em aberto.</td></tr>'}
    </tbody></table></div></div>
    ${meus.length ? `<div class="bloco"><h2>Pegar emprestado</h2><form id="femp" class="form-cert" autocomplete="off">
      <label>Para o estoque<select name="para">${meus.map((e) => `<option value="${e.id}">${esc(e.nome)}</option>`).join('')}</select></label>
      <label>SKU / código<input name="sku" required maxlength="60"></label><button class="btn" type="button" id="btonde">Procurar quem tem</button>
      <div id="onde"></div><div id="memp"></div></form></div>` : ''}
    <div class="bloco"><h2>Histórico</h2><div class="tabela"><table><thead><tr><th>#</th><th>Quando</th><th>De</th><th>Para</th><th>SKU</th><th>Qtd</th><th>Devolvido</th><th>Ref.</th><th></th></tr></thead><tbody>
      ${r.emprestimos.map((p) => `<tr><td>${p.id}</td><td>${dt(p.criado_em)}</td><td>${esc(p.de_nome)}</td><td>${esc(p.para_nome)}</td><td>${esc(p.sku)}</td><td>${n(p.qtd)}</td><td>${n(p.devolvido)}</td><td>${esc(p.referencia)}</td>
        <td>${p.quitado_em ? '<span class="pill ok">quitado</span>' : `<button class="btn" data-acao="devolver" data-id="${p.id}">Devolver</button>`}</td></tr>`).join('') || '<tr><td colspan="9" class="vazio">Nenhum empréstimo.</td></tr>'}
    </tbody></table></div></div>`;
  },
  async admin() {
    const r = await api('/api/admin/parametros');
    if (r.erro) return '<h1>Admin</h1><div class="aviso">Só o administrador do sistema vê esta tela.</div>';
    return `<div><h1>Admin (parâmetros)</h1><div class="sub-titulo">Só parâmetros de funcionamento. Senhas e chaves nunca aparecem aqui.</div></div>
    <div class="bloco"><h2>Modo simulação</h2><div class="sub-titulo">Mostra cerca de 100 vendas de exemplo (pagas, enviadas, entregues, canceladas e reclamações) em todas as telas: Painel, Vendas, Análise, Expedição, Devoluções, Reclamações e DRE. Vale só neste navegador; os sócios continuam vendo só os dados reais. Nada é gravado no banco nem enviado ao Mercado Livre.</div>
      <div><button class="btn ${simLigado() ? '' : 'primario'}" data-acao="simulacao">${simLigado() ? 'Desligar simulação' : 'Ligar simulação'}</button> ${simLigado() ? '<span class="pill alerta">ligado</span>' : '<span class="pill">desligado</span>'}</div></div>
    <div class="bloco"><div class="tabela"><table><thead><tr><th>Parâmetro</th><th>Valor</th><th></th></tr></thead><tbody>
      ${r.parametros.map((x) => `<tr><td>${esc(x.nome)}<br><small>${esc(x.ajuda)}</small></td><td>${x.tipo === 'simnao' ? `<select id="par-${x.chave}"><option value="nao" ${x.valor !== 'sim' ? 'selected' : ''}>não</option><option value="sim" ${x.valor === 'sim' ? 'selected' : ''}>sim</option></select>` : `<input id="par-${x.chave}" inputmode="numeric" value="${esc(x.valor)}" size="5">`}</td>
        <td><button class="btn" data-acao="salvar-par" data-chave="${x.chave}">Salvar</button></td></tr>`).join('')}
    </tbody></table></div><div id="mpar"></div></div>
    <div class="bloco"><h2>Limpar a lista de anúncios no portal</h2><div class="sub-titulo">Tira da lista do portal os anúncios que não existem mais no Mercado Livre. Os que este portal criou continuam. Não toca em nada no Mercado Livre.</div>
      <form id="flimparlista" class="form-cert"><label>Loja<select name="loja" required><option value="">— escolha a loja —</option>${(r.lojas || []).map((x) => `<option value="${esc(x.id)}">${esc(x.apelido)}</option>`).join('')}</select></label>
      <button class="btn">Conferir e limpar</button><div id="mlimparlista"></div></form></div>
      <div class="bloco"><h2>Excluir anúncios do Mercado Livre</h2><div class="sub-titulo">Encerra e depois apaga os anúncios da loja escolhida, pela fila. Não tem volta: o anúncio some do Mercado Livre e o código dele (MLB) não volta. Precisa da escrita da loja ligada. Deixe a página aberta até aparecer “Terminado”.</div>
      <form id="fexcluirml" class="form-cert"><label>Loja<select name="loja" required><option value="">— escolha a loja —</option>${(r.lojas || []).map((x) => `<option value="${esc(x.id)}">${esc(x.apelido)}</option>`).join('')}</select></label>
        <label>Códigos dos anúncios (MLB…), separados por vírgula, espaço ou linha. Vazio = TODOS os anúncios da loja<textarea name="ids" rows="3" placeholder="MLB1234567890"></textarea></label>
        <label class="linha"><input type="checkbox" name="so_encerrados"> Só os anúncios encerrados (deixa em paz os ativos, os pausados e os em revisão)</label>
        <button class="btn">Excluir do Mercado Livre</button></form><div id="mexcluirml"></div></div>
    <div class="bloco"><h2>Travas por loja</h2><div class="sub-titulo">Escrita: o portal só cria ou altera anúncios de uma loja com a trava geral em “sim” e a escrita dessa loja ligada. Sincronização: só as lojas ligadas são lidas sozinhas pelo portal, de tempos em tempos. Consulta manual: deixa consultar um anúncio ou o catálogo de veículos quando alguém clica, uma consulta por clique, mesmo com a sincronização desligada.</div>${avisoFixo('__MLOJA')}
      <div class="tabela"><table><thead><tr><th>Loja</th><th>Escrita no ML</th><th>Sincronização (leitura automática)</th><th>Consulta manual</th></tr></thead><tbody>
      ${(r.lojas || []).map((x) => { const bt = (campo, ligado) => `<span class="pill ${ligado ? 'ok' : ''}">${ligado ? 'ligada' : 'desligada'}</span> <button class="btn" data-acao="loja-trava" data-campo="${campo}" data-valor="${ligado ? 0 : 1}" data-loja="${esc(x.id)}" data-nome="${esc(x.apelido)}">${ligado ? 'Desligar' : 'Ligar'}</button>`;
        return `<tr><td>${esc(x.apelido)}</td><td>${bt('escrita', x.escrita)}</td><td>${bt('sincroniza', x.sincroniza)}</td><td>${bt('consulta', x.consulta)}</td></tr>`; }).join('') || '<tr><td colspan="4" class="vazio">Nenhuma loja conectada.</td></tr>'}
    </tbody></table></div></div>
    <div class="bloco"><h2>Usuários</h2><div class="tabela"><table><thead><tr><th>#</th><th>E-mail</th><th>Nome</th><th>Lojas</th><th>Admin</th><th>Desde</th></tr></thead><tbody>
      ${r.usuarios.map((x) => `<tr><td>${x.id}</td><td>${esc(x.email)}</td><td>${esc(x.nome)}</td><td>${x.lojas}</td><td>${x.admin_sistema ? 'sim' : ''}</td><td>${dt(x.criado_em)}</td></tr>`).join('')}
    </tbody></table></div></div>`;
  },
  // ===================== telas de operação (dados sincronizados do ML) =====================
  async vendas() {
    const f = { ...VF_PADRAO, ...(window.__VF || {}) };
    const diasBusca = f.de ? Math.min(400, Math.ceil((Date.now() - new Date(f.de + 'T00:00:00-03:00')) / 864e5) + 1) : Number(f.dias) || 30;
    const r = await api('/api/vendas?dias=' + diasBusca);
    const todos = (r.pedidos || []).map(linhaPedido);
    const l = filtrarPedidos(todos, f);
    window.__VF_LINHAS = l;
    const s = resumoPedidos(l);
    const tipos = [...new Set(todos.flatMap((p) => p.tipos))];
    const sel = (k, ops) => `<select data-vf="${k}">${ops.map(([v, t]) => `<option value="${esc(v)}" ${String(f[k]) === String(v) ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select>`;
    const ativos = Object.entries(f).filter(([k, v]) => v !== '' && k !== 'dias' && v !== VF_PADRAO[k]).length;
    const porFase = ['em andamento', 'a enviar', 'enviada', 'entregue', 'cancelada', 'não pago'].map((x) => ({ t: x, v: l.filter((p) => p.fase === x).length, c: { 'em andamento': '#6366F1', 'a enviar': '#F59E0B', enviada: '#0EA5E9', entregue: '#16A34A', cancelada: '#DC2626', 'não pago': '#94A3B8' }[x] })).filter((x) => x.v);
    const porTipoN = tipos.map((t, k) => ({ t, v: l.filter((p) => p.status !== 'cancelled' && p.tipos.includes(t)).length, c: ['#4F46E5', '#0EA5E9', '#F59E0B', '#94A3B8'][k % 4] })).filter((x) => x.v);
    const porTipo = tipos.map((t) => { const g = l.filter((p) => p.status !== 'cancelled' && p.tipos.includes(t)); return { t: `${t} · ${n(g.length)} pedidos`, v: g.reduce((a, p) => a + p.total, 0) }; }).filter((x) => x.v);
    const dd = (x) => (x == null ? '—' : pct(x));
    return `<div><h1>Vendas, envios e lucro</h1><div class="sub-titulo">Cada linha é um pedido. Lucro = total − tarifa do ML − frete pago pelo vendedor − custo do produto (custo do fornecedor ligado ao SKU). Clique no título de qualquer coluna para ordenar.</div></div>
    <div class="bloco filtros">
      <label>Período ${sel('dias', [['7', '7 dias'], ['15', '15 dias'], ['30', '30 dias'], ['60', '60 dias'], ['90', '90 dias'], ['180', '180 dias'], ['365', '12 meses']])}</label>
      <label class="par">Datas (de – até)<span><input type="date" data-vf="de" value="${esc(f.de)}" aria-label="De"><input type="date" data-vf="ate" value="${esc(f.ate)}" aria-label="Até"></span></label>
      <label>Situação ${sel('fase', [['', 'todas'], ['em andamento', 'em andamento'], ['a enviar', 'a enviar'], ['enviada', 'enviadas'], ['entregue', 'entregues'], ['cancelada', 'canceladas'], ['não pago', 'não pagos (cancelados pelo ML)']])}</label>
      <label>Custo ${sel('custo', [['', 'todos'], ['com', 'com custo'], ['sem', 'sem custo']])}</label>
      <label>Frete ${sel('frete', [['', 'todos'], ['pago', 'vendedor pagou'], ['zero', 'sem frete para o vendedor'], ['pendente', 'ainda sem dado']])}</label>
      <label>Tipo de anúncio ${sel('tipo', [['', 'todos'], ...tipos.map((t) => [t, t])])}</label>
      <label>Unidades ${sel('unid', [['', 'todas'], ['1', '1 unidade'], ['2', '2 ou mais']])}</label>
      <label class="par">Valor (R$)<span><input type="number" min="0" step="1" data-vf="vmin" value="${esc(f.vmin)}" placeholder="mín." aria-label="Valor mínimo"><input type="number" min="0" step="1" data-vf="vmax" value="${esc(f.vmax)}" placeholder="máx." aria-label="Valor máximo"></span></label>
      <label class="largo">Buscar <input data-vf="busca" value="${esc(f.busca)}" placeholder="pedido, título, SKU ou MLB"></label>
      <button class="btn" data-acao="vf-limpar">Limpar filtros${ativos ? ` (${ativos})` : ''}</button>
      <button class="btn" data-acao="csv-pedidos">Baixar planilha (CSV)</button>
    </div>
    <div class="grade">
      <div class="kpi" data-serie="${serieDiaria(l, diasBusca, 'qtd')}"><span>Vendas</span><strong>${n(s.pedidos)}</strong><small>${n(s.unidades)} unidades · ${n(s.cancelados)} canceladas (${dd(s.taxa_cancel)})${s.nao_pagos ? ` · ${n(s.nao_pagos)} não pagos` : ''}</small></div>
      <div class="kpi" data-serie="${serieDiaria(l, diasBusca, 'total')}"><span>Faturamento</span><strong>${brl(s.fat)}</strong><small>ticket médio ${brl(s.ticket)}</small></div>
      <div class="kpi" data-pct="${s.fat ? Math.round((s.tar / s.fat) * 100) : ''}"><span>Tarifas do ML</span><strong>${brl(s.tar)}</strong><small>${dd(s.fat ? s.tar / s.fat : null)} do faturamento</small></div>
      <div class="kpi" data-pct="${s.fat ? Math.round((s.fre / s.fat) * 100) : ''}"><span>Frete pago</span><strong>${brl(s.fre)}</strong><small>${s.frete_pend ? n(s.frete_pend) + ' pedido(s) ainda sem dado' : dd(s.fat ? s.fre / s.fat : null) + ' do faturamento'}</small></div>
      <div class="kpi"><span>Custo dos produtos</span><strong>${brl(s.cus)}</strong><small>${s.sem_custo ? `<span class="pill alerta">${n(s.sem_custo)} pedido(s) sem custo</span>` : 'pelo custo do fornecedor'}</small></div>
      <div class="kpi" data-serie="${serieDiaria(l, diasBusca, 'lucro')}" data-pct="${s.margem != null ? Math.round(s.margem * 100) : ''}"><span>Lucro</span><strong>${brl(s.luc)}</strong><small>margem ${dd(s.margem)}${s.sem_custo ? ' (parcial)' : ''}</small></div>
    </div>
    <div class="grade2">
      <div class="bloco"><h2>Situação dos pedidos</h2>${rosca(porFase)}</div>
      <div class="bloco"><h2>Pedidos por tipo de anúncio</h2>${rosca(porTipoN)}</div>
    </div>
    <div class="bloco"><h2>Pedidos</h2><div class="sub-titulo">${n(l.length)} de ${n(todos.length)} pedido(s) no período${l.length > 1000 ? ' · mostrando os 1.000 mais recentes (a planilha traz todos)' : ''}.</div>
    <div class="tabela"><table id="tab-pedidos"><thead><tr><th>Data</th><th>Pedido</th><th>Itens</th><th>Unid.</th><th>Tipo</th><th>Total</th><th>Tarifa</th><th>Tarifa %</th><th>Frete vendedor</th><th>Custo</th><th>Lucro</th><th>Margem</th><th>Situação</th></tr></thead><tbody>
    ${l.slice(0, 1000).map((p) => `<tr><td${dv(new Date(p.criado).getTime())}>${dt(p.criado)}</td><td${dv(p.id)}><a href="https://www.mercadolivre.com.br/vendas/${esc(p.id)}/detalhe" target="_blank" rel="noopener">${esc(p.id)}</a></td>
      <td${dv((p.itens || [])[0]?.titulo)}>${(p.itens || []).map((i) => `${n(i.qtd)}× ${esc(i.titulo)}<br><small>${esc(i.id || '')} · ${esc(i.sku || 'sem SKU')}</small>`).join('<br>')}</td>
      <td${dv(p.unid)}>${n(p.unid)}</td><td>${esc(p.tipos.join(' / ') || '—')}</td><td${dv(p.total)}>${brl(p.total)}</td><td${dv(p.tarifa)}>${brl(p.tarifa)}</td><td${dv(p.tarifa_pct)}>${dd(p.tarifa_pct)}</td>
      <td${dv(p.frete_vendedor)}>${p.frete_pendente ? '<small>buscando…</small>' : brl(p.frete_vendedor)}</td><td${dv(p.sem_custo ? '' : p.custo)}>${p.sem_custo ? '<span class="pill alerta">sem custo</span>' : brl(p.custo)}</td>
      <td${dv(p.lucro)}><strong>${brl(p.lucro)}</strong></td><td${dv(p.margem)}>${dd(p.margem)}</td><td${dv(p.fase)}>${pillStatus(p.status)}<br><small>${esc(p.fase)}</small></td></tr>`).join('') || `<tr><td colspan="13" class="vazio">Nenhum pedido com esses filtros. ${todos.length ? '' : semDados()}</td></tr>`}
    </tbody></table></div></div>`;
  },
  async analise() {
    const dias = window.__DIAS || 90, modo = window.__SIM || 'auto', topN = window.__TOPN ?? 0, stVenda = window.__STV || '', ordem = window.__ORDEM || 'faturamento', busca = (window.__BUSCA || '').toLowerCase();
    const [ad, vd, rcl] = await Promise.all([api('/api/anuncios'), api('/api/vendas?dias=' + dias), api('/api/reclamacoes').catch(() => [])]);
    const itensCad = ad.itens || [];
    const reais = (vd && vd.pedidos) || [];
    // automático: enquanto a loja não tem venda real no período, mostra a simulação (com aviso)
    const sim = modo === 'sim' || (modo === 'auto' && !reais.length);
    const peds = sim && !simLigado() ? pedidosSimulados(itensCad, dias) : (modo === 'sim' ? reais.filter((p) => p.simulado) : modo === 'real' ? reais.filter((p) => !p.simulado) : reais);
    const r = montarAnalise(peds, itensCad, dias, sim);
    window.__AN_VENDAS = peds;
    const s = r.resumo, rk = r.ranking || [];
    const filtra = (l) => (busca ? l.filter((x) => [x.titulo, x.item, x.sku, x.codigo, x.chave, x.exemplo].some((v) => String(v || '').toLowerCase().includes(busca))) : l);
    const ORD = { faturamento: (a, b) => b.faturamento - a.faturamento, qtd: (a, b) => b.qtd - a.qtd, lucro: (a, b) => (b.lucro ?? -1e9) - (a.lucro ?? -1e9), ultima: (a, b) => String(b.ultima).localeCompare(String(a.ultima)), frequencia: (a, b) => (a.intervalo_medio ?? 1e9) - (b.intervalo_medio ?? 1e9), parado: (a, b) => b.dias_sem_vender - a.dias_sem_vender };
    const lista = filtra([...rk].sort(ORD[ordem] || ORD.faturamento));
    const mostra = topN ? lista.slice(0, topN) : lista;
    const abc = (c) => `<span class="pill ${c === 'A' ? 'ok' : c === 'B' ? 'alerta' : ''}">${c}</span>`;
    const dd = (x) => (x ? new Date(x).toLocaleDateString('pt-BR') : '—');
    const barrasV = (l, rot) => { const max = Math.max(1, ...l.map((d) => Number(d.faturamento))); return l.length ? `<div class="barras">${l.map((d) => `<div class="barra" title="${esc(rot(d))}: ${brl(d.faturamento)} · ${n(d.pedidos)} pedidos"><span style="height:${Math.round((Number(d.faturamento) / max) * 100)}%"></span></div>`).join('')}</div><div class="legenda"><span>${esc(rot(l[0]))}</span><span>${esc(rot(l[l.length - 1]))}</span></div>` : '<div class="vazio">Sem vendas no período.</div>'; };
    const mes = (d) => { const [a, m] = String(d.chave).split('-'); return m + '/' + a; };
    return `<div><h1>Análise de vendas</h1><div class="sub-titulo">Ranking por anúncio e por produto, frequência, última venda e curva ABC. Lucro = venda − tarifa do ML − frete pago (rateado no pedido) − custo do fornecedor.</div></div>
    ${sim && !simLigado() ? `<div class="aviso"><strong>Simulação${modo === 'auto' ? ' (a loja ainda não tem vendas no período)' : ''}:</strong> cerca de 100 vendas de exemplo sobre os seus anúncios reais, só para ver a tela. Nada foi gravado no banco nem enviado ao Mercado Livre.</div>` : ''}
    <div class="bloco filtros"><label>Período <select id="sel-dias">${[7, 30, 90, 180, 365].map((x) => `<option value="${x}" ${x === dias ? 'selected' : ''}>${x} dias</option>`).join('')}</select></label>
      <label>Dados <select id="sel-sim">${[['auto', 'automático'], ['real', 'reais'], ['sim', 'simulação (exemplo)']].map(([v, t]) => `<option value="${v}" ${v === modo ? 'selected' : ''}>${t}</option>`).join('')}</select></label>
      <label>Mostrar <select id="sel-top">${[[0, 'todos (ranking geral)'], [10, 'top 10'], [20, 'top 20'], [30, 'top 30'], [50, 'top 50']].map(([v, t]) => `<option value="${v}" ${v === topN ? 'selected' : ''}>${t}</option>`).join('')}</select></label>
      <label>Ordenar por <select id="sel-ordem">${[['faturamento', 'faturamento'], ['qtd', 'unidades'], ['lucro', 'lucro'], ['ultima', 'venda mais recente'], ['frequencia', 'frequência'], ['parado', 'mais tempo sem vender']].map(([v, t]) => `<option value="${v}" ${v === ordem ? 'selected' : ''}>${t}</option>`).join('')}</select></label>
      <label>Buscar <input id="busca-an" value="${esc(window.__BUSCA || '')}" placeholder="título, MLB, SKU ou código" size="28"></label></div>
    <div class="grade">
      <div class="kpi" data-serie="${serieDiaria(peds, dias, 'qtd')}"><span>Unidades vendidas</span><strong>${n(s.unidades)}</strong><small>${n(s.pedidos)} pedidos · ${n(s.cancelados)} cancelados</small></div>
      <div class="kpi" data-serie="${serieDiaria(peds, dias, 'total')}"><span>Faturamento</span><strong>${brl(s.faturamento)}</strong><small>ticket médio ${brl(s.ticket)}</small></div>
      <div class="kpi" data-pct="${s.faturamento ? Math.round(((s.tarifas + s.frete) / s.faturamento) * 100) : ''}"><span>Tarifas + frete</span><strong>${brl(s.tarifas + s.frete)}</strong><small>tarifas ${brl(s.tarifas)} · frete ${brl(s.frete)}</small></div>
      <div class="kpi" data-serie="${serieDiaria(peds.map((p) => ({ ...p, lucro: p.lucro ?? 0 })), dias, 'lucro')}" data-pct="${s.faturamento ? Math.round(((s.lucro ?? s.lucro_parcial) / s.faturamento) * 100) : ''}"><span>Lucro</span><strong>${brl(s.lucro ?? s.lucro_parcial)}</strong><small>${s.itens_sem_custo ? `<span class="pill alerta">${n(s.itens_sem_custo)} itens sem custo</span>` : (s.faturamento ? pct((s.lucro ?? 0) / s.faturamento) + ' do faturamento' : '—')}</small></div>
      <div class="kpi" data-pct="${s.anuncios_total ? Math.round((s.anuncios_com_venda / s.anuncios_total) * 100) : ''}"><span>Anúncios com venda</span><strong>${n(s.anuncios_com_venda)}</strong><small>de ${n(s.anuncios_total)} · ${n(s.anuncios_ativos)} ativos</small></div>
      <div class="kpi" data-pct="${s.anuncios_com_venda ? Math.round((s.curva.A / s.anuncios_com_venda) * 100) : ''}"><span>Curva ABC</span><strong>${n(s.curva.A)} · ${n(s.curva.B)} · ${n(s.curva.C)}</strong><small>A = 80% do faturamento</small></div>
    </div>
    <div class="bloco"><h2>Destaques — os 10 que mais faturaram</h2>${rk.length ? barrasH(rk.slice(0, 10).map((x) => ({ t: x.titulo, v: x.faturamento, c: x.abc === 'A' ? '#16A34A' : x.abc === 'B' ? '#F59E0B' : '#94A3B8' })), brl) : '<div class="vazio">Sem vendas no período.</div>'}</div>
    <div class="bloco"><h2>Ranking por anúncio</h2><div class="sub-titulo">${n(mostra.length)} de ${n(lista.length)} anúncios com venda no período.</div><div class="tabela"><table><thead><tr><th>#</th><th>Anúncio</th><th>ABC</th><th>Unid.</th><th>Pedidos</th><th>Faturamento</th><th>Lucro</th><th>Margem</th><th>Total desde a criação</th><th>Última venda</th><th>Dias sem vender</th><th>Intervalo médio</th><th>Por mês</th></tr></thead><tbody>
      ${mostra.map((x, k) => `<tr><td>${k + 1}</td><td>${x.permalink && !sim ? `<a href="${esc(x.permalink)}" target="_blank" rel="noopener">${esc(x.titulo)}</a>` : esc(x.titulo)}<br><small>${esc(x.item)} · ${esc(x.sku || 'sem SKU')}${x.codigo ? ' · cód. ' + esc(x.codigo) : ''} · ${x.tipo === 'gold_pro' ? 'Premium' : x.tipo === 'gold_special' ? 'Clássico' : esc(x.tipo || '')}</small></td>
        <td${dv(x.participacao)}>${abc(x.abc)}<br><small>${String(x.participacao).replace('.', ',')}%</small></td><td>${n(x.qtd)}</td><td>${n(x.pedidos)}</td><td>${brl(x.faturamento)}</td><td${dv(x.lucro)}>${x.lucro == null ? '<span class="pill alerta">sem custo</span>' : brl(x.lucro)}</td><td${dv(x.margem_pct)}>${x.margem_pct == null ? '—' : String(x.margem_pct).replace('.', ',') + '%'}</td>
        <td>${x.vendidos_total == null ? '—' : n(x.vendidos_total)}</td><td>${dd(x.ultima)}</td><td>${n(x.dias_sem_vender)}</td><td${dv(x.intervalo_medio)}>${x.intervalo_medio == null ? '1 venda' : 'a cada ' + String(x.intervalo_medio).replace('.', ',') + ' dias'}</td><td>${String(x.por_mes).replace('.', ',')}</td></tr>`).join('') || `<tr><td colspan="13" class="vazio">Nenhuma venda no período. ${sim ? '' : 'Use “Dados: simulação” para ver um exemplo. ' + semDados()}</td></tr>`}
    </tbody></table></div></div>
    ${(() => {
      // taxas de problema por anúncio no período (cancelamento, reclamação, devolução) — só com o que já está no banco
      const doPed = {}; for (const c of Array.isArray(rcl) ? rcl : []) if (c.pedido_id) (doPed[c.pedido_id] = doPed[c.pedido_id] || []).push(c);
      const m = {};
      for (const p of peds) for (const i of p.itens || []) {
        const x = m[i.id] || (m[i.id] = { id: i.id, titulo: i.titulo, ped: 0, canc: 0, recl: 0, dev: 0, valor: 0 });
        x.ped++; if (p.status === 'cancelled') x.canc++;
        const cs = doPed[p.id] || []; if (cs.some((c) => c.tipo === 'returns')) { x.dev++; x.valor += Number(p.total || 0); } if (cs.some((c) => c.tipo !== 'returns')) x.recl++;
      }
      const l = Object.values(m).filter((x) => x.canc || x.recl || x.dev).map((x) => ({ ...x, taxa: (x.canc + x.recl + x.dev) / x.ped })).sort((a, b) => b.taxa - a.taxa || b.ped - a.ped);
      const t = Object.values(m).reduce((a, x) => ({ ped: a.ped + x.ped, canc: a.canc + x.canc, recl: a.recl + x.recl, dev: a.dev + x.dev }), { ped: 0, canc: 0, recl: 0, dev: 0 });
      const tx = (a, b) => (b ? pct(a / b) : '—');
      return `<div class="bloco"><h2>Problemas por anúncio</h2><div class="sub-titulo">No período: ${tx(t.canc, t.ped)} de cancelamento, ${tx(t.recl, t.ped)} de reclamação e ${tx(t.dev, t.ped)} de devolução. Abaixo, os anúncios com algum problema, os piores primeiro.</div>
        <div class="tabela"><table><thead><tr><th>Anúncio</th><th>Pedidos</th><th>Cancelados</th><th>Reclamações</th><th>Devoluções</th><th>Valor devolvido</th><th>Taxa de problema</th></tr></thead><tbody>
        ${l.slice(0, 100).map((x) => `<tr><td>${esc(x.titulo)}<br><small>${esc(x.id)}</small></td><td>${n(x.ped)}</td><td>${n(x.canc)}</td><td>${n(x.recl)}</td><td>${n(x.dev)}</td><td>${brl(x.valor)}</td><td${dv(x.taxa)}><span class="pill ${x.taxa >= 0.2 ? 'erro' : x.taxa >= 0.08 ? 'alerta' : ''}">${pct(x.taxa)}</span></td></tr>`).join('') || '<tr><td colspan="7" class="vazio">Nenhum anúncio com cancelamento, reclamação ou devolução no período.</td></tr>'}
        </tbody></table></div></div>`;
    })()}
    <div class="bloco"><h2>Ranking por produto</h2><div class="sub-titulo">Soma todos os anúncios da mesma peça (Clássico, Premium e variações), pelo código do fornecedor; sem código, pelo SKU; sem SKU, pelo MLB.</div><div class="tabela"><table><thead><tr><th>#</th><th>Produto</th><th>Anúncios</th><th>Unid.</th><th>Pedidos</th><th>Faturamento</th><th>Lucro</th><th>Última venda</th></tr></thead><tbody>
      ${(topN ? filtra(r.porProduto).slice(0, topN) : filtra(r.porProduto)).map((p, k) => `<tr><td>${k + 1}</td><td>${esc(p.chave)} <small>(${esc(p.tipo_chave)})</small><br><small>${esc(p.exemplo)}</small></td><td>${n(p.anuncios)}</td><td>${n(p.qtd)}</td><td>${n(p.pedidos)}</td><td>${brl(p.faturamento)}</td><td${dv(p.lucro)}>${p.lucro == null ? '<span class="pill alerta">sem custo</span>' : brl(p.lucro)}</td><td>${dd(p.ultima)}</td></tr>`).join('') || '<tr><td colspan="8" class="vazio">—</td></tr>'}
    </tbody></table></div></div>
    ${(() => {
      const cad = {}; for (const i of itensCad) cad[i.id] = i;
      const linhas = [];
      for (const p of [...peds].sort((a, b) => String(b.criado).localeCompare(String(a.criado)))) {
        const fase = faseEnvio(p);
        if (stVenda && fase !== stVenda) continue;
        const tot = (p.itens || []).reduce((a, i) => a + Number(i.qtd || 1) * Number(i.unit || 0), 0) || 1;
        for (const i of p.itens || []) {
          const venda = Number(i.qtd || 1) * Number(i.unit || 0), parte = venda / tot, c = cad[i.id]?.custo;
          const custo = c == null ? null : Number(c) * Number(i.qtd || 1), tarifa = Number(i.qtd || 1) * Number(i.tarifa || 0), frete = Number(p.frete_vendedor || 0) * parte;
          if (busca && ![i.titulo, i.id, i.sku, p.id].some((v) => String(v || '').toLowerCase().includes(busca))) continue;
          linhas.push({ data: p.criado, pedido: p.id, anuncio: i.id, titulo: i.titulo, sku: i.sku, qtd: Number(i.qtd || 1), valor: Math.round(venda * 100) / 100, tarifa: Math.round(tarifa * 100) / 100, frete: Math.round(frete * 100) / 100,
            custo: custo == null ? null : Math.round(custo * 100) / 100, lucro: fase === 'cancelada' ? 0 : custo == null ? null : Math.round((venda - tarifa - frete - custo) * 100) / 100, situacao: fase });
        }
      }
      window.__AN_LINHAS = linhas;
      const cor = { cancelada: 'erro', entregue: 'ok', enviada: '', 'a enviar': 'alerta', 'em andamento': 'alerta' };
      return `<div class="bloco"><h2>Todas as vendas</h2><div class="filtros"><label>Situação <select id="sel-stv">${[['', 'todas'], ['em andamento', 'em andamento'], ['a enviar', 'a enviar'], ['enviada', 'enviadas'], ['entregue', 'entregues'], ['cancelada', 'canceladas'], ['não pago', 'não pagos (cancelados pelo ML)']].map(([v, t]) => `<option value="${v}" ${v === stVenda ? 'selected' : ''}>${t}</option>`).join('')}</select></label>
        <button class="btn" data-acao="csv-vendas">Baixar planilha (CSV)</button><small>${n(linhas.length)} linha(s) de venda</small></div>
        <div class="tabela"><table><thead><tr><th>Data</th><th>Pedido</th><th>Anúncio</th><th>Qtd</th><th>Valor</th><th>Tarifa</th><th>Frete</th><th>Custo</th><th>Lucro</th><th>Situação</th></tr></thead><tbody>
        ${linhas.slice(0, 500).map((l) => `<tr><td>${dt(l.data)}</td><td>${esc(l.pedido)}</td><td>${esc(l.titulo)}<br><small>${esc(l.anuncio)} · ${esc(l.sku || 'sem SKU')}</small></td><td>${n(l.qtd)}</td><td>${brl(l.valor)}</td><td>${brl(l.tarifa)}</td><td>${brl(l.frete)}</td><td${dv(l.custo)}>${l.custo == null ? '<span class="pill alerta">sem custo</span>' : brl(l.custo)}</td><td${dv(l.lucro)}><strong>${brl(l.lucro)}</strong></td><td><span class="pill ${cor[l.situacao]}">${l.situacao}</span></td></tr>`).join('') || '<tr><td colspan="10" class="vazio">Nenhuma venda.</td></tr>'}
        </tbody></table></div>${linhas.length > 500 ? '<small>Mostrando as 500 mais recentes; a planilha traz todas.</small>' : ''}</div>`;
    })()}
    <div class="grade2">
      <div class="bloco"><h2>Faturamento por dia</h2>${barrasV(r.porDia.map((d) => ({ ...d, chave: d.dia })), (d) => d.chave.split('-').reverse().join('/'))}</div>
      <div class="bloco"><h2>Por mês</h2>${r.porMes.length ? barrasH(r.porMes.map((m) => ({ t: mes(m) + ' · ' + n(m.unidades) + ' unid.', v: m.faturamento })), brl) : '<div class="vazio">—</div>'}</div>
      <div class="bloco"><h2>Por dia da semana</h2>${barrasH(r.porSemana.map((d) => ({ t: d.chave + ' · ' + n(d.pedidos) + ' pedidos', v: d.faturamento })), brl)}</div>
      <div class="bloco"><h2>Frete pago pelo vendedor</h2><div class="tabela"><table><thead><tr><th>Faixa</th><th>Pedidos</th><th>Ticket médio</th></tr></thead><tbody>
        ${r.porFaixa.map((f) => `<tr><td>${esc(f.faixa)}</td><td>${n(f.pedidos)}</td><td>${brl(f.ticket)}</td></tr>`).join('') || '<tr><td colspan="3" class="vazio">—</td></tr>'}
      </tbody></table></div><small>Abaixo de R$ 79 o frete é por conta do comprador; acima, o ML cobra do vendedor conforme o peso.</small></div>
    </div>
    <div class="bloco"><h2>Anúncios ativos sem venda no período</h2><div class="sub-titulo">${n(r.parados.length)} anúncio(s), os mais antigos primeiro.${r.parados.length ? '' : ' (Hoje os anúncios da loja estão pausados, então esta lista fica vazia.)'}</div><div class="tabela"><table><thead><tr><th>Anúncio</th><th>Preço</th><th>Estoque</th><th>Total vendido</th><th>No ar há</th></tr></thead><tbody>
      ${(topN ? r.parados.slice(0, topN) : r.parados).map((x) => `<tr><td>${esc(x.titulo)}<br><small>${esc(x.item)} · ${esc(x.sku || 'sem SKU')}</small></td><td>${brl(x.preco)}</td><td>${n(x.estoque)}</td><td>${n(x.vendidos_total)}</td><td>${x.dias_no_ar == null ? '—' : n(x.dias_no_ar) + ' dias'}</td></tr>`).join('') || '<tr><td colspan="5" class="vazio">—</td></tr>'}
    </tbody></table></div></div>`;
  },
  async frete() {
    const dias = window.__DIAS || 30, so = window.__FRS || '';
    const [ad, vd, rcl] = await Promise.all([api('/api/anuncios'), api('/api/vendas?dias=' + dias), api('/api/reclamacoes').catch(() => [])]);
    const R = ad.regras || {}, cad = {}; for (const i of ad.itens || []) cad[i.id] = i;
    const r2 = (x) => Math.round(x * 100) / 100;
    const linhas = (vd.pedidos || []).filter((p) => p.status !== 'cancelled' && p.envio_id).map((p) => {
      let peso = 0, semPeso = false;
      for (const i of p.itens || []) { const w = cad[i.id]?.peso; if (w == null) semPeso = true; else peso += Number(w) * Number(i.qtd || 1); }
      const prev = fretePrevisto(Number(p.total || 0), semPeso ? null : peso, R);
      const cobrado = p.frete_vendedor == null ? null : Number(p.frete_vendedor);
      const dif = prev?.v == null || cobrado == null ? null : r2(cobrado - prev.v);
      const causa = cobrado == null ? 'ML ainda não informou o custo do envio' : prev?.v == null ? 'sem peso no cadastro: cadastre peso e medidas' : Math.abs(dif) <= 1 ? 'dentro do previsto'
        : dif > 0 ? ((p.itens || []).some((i) => Number(i.qtd) > 1) ? 'mais de uma unidade no pacote: peso/medida maior que o de 1 unidade' : 'ML usou peso ou medida maior que o cadastro (conferir caixa) ou a tabela mudou')
        : 'ML cobrou menos: cadastro com peso/medida acima do real ou desconto da reputação';
      const cliente = p.frete_cliente ?? p.dados?.frete_comprador ?? null;
      return { p, peso: semPeso ? null : r2(peso), prev, cobrado, dif, causa, cliente: cliente == null ? null : Number(cliente) };
    });
    const vis = so === 'dif' ? linhas.filter((l) => l.dif != null && Math.abs(l.dif) > 1) : so === 'mais' ? linhas.filter((l) => l.dif > 1) : linhas;
    const somaPrev = r2(linhas.reduce((a, l) => a + (l.prev?.v ?? 0), 0)), somaCob = r2(linhas.reduce((a, l) => a + (l.cobrado ?? 0), 0));
    const comDif = linhas.filter((l) => l.dif != null && Math.abs(l.dif) > 1).length, aMais = r2(linhas.filter((l) => l.dif > 0).reduce((a, l) => a + l.dif, 0));
    const porAn = {}; for (const l of linhas) if (l.dif > 1) for (const i of l.p.itens || []) { const o = porAn[i.id] || (porAn[i.id] = { t: i.titulo, v: 0, n: 0 }); o.v = r2(o.v + l.dif); o.n++; }
    const piores = Object.values(porAn).sort((a, b) => b.v - a.v).slice(0, 8);
    return `<div><h1>Frete: previsto × cobrado</h1><div class="sub-titulo">Para cada envio: o que o cliente pagou, o frete previsto pela regra do cadastro (peso e faixa de preço) e o que o Mercado Livre cobrou de você. Diferença acima de R$ 1 é destacada com a causa provável.</div></div>
    <div class="bloco filtros"><label>Período <select id="sel-dias">${[7, 30, 90, 180, 365].map((x) => `<option value="${x}" ${x === dias ? 'selected' : ''}>${x} dias</option>`).join('')}</select></label>
      <label>Mostrar <select id="sel-frs">${[['', 'todos os envios'], ['dif', 'só com diferença'], ['mais', 'só cobrado a mais']].map(([v, t]) => `<option value="${v}" ${v === so ? 'selected' : ''}>${t}</option>`).join('')}</select></label>
      <button class="btn" data-acao="csv-frete">Baixar planilha (CSV)</button></div>
    <div class="grade">
      <div class="kpi" data-serie="${serieDiaria(linhas.map((l) => ({ criado: l.p.criado, status: 'paid', v: l.cobrado || 0 })), dias, 'v')}"><span>Frete cobrado pelo ML</span><strong>${brl(somaCob)}</strong><small>${n(linhas.length)} envios</small></div>
      <div class="kpi"><span>Frete previsto (cadastro)</span><strong>${brl(somaPrev)}</strong><small>pela regra de peso e faixa</small></div>
      <div class="kpi" data-pct="${linhas.length ? Math.round((comDif / linhas.length) * 100) : ''}"><span>Envios com diferença</span><strong>${n(comDif)}</strong><small>${linhas.length ? pct(comDif / linhas.length) : '—'} dos envios</small></div>
      <div class="kpi"><span>Cobrado a mais (soma)</span><strong>${brl(aMais)}</strong><small>quanto o cadastro errado custou</small></div>
    </div>
    ${piores.length ? `<div class="bloco"><h2>Anúncios que mais pagaram frete acima do previsto</h2>${barrasH(piores.map((x) => ({ t: x.t + ' · ' + x.n + ' envio(s)', v: x.v, c: '#DC2626' })), brl)}<small>Ação: conferir peso e medidas desses anúncios (caixa real) e recalcular o preço.</small></div>` : ''}
    <div class="bloco"><div class="tabela"><table><thead><tr><th>Data</th><th>Pedido</th><th>Itens</th><th>Total</th><th>Cliente pagou</th><th>Previsto</th><th>ML cobrou</th><th>Diferença</th><th>Fechamento</th><th>Causa provável</th></tr></thead><tbody>
    ${vis.map((l) => `<tr><td>${dt(l.p.criado)}</td><td>${esc(l.p.id)}</td><td>${(l.p.itens || []).map((i) => `${n(i.qtd)}× ${esc(i.titulo)}`).join('<br>')}<br><small>peso cadastro: ${l.peso == null ? '—' : String(l.peso).replace('.', ',') + ' kg'}</small></td>
      <td>${brl(l.p.total)}</td><td>${l.cliente == null ? '—' : brl(l.cliente)}</td><td>${l.prev?.v == null ? '—' : brl(l.prev.v)}<br><small>${esc(l.prev?.regra || '')}</small></td><td>${brl(l.cobrado)}</td>
      <td>${l.dif == null ? '—' : `<span class="pill ${Math.abs(l.dif) <= 1 ? 'ok' : l.dif > 0 ? 'erro' : 'alerta'}">${l.dif > 0 ? '+' : ''}${brl(l.dif)}</span>`}</td><td><small>aguarda faturamento do ML</small></td><td><small>${esc(l.causa)}</small></td></tr>`).join('') || `<tr><td colspan="10" class="vazio">Nenhum envio no período. ${semDados()}</td></tr>`}
    </tbody></table></div><small>Fechamento: o valor final do frete vem do faturamento mensal do Mercado Livre; a leitura desse relatório entra na próxima etapa da integração.</small></div>`;
  },
  async expedicao() {
    const f = { dias: '30', fase: 'pendente', busca: '', ...(window.__EXF || {}) };
    const r = await api('/api/vendas?dias=' + f.dias);
    const peds = (r.pedidos || []).map(linhaPedido).map((p) => { const e = (p.dados || {}).envio || {}; const prazo = e.prazo_despacho ? new Date(e.prazo_despacho) : null;
      return { ...p, e, prazo, horas: prazo ? (prazo - Date.now()) / 36e5 : null, etiqueta: e.etiqueta_impressa ? 'impressa' : e.substatus === 'ready_to_print' ? 'não impressa' : e.substatus === 'printed' ? 'impressa' : null }; });
    const pend = peds.filter((p) => p.fase === 'a enviar' || p.fase === 'em andamento');
    const entregues = peds.filter((p) => p.fase === 'entregue'), canc = peds.filter((p) => p.fase === 'cancelada');
    const ve = f.fase === 'pendente' ? pend : f.fase === 'entregue' ? entregues : f.fase === 'cancelada' ? canc : peds;
    const b = f.busca.toLowerCase().trim(), lista = (b ? ve.filter((p) => p.busca.includes(b)) : ve).sort((x, y) => (x.prazo ? x.prazo.getTime() : 9e15) - (y.prazo ? y.prazo.getTime() : 9e15));
    const MODO = { 'xd_drop_off': 'Agência (Mercado Envios)', 'drop_off': 'Correios / agência', 'cross_docking': 'Coleta', 'self_service': 'Flex', 'fulfillment': 'Full', 'custom': 'Envio próprio', 'not_specified': 'a combinar' };
    const SUB = { buffered: 'aguardando liberação do ML', ready_to_print: 'etiqueta pronta para imprimir', printed: 'etiqueta impressa', waiting_for_withdrawal: 'aguardando retirada na agência', ...COM_O_ML, out_for_delivery: 'saiu para entrega', soon_deliver: 'entrega em breve', delayed: 'atrasado no transporte' };
    const prazoTxt = (p) => { if (p.e.enviado_em) return `<span class="pill ok">despachado</span><br><small>${new Date(p.e.enviado_em).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })}</small>`; if (jaComML(p)) return '<span class="pill ok">despachado</span><br><small>já com o Mercado Livre</small>'; if (!p.prazo) return '<small>sem dado</small>'; const h = p.horas; const c = h < 0 ? 'erro' : h < 24 ? 'alerta' : 'ok'; const t = h < 0 ? `atrasado ${Math.ceil(-h / 24)} dia(s)` : h < 24 ? `vence em ${Math.max(1, Math.round(h))} h` : `em ${Math.floor(h / 24)} dia(s)`; return `<span class="pill ${c}">${t}</span><br><small>${p.prazo.toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })}</small>`; };
    const comPrazo = pend.filter((p) => p.prazo && !p.e.enviado_em), atras = comPrazo.filter((p) => p.horas < 0).length, hoje = comPrazo.filter((p) => p.horas >= 0 && p.horas < 24).length;
    const semEtq = pend.filter((p) => p.etiqueta === 'não impressa').length;
    const modos = Object.entries(pend.reduce((m, p) => { const k = MODO[p.e.modo] || p.e.modo || 'sem dado'; m[k] = (m[k] || 0) + 1; return m; }, {})).map(([t, v], i) => ({ t, v, c: t === 'sem dado' ? '#CBD5E1' : ['#4F46E5', '#0EA5E9', '#F59E0B', '#16A34A', '#7C3AED'][i % 5] }));
    const situ = [['prazo vencido', (p) => !p.e.enviado_em && p.horas != null && p.horas < 0, '#E11D48'], ['vence em 24 h', (p) => !p.e.enviado_em && p.horas != null && p.horas >= 0 && p.horas < 24, '#F59E0B'], ['no prazo', (p) => !p.e.enviado_em && p.horas != null && p.horas >= 24, '#16A34A'], ['já despachado', (p) => !!p.e.enviado_em, '#0EA5E9'], ['sem dado de prazo', (p) => !p.e.enviado_em && p.horas == null, '#CBD5E1']].map(([t, fn, c]) => ({ t, c, v: pend.filter(fn).length }));
    const separar = {}; for (const p of pend) for (const i of p.itens || []) { const k = i.sku || i.id; const x = separar[k] || (separar[k] = { sku: i.sku, id: i.id, titulo: i.titulo, qtd: 0, ped: 0 }); x.qtd += Number(i.qtd || 1); x.ped++; }
    const sep = Object.values(separar).sort((a, b) => b.qtd - a.qtd);
    const sel = (k, ops) => `<select data-exf="${k}">${ops.map(([v, t]) => `<option value="${v}" ${String(f[k]) === v ? 'selected' : ''}>${t}</option>`).join('')}</select>`;
    window.__EX_LINHAS = lista;
    return `<div><h1>Expedição</h1><div class="sub-titulo">O que precisa ser despachado, até quando (prazo do Mercado Livre), por qual modo de envio, se a etiqueta já foi impressa e quanto custou o frete. A etiqueta continua sendo impressa no próprio Mercado Livre.</div></div>
    <div class="bloco filtros"><label>Vendas dos últimos ${sel('dias', [['7', '7 dias'], ['15', '15 dias'], ['30', '30 dias'], ['60', '60 dias'], ['90', '90 dias']])}</label>
      <label>Mostrar ${sel('fase', [['pendente', 'a despachar / a caminho'], ['entregue', 'entregues'], ['cancelada', 'cancelados'], ['todos', 'todos']])}</label>
      <label>Buscar <input data-exf="busca" value="${esc(f.busca)}" placeholder="pedido, título, SKU ou MLB"></label>
      <button class="btn" data-acao="csv-exp">Planilha</button></div>
    <div class="grade">
      <div class="kpi"><span>A despachar / a caminho</span><strong>${n(pend.length)}</strong><small>${n(pend.reduce((s, p) => s + p.unid, 0))} unidades · ${brl(pend.reduce((s, p) => s + p.total, 0))}</small></div>
      <div class="kpi"><span>Prazo de despacho vencido</span><strong>${n(atras)}</strong><small>${atras ? 'despache hoje: atraso derruba a reputação' : 'nenhum atrasado'}</small></div>
      <div class="kpi"><span>Prazo vence em 24 h</span><strong>${n(hoje)}</strong><small>de ${n(comPrazo.length)} com prazo informado</small></div>
      <div class="kpi"><span>Etiqueta não impressa</span><strong>${n(semEtq)}</strong><small>imprima no Mercado Livre</small></div>
      <div class="kpi"><span>Entregues no período</span><strong>${n(entregues.length)}</strong><small>${peds.length ? pct(entregues.length / peds.length) : '—'} dos pedidos</small></div>
      <div class="kpi"><span>Cancelados no período</span><strong>${n(canc.length)}</strong><small>${peds.length ? pct(canc.length / peds.length) : '—'} dos pedidos</small></div>
    </div>
    <div class="grade3">
      <div class="bloco"><h2>Prazo de despacho</h2>${rosca(situ.filter((x) => x.v))}</div>
      <div class="bloco"><h2>Modo de envio</h2>${rosca(modos)}</div>
      <div class="bloco"><h2>O que separar</h2><div class="tabela"><table class="sem-ordem compacta"><thead><tr><th>Produto</th><th>Unid.</th></tr></thead><tbody>
        ${sep.slice(0, 7).map((x) => `<tr><td>${esc(x.titulo)}<br><small>${esc(x.sku || x.id)}</small></td><td><b>${n(x.qtd)}</b></td></tr>`).join('') || '<tr><td colspan="2" class="vazio">Nada a separar.</td></tr>'}
      </tbody></table></div></div>
    </div>
    <div class="bloco"><h2>Pedidos</h2><div class="sub-titulo">${n(lista.length)} pedido(s), os de prazo mais curto primeiro.</div><div class="tabela"><table><thead><tr><th>Venda em</th><th>Despachar até</th><th>Pedido</th><th>Itens</th><th>Modo de envio</th><th>Etiqueta</th><th>Frete vendedor</th><th>Frete comprador</th><th>Rastreio</th><th>Situação</th><th></th></tr></thead><tbody>
      ${lista.slice(0, 500).map((p) => `<tr><td${dv(new Date(p.criado).getTime())}>${dt(p.criado)}<br><small>há ${n(diasDe(p.criado))} dia(s)</small></td><td${dv(p.prazo ? p.prazo.getTime() : '')}>${prazoTxt(p)}</td>
        <td>${esc(p.id)}${p.pack_id ? `<br><small>pacote ${esc(p.pack_id)}</small>` : ''}</td>
        <td>${(p.itens || []).map((i) => `<strong>${n(i.qtd)}×</strong> ${esc(i.titulo)}<br><small>${esc(i.sku || i.id)}${fornTxt(i)}</small>`).join('<br>')}</td>
        <td>${esc(MODO[p.e.modo] || p.e.modo || '—')}${p.e.metodo ? `<br><small>${esc(p.e.metodo)}</small>` : ''}</td>
        <td>${p.etiqueta ? `<span class="pill ${p.etiqueta === 'impressa' ? 'ok' : 'alerta'}">${p.etiqueta}</span>` : '—'}</td>
        <td${dv(p.frete_vendedor)}>${p.frete_vendedor == null ? '—' : brl(p.frete_vendedor)}</td><td${dv(p.e.custo_cliente)}>${p.e.custo_cliente == null ? '—' : brl(p.e.custo_cliente)}</td>
        <td>${p.e.rastreio ? `${esc(p.e.rastreio)}${p.e.transportadora ? `<br><small>${esc(p.e.transportadora)}</small>` : ''}` : '—'}</td>
        <td><small>${esc(p.fase)}${p.e.substatus ? '<br>' + esc(SUB[p.e.substatus] || p.e.substatus) : ''}${p.e.previsao_entrega ? '<br>entrega prevista ' + new Date(p.e.previsao_entrega).toLocaleDateString('pt-BR') : ''}</small></td>
        <td><a class="btn-ic" href="https://www.mercadolivre.com.br/vendas/${esc(p.id)}/detalhe" target="_blank" rel="noopener" title="Abrir no Mercado Livre">ML ↗</a></td></tr>`).join('') || `<tr><td colspan="11" class="vazio">Nenhum pedido. ${peds.length ? '' : semDados()}</td></tr>`}
    </tbody></table></div><small>Prazo, modo, etiqueta e rastreio vêm do envio no ML e são atualizados a cada 6 horas para os pedidos ainda não entregues.</small></div>`;
  },
  async devolucoes() {
    const f = { st: '', tipo: '', periodo: '365', busca: '', ...(window.__DVF || {}) };
    const [r, vd, rc] = await Promise.all([api('/api/devolucoes'), api('/api/vendas?dias=365').catch(() => ({ pedidos: [] })), api('/api/reclamacoes').catch(() => [])]);
    const pendDev = (Array.isArray(rc) ? rc : []).filter((c) => acoesComPrazo(c).length);
    const ped = {}; for (const p of vd.pedidos || []) ped[p.id] = p;
    const base = (r.reclamacoes || []).map((c) => { const p = ped[c.pedido_id]; return { ...c, ped: p, produto: p ? (p.itens || []).map((i) => i.titulo).join(' + ') : '', item: p ? (p.itens || [])[0]?.id : '', valor: p ? Number(p.total || 0) : null, grupo: MOTIVO_GRUPO(c.motivo), dias: Math.max(0, Math.floor((new Date(c.atualizada || Date.now()) - new Date(c.criada)) / 864e5)) }; });
    const desde = f.periodo === 'tudo' ? 0 : Date.now() - Number(f.periodo) * 864e5, b = f.busca.toLowerCase().trim();
    const l = base.filter((c) => new Date(c.criada).getTime() >= desde && (!f.st || c.status === f.st) && (!f.tipo || c.tipo === f.tipo) && (!b || [c.pedido_id, c.produto, c.item, c.motivo].join(' ').toLowerCase().includes(b)));
    const abertas = l.filter((c) => c.status === 'opened'), dev = l.filter((c) => c.tipo === 'returns');
    const pedPer = (vd.pedidos || []).filter((p) => new Date(p.criado).getTime() >= desde).length;
    const valorDev = dev.reduce((s, c) => s + (c.valor || 0), 0);
    const porProd = {}; for (const c of l) if (c.item) { const x = porProd[c.item] || (porProd[c.item] = { id: c.item, titulo: c.produto, dev: 0, recl: 0, canc: 0, valor: 0 }); if (c.tipo === 'returns') { x.dev++; x.valor += c.valor || 0; } else if (c.tipo === 'cancel_purchase') x.canc++; else x.recl++; }
    const rank = Object.values(porProd).sort((a, b) => b.dev + b.recl + b.canc - (a.dev + a.recl + a.canc));
    const porMotivo = Object.entries(l.reduce((m, c) => ((m[c.grupo] = (m[c.grupo] || 0) + 1), m), {})).map(([t, v], i) => ({ t, v, c: ['#E11D48', '#F59E0B', '#6366F1', '#94A3B8'][i % 4] })).sort((a, b) => b.v - a.v);
    const semPed = l.filter((c) => !c.ped).length;
    const sel = (k, ops) => `<select data-dvf="${k}">${ops.map(([v, t]) => `<option value="${v}" ${String(f[k]) === v ? 'selected' : ''}>${t}</option>`).join('')}</select>`;
    window.__DV_LINHAS = l;
    return `<div><h1>Devoluções e reclamações</h1><div class="sub-titulo">Cada devolução, reclamação ou cancelamento aberto pelo comprador, com a venda e o produto a que se refere.</div></div>
    ${pendDev.length ? `<div class="bloco"><h2>Ações que dependem de você</h2>${tabelaReclamacoes(pendDev, { id: 'tab-recl-dev' })}</div>` : ''}
    <div class="bloco filtros"><label>Abertas em ${sel('periodo', [['30', '30 dias'], ['90', '90 dias'], ['180', '6 meses'], ['365', '12 meses'], ['tudo', 'todo o histórico']])}</label>
      <label>Situação ${sel('st', [['', 'todas'], ['opened', 'abertas'], ['closed', 'fechadas']])}</label>
      <label>Tipo ${sel('tipo', [['', 'todos'], ['returns', 'devolução'], ['mediations', 'reclamação'], ['cancel_purchase', 'cancelamento']])}</label>
      <label>Buscar <input data-dvf="busca" value="${esc(f.busca)}" placeholder="pedido, produto ou MLB"></label>
      <button class="btn" data-acao="csv-dev">Planilha</button></div>
    <div class="grade">
      <div class="kpi"><span>Abertas agora</span><strong>${n(abertas.length)}</strong><small>${abertas.length ? 'responda no ML dentro do prazo' : 'nenhuma pendente'}</small></div>
      <div class="kpi"><span>Devoluções no período</span><strong>${n(dev.length)}</strong><small>${pedPer ? pct(dev.length / pedPer) + ' dos pedidos' : '—'}</small></div>
      <div class="kpi"><span>Valor das vendas devolvidas</span><strong>${brl(valorDev)}</strong><small>pedidos dos últimos 12 meses</small></div>
      <div class="kpi"><span>Reclamações e cancelamentos</span><strong>${n(l.length - dev.length)}</strong><small>tempo médio até fechar: ${l.length ? n(Math.round(l.reduce((s, c) => s + c.dias, 0) / l.length)) + ' dias' : '—'}</small></div>
    </div>
    <div class="grade2">
      <div class="bloco"><h2>Produtos com mais problemas</h2><div class="tabela"><table><thead><tr><th>Produto</th><th>Devoluções</th><th>Reclamações</th><th>Cancel.</th><th>Valor devolvido</th></tr></thead><tbody>
        ${rank.slice(0, 8).map((x) => `<tr><td>${esc(x.titulo)}<br><small>${esc(x.id)}</small></td><td>${n(x.dev)}</td><td>${n(x.recl)}</td><td>${n(x.canc)}</td><td${dv(x.valor)}>${brl(x.valor)}</td></tr>`).join('') || '<tr><td colspan="5" class="vazio">Nenhum produto identificado no período.</td></tr>'}
      </tbody></table></div></div>
      <div class="bloco"><h2>Por motivo</h2>${rosca(porMotivo)}<small>O ML informa o motivo por código: PDD é produto com defeito, diferente ou incompleto; PNR é produto que não chegou.</small></div>
    </div>
    <div class="bloco"><h2>Todas</h2><div class="sub-titulo">${n(l.length)} registro(s)${semPed ? ` · ${n(semPed)} de vendas com mais de 12 meses (o produto não está guardado no portal; abra o pedido no ML)` : ''}.</div>
    <div class="tabela"><table><thead><tr><th>Aberta em</th><th>Tipo</th><th>Situação</th><th>Pedido</th><th>Produto</th><th>Valor da venda</th><th>Motivo</th><th>Etapa</th><th>Atualizada</th><th>Duração</th></tr></thead><tbody>
      ${l.slice(0, 500).map((c) => `<tr><td${dv(new Date(c.criada).getTime())}>${dt(c.criada)}</td><td>${esc(TIPO_RECL[c.tipo] || c.tipo)}</td><td>${pillStatus(c.status === 'closed' ? 'closed_claim' : c.status)}</td>
        <td>${c.pedido_id ? `<a href="https://www.mercadolivre.com.br/vendas/${esc(c.pedido_id)}/detalhe" target="_blank" rel="noopener">${esc(c.pedido_id)}</a>` : '—'}</td>
        <td>${c.produto ? `${esc(c.produto)}<br><small>${esc(c.item)}${c.ped ? ' · venda em ' + new Date(c.ped.criado).toLocaleDateString('pt-BR') : ''}</small>` : '<small>venda antiga</small>'}</td>
        <td${dv(c.valor)}>${c.valor == null ? '—' : brl(c.valor)}</td><td>${esc(c.grupo)}<br><small>${esc(c.motivo)}</small></td><td><small>${esc(c.etapa)}</small></td><td${dv(new Date(c.atualizada).getTime())}>${dt(c.atualizada)}</td><td${dv(c.dias)}>${n(c.dias)} dia(s)</td></tr>`).join('') || `<tr><td colspan="10" class="vazio">Nenhum registro com esses filtros. ${base.length ? '' : semDados()}</td></tr>`}
    </tbody></table></div></div>`;
  },
  async perguntas() {
    const todas = window.__PERG === 'todas';
    const l = await api('/api/perguntas' + (todas ? '?status=todas' : ''));
    return `<div><h1>Perguntas (IA)</h1><div class="sub-titulo">A IA sugere a resposta com os dados do anúncio e as suas respostas-modelo. Você revisa e envia. Envio passa pela trava de escrita.</div></div>
    <div class="bloco"><label class="sel-emp">Mostrar <select id="selperg"><option value="abertas">sem resposta</option><option value="todas" ${todas ? 'selected' : ''}>todas</option></select></label></div>
    ${l.map((g) => `<div class="bloco pergunta"><div class="perg-topo">${g.thumb ? `<img src="${esc(https(g.thumb))}" alt="" width="56" height="56">` : ''}<div><strong>${esc(g.titulo || g.item_id)}</strong><br><small>${esc(g.item_id)} · ${brl(g.preco)} · estoque ${n(g.estoque)} · ${dt(g.criada)}</small></div></div>
      <p class="perg-texto">“${esc(g.texto)}”</p>
      ${g.status === 'UNANSWERED' ? `<textarea id="resp-${esc(g.id)}" rows="3" maxlength="2000" placeholder="Resposta">${esc(g.sugestao || '')}</textarea>
        <div class="acoes"><button class="btn" data-acao="sugerir" data-id="${esc(g.id)}">${g.sugestao ? 'Nova sugestão da IA' : 'Sugerir com IA'}</button>
        <button class="btn primario" data-acao="responder" data-id="${esc(g.id)}">Enviar resposta</button>${g.envio ? ` <span class="pill ${g.envio === 'ok' ? 'ok' : 'alerta'}">envio: ${esc(g.envio)}</span>` : ''}</div><div id="mresp-${esc(g.id)}"></div>`
        : `<div class="resposta"><small>Respondida ${dt(g.respondida)}</small><br>${esc(g.resposta)}</div>`}</div>`).join('') || `<div class="bloco vazio">Nenhuma pergunta ${todas ? '' : 'sem resposta'}. ${semDados()}</div>`}`;
  },
  async respostas() {
    const l = await api('/api/respostas');
    return `<div><h1>Respostas e automações</h1><div class="sub-titulo">Respostas-modelo que a IA usa nas sugestões. Mensagens automáticas ao comprador ficam desligadas: o ML proíbe (só “motivos para comunicar”).</div></div>
    <div class="bloco"><h2>Nova resposta-modelo</h2><form id="fresp" class="form-cert"><input type="hidden" name="id">
      <label>Título<input name="titulo" required maxlength="80" placeholder="Ex.: Medida da borracha"></label>
      <label>Palavras que ativam<input name="palavras" maxlength="300" placeholder="medida, metro, comprimento"></label>
      <label class="largo">Texto<textarea name="texto" rows="3" required maxlength="2000"></textarea></label>
      <button class="btn primario">Salvar</button><div id="mresp"></div></form></div>
    <div class="bloco"><div class="tabela"><table><thead><tr><th>Título</th><th>Texto</th><th>Palavras</th><th></th></tr></thead><tbody>
      ${l.map((x) => `<tr><td>${esc(x.titulo)}</td><td>${esc(x.texto)}</td><td>${esc(x.palavras)}</td><td><button class="btn" data-acao="editar-resp" data-j="${esc(JSON.stringify(x))}">Editar</button> <button class="btn" data-acao="apagar-resp" data-id="${esc(x.id)}">Apagar</button></td></tr>`).join('') || '<tr><td colspan="4" class="vazio">Nenhuma ainda.</td></tr>'}
    </tbody></table></div></div>`;
  },
  async reclamacoes() {
    const l = await api('/api/reclamacoes');
    const pend = l.filter((c) => acoesComPrazo(c).length).sort((x, y) => new Date(acoesComPrazo(x)[0].due_date) - new Date(acoesComPrazo(y)[0].due_date));
    const desde = Date.now() - 90 * 864e5, rec90 = l.filter((c) => new Date(c.criada) > desde);
    const agrupa = (arr, f) => Object.entries(arr.reduce((m, c) => { const k = f(c) || '—'; (m[k] ||= { n: 0, v: 0 }); m[k].n++; m[k].v += Number(c.reembolsado || 0); return m; }, {})).sort((a, b) => b[1].n - a[1].n).slice(0, 10);
    const porMotivo = agrupa(rec90, (c) => c.motivo_nome || c.motivo), porProduto = agrupa(rec90, (c) => c.produto);
    const lojas = new Set(l.map((c) => c.loja)).size > 1;
    return `<div><h1>Mensagens e reclamações</h1><div class="sub-titulo">Reclamações, devoluções e mediações do Mercado Livre, com motivo, resultado e as ações que dependem de você com prazo. Só leitura: responder e mediar é feito no Mercado Livre.</div></div>
    <div class="grade">
      <div class="kpi"><span>Ações com prazo</span><strong>${n(pend.length)}</strong><small>${pend.filter((c) => (new Date(acoesComPrazo(c)[0].due_date) - Date.now()) < 48 * 36e5).length} vencem em 48 h</small></div>
      <div class="kpi"><span>Abertas</span><strong>${n(l.filter((c) => c.status === 'opened').length)}</strong><small>${n(l.filter((c) => c.etapa === 'dispute' && c.status === 'opened').length)} em mediação</small></div>
      <div class="kpi"><span>Últimos 90 dias</span><strong>${n(rec90.length)}</strong><small>${n(rec90.filter((c) => c.tipo === 'returns').length)} devoluções</small></div>
      <div class="kpi"><span>Reembolsado (90 dias)</span><strong>${brl(rec90.reduce((s, c) => s + Number(c.reembolsado || 0), 0))}</strong><small>valor devolvido aos compradores</small></div>
    </div>
    ${pend.length ? `<div class="bloco"><h2>Ações que dependem de você</h2>${tabelaReclamacoes(pend, { loja: lojas, id: 'tab-recl-pz' })}</div>` : ''}
    <div class="grade2"><div class="bloco"><h2>Motivos (90 dias)</h2><div class="tabela"><table class="sem-ordem"><thead><tr><th>Motivo</th><th>Qtd</th><th>Reembolsado</th></tr></thead><tbody>${porMotivo.map(([k, v]) => `<tr><td>${esc(k)}</td><td>${n(v.n)}</td><td>${brl(v.v)}</td></tr>`).join('') || '<tr><td colspan="3" class="vazio">—</td></tr>'}</tbody></table></div></div>
      <div class="bloco"><h2>Produtos com mais reclamação (90 dias)</h2><div class="tabela"><table class="sem-ordem"><thead><tr><th>Produto</th><th>Qtd</th><th>Reembolsado</th></tr></thead><tbody>${porProduto.map(([k, v]) => `<tr><td><small>${esc(k)}</small></td><td>${n(v.n)}</td><td>${brl(v.v)}</td></tr>`).join('') || '<tr><td colspan="3" class="vazio">—</td></tr>'}</tbody></table></div></div></div>
    <div class="bloco"><h2>Todas</h2><div class="filtros-linha"><label class="largo">Buscar <input id="recl-busca" placeholder="motivo, produto, pedido"></label>
      <label>Tipo <select id="recl-tipo"><option value="">todos</option>${Object.entries(RECL_TIPO).map(([v, t]) => `<option value="${v}">${t}</option>`).join('')}</select></label>
      <label>Situação <select id="recl-st"><option value="">todas</option><option value="opened">abertas</option><option value="closed">fechadas</option></select></label></div>
      ${tabelaReclamacoes(l, { loja: lojas })}</div>
    <div class="aviso">Mensagens pós-venda: o portal não manda mensagem automática (regra do ML). Use o chat do pedido no ML.</div>`;
  },
  async produtos() {
    const [l, fs] = await Promise.all([api('/api/produtos'), api('/api/fornecedores').catch(() => [])]);
    window.__PRODS = l;
    const F = Array.isArray(fs) ? fs : [];
    const semCusto = l.filter((p) => p.custo == null).length, semNcm = l.filter((p) => !p.ncm).length;
    const sitF = (p) => { const e = Number(p.estoque_fornecedor || 0); return e <= 0 ? 'sem' : e < 5 ? 'minimo' : e < 20 ? 'baixo' : 'firme'; };
    const SIT = { sem: 'sem estoque', minimo: 'abaixo de 5 (não anuncia)', baixo: 'baixo (5–19)', firme: 'firme (20+)' };
    const cobertura = (p) => (p.vendas90 > 0 ? Math.round(((Number(p.estoque_proprio || 0) + Number(p.estoque_fornecedor || 0)) / (p.vendas90 / 90))) : null);
    const top = (arr, f, k = 5) => [...arr].sort((x, y) => f(y) - f(x)).slice(0, k);
    const giroF = (f) => (f.estoque_total > 0 ? f.vendas90 / f.estoque_total : 0);
    const fornOrd = [...F].sort((a, b) => giroF(b) - giroF(a));
    const fopts = [...new Set(l.map((p) => p.fornecedor).filter(Boolean))].sort();
    return `<div><h1>Produtos e fornecedores</h1><div class="sub-titulo">Código do fornecedor, custo, estoque do fornecedor e o seu, vendas e giro. ${n(l.length)} produtos${semCusto ? ` · ${semCusto} sem custo` : ''}${semNcm ? ` · ${semNcm} sem NCM` : ''}.</div></div>
    <div class="grade">
      <div class="kpi"><span>Estoque baixo no fornecedor</span><strong>${n(l.filter((p) => ['minimo', 'baixo'].includes(sitF(p))).length)}</strong><small>${n(l.filter((p) => sitF(p) === 'sem').length)} sem estoque</small></div>
      <div class="kpi"><span>Com estoque próprio</span><strong>${n(l.filter((p) => p.estoque_proprio > 0).length)}</strong><small>no seu estoque físico</small></div>
      <div class="kpi"><span>Vendidos (90 dias)</span><strong>${n(l.reduce((s, p) => s + Number(p.vendas90 || 0), 0))}</strong><small>${n(l.filter((p) => p.vendas90 > 0).length)} produtos venderam</small></div>
      <div class="kpi"><span>Sem anúncio ativo</span><strong>${n(l.filter((p) => !p.ativos).length)}</strong><small>com estoque: ${n(l.filter((p) => !p.ativos && sitF(p) === 'firme').length)}</small></div>
    </div>
    <div id="modal-prod" hidden style="position:fixed;inset:0;background:rgba(15,23,42,.55);z-index:9999;display:flex;align-items:center;justify-content:center;padding:16px" data-acao="prod-modal-fundo">
      <div role="dialog" aria-modal="true" style="background:#fff;border-radius:14px;max-width:820px;width:100%;max-height:90vh;overflow:auto;padding:20px;box-shadow:0 20px 50px rgba(0,0,0,.3)">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px"><h2 id="fprod-titulo" style="margin:0">Produto</h2><button type="button" class="btn peq" data-acao="prod-modal-fechar">Fechar</button></div>
      <div class="sub-titulo">Campo vazio não apaga o que já está cadastrado.</div>
      <form id="fprod" class="form-cert">
      <h3>Identificação</h3>
      <div class="grade-form">
        <label>Código<input name="codigo" required placeholder="ex.: 8450515"></label>
        <label id="fprod-forn-wrap">Fornecedor<input name="fornecedor" maxlength="60" placeholder="CenterParts"></label>
        <label class="largo">Nome<input name="nome" maxlength="200"></label>
        <label>Marca<input name="marca" maxlength="60"></label>
        <label>Linha<input name="linha" maxlength="60"></label>
        <label>Código PP (SKU do anúncio)<input name="pp" maxlength="40" placeholder="ex.: PP1234"></label>
      </div>
      <h3>Preço e estoque</h3>
      <div class="grade-form">
        <label>Custo<input name="custo" inputmode="decimal"></label>
        <label>Peso (kg)<input name="peso" inputmode="decimal"></label>
        <label>EAN<input name="ean" maxlength="14" class="campo-kit-bloqueado"></label>
        <label>Estoque automático<select name="estoque_auto"><option value="">segue o fornecedor</option><option value="sim">ligado só neste</option><option value="nao">desligado só neste</option></select></label>
      </div>
      <h3>Dados fiscais</h3>
      <div class="sub-titulo" id="fprod-fiscal-aviso" hidden>Kit não tem dados fiscais próprios — essa informação é buscada dos produtos que compõem o kit na hora da nota fiscal.</div>
      <div class="grade-form">
        <label>NCM<input name="ncm" maxlength="8" class="campo-kit-bloqueado"></label>
        <label>CFOP<input name="cfop" maxlength="4" class="campo-kit-bloqueado"></label>
        <label>Origem (0 a 8)<input name="origem" maxlength="1" class="campo-kit-bloqueado"></label>
        <label>CSOSN<input name="csosn" maxlength="3" class="campo-kit-bloqueado"></label>
        <label>CEST<input name="cest" maxlength="7" class="campo-kit-bloqueado"></label>
      </div>
      <h3>Tipo</h3>
      <div class="grade-form">
        <label>Tipo<select name="tipo"><option value="simples">Produto simples</option><option value="kit">Kit (composição)</option></select></label>
        <label class="largo" id="fprod-comp-wrap" hidden>Composição do kit (um por linha: código x quantidade)<textarea name="composicao_txt" rows="3" placeholder="8450515 x2&#10;8501223 x2"></textarea></label>
      </div>
      <button class="btn primario">Salvar produto</button><div id="mfprod"></div></form></div></div>
    <div class="bloco"><div class="acoes"><button class="btn primario" type="button" data-acao="novo-prod">+ Novo produto</button></div></div>
    <div class="bloco"><h2>Cadastrar produtos por arquivo</h2><div class="sub-titulo">Planilha .xlsx com uma linha de cabeçalho (os nomes das colunas, em qualquer ordem) e uma linha por produto, na primeira aba. Colunas aceitas: codigo, nome, custo, peso, estoque, ncm, ean, marca, linha, fornecedor, pp, cfop, csosn, cest, tipo, estoque_auto. A coluna pp é o código PP do anúncio, e vincula o código PP a este produto. tipo é "simples" ou "kit"; para kit, a composição vai numa segunda aba chamada "composicao", com uma linha por componente e as colunas codigo (do kit), componente e qtd. estoque_auto é "sim" ou "nao" (deixe vazio para não mexer). Campo vazio não apaga o que já está cadastrado. Produto que ainda não existe é criado.</div>
      <form id="fprodcsv" class="form-cert"><label>Arquivo (.xlsx)<input type="file" name="arq" accept=".xlsx" required></label><button class="btn primario">Conferir e cadastrar</button><div id="mprodcsv"></div></form></div>
    <div class="bloco"><h2>Fornecedores</h2><div class="sub-titulo">Consulta automática de estoque pela API do fornecedor: ligue por fornecedor; no produto dá para fazer exceção. Giro = vendas de 90 dias ÷ estoque do fornecedor.</div>
      <div class="tabela"><table class="sem-ordem"><thead><tr><th>Fornecedor</th><th>Produtos</th><th>Com estoque</th><th>Estoque baixo</th><th>Estoque total</th><th>Vendas 90 d</th><th>Giro</th><th>Estoque automático (API)</th><th>Fonte</th><th>Última consulta</th></tr></thead><tbody>
      ${fornOrd.map((f, k) => `<tr><td>${esc(f.nome)}${F.length > 1 && k === 0 ? ' <span class="pill ok">maior giro</span>' : ''}${F.length > 1 && k === fornOrd.length - 1 ? ' <span class="pill alerta">menor giro</span>' : ''}</td><td>${n(f.produtos)}</td><td>${n(f.com_estoque)}</td><td>${n(f.estoque_baixo)}</td><td>${n(f.estoque_total)}</td><td>${n(f.vendas90)}</td><td>${giroF(f).toFixed(3)}</td>
        <td><label class="chave"><input type="checkbox" data-acao="forn-auto" data-dono="${esc(f.dono)}" data-nome="${esc(f.nome)}" ${f.estoque_auto ? 'checked' : ''}> ${f.estoque_auto ? 'ligada' : 'desligada'}</label></td>
        <td>${f.api_base ? `<div class="forn-linha"><span class="pill ok">${esc(String(f.api_base).replace(/^https?:\/\//, ''))}</span>
            <button class="btn peq" data-acao="forn-trocar" data-nome="${esc(f.nome)}">Trocar</button></div>
            <div class="forn-linha forn-editar" data-nome="${esc(f.nome)}" hidden><input class="forn-base" data-dono="${esc(f.dono)}" data-nome="${esc(f.nome)}" value="${esc(f.api_base)}" placeholder="https://www.loja.com.br">
            <button class="btn peq primario" data-acao="forn-fonte" data-dono="${esc(f.dono)}" data-nome="${esc(f.nome)}">Salvar</button></div>`
          : `<div class="forn-linha"><input class="forn-base" data-dono="${esc(f.dono)}" data-nome="${esc(f.nome)}" value="" placeholder="https://www.loja.com.br">
            <button class="btn peq primario" data-acao="forn-fonte" data-dono="${esc(f.dono)}" data-nome="${esc(f.nome)}">Salvar</button></div>`}</td>
        <td><div class="forn-linha">
          <div class="forn-ult">${f.ultima_consulta ? dt(f.ultima_consulta) : '<span class="suave">nunca consultado</span>'}${f.ultimo_status ? `<br><small>${esc(f.ultimo_status)}</small>` : !f.api_tipo ? '<br><small>fonte ainda não configurada</small>' : ''}</div>
          ${f.api_base ? `<button class="btn peq" data-acao="forn-ler" data-nome="${esc(f.nome)}">Consultar agora</button>` : ''}
        </div></td></tr>`).join('') || '<tr><td colspan="10" class="vazio">Nenhum fornecedor.</td></tr>'}
      </tbody></table></div><div id="mforn"></div></div>
    <div class="grade2"><div class="bloco"><h2>Mais estoque no fornecedor</h2><div class="tabela"><table class="sem-ordem"><tbody>${top(l, (p) => Number(p.estoque_fornecedor || 0)).map((p) => `<tr><td>${esc(p.codigo)}</td><td><small>${esc(p.nome)}</small></td><td>${n(p.estoque_fornecedor)}</td></tr>`).join('')}</tbody></table></div></div>
      <div class="bloco"><h2>Mais vendidos (90 dias)</h2><div class="tabela"><table class="sem-ordem"><tbody>${top(l.filter((p) => p.vendas90 > 0), (p) => p.vendas90).map((p) => `<tr><td>${esc(p.codigo)}</td><td><small>${esc(p.nome)}</small></td><td>${n(p.vendas90)}</td><td><small>${cobertura(p) != null ? cobertura(p) + ' dias de cobertura' : ''}</small></td></tr>`).join('') || '<tr><td class="vazio">Sem vendas ligadas a estes códigos nos últimos 90 dias.</td></tr>'}</tbody></table></div></div></div>
    <div class="bloco"><div class="filtros-linha"><label class="largo">Buscar <input id="filtro-prod" class="filtro" placeholder="código, nome, PP, EAN…" autocomplete="off"></label>
      <label>Fornecedor <select id="pf-forn"><option value="">todos</option>${fopts.map((f) => `<option>${esc(f)}</option>`).join('')}</select></label>
      <label>Estoque do fornecedor <select id="pf-sit"><option value="">todos</option>${Object.entries(SIT).map(([v, t]) => `<option value="${v}">${t}</option>`).join('')}</select></label>
      <label>Estoque próprio <select id="pf-prop"><option value="">todos</option><option value="com">com</option><option value="sem">sem</option></select></label>
      <label>Estoque automático <select id="pf-auto"><option value="">todos</option><option value="sim">ligado</option><option value="nao">desligado</option></select></label>
      <label>Anúncio <select id="pf-anun"><option value="">todos</option><option value="sim">com anúncio ativo</option><option value="nao">sem anúncio ativo</option></select></label>
      <label>Cadastro <select id="pf-cad"><option value="">todos</option><option value="sem_ncm">sem NCM</option><option value="sem_custo">sem custo</option><option value="sem_ean">sem EAN</option><option value="kit">em kit</option><option value="tipo_kit">é kit</option></select></label>
      <label>Vendas <select id="pf-vend"><option value="">todas</option><option value="vendeu">vendeu em 90 dias</option><option value="parado">sem venda em 90 dias</option></select></label></div></div>
    <div class="bloco"><div class="filtros-linha"><label>Mostrar <select id="pf-tam"><option value="20">20 por página</option><option value="50">50 por página</option><option value="100">100 por página</option><option value="0">todos</option></select></label>
      <span id="prod-pag-status" class="suave"></span>
      <button class="btn peq" type="button" data-acao="prod-pag-ant">‹ Anterior</button>
      <button class="btn peq" type="button" data-acao="prod-pag-prox">Próxima ›</button></div>
      <div class="tabela-topo" id="prod-topo"><div></div></div>
      <div class="tabela" id="prod-tabela-wrap"><table id="tab-prod"><thead><tr><th>Código</th><th>Tipo</th><th>Nome</th><th>Fornecedor</th><th>Custo (R$)</th><th>Est. forn.</th><th>Est. próprio</th><th>Vendas 30/90 d</th><th>Cobertura</th><th>NCM</th><th>PP</th><th>Anúncios</th><th>Estoque automático</th><th></th></tr></thead><tbody>
      ${l.map((p) => `<tr data-busca="${esc((p.codigo + ' ' + p.nome + ' ' + (p.pp || '') + ' ' + (p.ean || '')).toLowerCase())}" data-forn="${esc(p.fornecedor || '')}" data-sit="${sitF(p)}" data-prop="${p.estoque_proprio > 0 ? 'com' : 'sem'}" data-auto="${p.auto_efetivo ? 'sim' : 'nao'}" data-anun="${p.ativos ? 'sim' : 'nao'}" data-vend="${p.vendas90 > 0 ? 'vendeu' : 'parado'}" data-cad="${[!p.ncm && 'sem_ncm', p.custo == null && 'sem_custo', !p.ean && 'sem_ean', p.em_kit && 'kit', p.tipo === 'kit' && 'tipo_kit'].filter(Boolean).join(' ')}">
        <td>${esc(p.codigo)}</td>
        <td>${p.tipo === 'kit' ? `<span class="pill ok" title="${esc((p.composicao || []).map((c) => `${c.qtd}× ${c.codigo}`).join(', '))}">kit</span>` : '<small>simples</small>'}</td>
        <td>${esc(p.nome)}<br><small>${esc(p.linha || '')}</small></td><td>${esc(p.fornecedor || '')}</td>
        <td><input class="ed-custo" data-cod="${esc(p.codigo)}" value="${p.custo ?? ''}" size="7" inputmode="decimal"></td>
        <td data-v="${p.estoque_fornecedor ?? ''}">${n(p.estoque_fornecedor)}<br><small class="sit-${sitF(p)}">${SIT[sitF(p)]}</small>${p.estoque_fornecedor_em ? `<br><small>${dt(p.estoque_fornecedor_em)}</small>` : ''}</td>
        <td data-v="${p.estoque_proprio}">${n(p.estoque_proprio)}</td><td data-v="${p.vendas90}">${n(p.vendas30)} / ${n(p.vendas90)}</td><td data-v="${cobertura(p) ?? ''}">${cobertura(p) != null ? cobertura(p) + ' d' : '—'}</td>
        <td>${p.ncm ? esc(p.ncm) : '<span class="pill alerta">sem</span>'}</td><td><small>${esc(p.pp || '')}</small></td><td data-v="${p.ativos}">${n(p.ativos)} / ${n(p.anuncios)}</td>
        <td><select class="prod-auto" data-cod="${esc(p.codigo)}"><option value="" ${p.estoque_auto == null ? 'selected' : ''}>segue o fornecedor (${p.auto_efetivo && p.estoque_auto == null ? 'ligado' : p.estoque_auto == null ? 'desligado' : '—'})</option><option value="sim" ${p.estoque_auto === true ? 'selected' : ''}>ligado só neste</option><option value="nao" ${p.estoque_auto === false ? 'selected' : ''}>desligado só neste</option></select></td>
        <td><button class="btn peq" data-acao="editar-prod" data-j="${esc(JSON.stringify({ codigo: p.codigo, nome: p.nome, custo: p.custo ?? '', peso: p.peso_kg ?? '', ean: p.ean || '', ncm: p.ncm || '', cfop: p.cfop || '', origem: p.origem ?? '', csosn: p.csosn || '', cest: p.cest || '', marca: p.marca || '', linha: p.linha || '', tipo: p.tipo || 'simples', composicao_txt: (p.composicao || []).map((c) => `${c.codigo} x${c.qtd}`).join('\n'), pp: p.pp || '', estoque_auto: p.estoque_auto === true ? 'sim' : p.estoque_auto === false ? 'nao' : '' }))}">Editar</button></td></tr>`).join('') || '<tr><td colspan="14" class="vazio">Nenhum produto.</td></tr>'}
    </tbody></table></div><div id="mprod"></div><small>O custo salva ao sair do campo. Cobertura = (estoque próprio + do fornecedor) ÷ venda média por dia dos últimos 90 dias.</small></div>`;
  },
  async kits() {
    const l = await api('/api/kits');
    return `<div><h1>Kits</h1><div class="sub-titulo">Junte códigos do fornecedor num kit. O custo e quantos kits dá para montar vêm do cadastro de produtos.</div></div>
    <div class="bloco"><h2>Novo kit</h2><form id="fkit" class="form-cert"><input type="hidden" name="id">
      <label>Nome<input name="nome" required maxlength="120" placeholder="Ex.: Kit 4 portas Gol G5"></label>
      <label>SKU do kit<input name="sku" maxlength="60"></label><label>Preço de venda<input name="preco" inputmode="decimal"></label>
      <label class="largo">Itens (um por linha: código x quantidade)<textarea name="itens" rows="3" required placeholder="8450515 x2&#10;8501223 x2"></textarea></label>
      <label class="largo">Observação<input name="observacao" maxlength="500"></label><button class="btn primario">Salvar kit</button><div id="mkit"></div></form></div>
    <div class="bloco"><div class="tabela"><table><thead><tr><th>Kit</th><th>SKU</th><th>Itens</th><th>Custo</th><th>Preço</th><th>Dá para montar</th><th></th></tr></thead><tbody>
      ${l.map((k) => `<tr><td>${esc(k.nome)}</td><td>${esc(k.sku)}</td><td>${k.itens.map((i) => `${n(i.qtd)}× ${esc(i.codigo)} <small>${esc(i.nome)}</small>`).join('<br>')}</td><td>${brl(k.custo)}</td><td>${brl(k.preco)}</td><td>${n(k.montaveis)}</td>
        <td><button class="btn" data-acao="editar-kit" data-j="${esc(JSON.stringify({ id: k.id, nome: k.nome, sku: k.sku, preco: k.preco, observacao: k.observacao, itens: k.itens.map((i) => i.codigo + ' x' + i.qtd).join('\n') }))}">Editar</button> <button class="btn" data-acao="apagar-kit" data-id="${esc(k.id)}">Apagar</button></td></tr>`).join('') || '<tr><td colspan="7" class="vazio">Nenhum kit.</td></tr>'}
    </tbody></table></div></div>`;
  },
  async capas() {
    const l = await api('/api/capas');
    const c = (s) => l.filter((x) => x.situacao === s).length;
    const URL_CAPA = 'https://raw.githubusercontent.com/Tony-Re1s/pecaepronto-imagens/main/capas/';
    return `<div><h1>Fotos e capas</h1><div class="sub-titulo">Capas da carga nova. “Compor” = carro base já existe (script). “Gerar” = imagem do carro feita no GPT.</div></div>
    <div class="grade"><div class="kpi"><span>Prontas</span><strong>${c('pronta')}</strong></div><div class="kpi"><span>Compor por script</span><strong>${c('compor')}</strong></div><div class="kpi"><span>Gerar no GPT</span><strong>${c('gerar')}</strong></div><div class="kpi"><span>Revisar</span><strong>${c('revisar')}</strong></div></div>
    <div class="bloco"><div class="tabela"><table><thead><tr><th>Capa</th><th>Carro</th><th>Base</th><th>Situação</th></tr></thead><tbody>
      ${l.map((x) => `<tr><td>${x.situacao === 'pronta' ? `<a href="${URL_CAPA}${encodeURIComponent(x.base || x.capa)}.jpg" target="_blank" rel="noopener">${esc(x.capa)}</a>` : esc(x.capa)}</td><td>${esc(x.carro)}</td><td><small>${esc(x.base)}</small></td>
        <td><select class="sit-capa" data-capa="${esc(x.capa)}">${['pronta', 'compor', 'gerar', 'revisar'].map((s) => `<option ${s === x.situacao ? 'selected' : ''}>${s}</option>`).join('')}</select></td></tr>`).join('') || '<tr><td colspan="4" class="vazio">Nenhuma capa cadastrada.</td></tr>'}
    </tbody></table></div></div>`;
  },
  async anuncios() {
    const [r, sy] = await Promise.all([api('/api/anuncios'), api('/api/sync')]);
    const l = r.itens || [], R = r.regras || {};
    window.__ANUN = l;
    const st = (s) => l.filter((i) => i.status === s).length;
    return `<div><h1>Anúncios</h1><div class="sub-titulo">Dados da última sincronização (sem consultar o ML de novo). Cada linha mostra de onde sai o lucro: preço − tarifa − frete − embalagem = líquido; líquido − custo do produto = lucro.</div></div>
    ${modalAnuncio()}
    <div class="bloco"><div class="acoes"><button class="btn primario" type="button" data-acao="novo-anun">+ Novo anúncio</button></div>
      <div class="sub-titulo">Cria um rascunho, igual ao da planilha de carga. O envio ao Mercado Livre continua sendo o botão “Enviar selecionados” em Cadastro via API, sob as duas travas de escrita.</div></div>
    <div class="grade"><div class="kpi"><span>Ativos</span><strong>${n(st('active'))}</strong></div><div class="kpi"><span>Pausados</span><strong>${n(st('paused'))}</strong></div>${(() => { const rev = l.filter((i) => i.status === 'under_review' || (i.status === 'inactive' && !String(i.sub_status || '').includes('deleted'))).length, neg = l.filter((i) => i.margem != null && i.margem < 0).length, fora = l.filter(foraDoPortal).length;
      return `<div class="kpi ${rev ? 'ruim' : ''}"><span>Em revisão / inativos</span><strong>${n(rev)}</strong></div><div class="kpi ${neg ? 'ruim' : ''}"><span>Margem negativa</span><strong>${n(neg)}</strong></div>
      <div class="kpi ${fora ? 'ruim' : ''}"><span>Preço mexido fora do portal</span><strong>${n(fora)}</strong><small>${fora ? 'o ML está diferente do que o portal mandou' : 'tudo igual ao que o portal mandou'}</small></div>`; })()}</div>
    <div class="bloco">${filtrosAnuncios(l)}</div>
    <div class="bloco"><div class="filtros-linha"><label>Mostrar <select id="af-tam"><option value="20">20 por página</option><option value="30">30 por página</option><option value="50">50 por página</option><option value="100">100 por página</option><option value="500">500 por página</option><option value="0">todos</option></select></label>
      <span id="anun-pag-status" class="suave"></span>
      <button class="btn peq" type="button" data-acao="anun-pag-ant">‹ Anterior</button>
      <button class="btn peq" type="button" data-acao="anun-pag-prox">Próxima ›</button></div>
      <div class="tabela"><table id="tab-anun"><thead><tr><th></th><th>Anúncio</th><th>SKU / código</th><th>Preço</th><th>Tarifa ML</th><th>Frete</th><th>Embalagem</th><th>Líquido</th><th>Custo produto</th><th>Custo total</th><th>Lucro</th><th>Estoque</th><th>Visitas<br><small>30 dias · atualizado em</small></th><th>Status</th></tr></thead><tbody>
      ${l.map((i) => linhaAnuncio(i)).join('') || `<tr><td colspan="13" class="vazio">Nenhum anúncio sincronizado. ${semDados()}</td></tr>`}
    </tbody></table></div></div>
    <details class="bloco regras"><summary><strong>Sincronização, visitas e regras de cálculo</strong> (abre quando precisar)</summary>
      ${blocoSync(sy)}
      <div class="sub-titulo">Visitas dos últimos 30 dias, com a data da última consulta. Só leitura; vem da consulta de visitas do ML, a mesma do Raio-X. Atualizadas sozinhas todo dia de madrugada (03:30); o botão força agora.</div>
      <div id="vis-anun"></div><div class="acoes"><button class="btn" type="button" data-acao="visitas-anuncios">Atualizar visitas dos anúncios ativos</button></div>
      ${blocoRegras(R)}
    </details>`;
  },
  async cadastro() {
    const l = await api('/api/rascunhos');
    window.__RASC = l;
    const lojas = (EU?.lojas || []).filter((x) => NIVEL[x.papel] >= 5);
    return `<div><h1>Cadastro via API</h1><div class="sub-titulo">Importe a mesma planilha de carga do ML (upload em massa). Cada linha vira um rascunho; ao enviar, o anúncio é criado e pausado na hora. Compatibilidade de autopeças é obrigatória: preencha depois de criado.</div></div>
    <div class="bloco"><h2>Importar planilha</h2><form id="fcarga" class="form-cert"><label>Planilha (.xlsx do ML)<input type="file" name="arq" accept=".xlsx" required></label>
      <label>Categoria<input name="categoria" value="MLB191717" maxlength="12"></label><button class="btn primario">Ler e importar</button><div id="mcarga">${avisoFixo('__MCARGA')}</div></form></div>
    ${lojas.length ? `<div class="bloco"><h2>Dados fiscais no Mercado Livre</h2><div class="sub-titulo">Envia por SKU o NCM, a origem, o CSOSN e o CEST dos anúncios criados por esta tela. O Mercado Livre usa isso no faturador. Quando o produto já tem NCM no cadastro do portal, vale o do cadastro.</div>
      <form id="ffiscalml" class="form-cert"><label>Loja<select name="loja">${lojas.map((x) => `<option value="${esc(x.id)}">${esc(x.apelido)}</option>`).join('')}</select></label>
      <label>NCM padrão<input name="ncm" value="40169300" maxlength="10"></label>
      <label>CSOSN<input name="csosn" value="102" maxlength="3"></label>
      <label>CEST (deixe vazio se não houver)<input name="cest" value="0100700" maxlength="9"></label>
      <label>Origem<select name="origin_type"><option value="reseller">Revenda (comprado de terceiros)</option><option value="manufacturer">Fabricação própria</option><option value="imported">Importado</option></select></label>
      <label>Código de origem da NF-e (0 a 8)<input name="origin_detail" value="0" maxlength="1"></label>
      <button class="btn primario">Conferir e enviar</button><div id="mfiscalml"></div></form></div>` : ''}
    ${lojas.length ? `<div class="bloco"><h2>Compatibilidade em massa</h2><div class="sub-titulo">Para anúncios já criados por esta tela. Arquivo .csv com uma linha por anúncio: SKU;MLB111,MLB222 (códigos de veículo do catálogo). Primeiro o portal confere e mostra o resumo; só grava depois de você confirmar.</div>
      <form id="fcompatlote" class="form-cert"><label>Loja<select name="loja">${lojas.map((x) => `<option value="${esc(x.id)}">${esc(x.apelido)}</option>`).join('')}</select></label>
      <label>Arquivo (.csv)<input type="file" name="arq" accept=".csv,.txt" required></label>
      <label class="linha"><input type="checkbox" name="trocar"> Trocar a compatibilidade dos anúncios que já têm (apaga a que o portal gravou e grava a do arquivo no lugar)</label>
      <button class="btn primario">Conferir e gravar</button><div id="mcompatlote"></div></form></div>` : ''}
    ${(() => {
      const conta = (f) => l.filter((r) => faseRasc(r) === f).length;
      const lotes = [...new Set(l.map((r) => r.grupo || ''))].filter(Boolean).sort();
      return `<div class="bloco"><h2>Rascunhos (${n(l.length)})</h2>
      <div class="sub-titulo">A enviar são os que nunca foram ao Mercado Livre. Enviado quer dizer que o anúncio já foi criado — esses podem ser apagados daqui sem mexer no anúncio.</div>
      <div class="filtros-linha"><label class="largo">Buscar <input id="filtro-rasc" class="filtro" placeholder="SKU, título ou lote…" autocomplete="off"></label>
        <label>Situação <select id="rasc-fase"><option value="enviar">A enviar (${n(conta('enviar'))})</option><option value="">todas (${n(l.length)})</option><option value="fila">Na fila (${n(conta('fila'))})</option><option value="ok">Enviado (${n(conta('ok'))})</option><option value="erro">Com erro (${n(conta('erro'))})</option></select></label>
        <label>Lote <select id="rasc-lote"><option value="">todos os lotes</option>${lotes.map((g) => `<option value="${esc(g)}">${esc(g)} (${n(l.filter((r) => r.grupo === g).length)})</option>`).join('')}</select></label></div>
      ${lojas.length ? `<div class="acoes"><select id="rasc-loja">${lojas.map((x) => `<option value="${esc(x.id)}">${esc(x.apelido)}</option>`).join('')}</select>
      <button class="btn primario" data-acao="rasc-enviar">Enviar selecionados para a fila</button> <button class="btn" data-acao="rasc-reenviar">Tentar de novo (bloqueados ou com erro)</button> <button class="btn" data-acao="rasc-apagar">Apagar selecionados</button> <label><input type="checkbox" id="rasc-todos"> marcar os visíveis</label> <span id="rasc-marcados" class="sub-titulo"></span></div><div id="mrasc">${avisoFixo('__MRASC')}</div>` : ''}
      <div class="filtros-linha"><label>Mostrar <select id="rasc-tam"><option value="20">20 por página</option><option value="50">50 por página</option><option value="100">100 por página</option><option value="0">todos</option></select></label>
        <span id="rasc-pag-status" class="sub-titulo"></span>
        <button class="btn peq" type="button" data-acao="rasc-pag-ant">‹ Anterior</button>
        <button class="btn peq" type="button" data-acao="rasc-pag-prox">Próxima ›</button></div>
      <div class="tabela"><table id="tab-rasc"><thead><tr><th></th><th>SKU</th><th>Título</th><th>Preço</th><th>Estoque</th><th>Ficha</th><th>Fotos</th><th>Lote</th><th>Situação</th></tr></thead><tbody>
      ${l.map((r) => `<tr data-busca="${esc(((r.sku || '') + ' ' + (r.titulo || '') + ' ' + (r.grupo || '')).toLowerCase())}" data-fase="${faseRasc(r)}" data-lote="${esc(r.grupo || '')}"><td><input type="checkbox" class="rasc-sel" value="${esc(r.id)}" ${r.job_id ? `data-job="${esc(r.job_id)}"` : ''} ${r.job_status === 'ok' ? 'data-enviado="1"' : ''}></td><td>${esc(r.sku)}</td><td>${esc(r.titulo)}<br><small>${n((r.titulo || '').length)} caracteres</small></td><td>${brl(r.preco)}</td><td>${n(r.estoque ?? 0)}</td>
        <td><small>${esc(r.marca || 'sem marca')} · peça ${esc(r.part_number || '—')}<br>${r.tipo === 'gold_pro' ? 'Premium' : 'Clássico'} · ${r.frete_gratis ? 'frete grátis' : 'frete pago'} · ${r.descricao_tam ? 'com descrição' : 'sem descrição'}</small></td>
        <td>${/^https:\/\//.test(r.capa_url || '') ? `<img src="${esc(r.capa_url)}" alt="capa" loading="lazy" style="width:56px;height:56px;object-fit:cover;border-radius:8px;display:block">` : ''}<small>${n(r.fotos || 0)} foto(s)</small></td><td><small>${esc(r.grupo)}${r.loja ? `<br>para ${esc(r.loja_nome || r.loja)}${r.clone_veiculos != null ? ` · ${n(r.clone_veiculos)} veículo(s)` : ''}` : ''}</small></td>
        <td>${r.job_status ? pillStatus(r.job_status) : `<span class="pill">${esc(r.situacao)}</span>`}${r.job_erro ? `<br><small>Resposta do ML: ${esc(r.job_erro)}</small>` : ''}</td></tr>`).join('') || '<tr><td colspan="9" class="vazio">Nenhum rascunho. Importe a planilha de carga.</td></tr>'}
    </tbody></table></div></div>`;
    })()}`;
  },
  async massa() {
    const [r, cesto, fila, lotes, custos, regra] = await Promise.all([api('/api/anuncios'), api('/api/massa/cesto'), api('/api/massa/fila'), api('/api/massa/lotes'), api('/api/custos/mudancas?dias=30'), api('/api/massa/regra')]);
    const l = r.itens || [];
    window.__ANUN = l;
    window.__CESTO = (cesto && cesto.itens) || [];
    window.__LOTES = Array.isArray(lotes) ? lotes : [];
    return `<div><h1>Edição em massa</h1><div class="sub-titulo">Três etapas: escolher os anúncios, juntar nos selecionados e conferir a mudança, e só então mandar ao Mercado Livre. Nada sai do portal antes da etapa 3.</div></div>
    <div id="massa-aviso"></div>
    ${blocoCustos(custos)}
    ${blocoRegra(regra)}
    <div class="bloco"><h2>1 · Todos os anúncios</h2>
      ${filtrosAnuncios(l, '<label><input type="checkbox" id="massa-todos"> marcar os visíveis</label>')}
      <div class="filtros-linha"><label>Mostrar <select id="af-tam"><option value="20">20 por página</option><option value="30">30 por página</option><option value="50">50 por página</option><option value="100">100 por página</option><option value="500">500 por página</option><option value="0">todos</option></select></label>
        <span id="anun-pag-status" class="suave"></span>
        <button class="btn peq" type="button" data-acao="anun-pag-ant">‹ Anterior</button>
        <button class="btn peq" type="button" data-acao="anun-pag-prox">Próxima ›</button>
        <span id="massa-marcados" class="suave"></span>
        <button class="btn primario" type="button" data-acao="cesto-juntar">Adicionar aos selecionados ↓</button></div>
      <div class="sub-titulo">“Marcar os visíveis” marca só as linhas desta página, já filtradas. Marque, adicione aos selecionados e repita com outro filtro: os selecionados vão somando.</div>
      <div class="tabela"><table id="tab-anun"><thead><tr><th></th><th>Anúncio</th><th>SKU / código</th><th>Preço</th><th>Tarifa ML</th><th>Frete</th><th>Embalagem</th><th>Líquido</th><th>Custo produto</th><th>Custo total</th><th>Lucro</th><th>Estoque</th><th>Visitas<br><small>30 dias · atualizado em</small></th><th>Status</th></tr></thead><tbody>
      ${l.map((i) => linhaAnuncio(i, true)).join('') || `<tr><td colspan="13" class="vazio">Nenhum anúncio. ${semDados()}</td></tr>`}
    </tbody></table></div></div>
    ${blocoCesto(window.__CESTO)}
    ${blocoFila(fila)}
    ${blocoLotes(window.__LOTES)}`;
  },
  async compat() {
    const l = await api('/api/compat');
    window.__COMP = l;
    const f = { tipo: 'sem', busca: '', ...(window.__COMPF || {}) };
    const k = { sem: l.filter((i) => !i.compat).length, inc: l.filter((i) => i.incompleta).length, sug: l.filter((i) => i.sugestoes).length, pos: l.filter((i) => i.posicao).length };
    const ok = (i) => (!f.busca || (i.titulo + ' ' + i.id + ' ' + (i.sku || '')).toLowerCase().includes(f.busca.toLowerCase()))
      && (f.tipo === 'todos' || (f.tipo === 'sem' && !i.compat) || (f.tipo === 'inc' && i.incompleta) || (f.tipo === 'sug' && i.sugestoes) || (f.tipo === 'pos' && i.posicao) || (f.tipo === 'com' && i.compat));
    const V = l.filter(ok);
    const sit = (i) => [i.compat ? 'com compatibilidade' : 'sem compatibilidade', i.incompleta ? 'obrigatória faltando' : '', i.sugestoes ? 'sugestões do ML' : '', i.posicao ? 'posição faltando' : '', i.aplicado_em ? 'aplicado pelo portal ' + new Date(i.aplicado_em).toLocaleDateString('pt-BR') : ''].filter(Boolean).map((x) => `<span class="pill">${esc(x)}</span>`).join(' ');
    return `<div><h1>Compatibilidade</h1><div class="sub-titulo">Monte a lista de veículos pelo catálogo do Mercado Livre (marca, modelo, ano e versão) ou copie de um anúncio, escolha os anúncios e aplique de uma vez. Só grava no ML com a trava de escrita liberada; as compatibilidades que o próprio ML cadastrou (catálogo) só se ajustam no Mercado Livre.</div></div>
    <div class="grade">
      <div class="kpi"><span>Sem compatibilidade</span><strong>${n(k.sem)}</strong><small>de ${n(l.length)} anúncios</small></div>
      <div class="kpi"><span>Obrigatória faltando</span><strong>${n(k.inc)}</strong><small>risco de moderação</small></div>
      <div class="kpi"><span>Sugestões do ML</span><strong>${n(k.sug)}</strong><small>aceitar no Mercado Livre</small></div>
      <div class="kpi"><span>Posição faltando</span><strong>${n(k.pos)}</strong><small>dianteira, traseira…</small></div>
    </div>
    <div class="grade2"><div class="bloco"><h2>1. Veículos</h2>
      <div class="form-cert"><label>Marca<select id="cv-marca"><option value="">— carregar —</option></select></label><button class="btn" type="button" data-acao="cv-marcas">Carregar marcas</button>
      <label>Modelo<select id="cv-modelo" disabled><option value="">— escolha a marca —</option></select></label>
      <div id="cv-anos"></div><button class="btn primario" type="button" data-acao="cv-buscar">Buscar versões</button></div>
      <div id="cv-res"></div></div>
      <div class="bloco"><h2>2. Lista para aplicar <small id="cv-qtd"></small></h2><div id="cv-lista"></div>
        <form id="fcvcopiar" class="form-cert"><label>Copiar de um anúncio (MLB)<input name="item" placeholder="MLB1234567890"></label><button class="btn">Copiar veículos</button></form><div id="mcvcop"></div>
        <form id="fcvcolar" class="form-cert"><label>Colar códigos de veículo do catálogo (MLB…), separados por vírgula, espaço ou linha<textarea name="ids" rows="3" placeholder="MLB7425387, MLB7424484"></textarea></label><button class="btn">Adicionar à lista</button></form><div id="mcvcol"></div>
        <label class="chave"><span>Nota para todos (opcional)</span><input id="cv-nota" maxlength="500" placeholder="ex.: só 4 portas"></label>
        <button class="btn" type="button" data-acao="cv-limpar">Limpar lista</button></div></div>
    <div class="bloco"><h2>Catálogo de veículos (dicionário)</h2><div class="sub-titulo">Carrega do Mercado Livre, uma única vez, todas as versões dos modelos listados e guarda no portal. Uma linha por modelo, com o código da marca e o do modelo separados por ponto e vírgula. Linha só com o código da marca carrega a lista de modelos dela. O que já está guardado não é consultado de novo.</div>
      <form id="fveicarga" class="form-cert"><label>Marcas e modelos<textarea name="linhas" rows="4" placeholder="58955;389419"></textarea></label><button class="btn primario">Carregar catálogo</button></form><div id="mveicarga"></div></div>
    <div class="bloco"><h2>3. Anúncios</h2>
      <div class="filtros"><label>Mostrar<select id="cmp-tipo">${[['sem', 'sem compatibilidade'], ['inc', 'obrigatória faltando'], ['sug', 'com sugestões do ML'], ['pos', 'posição faltando'], ['com', 'com compatibilidade'], ['todos', 'todos']].map(([v, t]) => `<option value="${v}" ${f.tipo === v ? 'selected' : ''}>${t}</option>`).join('')}</select></label>
      <label>Buscar<input id="cmp-busca" value="${esc(f.busca)}" placeholder="título, MLB ou SKU (Enter)"></label>
      <button class="btn" type="button" data-acao="cmp-todos">Marcar os visíveis</button><button class="btn primario" type="button" data-acao="cv-aplicar">Aplicar a lista nos marcados</button><div id="mcvapl"></div></div>
      <div class="tabela"><table><thead><tr><th></th><th>Anúncio</th><th>SKU</th><th>Situação</th><th>Status</th></tr></thead><tbody>
      ${V.slice(0, 500).map((i) => `<tr><td><input type="checkbox" class="cmp-sel" value="${esc(i.id)}"></td><td><a href="${esc(i.permalink)}" target="_blank" rel="noopener">${esc(i.titulo)}</a><br><small>${esc(i.id)} · ${n(i.vendidos || 0)} vendidos</small></td><td>${esc(i.sku)}</td><td>${sit(i)}</td><td>${pillStatus(i.status)}</td></tr>`).join('') || '<tr><td colspan="5" class="vazio">Nenhum anúncio neste filtro.</td></tr>'}
      </tbody></table></div>${V.length > 500 ? `<small>Mostrando 500 de ${n(V.length)}; use a busca.</small>` : ''}</div>
    <div class="bloco"><h2>Ver compatibilidades de um anúncio</h2><form id="fcompat" class="form-cert"><label>MLB<input name="item" required placeholder="MLB1234567890"></label><button class="btn primario">Consultar</button></form><div id="rcompat"></div></div>`;
  },
  // ---------- clonar: copiar anúncios e produtos entre lojas conectadas ----------
  async clonar() {
    const c = clnEstado();
    const d = await api('/api/clonar' + (c.origem && c.destino ? `?origem=${encodeURIComponent(c.origem)}&destino=${encodeURIComponent(c.destino)}` : ''));
    c.dados = d; c.lojas = d.lojas || c.lojas;
    const cab = `<div><h1>Clonar anúncios</h1><div class="sub-titulo">Copia anúncios de uma loja para outra, dentro do portal, quando as duas estão 100% cadastradas. O anúncio clonado vira um rascunho completo da loja de destino (fotos, ficha, descrição, compatibilidade e fiscal) e aparece em Anúncios › Cadastro via API, de onde é enviado. Nada vai ao Mercado Livre por esta tela.</div></div>${clnSeletor(d)}`;
    if (d.erro) return cab + `<div class="aviso">${esc(d.erro)}</div>`;
    if (!d.itens) return cab + '<div class="aviso">Escolha a loja de origem e a loja de destino.</div>';
    const it = d.itens, nome = clnNome(d, d.destino), fora = (d.cadastro || []).filter((x) => !x.ok);
    const semProd = it.filter((i) => i.completo && !i.no_destino && !i.clone && !i.produto_destino);
    return cab + clnQuadro(d)
    + (semProd.length ? `<div class="aviso"><strong>${n(semProd.length)} anúncio(s) estão sem o produto no cadastro de ${esc(nome)}.</strong> Anúncio só é clonado depois do produto. <a href="#clonarprod">Clonar os produtos primeiro</a>.</div>` : '')
    + `<div class="grade">
      <div class="kpi"><span>Anúncios na origem</span><strong>${n(it.length)}</strong><small>ativos e pausados</small></div>
      <div class="kpi"><span>Prontos para clonar</span><strong>${n(it.filter(clnPode).length)}</strong><small>completos e com produto em ${esc(nome)}</small></div>
      <div class="kpi"><span>Falta o produto</span><strong>${n(semProd.length)}</strong><small>clone o produto antes</small></div>
      <div class="kpi"><span>Já estão em ${esc(nome)}</span><strong>${n(it.filter((i) => i.no_destino || i.clone).length)}</strong><small>publicados ou em rascunho</small></div>
    </div>
    <div class="bloco"><h2>Escolher os anúncios</h2>
      <div class="filtros-linha"><label class="largo">Buscar <input id="cln-busca" class="filtro" placeholder="título, SKU ou MLB…" autocomplete="off" value="${esc(c.busca || '')}"></label>
        <label>Mostrar <select id="cln-filtro">${[['pode', 'Prontos para clonar'], ['todos', 'Todos'], ['semprod', 'Falta o produto no destino'], ['clonados', 'Já clonados (rascunho)'], ['destino', 'Já publicados no destino'], ['incompleto', 'Não criados pelo portal']].map(([v, t]) => `<option value="${v}" ${c.filtro === v ? 'selected' : ''}>${t}</option>`).join('')}</select></label></div>
      <div class="acoes"><button class="btn" data-acao="cln-marcar">Marcar os filtrados</button><button class="btn" data-acao="cln-limpar">Limpar marcação</button><strong id="cln-cont"></strong>
        <button class="btn primario" data-acao="cln-copiar" ${fora.length ? 'disabled' : ''}>Clonar marcados para ${esc(nome)}</button></div>
      <div id="cln-msg">${avisoFixo('__MCLN')}</div><div id="cln-tab"></div></div>`;
  },
  async clonarprod() {
    const c = clnEstado();
    const lj = await api('/api/clonar' + (c.origem && c.destino ? `?so=cadastro&origem=${encodeURIComponent(c.origem)}&destino=${encodeURIComponent(c.destino)}` : '')); c.lojas = lj.lojas || c.lojas;
    const cab = `<div><h1>Clonar produtos</h1><div class="sub-titulo">Primeiro passo do clone: copia produtos do cadastro de uma loja para o cadastro de outra, com custo, peso, dados fiscais e os vínculos de SKU. O anúncio só pode ser clonado depois que o produto dele está no cadastro da loja de destino. Nada vai ao Mercado Livre por esta tela.</div></div>${clnSeletor(lj)}`;
    if (!c.origem || !c.destino) return cab + '<div class="aviso">Escolha a loja de origem e a loja de destino.</div>';
    const d = await api(`/api/clonar/produtos?origem=${encodeURIComponent(c.origem)}&destino=${encodeURIComponent(c.destino)}`);
    c.prods = d.produtos || [];
    if (d.erro) return cab + `<div class="aviso">${esc(d.erro)}</div>`;
    if (d.mesmo_dono) return cab + clnQuadro(lj) + '<div class="aviso ok">As duas lojas são do mesmo dono e já usam o mesmo cadastro de produtos. Não há o que clonar: o produto cadastrado vale para as duas. <a href="#clonar">Ir para Clonar anúncios</a>.</div>';
    const nome = clnNome(lj, c.destino);
    return cab + clnQuadro(lj) + `<div class="grade"><div class="kpi"><span>Produtos na origem</span><strong>${n(c.prods.length)}</strong><small>cadastro do dono da loja</small></div>
      <div class="kpi"><span>Faltam no destino</span><strong>${n(c.prods.filter((p) => !p.no_destino).length)}</strong><small>ainda não estão em ${esc(nome)}</small></div></div>
    <div class="bloco"><h2>Escolher os produtos</h2>
      <div class="filtros-linha"><label class="largo">Buscar <input id="clp-busca" class="filtro" placeholder="código, nome, fornecedor ou PP…" autocomplete="off" value="${esc(c.pbusca || '')}"></label>
        <label>Mostrar <select id="clp-filtro"><option value="faltam" ${c.pfiltro !== 'todos' ? 'selected' : ''}>Que faltam no destino</option><option value="todos" ${c.pfiltro === 'todos' ? 'selected' : ''}>Todos</option></select></label></div>
      <div class="acoes"><button class="btn" data-acao="clp-marcar">Marcar os filtrados</button><button class="btn" data-acao="clp-limpar">Limpar marcação</button><strong id="clp-cont"></strong>
        <button class="btn primario" data-acao="clp-copiar">Clonar marcados para ${esc(nome)}</button></div>
      <div id="clp-msg">${avisoFixo('__MCLP')}</div><div id="clp-tab"></div></div>`;
  },
  async promocoes() {
    return `<div><h1>Promoções e Ads</h1><div class="sub-titulo">Promoções disponíveis para a loja (consulta na hora, pela fila). Entrar em promoção fica para depois da trava de escrita.</div></div>
    <div class="bloco"><button class="btn primario" data-acao="consultar-promo">Buscar promoções da loja</button><div id="rpromo"></div></div>
    <div class="aviso">Mercado Ads: a leitura de campanhas usa outra permissão do app (Publicidade). Fica para a próxima etapa.</div>`;
  },
  async qualidade() {
    const r = await api('/api/qualidade');
    const L = r.itens || [], R = r.resumo || {};
    window.__QUAL = L;
    const TAG = { poor_quality_thumbnail: 'foto de capa ruim', poor_quality_picture: 'foto ruim', incomplete_technical_specs: 'ficha técnica incompleta', moderation_penalty: 'penalidade', unknown_quality_picture: 'qualidade da foto não avaliada', incomplete_compatibilities: 'compatibilidade obrigatória faltando', pending_compatibilities: 'sugestões de compatibilidade pendentes' };
    const wr = (m, t) => (((m && m.wordings) || []).find((w) => w.type === t) || {}).value || '';
    const problemas = (i) => [i.status === 'under_review' ? 'em revisão' + (i.sub_status ? ' (' + i.sub_status + ')' : '') : '', i.status === 'inactive' ? 'inativo' : '',
      i.saude != null && i.saude < 0.75 ? 'saúde ' + Math.round(i.saude * 100) + '%' : '', (i.fotos || 0) < 2 ? 'poucas fotos' : '',
      ...(i.tags || []).filter((t) => TAG[t]).map((t) => TAG[t]), (i.infracoes || []).length ? n(i.infracoes.length) + ' infração(ões) em 90 dias' : ''].filter(Boolean);
    const f = { tipo: '', busca: '', ...(window.__QUALF || {}) };
    const filtra = (i) => (!f.busca || (i.titulo + ' ' + i.id).toLowerCase().includes(f.busca.toLowerCase()))
      && (!f.tipo || (f.tipo === 'revisao' && i.status === 'under_review') || (f.tipo === 'infracao' && (i.infracoes || []).length) || (f.tipo === 'qualidade' && ((i.score != null && i.score < 70) || (i.pendencias || []).length))
        || (f.tipo === 'foto' && (i.tags || []).some((t) => /picture|thumbnail/.test(t))) || (f.tipo === 'compat' && (i.tags || []).some((t) => /compatibilities/.test(t))) || (f.tipo === 'vende' && i.vendas90 > 0));
    const V = L.filter(filtra);
    const k = { rev: L.filter((i) => i.status === 'under_review').length, inf: L.filter((i) => (i.infracoes || []).length).length, qual: L.filter((i) => (i.score != null && i.score < 70) || (i.pendencias || []).length).length, vende: L.filter((i) => i.vendas90 > 0).length };
    const linha = (i) => {
      const mod = i.moderacao, motivo = wr(mod, 'REASON'), corr = wr(mod, 'REMEDY');
      const inf = (i.infracoes || [])[0];
      const pend = (i.pendencias || []).slice(0, 6);
      return `<tr><td><a href="${esc(i.permalink)}" target="_blank" rel="noopener">${esc(i.titulo)}</a><br><small>${esc(i.id)} · ${n(i.vendas90)} venda(s) em 90 dias · ${pillStatus(i.status)}</small></td>
        <td>${problemas(i).map((x) => `<span class="pill">${esc(x)}</span>`).join(' ') || '—'}</td>
        <td>${motivo || inf ? `<b>Motivo:</b> ${esc(motivo || inf.motivo || '')}${(corr || (inf && inf.correcao)) ? `<br><b>O que fazer:</b> ${esc(corr || inf.correcao)}` : ''}` : (i.status === 'under_review' ? `<small>${i.mod_em ? 'O ML não informou o motivo.' : 'Motivo ainda não consultado.'}</small>` : '—')}</td>
        <td>${i.score != null ? `<b>${n(Math.round(i.score))}</b>${i.nivel ? ' · ' + esc(i.nivel) : ''}` : `<small>${i.perf_404 ? 'ML ainda sem nota' : 'não consultado'}</small>`}${pend.length ? `<ul class="lista-curta">${pend.map((p) => `<li>${p.link ? `<a href="${esc(p.link)}" target="_blank" rel="noopener">${esc(p.titulo)}</a>` : esc(p.titulo)}</li>`).join('')}</ul>` : ''}</td>
        <td><button class="btn" data-acao="qual-atualizar" data-id="${esc(i.id)}">Atualizar do ML</button></td></tr>`;
    };
    return `<div><h1>Infrações e qualidade</h1><div class="sub-titulo">O que o próprio Mercado Livre aponta em cada anúncio: moderação com o motivo e o que fazer, infrações dos últimos 90 dias e a nota de qualidade com o que falta. Ordenado pelos que estão em revisão e pelos que mais vendem. Atualiza sozinho uma vez por dia (só leitura; nada é alterado no ML).</div></div>
    <div class="grade">
      <div class="kpi"><span>Em revisão</span><strong>${n(k.rev)}</strong><small>pausados pelo ML</small></div>
      <div class="kpi"><span>Com infração</span><strong>${n(k.inf)}</strong><small>últimos 90 dias</small></div>
      <div class="kpi"><span>Qualidade a melhorar</span><strong>${n(k.qual)}</strong><small>${n(R.com_score || 0)} com nota de ${n(R.ativos || 0)} ativos</small></div>
      <div class="kpi"><span>Com problema e vendendo</span><strong>${n(k.vende)}</strong><small>priorize estes</small></div>
    </div>
    <div class="bloco filtros"><label>Mostrar<select id="qual-tipo">${[['', 'todos os problemas'], ['revisao', 'em revisão'], ['infracao', 'com infração'], ['qualidade', 'qualidade a melhorar'], ['foto', 'foto'], ['compat', 'compatibilidade'], ['vende', 'que vendem']].map(([v, t]) => `<option value="${v}" ${f.tipo === v ? 'selected' : ''}>${t}</option>`).join('')}</select></label>
      <label>Buscar<input id="qual-busca" value="${esc(f.busca)}" placeholder="título ou MLB (Enter)"></label>
      <small>${n(V.length)} de ${n(L.length)} · qualidade lida em ${R.perf_em ? new Date(R.perf_em).toLocaleString('pt-BR') : '—'} · infrações em ${R.infr_em ? new Date(R.infr_em).toLocaleString('pt-BR') : '—'}</small></div>
    <div class="bloco"><div class="tabela"><table><thead><tr><th>Anúncio</th><th>Problemas</th><th>Motivo e correção (ML)</th><th>Nota de qualidade e o que falta</th><th></th></tr></thead><tbody>
      ${V.slice(0, 400).map(linha).join('') || `<tr><td colspan="5" class="vazio">Nenhum problema encontrado. ${semDados()}</td></tr>`}
    </tbody></table></div>${V.length > 400 ? '<small>Mostrando os 400 primeiros; use o filtro ou a busca.</small>' : ''}</div>`;
  },
  async dre() {
    const mes = window.__MES || new Date().toISOString().slice(0, 7);
    const [r, bal] = await Promise.all([api('/api/dre?mes=' + mes), api('/api/dre/balancete?mes=' + mes).catch(() => ({ empresas: [] }))]);
    const p = r.parametros, inf = r.info;
    const CATS = { compra_mercadoria: 'Compra de mercadoria (nota do fornecedor)', frete_compra: 'Frete da compra (fornecedor)', taxa_banco: 'Tarifa bancária', taxa_cartao: 'Taxa de cartão / juros', imposto: 'Imposto', embalagem: 'Embalagem', publicidade: 'Publicidade (Ads)', outros: 'Outros' };
    const LINHAS = { receita_bruta: 'receita bruta', outras_receitas: 'outras receitas', cmv: 'compra de mercadoria (só rateio do frete)', frete_compra: 'frete da compra', frete_venda: 'frete de venda', tarifas: 'taxas e tarifas', embalagem: 'embalagem', impostos: 'impostos', despesa_fixa: 'despesas fixas', marketing: 'marketing e ads', retiradas: 'retiradas', outras_despesas: 'outras despesas' };
    const fin = r.financeiro || [], aj = r.ajustes || [], umaLoja = (r.donos || []).length === 1;
    const STL = { aberto: 'em aberto', pago: 'pago', retido: 'retido' };
    return `<div><h1>DRE</h1><div class="sub-titulo">Resultado do mês pela competência: vendas e reembolsos do ML, tarifas e frete, custo dos produtos (à vista ou no cartão), frete da compra rateado, as contas a pagar e a receber do Financeiro pela categoria de cada uma, e os ajustes manuais. Uma conta entra no mês dela mesmo antes de ser paga.</div></div>
    <div class="bloco filtros"><label>Mês <input type="month" id="sel-mes" value="${esc(r.mes)}"></label></div>
    <div class="grade2"><div class="bloco"><h2>DRE — ${esc(r.mes)}</h2><div class="tabela"><table class="dre sem-ordem"><tbody>
      ${r.linhas.map(([nome, v]) => `<tr class="${nome.startsWith('(=)') ? 'total' : ''}"><td>${esc(nome)}</td><td class="num ${v < 0 ? 'neg' : ''}">${brl(v)}</td></tr>`).join('')}
    </tbody></table></div>
      <small>${n(inf.pedidos)} pedidos · ${n(inf.unidades)} unidades${inf.unidades_sem_custo ? ` · <strong>${n(inf.unidades_sem_custo)} sem custo cadastrado</strong>` : ''} · custo à vista ${brl(inf.cmv_avista)} / no cartão ${brl(inf.cmv_cartao)} · compras do mês ${brl(inf.compras_mes)}, frete da compra ${brl(inf.frete_compra_mes)} · ${n(fin.length)} conta(s) do Financeiro no mês</small></div>
    <div class="bloco"><h2>Ajuste manual</h2>
      ${umaLoja ? `<form id="fdreaj" class="form-cert"><input type="hidden" name="mes" value="${esc(r.mes)}">
        <label>Valor (R$)<input name="valor" required inputmode="decimal" placeholder="-150,00 diminui o resultado"></label>
        <label>Linha que corrige<select name="linha"><option value="geral">resultado geral</option>${r.linhas.filter(([t]) => !t.startsWith('(=)') && !t.startsWith('(±)')).map(([t]) => `<option>${esc(t.replace(/^\([^)]*\)\s*/, ''))}</option>`).join('')}</select></label>
        <label>Motivo<input name="motivo" required maxlength="300" placeholder="ex.: acerto de tarifa cobrada a mais"></label>
        <button class="btn primario">Lançar ajuste</button><div id="mdreaj"></div></form>` : '<p class="vazio">Escolha uma loja só no topo para lançar ajustes.</p>'}
      <div class="tabela"><table class="sem-ordem"><tbody>${aj.map((a) => `<tr><td>${esc(a.linha === 'geral' ? 'resultado geral' : a.linha)}<br><small>${esc(a.motivo)} · ${esc(a.criado_por || '')} ${new Date(a.criado_em).toLocaleDateString('pt-BR')}</small></td><td class="num ${a.valor < 0 ? 'neg' : ''}">${brl(a.valor)}</td><td><button class="btn" data-acao="dre-aj-excluir" data-id="${esc(a.id)}">Excluir</button></td></tr>`).join('') || '<tr><td class="vazio">Nenhum ajuste neste mês.</td></tr>'}</tbody></table></div>
      <details class="mais"><summary>Parâmetros</summary><form id="fdrepar" class="form-cert">
      <label>Pagamento ao fornecedor<select name="forma_pagamento"><option value="avista" ${p.forma_pagamento === 'avista' ? 'selected' : ''}>à vista</option><option value="cartao" ${p.forma_pagamento === 'cartao' ? 'selected' : ''}>cartão</option></select></label>
      <label>Acréscimo do cartão (%)<input name="acrescimo_cartao" value="${esc(p.acrescimo_cartao)}" inputmode="decimal"></label>
      <label>Frete estimado por venda ≥ R$ 79 (R$)<input name="frete_estimado" value="${esc(p.frete_estimado)}" inputmode="decimal"></label>
      <button class="btn">Salvar</button><div id="mdrepar"></div></form></details>
      <details class="mais"><summary>Lançar custo só na DRE (sem passar pelo caixa)</summary><small>Contas pagas ou a pagar vão no Financeiro e já entram aqui; não lance duas vezes.</small>
      <form id="fcusto" class="form-cert"><label>Data<input type="date" name="data" required value="${esc(r.mes)}-01"></label>
      <label>Categoria<select name="categoria">${Object.entries(CATS).map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join('')}</select></label>
      <label>Valor (R$)<input name="valor" required inputmode="decimal"></label><label>Descrição<input name="descricao" maxlength="200"></label><label>Referência<input name="referencia" maxlength="80" placeholder="nº da nota, pedido…"></label>
      <button class="btn primario">Lançar</button><div id="mcusto"></div></form></details></div></div>
    <div class="bloco"><h2>Do Financeiro neste mês</h2><div class="tabela"><table><thead><tr><th>Competência</th><th>Descrição</th><th>Categoria</th><th>Linha da DRE</th><th>Situação</th><th>Valor</th></tr></thead><tbody>
      ${fin.map((l) => `<tr><td>${esc(String(l.data).slice(0, 10).split('-').reverse().join('/'))}</td><td>${esc(l.descricao)}</td><td>${esc(l.categoria || 'sem categoria')}</td><td>${esc(LINHAS[l.linha] || l.linha)}</td><td>${esc(STL[l.status] || l.status)}</td><td class="num ${l.tipo === 'pagar' ? 'neg' : ''}">${brl(l.tipo === 'pagar' ? -l.valor : l.valor)}</td></tr>`).join('') || '<tr><td colspan="6" class="vazio">Nenhuma conta a pagar ou a receber com competência neste mês.</td></tr>'}
    </tbody></table></div><small>As vendas do ML e as notas de compra ficam de fora desta lista: as vendas já entram pela receita e pelas tarifas, e a compra de mercadoria entra pelo custo do que foi vendido.</small></div>
    ${r.lancamentos.length ? `<div class="bloco"><h2>Custos lançados só na DRE</h2><div class="tabela"><table><thead><tr><th>Data</th><th>Categoria</th><th>Descrição</th><th>Ref.</th><th>Valor</th><th></th></tr></thead><tbody>
      ${r.lancamentos.map((c) => `<tr><td>${esc(String(c.data).slice(0, 10))}</td><td>${esc(CATS[c.categoria] || c.categoria)}</td><td>${esc(c.descricao)}</td><td>${esc(c.referencia)}</td><td>${brl(c.valor)}</td><td><button class="btn" data-acao="apagar-custo" data-id="${esc(c.id)}">Apagar</button></td></tr>`).join('')}
    </tbody></table></div></div>` : ''}
    ${bal.empresas.map((e) => { const b = e.balanco; return `<div class="grade2"><div class="bloco"><h2>Balancete — ${esc(e.nome)} — ${esc(bal.mes)}</h2>
      <div class="tabela"><table class="sem-ordem"><thead><tr><th>Conta</th><th>Saldo inicial</th><th>Entradas</th><th>Saídas</th><th>Saldo final</th></tr></thead><tbody>
        ${e.contas.map((c) => `<tr><td>${esc(c.nome)}</td><td class="num">${brl(c.inicial)}</td><td class="num">${brl(c.entradas)}</td><td class="num neg">${brl(-c.saidas)}</td><td class="num ${c.final < 0 ? 'neg' : ''}">${brl(c.final)}</td></tr>`).join('') || '<tr><td colspan="5" class="vazio">Nenhuma conta cadastrada.</td></tr>'}
      </tbody></table></div>
      <div class="tabela"><table class="sem-ordem"><thead><tr><th>Categoria</th><th>Previsto no mês</th><th>Realizado no mês</th></tr></thead><tbody>
        ${e.categorias.map((c) => `<tr><td>${esc(c.categoria)}<br><small>${c.tipo === 'receber' ? 'receita' : 'despesa'}</small></td><td class="num ${c.tipo === 'pagar' ? 'neg' : ''}">${brl(c.tipo === 'pagar' ? -c.previsto : c.previsto)}</td><td class="num ${c.tipo === 'pagar' ? 'neg' : ''}">${brl(c.tipo === 'pagar' ? -c.realizado : c.realizado)}</td></tr>`).join('') || '<tr><td colspan="3" class="vazio">Sem lançamentos no mês.</td></tr>'}
      </tbody></table></div><small>Previsto = competência no mês; realizado = baixado no mês, inclusive as vendas do ML.</small></div>
      <div class="bloco"><h2>Balanço gerencial — ${esc(e.nome)} — hoje</h2><div class="tabela"><table class="dre sem-ordem"><tbody>
        <tr><td>Dinheiro nas contas</td><td class="num">${brl(b.disponivel)}</td></tr>
        <tr><td>A receber (em aberto)</td><td class="num">${brl(b.a_receber)}</td></tr>
        <tr><td>A receber retido (reclamação)</td><td class="num">${brl(b.retido)}</td></tr>
        <tr><td>Estoque pelo custo${b.estoque_sem_custo ? ` <small>(${n(b.estoque_sem_custo)} item(ns) sem custo)</small>` : ''}</td><td class="num">${brl(b.estoque)}</td></tr>
        <tr class="total"><td>(=) Ativo</td><td class="num">${brl(b.ativo)}</td></tr>
        <tr><td>(−) A pagar (em aberto)</td><td class="num neg">${brl(-b.a_pagar)}</td></tr>
        <tr class="total"><td>(=) Patrimônio</td><td class="num ${b.patrimonio < 0 ? 'neg' : ''}">${brl(b.patrimonio)}</td></tr>
      </tbody></table></div><small>Visão para acompanhar o negócio, montada com o que está no portal. Não substitui o balanço contábil oficial.</small></div></div>`; }).join('')}`;
  },
  async compras() {
    const r = await api('/api/dfe');
    window.__DFE = r;
    const agora = Date.now(), hora = (d) => new Date(d).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
    const MN = { ciencia: 'ciência', confirmacao: 'confirmada', desconhecimento: 'desconhecida', nao_realizada: 'não realizada' };
    const docs = r.docs || [];
    const k = { total: docs.length, sem: docs.filter((d) => !d.manifestacao && d.situacao !== 'cancelada').length, ciencia: docs.filter((d) => d.manifestacao === 'ciencia').length, lanc: docs.filter((d) => d.lancada).length };
    const empN = (id) => (r.empresas.find((e) => e.id === id) || {}).nome || '';
    return `<div><h1>Notas recebidas (compras)</h1><div class="sub-titulo">Notas fiscais emitidas contra o CNPJ das suas empresas, direto da SEFAZ Nacional com o certificado A1. A busca traz só o resumo; nada é enviado à SEFAZ sem o seu clique. Com a ciência, o XML completo é baixado e a nota pode ser lançada no estoque ou devolvida ao fornecedor.</div></div>
    <div class="grade">
      <div class="kpi"><span>Notas recebidas</span><strong>${n(k.total)}</strong><small>últimos 90 dias na SEFAZ</small></div>
      <div class="kpi"><span>Sem manifestação</span><strong>${n(k.sem)}</strong><small>só o resumo</small></div>
      <div class="kpi"><span>Com ciência</span><strong>${n(k.ciencia)}</strong><small>falta a resposta final</small></div>
      <div class="kpi"><span>Lançadas no estoque</span><strong>${n(k.lanc)}</strong><small>entrada pela nota</small></div>
    </div>
    ${r.empresas.map((e) => { const prox = e.prox_consulta ? new Date(e.prox_consulta).getTime() : 0, livre = !prox || prox <= agora;
      return `<div class="bloco"><h2>${esc(e.nome || 'Empresa')} <small>${esc(e.cnpj || '')}</small></h2>
      <p>${e.consultado_em ? `Última busca: ${hora(e.consultado_em)}${e.ultimo_motivo ? ' · ' + esc(e.ultimo_motivo) : ''}` : 'Ainda não buscou.'}${r.automatica ? ` · busca automática a cada ${r.intervalo} h` : ' · busca automática desligada no Admin'}</p>
      ${!e.certificado ? '<div class="aviso">Envie o certificado A1 desta empresa para buscar as notas.</div>' : e.pode ? `<button class="btn primario" style="width:auto" data-acao="dfe-buscar" data-emp="${e.id}" ${livre ? '' : 'disabled'}>Buscar notas emitidas para mim</button> ${livre ? '' : `<small>liberado às ${hora(e.prox_consulta)} (regra da SEFAZ: sem nota nova, só depois de 1 hora)</small>`}<div id="mdfe-${e.id}"></div>` : ''}</div>`; }).join('') || '<div class="aviso">Nenhuma empresa com CNPJ ligada às suas lojas.</div>'}
    <div class="bloco"><h2>Notas</h2>
      <div class="filtros-linha"><label class="largo">Buscar <input id="dfe-busca" placeholder="fornecedor, CNPJ, chave"></label>
        <label>Manifestação <select id="dfe-man"><option value="">todas</option><option value="-">sem manifestação</option>${Object.entries(MN).map(([v, t]) => `<option value="${v}">${t}</option>`).join('')}</select></label>
        <label>Estoque <select id="dfe-lanc"><option value="">todas</option><option value="nao">não lançadas</option><option value="sim">lançadas</option></select></label></div>
      <div class="tabela"><table id="tab-dfe"><thead><tr><th>Emissão</th><th>Fornecedor</th><th>Valor</th><th>Situação</th><th>Manifestação</th><th></th></tr></thead><tbody>
      ${docs.map((d) => `<tr data-busca="${esc([d.emit_nome, d.emit_doc, d.chave].join(' ').toLowerCase())}" data-man="${esc(d.manifestacao || '-')}" data-lanc="${d.lancada ? 'sim' : 'nao'}">
        <td data-v="${esc(d.emissao || '')}">${d.emissao ? dt(d.emissao) : '—'}${r.empresas.length > 1 ? `<br><small>${esc(empN(d.empresa))}</small>` : ''}</td>
        <td>${esc(d.emit_nome || '')}<br><small>${esc(d.emit_doc || '')} · …${esc(d.chave.slice(-12))}</small></td><td data-v="${d.valor ?? ''}">${brl(d.valor || 0)}</td>
        <td><span class="pill ${d.situacao === 'autorizada' ? 'ok' : 'erro'}">${esc(d.situacao || '')}</span>${d.tipo_nf === 'entrada' ? '<br><small>nota de entrada do emitente</small>' : ''}</td>
        <td>${d.manifestacao ? `<span class="pill ${d.manifestacao === 'ciencia' ? 'alerta' : 'ok'}">${MN[d.manifestacao]}</span><br><small>${dt(d.manifestado_em)}</small>` : '<small>sem manifestação</small>'}${d.lancada ? '<br><span class="pill ok">no estoque</span>' : ''}${d.devolucoes ? `<br><small>${d.devolucoes} devolução(ões)</small>` : ''}</td>
        <td class="acoes">${d.situacao === 'cancelada' ? '' : !d.manifestacao ? `<button class="btn" data-acao="dfe-man" data-tipo="ciencia" data-id="${d.id}">Dar ciência e baixar XML</button>` : ''}
          ${d.tem_xml ? `<button class="btn" data-acao="dfe-xml" data-id="${d.id}">XML</button> ${d.lancada ? '' : `<button class="btn primario" data-acao="dfe-lancar" data-id="${d.id}">Lançar no estoque</button>`} <button class="btn" data-acao="dfe-devolver" data-chave="${esc(d.chave)}">Devolver</button>` : d.manifestacao ? `<button class="btn" data-acao="dfe-baixar" data-id="${d.id}">Baixar XML</button>` : ''}
          ${d.situacao !== 'cancelada' && (!d.manifestacao || d.manifestacao === 'ciencia') ? `<details class="mais"><summary>Outras respostas</summary>
            <button class="btn" data-acao="dfe-man" data-tipo="confirmacao" data-id="${d.id}">Confirmar operação</button>
            <button class="btn" data-acao="dfe-man" data-tipo="nao_realizada" data-id="${d.id}">Operação não realizada</button>
            <button class="btn" data-acao="dfe-man" data-tipo="desconhecimento" data-id="${d.id}">Desconhecer</button></details>` : ''}</td></tr>`).join('') || '<tr><td colspan="6" class="vazio">Nenhuma nota ainda. Clique em "Buscar notas emitidas para mim".</td></tr>'}
      </tbody></table></div></div>`;
  },
  async financeiro() {
    const r = await api('/api/financeiro');
    window.__FIN = r;
    const emps = r.empresas || [], contas = r.contas || [], cats = r.categorias || [];
    // a empresa segue a loja (ou empresa) escolhida no topo; mudar o topo refaz o filtro
    const topo = lojaSel(), empTopo = topo.startsWith('e:') ? topo.slice(2) : ((EU?.lojas || []).find((l) => l.id === topo)?.empresa || '');
    if ((window.__FINF || {}).topo !== topo) window.__FINF = { ...(window.__FINF || {}), topo, emp: emps.some((e) => e.id === empTopo) ? empTopo : '' };
    const f = { emp: '', aba: 'receber', st: 'aberto', per: '90', busca: '', cat: '', ...(window.__FINF || {}) };
    const nomeEmp = (id) => (emps.find((e) => e.id === id) || {}).nome || '';
    const nomeConta = (id) => { const c = contas.find((x) => x.id === id); return c ? c.nome + (emps.length > 1 ? ' · ' + nomeEmp(c.empresa) : '') : '—'; };
    const nomeCat = (id) => (cats.find((c) => c.id === id) || {}).nome || '';
    const hoje = new Date().toISOString().slice(0, 10), d = (n) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);
    const daEmp = (l) => !f.emp || l.empresa === f.emp || (l.conta_destino && (contas.find((c) => c.id === l.conta_destino) || {}).empresa === f.emp);
    const L = (r.lancamentos || []).filter(daEmp), C = contas.filter((c) => !f.emp || c.empresa === f.emp);
    const soma = (a, k = 'valor') => a.reduce((s, x) => s + Number(x[k] || 0), 0);
    const abertos = (t) => L.filter((l) => l.tipo === t && ['aberto', 'retido'].includes(l.status));
    const k = { saldo: soma(C.filter((c) => c.ativo), 'saldo'), rec30: soma(abertos('receber').filter((l) => l.vencimento <= d(30))), pag30: soma(abertos('pagar').filter((l) => l.vencimento <= d(30))),
      venc: abertos('pagar').filter((l) => l.vencimento < hoje), retido: soma(L.filter((l) => l.status === 'retido')) };
    // fluxo de caixa: próximas 8 semanas (previsto) a partir do saldo atual
    let saldo = k.saldo; const sem = [];
    for (let i = 0; i < 8; i++) { const de = i === 0 ? '0000-01-01' : d(i * 7), ate = d(i * 7 + 6);
      const ent = soma(abertos('receber').filter((l) => l.vencimento >= de && l.vencimento <= ate)), sai = soma(abertos('pagar').filter((l) => l.vencimento >= de && l.vencimento <= ate)); saldo += ent - sai;
      sem.push({ rot: i === 0 ? 'até ' + dt(ate).slice(0, 5) + ' (inclui vencidos)' : dt(de).slice(0, 5) + ' a ' + dt(ate).slice(0, 5), ent, sai, saldo }); }
    const desde = f.per === 'tudo' ? '0000' : d(-Number(f.per)), ate = f.per === 'tudo' ? '9999' : d(Number(f.per)), b = f.busca.toLowerCase();
    const lista = L.filter((l) => (f.aba === 'todos' || l.tipo === f.aba) && (!f.st || (f.st === 'vencido' ? ['aberto', 'retido'].includes(l.status) && l.vencimento < hoje : l.status === f.st))
      && l.vencimento >= desde && l.vencimento <= ate && (!f.cat || l.categoria === f.cat) && (!b || [l.descricao, l.pessoa, l.documento, l.origem_ref].join(' ').toLowerCase().includes(b)));
    const ST = { aberto: ['em aberto', 'alerta'], pago: ['pago / recebido', 'ok'], retido: ['retido (reclamação)', 'erro'], cancelado: ['cancelado', ''] };
    const ORIG = { manual: 'manual', ml_venda: 'venda ML', nfe_compra: 'nota de compra', extrato: 'extrato' };
    const opt = (a, sel) => a.map(([v, t]) => `<option value="${esc(v)}" ${String(v) === String(sel) ? 'selected' : ''}>${esc(t)}</option>`).join('');
    const empOpts = opt(emps.filter((e) => e.pode).map((e) => [e.id, e.nome]));
    const contaOpts = (vazio = true) => (vazio ? '<option value="">— sem conta —</option>' : '') + opt(contas.filter((c) => c.ativo).map((c) => [c.id, nomeConta(c.id)]));
    const catOpts = (tipo) => '<option value="">— sem categoria —</option>' + opt(cats.filter((c) => c.ativo && (!tipo || c.tipo === tipo)).map((c) => [c.id, c.nome]));
    return `<div><h1>Financeiro</h1><div class="sub-titulo">Contas a pagar e a receber, contas (Mercado Pago, bancos, caixa), transferências entre contas e empresas, conciliação com o extrato e fluxo de caixa. As vendas do Mercado Livre entram sozinhas no "a receber" e as notas de compra no "a pagar"; tudo pode ser alterado ou excluído, com histórico.</div></div>
    <div class="bloco filtros"><label>Empresa <select id="fin-emp"><option value="">todas (${emps.length})</option>${opt(emps.map((e) => [e.id, e.nome]), f.emp)}</select></label></div>
    <div class="grade">
      <div class="kpi"><span>Saldo nas contas</span><strong>${brl(k.saldo)}</strong><small>${C.length} conta(s)</small></div>
      <div class="kpi"><span>A receber (30 dias)</span><strong>${brl(k.rec30)}</strong><small>${brl(k.retido)} retido em reclamação</small></div>
      <div class="kpi"><span>A pagar (30 dias)</span><strong>${brl(k.pag30)}</strong><small>${k.venc.length ? `<b>${k.venc.length} vencida(s): ${brl(soma(k.venc))}</b>` : 'nada vencido'}</small></div>
      <div class="kpi"><span>Saldo previsto em 8 semanas</span><strong>${brl(sem[7].saldo)}</strong><small>${sem.some((s) => s.saldo < 0) ? '<b>fica negativo no período</b>' : 'sem saldo negativo'}</small></div>
    </div>
    <div class="grade2"><div class="bloco"><h2>Fluxo de caixa (previsto)</h2><div class="tabela"><table class="sem-ordem"><thead><tr><th>Semana</th><th>Entradas</th><th>Saídas</th><th>Saldo</th></tr></thead><tbody>
      ${sem.map((s) => `<tr><td>${esc(s.rot)}</td><td>${brl(s.ent)}</td><td>${brl(s.sai)}</td><td class="${s.saldo < 0 ? 'neg' : ''}">${brl(s.saldo)}</td></tr>`).join('')}</tbody></table></div></div>
      <div class="bloco"><h2>Contas</h2><div class="tabela"><table class="sem-ordem"><thead><tr><th>Conta</th><th>Saldo</th><th>Extrato</th><th></th></tr></thead><tbody>
      ${C.map((c) => `<tr><td>${esc(c.nome)}<br><small>${esc({ mercadopago: 'Mercado Pago', banco: 'banco', caixa: 'caixa', cartao: 'cartão' }[c.tipo] || c.tipo)}${emps.length > 1 ? ' · ' + esc(nomeEmp(c.empresa)) : ''}${c.ativo ? '' : ' · inativa'}</small></td><td class="${c.saldo < 0 ? 'neg' : ''}">${brl(c.saldo)}</td>
        <td>${c.extrato_ate ? `até ${dt(c.extrato_ate).slice(0, 10)}` : '—'}${c.extrato_pendente ? `<br><span class="pill alerta">${c.extrato_pendente} a conciliar</span>` : ''}</td>
        <td class="acoes"><button class="btn" data-acao="fin-extrato" data-id="${c.id}">Conciliar</button> <button class="btn" data-acao="fin-conta-editar" data-j="${esc(JSON.stringify(c))}">Editar</button></td></tr>`).join('') || '<tr><td colspan="4" class="vazio">Nenhuma conta. Crie a do Mercado Pago e as dos bancos.</td></tr>'}
      <tr><td><b>Total</b></td><td><b>${brl(k.saldo)}</b></td><td></td><td></td></tr></tbody></table></div>
      ${emps.some((e) => e.pode) ? `<details class="mais"><summary>Nova conta</summary><form id="fconta" class="form-cert"><input type="hidden" name="id"><label>Empresa<select name="empresa">${empOpts}</select></label><label>Nome<input name="nome" required placeholder="Ex.: Mercado Pago, Itaú, Caixa da loja"></label>
        <label>Tipo<select name="tipo">${opt([['mercadopago', 'Mercado Pago'], ['banco', 'Banco'], ['caixa', 'Caixa (dinheiro)'], ['cartao', 'Cartão']])}</select></label><label>Saldo em<input name="saldo_inicial_em" type="date" value="${hoje}"></label><label>Saldo nesse dia (R$)<input name="saldo_inicial" inputmode="decimal" value="0"></label>
        <button class="btn primario">Salvar conta</button><div id="mconta"></div></form></details>` : ''}</div></div>
    <div id="fin-conc"></div>
    ${emps.some((e) => e.pode) ? `<div class="bloco"><h2 id="fin-form-tit">Novo lançamento</h2><form id="flanc" class="form-cert"><input type="hidden" name="id">
      <label>Tipo<select name="tipo" id="fin-tipo">${opt([['pagar', 'A pagar (despesa)'], ['receber', 'A receber (receita)'], ['transferencia', 'Transferência entre contas']])}</select></label>
      <label>Empresa<select name="empresa">${empOpts}</select></label><label class="largo">Descrição<input name="descricao" required maxlength="200" placeholder="Ex.: Conta de luz, Embalagens, Transferência"></label>
      <label>Valor (R$)<input name="valor" inputmode="decimal" required></label><label>Vencimento / data<input name="vencimento" type="date" required value="${hoje}"></label>
      <label data-fin="pagar receber">Categoria<select name="categoria">${catOpts()}</select></label>
      <label>Conta${'<span data-fin="transferencia"> de origem</span>'}<select name="conta">${contaOpts()}</select></label>
      <label data-fin="transferencia">Conta de destino (qualquer empresa)<select name="conta_destino">${contaOpts(false)}</select></label>
      <label data-fin="pagar receber">Fornecedor / cliente<input name="pessoa" maxlength="120"></label><label data-fin="pagar receber">Documento<input name="documento" maxlength="80" placeholder="NF, boleto…"></label>
      <label data-fin="pagar receber novo">Repetir<select name="repetir">${opt([[1, 'não repete'], ...[2, 3, 6, 12, 24].map((x) => [x, x + ' vezes'])])}</select></label>
      <label data-fin="pagar receber novo">Frequência<select name="frequencia">${opt([['mensal', 'mensal'], ['semanal', 'semanal'], ['anual', 'anual']])}</select></label>
      <label data-fin="pagar receber novo"><input type="checkbox" name="pago"> Já pago / recebido</label>
      <label class="largo">Link do boleto ou comprovante<input name="anexo_url" maxlength="500" placeholder="https://…"></label><label class="largo">Observação<input name="obs" maxlength="500"></label>
      <button class="btn primario">Salvar</button> <button class="btn" type="button" data-acao="fin-cancelar-edicao" hidden>Cancelar edição</button><div id="mlanc"></div></form></div>` : ''}
    <div class="bloco"><div class="fin-abas">${[['receber', 'A receber'], ['pagar', 'A pagar'], ['transferencia', 'Transferências'], ['todos', 'Todos']].map(([v, t]) => `<button class="btn fin-aba ${f.aba === v ? 'ativa' : ''}" data-acao="fin-aba" data-v="${v}">${t}</button>`).join('')}</div>
      <div class="filtros-linha"><label class="largo">Buscar <input id="fin-busca" value="${esc(f.busca)}" placeholder="descrição, fornecedor, pedido…"></label>
        <label>Situação <select id="fin-st">${opt([['', 'todas'], ['aberto', 'em aberto'], ['vencido', 'vencidas'], ['retido', 'retidas'], ['pago', 'pagas / recebidas'], ['cancelado', 'canceladas']], f.st)}</select></label>
        <label>Período <select id="fin-per">${opt([['30', '± 30 dias'], ['90', '± 90 dias'], ['365', '± 1 ano'], ['tudo', 'tudo']], f.per)}</select></label>
        <label>Categoria <select id="fin-cat"><option value="">todas</option>${opt(cats.map((c) => [c.id, c.nome]), f.cat)}</select></label></div>
      <p><small>${lista.length} lançamento(s) · total ${brl(soma(lista))}</small></p>
      <div class="tabela"><table id="tab-fin"><thead><tr><th>Data</th><th>Descrição</th><th>Categoria</th><th>Valor</th><th>Situação</th><th>Conta</th><th>Origem</th><th></th></tr></thead><tbody>
      ${lista.slice(0, 800).map((l) => { const venc = ['aberto', 'retido'].includes(l.status) && l.vencimento < hoje; const dtl = l.detalhe || {};
        return `<tr class="${l.status === 'cancelado' ? 'cancelado' : ''}"><td data-v="${esc(l.vencimento)}">${dt(l.vencimento).slice(0, 10)}${venc ? '<br><span class="pill erro">vencido</span>' : ''}${dtl.liberacao_estimada && l.status !== 'pago' ? '<br><small>liberação estimada</small>' : ''}</td>
        <td>${esc(l.descricao)}${l.pessoa ? `<br><small>${esc(l.pessoa)}</small>` : ''}${emps.length > 1 ? `<br><small>${esc(nomeEmp(l.empresa))}</small>` : ''}${l.tipo === 'transferencia' ? `<br><small>${esc(nomeConta(l.conta))} → ${esc(nomeConta(l.conta_destino))}</small>` : ''}</td>
        <td><small>${esc(nomeCat(l.categoria))}</small></td>
        <td data-v="${l.valor}" class="${l.tipo === 'pagar' ? 'neg' : ''}">${l.tipo === 'pagar' ? '−' : ''}${brl(l.valor)}${dtl.bruto ? `<br><small>bruto ${brl(dtl.bruto)} · tarifa ${brl(dtl.tarifa)} · frete ${brl(dtl.frete)}${dtl.reembolsado ? ' · reembolso ' + brl(dtl.reembolsado) : ''}</small>` : ''}</td>
        <td><span class="pill ${(ST[l.status] || [])[1] || ''}">${esc((ST[l.status] || [l.status])[0])}</span>${l.pago_em ? `<br><small>${dt(l.pago_em).slice(0, 10)}${dtl.baixa_automatica ? ' · automática' : ''}</small>` : ''}</td>
        <td><small>${esc(l.conta ? nomeConta(l.conta) : '—')}</small></td><td><small>${esc(ORIG[l.origem] || l.origem)}${l.parcelas ? ` · ${l.parcela}/${l.parcelas}` : ''}${l.editado_manual && l.origem !== 'manual' ? ' · editado' : ''}</small></td>
        <td class="acoes">${['aberto', 'retido'].includes(l.status) ? `<button class="btn" data-acao="fin-baixar" data-id="${l.id}">${l.tipo === 'receber' ? 'Receber' : 'Pagar'}</button>` : ''}${l.status === 'pago' && l.tipo !== 'transferencia' ? `<button class="btn" data-acao="fin-acao" data-a="estornar" data-id="${l.id}">Estornar</button>` : ''}
          <details class="mais"><summary>Mais</summary><button class="btn" data-acao="fin-editar" data-id="${l.id}">Editar</button> <button class="btn" data-acao="fin-acao" data-a="excluir" data-id="${l.id}" data-grupo="${l.grupo ? 1 : ''}">Excluir</button> <button class="btn" data-acao="fin-hist" data-id="${l.id}">Histórico</button>${l.anexo_url ? ` <a class="btn" href="${esc(l.anexo_url)}" target="_blank" rel="noopener">Anexo</a>` : ''}</details></td></tr>
        <tr class="fin-hist" id="fin-hist-${l.id}" hidden><td colspan="8"></td></tr>`; }).join('') || '<tr><td colspan="8" class="vazio">Nada neste filtro.</td></tr>'}
      </tbody></table></div>${lista.length > 800 ? '<small>Mostrando 800; use os filtros.</small>' : ''}</div>
    <div class="bloco"><details class="mais"><summary>Categorias (${cats.length})</summary><div class="tabela"><table class="sem-ordem"><tbody>${cats.map((c) => `<tr><td>${esc(c.nome)}</td><td>${c.tipo}</td><td><small>${esc(c.linha_dre || '')}${c.empresa ? '' : ' · padrão'}</small></td></tr>`).join('')}</tbody></table></div>
      ${emps.some((e) => e.pode) ? `<form id="fcat" class="form-cert"><label>Empresa<select name="empresa">${empOpts}</select></label><label>Nova categoria<input name="nome" required maxlength="80"></label><label>Tipo<select name="tipo">${opt([['despesa', 'despesa'], ['receita', 'receita']])}</select></label>
        <label>Linha da DRE<select name="linha_dre">${opt([['despesa_fixa', 'despesa fixa'], ['outras_despesas', 'outras despesas'], ['marketing', 'marketing'], ['embalagem', 'embalagem'], ['frete_venda', 'frete de venda'], ['frete_compra', 'frete de compra'], ['cmv', 'compra de mercadoria'], ['impostos', 'impostos'], ['retiradas', 'retiradas'], ['outras_receitas', 'outras receitas']])}</select></label><button class="btn">Criar</button><div id="mcat"></div></form>` : ''}</details></div>`;
  },
  async notas() {
    const [l, cfgN, inut, compras, pendML] = await Promise.all([api('/api/nfe/painel'), api('/api/nfe/config'), api('/api/nfe/inutilizacoes'), api('/api/nfe/compras').catch(() => []), api('/api/nfe/pendentes-ml').catch(() => [])]);
    window.__NFCFG = cfgN; window.__NFL = l;
    const emps = cfgN.empresas || [];
    const tipoN = { venda: 'venda', devolucao: 'devolução de venda', devolucao_fornecedor: 'devolução ao fornecedor', avulsa: 'avulsa', teste: 'teste' };
    const stPill = { autorizada: 'ok', rejeitada: 'erro', cancelada: 'alerta', erro: 'erro', enviando: 'alerta' };
    const mes = new Date().toISOString().slice(0, 7);
    const aut = l.filter((x) => x.status === 'autorizada');
    const k = { aut: aut.length, rej: l.filter((x) => x.status === 'rejeitada' || x.status === 'erro').length, canc: l.filter((x) => x.status === 'cancelada').length,
      valorMes: aut.filter((x) => String(x.criado_em).slice(0, 7) === mes && x.ambiente == 1).reduce((s, x) => s + Number(x.total || 0), 0), homolog: l.filter((x) => x.ambiente == 2).length };
    const opt = (a, sel) => a.map(([v, t]) => `<option value="${esc(v)}" ${String(v) === String(sel) ? 'selected' : ''}>${esc(t)}</option>`).join('');
    const empOpts = opt(emps.map((e) => [e.id, `${e.nome}${e.cnpj ? ' · ' + e.cnpj : ''} · ${(cfgN.regimes.find((r) => r.id === e.regime) || {}).nome || ''}`]));
    const podeEmitir = emps.some((e) => e.pode_emitir);
    return `<div><h1>Notas fiscais</h1><div class="sub-titulo">Emissão direto na SEFAZ-SP pelo portal, com o certificado de cada empresa: venda (a partir do pedido do Mercado Livre), devolução (a partir da nota de venda) e avulsa. Séries, cancelamento e inutilização ficam aqui também.</div></div>
    ${cfgN.producao ? '<div class="aviso">Produção liberada no Admin: notas em "Produção" têm valor fiscal.</div>' : '<div class="aviso ok-aviso">Produção travada no Admin: toda nota sai em <b>homologação</b> (teste, sem valor fiscal).</div>'}
    <div class="grade">
      <div class="kpi"><span>Autorizadas</span><strong>${n(k.aut)}</strong><small>${n(k.homolog)} em homologação</small></div>
      <div class="kpi"><span>Rejeitadas / erro</span><strong>${n(k.rej)}</strong><small>veja o motivo na lista</small></div>
      <div class="kpi"><span>Canceladas</span><strong>${n(k.canc)}</strong><small>evento de cancelamento</small></div>
      <div class="kpi"><span>Valor em produção (mês)</span><strong>${brl(k.valorMes)}</strong><small>notas autorizadas</small></div>
    </div>
    ${podeEmitir ? `<div class="bloco" id="bemitir"><h2>Emitir nota</h2>
      <form id="fnota" class="form-nota" autocomplete="off" data-amb="${cfgN.producao ? 1 : 2}" data-series="${esc(JSON.stringify((cfgN.series || []).filter((x) => x.ativa).map((x) => ({ empresa: x.empresa, ambiente: x.ambiente, serie: x.serie, uso: x.uso }))))}">
        <div class="filtros-linha">
          <label>Tipo<select name="tipo" id="nf-tipo">${opt([['venda', 'Venda (pedido do Mercado Livre)'], ['devolucao', 'Devolução de venda (entrada)'], ['devolucao_fornecedor', 'Devolução ao fornecedor (saída)'], ['avulsa', 'Avulsa (preencher tudo)']].filter(([v]) => cfgN.tipos[v]))}</select></label>
          <label class="largo">Empresa emitente<select name="empresa">${empOpts}</select></label>
          <label>Ambiente<span class="pill ${cfgN.producao ? 'ok' : 'erro'}" title="Definido pelo Admin (NF-e em produção)">${cfgN.producao ? 'Produção (vale de verdade)' : 'Homologação (teste)'}</span></label>
          <label>Série<input name="serie" inputmode="numeric" size="4" placeholder="auto"></label>
        </div>
        <div class="filtros-linha" data-nf="venda"><label>Pedido do Mercado Livre<input name="pedido" inputmode="numeric" placeholder="nº do pedido"></label><button class="btn" type="button" data-acao="nf-pedido">Buscar pedido</button><input type="hidden" name="loja"><span id="nf-pedinfo"></span></div>
        <div class="filtros-linha" data-nf="devolucao_fornecedor"><label class="largo">Nota de compra já lançada<select id="nf-compra"><option value="">— escolha —</option>${(Array.isArray(compras) ? compras : []).map((c) => `<option value="${esc(c.chave)}">${esc(c.resumo?.fornecedor || '')} · NF ${esc(c.resumo?.numero || '')} · ${esc(c.resumo?.emissao || '')} · ${brl(c.resumo?.total || 0)}${c.devolucoes ? ` · ${c.devolucoes} devolução(ões)` : ''}</option>`).join('')}</select></label>
          <label>ou o XML da compra<input type="file" id="nf-compra-xml" accept=".xml,text/xml"></label><button class="btn" type="button" data-acao="nf-compra">Abrir nota de compra</button><label>IE do fornecedor<input name="ie_fornecedor" inputmode="numeric" placeholder="se a nota de compra não trouxer"></label><button class="btn" type="button" data-acao="nf-buscar-ie">Buscar IE na SEFAZ</button><input type="hidden" name="compra_chave"><span id="nf-compinfo"></span></div>
        <div class="filtros-linha" data-nf="devolucao avulsa"><label class="largo">Chave da nota de referência<input name="ref_chave" inputmode="numeric" maxlength="44" placeholder="44 números (na devolução, a nota de venda)"></label></div>
        <div class="filtros-linha" data-nf="avulsa"><label class="largo">Natureza da operação<input name="natOp" maxlength="60" placeholder="VENDA DE MERCADORIA"></label>
          <label>Entrada/saída<select name="tpNF"><option value="1">Saída</option><option value="0">Entrada</option></select></label><label>Finalidade<select name="finNFe"><option value="1">Normal</option><option value="4">Devolução</option></select></label></div>
        <h3>Destinatário</h3>
        <div class="grade-form">
          <label>CPF ou CNPJ<input name="d_doc" inputmode="numeric" required></label><label class="largo">Nome / razão social<input name="d_xNome" maxlength="60" required></label>
          <label>Inscrição estadual<input name="d_ie" inputmode="numeric" placeholder="só se contribuinte"></label><label>E-mail<input name="d_email" type="email" maxlength="60"></label>
          <label>CEP<input name="d_CEP" inputmode="numeric" required></label><label class="largo">Rua<input name="d_xLgr" maxlength="60" required></label><label>Número<input name="d_nro" maxlength="60" required></label>
          <label>Complemento<input name="d_xCpl" maxlength="60"></label><label>Bairro<input name="d_xBairro" maxlength="60" required></label><label>Cidade<input name="d_xMun" maxlength="60" required></label>
          <label>UF<input name="d_UF" maxlength="2" required></label><label>Cód. IBGE do município<input name="d_cMun" inputmode="numeric" maxlength="7" required></label>
        </div>
        <h3>Itens</h3>
        <div class="tabela"><table class="sem-ordem" id="nf-itens"><thead><tr><th>SKU</th><th>Código</th><th>Descrição</th><th>NCM</th><th>CFOP</th><th>Origem</th><th>Qtd</th><th>Valor unit.</th><th>Total</th><th></th></tr></thead><tbody></tbody></table></div>
        <button class="btn" type="button" data-acao="nf-item-mais">+ Item</button>
        <div class="filtros-linha"><label data-nf="venda devolucao avulsa">Frete (R$)<input name="frete" inputmode="decimal" value="0"></label><label data-nf="venda devolucao avulsa">Desconto (R$)<input name="desconto" inputmode="decimal" value="0"></label>
          <label class="largo">Informações complementares<input name="infCpl" maxlength="500"></label><label><input type="checkbox" name="mexer_estoque" checked> Mexer no estoque (só em produção)</label></div>
        <p id="nf-total"></p>
        <button class="btn primario" type="submit">Conferir e emitir</button><div id="mnota"></div>
      </form></div>` : ''}
    ${(pendML || []).length ? `<div class="bloco"><h2>Notas que ainda não chegaram ao Mercado Livre</h2>
      <div class="sub-titulo">Nota autorizada na SEFAZ cujo XML ainda não entrou no Mercado Livre. Envio por coleta (drop off, Places, Coletas) só aceita quando o ML pede a nota, e até lá a linha fica na situação do envio. O reenvio manda o XML que já existe — nunca emite nota nova. Nota que você anexou à mão no painel do ML continua aparecendo aqui, porque o portal não fica sabendo; nesse caso o reenvio volta como chave já usada.</div>
      <div class="tabela"><table class="sem-ordem"><thead><tr><th>Série/Nº</th><th>Pedido</th><th>Valor</th><th>Envio</th><th>Situação do envio</th><th>Última tentativa</th><th></th></tr></thead><tbody>
      ${pendML.map((x) => `<tr><td>${esc(x.serie)}/${esc(x.numero)}<br><small>${dt(x.criado_em)}</small></td><td><small>${esc(x.pedido_id)}</small></td><td>${brl(x.total)}</td>
        <td>${esc(x.modo || 'sem envio do ML')}</td>
        <td>${x.envio_substatus === 'invoice_pending' ? '<span class="pill alerta">o ML está pedindo a nota</span>' : esc([x.envio_status, x.envio_substatus].filter(Boolean).join(' / ') || '—')}</td>
        <td>${x.job_status ? `<span class="pill ${x.job_status === 'erro' ? 'erro' : 'alerta'}">${esc(x.job_status)}${x.http_status ? ' ' + x.http_status : ''}</span>${x.job_resposta ? `<br><small>${esc(String(x.job_resposta).slice(0, 120))}</small>` : ''}` : '<small>nunca tentou</small>'}</td>
        <td><button class="btn" data-acao="nf-reenviar-ml" data-id="${esc(x.id)}">Reenviar ao Mercado Livre</button></td></tr>`).join('')}
      </tbody></table></div><div id="mpendml"></div></div>` : ''}
    <div class="bloco"><h2>Notas</h2>
      <div class="filtros-linha"><label class="largo">Buscar <input id="nf-busca" placeholder="número, chave, destinatário, pedido"></label>
        <label>Situação <select id="nf-st">${opt([['', 'todas'], ['autorizada', 'autorizadas'], ['rejeitada', 'rejeitadas'], ['erro', 'erro/sem resposta'], ['cancelada', 'canceladas'], ['enviando', 'enviando']])}</select></label>
        <label>Tipo <select id="nf-tp">${opt([['', 'todos'], ...Object.entries(tipoN)])}</select></label>
        <label>Ambiente <select id="nf-amb">${opt([['', 'todos'], ['1', 'produção'], ['2', 'homologação']])}</select></label>
        ${emps.length > 1 ? `<label>Empresa <select id="nf-emp">${opt([['', 'todas'], ...emps.map((e) => [e.id, e.nome])])}</select></label>` : ''}</div>
      <div class="tabela"><table id="tab-nf"><thead><tr><th>Emitida</th><th>Tipo</th><th>Série/Nº</th><th>Destinatário</th><th>Valor</th><th>Situação</th><th>Pedido / referência</th><th>Ambiente</th><th></th></tr></thead><tbody>
      ${l.map((x) => `<tr data-busca="${esc([x.numero, x.chave, x.dest_nome, x.dest_doc, x.pedido_id, x.empresa_nome].join(' ').toLowerCase())}" data-st="${esc(x.status)}" data-tp="${esc(x.tipo)}" data-amb="${x.ambiente}" data-emp="${esc(x.empresa)}">
        <td data-v="${esc(x.criado_em)}">${dt(x.criado_em)}${emps.length > 1 ? `<br><small>${esc(x.empresa_nome)}</small>` : ''}</td><td>${esc(tipoN[x.tipo] || x.tipo)}</td><td data-v="${x.numero}">${x.serie}/${x.numero}</td>
        <td>${esc(x.dest_nome || '')}${x.dest_doc ? `<br><small>${esc(x.dest_doc)}</small>` : ''}</td><td data-v="${x.total ?? ''}">${x.total != null ? brl(x.total) : '—'}</td>
        <td><span class="pill ${stPill[x.status] || ''}">${esc(x.status)}</span>${x.status !== 'autorizada' ? `<br><small>${esc(x.cstat || '')} ${esc(x.xmotivo || x.motivo_canc || '')}</small>` : ''}${x.devolucoes ? `<br><small>${x.devolucoes} devolução(ões)</small>` : ''}</td>
        <td>${x.pedido_id ? 'pedido ' + esc(x.pedido_id) : ''}${x.ref_chave ? `<br><small title="${esc(x.ref_chave)}">ref. …${esc(x.ref_chave.slice(-12))}</small>` : ''}</td><td>${x.ambiente == 1 ? 'produção' : 'homologação'}</td>
        <td class="acoes">${['autorizada', 'cancelada'].includes(x.status) ? `<a class="btn" href="#danfe-${x.id}">DANFE</a> <button class="btn" data-acao="xml" data-id="${x.id}">XML</button>` : ''}
          ${x.status === 'autorizada' && x.tipo === 'venda' && cfgN.tipos.devolucao ? ` <button class="btn" data-acao="nf-devolver" data-id="${x.id}">Devolver</button>` : ''}
          ${x.status === 'autorizada' && x.tipo !== 'teste' ? ` <button class="btn" data-acao="nf-cancelar" data-id="${x.id}" data-n="${x.serie}/${x.numero}">Cancelar</button>` : ''}
          ${x.status === 'erro' || x.status === 'enviando' ? ` <button class="btn" data-acao="nf-consultar" data-id="${x.id}" data-n="${x.serie}/${x.numero}">Consultar na SEFAZ</button>` : ''}</td></tr>`).join('') || '<tr><td colspan="9" class="vazio">Nenhuma nota ainda.</td></tr>'}
      </tbody></table></div></div>
    <div class="grade2">
      <div class="bloco"><h2>Séries</h2><div class="sub-titulo">Cada empresa informa as séries que usa e a última nota emitida em cada uma. Quem já emite em outro sistema pode <b>continuar a mesma série</b> (parando de emitir nela no sistema antigo) ou <b>abrir uma série nova só para o portal</b>, que evita número repetido. Empresa sem série cadastrada começa na série 1, nota 1. Séries de 890 a 999 são reservadas à SEFAZ.</div>
        <div class="tabela"><table class="sem-ordem"><thead><tr><th>Empresa</th><th>Ambiente</th><th>Série</th><th>Última nota</th><th>Uso</th><th>Origem</th><th>Ativa</th></tr></thead><tbody>
        ${(cfgN.series || []).map((s) => `<tr><td>${esc((emps.find((e) => e.id === s.empresa) || {}).nome || s.empresa)}</td><td>${s.ambiente == 1 ? 'produção' : 'homologação'}</td><td>${s.serie}</td><td>${n(s.atual)}</td><td>${esc(s.uso)}</td><td>${s.origem === 'outro_emissor' ? 'veio de outro emissor' : 'portal'}</td><td>${s.ativa ? 'sim' : 'não'}</td></tr>`).join('') || '<tr><td colspan="7" class="vazio">Nenhuma série cadastrada (vale série 1, nota 1).</td></tr>'}
        </tbody></table></div>
        ${emps.length ? `<form id="fserie" class="form-cert"><label>Empresa<select name="empresa">${empOpts}</select></label><label>Ambiente<select name="ambiente"><option value="1">Produção</option><option value="2">Homologação</option></select></label>
          <label>Série<input name="serie" inputmode="numeric" required></label><label>Última nota já emitida nesta série<input name="ultimo_numero" inputmode="numeric" value="0"></label>
          <label>Uso<select name="uso">${opt([['todas', 'todas as notas'], ['venda', 'só venda'], ['devolucao', 'só devolução'], ['avulsa', 'só avulsa']])}</select></label>
          <label>Origem<select name="origem"><option value="portal">nova, só do portal</option><option value="outro_emissor">continua a série de outro emissor</option></select></label>
          <label><input type="checkbox" name="ativa" checked> Ativa</label><button class="btn primario" type="submit">Salvar série</button><div id="mserie"></div></form>` : ''}</div>
      <div class="bloco"><h2>Números pulados</h2><div class="sub-titulo">Desde novembro de 2026 a SEFAZ-SP não aceita mais inutilização de numeração (Ajustes SINIEF 38/2026 e 40/2026). Se um número ficar sem nota, não é preciso fazer nada. Nota rejeitada não gasta o número: o portal usa o mesmo número no próximo envio.</div>
        <div class="tabela"><table class="sem-ordem"><thead><tr><th>Quando</th><th>Série</th><th>Faixa</th><th>Ambiente</th><th>Resultado</th></tr></thead><tbody>
        ${inut.map((i) => `<tr><td>${dt(i.criado_em)}</td><td>${i.serie}</td><td>${i.de}${i.ate !== i.de ? ' a ' + i.ate : ''}</td><td>${i.ambiente == 1 ? 'produção' : 'homologação'}</td><td><span class="pill ${i.status === 'ok' ? 'ok' : 'erro'}">${esc(i.status)}</span> <small>${esc(i.xmotivo || '')}</small></td></tr>`).join('') || '<tr><td colspan="5" class="vazio">Nenhuma inutilização.</td></tr>'}
        </tbody></table></div></div></div>`;
  },
  async fiscal() {
    const [l, rg] = await Promise.all([api('/api/fiscal'), api('/api/fiscal/regras')]);
    const sem = l.filter((p) => !p.ncm).length, semCfop = l.filter((p) => !p.cfop).length, semCsosn = l.filter((p) => !p.csosn).length;
    const RG = (rg && rg.empresas) || [];
    return `<div><h1>Fiscal (NCM e CFOP)</h1><div class="sub-titulo">NCM, CFOP de venda e origem de cada produto, e as regras de CFOP por operação usadas na nota fiscal. ${sem ? `<strong>${n(sem)} sem NCM.</strong>` : 'Todos com NCM.'} ${semCfop ? `<strong>${n(semCfop)} sem CFOP de venda</strong> (na nota sai o automático da regra).` : 'Todos com CFOP de venda.'} ${semCsosn ? `<strong>${n(semCsosn)} sem CSOSN.</strong>` : 'Todos com CSOSN.'} Cada família de produto tem o seu NCM e o seu CEST; preencha por produto. Confirme a classificação com o contador.</div></div>
    <div class="bloco"><h2>Consulta de cadastro na SEFAZ</h2><div class="sub-titulo">Inscrição estadual, situação no ICMS e credenciamento para NF-e, direto da SEFAZ com o certificado A1 da empresa (gratuito). Por enquanto só contribuintes de SP; o serviço da SEFAZ às vezes fica fora do ar.</div>
      <form id="fcad" class="form-cert"><label>CNPJ, CPF ou IE<input name="doc" required inputmode="numeric" maxlength="18"></label><label>UF<input name="uf" value="SP" maxlength="2" style="text-transform:uppercase"></label><button class="btn primario">Consultar</button><div id="mcad"></div></form><div id="rcad"></div></div>
    ${RG.map((e) => `<div class="bloco"><h2>Regras fiscais — ${esc(e.nome || 'Empresa')} <small>${esc(e.regime)}</small></h2>
      <div class="sub-titulo">O CFOP muda pela operação e pelo destino: o portal usa o "dentro do estado" e troca para o "fora do estado" quando o destinatário é de outra UF. O CFOP de venda do produto vale para ele; sem CFOP no produto, vale o da regra "Venda".${e.regime === 'mei' ? ` <b>MEI</b> só emite com ${esc((rg.cfop_mei || []).join(', '))} (NT 2024.001): produto com ST sai como 5102.` : ''}</div>
      <div class="tabela"><table class="sem-ordem"><thead><tr><th>Operação</th><th>Dentro do estado</th><th>Fora do estado</th><th>Natureza da operação</th><th></th></tr></thead><tbody>
      ${Object.entries(e.regras).map(([op, r]) => `<tr><td>${esc(r.nome)}${r.propria ? ' <span class="pill">da empresa</span>' : ''}</td>
        <td><input class="rg-in" data-emp="${e.id}" data-op="${op}" data-c="cfop_dentro" value="${esc(r.dentro)}" size="5" inputmode="numeric"></td>
        <td><input class="rg-in" data-emp="${e.id}" data-op="${op}" data-c="cfop_fora" value="${esc(r.fora)}" size="5" inputmode="numeric"></td>
        <td><input class="rg-in" data-emp="${e.id}" data-op="${op}" data-c="natop" value="${esc(r.natop || '')}" size="34" maxlength="60"></td>
        <td class="acoes"><button class="btn" data-acao="rg-salvar" data-emp="${e.id}" data-op="${op}">Salvar</button>${r.propria ? ` <button class="btn" data-acao="rg-padrao" data-emp="${e.id}" data-op="${op}">Voltar ao padrão</button>` : ''}</td></tr>`).join('')}
      </tbody></table></div><div id="mrg-${e.id}"></div></div>`).join('')}
    ${semCfop ? `<div class="bloco"><form id="fcfopauto" class="form-cert"><label>CFOP de venda automático para os ${n(semCfop)} produtos sem CFOP<input name="cfop" value="${esc(RG[0]?.regras?.venda?.dentro || '5102')}" maxlength="4" inputmode="numeric"></label><button class="btn primario">Aplicar</button><div id="mcfop"></div></form><small>Use 5405 só para produto com ICMS-ST já retido na compra (e empresa do Simples; no MEI sai 5102).</small></div>` : ''}
    <div class="bloco"><form id="fncm" class="form-cert"><label>Aplicar NCM em todos sem NCM<input name="ncm" placeholder="0000.00.00" maxlength="10"></label><label>CFOP de venda<input name="cfop" value="5102" maxlength="4"></label><label>CSOSN<input name="csosn" value="102" maxlength="3"></label><label>CEST (vazio se não houver)<input name="cest" maxlength="9"></label><label>Origem<select name="origem"><option value="0">0 – Nacional</option><option value="1">1 – Importação direta</option><option value="2">2 – Importado (mercado interno)</option></select></label><button class="btn primario">Aplicar</button><div id="mncm"></div></form>
      <small>Vale só para os produtos que estão sem NCM. Borracha de vedação de porta costuma ser classificada em 4016.93.00 (juntas e gaxetas de borracha vulcanizada), CEST 01.007.00; só use após confirmar. Produto de outra família (e de outro fornecedor) tem NCM e CEST próprios.</small></div>
    <div class="bloco"><div class="tabela"><table><thead><tr><th>Código</th><th>Produto</th><th>NCM</th><th>CFOP de venda</th><th>CSOSN</th><th>CEST</th><th>Origem</th><th>EAN</th></tr></thead><tbody>
      ${l.map((p) => `<tr><td>${esc(p.codigo)}</td><td>${esc(p.nome)}</td><td><input class="ed-fiscal" data-campo="ncm" data-cod="${esc(p.codigo)}" value="${esc(p.ncm || '')}" size="10"></td><td><input class="ed-fiscal" data-campo="cfop" data-cod="${esc(p.codigo)}" value="${esc(p.cfop || '')}" size="5"></td><td><input class="ed-fiscal" data-campo="csosn" data-cod="${esc(p.codigo)}" value="${esc(p.csosn || '')}" size="4"></td><td><input class="ed-fiscal" data-campo="cest" data-cod="${esc(p.codigo)}" value="${esc(p.cest || '')}" size="8"></td><td><input class="ed-fiscal" data-campo="origem" data-cod="${esc(p.codigo)}" value="${esc(p.origem ?? '')}" size="2"></td><td>${esc(p.ean)}</td></tr>`).join('')}
    </tbody></table></div><div id="mfiscal"></div></div>`;
  },
  async raiox() {
    return `<div><h1>Raio-X do anúncio</h1><div class="sub-titulo">Visitas, conversão, vendas, perguntas e checklist do anúncio (consulta na hora, pela fila).</div></div>
    <div class="bloco"><form id="fraiox" class="form-cert"><label>MLB<input name="item" required placeholder="MLB1234567890" value="${esc(window.__RAIOX || '')}"></label><button class="btn primario">Analisar</button></form><div id="rraiox"></div></div>`;
  },
  async concorrencia() {
    return `<div><h1>Concorrência e mercado</h1><div class="sub-titulo">Busca no ML pela API: faixa de preço, frete grátis e principais anúncios para um termo.</div></div>
    <div class="bloco"><form id="fmercado" class="form-cert"><label>Termo<input name="termo" required minlength="3" placeholder="borracha porta gol g5"></label><button class="btn primario">Pesquisar</button></form><div id="rmercado"></div></div>`;
  },
  async relatorios() {
    return `<div><h1>Relatórios</h1><div class="sub-titulo">Planilhas (CSV, abre no Excel) com os dados da loja escolhida no topo.</div></div>
    <div class="bloco acoes">
      <button class="btn" data-acao="csv" data-tipo="anuncios">Anúncios com custo e margem</button>
      <button class="btn" data-acao="csv" data-tipo="vendas">Vendas (12 meses) com lucro</button>
      <button class="btn" data-acao="csv" data-tipo="produtos">Produtos e custos</button>
      <button class="btn" data-acao="csv" data-tipo="perguntas">Perguntas</button></div><div id="mcsv"></div>`;
  },
  async faq() {
    const links = [
      ['Central de vendedores do Mercado Livre', 'https://www.mercadolivre.com.br/ajuda'],
      ['Tarifas para vender', 'https://www.mercadolivre.com.br/landing/custos-venda'],
      ['Regras de anúncios e infrações', 'https://www.mercadolivre.com.br/ajuda/Politicas-de-publicacao_1009'],
      ['Mercado Envios: custos de frete', 'https://www.mercadolivre.com.br/ajuda/custos-de-envio_1338'],
      ['Developers ML (documentação da API)', 'https://developers.mercadolivre.com.br/pt_br/api-docs-pt-br'],
      ['Portal da NF-e (SEFAZ)', 'https://www.nfe.fazenda.gov.br/portal/principal.aspx'],
    ];
    const faq = [
      ['Por que nada muda no ML quando eu edito aqui?', 'Toda escrita passa pela fila e pela trava de escrita (Admin). Enquanto a trava estiver desligada, os pedidos ficam “bloqueados” na fila e nada é enviado.'],
      ['De onde vêm os números?', 'De uma cópia dos dados do ML guardada no banco, atualizada pela fila: avisos do ML (anúncio, venda, pergunta) e uma revisão a cada 6 horas.'],
      ['Como o lucro é calculado?', 'Total da venda − tarifa do ML − frete pago pelo vendedor − custo do produto. O custo vem do código do fornecedor ligado ao SKU (PP-BP-xxxx).'],
      ['Uma venda aparece “sem custo”', 'O SKU do anúncio não está ligado a um código de produto. Cadastre o custo em “Produtos e fornecedores”.'],
      ['Quem vê os meus dados?', 'Só quem tem acesso à sua loja, conforme o nível dado em “Acessos e convites”. O admin do sistema não vê dados de lojas de outros donos.'],
    ];
    return `<div><h1>FAQ e links oficiais</h1></div>
    <div class="grade2"><div class="bloco"><h2>Perguntas frequentes</h2>${faq.map(([p, r]) => `<details class="faq"><summary>${esc(p)}</summary><p>${esc(r)}</p></details>`).join('')}</div>
    <div class="bloco"><h2>Links oficiais</h2><ul>${links.map(([t, u]) => `<li><a href="${u}" target="_blank" rel="noopener">${esc(t)}</a></li>`).join('')}</ul></div></div>`;
  },
  async 'em-breve'() {
    return `<h1>Em construção</h1><div class="aviso">Esta tela ainda não está ligada aos dados. Veja como ela vai ficar no <a href="${MOCK}" target="_blank" rel="noopener">mock do portal</a>.</div>`;
  },
};

// ---------- certificado: leitura no navegador (confere a senha antes de enviar) ----------
function carregarForge() {
  return window.forge ? Promise.resolve() : new Promise((ok, falha) => { const sc = document.createElement('script');
    sc.src = 'https://cdnjs.cloudflare.com/ajax/libs/forge/1.3.1/forge.min.js'; sc.integrity = 'sha384-xE6n3RBMZWgwAhyzoIMfY7HN3oDBa/+HBwFFNyxsdY8kseup7C4Blx1yDzprEESV'; sc.crossOrigin = 'anonymous'; sc.onload = ok; sc.onerror = falha; document.head.appendChild(sc); });
}
function prepararCert() {
  const sel = document.getElementById('selemp'); if (!sel) return;
  const emp = () => sel.value;
  const info = () => { const r = window.__EMPC; const e = r?.empresas.find((x) => x.id === emp()); const el = document.getElementById('sitemp'); if (!e || !el) return;
    el.innerHTML = `<div class="aviso ${e.situacao.pode ? 'ok' : ''}">${esc(e.situacao.motivo)}${e.situacao.pode ? '' : ' · <a href="#empresas">completar em Empresas e lojas</a>'}</div>`; };
  api('/api/empresas').then((r) => { window.__EMPC = r; info(); });
  sel.addEventListener('change', info);
  const bs = document.getElementById('btsefaz');
  bs.onclick = async () => {
    const m = document.getElementById('msefaz'); bs.disabled = true; m.innerHTML = '<div class="aviso">Conectando na SEFAZ-SP (homologação)…</div>';
    try {
      const r = await api('/api/sefaz/status?amb=2&empresa=' + encodeURIComponent(emp()));
      m.innerHTML = r.cStat ? `<div class="aviso ${r.cStat === '107' ? 'ok' : 'erro'}">SEFAZ respondeu: <b>${esc(r.cStat)} — ${esc(r.xMotivo)}</b> · ambiente ${esc(r.ambiente)} · ${esc(r.ms)} ms</div>`
        : `<div class="aviso erro">${esc(r.erro || 'Sem resposta')}${r.detalhe ? ' · ' + esc(r.detalhe) : ''}${r.http ? ' · HTTP ' + esc(r.http) : ''}</div>`;
    } catch { m.innerHTML = '<div class="aviso erro">Falhou. Tente de novo.</div>'; } finally { bs.disabled = false; }
  };
  const listarNfe = async () => { const el = document.getElementById('lnfe'); if (!el) return; const l = await api('/api/nfe');
    const nome = (id) => esc(window.__EMPC?.empresas.find((e) => e.id === id)?.dados?.xNome || '');
    el.innerHTML = l.map((n) => `<tr><td>${dt(n.criado_em)}</td><td>${nome(n.empresa)}</td><td>${esc(n.serie)}-${esc(n.numero)}</td><td style="font-size:12px">${esc(n.chave)}</td><td><span class="pill ${n.status === 'autorizada' ? 'ok' : 'erro'}">${esc(n.cstat || '')} ${esc(n.xmotivo || n.status)}</span></td><td>${esc(n.protocolo || '')}${n.status === 'autorizada' ? ` <a href="#danfe-${esc(n.id)}" target="_blank" rel="noopener">DANFE</a> · <a href="#" data-acao="xml" data-id="${esc(n.id)}">XML</a>` : ''}</td></tr>`).join('') || '<tr><td colspan="6" class="vazio">Nenhuma nota de teste ainda.</td></tr>'; };
  listarNfe();
  const bn = document.getElementById('btnfe');
  bn.onclick = async () => {
    const m = document.getElementById('mnfe'); bn.disabled = true; m.innerHTML = '<div class="aviso">Montando, assinando e enviando a nota para a SEFAZ-SP…</div>';
    try { const r = await api('/api/nfe/teste', { method: 'POST', body: JSON.stringify({ empresa: emp() }) });
      m.innerHTML = r.cStat ? `<div class="aviso ${r.cStat === '100' ? 'ok' : 'erro'}">Nota ${esc(r.serie)}-${esc(r.numero)}: <b>${esc(r.cStat)} — ${esc(r.xMotivo)}</b>${r.protocolo ? ' · protocolo ' + esc(r.protocolo) : ''}</div>`
        : `<div class="aviso erro">${esc(r.erro || 'Sem resposta')}${r.detalhe ? ' · ' + esc(r.detalhe) : ''}</div>`;
      listarNfe();
    } catch { m.innerHTML = '<div class="aviso erro">Falhou. Tente de novo.</div>'; } finally { bn.disabled = false; }
  };
  const f = document.getElementById('fcert');
  const msg = (t, tipo = '') => { document.getElementById('mcert').innerHTML = `<div class="aviso ${tipo}">${esc(t)}</div>`; };
  f.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const arq = f.arq.files[0], senha = f.senha.value; if (!arq || !senha) return;
    const bt = f.querySelector('button'); bt.disabled = true; msg('Conferindo o certificado…');
    try {
      await carregarForge();
      const bytes = new Uint8Array(await arq.arrayBuffer());
      let bin = ''; for (let i = 0; i < bytes.length; i += 8192) bin += String.fromCharCode(...bytes.subarray(i, i + 8192));
      let p12;
      try { p12 = forge.pkcs12.pkcs12FromAsn1(forge.asn1.fromDer(bin), senha); } catch { throw new Error('Não consegui abrir: confira a senha e se o arquivo é o .pfx do A1.'); }
      const o = forge.pki.oids, certs = (p12.getBags({ bagType: o.certBag })[o.certBag] || []).map((b) => b.cert).filter(Boolean);
      const kb = (p12.getBags({ bagType: o.pkcs8ShroudedKeyBag })[o.pkcs8ShroudedKeyBag] || [])[0] || (p12.getBags({ bagType: o.keyBag })[o.keyBag] || [])[0];
      const c = certs.find((x) => !(x.getExtension('basicConstraints') || {}).cA) || certs[0];
      if (!c || !kb?.key) throw new Error('O arquivo não tem o certificado com a chave privada (precisa ser o A1 .pfx).');
      const key_pem = forge.pki.privateKeyToPem(kb.key);
      const cert_pem = [c, ...certs.filter((x) => x !== c)].map((x) => forge.pki.certificateToPem(x)).join('');
      const cn = c.subject.getField('CN')?.value || '';
      const cnpj = (cn.match(/(\d{14})\s*$/) || [])[1] || '';
      if (c.validity.notAfter < new Date()) throw new Error('Este certificado está vencido.');
      const r = await api('/api/certificado', { method: 'POST', body: JSON.stringify({ empresa: emp(), nome_arquivo: arq.name, pfx_b64: btoa(bin), senha, key_pem, cert_pem,
        titular: cn.replace(/:\d{14}\s*$/, ''), cnpj, valido_de: c.validity.notBefore, valido_ate: c.validity.notAfter }) });
      f.senha.value = '';
      if (r.erro) throw new Error(r.erro);
      msg(`Certificado salvo: ${r.titular} · CNPJ ${r.cnpj || '—'} · válido até ${new Date(r.valido_ate).toLocaleDateString('pt-BR')}.`, 'ok');
      setTimeout(rotear, 2500);
    } catch (e) { msg(e.message || 'Falhou. Tente de novo.', 'erro'); } finally { bt.disabled = false; }
  });
}

function prepararEmpresa() {
  const r = window.__EMP; const fe = document.getElementById('femit'); if (!fe || !r) return;
  document.querySelectorAll('select.vinc').forEach((s) => s.addEventListener('change', async () => {
    const x = await api('/api/lojas/vincular', { method: 'POST', body: JSON.stringify({ loja: s.dataset.loja, empresa: s.value || null }) });
    if (x.erro) document.getElementById('mvinc').innerHTML = `<div class="aviso erro">${esc(x.erro)}</div>`; else rotear();
  }));
  const bloco = document.getElementById('blocoform');
  const ajustarTipo = () => { const cpf = fe.tipo.value === 'cpf';
    [...fe.elements].forEach((el) => { if (!el.name || ['id', 'tipo', 'xNome'].includes(el.name) || el.tagName === 'BUTTON') return; el.closest('label').style.display = cpf ? 'none' : ''; }); };
  const abrir = (e) => { fe.reset(); fe.elements.namedItem('id').value = e?.id || ''; document.getElementById('tituloform').textContent = e ? 'Editar empresa' : 'Nova empresa';
    for (const [k, v] of Object.entries(e?.dados || { tipo: 'cnpj', crt: 4 })) if (fe[k] && v != null) fe[k].value = v;
    if (fe.regime && !e?.dados?.regime) fe.regime.value = ({ 4: 'mei', 1: 'simples', 2: 'simples_excesso', 3: 'presumido' })[e?.dados?.crt || 4] || 'mei';
    ajustarTipo(); bloco.style.display = ''; bloco.scrollIntoView({ behavior: 'smooth' }); };
  document.getElementById('btnova').onclick = () => abrir(null);
  document.getElementById('btconml').onclick = async () => { const r = await api('/api/ml/conectar', { method: 'POST', body: '{}' }); if (r.url) location.href = r.url; };
  document.querySelectorAll('button.editar').forEach((b) => (b.onclick = () => abrir(r.empresas.find((e) => e.id === b.dataset.id))));
  fe.tipo.addEventListener('change', ajustarTipo);
  fe.CEP.addEventListener('blur', async () => {
    const cep = fe.CEP.value.replace(/\D/g, ''); if (cep.length !== 8) return;
    try { const c = await (await fetch(`https://viacep.com.br/ws/${cep}/json/`)).json();
      if (!c.erro) { fe.xLgr.value = c.logradouro || fe.xLgr.value; fe.xBairro.value = c.bairro || fe.xBairro.value; fe.xMun.value = c.localidade || ''; fe.cMun.value = c.ibge || ''; if (!fe.xCpl.value) fe.xCpl.value = c.complemento || ''; }
    } catch {}
  });
  fe.addEventListener('submit', async (ev) => {
    ev.preventDefault(); const m = document.getElementById('memit');
    const x = await api('/api/empresas', { method: 'POST', body: JSON.stringify(Object.fromEntries(new FormData(fe))) });
    if (x.erro) { m.innerHTML = `<div class="aviso erro">${esc(x.erro)}</div>`; return; }
    m.innerHTML = `<div class="aviso ok">Empresa salva. ${esc(x.situacao.motivo)}.</div>`; setTimeout(rotear, 1500);
  });
}

async function baixarXml(id) {
  const r = await api('/api/nfe/xml?id=' + encodeURIComponent(id));
  if (!r.proc) return;
  const chave = (r.proc.match(/Id="NFe(\d{44})"/) || [])[1] || id;
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([r.proc], { type: 'application/xml' }));
  a.download = `${chave}-procNFe.xml`; document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}
window.baixarXml = baixarXml;
document.addEventListener('click', (e) => { const el = e.target.closest('[data-acao]'); if (!el) return;
  const a = el.dataset.acao; if (a === 'sair') sair(); else if (a === 'imprimir') window.print(); else if (a === 'xml') { e.preventDefault(); baixarXml(el.dataset.id); } });
// ---------- DANFE (gerado no navegador a partir do XML autorizado) ----------
async function montarDanfe(id) {
  const r = await api('/api/nfe/xml?id=' + encodeURIComponent(id));
  if (r.erro) return `<div class="aviso erro">${esc(r.erro)}</div>`;
  const doc = new DOMParser().parseFromString(r.xml, 'text/xml');
  const g = (sel, base = doc) => base.getElementsByTagName(sel)[0]?.textContent || '';
  const no = (sel, base = doc) => base.getElementsByTagName(sel)[0];
  const inf = no('infNFe'), chave = (inf.getAttribute('Id') || '').slice(3);
  const emit = no('emit'), dest = no('dest'), tot = no('ICMSTot');
  const end = (b, tag) => { const e = no(tag, b); return e ? `${esc(g('xLgr', e))}, ${esc(g('nro', e))}${g('xCpl', e) ? ' ' + esc(g('xCpl', e)) : ''} · ${esc(g('xBairro', e))} · ${esc(g('xMun', e))}/${esc(g('UF', e))} · CEP ${esc(g('CEP', e).replace(/(\d{5})(\d{3})/, '$1-$2'))}` : ''; };
  const doc14 = (c) => c.replace(/(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})/, '$1.$2.$3/$4-$5');
  const money = (v) => Number(v || 0).toLocaleString('pt-BR', { minimumFractionDigits: 2 });
  const dhE = new Date(g('dhEmi')).toLocaleString('pt-BR');
  const chaveF = chave.replace(/(\d{4})(?=\d)/g, '$1 ');
  const itens = [...doc.getElementsByTagName('det')].map((d) => `<tr><td>${esc(g('cProd', d))}</td><td>${esc(g('xProd', d))}</td><td>${esc(g('NCM', d))}</td><td>${esc((g('CSOSN', d) ? g('orig', d) + g('CSOSN', d) : g('CST', d)))}</td><td>${esc(g('CFOP', d))}</td><td>${esc(g('uCom', d))}</td><td class="n">${Number(g('qCom', d)).toLocaleString('pt-BR')}</td><td class="n">${money(g('vUnCom', d))}</td><td class="n">${money(g('vProd', d))}</td></tr>`).join('');
  setTimeout(() => { if (window.JsBarcode) JsBarcode('#barra', chave, { format: 'CODE128C', displayValue: false, height: 46, margin: 0, width: 1.1 }); else { const sc = document.createElement('script'); sc.src = 'https://cdnjs.cloudflare.com/ajax/libs/jsbarcode/3.11.6/JsBarcode.all.min.js'; sc.integrity = 'sha384-Kk5SjBOKprEnGfyBWfD2zROFd1Cu8kwOXxG2GIhYPcoDL2rBJS9P8Ud1ZMy4412a'; sc.crossOrigin = 'anonymous'; sc.onload = () => JsBarcode('#barra', chave, { format: 'CODE128C', displayValue: false, height: 46, margin: 0, width: 1.1 }); document.head.appendChild(sc); } }, 0);
  const homolog = r.ambiente === 2;
  return `<div class="danfe-barra"><button class="btn primario" data-acao="imprimir">Imprimir / salvar PDF</button> <button class="btn" data-acao="xml" data-id="${esc(id)}">Baixar XML</button></div>
  <div class="danfe">${homolog ? '<div class="marca-dagua">SEM VALOR FISCAL<br><small>Emitida em ambiente de homologação</small></div>' : ''}
    <div class="dx canhoto"><div>RECEBEMOS DE ${esc(g('xNome', emit))} OS PRODUTOS CONSTANTES DA NOTA FISCAL INDICADA AO LADO</div><div class="dx-n"><b>NF-e</b><br>Nº ${esc(g('nNF').padStart(9, '0').replace(/(\d{3})(\d{3})(\d{3})/, '$1.$2.$3'))}<br>Série ${esc(g('serie'))}</div></div>
    <div class="dx topo-d">
      <div class="emit"><b>${esc(g('xNome', emit))}</b><br>${end(emit, 'enderEmit')}${g('fone', emit) ? '<br>Fone ' + esc(g('fone', emit)) : ''}</div>
      <div class="tit"><b>DANFE</b><br><small>Documento Auxiliar da Nota Fiscal Eletrônica</small><br>${g('tpNF') === '1' ? '1 - Saída' : '0 - Entrada'}<br><b>Nº ${esc(g('nNF').padStart(9, '0').replace(/(\d{3})(\d{3})(\d{3})/, '$1.$2.$3'))}</b><br>Série ${esc(g('serie'))}</div>
      <div class="chv"><svg id="barra"></svg><div class="lbl">CHAVE DE ACESSO</div><div class="mono">${chaveF}</div><div class="lbl">Consulta de autenticidade no portal nacional da NF-e www.nfe.fazenda.gov.br/portal ou no site da Sefaz autorizadora</div></div>
    </div>
    <div class="dx grid2"><div><div class="lbl">NATUREZA DA OPERAÇÃO</div>${esc(g('natOp'))}</div><div><div class="lbl">PROTOCOLO DE AUTORIZAÇÃO DE USO</div>${esc(r.protocolo || '')} ${r.dhRecbto ? '· ' + new Date(r.dhRecbto).toLocaleString('pt-BR') : ''}</div></div>
    <div class="dx grid3"><div><div class="lbl">INSCRIÇÃO ESTADUAL</div>${esc(g('IE', emit))}</div><div><div class="lbl">INSC. ESTADUAL DO SUBST. TRIB.</div>&nbsp;</div><div><div class="lbl">CNPJ</div>${esc(doc14(g('CNPJ', emit)))}</div></div>
    <h4>DESTINATÁRIO / REMETENTE</h4>
    <div class="dx grid3"><div class="span2"><div class="lbl">NOME / RAZÃO SOCIAL</div>${esc(g('xNome', dest))}</div><div><div class="lbl">CNPJ / CPF</div>${esc(g('CNPJ', dest) ? doc14(g('CNPJ', dest)) : g('CPF', dest))}</div>
      <div class="span2"><div class="lbl">ENDEREÇO</div>${end(dest, 'enderDest')}</div><div><div class="lbl">DATA DE EMISSÃO</div>${esc(dhE)}</div>
      <div><div class="lbl">INSCRIÇÃO ESTADUAL</div>${esc(g('IE', dest))}</div></div>
    <h4>CÁLCULO DO IMPOSTO</h4>
    <div class="dx grid5">${[['BASE DE CÁLC. DO ICMS', 'vBC'], ['VALOR DO ICMS', 'vICMS'], ['BASE CÁLC. ICMS ST', 'vBCST'], ['VALOR DO ICMS ST', 'vST'], ['V. TOTAL PRODUTOS', 'vProd'], ['VALOR DO FRETE', 'vFrete'], ['VALOR DO SEGURO', 'vSeg'], ['DESCONTO', 'vDesc'], ['OUTRAS DESPESAS', 'vOutro'], ['V. TOTAL DA NOTA', 'vNF']].map(([l, t]) => `<div><div class="lbl">${l}</div><div class="n">${money(g(t, tot))}</div></div>`).join('')}</div>
    <h4>TRANSPORTADOR / VOLUMES TRANSPORTADOS</h4>
    <div class="dx"><div class="lbl">MODALIDADE DO FRETE</div>${{ 0: '0 - Por conta do remetente', 1: '1 - Por conta do destinatário', 2: '2 - Por conta de terceiros', 9: '9 - Sem ocorrência de transporte' }[g('modFrete')] || esc(g('modFrete'))}</div>
    <h4>DADOS DOS PRODUTOS / SERVIÇOS</h4>
    <table class="itens"><thead><tr><th>CÓDIGO</th><th>DESCRIÇÃO</th><th>NCM/SH</th><th>CSOSN</th><th>CFOP</th><th>UN</th><th>QTD</th><th>V. UNIT.</th><th>V. TOTAL</th></tr></thead><tbody>${itens}</tbody></table>
    <h4>DADOS ADICIONAIS</h4>
    <div class="dx"><div class="lbl">INFORMAÇÕES COMPLEMENTARES</div>${esc(g('infCpl'))}${g('CRT', emit) === '4' ? '<br>Documento emitido por MEI (Simples Nacional).' : ''}</div>
  </div>`;
}


// ---------- ações das telas da fase 1 (sem onclick inline, por causa do CSP) ----------
// Confirmação dentro da própria tela (no lugar da janela do navegador): devolve true/false.
function confirmarTela(texto, rotulo = 'Confirmar') {
  return new Promise((resolve) => {
    document.getElementById('conf-tela')?.remove();
    const fundo = document.createElement('div'); fundo.id = 'conf-tela';
    fundo.style.cssText = 'position:fixed;inset:0;background:rgba(15,23,42,.55);z-index:9999;display:flex;align-items:center;justify-content:center;padding:16px';
    fundo.innerHTML = `<div role="dialog" aria-modal="true" style="background:#fff;border-radius:14px;max-width:440px;width:100%;padding:20px;box-shadow:0 20px 50px rgba(0,0,0,.3)">
      <div style="font-size:15px;line-height:1.45;white-space:pre-line;margin-bottom:16px">${esc(texto)}</div>
      <div style="display:flex;gap:8px;justify-content:flex-end;flex-wrap:wrap"><button class="btn" data-conf="nao">Cancelar</button><button class="btn primario" data-conf="sim">${esc(rotulo)}</button></div></div>`;
    fundo.addEventListener('click', (e) => { const b = e.target.closest('[data-conf]'); if (!b && e.target !== fundo) return; e.stopPropagation(); fundo.remove(); resolve(!!b && b.dataset.conf === 'sim'); });
    document.body.appendChild(fundo); fundo.querySelector('[data-conf="sim"]').focus();
  });
}
const msg = (id, t, ok) => { const el = document.getElementById(id) || (typeof id === 'object' ? id : null); if (el) el.innerHTML = `<div class="aviso ${ok ? 'ok' : ''}">${esc(t)}</div>`; };
// popup de produto: null = novo produto (em branco, código editável); objeto = edição (carrega os dados, código travado)
// ---------- anúncio: formulário de cadastro (tela Anúncios) ----------
// Os campos são exatamente os que a planilha de carga já usa, agrupados por seção. Obrigatórios (marcados com *) são
// os que o Mercado Livre recusou de verdade na fila (family_name, available_quantity, currency_id) mais preço, categoria e foto.
function modalAnuncio() {
  return `<div id="modal-anun" hidden style="position:fixed;inset:0;background:rgba(15,23,42,.55);z-index:9999;display:flex;align-items:center;justify-content:center;padding:16px" data-acao="anun-modal-fundo">
    <div role="dialog" aria-modal="true" style="background:#fff;border-radius:14px;max-width:880px;width:100%;max-height:90vh;overflow:auto;padding:20px;box-shadow:0 20px 50px rgba(0,0,0,.3)">
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px"><h2 id="fanun-titulo" style="margin:0">Novo anúncio</h2><button type="button" class="btn peq" data-acao="anun-modal-fechar">Fechar</button></div>
    <div class="sub-titulo" id="fanun-sub">Salvar cria um <b>rascunho</b>. Nada vai para o Mercado Livre por esta tela.</div>
    <form id="fanun" class="form-cert">

    <div id="fanun-produto-bloco">
      <h3>0. Produto do cadastro *</h3>
      <div class="grade-form">
        <label class="largo">Produto<select name="produto"><option value="">Carregando…</option></select></label>
      </div>
      <div id="fanun-produto-info" class="sub-titulo">Escolha o produto: dele vêm o número de peça, a marca, o custo, o estoque e os dados fiscais. O SKU já nasce com o código PP certo — é isso que liga o anúncio ao custo, à margem e à nota fiscal.</div>
    </div>

    <h3>1. Identificação</h3>
    <div class="grade-form">
      <label>SKU *<input name="sku" required maxlength="60" placeholder="ex.: PP-BP-0045_Fox-0409-10"></label>
      <label>Categoria *<input name="categoria" value="MLB191717" maxlength="12"></label>
      <label id="fanun-situacao-wrap" hidden>Situação no Mercado Livre<select name="situacao"><option value="paused">Pausado</option><option value="active">Ativo</option></select></label>
      <label class="largo">Título *<input name="titulo" required maxlength="200" placeholder="Borracha (guarnição) Para Carroceria / Coluna Da Porta…"><small id="fanun-conta-titulo" class="suave">0 de 200 caracteres</small></label>
      <label>Condição<select name="condicao"><option value="novo">Novo</option><option value="usado">Usado</option></select></label>
    </div>

    <h3>2. Preço e estoque</h3>
    <div class="grade-form">
      <label>Preço (R$) *<input name="preco" required inputmode="decimal" placeholder="92,90"></label>
      <label>Estoque *<input name="estoque" required inputmode="numeric" placeholder="1"></label>
      <label>Tipo de anúncio<select name="tipo"><option value="premium">Premium (gold_pro)</option><option value="classico">Clássico (gold_special)</option></select></label>
    </div>

    <h3>3. Ficha técnica</h3>
    <div class="grade-form">
      <label>Marca<input name="marca" maxlength="60" placeholder="Centerflex"></label>
      <label>Número de peça<input name="part_number" maxlength="60" placeholder="vazio = usa o SKU"></label>
      <label>Material<input name="material" maxlength="60" placeholder="Borracha"></label>
      <label>Origem<input name="origem" maxlength="60" placeholder="Brasil"></label>
      <label>Comprimento<input name="comprimento" inputmode="decimal" placeholder="4,1"></label>
      <label>Unidade<select name="comprimento_unid"><option>m</option><option>cm</option><option>mm</option></select></label>
    </div>
    <div class="sub-titulo" id="fanun-ficha-nota">Peso e medidas da embalagem e tipo de veículo o próprio Mercado Livre preenche, pelo modelo User Products (foi assim nos 1.545 anúncios já criados).</div>

    <h3>4. Frete</h3>
    <div class="grade-form">
      <label>Frete<select name="frete"><option value="pago">Por conta do comprador</option><option value="gratis">Grátis (por conta da loja)</option></select></label>
    </div>

    <h3>5. Fotos <span id="fanun-fotos-obrig">*</span></h3>
    <label class="largo"><span id="fanun-fotos-ajuda">URLs, uma por linha — a primeira é a capa (até 12, só https)</span><textarea name="fotos" rows="4" placeholder="https://raw.githubusercontent.com/…/capa.jpg"></textarea></label>
    <div id="fanun-fotos-previa" class="forn-linha" style="flex-wrap:wrap;gap:6px"></div>

    <h3>6. Garantia</h3>
    <div class="grade-form">
      <label>Tipo<select name="garantia_tipo"><option value="">—</option><option>Garantia de fábrica</option><option>Garantia do vendedor</option><option>Sem garantia</option></select></label>
      <label>Tempo<input name="garantia_tempo" inputmode="numeric" placeholder="90"></label>
      <label>Unidade<select name="garantia_unid"><option>dias</option><option>meses</option><option>anos</option></select></label>
    </div>

    <h3>7. Descrição</h3>
    <label class="largo"><span id="fanun-desc-ajuda">Texto da descrição</span><textarea name="descricao" rows="5" placeholder="Inclua o parágrafo do BRINDE, como nos demais anúncios da loja."></textarea></label>

    <div id="fanun-envio" class="grade-form">
      <label>Ao enviar, o anúncio nasce<select name="nascer"><option value="pausado">Pausado (recomendado)</option><option value="ativo">Ativo, no ar na hora</option></select></label>
      <label id="fanun-loja-wrap">Loja<select name="loja"></select></label>
    </div>
    <div id="fanun-aviso-ativo" class="aviso" hidden>Anúncio de autopeça nasce <b>sem compatibilidade</b> — ela só pode ser gravada depois de criado. Ativo e sem compatibilidade é o que o Mercado Livre modera, e com estoque ele pode vender antes de você conferir ficha e descrição.</div>

    <div id="fanun-existe" class="aviso" hidden></div>
    <div id="fanun-falta" class="aviso" hidden></div>
    <div class="acoes">
      <button class="btn primario" data-envio="nao">Salvar rascunho</button>
      <button class="btn" data-envio="sim" id="fanun-btn-enviar">Salvar e enviar ao ML</button>
    </div><div id="mfanun"></div></form></div></div>`;
}
// ---------- anúncio: o produto do cadastro é o ponto de partida ----------
// O que é do PRODUTO (código do fornecedor, marca, custo, estoque, fiscal) vem do cadastro; o que é do ANÚNCIO
// (veículo/fase no título, fotos, preço de venda, descrição) é digitado. Assim a ligação com custo e nota nasce certa,
// em vez de depender de o SKU ter sido digitado no padrão.
async function carregarProdutosAnuncio() {
  if (!window.__PRODS || !window.__PRODS.length) { try { window.__PRODS = await api('/api/produtos'); } catch { window.__PRODS = []; } }
  const sel = document.querySelector('#fanun [name="produto"]'); if (!sel) return;
  const l = (window.__PRODS || []).filter((p) => p.pp); // só produto com código PP: é o que liga o anúncio ao cadastro
  // Um produto gera muitos anúncios (um por veículo e fase: a média é 33 e há produto com 128), então nada é escondido.
  // Os que ainda não têm anúncio nenhum vêm primeiro, que é o caso de quem está criando um anúncio novo.
  const op = (p) => `<option value="${esc(p.codigo)}">${esc(p.codigo)} · ${esc((p.nome || '').slice(0, 70))}${p.tipo === 'kit' ? ' (kit)' : ''} — ${esc(String(p.pp).split(',')[0].trim())}${p.anuncios ? ` · ${p.anuncios} anúncio(s)` : ''}</option>`;
  const novos = l.filter((p) => !p.anuncios), usados = l.filter((p) => p.anuncios);
  sel.innerHTML = '<option value="">— escolha o produto —</option>'
    + (novos.length ? `<optgroup label="Sem anúncio ainda (${novos.length})">${novos.map(op).join('')}</optgroup>` : '')
    + (usados.length ? `<optgroup label="Já com anúncios (${usados.length}) — para outro veículo ou fase">${usados.map(op).join('')}</optgroup>` : '');
}
// estoque do kit: o estoque é do componente, não do kit. Regra do Tony: menos de 5 no fornecedor conta como zero,
// e o que sobra é dividido pelo número de peças do kit.
function estoqueDoProduto(p) {
  if (p.tipo !== 'kit' || !Array.isArray(p.composicao) || !p.composicao.length) {
    const e = Number(p.estoque_fornecedor || 0); return e < 5 ? 0 : e;
  }
  const partes = p.composicao.map((it) => {
    const c = (window.__PRODS || []).find((x) => String(x.codigo) === String(it.codigo));
    const e = Number((c && c.estoque_fornecedor) || 0);
    return Math.floor((e < 5 ? 0 : e) / Math.max(1, Number(it.qtd) || 1));
  });
  return Math.min(...partes);
}
// preço sugerido do kit: preço do anúncio avulso da mesma peça x quantidade, com o desconto de kit (10%)
function precoSugeridoKit(p) {
  if (p.tipo !== 'kit' || !Array.isArray(p.composicao) || p.composicao.length !== 1) return null;
  const it = p.composicao[0];
  const comp = (window.__PRODS || []).find((x) => String(x.codigo) === String(it.codigo));
  const ppComp = comp && String(comp.pp || '').split(',')[0].trim();
  if (!ppComp) return null;
  const anun = (window.__ANUN || []).find((a) => a.sku && (a.sku === ppComp || String(a.sku).startsWith(ppComp + '_')) && Number(a.preco) > 0);
  if (!anun) return null;
  return Math.round(Number(anun.preco) * (Number(it.qtd) || 1) * 0.9 * 100) / 100;
}
function aplicarProdutoAnuncio() {
  const f = document.getElementById('fanun'); if (!f) return;
  const p = (window.__PRODS || []).find((x) => String(x.codigo) === f.elements.produto.value);
  const info = document.getElementById('fanun-produto-info');
  if (!p) { if (info) info.textContent = 'Escolha o produto: dele vêm o número de peça, a marca, o custo, o estoque e os dados fiscais.'; return; }
  const pp = String(p.pp || '').split(',')[0].trim();
  const comp = p.tipo === 'kit' && Array.isArray(p.composicao) && p.composicao[0]
    ? (window.__PRODS || []).find((x) => String(x.codigo) === String(p.composicao[0].codigo)) : null;
  // marca do kit sai do componente (1º dígito do código: 8 = Centerflex, 9 = Centerflex Premium)
  const marca = p.marca || (comp ? (String(comp.codigo).startsWith('9') ? 'Centerflex Premium' : 'Centerflex') : '');
  const estoque = estoqueDoProduto(p);
  const sugerido = precoSugeridoKit(p);
  if (!f.elements.sku.value || /^PP-/.test(f.elements.sku.value)) f.elements.sku.value = pp + '_';
  f.elements.part_number.value = p.tipo === 'kit' && comp ? comp.codigo : p.codigo;
  if (marca) f.elements.marca.value = marca;
  f.elements.estoque.value = String(estoque);
  if (sugerido && !Number(String(f.elements.preco.value || '').replace(',', '.'))) f.elements.preco.value = String(sugerido).replace('.', ',');
  if (info) info.innerHTML = [
    `<b>${esc(p.codigo)}</b>${p.tipo === 'kit' ? ' · kit de ' + esc(String((p.composicao || []).map((i) => i.qtd + '× ' + i.codigo).join(', '))) : ''}`,
    `custo ${brl(p.custo)}`,
    `estoque ${estoque}${p.tipo === 'kit' ? ' (do componente, dividido pelas peças)' : ''}`,
    p.ncm ? 'NCM ' + esc(p.ncm) : '<b>sem NCM</b>',
    p.anuncios ? esc(p.anuncios) + ' anúncio(s) já usam este produto' : 'nenhum anúncio ainda',
    sugerido ? `preço sugerido ${brl(sugerido)} (avulso × ${(p.composicao || [{}])[0].qtd || 1} − 10%)` : '',
  ].filter(Boolean).join(' · ');
  atualizarPreviaAnuncio();
}
// dados = null → cadastro novo (vira rascunho). dados com id MLB → edição de anúncio já criado.
function abrirModalAnuncio(dados) {
  const f = document.getElementById('fanun'); f.reset(); document.getElementById('mfanun').innerHTML = '';
  const editando = !!(dados && dados.id);
  window.__ANUN_EDIT = editando ? dados : null;
  document.getElementById('fanun-titulo').textContent = editando ? `Editar anúncio ${dados.id}` : 'Novo anúncio';
  // lojas em que a pessoa pode cadastrar (mesma regra da tela Cadastro via API)
  const lojas = (EU?.lojas || []).filter((x) => NIVEL[x.papel] >= 5);
  f.elements.loja.innerHTML = lojas.map((x) => `<option value="${esc(x.id)}">${esc(x.apelido)}</option>`).join('');
  // o atributo hidden não vence o display do CSS (grade-form é grid, label é bloco): aqui o display manda
  const mostrar = (idEl, visivel) => { const el = document.getElementById(idEl); if (el) el.style.display = visivel ? '' : 'none'; };
  mostrar('fanun-loja-wrap', lojas.length > 1 && !editando);
  // no modo edição: SKU e categoria não se alteram por aqui, e foto/descrição em branco não mexem no que está no ar
  mostrar('fanun-envio', !editando);
  mostrar('fanun-situacao-wrap', editando);
  mostrar('fanun-btn-enviar', !editando && !!lojas.length);
  mostrar('fanun-fotos-obrig', !editando);
  mostrar('fanun-produto-bloco', !editando); // na edição o produto já está ligado pelo SKU, não se troca por aqui
  if (!editando) carregarProdutosAnuncio();
  // fotos na edição: vêm preenchidas com as que estão no ar (guardadas na sincronização), para você mexer vendo o que tem.
  // Enquanto a sincronização não tiver passado depois desta versão, o anúncio ainda não tem as URLs guardadas: aí fica em branco.
  const fotosAtuais = editando && Array.isArray(dados.fotos_urls) ? dados.fotos_urls : [];
  document.getElementById('fanun-fotos-ajuda').textContent = !editando
    ? 'URLs, uma por linha — a primeira é a capa (até 12, só https)'
    : fotosAtuais.length
      ? `São as ${fotosAtuais.length} foto(s) que estão no anúncio agora. Mexa à vontade: a lista que ficar aqui substitui todas, e a primeira é a capa. Apagar tudo mantém as de hoje.`
      : 'Este anúncio ainda não tem as fotos guardadas no portal (elas passam a ser guardadas na próxima sincronização). Em branco mantém as de hoje; se preencher, a lista substitui TODAS.';
  document.getElementById('fanun-desc-ajuda').textContent = editando
    ? 'Deixe em branco para manter a descrição de hoje.' : 'Texto da descrição';
  f.querySelector('[data-envio="nao"]').textContent = editando ? 'Salvar no Mercado Livre' : 'Salvar rascunho';
  document.getElementById('fanun-sub').innerHTML = editando
    ? 'Salvar <b>grava no anúncio que está no ar</b>, só o que você mudar. Cada bloco alterado é uma chamada ao Mercado Livre.'
    : 'Salvar cria um <b>rascunho</b>. Nada vai para o Mercado Livre por esta tela.';
  if (dados) for (const [k, v] of Object.entries(dados)) if (f.elements[k] && k !== 'id' && k !== 'fotos') f.elements[k].value = v ?? '';
  if (editando) f.elements.fotos.value = fotosAtuais.join('\n');
  for (const c of ['sku', 'categoria']) f.elements[c].readOnly = editando;
  // Regra do ML: anúncio com venda não troca de título (documentação de sincronização de publicações).
  const comVenda = editando && Number(dados.vendidos || 0) > 0;
  f.elements.titulo.readOnly = comVenda;
  document.getElementById('fanun-conta-titulo').textContent = comVenda
    ? `Título travado: o Mercado Livre não permite trocar o título de anúncio com venda (este tem ${dados.vendidos}).`
    : `${String((dados && dados.titulo) || '').length} de 200 caracteres`;
  // Na edição só vão para o ML os campos com caminho comprovado: título, preço, estoque, situação, fotos e descrição.
  // Ficha técnica, condição, tipo de anúncio, frete e garantia ficam desligados para ninguém digitar algo que não seria gravado.
  const semCaminho = ['condicao', 'tipo', 'marca', 'part_number', 'material', 'origem', 'comprimento', 'comprimento_unid', 'frete', 'garantia_tipo', 'garantia_tempo', 'garantia_unid'];
  for (const c of semCaminho) if (f.elements[c]) f.elements[c].disabled = editando;
  document.getElementById('fanun-ficha-nota').textContent = editando
    ? 'Ficha técnica, condição, tipo de anúncio, frete e garantia não são alteráveis por aqui ainda — no modelo User Products eles não ficam no item, e gravar no caminho errado derruba o anúncio. Entram numa etapa separada.'
    : 'Peso e medidas da embalagem e tipo de veículo o próprio Mercado Livre preenche, pelo modelo User Products (foi assim nos 1.545 anúncios já criados).';
  atualizarPreviaAnuncio();
  document.getElementById('modal-anun').hidden = false;
  (editando ? f.elements.titulo : f.elements.sku).focus();
}
// conferência local, sem nenhuma chamada ao ML: trava o que o ML recusaria e mostra as miniaturas das fotos
function atualizarPreviaAnuncio() {
  const f = document.getElementById('fanun'); if (!f) return;
  const d = Object.fromEntries(new FormData(f).entries());
  const conta = document.getElementById('fanun-conta-titulo');
  const travado = f.elements.titulo.readOnly; // anúncio com venda: a mensagem da trava fica, não vira contador
  if (conta && !travado) conta.textContent = `${(d.titulo || '').length} de 200 caracteres`;
  const fotos = String(d.fotos || '').split(/[\s,;]+/).filter((x) => /^https:\/\//.test(x)).slice(0, 12);
  const previa = document.getElementById('fanun-fotos-previa');
  if (previa) previa.innerHTML = fotos.map((u, k) => `<img src="${esc(u)}" alt="foto ${k + 1}" loading="lazy" title="${k === 0 ? 'capa' : 'foto ' + (k + 1)}" style="width:56px;height:56px;object-fit:cover;border-radius:8px;border:${k === 0 ? '2px solid #2563EB' : '1px solid #E2E8F0'}">`).join('');
  const editando = !!window.__ANUN_EDIT;
  const avisoAtivo = document.getElementById('fanun-aviso-ativo');
  if (avisoAtivo) { const mostra = !editando && d.nascer === 'ativo'; avisoAtivo.hidden = !mostra; avisoAtivo.style.display = mostra ? 'block' : 'none'; }
  // O que distingue um anúncio do outro é o SKU (produto + veículo + fase), não o produto. Se esse SKU já está no ar,
  // isto aqui não é um anúncio novo: é edição. Bloqueia a criação e oferece o atalho, em vez de deixar nascer duplicata.
  const skuDigitado = String(d.sku || '').trim();
  const jaNoAr = !editando && skuDigitado && !skuDigitado.endsWith('_')
    ? (window.__ANUN || []).find((a) => String(a.sku || '').toLowerCase() === skuDigitado.toLowerCase()) : null;
  const caixaExiste = document.getElementById('fanun-existe');
  if (caixaExiste) {
    // tem de mexer no atributo hidden e no display: só um dos dois não basta para a caixa aparecer
    caixaExiste.hidden = !jaNoAr;
    caixaExiste.style.display = jaNoAr ? 'block' : 'none';
    caixaExiste.innerHTML = jaNoAr ? `Já existe anúncio com este SKU: <b>${esc(jaNoAr.id)}</b> — ${esc(String(jaNoAr.titulo || '').slice(0, 80))}.
      <button type="button" class="btn peq" data-acao="editar-anun" data-j="${esc(JSON.stringify({ id: jaNoAr.id, sku: jaNoAr.sku, titulo: jaNoAr.titulo, preco: jaNoAr.preco ?? '', estoque: jaNoAr.estoque ?? '', situacao: jaNoAr.status === 'active' ? 'active' : 'paused', vendidos: jaNoAr.vendidos || 0, fotos_urls: jaNoAr.fotos_urls || [] }))}">Editar este anúncio</button>` : '';
  }
  const falta = [];
  if (!editando && !String(d.produto || '').trim()) falta.push('produto do cadastro');
  if (!editando && String(d.sku || '').trim().endsWith('_')) falta.push('completar o SKU depois do _ (veículo e fase)');
  if (!String(d.sku || '').trim()) falta.push('SKU');
  if (!String(d.titulo || '').trim()) falta.push('título');
  if ((d.titulo || '').length > 200) falta.push('título com mais de 200 caracteres');
  if (!(Number(String(d.preco || '').replace(',', '.')) > 0)) falta.push('preço');
  if (!(Number(String(d.estoque || '').replace(',', '.')) >= 0) || d.estoque === '') falta.push('estoque');
  if (!editando && !fotos.length) falta.push('ao menos uma foto https'); // na edição, em branco = mantém as de hoje
  if (!/^MLB\d{3,9}$/.test(String(d.categoria || ''))) falta.push('categoria (ex.: MLB191717)');
  if (jaNoAr) falta.push(`outro SKU — o ${jaNoAr.id} já usa este`);
  const aviso = document.getElementById('fanun-falta');
  if (aviso) { aviso.hidden = !falta.length; aviso.style.display = falta.length ? 'block' : 'none'; aviso.innerHTML = falta.length ? `Falta preencher: <b>${falta.map(esc).join(', ')}</b>. O Mercado Livre recusa a criação sem isso.` : ''; }
  f.querySelectorAll('[data-envio]').forEach((b) => (b.disabled = !!falta.length));
  return falta;
}
function abrirModalProduto(dados) {
  const f = document.getElementById('fprod'); f.reset(); document.getElementById('mfprod').innerHTML = '';
  window.__PROD_NOVO = !dados;
  document.getElementById('fprod-titulo').textContent = dados ? 'Editar produto' : 'Novo produto';
  f.elements.codigo.readOnly = !!dados;
  document.getElementById('fprod-forn-wrap').hidden = !!dados;
  document.getElementById('fprod-comp-wrap').hidden = !(dados && dados.tipo === 'kit');
  if (dados) for (const [k, v] of Object.entries(dados)) if (f.elements[k]) f.elements[k].value = v ?? '';
  atualizarCamposFiscaisKit(dados && dados.tipo === 'kit');
  document.getElementById('modal-prod').hidden = false;
  (dados ? f.elements.nome : f.elements.codigo).focus();
}
// kit não tem dados fiscais próprios (NCM/CFOP/origem/CSOSN/CEST/EAN vêm dos componentes na nota fiscal) — bloqueia e avisa no popup
function atualizarCamposFiscaisKit(ehKit) {
  document.getElementById('fprod-fiscal-aviso').hidden = !ehKit;
  document.querySelectorAll('#fprod .campo-kit-bloqueado').forEach((i) => { i.disabled = !!ehKit; if (ehKit) i.value = ''; });
}
// ---------- produtos: paginação da tabela e barra de rolagem duplicada em cima ----------
function sincronizarScrollTopo(idTopo, idTabela) {
  const topo = document.getElementById(idTopo), wrap = document.getElementById(idTabela);
  if (!topo || !wrap) return;
  const tabela = wrap.querySelector('table'); if (!tabela) return;
  const inner = topo.firstElementChild; if (inner) inner.style.width = tabela.scrollWidth + 'px';
  let sincronizando = false;
  topo.onscroll = () => { if (sincronizando) return; sincronizando = true; wrap.scrollLeft = topo.scrollLeft; sincronizando = false; };
  wrap.onscroll = () => { if (sincronizando) return; sincronizando = true; topo.scrollLeft = wrap.scrollLeft; sincronizando = false; };
}
function paginarProdutos() {
  const linhas = [...document.querySelectorAll('#tab-prod tbody tr[data-busca]')];
  const visiveis = linhas.filter((tr) => tr.dataset.filtrado !== '1');
  const tam = Number(window.__PROD_TAM ?? 20);
  const total = visiveis.length;
  const paginas = tam > 0 ? Math.max(1, Math.ceil(total / tam)) : 1;
  if (!window.__PROD_PAG || window.__PROD_PAG > paginas) window.__PROD_PAG = 1;
  const pag = window.__PROD_PAG;
  const ini = tam > 0 ? (pag - 1) * tam : 0;
  const fim = tam > 0 ? ini + tam : total;
  visiveis.forEach((tr, i) => { tr.hidden = i < ini || i >= fim; });
  linhas.filter((tr) => tr.dataset.filtrado === '1').forEach((tr) => (tr.hidden = true));
  const st = document.getElementById('prod-pag-status');
  if (st) st.textContent = total ? `${ini + 1}–${Math.min(fim, total)} de ${total}` : '0 de 0';
  const ant = document.querySelector('[data-acao="prod-pag-ant"]'), prox = document.querySelector('[data-acao="prod-pag-prox"]');
  if (ant) ant.disabled = pag <= 1;
  if (prox) prox.disabled = tam <= 0 || pag >= paginas;
}
function iniciarProdutos() {
  window.__PROD_PAG = 1;
  const sel = document.getElementById('pf-tam'); if (sel) sel.value = String(window.__PROD_TAM ?? 20);
  filtrarProdutos();
  sincronizarScrollTopo('prod-topo', 'prod-tabela-wrap');
}
// ---------- financeiro: filtros, formulário, baixa, edição, exclusão, histórico e conciliação ----------
function finFiltro(p) { window.__FINF = { ...(window.__FINF || {}), ...p }; rotear(); }
function finAjustarForm() {
  const f = document.getElementById('flanc'); if (!f) return;
  const t = f.tipo.value, novo = !f.id.value;
  f.querySelectorAll('[data-fin]').forEach((el) => { const tags = el.dataset.fin.split(' '); el.hidden = !(tags.includes(t) && (!tags.includes('novo') || novo)); });
}
document.addEventListener('change', async (ev) => {
  const el = ev.target;
  if (el.id === 'cv-marca' && el.value) { const sel = document.getElementById('cv-modelo'); sel.disabled = true; sel.innerHTML = '<option>carregando…</option>'; document.getElementById('cv-anos').innerHTML = '';
    const d = await consultar('veic_modelos', { marca: el.value }, 'cv-res'); sel.disabled = false;
    sel.innerHTML = '<option value="">— escolha —</option>' + (Array.isArray(d) ? d : []).sort((x, y) => String(x.name).localeCompare(y.name)).map((m) => `<option value="${esc(m.id)}">${esc(m.name)}</option>`).join(''); }
  if (el.id === 'cv-modelo' && el.value) { const d = await consultar('veic_anos', { marca: document.getElementById('cv-marca').value, modelo: el.value }, 'cv-res');
    document.getElementById('cv-anos').innerHTML = Array.isArray(d) && d.length ? `<div class="sub-titulo">Anos (nenhum marcado = todos)</div><div class="anos">${d.sort((x, y) => String(y.name).localeCompare(x.name)).map((y) => `<label class="chk"><input type="checkbox" class="cv-ano" value="${esc(y.id)}"> ${esc(y.name)}</label>`).join(' ')}</div>` : ''; }
  if (el.id === 'cmp-tipo') { window.__COMPF = { ...(window.__COMPF || {}), tipo: el.value }; rotear(); }
  if (el.id === 'qual-tipo') { window.__QUALF = { ...(window.__QUALF || {}), tipo: el.value }; rotear(); }
  if (el.id === 'fin-emp') finFiltro({ emp: el.value });
  if (el.id === 'fin-st') finFiltro({ st: el.value });
  if (el.id === 'fin-per') finFiltro({ per: el.value });
  if (el.id === 'fin-cat') finFiltro({ cat: el.value });
  if (el.id === 'fin-tipo') finAjustarForm();
});
document.addEventListener('keydown', (ev) => { if (ev.target.id === 'cmp-busca' && ev.key === 'Enter') { window.__COMPF = { ...(window.__COMPF || {}), busca: ev.target.value }; rotear(); } });
document.addEventListener('keydown', (ev) => { if (ev.target.id === 'qual-busca' && ev.key === 'Enter') { window.__QUALF = { ...(window.__QUALF || {}), busca: ev.target.value }; rotear(); } });
document.addEventListener('keydown', (ev) => { if (ev.target.id === 'fin-busca' && ev.key === 'Enter') finFiltro({ busca: ev.target.value }); });
document.addEventListener('submit', async (ev) => {
  const f = ev.target;
  if (f.id === 'flanc') { ev.preventDefault(); const v = Object.fromEntries(new FormData(f)); v.pago = !!f.pago?.checked;
    if (v.id) { const r = await api('/api/financeiro/acao', { method: 'POST', body: JSON.stringify({ id: v.id, acao: 'editar', aplicar: window.__FIN_APLICAR || 'esta', campos: { descricao: v.descricao, valor: v.valor, vencimento: v.vencimento, categoria: v.categoria, conta: v.conta, pessoa: v.pessoa, documento: v.documento, anexo_url: v.anexo_url, obs: v.obs } }) });
      if (r.erro) return msg('mlanc', r.erro); window.__FIN_APLICAR = null; return rotear(); }
    const r = await api('/api/financeiro/lancamento', { method: 'POST', body: JSON.stringify(v) }); if (r.erro) return msg('mlanc', r.erro); rotear(); }
  if (f.id === 'fconta') { ev.preventDefault(); const r = await api('/api/financeiro/conta', { method: 'POST', body: JSON.stringify(Object.fromEntries(new FormData(f))) }); if (r.erro) return msg('mconta', r.erro); rotear(); }
  if (f.id === 'fcat') { ev.preventDefault(); const r = await api('/api/financeiro/categoria', { method: 'POST', body: JSON.stringify(Object.fromEntries(new FormData(f))) }); if (r.erro) return msg('mcat', r.erro); rotear(); }
  if (f.id === 'fextrato') { ev.preventDefault(); const arq = f.arq.files[0]; if (!arq) return;
    const r = await api('/api/financeiro/extrato', { method: 'POST', body: JSON.stringify({ conta: f.conta.value, texto: await arq.text() }) });
    if (r.erro) return msg('mextrato', r.erro); alert(`Extrato lido: ${r.lidos} linhas, ${r.novos} novas, ${r.conciliados} conciliadas automaticamente.`); finAbrirConc(f.conta.value); }
});
async function finAbrirConc(conta) {
  const el = document.getElementById('fin-conc'); if (!el) return;
  const r = await api('/api/financeiro/extrato?conta=' + conta); if (r.erro) return (el.innerHTML = `<div class="aviso">${esc(r.erro)}</div>`);
  const c = (window.__FIN.contas || []).find((x) => x.id === conta) || {};
  const sug = {}; (r.sugestoes || []).forEach((s) => { (sug[s.extrato] ||= []).push(s); });
  const cats = (window.__FIN.categorias || []);
  el.innerHTML = `<div class="bloco"><h2>Conciliação — ${esc(c.nome || '')}</h2><div class="sub-titulo">Envie o extrato do banco (OFX, ou CSV com data;descrição;valor). O portal casa sozinho o que tem um único lançamento com o mesmo valor e data próxima; o resto você confirma aqui. Saldo no portal: <b>${brl(c.saldo)}</b>.</div>
    <form id="fextrato" class="form-cert"><input type="hidden" name="conta" value="${esc(conta)}"><label>Arquivo do extrato<input type="file" name="arq" accept=".ofx,.csv,.txt" required></label><button class="btn primario">Importar</button><div id="mextrato"></div></form>
    <div class="tabela"><table class="sem-ordem"><thead><tr><th>Data</th><th>Descrição no banco</th><th>Valor</th><th>Situação</th><th></th></tr></thead><tbody>
    ${(r.extrato || []).map((x) => `<tr><td>${dt(x.data).slice(0, 10)}</td><td>${esc(x.descricao || '')}</td><td class="${x.valor < 0 ? 'neg' : ''}">${brl(x.valor)}</td>
      <td>${x.status === 'conciliado' ? `<span class="pill ok">conciliado</span><br><small>${esc(x.lanc_desc || '')}</small>` : x.status === 'ignorado' ? '<span class="pill">ignorado</span>' : '<span class="pill alerta">a conciliar</span>'}</td>
      <td class="acoes">${x.status === 'pendente' ? `${(sug[x.id] || []).map((s) => `<button class="btn" data-acao="fin-conc" data-a="conciliar" data-x="${x.id}" data-l="${s.lancamento}" data-conta="${esc(conta)}">Casar com: ${esc(s.descricao.slice(0, 40))} (${dt(s.vencimento).slice(0, 5)})</button>`).join(' ')}
        <button class="btn" data-acao="fin-conc" data-a="criar" data-x="${x.id}" data-conta="${esc(conta)}" data-desc="${esc(x.descricao || '')}">Criar lançamento</button> <button class="btn" data-acao="fin-conc" data-a="ignorar" data-x="${x.id}" data-conta="${esc(conta)}">Ignorar</button>`
        : `<button class="btn" data-acao="fin-conc" data-a="desfazer" data-x="${x.id}" data-conta="${esc(conta)}">Desfazer</button>`}</td></tr>`).join('') || '<tr><td colspan="5" class="vazio">Nenhum extrato importado nesta conta.</td></tr>'}
    </tbody></table></div><small>Categorias para "Criar lançamento": a escolha é perguntada na hora.</small></div>`;
  window.__FIN_CATS = cats; el.scrollIntoView({ behavior: 'smooth' });
}
document.addEventListener('click', async (ev) => {
  const b = ev.target.closest('[data-acao]'); if (!b) return;
  const a = b.dataset.acao, L = (window.__FIN?.lancamentos || []);
  if (a === 'fin-aba') finFiltro({ aba: b.dataset.v });
  if (a === 'fin-extrato') finAbrirConc(b.dataset.id);
  if (a === 'fin-conta-editar') { const c = JSON.parse(b.dataset.j), f = document.getElementById('fconta'); if (!f) return; f.closest('details').open = true;
    Object.entries({ id: c.id, empresa: c.empresa, nome: c.nome, tipo: c.tipo, saldo_inicial: c.saldo_inicial, saldo_inicial_em: String(c.saldo_inicial_em).slice(0, 10) }).forEach(([k, v]) => { if (f[k]) f[k].value = v; }); f.scrollIntoView({ behavior: 'smooth' }); }
  if (a === 'fin-baixar') { const l = L.find((x) => x.id === b.dataset.id); if (!l) return;
    const contas = (window.__FIN.contas || []).filter((c) => c.ativo && c.empresa === l.empresa);
    if (!contas.length && !l.conta) return alert('Crie antes uma conta desta empresa (Mercado Pago, banco ou caixa).');
    const escolha = l.conta || (contas.length === 1 ? contas[0].id : prompt('Em qual conta?\n' + contas.map((c, i) => `${i + 1} - ${c.nome}`).join('\n'), '1'));
    const contaId = l.conta || (contas.length === 1 ? contas[0].id : contas[Number(escolha) - 1]?.id); if (!contaId) return;
    const data = prompt('Data do pagamento/recebimento (AAAA-MM-DD):', new Date().toISOString().slice(0, 10)); if (!data) return;
    const valor = prompt('Valor pago/recebido (R$):', String(l.valor).replace('.', ',')); if (!valor) return;
    const r = await api('/api/financeiro/acao', { method: 'POST', body: JSON.stringify({ id: l.id, acao: 'baixar', conta: contaId, pago_em: data, valor_pago: valor }) }); if (r.erro) return alert(r.erro); rotear(); }
  if (a === 'fin-acao') { const acao = b.dataset.a; let aplicar = 'esta';
    if (acao === 'excluir') { if (b.dataset.grupo) { const resp = prompt('Este lançamento se repete. Excluir:\n1 - só este\n2 - este e os próximos', '1'); if (!resp) return; aplicar = resp.trim() === '2' ? 'proximas' : 'esta'; } else if (!confirm('Excluir este lançamento? Fica registrado no histórico.')) return; }
    if (acao === 'estornar' && !confirm('Estornar o pagamento/recebimento? Ele volta a ficar em aberto.')) return;
    const motivo = acao === 'excluir' ? prompt('Motivo (opcional):', '') : null;
    const r = await api('/api/financeiro/acao', { method: 'POST', body: JSON.stringify({ id: b.dataset.id, acao, aplicar, motivo }) }); if (r.erro) return alert(r.erro); rotear(); }
  if (a === 'fin-editar') { const l = L.find((x) => x.id === b.dataset.id), f = document.getElementById('flanc'); if (!l || !f) return;
    if (l.grupo) { const resp = prompt('Este lançamento se repete. Alterar:\n1 - só este\n2 - este e os próximos (valor, categoria e conta)', '1'); if (!resp) return; window.__FIN_APLICAR = resp.trim() === '2' ? 'proximas' : 'esta'; }
    Object.entries({ id: l.id, tipo: l.tipo, empresa: l.empresa, descricao: l.descricao, valor: String(l.valor).replace('.', ','), vencimento: String(l.vencimento).slice(0, 10), categoria: l.categoria || '', conta: l.conta || '', pessoa: l.pessoa || '', documento: l.documento || '', anexo_url: l.anexo_url || '', obs: l.obs || '' }).forEach(([k, v]) => { if (f[k]) f[k].value = v; });
    f.tipo.disabled = true; f.empresa.disabled = true; document.getElementById('fin-form-tit').textContent = 'Alterar lançamento'; f.querySelector('[data-acao="fin-cancelar-edicao"]').hidden = false; finAjustarForm(); f.scrollIntoView({ behavior: 'smooth' }); }
  if (a === 'fin-cancelar-edicao') rotear();
  if (a === 'fin-hist') { const tr = document.getElementById('fin-hist-' + b.dataset.id); if (!tr) return; if (!tr.hidden) { tr.hidden = true; return; }
    const h = await api('/api/financeiro/historico?id=' + b.dataset.id); tr.hidden = false;
    tr.firstElementChild.innerHTML = `<ul class="recl-hist">${(h || []).map((x) => `<li><small>${dt(x.em)}</small> · <b>${esc(x.acao)}</b> ${x.por ? '· ' + esc(x.por) : '· automático'}${x.motivo ? ' · ' + esc(x.motivo) : ''}${x.antes ? `<br><small>antes: ${esc(JSON.stringify(x.antes))}</small>` : ''}${x.depois ? `<br><small>depois: ${esc(JSON.stringify(x.depois))}</small>` : ''}</li>`).join('') || '<li>Sem histórico.</li>'}</ul>`; }
  if (a === 'fin-conc') { const corpo = { extrato: b.dataset.x, acao: b.dataset.a, lancamento: b.dataset.l };
    if (b.dataset.a === 'criar') { const cats = window.__FIN_CATS || []; const d = prompt('Descrição do lançamento:', b.dataset.desc || ''); if (d === null) return;
      const c = prompt('Categoria (número, ou vazio):\n' + cats.map((x, i) => `${i + 1} - ${x.nome}`).join('\n'), ''); corpo.descricao = d; corpo.categoria = c ? cats[Number(c) - 1]?.id : null; }
    const r = await api('/api/financeiro/conciliar', { method: 'POST', body: JSON.stringify(corpo) }); if (r.erro) return alert(r.erro);
    const cnt = b.dataset.conta; await rotear(); finAbrirConc(cnt); }
});
// ---------- regras fiscais por operação ----------
document.addEventListener('click', async (ev) => {
  const b = ev.target.closest('[data-acao="rg-salvar"],[data-acao="rg-padrao"]'); if (!b) return;
  const emp = b.dataset.emp, op = b.dataset.op;
  const v = {}; document.querySelectorAll(`.rg-in[data-emp="${emp}"][data-op="${op}"]`).forEach((i) => { v[i.dataset.c] = i.value.trim(); });
  if (b.dataset.acao === 'rg-padrao' && !confirm('Voltar esta operação para o CFOP padrão?')) return;
  const r = await api('/api/fiscal/regras', { method: 'POST', body: JSON.stringify({ empresa: emp, operacao: op, ...v, padrao: b.dataset.acao === 'rg-padrao' }) });
  if (r.erro) return msg('mrg-' + emp, r.erro); rotear();
});
// ---------- notas recebidas (Distribuição DF-e) ----------
function filtrarDfe() {
  const b = (document.getElementById('dfe-busca')?.value || '').toLowerCase().trim(), m = document.getElementById('dfe-man')?.value || '', l = document.getElementById('dfe-lanc')?.value || '';
  document.querySelectorAll('#tab-dfe tbody tr[data-busca]').forEach((tr) => { tr.hidden = (b && !tr.dataset.busca.includes(b)) || (m && tr.dataset.man !== m) || (l && tr.dataset.lanc !== l); });
}
document.addEventListener('input', (ev) => { if (ev.target.id === 'dfe-busca') filtrarDfe(); });
document.addEventListener('change', (ev) => { if (['dfe-man', 'dfe-lanc'].includes(ev.target.id)) filtrarDfe(); });
document.addEventListener('click', async (ev) => {
  const b = ev.target.closest('[data-acao]'); if (!b) return;
  const a = b.dataset.acao;
  if (a === 'dfe-buscar') { b.disabled = true; msg('mdfe-' + b.dataset.emp, 'Perguntando à SEFAZ Nacional…', true);
    const r = await api('/api/dfe/consultar', { method: 'POST', body: JSON.stringify({ empresa: b.dataset.emp }) });
    if (r.erro) { b.disabled = false; return msg('mdfe-' + b.dataset.emp, r.erro); }
    if (r.espera) return msg('mdfe-' + b.dataset.emp, 'Ainda não liberado: a próxima busca fica liberada às ' + new Date(r.espera).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }) + '.');
    alert(`${r.novos ? r.novos + ' nota(s) nova(s).' : 'Nenhuma nota nova.'}\nSEFAZ: ${r.cStat || ''} ${r.xMotivo || ''}\nPróxima busca liberada às ${new Date(r.proxima).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}.`); rotear(); }
  if (a === 'dfe-man') {
    const txt = { ciencia: 'Dar CIÊNCIA desta nota na SEFAZ?\n\nA ciência só diz que você sabe que a nota existe e libera o XML completo. Depois dela, a SEFAZ espera uma resposta final (confirmar a operação ou operação não realizada) dentro do prazo.',
      confirmacao: 'CONFIRMAR a operação desta nota na SEFAZ?\n\nDiz que a compra aconteceu e a mercadoria chegou. É a resposta final.',
      nao_realizada: 'Registrar OPERAÇÃO NÃO REALIZADA na SEFAZ?\n\nUse quando a nota é sua, mas a compra não aconteceu (mercadoria recusada ou devolvida sem nota). É a resposta final.',
      desconhecimento: 'DESCONHECER esta nota na SEFAZ?\n\nUse quando a nota não é sua (você não fez essa compra). É a resposta final.' }[b.dataset.tipo];
    if (!confirm(txt)) return;
    let just = '';
    if (b.dataset.tipo === 'nao_realizada') { just = prompt('Justificativa (mínimo 15 letras):'); if (just === null) return; if (just.trim().length < 15) return alert('A justificativa precisa de pelo menos 15 letras.'); }
    b.disabled = true;
    const r = await api('/api/dfe/manifestar', { method: 'POST', body: JSON.stringify({ id: b.dataset.id, tipo: b.dataset.tipo, justificativa: just }) });
    if (r.erro) { b.disabled = false; return alert(r.erro); }
    alert('Registrado na SEFAZ.' + (r.xml_baixado ? '\nXML completo baixado.' : r.aviso ? '\n' + r.aviso : '')); rotear(); }
  if (a === 'dfe-baixar') { b.disabled = true; const r = await api('/api/dfe/baixar', { method: 'POST', body: JSON.stringify({ id: b.dataset.id }) }); b.disabled = false; if (r.erro) return alert(r.erro); rotear(); }
  if (a === 'dfe-xml') { const r = await api('/api/dfe/xml?id=' + b.dataset.id); if (r.erro) return alert(r.erro);
    const u = URL.createObjectURL(new Blob([r.xml], { type: 'application/xml' })); const l = document.createElement('a'); l.href = u; l.download = r.chave + '-nfe.xml'; l.click(); setTimeout(() => URL.revokeObjectURL(u), 2000); }
  if (a === 'dfe-lancar') { sessionStorage.setItem('pp_xml_pend', b.dataset.id); location.hash = '#estoque'; }
  if (a === 'dfe-devolver') { sessionStorage.setItem('pp_dev_forn', b.dataset.chave); location.hash = '#notas'; }
});
// ---------- notas fiscais: formulário de emissão, filtros, séries, cancelamento e inutilização ----------
function nfLinhaCompra(i) {
  const ro = (c, v, sz) => `<input data-c="${c}" value="${esc(v ?? '')}" size="${sz}" readonly tabindex="-1" class="ro">`;
  const imp = [i.tem_icms && 'ICMS', i.tem_st && 'ICMS-ST', i.tem_ipi && 'IPI'].filter(Boolean).join(', ');
  return `<tr><td><input type="hidden" data-c="nItem" value="${i.nItem}"><input data-c="sku" value="${esc(i.sku || '')}" size="10" title="SKU do estoque que vai dar baixa"></td><td>${ro('cProd', i.cProd, 10)}</td>
    <td>${ro('xProd', i.xProd, 28)}<br><small>comprado ${n(i.qtd)} · já devolvido ${n(i.ja_devolvido)} · pode devolver <b>${n(i.disponivel)}</b>${imp ? ' · repete ' + imp + ' da compra' : ''}</small></td>
    <td>${ro('ncm', i.ncm, 8)}</td><td>${ro('cfop', '5202', 4)}</td><td>${ro('orig', i.orig, 2)}</td>
    <td><input data-c="qtd" value="0" size="4" inputmode="decimal" data-max="${i.disponivel}"></td><td>${ro('vUn', i.vUn, 8)}</td><td class="nf-tot"></td><td></td></tr>`;
}
function nfLinha(i = {}) {
  return `<tr><td><input data-c="sku" value="${esc(i.sku || '')}" size="10"></td><td><input data-c="cProd" value="${esc(i.cProd || '')}" size="10" required></td><td><input data-c="xProd" value="${esc(i.xProd || '')}" size="28" required></td>
    <td><input data-c="ncm" value="${esc(i.ncm || '')}" size="8" inputmode="numeric" ${i.falta_ncm ? 'class="falta" title="Produto sem NCM no cadastro"' : ''}></td><td><input data-c="cfop" value="${esc(i.cfop || '5102')}" size="4" inputmode="numeric" ${i.falta_cfop ? 'class="falta" title="Produto sem CFOP de venda no cadastro: usando o da regra"' : ''}></td>
    <td><select data-c="orig">${[0, 1, 2, 3, 4, 5, 6, 7, 8].map((o) => `<option ${Number(i.orig || 0) === o ? 'selected' : ''}>${o}</option>`).join('')}</select></td>
    <td><input data-c="qtd" value="${esc(i.qtd ?? 1)}" size="4" inputmode="decimal"></td><td><input data-c="vUn" value="${esc(i.vUn ?? '')}" size="8" inputmode="decimal"></td><td class="nf-tot"></td><td><button class="btn" type="button" data-acao="nf-item-menos" title="Tirar item">×</button></td></tr>`;
}
function nfItens() {
  return [...document.querySelectorAll('#nf-itens tbody tr')].map((tr) => Object.fromEntries([...tr.querySelectorAll('[data-c]')].map((i) => [i.dataset.c, i.value.trim()]))).filter((i) => i.cProd || i.xProd);
}
function nfTotal() {
  const f = document.getElementById('fnota'); if (!f) return;
  let soma = 0;
  document.querySelectorAll('#nf-itens tbody tr').forEach((tr) => { const q = Number((tr.querySelector('[data-c=qtd]')?.value || '0').replace(',', '.')), v = Number((tr.querySelector('[data-c=vUn]')?.value || '0').replace(',', '.')); const t = q * v; soma += t; const c = tr.querySelector('.nf-tot'); if (c) c.textContent = brl(t); });
  const fr = Number(String(f.frete.value || 0).replace(',', '.')), ds = Number(String(f.desconto.value || 0).replace(',', '.'));
  const tot = soma + fr - ds, pg = f.dataset.pago ? Number(f.dataset.pago) : null;
  // a nota de venda tem de fechar com o valor pago pelo comprador (frete pago por ele incluído)
  const conf = pg == null ? '' : Math.abs(tot - pg) < 0.005
    ? ' · <span class="pill ok">confere com o valor pago pelo comprador</span>'
    : ` · <span class="pill alerta">o comprador pagou ${brl(pg)} — diferença de ${brl(tot - pg)}</span>`;
  document.getElementById('nf-total').innerHTML = `Produtos ${brl(soma)} + frete ${brl(fr)} − desconto ${brl(ds)} = <b>Total da nota ${brl(tot)}</b>${conf}`;
}
function nfSerieAuto() {
  const f = document.getElementById('fnota'); if (!f || f.serie.dataset.manual) return;
  let ss = []; try { ss = JSON.parse(f.dataset.series || '[]'); } catch {}
  const uso = f.tipo.value === 'avulsa' ? 'avulsa' : ['devolucao', 'devolucao_fornecedor'].includes(f.tipo.value) ? 'devolucao' : 'venda';
  const lista = ss.filter((x) => String(x.empresa) === String(f.empresa.value) && String(x.ambiente) === String(f.dataset.amb));
  const s = lista.find((x) => x.uso === uso) || lista.find((x) => x.uso === 'todas');
  f.serie.value = s ? s.serie : '';
}
function nfAjustarForm() {
  const f = document.getElementById('fnota'); if (!f) return;
  const t = f.tipo.value;
  nfSerieAuto();
  if (t !== 'venda') f.dataset.pago = ''; // o valor pago pelo comprador só vale para a nota de venda de um pedido
  f.querySelectorAll('[data-nf]').forEach((el) => { el.hidden = !el.dataset.nf.split(' ').includes(t); });
  const tb = document.querySelector('#nf-itens tbody');
  const modoCompra = t === 'devolucao_fornecedor', eraCompra = tb.dataset.modo === 'compra';
  if (modoCompra !== eraCompra) { tb.innerHTML = ''; tb.dataset.modo = modoCompra ? 'compra' : ''; if (!modoCompra) f.compra_chave.value = ''; }
  f.querySelector('[data-acao="nf-item-mais"]').hidden = modoCompra;
  f.querySelectorAll('.grade-form input').forEach((i) => { i.readOnly = modoCompra; });
  if (!modoCompra && !tb.querySelector('tr')) tb.insertAdjacentHTML('beforeend', nfLinha());
  nfTotal();
}
function cadResultado(r) {
  if (!r.cadastros || !r.cadastros.length) return `<p class="vazio">${esc(r.cStat)} · ${esc(r.xMotivo || 'Nada encontrado.')}</p>`;
  return `<div class="tabela"><table class="sem-ordem"><thead><tr><th>IE</th><th>Nome</th><th>Situação</th><th>NF-e</th><th>Regime</th><th>Endereço</th></tr></thead><tbody>${r.cadastros.map((c) => `<tr><td>${esc(c.ie)}<br><small>${esc(c.cnpj || c.cpf)} · ${esc(c.uf)}</small></td><td>${esc(c.nome)}${c.fantasia ? `<br><small>${esc(c.fantasia)}</small>` : ''}</td><td>${esc(c.situacao)}${c.baixa ? `<br><small>baixa ${esc(c.baixa)}</small>` : ''}</td><td>${esc(c.nfe)}</td><td>${esc(c.regime)}</td><td><small>${esc([c.endereco.xLgr, c.endereco.nro, c.endereco.xBairro, c.endereco.xMun, c.endereco.CEP].filter(Boolean).join(', '))}</small></td></tr>`).join('')}</tbody></table></div><small>${r.cache ? 'Consulta das últimas 24 h, guardada no portal.' : 'Consultado agora na SEFAZ.'}</small>`;
}
async function nfCep(f) {
  const cep = (f.d_CEP.value || '').replace(/\D/g, ''); if (cep.length !== 8) return;
  try { const c = await (await fetch(`https://viacep.com.br/ws/${cep}/json/`)).json(); if (c.erro) return;
    f.d_xLgr.value = f.d_xLgr.value || c.logradouro || ''; f.d_xBairro.value = f.d_xBairro.value || c.bairro || ''; f.d_xMun.value = c.localidade || f.d_xMun.value; f.d_UF.value = c.uf || f.d_UF.value; f.d_cMun.value = c.ibge || ''; } catch {}
}
function nfPreencherDest(d) {
  const f = document.getElementById('fnota'); if (!f || !d) return;
  const e = d.end || {};
  Object.entries({ d_doc: d.doc, d_xNome: d.xNome, d_ie: d.ie, d_email: d.email, d_CEP: e.CEP, d_xLgr: e.xLgr, d_nro: e.nro, d_xCpl: e.xCpl, d_xBairro: e.xBairro, d_xMun: e.xMun, d_UF: e.UF, d_cMun: e.cMun })
    .forEach(([k, v]) => { if (f[k] && v != null) f[k].value = v; });
}
function filtrarNotas() {
  const b = (document.getElementById('nf-busca')?.value || '').toLowerCase().trim(), st = document.getElementById('nf-st')?.value || '', tp = document.getElementById('nf-tp')?.value || '';
  const amb = document.getElementById('nf-amb')?.value || '', emp = document.getElementById('nf-emp')?.value || '';
  document.querySelectorAll('#tab-nf tbody tr[data-busca]').forEach((tr) => { tr.hidden = (b && !tr.dataset.busca.includes(b)) || (st && tr.dataset.st !== st) || (tp && tr.dataset.tp !== tp) || (amb && tr.dataset.amb !== amb) || (emp && tr.dataset.emp !== emp); });
}
document.addEventListener('input', (ev) => {
  if (ev.target.id === 'nf-busca') filtrarNotas();
  if (ev.target.closest('#nf-itens') || ['frete', 'desconto'].includes(ev.target.name)) nfTotal();
});
document.addEventListener('change', async (ev) => {
  const el = ev.target;
  if (['nf-st', 'nf-tp', 'nf-amb', 'nf-emp'].includes(el.id)) filtrarNotas();
  if (el.id === 'nf-tipo') nfAjustarForm();
  if (el.name === 'empresa' && el.closest('#fnota')) nfSerieAuto();
  if (el.name === 'serie' && el.closest('#fnota')) { if (el.value) el.dataset.manual = '1'; else { delete el.dataset.manual; nfSerieAuto(); } }
  if (el.name === 'd_CEP' && el.closest('#fnota')) await nfCep(el.form);
});
document.addEventListener('submit', async (ev) => {
  const f = ev.target;
  if (f.id === 'fnota') { ev.preventDefault();
    const v = Object.fromEntries(new FormData(f));
    const dest = { doc: v.d_doc, xNome: v.d_xNome, ie: v.d_ie, email: v.d_email, end: { CEP: v.d_CEP, xLgr: v.d_xLgr, nro: v.d_nro, xCpl: v.d_xCpl, xBairro: v.d_xBairro, xMun: v.d_xMun, UF: v.d_UF, cMun: v.d_cMun } };
    let itens = nfItens();
    if (v.tipo === 'devolucao_fornecedor') {
      if (!v.compra_chave) return msg('mnota', 'Abra a nota de compra primeiro.');
      itens = itens.filter((i) => Number(String(i.qtd).replace(',', '.')) > 0);
      const passou = [...document.querySelectorAll('#nf-itens [data-max]')].find((x) => Number(x.value.replace(',', '.')) > Number(x.dataset.max));
      if (passou) return msg('mnota', `Quantidade acima do que ainda pode ser devolvido (máx. ${passou.dataset.max}).`);
      if (!itens.length) return msg('mnota', 'Informe a quantidade a devolver em ao menos um item.');
    }
    const corpo = { tipo: v.tipo, empresa: v.empresa, serie: v.serie, pedido: v.tipo === 'venda' ? v.pedido : undefined, loja: v.tipo === 'venda' ? v.loja : undefined, ref_chave: v.tipo === 'devolucao_fornecedor' ? v.compra_chave : v.ref_chave, ie_fornecedor: v.ie_fornecedor, natOp: v.natOp, tpNF: v.tpNF, finNFe: v.finNFe,
      dest, itens, frete: String(v.frete || 0).replace(',', '.'), desconto: String(v.desconto || 0).replace(',', '.'), infCpl: v.infCpl, mexer_estoque: !!f.mexer_estoque.checked };
    const amb = f.dataset.amb === '1' ? 'PRODUÇÃO (vale de verdade)' : 'homologação (teste)';
    if (!confirm(`Emitir nota de ${({ devolucao: 'devolução de venda', devolucao_fornecedor: 'devolução ao fornecedor' })[v.tipo] || v.tipo} em ${amb}?\n\nDestinatário: ${v.d_xNome}\n${itens.length} item(ns)\n${document.getElementById('nf-total').textContent}`)) return;
    const bt = f.querySelector('button[type=submit]'); bt.disabled = true; msg('mnota', 'Montando, assinando e enviando para a SEFAZ-SP…', true);
    let r = await api('/api/nfe/emitir', { method: 'POST', body: JSON.stringify(corpo) });
    if (r.duplicada && confirm(r.erro + '\n\nEmitir mesmo assim?')) { corpo.forcar = true; r = await api('/api/nfe/emitir', { method: 'POST', body: JSON.stringify(corpo) }); }
    // nota com valor diferente do que o comprador pagou: só sai com confirmação explícita
    if (r.divergencia_valor && confirm(r.erro + '\n\nEmitir assim mesmo?\n\nA nota vai sair com valor diferente do que o comprador pagou. O Mercado Livre pode recusar a importação (e travar o envio) ou pedir nota complementar.')) { corpo.forcar_valor = true; r = await api('/api/nfe/emitir', { method: 'POST', body: JSON.stringify(corpo) }); }
    bt.disabled = false;
    // conexão caiu no envio: a nota pode ter sido autorizada; consulta sozinho (até 3 vezes) antes de devolver a tela
    if (r.erro && r.id) {
      for (let i = 1; i <= 3; i++) {
        msg('mnota', `Sem resposta da SEFAZ. Consultando se a nota foi autorizada (${i}/3)…`, true);
        await new Promise((ok) => setTimeout(ok, 4000));
        const c = await api('/api/nfe/consultar', { method: 'POST', body: JSON.stringify({ id: r.id }) });
        if (c.erro) continue;
        alert(c.mensagem + (c.estoque ? '\nEstoque: ' + c.estoque : '') + (c.enviada_ml ? '\nMercado Livre: ' + c.enviada_ml : ''));
        return rotear();
      }
      return msg('mnota', r.erro + ' A consulta automática também não teve resposta: use "Consultar na SEFAZ" na lista de notas.');
    }
    if (r.erro) return msg('mnota', r.erro);
    if (r.status !== 'autorizada') return msg('mnota', `Rejeitada pela SEFAZ: ${r.cStat} — ${r.xMotivo}. Corrija e emita de novo (o número ${r.numero} fica livre para reenviar).`);
    alert(`Nota ${r.serie}/${r.numero} autorizada (${r.ambiente === 1 ? 'produção' : 'homologação'}).\nProtocolo ${r.protocolo}${r.estoque ? '\nEstoque: ' + r.estoque : ''}${r.enviada_ml ? '\nMercado Livre: ' + r.enviada_ml : ''}`);
    // veio do botão do Despachar: volta para lá
    let volta = null; try { volta = sessionStorage.getItem('pp_nf_volta'); sessionStorage.removeItem('pp_nf_volta'); } catch {}
    if (volta && String(volta) === String(corpo.pedido || f.pedido?.value || '').replace(/\D/g, '')) { if (location.hash === '#despachar') rotear(); else location.hash = '#despachar'; } else rotear(); }
  if (f.id === 'fserie') { ev.preventDefault();
    const v = Object.fromEntries(new FormData(f)); v.ativa = !!f.ativa.checked;
    const r = await api('/api/nfe/series', { method: 'POST', body: JSON.stringify(v) }); if (r.erro) return msg('mserie', r.erro); rotear(); }
  if (f.id === 'finut') { ev.preventDefault();
    const v = Object.fromEntries(new FormData(f));
    if (!confirm(`Inutilizar a série ${v.serie}, números ${v.de}${v.ate && v.ate !== v.de ? ' a ' + v.ate : ''}? Não dá para desfazer.`)) return;
    const r = await api('/api/nfe/inutilizar', { method: 'POST', body: JSON.stringify(v) }); if (r.erro) return msg('minut', r.erro); rotear(); }
});
document.addEventListener('click', async (ev) => {
  const b = ev.target.closest('[data-acao]'); if (!b) return;
  const a = b.dataset.acao;
  if (a === 'nf-item-mais') { document.querySelector('#nf-itens tbody').insertAdjacentHTML('beforeend', nfLinha()); nfTotal(); }
  if (a === 'nf-item-menos') { b.closest('tr').remove(); nfTotal(); }
  if (a === 'msg-enviar') { ev.preventDefault(); const ta = document.querySelector(`[data-msg-txt="${CSS.escape(b.dataset.id)}"]`); const t = (ta && ta.value || '').trim();
    if (t.length < 2) return alert('Escreva a mensagem.');
    if (!confirm('Enviar esta mensagem ao comprador do pedido ' + b.dataset.id + '?\n\n' + t + '\n\nDepois de enviada, não dá para apagar.')) return;
    const r = await api('/api/pedidos/mensagens/responder', { method: 'POST', body: JSON.stringify({ pedido: b.dataset.id, texto: t }) });
    if (r.erro) return alert(r.erro); if (ta) ta.value = ''; alert(r.aviso || 'Enviada para a fila.'); return; }
  if (a === 'etq-abrir') {
    ev.preventDefault();
    const texto = b.textContent, win = window.open('', '_blank');
    if (win) win.document.write('<p style="font-family:sans-serif">Buscando a etiqueta…</p>');
    b.textContent = 'Buscando…';
    const falha = (m) => { if (win) win.close(); b.textContent = texto; alert(m); };
    const r = await api('/api/etiqueta/pedir', { method: 'POST', body: JSON.stringify({ pedido: b.dataset.id }) });
    if (r.erro) return falha(r.erro);
    for (let i = 0; i < 40; i++) {
      const g = await api('/api/etiqueta?pedido=' + encodeURIComponent(b.dataset.id));
      if (g.erro) return falha(g.erro);
      if (g.pronto) {
        const bin = atob(g.pdf), bytes = new Uint8Array(bin.length); for (let k = 0; k < bin.length; k++) bytes[k] = bin.charCodeAt(k);
        const url = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
        if (win) win.location = url; else window.open(url, '_blank');
        b.textContent = 'Reimprimir etiqueta';
        return;
      }
      await new Promise((res) => setTimeout(res, 3000));
    }
    return falha('A etiqueta ainda está sendo buscada. Tente de novo em instantes.');
  }
  if (a === 'op-estado') { ev.preventDefault(); const r = await api('/api/pedidos/operacao', { method: 'POST', body: JSON.stringify({ pedido: b.dataset.id, evento: b.dataset.ev }) }); if (r.erro) return alert(r.erro); if (b.dataset.ev === 'entregue') { const w = window.open('https://vendedores.mercadolivre.com.br/vendas/' + encodeURIComponent(b.dataset.id) + '/detalhe', '_blank', 'noopener'); if (!w) alert('Entrega registrada no portal. Agora abra o pedido no Mercado Livre e clique em Avisar entrega (o navegador bloqueou a abertura automática).'); } rotear(); return; }
  if (a === 'msg-atualizar') { ev.preventDefault(); b.textContent = 'Buscando… volte em 1 minuto'; b.setAttribute('aria-disabled', 'true'); api('/api/pedidos/mensagens/atualizar', { method: 'POST', body: JSON.stringify({ pedido: b.dataset.id }) }).then((r) => { if (r && r.erro) alert(r.erro); }); return; }
  if (a === 'nf-do-pedido') { try { sessionStorage.setItem('pp_nf_pedido', b.dataset.id); sessionStorage.setItem('pp_nf_volta', b.dataset.id); } catch {} }
  if (a === 'nf-pedido') { const f = document.getElementById('fnota'); const id = f.pedido.value.replace(/\D/g, ''); if (!id) return msg('mnota', 'Informe o número do pedido.');
    const r = await api('/api/nfe/pedido?id=' + id); if (r.erro) return msg('mnota', r.erro);
    if (r.empresa && f.empresa.querySelector(`option[value="${r.empresa}"]`)) f.empresa.value = r.empresa; nfSerieAuto();
    f.loja.value = r.loja; document.querySelector('#nf-itens tbody').innerHTML = r.itens.map(nfLinha).join('');
    // frete pago pelo comprador e desconto/cupom vêm do pedido, para a nota fechar com o valor que ele pagou
    f.frete.value = Number(r.frete || 0).toFixed(2).replace('.', ','); f.desconto.value = Number(r.desconto || 0).toFixed(2).replace('.', ',');
    f.dataset.pago = r.pago == null ? '' : String(r.pago);
    document.getElementById('nf-pedinfo').innerHTML = `${esc(r.apelido)} · produtos ${brl(r.total)}${r.pago != null ? ` · pago pelo comprador <b>${brl(r.pago)}</b>` : ' · <b>valor pago ainda não sincronizado</b>'}${r.frete ? ` · frete do comprador ${brl(r.frete)}` : ''}${r.acrescimo ? ` · <b>acréscimo de ${brl(r.acrescimo)} (juros do parcelamento): lance antes de emitir</b>` : ''}${r.nota_existente ? ` · <b>já tem a nota ${esc(r.nota_existente.numero)}</b>` : ''}${r.itens.some((i) => i.falta_ncm) ? ' · <b>produto sem NCM: preencha</b>' : ''}`;
    nfTotal();
    if (r.dest) { nfPreencherDest(r.dest); await nfCep(f); return msg('mnota', 'Itens e dados do comprador carregados do pedido. Confira o destinatário antes de emitir.', true); }
    msg('mnota', 'Itens carregados. Buscando os dados do comprador no Mercado Livre…', true);
    for (let k = 0; k < 24 && r.aguardando; k++) {
      await new Promise((ok) => setTimeout(ok, 5000));
      if (f.pedido.value.replace(/\D/g, '') !== id) return;
      const r2 = await api('/api/nfe/pedido?id=' + id); if (r2.erro) return msg('mnota', r2.erro);
      if (r2.dest) { nfPreencherDest(r2.dest); await nfCep(f); return msg('mnota', 'Itens e dados do comprador carregados do pedido. Confira o destinatário antes de emitir.', true); }
    }
    msg('mnota', 'Os dados do comprador ainda não chegaram do Mercado Livre. Clique em Buscar pedido de novo em um minuto, ou preencha o destinatário.'); }
  if (a === 'nf-reenviar-ml') { b.disabled = true; msg('mpendml', 'Enfileirando o reenvio…', true);
    const r = await api('/api/nfe/reenviar-ml', { method: 'POST', body: JSON.stringify({ id: b.dataset.id }) });
    b.disabled = false;
    return msg('mpendml', r.erro ? r.erro : `Nota ${r.nota} (pedido ${r.pedido}): ${r.resultado}`, !r.erro); }
  if (a === 'nf-buscar-ie') { const f = document.getElementById('fnota'); const doc = (f.d_doc?.value || '').replace(/\D/g, ''), uf = (f.d_UF?.value || 'SP').toUpperCase();
    if (!doc) return msg('mnota', 'Abra a nota de compra ou informe o CNPJ do fornecedor antes.');
    b.disabled = true; const r = await api('/api/fiscal/cadastro', { method: 'POST', body: JSON.stringify({ doc, uf, empresa: f.empresa?.value }) }); b.disabled = false;
    if (r.erro) return msg('mnota', r.erro);
    const c = (r.cadastros || []).find((x) => x.cSit === '1') || (r.cadastros || [])[0];
    if (!c || !c.ie) return msg('mnota', `A SEFAZ não encontrou inscrição estadual para este CNPJ em ${uf} (${r.cStat} · ${r.xMotivo}).`);
    f.ie_fornecedor.value = c.ie; if (f.d_ie) f.d_ie.value = c.ie;
    msg('mnota', `IE ${c.ie} (${c.situacao}${c.nfe ? ', NF-e ' + c.nfe : ''}) preenchida pela SEFAZ.`, true); }
  if (a === 'nf-compra') { const f = document.getElementById('fnota'); const arq = document.getElementById('nf-compra-xml').files[0], ch = document.getElementById('nf-compra').value;
    if (!arq && !ch) return msg('mnota', 'Escolha a nota de compra ou envie o XML.');
    const r = await api('/api/nfe/compra', { method: 'POST', body: JSON.stringify(arq ? { xml: await arq.text() } : { chave: ch }) }); if (r.erro) return msg('mnota', r.erro);
    f.compra_chave.value = r.chave; nfPreencherDest(r.fornecedor);
    const tb = document.querySelector('#nf-itens tbody'); tb.dataset.modo = 'compra'; tb.innerHTML = r.itens.map(nfLinhaCompra).join('');
    document.getElementById('nf-compinfo').innerHTML = `${esc(r.fornecedor.xNome)} · NF ${esc(r.numero)}/${esc(r.serie)} de ${esc(r.emissao)} · ${brl(r.total)}${r.estoque ? '' : ' · <b>nota não lançada em estoque: escolha o SKU</b>'}`;
    msg('mnota', 'Destinatário e impostos vêm da nota de compra. Informe só a quantidade a devolver de cada item (pode ser parcial).', true); nfTotal(); }
  if (a === 'nf-devolver') { const r = await api('/api/nfe/origem?id=' + b.dataset.id); if (r.erro) return alert(r.erro);
    const f = document.getElementById('fnota'); f.tipo.value = 'devolucao'; nfAjustarForm(); f.empresa.value = r.empresa; nfSerieAuto(); f.ref_chave.value = r.chave;
    document.querySelector('#nf-itens tbody').innerHTML = (r.itens || []).map((i) => nfLinha({ ...i, cfop: '1202' })).join('') || nfLinha();
    nfPreencherDest(r.dest); nfTotal(); document.getElementById('bemitir').scrollIntoView({ behavior: 'smooth' });
    msg('mnota', 'Devolução montada a partir da nota de venda. Confira as quantidades devolvidas (pode ser parcial).', true); }
  if (a === 'nf-consultar') { const r = await api('/api/nfe/consultar', { method: 'POST', body: JSON.stringify({ id: b.dataset.id }) }); if (r.erro) return alert(r.erro);
    alert(r.mensagem + (r.estoque ? '\nEstoque: ' + r.estoque : '') + (r.enviada_ml ? '\nMercado Livre: ' + r.enviada_ml : '')); await rotear();
    // não consta na SEFAZ: volta para a emissão do mesmo pedido, já carregado
    if (r.situacao === 'nao_consta' && r.tipo === 'venda' && r.pedido) { const f = document.getElementById('fnota'); if (f && f.pedido) { f.pedido.value = r.pedido; f.scrollIntoView({ behavior: 'smooth', block: 'start' }); document.querySelector('[data-acao="nf-pedido"]')?.click(); } } }
  if (a === 'nf-cancelar') { const just = prompt(`Cancelar a nota ${b.dataset.n}? O cancelamento é registrado na SEFAZ e não dá para desfazer.\n\nJustificativa (mínimo 15 letras):`);
    if (just === null) return; if (just.trim().length < 15) return alert('A justificativa precisa de pelo menos 15 letras.');
    const r = await api('/api/nfe/cancelar', { method: 'POST', body: JSON.stringify({ id: b.dataset.id, justificativa: just }) }); if (r.erro) return alert(r.erro); alert('Nota cancelada na SEFAZ.'); rotear(); }
});
// ---------- estoque: massa, planilha e baixa de venda ----------
function lerCsv(txt) {
  const linhas = txt.replace(/^﻿/, '').split(/\r?\n/).filter((l) => l.trim());
  if (!linhas.length) return [];
  const sep = (linhas[0].match(/;/g) || []).length >= (linhas[0].match(/,/g) || []).length ? ';' : ',';
  const parte = (l) => { const out = []; let cur = '', q = false; for (const ch of l) { if (ch === '"') q = !q; else if (ch === sep && !q) { out.push(cur); cur = ''; } else cur += ch; } out.push(cur); return out.map((x) => x.trim()); };
  const cab = parte(linhas[0]).map((h) => h.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, ''));
  const ix = (nomes) => cab.findIndex((h) => nomes.includes(h));
  const iS = ix(['sku', 'codigo', 'código', 'cod']), iQ = ix(['qtd', 'quantidade', 'saldo', 'contagem']), iC = ix(['custo', 'custo unitario', 'custo_unit']), iD = ix(['descricao', 'descrição', 'nome']);
  if (iS < 0 || iQ < 0) return { erro: 'A primeira linha precisa ter as colunas sku e qtd.' };
  return linhas.slice(1).map((l, k) => { const c = parte(l); const num = (v) => { if (v === undefined || v === '') return ''; const t = String(v).trim(); return t.includes(',') ? t.replace(/\./g, '').replace(',', '.') : t; };
    const qtd = num(c[iQ]), custo = iC >= 0 ? num(c[iC]) : '';
    const erro = !c[iS] ? 'sem SKU' : qtd === '' || isNaN(Number(qtd)) ? 'quantidade inválida' : custo !== '' && isNaN(Number(custo)) ? 'custo inválido' : '';
    return { linha: k + 2, sku: (c[iS] || '').toUpperCase(), qtd, custo, descricao: iD >= 0 ? c[iD] || '' : '', erro }; });
}
document.addEventListener('change', async (ev) => {
  if (ev.target.id !== 'pl-arq') return;
  const arq = ev.target.files[0]; if (!arq) return;
  const r = lerCsv(await arq.text()); const alvo = document.getElementById('rplan');
  if (r.erro) { alvo.innerHTML = `<div class="aviso">${esc(r.erro)}</div>`; return; }
  const conhecidos = new Set((window.__ESTD?.itens || []).map((i) => i.sku));
  window.__PLAN = r; const ok = r.filter((x) => !x.erro).length;
  alvo.innerHTML = `<p>${n(r.length)} linha(s) · <b>${n(ok)} prontas</b>${r.length - ok ? ` · <b>${n(r.length - ok)} com erro</b> (ficam de fora)` : ''}</p>
    <div class="tabela"><table class="sem-ordem"><thead><tr><th>Linha</th><th>SKU</th><th>Descrição</th><th>Qtd</th><th>Custo</th><th>Situação</th></tr></thead><tbody>
    ${r.slice(0, 500).map((x) => `<tr><td>${x.linha}</td><td>${esc(x.sku)}</td><td>${esc(x.descricao)}</td><td>${esc(x.qtd)}</td><td>${esc(x.custo)}</td><td>${x.erro ? `<span class="pill erro">${esc(x.erro)}</span>` : conhecidos.has(x.sku) ? '<span class="pill ok">ok</span>' : '<span class="pill alerta">item novo</span>'}</td></tr>`).join('')}
    </tbody></table></div>${ok ? `<button class="btn primario" data-acao="planilha-lancar">Lançar ${n(ok)} linha(s)</button>` : ''}<div id="mplan"></div>`;
});
document.addEventListener('click', async (ev) => {
  const b = ev.target.closest('[data-acao]'); if (!b) return;
  const a = b.dataset.acao;
  const vis = (sel, on) => document.querySelectorAll(sel).forEach((e) => { e.hidden = !on; });
  if (a === 'massa-abrir') { vis('#massa-barra, .col-massa', true); vis('#planilha-barra', false); document.querySelector('.massa-in')?.focus(); }
  if (a === 'massa-fechar') vis('#massa-barra, .col-massa', false);
  if (a === 'planilha-abrir') { vis('#planilha-barra', true); vis('#massa-barra, .col-massa', false); }
  if (a === 'planilha-fechar') vis('#planilha-barra', false);
  if (a === 'planilha-modelo') baixarCsv('modelo_estoque.csv', [['sku', 'qtd', 'custo', 'descricao'], ...(window.__ESTD?.itens || []).slice(0, 3).map((i) => [i.sku, i.qtd, i.custo_medio ?? '', i.descricao || '']), ...(window.__ESTD?.itens?.length ? [] : [['8450201', '10', '34,50', 'BORRACHA EXEMPLO']])]);
  const enviarLote = async (tipo, itens, ref, msgId) => {
    if (!itens.length) return msg(msgId, 'Nada para lançar.');
    const nome = { inventario: 'contagem', entrada: 'entrada', saida: 'saída' }[tipo];
    if (!confirm(`Lançar ${itens.length} item(ns) como ${nome}? Cada um vira um lançamento no histórico.`)) return;
    let feitos = 0, iguais = 0;
    for (let i = 0; i < itens.length; i += 100) {
      const r = await api('/api/estoque/lote', { method: 'POST', body: JSON.stringify({ estoque: window.__EST, tipo, referencia: ref || (tipo === 'inventario' ? 'contagem em massa' : 'lançamento em massa'), itens: itens.slice(i, i + 100) }) });
      if (r.erro) return msg(msgId, `${r.erro} — ${feitos} já lançado(s) antes do erro.`);
      feitos += r.feitos || 0; iguais += r.iguais || 0;
    }
    alert(`${feitos} lançamento(s) feito(s)${iguais ? `; ${iguais} contagem(ns) iguais ao sistema, sem lançamento` : ''}.`); rotear();
  };
  if (a === 'massa-lancar') {
    const tipo = document.getElementById('massa-tipo').value;
    const itens = [...document.querySelectorAll('.massa-in')].filter((i) => i.value.trim() !== '').map((i) => ({ sku: i.dataset.sku, qtd: i.value.replace(',', '.') }));
    await enviarLote(tipo, itens, document.getElementById('massa-ref').value, 'mmassa'); }
  if (a === 'planilha-lancar') {
    const itens = (window.__PLAN || []).filter((x) => !x.erro).map((x) => ({ sku: x.sku, qtd: x.qtd, custo: x.custo, descricao: x.descricao }));
    await enviarLote(document.getElementById('pl-tipo').value, itens, document.getElementById('pl-ref').value, 'mplan'); }
  if (a === 'dar-baixa') { const d = JSON.parse(b.dataset.j);
    if (!confirm(`Dar baixa de ${d.qtd} un. de ${d.sku} pelo pedido ${d.pedido}?`)) return;
    const r = await api('/api/estoque/mov', { method: 'POST', body: JSON.stringify({ estoque: window.__EST, tipo: 'saida', origem: 'venda_ml', sku: d.sku, qtd: d.qtd, documento: d.pedido, descricao: d.titulo, referencia: 'pedido ' + d.pedido }) });
    if (r.erro) return msg('mbaixa', r.erro); rotear(); }
});
// ---------- estoque: rótulos, filtros e ações ----------
const TIPO_MOV = { entrada: 'entrada', saida: 'saída', ajuste: 'ajuste', inventario: 'contagem', transferencia: 'transferência', venda: 'venda', emprestimo_saida: 'emprestou', emprestimo_entrada: 'pegou emprestado', devolucao_saida: 'devolveu empréstimo', devolucao_entrada: 'recebeu devolução' };
const ORIGEM_MOV = { manual: 'manual', nfe_entrada: 'nota de entrada', nfe_saida: 'nota de saída', venda_ml: 'venda ML', devolucao_cliente: 'devolução de cliente', devolucao_fornecedor: 'devolução ao fornecedor', perda: 'perda / avaria', uso_interno: 'uso interno', inventario: 'contagem', transferencia: 'transferência', emprestimo: 'empréstimo' };
const ORIGENS_POR_TIPO = { entrada: ['manual', 'nfe_entrada', 'devolucao_cliente'], saida: ['manual', 'nfe_saida', 'venda_ml', 'devolucao_fornecedor', 'perda', 'uso_interno'], ajuste: ['manual', 'perda'], inventario: ['inventario'], transferencia: ['transferencia'] };
function ajustarFormMov() {
  const f = document.getElementById('fmov'); if (!f) return;
  const t = f.tipo.value;
  f.origem.innerHTML = ORIGENS_POR_TIPO[t].map((o) => `<option value="${o}">${ORIGEM_MOV[o]}</option>`).join('');
  f.querySelectorAll('[data-so]').forEach((l) => { l.hidden = !l.dataset.so.split(' ').includes(t); });
  document.getElementById('mov-qtd-rot').textContent = t === 'inventario' ? 'Quantidade contada' : t === 'ajuste' ? 'Quantidade (use − para tirar)' : 'Quantidade';
}
function filtrarEstoque() {
  const b = (document.getElementById('fi-busca')?.value || '').toLowerCase().trim(), s = document.getElementById('fi-sit')?.value || '';
  document.querySelectorAll('#tab-itens tbody tr[data-busca]').forEach((tr) => {
    const okS = !s || (s === 'semgiro' ? tr.dataset.semgiro === '1' : s === 'semcusto' ? tr.dataset.semcusto === '1' : tr.dataset.sit === s);
    tr.hidden = (b && !tr.dataset.busca.includes(b)) || !okS;
  });
  const mb = (document.getElementById('fm-busca')?.value || '').toLowerCase().trim(), mt = document.getElementById('fm-tipo')?.value || '', mo = document.getElementById('fm-origem')?.value || '';
  const md = Number(document.getElementById('fm-dias')?.value || 0), mc = document.getElementById('fm-canc')?.value || '';
  const lim = md ? Date.now() - md * 864e5 : 0;
  document.querySelectorAll('#tab-movs tbody tr[data-busca]').forEach((tr) => {
    tr.hidden = (mb && !tr.dataset.busca.includes(mb)) || (mt && tr.dataset.tipo !== mt) || (mo && tr.dataset.origem !== mo) || (lim && new Date(tr.dataset.quando).getTime() < lim) || (!mc && tr.dataset.canc === '1');
  });
}
document.addEventListener('input', (ev) => { if (['fi-busca', 'fm-busca'].includes(ev.target.id)) filtrarEstoque(); });
document.addEventListener('change', async (ev) => {
  const el = ev.target;
  if (['fi-sit', 'fm-tipo', 'fm-origem', 'fm-dias', 'fm-canc'].includes(el.id)) filtrarEstoque();
  if (el.id === 'mov-tipo') ajustarFormMov();
});
document.addEventListener('submit', async (ev) => {
  const f = ev.target;
  if (f.id === 'fmov') { ev.preventDefault();
    const v = Object.fromEntries(new FormData(f));
    const r = await api('/api/estoque/mov', { method: 'POST', body: JSON.stringify({ estoque: window.__EST, ...v }) });
    if (r.erro) return msg('mmov', r.erro);
    if (r.sem_diferenca) return msg('mmov', 'A contagem bate com o sistema; nada a lançar.', true);
    rotear(); }
  if (f.id === 'fedit') { ev.preventDefault();
    const v = Object.fromEntries(new FormData(f));
    const r = await api('/api/estoque/mov/editar', { method: 'POST', body: JSON.stringify(v) });
    if (r.erro) return msg('medit', r.erro); rotear(); }
  if (f.id === 'fxml') { ev.preventDefault();
    const arq = f.arq.files[0]; if (!arq) return;
    if (arq.size > 3e6) return msg('mxml', 'Arquivo grande demais para uma NF-e.');
    await abrirXmlEstoque(await arq.text()); }
});
async function abrirXmlEstoque(texto) {
    const r = await api('/api/estoque/xml', { method: 'POST', body: JSON.stringify({ estoque: window.__EST, xml: texto }) });
    if (r.erro) return msg('mxml', r.erro);
    window.__XML = r;
    document.getElementById('rxml').innerHTML = `${r.ja_lancada ? '<div class="aviso">Esta nota já foi lançada neste estoque. Lançar de novo duplica a entrada.</div>' : ''}
      <p><strong>${esc(r.fornecedor)}</strong> · NF ${esc(r.numero)}/${esc(r.serie)} · ${esc(r.emissao)} · total ${brl(r.total)}<br><small>chave ${esc(r.chave)}</small></p>
      <div class="tabela"><table class="sem-ordem"><thead><tr><th>Item</th><th>Descrição na nota</th><th>SKU</th><th>Qtd</th><th>Custo unit.</th></tr></thead><tbody>
      ${r.itens.map((it, k) => `<tr><td>${it.item}</td><td>${esc(it.descricao)}<br><small>cód. ${esc(it.codigo)} · NCM ${esc(it.ncm)} · ${esc(it.unidade)}${it.cadastrado ? '' : ' · <b>não cadastrado nos produtos</b>'}</small></td>
        <td><input data-xk="${k}" data-xc="sku" value="${esc(it.sku)}" maxlength="60"></td><td><input data-xk="${k}" data-xc="qtd" value="${it.qtd}" inputmode="decimal" size="6"></td><td><input data-xk="${k}" data-xc="custo_unit" value="${it.custo_unit ?? ''}" inputmode="decimal" size="8"></td></tr>`).join('')}
      </tbody></table></div><button class="btn primario" data-acao="xml-lancar">Lançar ${r.itens.length} item(ns) no estoque</button><div id="mxmll"></div>`;
    document.getElementById('rxml').scrollIntoView({ behavior: 'smooth' });
}
document.addEventListener('click', async (ev) => {
  const b = ev.target.closest('[data-acao]'); if (!b) return;
  const a = b.dataset.acao;
  if (a === 'xml-lancar') { const r0 = window.__XML; if (!r0) return;
    document.querySelectorAll('[data-xk]').forEach((i) => { r0.itens[i.dataset.xk][i.dataset.xc] = i.value; });
    if (r0.ja_lancada && !confirm('Esta nota já foi lançada. Lançar de novo?')) return;
    b.disabled = true;
    const r = await api('/api/estoque/lote', { method: 'POST', body: JSON.stringify({ estoque: window.__EST, documento: r0.chave, fornecedor: r0.fornecedor, referencia: `NF ${r0.numero}/${r0.serie}`, forcar: r0.ja_lancada,
      itens: r0.itens.map((i) => ({ sku: i.sku, descricao: i.descricao, qtd: i.qtd, custo: i.custo_unit, ncm: i.ncm })) }) });
    b.disabled = false; if (r.erro) return msg('mxmll', r.erro); window.__XML = null; rotear(); }
  if (a === 'mov-editar') { const d = JSON.parse(b.dataset.j), f = document.getElementById('fedit'); document.getElementById('bedit').hidden = false;
    for (const [k, v] of Object.entries(d)) if (f.elements[k]) f.elements[k].value = v ?? ''; f.motivo.value = ''; f.scrollIntoView({ behavior: 'smooth' }); }
  if (a === 'mov-fechar') document.getElementById('bedit').hidden = true;
  if (a === 'mov-cancelar') { const f = document.getElementById('fedit'); const motivo = f.motivo.value.trim();
    if (motivo.length < 3) return msg('medit', 'Escreva o motivo antes de cancelar.');
    if (!confirm('Cancelar este lançamento? O saldo é refeito sem ele e o registro fica no histórico.')) return;
    const r = await api('/api/estoque/mov/cancelar', { method: 'POST', body: JSON.stringify({ id: f.id.value, motivo }) });
    if (r.erro) return msg('medit', r.erro); rotear(); }
  if (a === 'item-cfg') { const min = prompt(`Estoque mínimo de ${b.dataset.sku} (vazio = sem mínimo)`, b.dataset.min); if (min === null) return;
    const local = prompt('Localização (prateleira, caixa…)', b.dataset.local); if (local === null) return;
    const r = await api('/api/estoque/item', { method: 'POST', body: JSON.stringify({ estoque: window.__EST, sku: b.dataset.sku, estoque_min: min, localizacao: local }) });
    if (r.erro) return alert(r.erro); rotear(); }
  if (a === 'kardex') { const alvo = document.getElementById('rkardex');
    const r = await api(`/api/estoque/kardex?e=${encodeURIComponent(window.__EST)}&sku=${encodeURIComponent(b.dataset.sku)}`);
    if (r.erro) { alvo.innerHTML = `<div class="aviso">${esc(r.erro)}</div>`; return; }
    alvo.innerHTML = `<div class="bloco"><h2>Histórico de ${esc(b.dataset.sku)}</h2><div class="tabela"><table class="sem-ordem"><thead><tr><th>Quando</th><th>Tipo</th><th>Origem</th><th>Qtd</th><th>Custo unit.</th><th>Saldo após</th><th>Nota / fornecedor</th><th>Referência</th><th>Por</th></tr></thead><tbody>
      ${r.movs.map((m) => `<tr class="${m.cancelado ? 'cancelado' : ''}"><td>${dt(m.criado_em)}</td><td>${esc(TIPO_MOV[m.tipo] || m.tipo)}${m.cancelado ? ' (cancelado)' : ''}</td><td>${esc(ORIGEM_MOV[m.origem] || m.origem || '')}</td><td>${m.qtd > 0 ? '+' : ''}${n(m.qtd)}</td><td>${brl(m.custo_unit)}</td><td>${m.saldo_apos != null ? n(m.saldo_apos) : '—'}</td><td>${esc([m.documento, m.fornecedor].filter(Boolean).join(' · '))}</td><td>${esc(m.referencia || '')}</td><td>${esc(m.por || '')}</td></tr>`).join('')}
      </tbody></table></div>${r.hist.length ? `<h3>Correções e cancelamentos</h3><ul class="checklist">${r.hist.map((h) => `<li>${dt(h.em)} · ${esc(h.por || '')} · ${h.acao === 'cancelar' ? 'cancelou' : 'corrigiu'} (qtd ${n(h.antes?.qtd)}${h.depois ? ' → ' + n(h.depois.qtd) : ''}${h.depois && h.antes?.custo_unit !== h.depois.custo_unit ? `, custo ${brl(h.antes?.custo_unit)} → ${brl(h.depois.custo_unit)}` : ''}) · motivo: ${esc(h.motivo || '')}</li>`).join('')}</ul>` : ''}</div>`;
    alvo.scrollIntoView({ behavior: 'smooth' }); }
  if (a === 'csv-estoque') { const d = window.__ESTD; if (!d) return;
    baixarCsv('estoque.csv', [['SKU', 'Descrição', 'Local', 'Qtd', 'Mínimo', 'Custo médio', 'Valor', 'Saídas 90d', 'Última entrada', 'Última saída'],
      ...d.itens.map((i) => [i.sku, i.descricao, i.localizacao, i.qtd, i.estoque_min, i.custo_medio, i.qtd > 0 && i.custo_medio != null ? i.qtd * i.custo_medio : 0, i.saidas90, i.ultima_entrada, i.ultima_saida])]); }
});
document.addEventListener('submit', async (ev) => {
  const f = ev.target;
  if (f.classList.contains('fconv')) { ev.preventDefault();
    const r = await api('/api/acessos', { method: 'POST', body: JSON.stringify({ loja: f.dataset.loja, email: f.email.value, papel: f.papel.value }) });
    if (r.erro) return msg(f.querySelector('.mconv'), r.erro); rotear(); }
  if (f.id === 'fnovoest') { ev.preventDefault();
    const r = await api('/api/estoques', { method: 'POST', body: JSON.stringify({ nome: f.nome.value, loja: f.loja?.value || undefined }) });
    if (r.erro) return msg('mnovoest', r.erro); window.__EST = r.id; rotear(); }
  if (f.id === 'femp') { ev.preventDefault(); }
});
document.addEventListener('change', async (ev) => {
  const el = ev.target;
  if (el.id === 'selest') { window.__EST = el.value; rotear(); }
  if (el.classList.contains('vincest')) { const r = await api('/api/estoques/vincular', { method: 'POST', body: JSON.stringify({ loja: el.dataset.loja, estoque: el.value || null }) }); if (r.erro) alert(r.erro); }
  if (el.classList.contains('mpapel')) { const r = await api('/api/acessos', { method: 'POST', body: JSON.stringify({ loja: el.dataset.loja, email: el.dataset.email, papel: el.value }) }); if (r.erro) alert(r.erro); rotear(); }
});
document.addEventListener('click', async (ev) => {
  const b = ev.target.closest('[data-acao]'); if (!b) return;
  const a = b.dataset.acao;
  if (a === 'tirar-acesso') { if (!confirm('Confirma tirar este acesso?')) return;
    const r = await api('/api/acessos/remover', { method: 'POST', body: JSON.stringify({ loja: b.dataset.loja, usuario: b.dataset.usuario }) }); if (r.erro) alert(r.erro); EU = null; rotear(); }
  if (a === 'recarregar') { b.disabled = true; const r = await api('/api/lojas/recarregar', { method: 'POST', body: JSON.stringify({ loja: b.dataset.loja }) });
    if (r.erro) { alert(r.erro); b.disabled = false; return; } b.textContent = 'Buscando no Mercado Livre…'; setTimeout(() => rotear(), 75000); }
  if (a === 'desconectar') { if (!confirm('Desconectar a loja ' + b.dataset.nome + ' do portal?\n\n• A autorização do Mercado Livre será revogada.\n• Todos perdem o acesso a esta loja, menos você (dono).\n• As tarefas pendentes da loja são canceladas.\n• Vendas, notas e estoque já registrados ficam guardados por 90 dias e depois podem ser apagados.\n\nPara voltar, é só conectar a conta de novo.')) return;
    const r = await api('/api/lojas/desconectar', { method: 'POST', body: JSON.stringify({ loja: b.dataset.loja }) }); if (r.erro) alert(r.erro); EU = null; rotear(); }
  if (a === 'devolver') { if (!confirm('Registrar a devolução completa deste empréstimo?')) return;
    const r = await api('/api/emprestimos/devolver', { method: 'POST', body: JSON.stringify({ id: b.dataset.id }) }); if (r.erro) alert(r.erro); rotear(); }
  if (a === 'salvar-par') { const k = b.dataset.chave; const v = document.getElementById('par-' + k).value;
    if (k === 'fila_escrita_ativa' && v === 'sim' && !(await confirmarTela('Isto libera o portal a ALTERAR anúncios no Mercado Livre. Confirma?', 'Liberar escrita'))) return;
    const r = await api('/api/admin/parametros', { method: 'POST', body: JSON.stringify({ chave: k, valor: v }) }); msg('mpar', r.erro || 'Salvo.', !r.erro); }
  if (a === 'pegar') { const f = document.getElementById('femp'); const qtd = prompt('Quantas peças pegar emprestado?', '1'); if (!qtd) return;
    const r = await api('/api/emprestimos', { method: 'POST', body: JSON.stringify({ de: b.dataset.de, para: f.para.value, sku: f.sku.value, qtd, referencia: 'pedido manual' }) });
    if (r.erro) return msg('memp', r.erro); rotear(); }
});
document.addEventListener('click', async (ev) => {
  if (ev.target.id !== 'btonde') return;
  const f = document.getElementById('femp');
  const l = await api('/api/estoque/onde?para=' + encodeURIComponent(f.para.value) + '&sku=' + encodeURIComponent(f.sku.value));
  document.getElementById('onde').innerHTML = l.erro ? `<div class="aviso">${esc(l.erro)}</div>` : l.length
    ? `<div class="tabela"><table><tbody>${l.map((c) => `<tr><td>${esc(c.nome)} — ${esc(c.dono_nome || c.dono_email)}</td><td>${n(c.qtd)} un.</td><td><button class="btn primario" type="button" data-acao="pegar" data-de="${c.id}">Pegar emprestado</button></td></tr>`).join('')}</tbody></table></div>`
    : '<div class="aviso">Nenhum estoque ligado ao seu tem essa peça. A nota pode sair assim mesmo e o seu estoque fica negativo.</div>';
});


// ===================== apoio das telas de operação =====================
// ---------- análise de vendas (calculada no navegador a partir de /api/vendas e /api/anuncios) ----------
function sorteio(seed) { let a = seed >>> 0; return () => { a = (a + 0x6D2B79F5) >>> 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const SIM_DIAS = 120;
// ~100 pedidos de exemplo (120 dias) sobre os anúncios reais: poucos anúncios vendem muito (curva parecida com a real), 5% cancelados.
function pedidosSimulados(itens, dias) {
  const base = itens.filter((i) => Number(i.preco) > 0).sort((a, b) => String(a.id).localeCompare(String(b.id)));
  if (!base.length) return [];
  const rnd = sorteio(Number(new Date().toISOString().slice(0, 10).replace(/-/g, '')));
  const escolhidos = []; const vistos = new Set();
  while (escolhidos.length < Math.min(45, base.length)) { const i = base[Math.floor(rnd() * base.length)]; if (!vistos.has(i.id)) { vistos.add(i.id); escolhidos.push(i); } }
  const pesos = escolhidos.map((_, k) => 1 / Math.pow(k + 1, 1.1)); const tot = pesos.reduce((a, b) => a + b, 0);
  const pega = () => { let r = rnd() * tot; for (let k = 0; k < pesos.length; k++) { r -= pesos[k]; if (r <= 0) return escolhidos[k]; } return escolhidos[0]; };
  const n = 95 + Math.floor(rnd() * 11), agora = Date.now(), out = [];
  for (let k = 0; k < n; k++) {
    const it = pega(), qtd = rnd() < 0.85 ? 1 : 2, unit = Number(it.preco), total = Math.round(unit * qtd * 100) / 100;
    const pctT = it.tipo_anuncio === 'gold_pro' ? 0.17 : 0.12;
    const quando = new Date(agora - Math.pow(rnd(), 1.2) * SIM_DIAS * 86400e3), idade = (agora - quando) / 86400e3;
    const cancel = rnd() < 0.06, envio = 'SIMENV' + String(k + 1).padStart(3, '0');
    const est = cancel ? 'cancelled' : idade < 2 ? 'ready_to_ship' : idade < 5 ? 'shipped' : 'delivered';
    out.push({ id: 'SIM-' + String(k + 1).padStart(3, '0'), simulado: true, criado: quando.toISOString(), status: cancel ? 'cancelled' : 'paid', total, pago: cancel ? 0 : total, tarifa: Math.round(total * pctT * 100) / 100,
      frete_vendedor: (() => { const base = Number(it.frete) || (total >= 79 ? 21 : 14.75); const r = rnd(); return Math.round(base * (r < 0.7 ? 1 : r < 0.9 ? 1.15 + rnd() * 0.3 : 0.85) * (qtd > 1 && total >= 79 ? 1.15 : 1) * 100) / 100; })(),
      frete_cliente: total < 79 ? Math.round((16 + rnd() * 10) * 100) / 100 : 0, envio_id: envio, envio_status: est, pack_id: null, tags: est === 'delivered' ? ['delivered'] : ['paid'],
      dados: cancel ? { cancelamento: { motivo: ['Comprador desistiu', 'Pagamento recusado', 'Endereço incompleto'][k % 3] + ' (simulação)' } } : {},
      itens: [{ id: it.id, titulo: it.titulo, sku: it.sku, qtd, unit, tarifa: Math.round(unit * pctT * 100) / 100 }] });
  }
  const limite = agora - dias * 86400e3;
  return out.filter((p) => new Date(p.criado).getTime() >= limite).sort((a, b) => a.criado.localeCompare(b.criado));
}
function montarAnalise(peds, itens, dias, simulado) {
  const r2 = (x) => Math.round(x * 100) / 100, DIA = 86400e3, agora = Date.now();
  const cad = {}; for (const i of itens) cad[i.id] = i;
  const ok = peds.filter((p) => p.status !== 'cancelled');
  const porAn = {};
  let unidades = 0, fat = 0, tar = 0, fre = 0, cus = 0, semCusto = 0;
  for (const p of ok) {
    const fretePed = Number(p.frete_vendedor || 0), totPed = (p.itens || []).reduce((s, i) => s + Number(i.qtd || 1) * Number(i.unit || 0), 0) || 1;
    fre += fretePed;
    for (const i of p.itens || []) {
      const qtd = Number(i.qtd || 1), venda = qtd * Number(i.unit || 0), tarifa = qtd * Number(i.tarifa || 0), frete = fretePed * (venda / totPed);
      const ref = cad[i.id], ci = ref && ref.custo != null ? { custo: Number(ref.custo), codigo: ref.codigo } : null, custo = ci ? ci.custo * qtd : null;
      if (custo == null) semCusto++;
      unidades += qtd; fat += venda; tar += tarifa; cus += custo || 0;
      const a = porAn[i.id] || (porAn[i.id] = { item: i.id, titulo: i.titulo || cad[i.id]?.titulo, sku: i.sku || cad[i.id]?.sku, codigo: ci ? ci.codigo : null, qtd: 0, pedidos: 0, faturamento: 0, tarifas: 0, frete: 0, custo: 0, sem_custo: false, datas: [] });
      a.qtd += qtd; a.pedidos++; a.faturamento += venda; a.tarifas += tarifa; a.frete += frete; a.custo += custo || 0; if (custo == null) a.sem_custo = true; a.datas.push(p.criado);
    }
  }
  const ranking = Object.values(porAn).map((a) => {
    const ds = a.datas.map((d) => new Date(d).getTime()).sort((x, y) => x - y), ult = ds[ds.length - 1], pri = ds[0];
    const c = cad[a.item] || {};
    const lucro = a.faturamento - a.tarifas - a.frete - a.custo;
    return { item: a.item, titulo: a.titulo, sku: a.sku, codigo: a.codigo, tipo: c.tipo_anuncio, status: c.status, preco: c.preco, permalink: c.permalink,
      qtd: a.qtd, pedidos: a.pedidos, faturamento: r2(a.faturamento), tarifas: r2(a.tarifas), frete: r2(a.frete), custo: a.sem_custo ? null : r2(a.custo), lucro: a.sem_custo ? null : r2(lucro),
      margem_pct: a.sem_custo || !a.faturamento ? null : Math.round((lucro / a.faturamento) * 1000) / 10,
      vendidos_total: simulado ? a.qtd : (c.vendidos ?? null), primeira: new Date(pri).toISOString(), ultima: new Date(ult).toISOString(), dias_sem_vender: Math.floor((agora - ult) / DIA),
      intervalo_medio: ds.length > 1 ? Math.round(((ult - pri) / DIA / (ds.length - 1)) * 10) / 10 : null, por_mes: Math.round((a.qtd / (dias / 30)) * 10) / 10 };
  }).sort((x, y) => y.faturamento - x.faturamento);
  let acum = 0; for (const x of ranking) { acum += x.faturamento; x.participacao = fat ? Math.round((x.faturamento / fat) * 1000) / 10 : 0; x.abc = !fat || acum / fat <= 0.8 ? 'A' : acum / fat <= 0.95 ? 'B' : 'C'; }
  const prod = {};
  for (const x of ranking) {
    const k = x.codigo || x.sku || x.item, p = prod[k] || (prod[k] = { chave: k, tipo_chave: x.codigo ? 'código' : x.sku ? 'SKU' : 'MLB', anuncios: 0, qtd: 0, pedidos: 0, faturamento: 0, lucro: 0, sem_custo: false, ultima: x.ultima, exemplo: x.titulo });
    p.anuncios++; p.qtd += x.qtd; p.pedidos += x.pedidos; p.faturamento = r2(p.faturamento + x.faturamento); if (x.lucro == null) p.sem_custo = true; else p.lucro = r2(p.lucro + x.lucro); if (x.ultima > p.ultima) p.ultima = x.ultima;
  }
  const porProduto = Object.values(prod).map((p) => ({ ...p, lucro: p.sem_custo ? null : p.lucro })).sort((a, b) => b.faturamento - a.faturamento);
  const fmtMes = (d) => new Date(d).toLocaleDateString('sv-SE', { timeZone: 'America/Sao_Paulo' }).slice(0, 7), fmtDia = (d) => new Date(d).toLocaleDateString('sv-SE', { timeZone: 'America/Sao_Paulo' });
  const agrega = (f) => { const m = {}; for (const p of ok) { const k = f(p.criado); const o = m[k] || (m[k] = { chave: k, pedidos: 0, unidades: 0, faturamento: 0 }); o.pedidos++; o.unidades += (p.itens || []).reduce((s, i) => s + Number(i.qtd || 1), 0); o.faturamento = r2(o.faturamento + Number(p.total || 0)); } return Object.values(m).sort((a, b) => String(a.chave).localeCompare(String(b.chave))); };
  const NOMES = ['domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado'];
  const semana = NOMES.map((nome, k) => ({ chave: nome, pedidos: 0, unidades: 0, faturamento: 0, k }));
  for (const p of ok) { const d = new Date(new Date(p.criado).toLocaleString('en-US', { timeZone: 'America/Sao_Paulo' })).getDay(); const o = semana[d]; o.pedidos++; o.unidades += (p.itens || []).reduce((s, i) => s + Number(i.qtd || 1), 0); o.faturamento = r2(o.faturamento + Number(p.total || 0)); }
  const vendeu = new Set(Object.keys(porAn));
  const parados = itens.filter((i) => i.status === 'active' && !vendeu.has(i.id)).map((i) => ({ item: i.id, titulo: i.titulo, sku: i.sku, preco: i.preco, estoque: i.estoque, vendidos_total: i.vendidos, dias_no_ar: i.criado ? Math.floor((agora - new Date(i.criado).getTime()) / DIA) : null })).sort((a, b) => (b.dias_no_ar ?? 0) - (a.dias_no_ar ?? 0)).slice(0, 500);
  const porFaixa = {}; for (const p of ok) { const f = p.frete_vendedor == null ? 'sem dado' : Number(p.frete_vendedor) === 0 ? 'R$ 0' : p.frete_vendedor < 20 ? 'até R$ 20' : p.frete_vendedor < 35 ? 'R$ 20–35' : p.frete_vendedor < 60 ? 'R$ 35–60' : 'acima de R$ 60'; const o = porFaixa[f] || (porFaixa[f] = { faixa: f, pedidos: 0, soma: 0 }); o.pedidos++; o.soma += Number(p.total || 0); }
  const lucro = fat - tar - fre - cus;
  return {
    resumo: { pedidos: ok.length, cancelados: peds.length - ok.length, unidades, faturamento: r2(fat), tarifas: r2(tar), frete: r2(fre), custo: r2(cus), lucro: semCusto ? null : r2(lucro), lucro_parcial: r2(lucro), itens_sem_custo: semCusto,
      ticket: ok.length ? r2(fat / ok.length) : 0, anuncios_com_venda: ranking.length, anuncios_ativos: itens.filter((i) => i.status === 'active').length, anuncios_total: itens.length,
      curva: { A: ranking.filter((x) => x.abc === 'A').length, B: ranking.filter((x) => x.abc === 'B').length, C: ranking.filter((x) => x.abc === 'C').length } },
    ranking, porProduto, porMes: agrega(fmtMes), porDia: agrega(fmtDia).map((d) => ({ dia: d.chave, pedidos: d.pedidos, faturamento: d.faturamento })), porSemana: semana, parados,
    porFaixa: Object.values(porFaixa).map((f) => ({ faixa: f.faixa, pedidos: f.pedidos, ticket: r2(f.soma / f.pedidos) })).sort((a, b) => b.pedidos - a.pedidos),
  };
}


// ---------- cartões ilustrados (vale para o portal inteiro) ----------
// Ícone pelo assunto do cartão; minigráfico quando o cartão traz data-serie="1,2,3" e barra quando traz data-pct="0..100".
const ICONES = {
  carrinho: '<path d="M3 4h2l2.4 10.2a2 2 0 0 0 2 1.6h7.7a2 2 0 0 0 1.9-1.4L21 8H6.2"/><circle cx="10" cy="20" r="1.4"/><circle cx="17" cy="20" r="1.4"/>',
  dinheiro: '<rect x="3" y="6" width="18" height="12" rx="2"/><circle cx="12" cy="12" r="2.6"/><path d="M7 9.5v5M17 9.5v5"/>',
  caminhao: '<path d="M3 6h11v9H3zM14 9h4l3 3v3h-7z"/><circle cx="7" cy="17.5" r="1.6"/><circle cx="17" cy="17.5" r="1.6"/>',
  grafico: '<path d="M4 19h16"/><path d="M6 16l4-5 3 3 5-7"/>',
  caixa: '<path d="M3 7l9-4 9 4-9 4z"/><path d="M3 7v10l9 4 9-4V7"/><path d="M12 11v10"/>',
  alerta: '<path d="M12 3l10 18H2z"/><path d="M12 10v5M12 18v.5"/>',
  etiqueta: '<path d="M3 12V4h8l10 10-8 8z"/><circle cx="7.5" cy="8" r="1.4"/>',
  fila: '<path d="M4 6h16M4 12h16M4 18h10"/>',
  estrela: '<path d="M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1-4.4-4.3 6.1-.9z"/>',
  olho: '<path d="M2 12s3.6-6 10-6 10 6 10 6-3.6 6-10 6S2 12 2 12z"/><circle cx="12" cy="12" r="2.8"/>',
};
const REGRAS_ICONE = [[/cancel|reclama|problema|erro|conferir|bloque|diferen/i, 'alerta', '#DC2626'], [/frete|envio|expedi/i, 'caminhao', '#0EA5E9'], [/lucro|margem|faturamento|receita|ticket|custo|tarifa|valor|pre[cç]o/i, 'dinheiro', '#16A34A'],
  [/venda|pedido|unidade|vendid/i, 'carrinho', '#1D4ED8'], [/curva|abc|convers|sa[uú]de/i, 'grafico', '#7C3AED'], [/an[uú]ncio|ativo|pausad|c[oó]digo|cat[aá]logo|produto|kit|estoque/i, 'caixa', '#F59E0B'],
  [/etiqueta/i, 'etiqueta', '#F59E0B'], [/fila|aviso/i, 'fila', '#64748B'], [/visita/i, 'olho', '#0EA5E9'], [/pergunta|resultado/i, 'estrela', '#F59E0B']];
function sparkline(vals, cor) {
  const v = vals.map(Number).filter(Number.isFinite); if (v.length < 2) return '';
  const max = Math.max(...v), min = Math.min(...v), w = 120, h = 34, dx = w / (v.length - 1), y = (x) => h - 3 - ((x - min) / (max - min || 1)) * (h - 6);
  const pts = v.map((x, i) => `${(i * dx).toFixed(1)},${y(x).toFixed(1)}`).join(' ');
  return `<svg class="kpi-spark" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" aria-hidden="true"><polygon points="0,${h} ${pts} ${w},${h}" fill="${cor}" opacity=".12"/><polyline points="${pts}" fill="none" stroke="${cor}" stroke-width="2"/></svg>`;
}
function enfeitarKpis() {
  document.querySelectorAll('main .kpi:not(.ok-ic)').forEach((k) => {
    k.classList.add('ok-ic');
    const tit = k.querySelector('span')?.textContent || '';
    const [, ic, cor0] = REGRAS_ICONE.find(([re]) => re.test(tit)) || [null, 'grafico', '#1E293B'];
    const cor = k.classList.contains('ruim') ? '#B91C1C' : cor0; // cartão com problema fica vermelho, não verde
    k.style.borderTopColor = cor;
    k.insertAdjacentHTML('afterbegin', `<i class="kpi-ic" style="color:${cor};background:${cor}1A"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${ICONES[ic]}</svg></i>`);
    if (k.dataset.serie) k.insertAdjacentHTML('beforeend', sparkline(k.dataset.serie.split(','), cor));
    if (k.dataset.pct != null && k.dataset.pct !== '') k.insertAdjacentHTML('beforeend', `<div class="kpi-barra"><b style="width:${Math.max(0, Math.min(100, Number(k.dataset.pct)))}%;background:${cor}"></b></div>`);
  });
}
// série diária (para os minigráficos) a partir de pedidos
function serieDiaria(peds, dias, campo) {
  const m = {}, hoje = Date.now();
  for (let d = dias - 1; d >= 0; d--) m[new Date(hoje - d * 86400e3).toLocaleDateString('sv-SE', { timeZone: 'America/Sao_Paulo' })] = 0;
  for (const p of peds) { if (p.status === 'cancelled') continue; const k = new Date(p.criado).toLocaleDateString('sv-SE', { timeZone: 'America/Sao_Paulo' }); if (k in m) m[k] += campo === 'qtd' ? 1 : Number(p[campo] || 0); }
  const v = Object.values(m), passo = Math.max(1, Math.ceil(v.length / 30)), out = [];
  for (let i = 0; i < v.length; i += passo) out.push(Math.round(v.slice(i, i + passo).reduce((a, b) => a + b, 0) * 100) / 100);
  return out.join(',');
}
// frete pela regra do cadastro (mesma regra da tela de Anúncios), para comparar com o que o ML cobrou
function fretePrevisto(total, peso, R) {
  if (!R || !R.tabela_peso) return null;
  if (total < 79) return { v: R.frete_ate_79, regra: 'fixo abaixo de R$ 79' };
  if (peso == null) return { v: null, regra: 'sem peso cadastrado' };
  const f = R.tabela_peso.filter(([kg]) => peso >= kg).pop();
  return { v: f[1] + (total > 200 ? R.adicional_200 : 0), regra: `peso ${String(Math.round(peso * 100) / 100).replace('.', ',')} kg${total > 200 ? ' + adicional > R$ 200' : ''}` };
}
const brl = (x) => (x === null || x === undefined || x === '' ? '—' : Number(x).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' }));
const pct = (x) => (Number.isFinite(x) ? (x * 100).toLocaleString('pt-BR', { maximumFractionDigits: 1 }) + '%' : '—');
const https = (u) => String(u || '').replace(/^http:\/\//, 'https://');
const ST = { active: ['ativo', 'ok'], paused: ['pausado', 'alerta'], closed: ['finalizado', ''], under_review: ['em revisão', 'erro'], inactive: ['inativo', 'erro'], paid: ['pago', 'ok'], cancelled: ['cancelado', 'erro'],
  confirmed: ['confirmado', 'alerta'], ok: ['enviado', 'ok'], pendente: ['na fila', 'alerta'], bloqueado: ['bloqueado (trava)', ''], erro: ['erro', 'erro'], executando: ['enviando', 'alerta'], autorizada: ['autorizada', 'ok'], rejeitada: ['rejeitada', 'erro'],
  opened: ['aberta', 'erro'], closed_claim: ['fechada', ''] };
// mensagem que continua na tela depois de redesenhar (guardada em window e mostrada uma vez)
const avisoFixo = (chave) => { const m = window[chave]; if (!m) return ''; window[chave] = null; return `<div class="aviso ${m.ok ? 'ok' : ''}">${esc(m.t)}</div>`; };
const pillStatus = (s) => { const [t, c] = ST[s] || [s, '']; return `<span class="pill ${c}">${esc(t)}</span>`; };
const semDados = () => '<small>Os dados chegam pela fila de sincronização; veja “Anúncios” para o andamento.</small>';
const filtroDias = (d) => `<div class="bloco filtros"><label>Período <select id="sel-dias">${[7, 30, 90, 180, 365].map((x) => `<option value="${x}" ${x === d ? 'selected' : ''}>${x} dias</option>`).join('')}</select></label></div>`;
// reclamações e devoluções do ML: tabela reaproveitável (Reclamações, Devoluções, detalhe do pedido)
const RECL_TIPO = { mediations: 'reclamação', returns: 'devolução', cancel_purchase: 'cancelamento', fulfillment: 'full', change: 'troca' };
const RECL_ACAO = { return_review_ok: 'revisar devolução: produto ok', return_review_fail: 'revisar devolução: produto com problema', return_review_unified_ok: 'revisar devolução: ok', return_review_unified_fail: 'revisar devolução: com problema',
  send_message_to_complainant: 'responder o comprador', send_message_to_mediator: 'responder o mediador', open_dispute: 'pedir mediação', refund: 'reembolsar', allow_partial_refund: 'oferecer reembolso parcial',
  add_shipping_evidence: 'enviar comprovante de envio', send_potential_shipping: 'informar envio', recontact: 'recontato', allow_return: 'aceitar devolução' };
const RECL_RES = { payment_refunded: 'reembolso ao comprador', item_returned: 'produto devolvido', prefered_to_keep_product: 'comprador ficou com o produto', product_delivered: 'produto entregue',
  reimbursed: 'reembolso pelo ML', rep_resolution: 'decisão do representante do ML', partial_refunded: 'reembolso parcial', coverage_decision: 'cobertura do ML', not_received: 'não recebido', expired: 'expirou', canceled: 'cancelada', respondent_timeout: 'vendedor não respondeu no prazo', complainant_timeout: 'comprador não respondeu' };
function acoesComPrazo(c) { return ((c.dados && c.dados.acoes) || []).filter((a) => a.due_date && new Date(a.due_date) > new Date(Date.now() - 864e5)); }
function tabelaReclamacoes(l, opts = {}) {
  return `<div class="tabela"><table id="${opts.id || 'tab-recl'}"><thead><tr><th>Aberta</th>${opts.loja ? '<th>Loja</th>' : ''}<th>Tipo</th><th>Motivo</th><th>Produto / pedido</th><th>Situação</th><th>Resultado</th><th>Ação do vendedor</th><th></th></tr></thead><tbody>
    ${l.map((c) => { const pz = acoesComPrazo(c), res = c.dados?.resolucao;
      return `<tr data-busca="${esc([c.motivo_nome, c.motivo, c.produto, c.pedido_id, c.id].join(' ').toLowerCase())}" data-tipo="${esc(c.tipo)}" data-st="${esc(c.status)}" data-prazo="${pz.length ? 1 : 0}">
      <td data-v="${esc(c.criada)}">${dt(c.criada)}<br><small>atualizada ${dt(c.atualizada)}</small></td>${opts.loja ? `<td>${esc(c.loja_nome)}</td>` : ''}
      <td>${esc(RECL_TIPO[c.tipo] || c.tipo)}<br><small>${esc(c.etapa === 'dispute' ? 'em mediação' : c.etapa === 'claim' ? 'reclamação' : c.etapa || '')}</small></td>
      <td>${esc(c.motivo_nome || '')}<br><small>${esc(c.motivo || '')}</small></td>
      <td><small>${esc(c.produto || '')}</small>${c.pedido_id ? `<br><a href="https://www.mercadolivre.com.br/vendas/${esc(c.pedido_id)}/detalhe" target="_blank" rel="noopener">pedido ${esc(c.pedido_id)}</a>` : ''}${c.pedido_total ? ` · ${brl(c.pedido_total)}` : ''}</td>
      <td>${pillStatus(c.status === 'closed' ? 'closed_claim' : c.status)}</td>
      <td>${res ? `${esc(RECL_RES[res.motivo] || res.motivo || '')}${res.decisao ? `<br><small>a favor de: ${esc([].concat(res.decisao).join(', ').replace('complainant', 'comprador').replace('respondent', 'vendedor'))}</small>` : ''}` : '—'}${c.reembolsado ? `<br><small>reembolsado ${brl(c.reembolsado)}</small>` : ''}</td>
      <td>${pz.map((a) => { const h = (new Date(a.due_date) - Date.now()) / 36e5; return `<span class="pill ${h < 48 ? 'erro' : 'alerta'}">${esc(RECL_ACAO[a.action] || a.action)}</span><br><small>até ${dt(a.due_date)}${a.mandatory ? ' · obrigatória' : ''}</small>`; }).join('<br>') || '—'}</td>
      <td><button class="btn" data-acao="recl-detalhe" data-id="${esc(c.id)}" data-loja="${esc(c.loja || '')}">Detalhe</button></td></tr>
      <tr class="recl-det" id="recl-det-${esc(c.id)}" hidden><td colspan="${opts.loja ? 9 : 8}"></td></tr>`; }).join('') || `<tr><td colspan="9" class="vazio">Nenhuma. ${semDados()}</td></tr>`}
  </tbody></table></div>`;
}
function blocoSync(sy) {
  if (!Array.isArray(sy) || !sy.length) return '';
  return `<div class="bloco"><h2>Sincronização com o ML</h2><div class="tabela"><table><thead><tr><th>Loja</th><th>Anúncios<br><small>ativos e pausados</small></th><th>Vendas</th><th>Perguntas</th><th>Última atualização</th><th>Na fila</th><th></th></tr></thead><tbody>
    ${sy.map((s) => `<tr><td>${esc(s.apelido)}</td><td>${n(s.itens)}${s.fechados ? `<br><small>${n(s.fechados)} fechados (histórico)</small>` : ''}</td><td>${n(s.pedidos)}</td><td>${n(s.perguntas)}</td><td>${dt(s.itens_em)}</td><td>${n(s.na_fila)}</td>
      <td>${s.liberada ? `<button class="btn" data-acao="sync" data-loja="${esc(s.loja)}">Sincronizar agora</button>` : '<span class="pill">aguardando liberação</span>'}</td></tr>`).join('')}
  </tbody></table></div><small>Só leitura. A fila respeita o limite de chamadas do ML, então uma sincronização completa leva alguns minutos.</small></div>`;
}
// preco_portal = último preço que o portal mandou. Diferença dos dois = alguém mexeu no preço fora do portal
// (painel do ML, campanha, automatização). O portal só mostra: não devolve o preço dele por cima.
const foraDoPortal = (i) => i.preco_portal != null && Math.abs(Number(i.preco) - Number(i.preco_portal)) >= 0.01;
function linhaAnuncio(i, sel) {
  const lucro = i.margem == null ? `<span class="pill alerta">${i.custo == null ? 'sem custo' : 'sem peso'}</span>` : `<span class="${i.margem < 0 ? 'neg' : ''}"><strong>${brl(i.margem)}</strong></span><br><small>${String(i.margem_pct ?? '').replace('.', ',')}% do preço</small>`;
  return `<tr data-busca="${esc((i.titulo + ' ' + (i.sku || '') + ' ' + i.id + ' ' + (i.codigo || '')).toLowerCase())}" data-st="${esc(i.status)}"
    data-tipo="${i.tipo_anuncio === 'gold_pro' ? 'premium' : 'classico'}" data-loja="${esc(i.loja || '')}" data-preco="${Number(i.preco) || 0}"
    data-margem="${i.margem_pct == null ? '' : i.margem_pct}" data-custo="${i.custo == null ? 'nao' : 'sim'}" data-estoque="${Number(i.estoque) || 0}"
    data-vendas="${Number(i.vendas90) || 0}" data-fora="${foraDoPortal(i) ? 'sim' : 'nao'}">
    <td>${sel ? `<input type="checkbox" class="massa-sel" value="${esc(i.id)}">` : i.thumb ? `<img src="${esc(https(i.thumb))}" alt="" width="44" height="44" loading="lazy">` : ''}</td>
    <td><a href="${esc(i.permalink)}" target="_blank" rel="noopener">${esc(i.titulo)}</a><br><small>${esc(i.id)} · ${i.tipo_anuncio === 'gold_pro' ? 'Premium' : 'Clássico'}${i.perguntas_abertas ? ` · <a href="#perguntas">${i.perguntas_abertas} pergunta(s)</a>` : ''}${i.descricao_em && i.descricao_tam === 0 ? ' · <b>sem descrição</b>' : ''} · <a href="#raiox" data-acao="ir-raiox" data-id="${esc(i.id)}">raio-X</a></small>
      ${sel ? '' : `<br><button class="btn peq" type="button" data-acao="editar-anun" data-j="${esc(JSON.stringify({ id: i.id, sku: i.sku, titulo: i.titulo, preco: i.preco ?? '', estoque: i.estoque ?? '', situacao: i.status === 'active' ? 'active' : 'paused', vendidos: i.vendidos || 0, fotos_urls: i.fotos_urls || [] }))}">Editar</button>`}</td>
    <td><small>${esc(i.sku)}${i.codigo ? `<br>cód. ${esc(i.codigo)}${i.peso != null ? ` · ${String(i.peso).replace('.', ',')} kg` : ''}` : ''}</small></td>
    <td><strong>${brl(i.preco)}</strong>${foraDoPortal(i) ? `<br><span class="pill alerta" title="O portal mandou ${brl(i.preco_portal)}${i.preco_portal_em ? ' em ' + dt(i.preco_portal_em) : ''}">mexido fora do portal</span><br><small class="suave">portal: ${brl(i.preco_portal)}</small>` : ''}</td>
    <td>${brl(i.tarifa)}<br><small>${String(i.tarifa_pct ?? '').replace('.', ',')}%</small></td>
    <td>${i.frete == null ? '—' : brl(i.frete)}<br><small>${esc(i.frete_regra || '')}</small></td>
    <td>${brl(i.embalagem)}</td>
    <td>${i.liquido == null ? '—' : brl(i.liquido)}</td>
    <td>${i.custo == null ? '—' : brl(i.custo)}</td>
    <td>${i.custo_total == null ? '—' : brl(i.custo_total)}</td>
    <td>${lucro}</td><td>${n(i.estoque)}</td><td>${i.visitas != null ? `${n(i.visitas)}<br><small>${i.visitas_em ? new Date(i.visitas_em).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' }) : ''}</small>` : '<small>—</small>'}</td><td>${pillStatus(i.status)}</td></tr>`;
}
function blocoRegras(R) {
  if (!R || R.premium_pct == null) return '';
  const faixas = (R.tabela_peso || []).map(([kg, v], k, a) => `${String(kg).replace('.', ',')}${a[k + 1] ? '–' + String(a[k + 1][0]).replace('.', ',') : '+'} kg: ${brl(v)}`).join(' · ');
  return `<details class="bloco regras"><summary><strong>Como o cálculo é feito</strong> (regras da planilha de preço)</summary>
    <ul><li><b>Tarifa do ML:</b> Premium ${String(R.premium_pct).replace('.', ',')}% · Clássico ${String(R.classico_pct).replace('.', ',')}% do preço (estimativa; a tarifa real da categoria só vem do ML).</li>
    <li><b>Frete:</b> abaixo de R$ 79, fixo de ${brl(R.frete_ate_79)}; a partir de R$ 79, pela tabela de peso do produto; acima de R$ 200, + ${brl(R.adicional_200)}.</li>
    <li><b>Tabela de peso:</b> ${faixas}</li>
    <li><b>Embalagem:</b> ${brl(R.embalagem)} por venda.</li>
    <li><b>Líquido</b> = preço − tarifa − frete − embalagem. <b>Custo total</b> = tarifa + frete + embalagem + custo do produto. <b>Lucro</b> = líquido − custo do produto.</li>
    <li>Custo e peso vêm de Produtos (código do fornecedor ligado ao SKU). Sem custo ou sem peso, o lucro não é calculado.</li></ul></details>`;
}
// consulta pontual ao ML pela fila: pede e espera a resposta (até ~2 min)
// ---------- compatibilidade: lista de veículos montada na tela ----------
function cvLista() { try { return JSON.parse(sessionStorage.getItem('pp_cv') || '{}'); } catch { return {}; } }
function cvSalvar(o) { try { sessionStorage.setItem('pp_cv', JSON.stringify(o)); } catch {} cvMostrar(); }
function cvMostrar() {
  const o = cvLista(), ids = Object.keys(o), el = document.getElementById('cv-lista'); if (!el) return;
  document.getElementById('cv-qtd').textContent = ids.length ? `(${ids.length} veículo${ids.length > 1 ? 's' : ''})` : '';
  el.innerHTML = ids.length ? `<div class="tabela"><table class="sem-ordem"><tbody>${ids.slice(0, 300).map((id) => `<tr><td>${esc(o[id])}<br><small>${esc(id)}</small></td><td><button class="btn" type="button" data-acao="cv-tirar" data-id="${esc(id)}">Tirar</button></td></tr>`).join('')}</tbody></table></div>${ids.length > 300 ? `<small>Mostrando 300 de ${ids.length}.</small>` : ''}` : '<p class="vazio">Nenhum veículo na lista.</p>';
}
const cvNome = (p) => { const a = {}; for (const x of p.attributes || []) a[x.id] = x.value_name; return [a.BRAND, a.MODEL, a.VEHICLE_YEAR, a.SHORT_VERSION || a.TRIM || a.VERSION, a.ENGINE, a.FUEL_TYPE].filter(Boolean).join(' · ') || p.name || p.id; };
// visitas da loja: o último resultado fica guardado neste aparelho para não sumir ao recarregar
const visLojaChave = () => 'pp_vis_loja_' + (lojaSel() || 'todas');
function visLojaLer() { try { return JSON.parse(localStorage.getItem(visLojaChave()) || '{}') || {}; } catch { return {}; } }
// o que a rotina diária gravou no banco entra no lugar do guardado no aparelho quando for mais novo
function visLojaMisturar(db) {
  if (!db || db.erro) return;
  const loc = visLojaLer(), mais = (a, b) => !a || (b && new Date(b) > new Date(a));
  let mudou = false;
  for (const c of ['v7', 'v30']) if (db[c] != null && mais(loc['em_' + c], db['em_' + c])) { loc[c] = db[c]; loc['em_' + c] = db['em_' + c]; mudou = true; }
  if (mudou) visLojaGuardar(loc);
}
function visLojaGuardar(est) { try { localStorage.setItem(visLojaChave(), JSON.stringify({ v7: est.v7 ?? null, v30: est.v30 ?? null, em_v7: est.em_v7 || null, em_v30: est.em_v30 || null })); } catch {} }
function visLojaHtml(est, carregando) {
  if (!est || (est.v7 == null && est.v30 == null)) return carregando ? '<div class="carregando">Consultando o Mercado Livre pela fila (pode levar alguns minutos se a fila estiver ocupada)…</div>' : (est && est.falha ? '<div class="aviso">Não consegui ler as visitas agora. Tente de novo em alguns minutos.</div>' : '');
  const hora = (iso) => { try { return new Date(iso).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }); } catch { return ''; } };
  const kpi = (tit, v, dias, em) => `<div class="kpi"><span>${tit}</span><strong>${v != null ? n(v) : (carregando ? '…' : '—')}</strong><small>${v != null ? n(Math.round(v / dias)) + ' por dia' : ''}${v != null && em ? ' · consulta de ' + hora(em) : ''}</small></div>`;
  return `<div class="grade">${kpi('Últimos 7 dias', est.v7, 7, est.em_v7)}${kpi('Últimos 30 dias', est.v30, 30, est.em_v30)}</div>${carregando ? '<small>Atualizando…</small>' : ''}`;
}
const apiSegura = (c, o) => api(c, o).catch((e) => { if (e && e.message === 'login') throw e; return { erro: 'O portal não respondeu agora. Tente de novo em instantes.' }; });
async function consultar(tipo, extra, alvo) {
  const el = document.getElementById(alvo);
  if (el) el.innerHTML = '<div class="carregando">Consultando o Mercado Livre pela fila (até 1 minuto)…</div>';
  const r = await apiSegura('/api/consulta', { method: 'POST', body: JSON.stringify({ tipo, loja: (/^\d+$/.test(lojaSel()) ? lojaSel() : '') || (EU?.lojas || [])[0]?.id, ...extra }) });
  if (r.erro) { if (el) el.innerHTML = `<div class="aviso">${esc(r.erro)}</div>`; return null; }
  if (r.pronto) { if (el) el.innerHTML = ''; return r.dados; }
  for (let k = 0; k < 60; k++) {
    await new Promise((ok) => setTimeout(ok, 3000));
    const s = await apiSegura('/api/consulta?id=' + r.job);
    if (s.erro) { if (el) el.innerHTML = `<div class="aviso">${esc(s.erro)}</div>`; return null; }
    if (s.pronto) {
      if (s.http !== 200) { if (el) el.innerHTML = `<div class="aviso">O ML respondeu ${esc(s.http)}: ${esc(s.dados?.message || 'sem detalhe')}</div>`; return null; }
      return s.dados;
    }
  }
  if (el) el.innerHTML = '<div class="aviso">A fila está ocupada. Tente de novo em alguns minutos.</div>';
  return null;
}
// Filtros das tabelas de anúncios, usados tanto na tela de Anúncios quanto na etapa 1 da Edição em massa.
// Tudo que eles comparam já está no data- de cada linha, então filtrar não consulta o ML nem o banco.
function filtrosAnuncios(l, extra = '') {
  const lojas = [...new Set((l || []).map((i) => i.loja).filter(Boolean))];
  const nomeLoja = (v) => (EU?.lojas || []).find((x) => String(x.id) === String(v))?.apelido || v;
  return `<div class="filtros"><input id="filtro-anun" class="filtro" placeholder="Filtrar por título, SKU ou MLB…" autocomplete="off">
      <select id="filtro-st"><option value="">todos os status</option><option value="active">ativos</option><option value="paused">pausados</option><option value="under_review">em revisão</option><option value="closed">finalizados</option></select>
      ${extra}</div>
    <details class="mais filtros-mais" ${matchMedia('(max-width:720px)').matches ? '' : 'open'}><summary>Mais filtros <span id="filtros-ativos" class="suave"></span></summary>
    <div class="filtros-linha" style="margin-top:8px">
      ${lojas.length > 1 ? `<label>Loja <select id="af-loja"><option value="">todas (${lojas.length})</option>${lojas.map((v) => `<option value="${esc(v)}">${esc(nomeLoja(v))}</option>`).join('')}</select></label>` : ''}
      <label>Tipo <select id="af-tipo"><option value="">todos</option><option value="premium">Premium</option><option value="classico">Clássico</option></select></label>
      <label>Margem atual <select id="af-margem"><option value="">todas</option><option value="neg">negativa</option><option value="-15">abaixo de 15%</option><option value="-20">abaixo de 20%</option><option value="-30">abaixo de 30%</option><option value="20-30">de 20% a 30%</option><option value="+30">acima de 30%</option><option value="sem">sem margem calculada</option></select></label>
      <label>Preço de <input id="af-pde" class="filtro" inputmode="decimal" placeholder="R$" style="width:90px"></label>
      <label>até <input id="af-pate" class="filtro" inputmode="decimal" placeholder="R$" style="width:90px"></label>
      <label>Custo <select id="af-custo"><option value="">todos</option><option value="sim">com custo</option><option value="nao">sem custo</option></select></label>
      <label>Estoque <select id="af-estoque"><option value="">todos</option><option value="com">com estoque</option><option value="sem">sem estoque</option><option value="baixo">abaixo de 5</option></select></label>
      <label>Vendas 90 dias <select id="af-vendas"><option value="">todas</option><option value="vendeu">vendeu</option><option value="parado">parado</option><option value="10">mais de 10</option></select></label>
      <label>Preço <select id="af-fora"><option value="">tanto faz</option><option value="nao">igual ao do portal</option><option value="sim">mexido fora do portal</option></select></label>
      <button class="btn peq" type="button" data-acao="filtros-limpar">Limpar filtros</button>
    </div></details>`;
}
// mostra no resumo quantos filtros estão valendo, para nenhum filtro ficar escondido sem aviso no celular
function contarFiltrosAtivos() {
  const el = document.getElementById('filtros-ativos'); if (!el) return;
  const nFil = FILTROS_IDS.filter((id) => (document.getElementById(id)?.value || '') !== '').length;
  el.textContent = nFil ? `· ${nFil} valendo` : '';
  el.className = nFil ? 'pill alerta' : 'suave';
}
const FILTROS_IDS = ['af-loja', 'af-tipo', 'af-margem', 'af-pde', 'af-pate', 'af-custo', 'af-estoque', 'af-vendas', 'af-fora'];
// cada filtro devolve true quando a linha passa; linha sem o dado (tabela de produtos) nunca é escondida por ele
function passaFiltrosAnuncio(tr) {
  const g = (id) => document.getElementById(id)?.value || '';
  const d = tr.dataset;
  if (d.tipo === undefined) return true;
  const loja = g('af-loja'); if (loja && d.loja !== loja) return false;
  const tipo = g('af-tipo'); if (tipo && d.tipo !== tipo) return false;
  const custo = g('af-custo'); if (custo && d.custo !== custo) return false;
  const fora = g('af-fora'); if (fora && d.fora !== fora) return false;
  const num = (v) => { const t = String(v ?? '').trim(); if (!t) return null; const x = Number(t.replace(',', '.')); return Number.isFinite(x) ? x : null; };
  const pde = num(g('af-pde')), pate = num(g('af-pate')), preco = Number(d.preco);
  if (pde !== null && preco < pde) return false;
  if (pate !== null && preco > pate) return false;
  const est = g('af-estoque'), e = Number(d.estoque);
  if (est === 'com' && !(e > 0)) return false;
  if (est === 'sem' && e > 0) return false;
  if (est === 'baixo' && !(e < 5)) return false;
  const ven = g('af-vendas'), v = Number(d.vendas);
  if (ven === 'vendeu' && !(v > 0)) return false;
  if (ven === 'parado' && v > 0) return false;
  if (ven === '10' && !(v > 10)) return false;
  const m = g('af-margem');
  if (m) {
    if (d.margem === '') return m === 'sem';
    if (m === 'sem') return false;
    const mg = Number(d.margem);
    if (m === 'neg' && !(mg < 0)) return false;
    if (m === '-15' && !(mg < 15)) return false;
    if (m === '-20' && !(mg < 20)) return false;
    if (m === '-30' && !(mg < 30)) return false;
    if (m === '20-30' && !(mg >= 20 && mg <= 30)) return false;
    if (m === '+30' && !(mg > 30)) return false;
  }
  return true;
}
// Regra permanente de margem. Guardada por loja, ela não reprecifica nada: serve para o portal avisar
// no Telegram quando um custo muda, e para lembrar com que margem mínima você trabalha.
function blocoRegra(d) {
  const rs = (d && d.regras) || [];
  if (!rs.length) return '';
  const ligadas = rs.filter((r) => r.ativa).length;
  return `<details class="bloco regras"><summary><strong>Regra permanente de margem</strong> ${ligadas ? `<span class="pill ok">${ligadas === 1 ? 'ligada' : ligadas + ' ligadas'}</span>` : '<span class="pill">desligada</span>'} (abre quando precisar)</summary>
    <div class="sub-titulo">Com a regra ligada, sempre que um custo mudar você recebe um aviso no Telegram dizendo quantos produtos mudaram e quantos anúncios dependem deles. <b>Nada é reprecificado sozinho</b> — o aviso manda abrir esta tela.</div>
    ${rs.map((r) => `<form id="fregra-${esc(r.ml_user_id)}" class="form-cert">
      <h2 style="border-left-color:var(--ambar)">${esc(r.apelido)}</h2>
      <label>Margem mínima (%)<input name="margem_min" inputmode="decimal" value="${r.margem_min == null ? '' : String(r.margem_min).replace('.', ',')}" placeholder="ex.: 20"></label>
      <label>Piso de margem ao reprecificar (%)<input name="piso_margem" inputmode="decimal" value="${r.piso_margem == null ? '' : String(r.piso_margem).replace('.', ',')}" placeholder="em branco = sem piso"></label>
      <label>Arredondar<select name="arredondar"><option value="">não arredondar</option>${[['90', 'para cima até ,90'], ['99', 'para cima até ,99'], ['inteiro', 'para o real cheio']].map(([v, t]) => `<option value="${v}" ${r.arredondar === v ? 'selected' : ''}>${t}</option>`).join('')}</select></label>
      <label>Não mexer se variar mais de (%)<input name="trava_pct" inputmode="decimal" value="${r.trava_pct == null ? '' : String(r.trava_pct).replace('.', ',')}" placeholder="em branco = sem trava"></label>
      <div class="acoes"><button class="btn primario">${r.ativa ? 'Salvar a regra' : 'Ligar a regra'}</button>
        ${r.ativa ? `<button class="btn" type="button" data-acao="regra-desligar" data-ml="${esc(r.ml_user_id)}">Desligar</button>` : ''}
        ${r.atualizado_em ? `<small class="suave">última alteração em ${dt(r.atualizado_em)}</small>` : ''}</div>
      <div id="mregra-${esc(r.ml_user_id)}"></div></form>`).join('')}
  </details>`;
}
// Custos que mudaram desde a última vez. O histórico vem de um gatilho no banco, então pega qualquer caminho
// de escrita. O bloco só mostra e oferece jogar os afetados no cesto — não reprecifica nada sozinho.
function blocoCustos(c) {
  const ms = (c && c.mudancas) || [];
  if (!ms.length) return '';
  const subiu = ms.filter((m) => m.var_pct > 0), itens = [...new Set(ms.flatMap((m) => m.itens || []))];
  return `<div class="bloco" style="border-top:3px solid var(--ambar)">
    <h2 style="border-left-color:var(--ambar)">Custo mudou nos últimos ${n(c.dias)} dias <span class="pill alerta">${n(ms.length)} produto(s)</span></h2>
    <div class="sub-titulo">${subiu.length ? `<b>${n(subiu.length)}</b> subiram de custo, então a margem desses anúncios caiu. ` : ''}Ao todo <b>${n(itens.length)}</b> anúncio(s) ativos dependem destes códigos.
      O portal não reprecifica nada sozinho: use o botão para jogá-los nos selecionados e conferir a prévia.</div>
    <div class="acoes">${itens.length ? `<button class="btn primario" type="button" data-acao="custos-cesto">Jogar os ${n(itens.length)} anúncios nos selecionados ↓</button>` : ''}</div>
    <div class="tabela"><table class="sem-ordem"><thead><tr><th>Código</th><th>Produto</th><th>Custo antes</th><th>Custo agora</th><th>Variação</th><th>Anúncios</th><th>Quando</th></tr></thead><tbody>
      ${ms.slice(0, 50).map((m) => `<tr><td><small>${esc(m.codigo)}</small></td><td><small>${esc(m.nome || '')}</small></td>
        <td>${brl(m.antes)}</td><td><b>${brl(m.depois)}</b></td>
        <td><span class="pill ${m.var_pct > 0 ? 'erro' : 'ok'}">${m.var_pct > 0 ? '+' : ''}${String(m.var_pct).replace('.', ',')}%</span></td>
        <td>${n(m.anuncios)}</td><td><small class="suave">${dt(m.em)}</small></td></tr>`).join('')}
    </tbody></table></div>${ms.length > 50 ? `<small class="suave">Mostrando 50 de ${n(ms.length)}.</small>` : ''}
    <div id="mcustos"></div></div>`;
}
// Etapa 2: o cesto. Junta anúncios de filtros e páginas diferentes, guardado por pessoa no banco.
// Nada aqui foi enviado ao ML: o envio é a etapa 3, e só do que estiver marcado neste bloco.
function blocoCesto(c) {
  c = Array.isArray(c) ? c : [];
  return `<div class="bloco"><h2>2 · Selecionados para mudança ${c.length ? `<span class="pill alerta">${n(c.length)} anúncio(s)</span>` : ''}</h2>
    <div class="sub-titulo">Os selecionados ficam guardados mesmo se você fechar a tela. Escolha a ação, confira a prévia e só então mande para o Mercado Livre.</div>
    ${!c.length ? '<div class="vazio">Nada selecionado ainda. Marque anúncios na etapa 1 e clique em “Adicionar aos selecionados”.</div>' : `
    <form id="fmassa" class="form-cert"><label>Ação<select name="acao"><option value="preco_pct">Preço: mudar em %</option><option value="preco">Preço: valor fixo</option><option value="margem">Preço: margem (lucro) fixa em %</option><option value="estoque">Estoque: valor fixo</option><option value="pausar">Pausar</option><option value="ativar">Ativar</option></select></label>
      <label>Valor<input name="valor" inputmode="decimal" placeholder="ex.: 5 ou -3"></label>
      <label>Arredondar o preço<select name="arredondar"><option value="">não arredondar</option><option value="90">para cima até ,90</option><option value="99">para cima até ,99</option><option value="inteiro">para o real cheio</option></select></label>
      <label>Margem mínima (%)<input name="piso_margem" inputmode="decimal" placeholder="em branco = sem piso"></label>
      <label>Não mexer se variar mais de (%)<input name="trava_pct" inputmode="decimal" placeholder="em branco = sem trava"></label>
      <label>Agendar para<input name="quando" type="datetime-local"><small class="suave" style="font-weight:400">Em branco manda agora. Agendado, fica na fila esperando a hora.</small></label>
      <button class="btn primario">Enviar ao Mercado Livre</button><div id="mmassa"></div>
      <div class="sub-titulo">Margem fixa: o portal calcula o preço de cada anúncio para dar esse lucro, pela mesma conta das colunas da etapa 1 — custo do produto, frete da faixa, embalagem e tarifa do tipo do anúncio. A margem é sobre o preço de venda. Antes de sair daqui, aparece a prévia com o antes e o depois.</div></form>
    ${filtrosCesto(c)}
    <div class="filtros"><label><input type="checkbox" id="cesto-todos" ${c.length <= MASSA_MAX ? 'checked' : ''}> marcar os que aparecem</label>
      <span id="cesto-marcados" class="suave"></span>
      <button class="btn peq" type="button" data-acao="cesto-marcar500">Marcar só os primeiros ${MASSA_MAX}</button>
      <button class="btn peq" type="button" data-acao="cesto-desmarcar">Desmarcar todos</button>
      <button class="btn peq" type="button" data-acao="cesto-tirar">Tirar dos selecionados</button>
      <button class="btn peq" type="button" data-acao="cesto-limpar">Esvaziar tudo</button>
      <span class="suave" style="font-size:13px">Cada envio leva no máximo ${MASSA_MAX} anúncios. Só vale o que está marcado e aparecendo na lista.</span></div>
    ${c.length > MASSA_MAX ? `<div class="aviso">Você tem ${n(c.length)} anúncios nos selecionados. A tela abriu com os primeiros ${MASSA_MAX} marcados; depois de enviar, os outros continuam aqui para a próxima leva.</div>` : ''}
    <div class="tabela"><table id="tab-cesto" class="sem-ordem"><thead><tr><th></th><th>Anúncio</th><th>SKU</th><th>Tipo</th><th>Preço hoje</th><th>Estoque</th><th>Status</th><th>Já mexido?</th><th>Entrou</th></tr></thead><tbody>
      ${c.map((i, k) => `<tr data-busca="${esc(`${i.titulo || ''} ${i.sku || ''} ${i.id}`.toLowerCase())}" data-st="${esc(i.status || '')}" data-loja="${esc(i.loja || '')}" data-tipo="${i.tipo_anuncio === 'gold_pro' ? 'premium' : i.tipo_anuncio ? 'classico' : ''}" data-envio="${esc(i.envio || 'nunca')}" data-preco="${Number(i.preco) || 0}" data-estoque="${i.estoque == null ? '' : Number(i.estoque)}">
        <td><input type="checkbox" class="cesto-sel" value="${esc(i.id)}" ${k < MASSA_MAX ? 'checked' : ''}></td>
        <td><small>${esc(i.titulo || '(anúncio não sincronizado)')}</small><br><small class="suave">${esc(i.id)}</small></td>
        <td><small>${esc(i.sku || '')}</small></td><td><small>${i.tipo_anuncio === 'gold_pro' ? 'Premium' : i.tipo_anuncio ? 'Clássico' : '—'}</small></td>
        <td>${brl(i.preco)}</td><td>${i.estoque == null ? '—' : n(i.estoque)}</td>
        <td>${i.status ? `<span class="pill ${i.status === 'active' ? 'ok' : ''}">${esc(i.status === 'active' ? 'ativo' : i.status === 'paused' ? 'pausado' : i.status)}</span>` : '—'}</td>
        <td>${i.envio ? `<small>${esc(ROTULO_ENVIO_CESTO[i.envio] || i.envio)}<br><span class="suave">${esc(ROTULO_ACAO_CESTO[i.envio_tipo] || i.envio_tipo || '')} · ${dt(i.envio_em)}</span></small>` : '<small class="suave">nunca</small>'}</td>
        <td><small class="suave">${dt(i.criado_em)}</small></td></tr>`).join('')}
    </tbody></table></div>`}</div>`;
}
// Etapa 3: o que já saiu do cesto e está esperando o ML. Só aparece quando tem algo.
function blocoFila(f) {
  const itens = (f && f.itens) || [];
  if (!itens.length) return '';
  return `<div class="bloco"><h2>3 · Na fila para o Mercado Livre <span class="pill alerta">${n(f.total || itens.length)} esperando</span></h2>
    <div class="sub-titulo">Saiu dos selecionados e está indo para o ML, 60 chamadas por minuto. Assim que o ML responde, o anúncio sai daqui e aparece embaixo, com o resultado.
      ${f.escrita ? '<span class="pill ok">trava de escrita ligada</span>' : '<span class="pill erro">trava de escrita desligada: nada muda no ML até liberar no Admin</span>'}</div>
    <div class="tabela"><table id="tab-fila" class="sem-ordem"><thead><tr><th>Entrou</th><th>Anúncio</th><th>SKU</th><th>Ação</th><th>Antes</th><th>Depois</th><th>Situação</th><th>Tentativas</th></tr></thead><tbody>
      ${itens.slice(0, 300).map((i) => `<tr><td><small>${dt(i.criado_em)}</small></td>
        <td><small>${esc(i.titulo || i.item)}</small><br><small class="suave">${esc(i.item)}</small></td><td><small>${esc(i.sku || '')}</small></td>
        <td><small>${esc(ACAO_NOME[String(i.tipo).replace('massa_', '')] || i.tipo)}</small></td>
        <td>${valorLote(i.antes)}</td><td><b>${valorLote(i.depois)}</b></td>
        <td><span class="pill ${i.status === 'bloqueado' ? 'erro' : ''}">${esc(i.status)}</span>${i.tentar_apos && i.status === 'pendente' ? `<br><small class="suave">${Number(i.tentativas) > 0 ? 'tenta de novo às' : 'agendado para'} ${dt(i.tentar_apos)}</small>` : ''}</td>
        <td>${n(i.tentativas)}</td></tr>`).join('')}
    </tbody></table></div>${itens.length > 300 ? `<small class="suave">Mostrando 300 de ${n(itens.length)}.</small>` : ''}</div>`;
}
const ROTULO_ENVIO_CESTO = { enviado: 'já enviado', fila: 'na fila', erro: 'deu erro', desfeito: 'desfeito' };
const ROTULO_ACAO_CESTO = { preco_pct: 'preço %', preco: 'preço', margem: 'margem', estoque: 'estoque', pausar: 'pausar', ativar: 'ativar', desfazer: 'desfazer' };
// Filtros dos selecionados (etapa 2). Ids com prefixo cf- para não misturar com os filtros da etapa 1.
const FILTROS_CESTO_IDS = ['cf-busca', 'cf-st', 'cf-loja', 'cf-tipo', 'cf-envio', 'cf-estoque', 'cf-pde', 'cf-pate'];
function filtrosCesto(c) {
  const lojas = [...new Set((c || []).map((i) => i.loja).filter(Boolean))];
  const nomeLoja = (v) => (EU?.lojas || []).find((x) => String(x.id) === String(v))?.apelido || v;
  return `<div class="filtros"><input id="cf-busca" class="filtro" placeholder="Filtrar os selecionados por título, SKU ou MLB…" autocomplete="off">
      <select id="cf-envio"><option value="">já mexido: tanto faz</option><option value="nunca">ainda não enviados</option><option value="mexido">já enviados ou na fila</option><option value="enviado">só já enviados</option><option value="fila">só na fila</option><option value="erro">só com erro</option><option value="desfeito">só desfeitos</option></select>
      <select id="cf-st"><option value="">todos os status</option><option value="active">ativos</option><option value="paused">pausados</option><option value="under_review">em revisão</option><option value="closed">finalizados</option></select></div>
    <div class="filtros-linha">
      ${lojas.length > 1 ? `<label>Loja <select id="cf-loja"><option value="">todas (${lojas.length})</option>${lojas.map((v) => `<option value="${esc(v)}">${esc(nomeLoja(v))}</option>`).join('')}</select></label>` : ''}
      <label>Tipo <select id="cf-tipo"><option value="">todos</option><option value="premium">Premium</option><option value="classico">Clássico</option></select></label>
      <label>Estoque <select id="cf-estoque"><option value="">todos</option><option value="com">com estoque</option><option value="sem">sem estoque</option><option value="baixo">abaixo de 5</option></select></label>
      <label>Preço de <input id="cf-pde" class="filtro" inputmode="decimal" placeholder="R$" style="width:90px"></label>
      <label>até <input id="cf-pate" class="filtro" inputmode="decimal" placeholder="R$" style="width:90px"></label>
      <button class="btn peq" type="button" data-acao="cesto-filtros-limpar">Limpar filtros</button>
      <span id="cf-vis" class="suave"></span></div>`;
}
// esconde as linhas que não passam; o que está escondido nunca conta como marcado nem é enviado
function filtrarCesto() {
  const g = (id) => document.getElementById(id)?.value || '';
  const num = (v) => { const t = String(v ?? '').trim(); if (!t) return null; const x = Number(t.replace(',', '.')); return Number.isFinite(x) ? x : null; };
  const t = g('cf-busca').toLowerCase().trim(), st = g('cf-st'), loja = g('cf-loja'), tipo = g('cf-tipo'), env = g('cf-envio'), est = g('cf-estoque'), pde = num(g('cf-pde')), pate = num(g('cf-pate'));
  let vis = 0, tot = 0;
  document.querySelectorAll('#tab-cesto tbody tr[data-busca]').forEach((tr) => {
    const d = tr.dataset, preco = Number(d.preco), e = d.estoque === '' ? NaN : Number(d.estoque);
    const fora = (t && !d.busca.includes(t)) || (st && d.st !== st) || (loja && d.loja !== loja) || (tipo && d.tipo !== tipo)
      || (env === 'mexido' ? !['enviado', 'fila'].includes(d.envio) : env && d.envio !== env)
      || (est === 'com' && !(e > 0)) || (est === 'sem' && e > 0) || (est === 'baixo' && !(e < 5))
      || (pde !== null && preco < pde) || (pate !== null && preco > pate);
    tr.hidden = !!fora; tot++; if (!fora) vis++;
  });
  const el = document.getElementById('cf-vis');
  if (el) el.textContent = vis === tot ? '' : `${n(vis)} de ${n(tot)} aparecendo`;
  contarMarcadosCesto();
}
// só conta o que está marcado E aparecendo: linha escondida pelo filtro não vai no envio
const marcadosCesto = () => [...document.querySelectorAll('#tab-cesto tbody tr:not([hidden]) .cesto-sel:checked')].map((c) => c.value);
function contarMarcadosCesto() {
  const el = document.getElementById('cesto-marcados'); if (!el) return;
  const m = marcadosCesto().length;
  el.innerHTML = !m ? '' : m > MASSA_MAX ? `<span class="pill alerta">${m} marcados — ${MASSA_MAX} é o máximo por envio</span>` : `${m} marcado(s)`;
}
// Histórico da edição em massa: um lote por envio, com o valor anterior guardado para desfazer.
const ACAO_NOME = { margem: 'Margem fixa', preco_pct: 'Preço em %', preco: 'Preço fixo', estoque: 'Estoque fixo', pausar: 'Pausar', ativar: 'Ativar', desfazer: 'Desfazer' };
function rotuloLote(l) {
  const p = l.parametros || {}, nome = ACAO_NOME[l.acao] || l.acao;
  if (l.acao === 'margem') return `${nome} ${String(p.margem).replace('.', ',')}%`;
  if (l.acao === 'preco_pct') return `${nome} ${Number(p.valor) > 0 ? '+' : ''}${String(p.valor).replace('.', ',')}%`;
  if (l.acao === 'preco') return `${nome} ${brl(p.valor)}`;
  if (l.acao === 'estoque') return `${nome} ${n(p.valor)}`;
  if (l.acao === 'desfazer') return `${nome} do lote ${esc(String(p.lote || ''))}`;
  return nome;
}
function resultadoLote(l) {
  const partes = [];
  if (l.ok) partes.push(`<span class="pill ok">${n(l.ok)} aceitos</span>`);
  if (l.fila) partes.push(`<span class="pill">${n(l.fila)} na fila</span>`);
  if (l.bloqueado) partes.push(`<span class="pill alerta">${n(l.bloqueado)} bloqueados</span>`);
  if (l.erro) partes.push(`<span class="pill erro">${n(l.erro)} com erro</span>`);
  if (l.desfeito_em) partes.push(`<br><small class="suave">desfeito em ${dt(l.desfeito_em)}</small>`);
  return partes.join(' ') || '<span class="suave">sem itens</span>';
}
// só dá para desfazer o que o ML aceitou ou o que ainda está na fila; lote já desfeito não repete
const podeDesfazer = (l) => !l.desfeito_em && (l.ok > 0 || l.fila > 0 || l.bloqueado > 0);
function blocoLotes(ls) {
  ls = Array.isArray(ls) ? ls : [];
  return `<div class="bloco"><h2>Já enviado ao Mercado Livre</h2>
    <div class="sub-titulo">Cada envio vira um lote, com o valor que cada anúncio tinha antes. Desfazer devolve os anúncios ao valor anterior, pela mesma fila e sob as mesmas travas de escrita.</div>
    <div class="tabela"><table id="tab-lotes" class="sem-ordem"><thead><tr><th>Quando</th><th>Ação</th><th>Anúncios</th><th>Quem</th><th>Resultado no ML</th><th></th></tr></thead><tbody>
    ${ls.map((l) => `<tr><td>${dt(l.criado_em)}</td><td><b>${rotuloLote(l)}</b></td><td>${n(l.itens)}</td><td><small>${esc(l.quem || '')}</small></td><td>${resultadoLote(l)}</td>
      <td><button class="btn peq" type="button" data-acao="lote-ver" data-id="${esc(l.id)}">Ver itens</button>${podeDesfazer(l) ? ` <button class="btn peq" type="button" data-acao="lote-desfazer" data-id="${esc(l.id)}">Desfazer</button>` : ''}</td></tr>
      <tr hidden id="lote-${esc(l.id)}"><td colspan="6" class="lote-itens"></td></tr>`).join('') || '<tr><td colspan="6" class="vazio">Nenhuma alteração em massa ainda. O que você mandar aparece aqui, com o antes e o depois.</td></tr>'}
    </tbody></table></div><div id="mlote"></div></div>`;
}
// mostra o antes e o depois de cada anúncio do lote, seja preço, estoque ou status
function valorLote(v) {
  if (!v || typeof v !== 'object') return '—';
  if (v.price !== undefined) return brl(v.price);
  if (v.available_quantity !== undefined) return n(v.available_quantity);
  if (v.status !== undefined) return esc(v.status === 'paused' ? 'pausado' : v.status === 'active' ? 'ativo' : String(v.status));
  return '—';
}
function tabelaItensLote(r) {
  return `<table class="sem-ordem" style="margin:4px 0"><thead><tr><th>Anúncio</th><th>SKU</th><th>Antes</th><th>Depois</th><th>Resposta do ML</th></tr></thead><tbody>
    ${(r.itens || []).slice(0, 300).map((i) => `<tr><td><small>${esc(i.titulo || i.id)}</small><br><small class="suave">${esc(i.id)}</small></td><td><small>${esc(i.sku || '')}</small></td>
      <td>${valorLote(i.antes)}</td><td><b>${valorLote(i.depois)}</b></td>
      <td>${i.status === 'ok' ? `<span class="pill ok">${i.http_status || 200}</span>` : i.status === 'erro' ? `<span class="pill erro">${i.http_status || 'erro'}</span>` : `<span class="pill">${esc(i.status)}</span>`}
        ${i.concluido_em ? `<small class="suave">${dt(i.concluido_em)}</small>` : ''}${i.status === 'erro' && i.resposta ? `<br><small class="suave">${esc(i.resposta)}</small>` : ''}</td></tr>`).join('')}
    </tbody></table>${(r.itens || []).length > 300 ? `<small class="suave">Mostrando 300 de ${n(r.itens.length)}.</small>` : ''}`;
}
function filtrarTabela() {
  const t = (document.getElementById('filtro-anun')?.value || document.getElementById('filtro-prod')?.value || '').toLowerCase().trim();
  const st = document.getElementById('filtro-st')?.value || '';
  document.querySelectorAll('#tab-anun tbody tr[data-busca], #tab-prod tbody tr[data-busca]').forEach((tr) => {
    const fora = (t && !tr.dataset.busca.includes(t)) || (st && tr.dataset.st !== st) || !passaFiltrosAnuncio(tr);
    tr.dataset.filtrado = fora ? '1' : '';
    tr.hidden = !!fora;
  });
  contarFiltrosAtivos();
  paginarAnuncios(); // a paginação decide quais linhas filtradas aparecem nesta página
}
// Em que ponto da vida o rascunho está: nunca enviado, esperando na fila, criado no ML, ou parado com erro.
function faseRasc(r) {
  if (!r.job_id) return 'enviar';
  if (r.job_status === 'ok') return 'ok';
  if (r.job_status === 'erro' || r.job_status === 'bloqueado') return 'erro';
  return 'fila';
}
function filtrarRascunhos() {
  const t = (document.getElementById('filtro-rasc')?.value || '').toLowerCase().trim();
  const f = document.getElementById('rasc-fase')?.value ?? 'enviar';
  const g = document.getElementById('rasc-lote')?.value || '';
  document.querySelectorAll('#tab-rasc tbody tr[data-busca]').forEach((tr) => {
    const fora = (t && !tr.dataset.busca.includes(t)) || (f && tr.dataset.fase !== f) || (g && tr.dataset.lote !== g);
    tr.dataset.filtrado = fora ? '1' : '';
    // o que sai do filtro não pode seguir marcado: senão você enviaria coisa que não está vendo
    if (fora) { const c = tr.querySelector('.rasc-sel'); if (c) c.checked = false; }
    tr.hidden = !!fora;
  });
  const td = document.getElementById('rasc-todos'); if (td) td.checked = false;
  window.__RASC_PAG = 1;
  paginarRascunhos();
}
function paginarRascunhos() {
  const linhas = [...document.querySelectorAll('#tab-rasc tbody tr[data-busca]')];
  if (!linhas.length || !document.getElementById('rasc-pag-status')) return;
  const visiveis = linhas.filter((tr) => tr.dataset.filtrado !== '1');
  const tam = Number(window.__RASC_TAM ?? 20);
  const total = visiveis.length;
  const paginas = tam > 0 ? Math.max(1, Math.ceil(total / tam)) : 1;
  if (!window.__RASC_PAG || window.__RASC_PAG > paginas) window.__RASC_PAG = 1;
  const pag = window.__RASC_PAG;
  const ini = tam > 0 ? (pag - 1) * tam : 0, fim = tam > 0 ? ini + tam : total;
  visiveis.forEach((tr, i) => { tr.hidden = i < ini || i >= fim; });
  linhas.filter((tr) => tr.dataset.filtrado === '1').forEach((tr) => (tr.hidden = true));
  const st = document.getElementById('rasc-pag-status');
  if (st) st.textContent = total ? `${ini + 1}–${Math.min(fim, total)} de ${total}` : '0 de 0';
  const ant = document.querySelector('[data-acao="rasc-pag-ant"]'), prox = document.querySelector('[data-acao="rasc-pag-prox"]');
  if (ant) ant.disabled = pag <= 1;
  if (prox) prox.disabled = tam <= 0 || pag >= paginas;
  contarMarcadosRasc();
}
function contarMarcadosMassa() {
  const el = document.getElementById('massa-marcados'); if (!el) return;
  const m = document.querySelectorAll('#tab-anun tbody .massa-sel:checked').length;
  // acima do teto a fila recusa: avisa aqui, na hora de marcar, e não depois de enviar
  el.innerHTML = !m ? '' : m > MASSA_MAX ? `<span class="pill alerta">${m} marcados — ${MASSA_MAX} é o máximo por envio</span>` : `${m} marcado(s)`;
}
function contarMarcadosRasc() {
  const el = document.getElementById('rasc-marcados'); if (!el) return;
  const m = document.querySelectorAll('#tab-rasc tbody .rasc-sel:checked').length;
  el.textContent = m ? `${m} marcado(s)` : '';
}
// Paginação da tabela de anúncios, igual à de produtos: só mostra a página escolhida do que passou no filtro.
function paginarAnuncios() {
  const linhas = [...document.querySelectorAll('#tab-anun tbody tr[data-busca]')];
  if (!linhas.length || !document.getElementById('anun-pag-status')) return;
  const visiveis = linhas.filter((tr) => tr.dataset.filtrado !== '1');
  const tam = Number(window.__ANUN_TAM ?? 20);
  const total = visiveis.length;
  const paginas = tam > 0 ? Math.max(1, Math.ceil(total / tam)) : 1;
  if (!window.__ANUN_PAG || window.__ANUN_PAG > paginas) window.__ANUN_PAG = 1;
  const pag = window.__ANUN_PAG;
  const ini = tam > 0 ? (pag - 1) * tam : 0, fim = tam > 0 ? ini + tam : total;
  visiveis.forEach((tr, i) => { tr.hidden = i < ini || i >= fim; });
  linhas.filter((tr) => tr.dataset.filtrado === '1').forEach((tr) => (tr.hidden = true));
  const st = document.getElementById('anun-pag-status');
  if (st) st.textContent = total ? `${ini + 1}–${Math.min(fim, total)} de ${total}` : '0 de 0';
  const ant = document.querySelector('[data-acao="anun-pag-ant"]'), prox = document.querySelector('[data-acao="anun-pag-prox"]');
  if (ant) ant.disabled = pag <= 1;
  if (prox) prox.disabled = tam <= 0 || pag >= paginas;
}
function baixarCsv(nome, linhas) {
  const cel = (v) => { const s = v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v); return /[";\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
  const cab = Object.keys(linhas[0] || { vazio: '' });
  const txt = '﻿' + [cab.join(';'), ...linhas.map((l) => cab.map((c) => cel(l[c])).join(';'))].join('\n');
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([txt], { type: 'text/csv;charset=utf-8' })); a.download = nome; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
function carregarXlsx() {
  return window.XLSX ? Promise.resolve() : new Promise((ok, falha) => { const sc = document.createElement('script');
    sc.src = 'https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js'; sc.integrity = 'sha512-r22gChDnGvBylk90+2e/ycr3RVrDi8DIOkIGNhJlKfuyQM4tIRAI062MaV8sfjQKYVGjOBaZBOA87z+IhZE9DA=='; sc.crossOrigin = 'anonymous'; sc.onload = ok; sc.onerror = falha; document.head.appendChild(sc); });
}
// lê a planilha de carga do ML: cabeçalho na linha 3, dados a partir da linha 7
async function lerPlanilhaCarga(arq) {
  await carregarXlsx();
  const wb = XLSX.read(await arq.arrayBuffer(), { type: 'array' });
  const linhas = [];
  for (const nome of wb.SheetNames) {
    const m = XLSX.utils.sheet_to_json(wb.Sheets[nome], { header: 1, defval: '' });
    const cab = (m[2] || []).map((c) => String(c).toLowerCase());
    const col = (re) => cab.findIndex((c) => re.test(c));
    const c = { titulo: col(/^t[ií]tulo/), fotos: col(/^fotos/), sku: col(/^sku$/), estoque: col(/^estoque/), preco: col(/^pre[cç]o/), descricao: col(/^descri/), tipo: col(/^tipo de an/), frete: col(/^custo de envio/),
      condicao: col(/^condi/), garantia_tipo: col(/^tipo de garantia/), garantia_tempo: col(/^tempo de garantia/), garantia_unid: col(/^unidade de tempo de garantia/), marca: col(/^marca$/), part_number: col(/^n[uú]mero de pe/),
      material: col(/^material$/), comprimento: col(/^comprimento$/), comprimento_unid: col(/^unidade de comprimento/), origem: col(/^origem$/), lugar: col(/^lugar de coloca/) };
    if (c.titulo < 0 || c.sku < 0 || c.preco < 0) continue;
    for (const row of m.slice(6)) {
      if (!String(row[c.titulo] || '').trim()) continue;
      const o = {}; for (const [k, i] of Object.entries(c)) if (i >= 0) o[k] = row[i]; linhas.push(o);
    }
  }
  return linhas;
}
// lê a planilha de cadastro de produtos: cabeçalho na primeira linha, com o nome das colunas (em qualquer ordem).
// a composição dos kits fica numa aba à parte (ex.: "composicao"), uma linha por componente: codigo (do kit), componente, qtd.
async function lerPlanilhaProdutos(arq) {
  await carregarXlsx();
  const wb = XLSX.read(await arq.arrayBuffer(), { type: 'array' });
  const COL = ['codigo', 'nome', 'custo', 'peso', 'estoque', 'ncm', 'ean', 'marca', 'linha', 'fornecedor', 'pp', 'cfop', 'csosn', 'cest', 'tipo', 'estoque_auto'];
  const linhas = [];
  const composPorKit = {};
  for (const nome of wb.SheetNames) {
    const m = XLSX.utils.sheet_to_json(wb.Sheets[nome], { header: 1, defval: '' });
    if (!m.length) continue;
    const cab = (m[0] || []).map((c) => String(c).trim().toLowerCase());
    // aba de composição: nome da aba começa com "composi" OU tem as colunas codigo + componente
    if (/^composi/i.test(nome.trim()) || (cab.includes('codigo') && cab.includes('componente'))) {
      const iCod = cab.indexOf('codigo'), iComp = cab.indexOf('componente'), iQtd = cab.indexOf('qtd');
      if (iCod >= 0 && iComp >= 0) {
        for (const row of m.slice(1)) {
          const kit = String(row[iCod] ?? '').trim(), comp = String(row[iComp] ?? '').trim();
          if (!kit || !comp) continue;
          const qtd = Math.max(1, Number(iQtd >= 0 ? row[iQtd] : 1) || 1);
          (composPorKit[kit] ||= []).push({ codigo: comp, qtd });
        }
        continue;
      }
    }
    const idx = Object.fromEntries(COL.map((c) => [c, cab.indexOf(c)]));
    if (idx.codigo < 0) continue;
    for (const row of m.slice(1)) {
      const cod = String(row[idx.codigo] ?? '').trim(); if (!cod) continue;
      const o = {}; for (const c of COL) { const i = idx[c]; if (i >= 0 && row[i] !== '' && row[i] != null) o[c] = row[i]; } linhas.push(o);
    }
  }
  for (const it of linhas) if (composPorKit[it.codigo]) it.composicao = composPorKit[it.codigo];
  return linhas;
}

document.addEventListener('input', (ev) => { if (ev.target.id === 'cf-busca' || ev.target.id === 'cf-pde' || ev.target.id === 'cf-pate') filtrarCesto(); });
document.addEventListener('input', (ev) => { if (ev.target.id === 'filtro-anun' || ev.target.id === 'af-pde' || ev.target.id === 'af-pate') filtrarTabela(); });
document.addEventListener('input', (ev) => { if (ev.target.id === 'filtro-rasc') filtrarRascunhos(); });
document.addEventListener('change', (ev) => { if (ev.target.classList?.contains('rasc-sel')) contarMarcadosRasc(); });
document.addEventListener('change', (ev) => { if (ev.target.classList?.contains('massa-sel')) contarMarcadosMassa(); });
document.addEventListener('change', (ev) => { if (ev.target.classList?.contains('cesto-sel')) contarMarcadosCesto(); });
function filtrarProdutos() {
  const g = (id) => document.getElementById(id)?.value || '';
  const t = g('filtro-prod').toLowerCase().trim(), fo = g('pf-forn'), si = g('pf-sit'), pr = g('pf-prop'), au = g('pf-auto'), an = g('pf-anun'), ca = g('pf-cad'), ve = g('pf-vend');
  document.querySelectorAll('#tab-prod tbody tr[data-busca]').forEach((tr) => { const d = tr.dataset;
    d.filtrado = ((t && !d.busca.includes(t)) || (fo && d.forn !== fo) || (si && d.sit !== si) || (pr && d.prop !== pr) || (au && d.auto !== au) || (an && d.anun !== an) || (ca && !d.cad.split(' ').includes(ca)) || (ve && d.vend !== ve)) ? '1' : '0'; });
  window.__PROD_PAG = 1;
  paginarProdutos();
}
document.addEventListener('input', (ev) => { if (ev.target.id === 'filtro-prod') filtrarProdutos(); });
document.addEventListener('input', (ev) => { if (ev.target.form && ev.target.form.id === 'fanun') atualizarPreviaAnuncio(); });
document.addEventListener('change', async (ev) => {
  const el = ev.target;
  if (['pf-forn', 'pf-sit', 'pf-prop', 'pf-auto', 'pf-anun', 'pf-cad', 'pf-vend'].includes(el.id)) filtrarProdutos();
  if (el.id === 'pf-tam') { window.__PROD_TAM = Number(el.value); window.__PROD_PAG = 1; paginarProdutos(); }
  if (el.id === 'af-tam') { window.__ANUN_TAM = Number(el.value); window.__ANUN_PAG = 1; paginarAnuncios(); }
  if (el.dataset.acao === 'forn-auto') {
    if (!confirm(`${el.checked ? 'Ligar' : 'Desligar'} a consulta automática de estoque pela API do fornecedor ${el.dataset.nome}?`)) { el.checked = !el.checked; return; }
    const r = await api('/api/fornecedores', { method: 'POST', body: JSON.stringify({ dono: el.dataset.dono, nome: el.dataset.nome, estoque_auto: el.checked }) });
    if (r.erro) { el.checked = !el.checked; return msg('mforn', r.erro); } rotear(); }
  if (el.classList.contains('prod-auto')) { const r = await api('/api/produtos/estoque-auto', { method: 'POST', body: JSON.stringify({ codigo: el.dataset.cod, valor: el.value }) }); msg('mprod', r.erro || 'Exceção salva.', !r.erro); }
});
document.addEventListener('change', async (ev) => {
  const el = ev.target;
  if (el.id === 'filtro-st' || FILTROS_IDS.includes(el.id)) filtrarTabela();
  if (el.id === 'sel-dias') { window.__DIAS = Number(el.value); rotear(); }
  if (el.id === 'sel-sim') { window.__SIM = el.value; rotear(); }
  if (el.id === 'sel-top') { window.__TOPN = Number(el.value); rotear(); }
  if (el.id === 'sel-stv') { window.__STV = el.value; rotear(); }
  if (el.id === 'sel-frs') { window.__FRS = el.value; rotear(); }
  if (el.id === 'sel-ordem') { window.__ORDEM = el.value; rotear(); }
  if (el.id === 'busca-an') { window.__BUSCA = el.value; rotear(); }
  if (el.id === 'sel-mes') { window.__MES = el.value; rotear(); }
  if (el.name === 'tipo' && el.form && el.form.id === 'fprod') { document.getElementById('fprod-comp-wrap').hidden = el.value !== 'kit'; atualizarCamposFiscaisKit(el.value === 'kit'); }
  if (el.name === 'produto' && el.form && el.form.id === 'fanun') return aplicarProdutoAnuncio();
  if (el.form && el.form.id === 'fanun') atualizarPreviaAnuncio();
  if (el.id === 'selperg') { window.__PERG = el.value; rotear(); }
  if (el.id === 'massa-todos') { document.querySelectorAll('#tab-anun tbody tr:not([hidden]) .massa-sel').forEach((c) => (c.checked = el.checked)); contarMarcadosMassa(); }
  if (el.id === 'cesto-todos') { document.querySelectorAll('#tab-cesto tbody tr:not([hidden]) .cesto-sel').forEach((c) => (c.checked = el.checked)); contarMarcadosCesto(); }
  if (FILTROS_CESTO_IDS.includes(el.id) && el.tagName === 'SELECT') filtrarCesto();
  // marca só o que está na tela agora (filtro + página), nunca a lista inteira escondida
  if (el.id === 'rasc-todos') { document.querySelectorAll('#tab-rasc tbody tr:not([hidden]) .rasc-sel').forEach((c) => (c.checked = el.checked)); contarMarcadosRasc(); }
  if (el.id === 'rasc-fase' || el.id === 'rasc-lote') filtrarRascunhos();
  if (el.id === 'rasc-tam') { window.__RASC_TAM = Number(el.value); window.__RASC_PAG = 1; paginarRascunhos(); }
  if (el.classList.contains('ed-custo')) { const r = await api('/api/produtos', { method: 'POST', body: JSON.stringify({ codigo: el.dataset.cod, custo: el.value }) }); msg('mprod', r.erro || 'Custo salvo.', !r.erro); }
  if (el.classList.contains('ed-fiscal')) { const r = await api('/api/produtos', { method: 'POST', body: JSON.stringify({ codigo: el.dataset.cod, [el.dataset.campo]: el.value }) }); msg('mfiscal', r.erro || 'Salvo.', !r.erro); }
  if (el.classList.contains('sit-capa')) { const r = await api('/api/capas', { method: 'POST', body: JSON.stringify({ capa: el.dataset.capa, situacao: el.value }) }); if (r.erro) alert(r.erro); }
});
document.addEventListener('submit', async (ev) => {
  const f = ev.target; const id = f.id;
  const corpo = () => Object.fromEntries(new FormData(f).entries());
  const enviar = async (rota, dados, m, recarregar = true) => { const r = await api(rota, { method: 'POST', body: JSON.stringify(dados) }); if (r.erro) return msg(m, r.erro); if (r.aviso) msg(m, r.aviso, true); if (recarregar && !r.aviso) rotear(); return r; };
  if (id === 'fresp') { ev.preventDefault(); await enviar('/api/respostas', corpo(), 'mresp'); }
  if (id === 'fkit') { ev.preventDefault(); await enviar('/api/kits', corpo(), 'mkit'); }
  if (id === 'fprod') { ev.preventDefault(); const d = corpo();
    if (!d.codigo.trim()) return msg('mfprod', 'Informe o código do produto.');
    const body = { codigo: d.codigo.trim() };
    if (window.__PROD_NOVO) { body.novo = true; body.fornecedor = d.fornecedor || 'CenterParts'; }
    for (const c of ['nome', 'custo', 'peso', 'ean', 'ncm', 'cfop', 'origem', 'csosn', 'cest', 'marca', 'linha', 'pp']) if (d[c] !== '') body[c] = d[c];
    body.estoque_auto = d.estoque_auto || '';
    if (d.tipo) body.tipo = d.tipo;
    if (d.tipo === 'kit') {
      const itens = String(d.composicao_txt || '').split(/[\n,;]+/).map((s) => s.trim()).filter(Boolean).map((s) => { const [c, qd] = s.split(/\s*[x×*]\s*|\s+/); return { codigo: c, qtd: Math.max(1, Number(qd) || 1) }; }).slice(0, 30);
      if (!itens.length) return msg('mfprod', 'Informe ao menos um componente na composição (ex.: 8450515 x2).');
      body.composicao = itens;
    }
    await enviar('/api/produtos', body, 'mfprod'); }
  if (id === 'fanun') { ev.preventDefault(); const d = corpo();
    const falta = atualizarPreviaAnuncio();
    if (falta && falta.length) return msg('mfanun', 'Falta preencher: ' + falta.join(', ') + '.');
    const edit = window.__ANUN_EDIT;
    const enviar = ev.submitter && ev.submitter.dataset.envio === 'sim';

    // 1) edição de anúncio já criado: grava no ML, só o que mudou
    if (edit) {
      const mudancas = [];
      if (String(d.titulo || '') !== String(edit.titulo || '')) mudancas.push(`título: "${edit.titulo}" → "${d.titulo}"`);
      if (Number(String(d.preco).replace(',', '.')) !== Number(edit.preco)) mudancas.push(`preço: ${edit.preco} → ${d.preco}`);
      if (Number(d.estoque) !== Number(edit.estoque)) mudancas.push(`estoque: ${edit.estoque} → ${d.estoque}`);
      if (d.situacao !== edit.situacao) mudancas.push(`situação: ${edit.situacao === 'active' ? 'ativo' : 'pausado'} → ${d.situacao === 'active' ? 'ativo' : 'pausado'}`);
      // fotos só entram se a lista ficou diferente da que está no ar (ordem conta: a primeira é a capa)
      const fotosNovas = String(d.fotos || '').split(/[\s,;]+/).filter((x) => /^https:\/\//.test(x));
      const fotosAntigas = Array.isArray(edit.fotos_urls) ? edit.fotos_urls : [];
      const fotosMudaram = fotosNovas.length && fotosNovas.join('\n') !== fotosAntigas.join('\n');
      if (fotosMudaram) mudancas.push(`fotos: ${fotosAntigas.length || '?'} → ${fotosNovas.length}, e a capa passa a ser a primeira da lista`);
      if (!fotosNovas.length && fotosAntigas.length) mudancas.push('(campo de fotos vazio: as fotos de hoje ficam como estão)');
      if (String(d.descricao || '').trim()) mudancas.push('descrição: substituída pelo texto digitado');
      if (!mudancas.filter((x) => !x.startsWith('(')).length) return msg('mfanun', 'Nada mudou — nenhuma chamada seria feita ao Mercado Livre.');
      if (!(await confirmarTela(`Gravar no Mercado Livre, no anúncio ${edit.id}:\n\n• ${mudancas.join('\n• ')}\n\nIsso entra na fila e vale para o anúncio que está no ar.`, 'Gravar no ML'))) return msg('mfanun', 'Nada foi feito.', true);
      // fotos iguais às de hoje não viajam: sem isso, salvar qualquer campo regravaria a lista inteira à toa
      const r = await api('/api/anuncios/editar', { method: 'POST', body: JSON.stringify({ ...d, fotos: fotosMudaram ? d.fotos : '', id: edit.id }) });
      if (r.erro) return msg('mfanun', r.erro);
      document.getElementById('modal-anun').hidden = true; return rotear();
    }

    // 2) cadastro novo: sempre grava o rascunho primeiro (zero chamada ao ML)
    const r = await api('/api/rascunhos/novo', { method: 'POST', body: JSON.stringify(d) });
    if (r.erro) return msg('mfanun', r.erro);
    if (!enviar) { f.reset(); atualizarPreviaAnuncio(); return msg('mfanun', r.aviso || 'Rascunho criado.', true); }

    // 3) ...e, se foi pelo botão de enviar, manda o rascunho para a fila de criação
    const ativo = d.nascer === 'ativo';
    const texto = `Criar no Mercado Livre o anúncio do SKU ${r.sku}, ${ativo ? 'ATIVO (no ar assim que for criado)' : 'pausado'}.`
      + (ativo ? '\n\nEle nasce sem compatibilidade de veículos, que só pode ser gravada depois — e, com estoque, pode vender antes disso.' : '')
      + '\n\nCriar anúncio não tem desfazer.';
    if (!(await confirmarTela(texto, ativo ? 'Criar ativo' : 'Criar pausado'))) return msg('mfanun', 'Rascunho salvo. Nada foi enviado ao Mercado Livre.', true);
    const e = await api('/api/rascunhos/enviar', { method: 'POST', body: JSON.stringify({ ids: [r.id], loja: d.loja, situacao: ativo ? 'ativo' : 'pausado' }) });
    if (e.erro) return msg('mfanun', e.erro);
    f.reset(); atualizarPreviaAnuncio();
    msg('mfanun', e.aviso || 'Enviado para a fila.', true); }
  if (id === 'fcusto') { ev.preventDefault(); await enviar('/api/custos', corpo(), 'mcusto'); }
  if (id === 'fcad') { ev.preventDefault(); const r = await api('/api/fiscal/cadastro', { method: 'POST', body: JSON.stringify(corpo()) }); if (r.erro) { document.getElementById('rcad').innerHTML = ''; return msg('mcad', r.erro); } document.getElementById('mcad').innerHTML = ''; document.getElementById('rcad').innerHTML = cadResultado(r); }
  if (id === 'fdreaj') { ev.preventDefault(); await enviar('/api/dre/ajuste', corpo(), 'mdreaj'); }
  if (id === 'fdrepar') { ev.preventDefault(); await enviar('/api/dre/parametros', corpo(), 'mdrepar'); }
  if (id === 'fcfopauto') { ev.preventDefault(); const cf = (corpo().cfop || '').replace(/\D/g, '');
    if (!/^5\d{3}$/.test(cf)) return msg('mcfop', 'CFOP de venda dentro do estado: 4 dígitos começando com 5.');
    const itens = [...document.querySelectorAll('.ed-fiscal[data-campo="cfop"]')].filter((i) => !i.value.trim()).map((i) => ({ codigo: i.dataset.cod, cfop: cf }));
    if (!itens.length) return msg('mcfop', 'Nenhum produto sem CFOP.');
    if (!confirm(`Aplicar CFOP de venda ${cf} em ${itens.length} produtos sem CFOP?`)) return;
    await enviar('/api/produtos', { itens }, 'mcfop'); }
  if (id === 'fncm') { ev.preventDefault(); const d = corpo(); const ncm = d.ncm.replace(/\D/g, '');
    if (ncm.length !== 8) return msg('mncm', 'NCM tem 8 dígitos.');
    const cs = (d.csosn || '').replace(/\D/g, ''), ce = (d.cest || '').replace(/\D/g, '');
    if (cs && !/^(102|103|300|400|500|900)$/.test(cs)) return msg('mncm', 'CSOSN: use 102, 103, 300, 400, 500 ou 900.');
    if (ce && ce.length !== 7) return msg('mncm', 'CEST tem 7 dígitos.');
    const itens = [...document.querySelectorAll('.ed-fiscal[data-campo="ncm"]')].filter((i) => !i.value.trim()).map((i) => ({ codigo: i.dataset.cod, ncm, cfop: d.cfop, origem: d.origem, csosn: cs || undefined, cest: ce || undefined }));
    if (!itens.length) return msg('mncm', 'Nenhum produto sem NCM.');
    const amostra = itens.slice(0, 6).map((i) => i.codigo).join(', ') + (itens.length > 6 ? ` e mais ${itens.length - 6}` : '');
    if (!(await confirmarTela(`Aplicar o NCM ${d.ncm} em ${itens.length} produto(s) que estão sem NCM nesta lista: ${amostra}. Confirma?`, 'Aplicar'))) return;
    await enviar('/api/produtos', { itens }, 'mncm'); }
  if (id.startsWith('fregra-')) { ev.preventDefault(); const ml = id.slice(7);
    const r = await api('/api/massa/regra', { method: 'POST', body: JSON.stringify({ ...corpo(), ml_user_id: ml }) });
    if (r.erro) return msg('mregra-' + ml, r.erro);
    await rotear();
    return msg('massa-aviso', 'Regra salva. A partir de agora, mudança de custo vira aviso no Telegram. Nenhum preço foi alterado.', true); }
  if (id === 'fmassa') { ev.preventDefault(); const d = corpo(); const itens = marcadosCesto();
    // datetime-local não tem fuso: converte aqui, no horário de quem está olhando a tela
    if (d.quando) { const q = new Date(d.quando); if (isNaN(q.getTime())) return msg('mmassa', 'Data do agendamento inválida.'); d.quando = q.toISOString(); }
    if (!itens.length) return msg('mmassa', 'Marque os anúncios nos selecionados.');
    if (itens.length > MASSA_MAX) return msg('mmassa', `Você marcou ${itens.length} anúncios e cada envio leva no máximo ${MASSA_MAX}. Use “Marcar só os primeiros ${MASSA_MAX}”; os outros ficam nos selecionados para a próxima leva.`);
    // margem fixa recalcula preço por anúncio: mostra a prévia antes de deixar mandar para a fila
    if (d.acao === 'margem') {
      msg('mmassa', 'Calculando o preço de cada anúncio…', true);
      const p = await api('/api/massa', { method: 'POST', body: JSON.stringify({ ...d, itens, previa: true }) });
      if (p.erro) return msg('mmassa', p.erro);
      const fora = p.linhas.filter((l) => l.erro), muda = p.linhas.filter((l) => l.preco_novo != null && Math.abs(l.preco_novo - l.preco) >= 0.01);
      document.getElementById('mmassa').innerHTML = `<div class="aviso">Prévia para margem de ${esc(String(p.margem))}%: <b>${muda.length}</b> anúncio(s) mudam de preço, ${p.iguais} já estão na margem, <b>${fora.length}</b> não dá para calcular.</div>
        <div class="tabela"><table class="sem-ordem"><thead><tr><th>Anúncio</th><th>Custo</th><th>Preço hoje</th><th>Margem hoje</th><th>Preço novo</th><th>Margem nova</th></tr></thead><tbody>
        ${p.linhas.slice(0, 200).map((l) => `<tr><td><small>${esc(l.titulo)}</small></td><td>${l.custo == null ? '—' : brl(l.custo)}</td><td>${brl(l.preco)}</td><td>${l.margem_pct == null ? '—' : l.margem_pct + '%'}</td>
          <td>${l.erro ? `<span class="pill alerta">${esc(l.erro)}</span>` : `<b>${brl(l.preco_novo)}</b>${l.preco_cru ? `<br><small class="suave">${brl(l.preco_cru)} arredondado</small>` : ''}`}</td><td>${l.margem_nova == null ? '—' : l.margem_nova + '%'}</td></tr>`).join('')}
        </tbody></table></div>${p.linhas.length > 200 ? `<small>Mostrando 200 de ${p.linhas.length}.</small>` : ''}`;
      if (!muda.length) return;
      if (!(await confirmarTela(`Colocar ${muda.length} mudança(s) de preço na fila, para margem de ${p.margem}%?`))) return;
      const env = await api('/api/massa', { method: 'POST', body: JSON.stringify({ ...d, itens }) });
      if (env.erro) return msg('mmassa', env.erro);
      await rotear();
      return msg('massa-aviso', `${n(env.jobs)} alteração(ões) de preço saíram dos selecionados e entraram na fila. ${env.aviso || ''}`, true);
    }
    if (!(await confirmarTela(`Mandar ${itens.length} alteração(ões) ao Mercado Livre?\n\nElas saem dos selecionados e entram na fila, de onde o portal envia 60 por minuto.`, 'Mandar'))) return;
    const env = await api('/api/massa', { method: 'POST', body: JSON.stringify({ ...d, itens }) });
    if (env.erro) return msg('mmassa', env.erro);
    await rotear();
    msg('massa-aviso', `${n(env.jobs)} alteração(ões) saíram dos selecionados e entraram na fila. ${env.aviso || ''}`
      + (env.fora ? ` ${n(env.fora)} ficaram de fora pelas travas: ${esc(env.recusados?.[0]?.erro || '')}.` : ''), true); }
  if (id === 'fprodcsv') { ev.preventDefault(); const arq = f.arq.files[0]; if (!arq) return;
    msg('mprodcsv', 'Lendo a planilha…', true);
    let linhas; try { linhas = await lerPlanilhaProdutos(arq); } catch { return msg('mprodcsv', 'Não consegui ler a planilha.'); }
    const itens = linhas.map((it) => ({ ...it, novo: true }));
    if (!itens.length) return msg('mprodcsv', 'Nenhuma linha válida. A planilha precisa de uma coluna "codigo" com o cabeçalho na primeira linha.');
    const jah = (window.__PRODS || []).map((x) => String(x.codigo));
    const novos = itens.filter((i) => !jah.includes(String(i.codigo))).length;
    if (!(await confirmarTela(`${itens.length} produto(s) no arquivo: ${novos} novo(s) e ${itens.length - novos} já cadastrado(s) para atualizar.${itens.filter((i) => i.pp).length ? ' ' + itens.filter((i) => i.pp).length + ' com código PP para vincular.' : ''} Cadastrar agora?`, 'Cadastrar'))) return msg('mprodcsv', 'Nada foi feito.', true);
    const r = await api('/api/produtos', { method: 'POST', body: JSON.stringify({ itens }) });
    if (r.erro) return msg('mprodcsv', r.erro);
    msg('mprodcsv', `${r.atualizados} produto(s) gravados${r.pp ? ' e ' + r.pp + ' código(s) PP vinculado(s)' : ''}. Atualizando a lista…`, true); setTimeout(rotear, 2500); return; }
  if (id === 'ffiscalml') { ev.preventDefault();
    const dados = { loja: f.loja.value, ncm: f.ncm.value, csosn: f.csosn.value, cest: f.cest.value, origin_type: f.origin_type.value, origin_detail: f.origin_detail.value };
    msg('mfiscalml', 'Conferindo…', true);
    const s1 = await api('/api/fiscal/enviar-ml', { method: 'POST', body: JSON.stringify({ ...dados, simular: true }) });
    if (s1.erro) return msg('mfiscalml', s1.erro);
    const res = `${s1.skus} SKU(s): ${s1.para_enviar} para enviar (${s1.com_custo} com custo), ${s1.ja_enviados} já enviado(s), ${s1.sem_ncm} sem NCM.`;
    if (!s1.para_enviar) return msg('mfiscalml', res);
    if (!(await confirmarTela(res + ' Enviar os dados fiscais ao Mercado Livre agora?', 'Enviar'))) return msg('mfiscalml', res + ' Nada foi enviado.', true);
    const r = await api('/api/fiscal/enviar-ml', { method: 'POST', body: JSON.stringify(dados) });
    return msg('mfiscalml', r.erro || r.aviso, !r.erro); }
  if (id === 'fcompatlote') { ev.preventDefault(); const arq = f.arq.files[0]; if (!arq) return;
    const linhas = []; for (const ln of (await arq.text()).split(/\r?\n/)) { const i = ln.indexOf(';'); if (i < 1) continue; const sku = ln.slice(0, i).trim(); const produtos = [...new Set(ln.slice(i + 1).toUpperCase().match(/MLB\d{4,14}/g) || [])]; if (sku && produtos.length) linhas.push({ sku, produtos }); }
    if (!linhas.length) return msg('mcompatlote', 'Nenhuma linha válida no arquivo. Formato: SKU;MLB111,MLB222');
    msg('mcompatlote', 'Conferindo…', true);
    const trocar = !!(f.trocar && f.trocar.checked);
    const s1 = await api('/api/compat/aplicar-lote', { method: 'POST', body: JSON.stringify({ loja: f.loja.value, linhas, trocar, simular: true }) });
    if (s1.erro) return msg('mcompatlote', s1.erro);
    const res = `${s1.linhas} linha(s) no arquivo: ${s1.para_gravar} anúncio(s) para gravar (${s1.veiculos} veículo(s) no total)${trocar ? `, sendo ${s1.para_trocar} com a compatibilidade trocada` : `, ${s1.ja_gravados} já gravado(s)`}, ${s1.sem_anuncio} SKU(s) sem anúncio criado pelo portal.`;
    if (!s1.para_gravar) return msg('mcompatlote', res);
    if (!(await confirmarTela(res + (trocar && s1.para_trocar ? ' A compatibilidade atual desses anúncios será apagada antes.' : '') + ' Gravar a compatibilidade no Mercado Livre agora?', 'Gravar'))) return msg('mcompatlote', res + ' Nada foi enviado.', true);
    const r = await api('/api/compat/aplicar-lote', { method: 'POST', body: JSON.stringify({ loja: f.loja.value, linhas, trocar }) });
    return msg('mcompatlote', r.erro || r.aviso, !r.erro); }
  if (id === 'fcarga') { ev.preventDefault(); const arq = f.arq.files[0]; if (!arq) return;
    msg('mcarga', 'Lendo a planilha…', true);
    let linhas; try { linhas = await lerPlanilhaCarga(arq); } catch { return msg('mcarga', 'Não consegui ler a planilha.'); }
    if (!linhas.length) return msg('mcarga', 'Nenhuma linha de anúncio encontrada (esperado o modelo de carga do ML).');
    const r = await api('/api/rascunhos/importar', { method: 'POST', body: JSON.stringify({ linhas, categoria: f.categoria.value, arquivo: arq.name }) });
    if (r.erro) return msg('mcarga', r.erro);
    window.__MCARGA = { t: `Importação realizada com sucesso: ${r.importados} rascunho(s) da planilha ${arq.name}.${r.erros.length ? ' Linhas com problema (não importadas): ' + r.erros.join('; ') : ' Nenhuma linha com problema.'}`, ok: !r.erros.length }; rotear(); }
  if (id === 'fcvcopiar') { ev.preventDefault(); const d = await consultar('compat', { item: f.item.value }, 'mcvcop'); if (!d) return;
    const prods = (d.products || []).filter((p) => p.catalog_product_id || (p.id && /^MLB/.test(p.id)));
    const o = cvLista(); let k = 0, cat = 0;
    for (const p of d.products || []) { const id = p.catalog_product_id || null; if (!id) { cat++; continue; } o[id] = p.catalog_product_name || p.name || id; k++; }
    cvSalvar(o); msg('mcvcop', `${k} veículo(s) copiados para a lista.${cat ? ` ${cat} do catálogo do ML não podem ser copiados.` : ''}`, true); }
  if (id === 'flimparlista') { ev.preventDefault(); const loja = f.loja.value; if (!loja) return;
    msg('mlimparlista', 'Conferindo…', true);
    const s1 = await api('/api/anuncios/limpar-lista', { method: 'POST', body: JSON.stringify({ loja, simular: true }) });
    if (s1.erro) return msg('mlimparlista', s1.erro);
    const res = `${s1.loja}: ${s1.total} na lista, ${s1.apagar} para tirar, ${s1.ficam} ficam.`;
    if (!s1.apagar) return msg('mlimparlista', res);
    if (!(await confirmarTela(res + ' Tirar esses anúncios da lista do portal? Nada é alterado no Mercado Livre.', 'Limpar'))) return msg('mlimparlista', res + ' Nada foi feito.', true);
    const r = await api('/api/anuncios/limpar-lista', { method: 'POST', body: JSON.stringify({ loja, confirma: s1.loja }) });
    return msg('mlimparlista', r.erro || r.aviso, !r.erro); }
  if (id === 'fexcluirml') { ev.preventDefault(); const ids = [...new Set(String(f.ids.value || '').toUpperCase().match(/MLB\d{6,14}/g) || [])];
    if (String(f.ids.value || '').trim() && !ids.length) return msg('mexcluirml', 'Nenhum código de anúncio encontrado no texto.');
    const soEnc = !!(f.so_encerrados && f.so_encerrados.checked);
    const base = { loja: f.loja.value, ...(ids.length ? { ids } : soEnc ? {} : { todos: true }), ...(soEnc ? { so_encerrados: true } : {}) };
    const s0 = await api('/api/anuncios/excluir-lote', { method: 'POST', body: JSON.stringify({ ...base, simular: true }) });
    if (s0.erro) return msg('mexcluirml', s0.erro);
    if (!s0.restantes) return msg('mexcluirml', 'Nenhum anúncio para excluir nesta loja.');
    if (!(await confirmarTela(`Excluir ${s0.restantes} anúncio(s) da loja ${s0.loja} do Mercado Livre? ${ids.length ? '' : soEnc ? 'São todos os encerrados da loja; os ativos, pausados e em revisão ficam. ' : 'São TODOS os anúncios da loja. '}Não tem volta.`, 'Excluir'))) return;
    for (let k = 0; k < 1500; k++) {
      const r = await api('/api/anuncios/excluir-lote', { method: 'POST', body: JSON.stringify({ ...base, confirma: s0.loja }) });
      if (!document.getElementById('mexcluirml')) return;
      if (r.erro) return msg('mexcluirml', r.erro);
      const fim = !r.novos && !r.na_fila;
      msg('mexcluirml', `${fim ? 'Terminado' : 'Excluindo'}. Apagados: ${r.apagados}. Encerrados aguardando apagar: ${r.encerrados}. Ainda no portal: ${r.restantes}. Na fila: ${r.na_fila}. Com falha: ${r.falhas}.`, fim && !r.falhas);
      if (fim) return;
      await new Promise((ok) => setTimeout(ok, 20000));
    } }
  if (id === 'fveicarga') { ev.preventDefault(); const marcas = [], modelos = [];
    for (const l of String(f.linhas.value || '').split(/\n/)) { const p = l.split(/[;,\t ]+/).map((x) => x.trim()).filter((x) => /^\d{1,12}$/.test(x)); if (p.length >= 2) modelos.push({ marca: p[0], modelo: p[1] }); else if (p.length === 1) marcas.push(p[0]); }
    if (!marcas.length && !modelos.length) return msg('mveicarga', 'Informe ao menos uma linha com códigos.');
    for (let k = 0; k < 400; k++) {
      const r = await api('/api/veiculos/carga', { method: 'POST', body: JSON.stringify({ marcas, modelos }) });
      if (!document.getElementById('mveicarga')) return;
      if (r.erro) return msg('mveicarga', r.erro);
      const mc = (r.modelos || []).filter((x) => x.paginas && x.prontas >= x.paginas).length, pg = (r.modelos || []).reduce((t, x) => t + (x.prontas || 0), 0), pt = (r.modelos || []).reduce((t, x) => t + (x.paginas || 1), 0), bc = (r.marcas || []).filter((x) => x.modelos != null).length;
      const fim = !r.novos && !r.na_fila;
      msg('mveicarga', `${fim ? 'Terminado' : 'Carregando'}. Marcas: ${bc} de ${(r.marcas || []).length}. Modelos completos: ${mc} de ${(r.modelos || []).length}. Páginas guardadas: ${pg} de ${pt}${(r.modelos || []).some((x) => !x.paginas) ? ' (total ainda parcial)' : ''}. Na fila: ${r.na_fila}. Com falha: ${r.falhas}.`, fim && !r.falhas);
      if (fim) return;
      await new Promise((ok) => setTimeout(ok, 20000));
    } }
  if (id === 'fcvcolar') { ev.preventDefault(); const ids = [...new Set(String(f.ids.value || '').toUpperCase().match(/MLB\d{4,14}/g) || [])];
    if (!ids.length) return msg('mcvcol', 'Nenhum código de veículo encontrado no texto.');
    const o = cvLista(); let k = 0; for (const x of ids) { if (!o[x]) { o[x] = x; k++; } }
    cvSalvar(o); f.ids.value = ''; msg('mcvcol', `${k} veículo(s) adicionados à lista${ids.length > k ? `; ${ids.length - k} já estavam nela` : ''}.`, true); }
  if (id === 'fcompat') { ev.preventDefault(); const d = await consultar('compat', { item: f.item.value }, 'rcompat'); if (!d) return;
    const prods = d.products || [];
    document.getElementById('rcompat').innerHTML = prods.length ? `<div class="sub-titulo">${n(prods.length)} veículo(s) compatível(is)</div><div class="tabela"><table><tbody>${prods.slice(0, 500).map((p) => `<tr><td>${esc(p.catalog_product_name || p.name || p.id)}</td><td><small>${esc(p.restrictions?.length ? 'com restrições' : '')}</small></td></tr>`).join('')}</tbody></table></div>`
      : '<div class="aviso">Este anúncio não tem compatibilidades cadastradas.</div>'; }
  if (id === 'fraiox') { ev.preventDefault(); const item = f.item.value.toUpperCase().replace(/[^A-Z0-9]/g, ''); window.__RAIOX = item; await raioX(item); }
  if (id === 'fmercado') { ev.preventDefault(); const d = await consultar('mercado', { termo: f.termo.value }, 'rmercado'); if (!d) return;
    const res = d.results || []; const pr = res.map((x) => Number(x.price)).filter(Boolean).sort((a, b) => a - b);
    const med = pr.length ? pr[Math.floor(pr.length / 2)] : null;
    document.getElementById('rmercado').innerHTML = `<div class="grade"><div class="kpi"><span>Resultados</span><strong>${n(d.paging?.total)}</strong></div><div class="kpi"><span>Menor preço</span><strong>${brl(pr[0])}</strong></div><div class="kpi"><span>Mediana</span><strong>${brl(med)}</strong></div><div class="kpi"><span>Maior</span><strong>${brl(pr[pr.length - 1])}</strong></div><div class="kpi"><span>Frete grátis</span><strong>${pct(res.filter((x) => x.shipping?.free_shipping).length / Math.max(1, res.length))}</strong></div></div>
      <div class="tabela"><table><thead><tr><th>Anúncio</th><th>Preço</th><th>Vendidos</th><th>Frete</th></tr></thead><tbody>${res.slice(0, 30).map((x) => `<tr><td><a href="${esc(x.permalink)}" target="_blank" rel="noopener">${esc(x.title)}</a></td><td>${brl(x.price)}</td><td>${esc(x.sold_quantity ?? '—')}</td><td>${x.shipping?.free_shipping ? 'grátis' : ''}</td></tr>`).join('')}</tbody></table></div>`; }
});
async function raioX(item, forcar) {
  const alvo = document.getElementById('rraiox'); if (!alvo) return;
  alvo.innerHTML = '<div class="carregando">Buscando o anúncio…</div>';
  const local = await api('/api/raiox?item=' + encodeURIComponent(item));
  const li = local.item, rx = li?.dados?.raiox || {};
  const base = li ? { id: li.id, title: li.titulo, price: li.preco, permalink: li.permalink, thumbnail: li.thumb, listing_type_id: li.tipo_anuncio, status: li.status,
    available_quantity: li.estoque, health: li.saude, sub_status: li.sub_status ? String(li.sub_status).split(',').filter(Boolean) : [],
    attributes: (li.dados?.attributes || []).map((x) => ({ id: x.id, value_name: x.v ?? x.value_name })), pictures: Array(Number(li.dados?.fotos || 0)).fill({}),
    shipping: { mode: 'me2' } } : null;
  const quando = (t) => t ? new Date(t).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '';
  // Já consultado nas últimas 24 h: mostra o que ficou gravado no portal, sem chamar o Mercado Livre de novo
  const recente = rx.visitas_em && Date.now() - new Date(rx.visitas_em).getTime() < 24 * 3600e3;
  if (base && recente && !forcar) {
    desenharRaioX(alvo, base, rx.visitas, local, `Dados gravados no portal (consulta de ${quando(rx.visitas_em)}).`, item);
    return;
  }
  if (base) desenharRaioX(alvo, base, null, local, 'Atualizando ao vivo pelo Mercado Livre (até 1 minuto)…');
  else alvo.innerHTML = '<div class="carregando">Anúncio ainda não sincronizado no portal. Consultando o Mercado Livre pela fila (até 1 minuto)…</div>';
  const extra = { item, ...(li?.ml_user_id ? { loja: String(li.ml_user_id) } : {}) };
  const [it, vis] = await Promise.all([consultar('item', extra, base ? null : 'rraiox'), consultar('visitas', extra, null)]);
  if (window.__RAIOX !== item || !document.getElementById('rraiox')) return;
  const visitas = Array.isArray(vis) ? vis[0]?.total_visits ?? vis[0]?.visits : vis?.[item] ?? vis?.total_visits;
  if (!it && !base) return;
  desenharRaioX(alvo, it || base, visitas ?? rx.visitas, local, it ? 'Atualizado agora pelo Mercado Livre e gravado no portal.' : 'Não deu para atualizar ao vivo agora; mostrando os dados do portal.');
}
function desenharRaioX(alvo, it, visitas, local, aviso, refazer) {
  const at = Object.fromEntries((it.attributes || []).map((a) => [a.id, a.value_name]));
  const vendidos = local.vendas?.qtd ?? it.sold_quantity ?? 0;
  const fotos = (it.pictures || []).length;
  const checks = [
    [(it.title || '').length >= 60, `Título com ${(it.title || '').length} caracteres (bom: 60 ou mais, até 200)`],
    [fotos >= 4, `${fotos} foto(s) (bom: 4 ou mais)`],
    [!!at.BRAND && !!at.PART_NUMBER, 'Marca e número de peça preenchidos'],
    [at.HAS_COMPATIBILITIES === 'Sim', 'Compatibilidades cadastradas'],
    [it.status === 'active', 'Anúncio ativo'],
    [(it.available_quantity || 0) >= 5, `Estoque ${it.available_quantity ?? '—'} (mínimo combinado: 5)`],
    [it.shipping?.mode === 'me2', 'Mercado Envios'],
    [!(it.sub_status || []).length, (it.sub_status || []).length ? 'Pendência: ' + it.sub_status.join(', ') : 'Sem pendências'],
  ];
  const vis = visitas === null ? '<small>consultando…</small>' : visitas != null ? n(visitas) : '—';
  alvo.innerHTML = `${aviso ? `<div class="carregando">${esc(aviso)}${refazer ? ` <button class="btn" type="button" data-acao="raiox-atualizar" data-id="${esc(refazer)}">Atualizar agora</button>` : ''}</div>` : ''}<div class="perg-topo">${it.thumbnail ? `<img src="${esc(https(it.thumbnail))}" alt="" width="72" height="72">` : ''}<div><strong><a href="${esc(it.permalink)}" target="_blank" rel="noopener">${esc(it.title)}</a></strong><br><small>${esc(it.id)} · ${brl(it.price)} · ${it.listing_type_id === 'gold_pro' ? 'Premium' : 'Clássico'}</small></div></div>
    <div class="grade"><div class="kpi"><span>Visitas (total)</span><strong>${vis}</strong></div><div class="kpi"><span>Vendidos (12 meses)</span><strong>${n(vendidos)}</strong></div>
      <div class="kpi"><span>Conversão</span><strong>${visitas ? pct(vendidos / visitas) : '—'}</strong></div><div class="kpi"><span>Perguntas</span><strong>${n(local.perguntas?.total)}</strong><small>${n(local.perguntas?.abertas)} sem resposta</small></div>
      <div class="kpi"><span>Saúde</span><strong>${it.health != null ? Math.round(it.health * 100) + '%' : '—'}</strong></div></div>
    <ul class="checklist">${checks.map(([ok, t]) => `<li class="${ok ? 'ok' : 'falta'}">${ok ? '✓' : '!'} ${esc(t)}</li>`).join('')}</ul>
    <details class="bloco"><summary>Vídeos (Clips) deste anúncio</summary>
      <div class="sub-titulo">Só leitura, não grava nada. A API de Clips só está documentada no Global Selling, para item CBT; aqui conferimos se ela responde para um anúncio MLB.</div>
      <p><button class="btn" type="button" data-acao="clips-ler" data-id="${esc(it.id)}">Consultar vídeos</button>
        <button class="btn" type="button" data-acao="clips-desempate">Testar acesso ao /marketplace</button></p>
      <div class="sub-titulo">O segundo botão consulta <code>/marketplace/users/{loja}</code>, que é documentado e recebe o id da loja. Serve para saber se o 403 do Clips é do recurso ou do namespace inteiro.</div>
      <div id="rclips-a"></div><div id="rclips-b"></div><div id="rclips-c"></div>
    </details>`;
}
document.addEventListener('click', async (ev) => {
  const b = ev.target.closest('[data-acao]'); if (!b) return;
  const a = b.dataset.acao;
  if (a === 'sync') { b.disabled = true; const r = await api('/api/sync', { method: 'POST', body: JSON.stringify({ loja: b.dataset.loja }) }); if (r.erro) { alert(r.erro); b.disabled = false; return; } b.textContent = 'Na fila…'; }
  if (a === 'sugerir') { b.disabled = true; b.textContent = 'Pensando…'; const r = await api('/api/perguntas/sugerir', { method: 'POST', body: JSON.stringify({ id: b.dataset.id }) });
    b.disabled = false; b.textContent = 'Nova sugestão da IA'; if (r.erro) return msg('mresp-' + b.dataset.id, r.erro); document.getElementById('resp-' + b.dataset.id).value = r.sugestao; }
  if (a === 'estoque-largada') { b.disabled = true;
    const r = await api('/api/estoque/ativar-pausados', { method: 'POST', body: JSON.stringify({}) });
    b.disabled = false;
    if (r.erro) { msg('mlargada', r.erro, false); return; }
    msg('mlargada', `${n(r.criados)} ativação(ões) na fila` + (r.ja_na_fila ? ` · ${n(r.ja_na_fila)} já esperavam` : '') + (r.sem_estoque_ainda ? ` · ${n(r.sem_estoque_ainda)} continuam na lista, esperando o fornecedor repor` : '') + '. A fila só executa com as travas de escrita ligadas.', true);
    return; }
  if (a === 'fotos-conferir') { b.disabled = true;
    msg('mfotos', 'Lendo o catálogo do fornecedor. Isto demora um pouco.', true);
    const r = await api('/api/estoque/fotos');
    b.disabled = false;
    if (r.erro) { msg('mfotos', r.erro, false); return; }
    msg('mfotos', r.mudar.length
      ? `${n(r.mudar.length)} anúncio(s) com foto desatualizada, em ${n(r.codigos)} código(s) lido(s)` + (r.sem_resposta ? ` · ${n(r.sem_resposta)} código(s) sem foto no catálogo` : '') + '. Use "Mandar as fotos para a fila" para corrigir.'
      : `Nenhuma foto desatualizada em ${n(r.codigos)} código(s) lido(s).`, true);
    return; }
  if (a === 'fotos-aplicar') { b.disabled = true;
    msg('mfotos', 'Lendo o catálogo do fornecedor e montando os envios. Isto demora um pouco.', true);
    const r = await api('/api/estoque/fotos', { method: 'POST', body: JSON.stringify({}) });
    b.disabled = false;
    if (r.erro) { msg('mfotos', r.erro, false); return; }
    msg('mfotos', `${n(r.criados)} envio(s) de foto na fila` + (r.ja_na_fila ? ` · ${n(r.ja_na_fila)} já estavam esperando` : '') + (r.sem_resposta ? ` · ${n(r.sem_resposta)} código(s) sem foto no catálogo` : '') + '. Acompanhe em Conta › Fila e histórico.', true);
    return; }
  if (a === 'estoque-aplicar') { b.disabled = true;
    const r = await api('/api/estoque/aplicar', { method: 'POST', body: JSON.stringify({}) });
    b.disabled = false;
    if (r.erro) { msg('mestoqueml', r.erro, false); return; }
    msg('mestoqueml', `${n(r.criados)} envio(s) na fila` + (r.ja_na_fila ? ` · ${n(r.ja_na_fila)} já estavam esperando` : '') + `. Pausariam ${n(r.pausar)} e reativariam ${n(r.reativar)}. Acompanhe em Conta › Fila e histórico.`, true);
    return; }
  if (a === 'forn-trocar') { const bl = document.querySelector(`.forn-editar[data-nome="${CSS.escape(b.dataset.nome)}"]`);
    if (bl) { bl.hidden = !bl.hidden; const i = bl.querySelector('input'); if (!bl.hidden && i) i.focus(); } return; }
  if (a === 'forn-fonte') { const inp = document.querySelector(`.forn-base[data-nome="${CSS.escape(b.dataset.nome)}"]`);
    const r = await api('/api/fornecedores/fonte', { method: 'POST', body: JSON.stringify({ dono: b.dataset.dono, nome: b.dataset.nome, api_tipo: inp && inp.value.trim() ? 'vtex' : null, api_base: inp ? inp.value.trim() : '' }) });
    msg('mforn', r.erro || 'Fonte salva.', !r.erro); if (!r.erro) rotear(); return; }
  if (a === 'forn-ler') { b.disabled = true; msg('mforn', 'Consultando a loja do fornecedor, isso leva alguns segundos…', true);
    // se a resposta demorar e a conexão cair, a leitura costuma ter terminado no servidor: em vez de ficar parado, recarrega a tela com o que foi gravado
    const r = await api('/api/estoque/consultar', { method: 'POST', body: JSON.stringify({ fornecedor: b.dataset.nome }) }).catch((e) => { if (e && e.message === 'login') throw e; return null; });
    b.disabled = false;
    if (!r) { msg('mforn', 'A resposta demorou; atualizando a tela com o que o portal já gravou…', true); setTimeout(rotear, 1500); return; }
    if (r.erro) { msg('mforn', r.erro, false); return; }
    const x = (r.resultado || [])[0] || {};
    msg('mforn', `${x.status || 'consulta feita'}${(x.sem_produto_na_loja || []).length ? ' · sem produto na loja do fornecedor: ' + x.sem_produto_na_loja.slice(0, 10).join(', ') : ''}`, true);
    rotear(); return; }
  if (a === 'responder') { const t = document.getElementById('resp-' + b.dataset.id).value.trim(); if (!t) return;
    if (!confirm('Enviar esta resposta ao comprador?\n\n' + t)) return;
    const r = await api('/api/perguntas/responder', { method: 'POST', body: JSON.stringify({ id: b.dataset.id, texto: t }) }); msg('mresp-' + b.dataset.id, r.erro || r.aviso, !r.erro); }
  if (a === 'editar-resp' || a === 'editar-kit') { const d = JSON.parse(b.dataset.j); const f = document.getElementById(a === 'editar-resp' ? 'fresp' : 'fkit');
    for (const [k, v] of Object.entries(d)) if (f.elements[k]) f.elements[k].value = v ?? ''; f.scrollIntoView({ behavior: 'smooth' }); }
  if (a === 'editar-prod' || a === 'novo-prod') abrirModalProduto(a === 'editar-prod' ? JSON.parse(b.dataset.j) : null);
  if (a === 'prod-modal-fechar' || (a === 'prod-modal-fundo' && ev.target === b)) document.getElementById('modal-prod').hidden = true;
  if (a === 'novo-anun') abrirModalAnuncio(null);
  if (a === 'editar-anun') abrirModalAnuncio(JSON.parse(b.dataset.j));
  if (a === 'anun-modal-fechar' || (a === 'anun-modal-fundo' && ev.target === b)) document.getElementById('modal-anun').hidden = true;
  if (a === 'prod-pag-ant') { window.__PROD_PAG = Math.max(1, (window.__PROD_PAG || 1) - 1); paginarProdutos(); }
  if (a === 'prod-pag-prox') { window.__PROD_PAG = (window.__PROD_PAG || 1) + 1; paginarProdutos(); }
  if (a === 'rasc-pag-ant') { window.__RASC_PAG = Math.max(1, (window.__RASC_PAG || 1) - 1); paginarRascunhos(); }
  if (a === 'rasc-pag-prox') { window.__RASC_PAG = (window.__RASC_PAG || 1) + 1; paginarRascunhos(); }
  if (a === 'regra-desligar') {
    if (!(await confirmarTela('Desligar a regra permanente de margem?\n\nVocê deixa de receber o aviso no Telegram quando um custo mudar. Os preços não mudam.', 'Desligar'))) return;
    const r = await api('/api/massa/regra', { method: 'POST', body: JSON.stringify({ ml_user_id: b.dataset.ml, desligar: true }) });
    if (r.erro) return msg('mregra-' + b.dataset.ml, r.erro);
    await rotear();
    msg('massa-aviso', 'Regra desligada. Nenhum preço foi alterado.', true);
  }
  if (a === 'custos-cesto') {
    const c = await api('/api/custos/mudancas?dias=30');
    const itens = [...new Set(((c && c.mudancas) || []).flatMap((m) => m.itens || []))];
    if (!itens.length) return msg('mcustos', 'Nenhum anúncio ativo depende destes códigos.');
    const r = await api('/api/massa/cesto', { method: 'POST', body: JSON.stringify({ acao: 'juntar', itens }) });
    if (r.erro) return msg('mcustos', r.erro);
    await rotear();
    msg('massa-aviso', `${n(r.juntados)} anúncio(s) afetados por mudança de custo foram para os selecionados. Agora são ${n(r.total)}. Nada foi enviado ao Mercado Livre.`, true);
  }
  if (a === 'filtros-limpar') {
    for (const id of [...FILTROS_IDS, 'filtro-st', 'filtro-anun']) { const el = document.getElementById(id); if (el) el.value = ''; }
    filtrarTabela();
  }
  if (a === 'cesto-juntar') {
    const itens = [...document.querySelectorAll('#tab-anun .massa-sel:checked')].map((c) => c.value);
    if (!itens.length) return msg('massa-aviso', 'Marque os anúncios na etapa 1 antes de adicionar.');
    const r = await api('/api/massa/cesto', { method: 'POST', body: JSON.stringify({ acao: 'juntar', itens }) });
    if (r.erro) return msg('massa-aviso', r.erro);
    await rotear();
    msg('massa-aviso', `${n(r.juntados)} anúncio(s) adicionados aos selecionados. Agora são ${n(r.total)}.${r.fora ? ` ${n(r.fora)} ficaram de fora (loja sem acesso).` : ''}`, true);
  }
  if (a === 'cesto-tirar') {
    const itens = marcadosCesto();
    if (!itens.length) return msg('mmassa', 'Marque o que quer tirar dos selecionados.');
    const r = await api('/api/massa/cesto', { method: 'POST', body: JSON.stringify({ acao: 'tirar', itens }) });
    if (r.erro) return msg('mmassa', r.erro);
    await rotear();
    msg('massa-aviso', `${n(r.tirados)} tirado(s) dos selecionados. Agora são ${n(r.total)}.`, true);
  }
  if (a === 'cesto-marcar500') {
    let k = 0;
    document.querySelectorAll('#tab-cesto tbody tr').forEach((tr) => { const c = tr.querySelector('.cesto-sel'); if (c) c.checked = !tr.hidden && k < MASSA_MAX && !!++k; });
    contarMarcadosCesto();
  }
  if (a === 'cesto-desmarcar') { document.querySelectorAll('#tab-cesto .cesto-sel').forEach((c) => (c.checked = false)); contarMarcadosCesto(); }
  if (a === 'cesto-filtros-limpar') { for (const id of FILTROS_CESTO_IDS) { const el = document.getElementById(id); if (el) el.value = ''; } filtrarCesto(); }
  if (a === 'cesto-limpar') {
    if (!(await confirmarTela(`Esvaziar os selecionados (${n((window.__CESTO || []).length)} anúncio(s))?\n\nNada foi enviado ao Mercado Livre, então isso só limpa a sua lista.`, 'Esvaziar'))) return;
    const r = await api('/api/massa/cesto', { method: 'POST', body: JSON.stringify({ acao: 'limpar' }) });
    if (r.erro) return msg('mmassa', r.erro);
    await rotear();
  }
  if (a === 'lote-ver') {
    const linha = document.getElementById('lote-' + b.dataset.id); if (!linha) return;
    if (!linha.hidden) { linha.hidden = true; b.textContent = 'Ver itens'; return; }
    const cel = linha.querySelector('.lote-itens');
    cel.innerHTML = '<small class="suave">Carregando…</small>'; linha.hidden = false; b.textContent = 'Esconder itens';
    const r = await api('/api/massa/lote?id=' + encodeURIComponent(b.dataset.id));
    cel.innerHTML = r.erro ? `<div class="aviso erro">${esc(r.erro)}</div>` : tabelaItensLote(r);
  }
  if (a === 'lote-desfazer') {
    const l = (window.__LOTES || []).find((x) => String(x.id) === String(b.dataset.id)) || {};
    const parado = Number(l.fila || 0) + Number(l.bloqueado || 0);
    if (!(await confirmarTela(`Desfazer o lote de ${dt(l.criado_em)} (${rotuloLote(l)})?\n\n`
      + `${n(l.ok || 0)} anúncio(s) já aceitos pelo Mercado Livre voltam ao valor que tinham antes — isso vira ${n(l.ok || 0)} item(ns) na fila.`
      + (parado ? `\n${n(parado)} que ainda não saíram são cancelados, em vez de voltar.` : '')
      + '\n\nO desfazer também fica no histórico.'))) return;
    const r = await api('/api/massa/desfazer', { method: 'POST', body: JSON.stringify({ lote: b.dataset.id }) });
    if (r.erro) return msg('mlote', r.erro);
    msg('mlote', `${r.aviso} ${n(r.voltando)} voltando ao valor anterior${r.cancelados ? `, ${n(r.cancelados)} cancelados na fila` : ''}.`, true);
    rotear();
  }
  if (a === 'anun-pag-ant') { window.__ANUN_PAG = Math.max(1, (window.__ANUN_PAG || 1) - 1); paginarAnuncios(); }
  if (a === 'anun-pag-prox') { window.__ANUN_PAG = (window.__ANUN_PAG || 1) + 1; paginarAnuncios(); }
  if (a === 'apagar-resp' && confirm('Apagar esta resposta-modelo?')) { await api('/api/respostas', { method: 'POST', body: JSON.stringify({ id: b.dataset.id, apagar: true }) }); rotear(); }
  if (a === 'apagar-kit' && confirm('Apagar este kit?')) { await api('/api/kits', { method: 'POST', body: JSON.stringify({ id: b.dataset.id, apagar: true }) }); rotear(); }
  if (a === 'cv-marcas') { const d = await consultar('veic_marcas', {}, 'cv-res'); if (!d) return; const sel = document.getElementById('cv-marca');
    sel.innerHTML = '<option value="">— escolha —</option>' + (Array.isArray(d) ? d : []).sort((x, y) => String(x.name).localeCompare(y.name)).map((m) => `<option value="${esc(m.id)}">${esc(m.name)}</option>`).join(''); }
  if (a === 'cv-buscar') { const ma = document.getElementById('cv-marca').value, mo = document.getElementById('cv-modelo').value;
    if (!ma || !mo) return msg('cv-res', 'Escolha a marca e o modelo.');
    const anos = [...document.querySelectorAll('.cv-ano:checked')].map((x) => x.value);
    const d = await consultar('veic_busca', { marca: ma, modelo: mo, anos }, 'cv-res'); if (!d) return;
    const R = d.results || []; window.__CVR = R;
    document.getElementById('cv-res').innerHTML = R.length ? `<div class="sub-titulo">${n(d.total ?? R.length)} versão(ões)${(d.total || 0) > R.length ? `, mostrando ${R.length}` : ''}.</div><button class="btn" type="button" data-acao="cv-add-todas">Adicionar todas à lista</button>
      <div class="tabela"><table class="sem-ordem"><tbody>${R.map((p, k) => `<tr><td><input type="checkbox" class="cv-r" value="${k}" checked></td><td>${esc(cvNome(p))}<br><small>${esc(p.id)}</small></td></tr>`).join('')}</tbody></table></div><button class="btn primario" type="button" data-acao="cv-add">Adicionar marcadas à lista</button>` : '<div class="aviso">Nenhuma versão encontrada.</div>'; }
  if (a === 'cv-add' || a === 'cv-add-todas') { const R = window.__CVR || [], o = cvLista();
    [...document.querySelectorAll('.cv-r')].filter((x) => a === 'cv-add-todas' || x.checked).forEach((x) => { const p = R[Number(x.value)]; if (p) o[p.id] = cvNome(p); }); cvSalvar(o); }
  if (a === 'visitas-loja') {
    const el = document.getElementById('vis-loja'); if (!el) return;
    b.disabled = true;
    const soma = (d) => (Array.isArray(d?.results) ? d.results.reduce((t, x) => t + Number(x.total || 0), 0) : Number(d?.total_visits ?? NaN));
    // cada janela aparece assim que chega (a fila do ML pode demorar e uma não deve esperar a outra); o último resultado fica guardado neste aparelho
    const est = visLojaLer();
    const pinta = (carregando) => { el.innerHTML = visLojaHtml(est, carregando); };
    est.falha = false; pinta(true);
    const um = async (dias, campo) => {
      const d = await consultar('visitas_loja', { dias }, null);
      const v = d ? soma(d) : NaN;
      if (Number.isFinite(v)) { est[campo] = v; est['em_' + campo] = new Date().toISOString(); visLojaGuardar(est); } else est.falha = true;
      pinta(!(est.fim7 && est.fim30));
    };
    try {
      est.fim7 = false; est.fim30 = false;
      await Promise.all([um(7, 'v7').finally(() => { est.fim7 = true; pinta(!est.fim30); }), um(30, 'v30').finally(() => { est.fim30 = true; pinta(!est.fim7); })]);
      pinta(false);
    } finally { b.disabled = false; }
  }
  if (a === 'visitas-anuncios') {
    const el = document.getElementById('vis-anun'); if (!el) return;
    const ids = (window.__ANUN || []).filter((i) => i.status === 'active').sort((x, y) => (x.visitas_em ? new Date(x.visitas_em).getTime() : 0) - (y.visitas_em ? new Date(y.visitas_em).getTime() : 0)).map((i) => i.id);
    if (!ids.length) { el.innerHTML = '<div class="aviso">Nenhum anúncio ativo na lista.</div>'; return; }
    b.disabled = true;
    try {
      // 1 anúncio por chamada (limite do Mercado Livre); 20 por clique para não gastar chamada à toa
      const tot = Math.min(ids.length, 20);
      let feitos = 0;
      for (let k = 0; k < tot; k += 1) {
        const d = await consultar('visitas_lote', { itens: [ids[k]] }, null);
        if (!d) { el.innerHTML = '<div class="aviso">O Mercado Livre não respondeu a esta consulta agora. Nada foi alterado.</div>'; return; }
        feitos = k + 1;
        el.innerHTML = `<div class="carregando">${n(feitos)} de ${n(tot)} anúncios atualizados…</div>`;
      }
      el.innerHTML = `<div class="sub-titulo">Visitas atualizadas para ${n(feitos)} anúncio(s)${ids.length > tot ? ` (de ${n(ids.length)} ativos, os ${n(tot)} sem visita ou mais desatualizados; clique de novo para os próximos)` : ''}. Abra a tela de novo para ver os números.</div>`;
    } finally { b.disabled = false; }
  }
  if (a === 'descricoes-anuncios') {
    const el = document.getElementById('desc-anun'); if (!el) return;
    const ids = (window.__ANUN || []).filter((i) => i.status === 'active' || i.status === 'paused').sort((x, y) => (x.descricao_em ? new Date(x.descricao_em).getTime() : 0) - (y.descricao_em ? new Date(y.descricao_em).getTime() : 0)).map((i) => i.id).slice(0, 100);
    if (!ids.length) { el.innerHTML = '<div class="aviso">Nenhum anúncio ativo ou pausado na lista.</div>'; return; }
    b.disabled = true;
    try {
      const r = await api('/api/consulta', { method: 'POST', body: JSON.stringify({ tipo: 'descricao_fila', loja: (/^\d+$/.test(lojaSel()) ? lojaSel() : '') || (EU?.lojas || [])[0]?.id, itens: ids }) });
      el.innerHTML = r.erro ? `<div class="aviso">${esc(r.erro)}</div>` : `<div class="sub-titulo">${n(r.enfileirados)} anúncio(s) na fila de leitura. A fila anda aos poucos: abra a tela de novo em alguns minutos para ver os números e clique de novo para os próximos 100.</div>`;
    } finally { b.disabled = false; }
  }
  if (a === 'clips-ler') {
    const item = b.dataset.id;
    b.disabled = true;
    try {
      for (const [tipo, alvo, cam] of [['clips', 'rclips-a', `/items/${item}/clips`], ['clips_marketplace', 'rclips-b', `/marketplace/items/${item}/clips`]]) {
        const el = document.getElementById(alvo); if (!el) continue;
        el.innerHTML = `<div class="sub-titulo"><code>${esc(cam)}</code></div>`;
        const d = await consultar(tipo, { item }, alvo);
        // em resposta diferente de 200 o próprio consultar() escreve o aviso com o código do ML no alvo
        if (d) el.innerHTML = `<div class="sub-titulo"><code>${esc(cam)}</code> respondeu 200:</div><pre style="white-space:pre-wrap">${esc(JSON.stringify(d, null, 2).slice(0, 3000))}</pre>`;
        else el.insertAdjacentHTML('afterbegin', `<div class="sub-titulo"><code>${esc(cam)}</code></div>`);
      }
    } finally { b.disabled = false; }
  }
  if (a === 'clips-desempate') {
    const el = document.getElementById('rclips-c'); if (!el) return;
    b.disabled = true;
    try {
      const cam = '/marketplace/users/{loja}';
      el.innerHTML = `<div class="sub-titulo"><code>${esc(cam)}</code></div>`;
      const d = await consultar('marketplace_usuario', {}, 'rclips-c');
      // em resposta diferente de 200 o próprio consultar() escreve o aviso com o código do ML no alvo
      if (d) el.innerHTML = `<div class="sub-titulo"><code>${esc(cam)}</code> respondeu 200:</div><pre style="white-space:pre-wrap">${esc(JSON.stringify(d, null, 2).slice(0, 3000))}</pre>`;
      else el.insertAdjacentHTML('afterbegin', `<div class="sub-titulo"><code>${esc(cam)}</code></div>`);
    } finally { b.disabled = false; }
  }
  if (a === 'descricoes-exemplos') {
    const el = document.getElementById('desc-ex'); if (!el) return;
    b.disabled = true;
    try {
      const r = await api('/api/descricoes/exemplos', { method: 'POST', body: '{}' });
      el.innerHTML = r.erro ? `<div class="aviso">${esc(r.erro)}</div>` : `<div class="sub-titulo">Cada texto é montado só com o título e a ficha do próprio anúncio. ${n(r.sem_modelo)} de ${n(r.total)} anúncios não têm um título no padrão e ficam de fora do envio.</div>` + (r.exemplos || []).map((x) => `<div class="bloco"><b>${esc(x.id)}</b> · ${esc(x.titulo)}<pre style="white-space:pre-wrap">${esc(x.texto)}</pre></div>`).join('');
    } finally { b.disabled = false; }
  }
  if (a === 'descricoes-enviar') {
    const el = document.getElementById('desc-anun'); if (!el) return;
    if (!(await confirmarTela('Enviar a descrição para até 100 anúncios sem descrição, pela fila do Mercado Livre? Só acrescenta a descrição; não muda preço, estoque, fotos nem título.', 'Enviar'))) return;
    b.disabled = true;
    try {
      const r = await api('/api/descricoes/enviar', { method: 'POST', body: JSON.stringify({ loja: (/^\d+$/.test(lojaSel()) ? lojaSel() : '') || (EU?.lojas || [])[0]?.id }) });
      el.innerHTML = r.erro ? `<div class="aviso">${esc(r.erro)}</div>` : `<div class="sub-titulo">${n(r.enfileirados)} descrição(ões) na fila${r.sem_modelo ? `, ${n(r.sem_modelo)} fora do padrão de título (não enviadas)` : ''}${r.restantes ? `; ainda restam ${n(r.restantes)}: clique de novo depois que esta leva terminar` : ''}. Só sai com as duas travas de escrita ligadas; acompanhe na Fila.</div>`;
    } finally { b.disabled = false; }
  }
  if (a === 'cv-tirar') { const o = cvLista(); delete o[b.dataset.id]; cvSalvar(o); }
  if (a === 'cv-limpar' && (await confirmarTela('Limpar a lista de veículos?', 'Limpar'))) cvSalvar({});
  if (a === 'cmp-todos') document.querySelectorAll('.cmp-sel').forEach((x) => { x.checked = true; });
  if (a === 'cv-aplicar') { const itens = [...document.querySelectorAll('.cmp-sel:checked')].map((x) => x.value), prods = Object.keys(cvLista());
    if (!itens.length || !prods.length) return msg('mcvapl', 'Marque os anúncios e monte a lista de veículos.');
    if (!(await confirmarTela(`Aplicar ${prods.length} veículo(s) em ${itens.length} anúncio(s) no Mercado Livre?`, 'Aplicar'))) return;
    const r = await api('/api/compat/aplicar', { method: 'POST', body: JSON.stringify({ itens, produtos: prods, nota: document.getElementById('cv-nota').value }) });
    if (r.erro) return msg('mcvapl', r.erro); msg('mcvapl', r.aviso, true); }
  if (a === 'qual-atualizar') { b.disabled = true; const x = await api('/api/qualidade/atualizar', { method: 'POST', body: JSON.stringify({ item: b.dataset.id }) }); b.textContent = x.erro ? 'Erro' : 'Na fila'; if (x.erro) alert(x.erro); }
  if (a === 'dre-aj-excluir' && confirm('Excluir este ajuste? Ele sai da DRE e fica no registro.')) { const x = await api('/api/dre/ajuste', { method: 'POST', body: JSON.stringify({ id: b.dataset.id, excluir: true }) }); if (x.erro) alert(x.erro); rotear(); }
  if (a === 'apagar-custo' && confirm('Apagar este lançamento?')) { await api('/api/custos', { method: 'POST', body: JSON.stringify({ id: b.dataset.id, apagar: true }) }); rotear(); }
  if (a === 'rasc-enviar' || a === 'rasc-apagar' || a === 'rasc-reenviar') { const marc = [...document.querySelectorAll('.rasc-sel:checked')];
    if (!marc.length) return msg('mrasc', 'Marque os rascunhos.');
    const ids = marc.map((c) => c.value), novos = marc.filter((c) => !c.dataset.job).map((c) => c.value), jobs = marc.filter((c) => c.dataset.job).map((c) => c.dataset.job);
    const fica = (t, ok) => { window.__MRASC = { t, ok }; return rotear(); };
    if (a === 'rasc-apagar') { const env = marc.filter((c) => c.dataset.enviado).length;
      const txt = env ? `Apagar ${ids.length} rascunho(s), sendo ${env} já enviado(s) ao Mercado Livre? O anúncio no Mercado Livre NÃO é apagado: sai só desta lista do portal, e com ele a referência usada no envio dos dados fiscais.` : `Apagar ${ids.length} rascunho(s)?`;
      if (!(await confirmarTela(txt, 'Apagar'))) return;
      const r = await api('/api/rascunhos/apagar', { method: 'POST', body: JSON.stringify({ ids, enviados: env > 0 }) }); return fica(r.erro || `${r.apagados} rascunho(s) apagado(s).`, !r.erro); }
    if (a === 'rasc-reenviar') { if (!jobs.length) return msg('mrasc', 'Marque rascunhos com envio bloqueado ou com erro.');
      if (!(await confirmarTela(`Tentar de novo o envio dos anúncios marcados que estão bloqueados ou com erro? Cada um é criado no Mercado Livre e pausado em seguida. Quem já foi criado não é reenviado.`, 'Tentar de novo'))) return;
      const r = await api('/api/fila/reenviar', { method: 'POST', body: JSON.stringify({ ids: jobs }) }); return fica(r.erro || `${r.reenviados} envio(s) de volta para a fila.`, !r.erro); }
    if (!novos.length) return msg('mrasc', 'Os marcados já foram enviados. Para os bloqueados, use "Tentar de novo".');
    if (!(await confirmarTela(`Enviar ${novos.length} anúncio(s) para a fila de criação? Cada um é criado no Mercado Livre e pausado em seguida.`, 'Enviar'))) return;
    // a rota aceita 200 por chamada: manda em rodadas para não deixar o resto para trás sem aviso
    const loja = document.getElementById('rasc-loja').value;
    let enviados = 0, aviso = '', travado = false;
    for (let i = 0; i < novos.length; i += 200) {
      const lote = novos.slice(i, i + 200);
      msg('mrasc', `Enviando ${i + 1}–${Math.min(i + 200, novos.length)} de ${novos.length}…`, true);
      const r = await api('/api/rascunhos/enviar', { method: 'POST', body: JSON.stringify({ ids: lote, loja }) });
      if (r.erro) return fica(enviados ? `${enviados} enviado(s) e então parou: ${r.erro}` : r.erro, false);
      enviados += r.enviados || 0; aviso = r.aviso || aviso; travado = travado || !!r.travado;
    }
    return fica(`${enviados} anúncio(s) enviado(s). ${aviso}`, !travado); }
  if (a === 'fila-reenviar') { if (!(await confirmarTela('Tentar de novo este envio?', 'Tentar de novo'))) return;
    const r = await api('/api/fila/reenviar', { method: 'POST', body: JSON.stringify({ ids: [b.dataset.id] }) }); window.__MFILA = { t: r.erro || 'Envio de volta para a fila.', ok: !r.erro }; return rotear(); }
  if (a === 'loja-trava') { const liga = b.dataset.valor === '1', campo = b.dataset.campo, nome = b.dataset.nome;
    const txt = campo === 'escrita' ? (liga ? `Liberar a ESCRITA no Mercado Livre para a loja ${nome}? O portal passa a poder criar e alterar anúncios dela.` : `Desligar a escrita da loja ${nome}?`)
      : campo === 'consulta' ? (liga ? `Ligar a consulta manual da loja ${nome}? O portal só consulta o Mercado Livre quando alguém clicar em consultar.` : `Desligar a consulta manual da loja ${nome}?`)
      : (liga ? `Ligar a sincronização (leitura) da loja ${nome}?` : `Desligar a sincronização da loja ${nome}? O portal para de ler os dados dela.`);
    if (!(await confirmarTela(txt, liga ? 'Ligar' : 'Desligar'))) return;
    const r = await api('/api/admin/loja', { method: 'POST', body: JSON.stringify({ loja: b.dataset.loja, [campo]: liga }) }); window.__MLOJA = { t: r.erro || 'Salvo.', ok: !r.erro }; return rotear(); }
  if (a === 'ir-raiox') { window.__RAIOX = b.dataset.id; }
  if (a === 'raiox-atualizar') { window.__RAIOX = b.dataset.id; raioX(b.dataset.id, true); }
  if (a === 'consultar-promo') { const d = await consultar('promocoes', {}, 'rpromo'); if (!d) return; const l = d.results || d || [];
    document.getElementById('rpromo').innerHTML = Array.isArray(l) && l.length ? `<div class="tabela"><table><thead><tr><th>Promoção</th><th>Tipo</th><th>Status</th><th>Início</th><th>Fim</th></tr></thead><tbody>${l.map((p) => `<tr><td>${esc(p.name || p.id)}</td><td>${esc(p.type)}</td><td>${esc(p.status)}</td><td>${dt(p.start_date)}</td><td>${dt(p.finish_date)}</td></tr>`).join('')}</tbody></table></div>` : '<div class="aviso">Nenhuma promoção disponível agora.</div>'; }
  if (a === 'xml') { baxarOuAvisar(b.dataset.id); }
  if (a === 'csv') { const t = b.dataset.tipo; msg('mcsv', 'Gerando…', true);
    const hoje = new Date().toISOString().slice(0, 10);
    if (t === 'anuncios') { const l = (await api('/api/anuncios')).itens || []; baixarCsv(`anuncios_${hoje}.csv`, l.map((i) => ({ mlb: i.id, titulo: i.titulo, sku: i.sku, codigo: i.codigo, status: i.status, tipo: i.tipo_anuncio, preco: i.preco, tarifa_pct: i.tarifa_pct, tarifa: i.tarifa, frete: i.frete, regra_frete: i.frete_regra, embalagem: i.embalagem, liquido: i.liquido, custo_produto: i.custo, custo_total: i.custo_total, lucro: i.margem, margem_pct: i.margem_pct, peso_kg: i.peso, estoque: i.estoque, vendidos: i.vendidos, link: i.permalink }))); }
    if (t === 'vendas') { const r = await api('/api/vendas?dias=365'); baixarCsv(`vendas_${hoje}.csv`, r.pedidos.map((p) => ({ pedido: p.id, data: p.criado, status: p.status, itens: (p.itens || []).map((i) => i.qtd + 'x ' + (i.sku || i.titulo)).join(' | '), total: p.total, tarifa: p.tarifa, frete: p.frete_vendedor, custo: p.custo, lucro: p.lucro }))); }
    if (t === 'produtos') { const l = await api('/api/produtos'); baixarCsv(`produtos_${hoje}.csv`, l.map((p) => ({ codigo: p.codigo, nome: p.nome, linha: p.linha, custo: p.custo, estoque_fornecedor: p.estoque_fornecedor, multiplo: p.multiplo, peso_kg: p.peso_kg, ncm: p.ncm, pp: p.pp, anuncios: p.anuncios, ativos: p.ativos }))); }
    if (t === 'perguntas') { const l = await api('/api/perguntas?status=todas'); baixarCsv(`perguntas_${hoje}.csv`, l.map((g) => ({ data: g.criada, anuncio: g.item_id, titulo: g.titulo, pergunta: g.texto, status: g.status, resposta: g.resposta }))); }
    msg('mcsv', 'Pronto.', true); }
});
function baxarOuAvisar(id) { if (typeof baixarXml === 'function') baixarXml(id); }

// ---------- login ----------
async function telaLogin(msg) {
  const c = await api('/api/config').catch(() => ({}));
  $app().innerHTML = `<div class="login"><span class="selo" style="width:48px;height:48px;font-size:18px">P&amp;</span><h1>Peça &amp; Pronto</h1>
    <div class="sub-titulo">Entre com a sua conta Google. Só entra quem foi convidado.</div><div id="gbtn"></div>
    ${msg ? `<div class="aviso">${esc(msg)}</div>` : ''}${c.google_client_id ? '' : '<div class="aviso">Login com Google ainda não configurado.</div>'}</div>`;
  if (!c.google_client_id) return;
  const iniciar = () => {
    if (!window.google?.accounts) return setTimeout(iniciar, 200);
    google.accounts.id.initialize({ client_id: c.google_client_id, callback: async ({ credential }) => {
      const r = await fetch(API + '/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ credential }) }).then((x) => x.json());
      if (!r.token) return telaLogin(r.erro || 'Não foi possível entrar.');
      TOKEN = r.token; guardar.set('pp_token', TOKEN); location.hash = '#painel'; rotear();
    } });
    google.accounts.id.renderButton(document.getElementById('gbtn'), { theme: 'outline', size: 'large', text: 'signin_with', locale: 'pt-BR' });
  };
  iniciar();
}
function sair() { TOKEN = null; EU = null; guardar.del('pp_token'); telaLogin(); }
window.sair = sair;

async function rotear() {
  if (!TOKEN) return telaLogin();
  try {
    EU = EU || (await api('/api/me'));
    const rota = (location.hash || '#painel').slice(1);
    if (rota.startsWith('danfe-')) { document.body.classList.add('modo-danfe'); $app().innerHTML = '<div class="carregando">Montando DANFE…</div>'; $app().innerHTML = await montarDanfe(rota.slice(6)); return; }
    const nomeTela = (GRUPOS.flatMap(([, it]) => it).find((i) => i[1] === rota) || [])[0];
    const tela = nomeTela && (MIN_TELA[nomeTela] || 1) > meuNivel() ? TELAS.painel : (TELAS[rota] || TELAS.painel);
    $app().innerHTML = topo(rota) + '<main><div class="carregando">Carregando…</div></main>';
    $app().querySelector('main').innerHTML = (simLigado() ? '<div class="aviso sim-aviso"><strong>Modo simulação ligado:</strong> as telas mostram vendas de exemplo junto com os dados reais. Nada é gravado nem enviado ao Mercado Livre. Desligue em Conta › Admin.</div>' : '') + await tela();
    rotularTabelas();
    prepararOrdenacao();
    enfeitarKpis();
    arrumarLayout();
    etiquetaHora(rota);
    if (rota === 'produtos') iniciarProdutos();
    if (rota === 'anuncios') { window.__ANUN_PAG = 1; const s = document.getElementById('af-tam'); if (s) s.value = String(window.__ANUN_TAM ?? 20); paginarAnuncios(); }
    // a tela de rascunhos abre já filtrada em "A enviar", que é onde se trabalha
    if (rota === 'massa') { window.__ANUN_PAG = 1; const s = document.getElementById('af-tam'); if (s) s.value = String(window.__ANUN_TAM ?? 20); paginarAnuncios(); contarMarcadosMassa(); contarMarcadosCesto(); }
    if (rota === 'cadastro') { window.__RASC_PAG = 1; const s = document.getElementById('rasc-tam'); if (s) s.value = String(window.__RASC_TAM ?? 20); filtrarRascunhos(); }
    if (rota === 'compat') cvMostrar();
    if (rota === 'clonar') clnDesenhar();
    if (rota === 'clonarprod') clpDesenhar();
    if (rota === 'raiox' && window.__RAIOX) raioX(window.__RAIOX);
    if (rota === 'estoque') ajustarFormMov();
    if (rota === 'notas') { nfAjustarForm();
      // veio do botão "Emitir nota fiscal" de um pedido: abre como venda, com o pedido e os dados do comprador já buscando
      let pdNf = null; try { pdNf = sessionStorage.getItem('pp_nf_pedido'); sessionStorage.removeItem('pp_nf_pedido'); } catch {}
      if (pdNf) { const f = document.getElementById('fnota'); if (f && f.tipo.querySelector('option[value="venda"]')) { f.tipo.value = 'venda'; nfAjustarForm(); f.pedido.value = pdNf; document.getElementById('bemitir').scrollIntoView({ behavior: 'smooth' }); document.querySelector('[data-acao="nf-pedido"]').click(); } } const ch = sessionStorage.getItem('pp_dev_forn'); if (ch) { sessionStorage.removeItem('pp_dev_forn'); const f = document.getElementById('fnota'); if (f) { f.tipo.value = 'devolucao_fornecedor'; nfAjustarForm(); document.getElementById('nf-compra').value = ch; document.querySelector('[data-acao="nf-compra"]').click(); document.getElementById('bemitir').scrollIntoView({ behavior: 'smooth' }); } } }
    if (rota === 'financeiro') finAjustarForm();
    if (rota === 'estoque') { const id = sessionStorage.getItem('pp_xml_pend'); if (id) { sessionStorage.removeItem('pp_xml_pend'); api('/api/dfe/xml?id=' + id).then((x) => (x.erro ? msg('mxml', x.erro) : abrirXmlEstoque(x.xml))); } }
  } catch (e) { if (e.message !== 'login') $app().insertAdjacentHTML('beforeend', '<main><div class="aviso">Não consegui carregar agora. Tente de novo.</div></main>'); }
}
window.addEventListener('hashchange', () => { abrirMenu(false); rotear(); });
// celular: gaveta do menu e tabelas em cartões
function abrirMenu(abrir) { document.body.classList.toggle('menu-aberto', abrir); document.querySelectorAll('[data-acao="menu"]').forEach((b) => b.setAttribute('aria-expanded', String(abrir))); }
document.addEventListener('click', (ev) => { if (!ev.target.closest('[data-acao="csv-frete"]')) return; const t = document.querySelector('main table'); if (!t) return; const cab = [...t.querySelectorAll('thead th')].map((x) => x.textContent); baixarCsv('frete.csv', [...t.querySelectorAll('tbody tr')].map((tr) => Object.fromEntries([...tr.children].map((td, i) => [cab[i], td.innerText.replace(/\n/g, ' ')])))); });
document.addEventListener('click', (ev) => { if (!ev.target.closest('[data-acao="csv-vendas"]')) return; baixarCsv('vendas.csv', window.__AN_LINHAS || []); });
document.addEventListener('click', (ev) => { const b = ev.target.closest('[data-acao="simulacao"]'); if (!b) return; guardar.set('pp_simulacao', simLigado() ? 'nao' : 'sim'); SIM_ITENS = null; rotear(); });
document.addEventListener('click', (ev) => { const b = ev.target.closest('[data-acao="menu"]'); if (!b) return; ev.preventDefault(); abrirMenu(!document.body.classList.contains('menu-aberto')); });
function rotularTabelas() {
  document.querySelectorAll('main table').forEach((t) => {
    const cab = [...t.querySelectorAll('thead th')].map((th) => th.textContent.trim());
    if (!cab.length) return;
    t.classList.add('cartoes');
    t.querySelectorAll('tbody tr').forEach((tr) => [...tr.children].forEach((td, i) => {
      if (td.colSpan > 1) { td.classList.add('larga'); return; }
      td.dataset.label = cab[i] || '';
      if (!td.querySelector(':scope > .v')) { const v = document.createElement('span'); v.className = 'v'; while (td.firstChild) v.appendChild(td.firstChild); td.appendChild(v); }
    }));
  });
}
rotear();

// troca de loja no topo
document.addEventListener('change', (ev) => { if (ev.target.id !== 'sel-loja') return; try { localStorage.setItem('pp_loja', ev.target.value); } catch {} rotear(); });

// ---------- clonar (anúncios e produtos entre lojas) ----------
function clnEstado() { return (window.__CLN = window.__CLN || { origem: '', destino: '', busca: '', filtro: 'pode', sel: new Set(), psel: new Set(), pbusca: '', pfiltro: 'faltam' }); }
function clnNome(d, id) { return ((d?.lojas || clnEstado().lojas || []).find((l) => l.id === id) || {}).apelido || 'loja de destino'; }
function clnSeletor(d) {
  const c = clnEstado(), ls = d?.lojas || [];
  const op = (lista, sel) => '<option value="">— escolha —</option>' + lista.map((l) => `<option value="${esc(l.id)}" ${l.id === sel ? 'selected' : ''}>${esc(l.apelido)}</option>`).join('');
  const dest = ls.filter((l) => l.nivel >= 5 && l.id !== c.origem);
  return `<div class="bloco"><h2>De onde para onde</h2><div class="filtros-linha"><label>Loja de origem <select id="cln-origem">${op(ls, c.origem)}</select></label>
    <label>Loja de destino <select id="cln-destino">${op(dest, c.destino)}</select></label></div>
    <small>Origem: lojas que você gerencia. Destino: só lojas em que você é dono ou sócio. Loja nova entra em Conta › Empresas e lojas, no botão “Conectar conta do Mercado Livre”.</small></div>`;
}
// quadro "loja 100% cadastrada": anúncios, vendas e produtos de cada loja; clonar anúncio só libera com tudo verde nas duas
function clnQuadro(d) {
  const L = d?.cadastro || []; if (!L.length) return '';
  const nivel = (id) => ((d.lojas || []).find((l) => l.id === id) || {}).nivel || 0;
  const cel = (x, parte, botao) => `<td>${x[parte].ok ? '<span class="pill ok">ok</span>' : `<span class="pill erro">falta</span><br><small>${esc(x[parte].motivo)}</small>${botao ? '<br>' + botao : ''}`}</td>`;
  const tudo = L.every((x) => x.ok);
  return `<div class="bloco"><h2>Loja 100% cadastrada</h2>
    <div class="sub-titulo">${tudo ? 'As duas lojas estão com anúncios, vendas e produtos em dia. Clonar anúncios está liberado.' : 'Clonar anúncios só fica liberado quando as duas lojas estão com anúncios, vendas e produtos 100% no portal. Financeiro e DRE não entram nesta conta.'}</div>
    <div class="tabela"><table><thead><tr><th>Loja</th><th>Anúncios</th><th>Vendas</th><th>Produtos</th></tr></thead><tbody>
    ${L.map((x) => `<tr><td><strong>${esc(x.apelido)}</strong><br><small>${n(x.total_anuncios)} anúncios ativos e pausados</small></td>
      ${cel(x, 'anuncios', x.na_lista ? `<button class="btn peq" data-acao="sync" data-loja="${esc(x.id)}">Sincronizar agora</button>` : '')}
      ${cel(x, 'vendas', x.na_lista ? `<button class="btn peq" data-acao="sync" data-loja="${esc(x.id)}">Sincronizar agora</button>` : '')}
      ${cel(x, 'produtos', x.sem_produto && nivel(x.id) >= 5 ? `<button class="btn peq" data-acao="cln-volta" data-loja="${esc(x.id)}">Cadastrar produtos a partir dos anúncios</button>` : '')}</tr>`).join('')}
    </tbody></table></div><div id="cln-quadro-msg">${avisoFixo('__MCLQ')}</div>
    ${tudo ? '' : '<small>Depois de pedir a sincronização, espere a fila terminar (Conta › Fila e histórico) e abra esta tela de novo. Anúncio sem SKU precisa ganhar SKU no Mercado Livre.</small>'}</div>`;
}
const CLN_SIT = { rascunho: ['rascunho a enviar', 'alerta'], 'na fila': ['na fila', 'alerta'], enviado: ['enviado', 'ok'], erro: ['erro no envio', 'erro'] };
const clnPode = (i) => !!i.completo && !i.no_destino && !!i.produto_destino && (!i.clone || i.clone === 'rascunho');
function clnFiltrados() {
  const c = clnEstado(), t = (c.busca || '').toLowerCase().trim();
  return ((c.dados && c.dados.itens) || []).filter((i) => {
    if (t && !((i.titulo || '') + ' ' + (i.sku || '') + ' ' + i.id).toLowerCase().includes(t)) return false;
    if (c.filtro === 'pode') return clnPode(i) && !i.clone;
    if (c.filtro === 'semprod') return i.completo && !i.no_destino && !i.clone && !i.produto_destino;
    if (c.filtro === 'clonados') return !!i.clone;
    if (c.filtro === 'destino') return i.no_destino;
    if (c.filtro === 'incompleto') return !i.completo;
    return true; });
}
function clnDesenhar() {
  const el = document.getElementById('cln-tab'); if (!el) return;
  const c = clnEstado(), V = clnFiltrados();
  const sit = (i) => i.clone ? `<span class="pill ${CLN_SIT[i.clone]?.[1] || ''}">${esc(CLN_SIT[i.clone]?.[0] || i.clone)}</span>` : i.no_destino ? '<span class="pill ok">já publicado</span>'
    : !i.completo ? '<span class="pill">não criado pelo portal</span>' : !i.produto_destino ? '<span class="pill erro">falta o produto</span>' : '<span class="pill ok">pronto para clonar</span>';
  el.innerHTML = `<div class="tabela"><table><thead><tr><th></th><th>Anúncio</th><th>SKU</th><th>Produto</th><th>Preço</th><th>Na origem</th><th>No destino</th></tr></thead><tbody>
    ${V.slice(0, 200).map((i) => `<tr><td>${clnPode(i) ? `<input type="checkbox" class="cln-sel" value="${esc(i.id)}" ${c.sel.has(i.id) ? 'checked' : ''} aria-label="Marcar">` : ''}</td>
      <td><a href="${esc(i.permalink)}" target="_blank" rel="noopener">${esc(i.titulo)}</a><br><small>${esc(i.id)} · ${n(i.vendidos || 0)} vendidos · estoque ${n(i.estoque || 0)}</small></td><td>${esc(i.sku || '—')}</td>
      <td>${esc(i.produto_destino || i.produto_origem || '—')}${!i.produto_destino && i.produto_origem ? '<br><small>só na origem</small>' : ''}</td><td>${brl(i.preco)}</td><td>${pillStatus(i.status)}</td><td>${sit(i)}</td></tr>`).join('') || '<tr><td colspan="7" class="vazio">Nenhum anúncio neste filtro.</td></tr>'}
    </tbody></table></div>${V.length > 200 ? `<small>Mostrando 200 de ${n(V.length)}. “Marcar os filtrados” marca todos os que estão prontos; use a busca para ver os outros.</small>` : ''}`;
  if (typeof rotularTabelas === 'function') rotularTabelas();
  const cont = document.getElementById('cln-cont'); if (cont) cont.textContent = c.sel.size ? `${n(c.sel.size)} marcado(s)` : '';
}
function clpFiltrados() {
  const c = clnEstado(), t = (c.pbusca || '').toLowerCase().trim();
  return (c.prods || []).filter((p) => (c.pfiltro === 'todos' || !p.no_destino) && (!t || [p.codigo, p.nome, p.fornecedor, p.pp].join(' ').toLowerCase().includes(t)));
}
const clpChave = (p) => p.fornecedor + '\u0001' + p.codigo;
function clpDesenhar() {
  const el = document.getElementById('clp-tab'); if (!el) return;
  const c = clnEstado(), V = clpFiltrados();
  el.innerHTML = `<div class="tabela"><table><thead><tr><th></th><th>Código</th><th>Produto</th><th>Fornecedor</th><th>PP</th><th>Custo</th><th>No destino</th></tr></thead><tbody>
    ${V.slice(0, 300).map((p) => `<tr><td>${p.no_destino ? '' : `<input type="checkbox" class="clp-sel" value="${c.prods.indexOf(p)}" ${c.psel.has(clpChave(p)) ? 'checked' : ''} aria-label="Marcar">`}</td>
      <td>${esc(p.codigo)}</td><td>${esc(p.nome || '')}${p.tipo === 'kit' ? ' <span class="pill">kit</span>' : ''}<br><small>${esc([p.marca, p.linha].filter(Boolean).join(' · '))}</small></td><td>${esc(p.fornecedor)}</td><td>${esc(p.pp || '—')}</td><td>${brl(p.custo)}</td>
      <td>${p.no_destino ? '<span class="pill ok">já existe</span>' : '—'}</td></tr>`).join('') || '<tr><td colspan="7" class="vazio">Nenhum produto neste filtro.</td></tr>'}
    </tbody></table></div>${V.length > 300 ? `<small>Mostrando 300 de ${n(V.length)}. “Marcar os filtrados” marca todos os ${n(V.length)}.</small>` : ''}`;
  if (typeof rotularTabelas === 'function') rotularTabelas();
  const cont = document.getElementById('clp-cont'); if (cont) cont.textContent = c.psel.size ? `${n(c.psel.size)} marcado(s)` : '';
}
document.addEventListener('change', (ev) => {
  const c = clnEstado(), el = ev.target;
  if (el.id === 'cln-origem') { c.origem = el.value; if (c.destino === c.origem) c.destino = ''; c.sel.clear(); c.psel.clear(); rotear(); }
  else if (el.id === 'cln-destino') { c.destino = el.value; c.sel.clear(); c.psel.clear(); rotear(); }
  else if (el.id === 'cln-filtro') { c.filtro = el.value; clnDesenhar(); }
  else if (el.id === 'clp-filtro') { c.pfiltro = el.value; clpDesenhar(); }
  else if (el.classList?.contains('cln-sel')) { if (el.checked) c.sel.add(el.value); else c.sel.delete(el.value); const k = document.getElementById('cln-cont'); if (k) k.textContent = c.sel.size ? `${n(c.sel.size)} marcado(s)` : ''; }
  else if (el.classList?.contains('clp-sel')) { const pr = (c.prods || [])[Number(el.value)]; if (!pr) return; if (el.checked) c.psel.add(clpChave(pr)); else c.psel.delete(clpChave(pr)); const k = document.getElementById('clp-cont'); if (k) k.textContent = c.psel.size ? `${n(c.psel.size)} marcado(s)` : ''; }
});
document.addEventListener('input', (ev) => {
  if (ev.target.id === 'cln-busca') { clnEstado().busca = ev.target.value; clnDesenhar(); }
  if (ev.target.id === 'clp-busca') { clnEstado().pbusca = ev.target.value; clpDesenhar(); }
});
document.addEventListener('click', async (ev) => {
  const b = ev.target.closest('[data-acao^="cln-"],[data-acao^="clp-"]'); if (!b) return;
  const c = clnEstado(), acao = b.dataset.acao, par = { origem: c.origem, destino: c.destino }, nome = clnNome(null, c.destino);
  const post = (cam, corpo) => api(cam, { method: 'POST', body: JSON.stringify({ ...par, ...corpo }) });
  const fim = (chave, t, ok) => { window[chave] = { t, ok }; rotear(); };
  if (acao === 'cln-marcar') { for (const i of clnFiltrados()) if (clnPode(i)) c.sel.add(i.id); return clnDesenhar(); }
  if (acao === 'cln-limpar') { c.sel.clear(); return clnDesenhar(); }
  if (acao === 'clp-marcar') { for (const p of clpFiltrados()) if (!p.no_destino) c.psel.add(clpChave(p)); return clpDesenhar(); }
  if (acao === 'clp-limpar') { c.psel.clear(); return clpDesenhar(); }
  if (b.disabled) return;
  b.disabled = true;
  try {
    if (acao === 'cln-volta') {
      const loja = b.dataset.loja;
      const s = await post('/api/clonar/produtos-dos-anuncios', { loja, simular: true }); if (s.erro) return msg('cln-quadro-msg', s.erro);
      if (!s.skus) return msg('cln-quadro-msg', `Nenhum anúncio com SKU está sem produto em ${s.loja}.` + (s.sem_sku ? ` ${n(s.sem_sku)} anúncio(s) estão sem SKU no Mercado Livre.` : ''));
      const resumo = `Cadastrar os produtos de ${s.loja} a partir dos anúncios (${n(s.skus)} SKU(s)):\n\n• ${n(s.anuncios_casam)} anúncio(s) casam com peça que já está cadastrada: aproveitam ${n(s.produtos_aproveitados)} produto(s), com custo, peso e fiscal.\n• ${n(s.anuncios_novos)} anúncio(s) viram ${n(s.produtos_novos)} produto(s) novo(s), sem custo, para preencher depois${s.exemplos_novos.length ? ' (ex.: ' + s.exemplos_novos.slice(0, 3).join(', ') + ')' : ''}.`
        + (s.sem_sku ? `\n• ${n(s.sem_sku)} anúncio(s) sem SKU ficam de fora.` : '') + '\n\nO SKU dos anúncios não muda. Nada vai ao Mercado Livre.';
      if (!(await confirmarTela(resumo, 'Cadastrar produtos'))) return;
      msg('cln-quadro-msg', 'Cadastrando…', true);
      const r = await post('/api/clonar/produtos-dos-anuncios', { loja }); return r.erro ? msg('cln-quadro-msg', r.erro) : fim('__MCLQ', r.aviso, true);
    }
    if (acao === 'cln-copiar') {
      const ids = [...c.sel]; if (!ids.length) return msg('cln-msg', 'Marque os anúncios que quer clonar.');
      // em blocos de 300: primeiro só confere, depois clona
      const somar = async (simular) => { const t = { clonados: 0, sem_produto: 0, ja_no_destino: 0, ja_clonados: 0, incompletos: 0, sem_compatibilidade: 0, conflito: 0, produtos_faltando: [] };
        for (let k = 0; k < ids.length; k += 300) { msg('cln-msg', `${simular ? 'Conferindo' : 'Clonando'} ${n(Math.min(k + 300, ids.length))} de ${n(ids.length)}…`, true);
          const r = await post('/api/clonar/anuncios', { itens: ids.slice(k, k + 300), simular }); if (r.erro) throw new Error(r.erro);
          for (const x of ['clonados', 'sem_produto', 'ja_no_destino', 'ja_clonados', 'incompletos', 'sem_compatibilidade', 'conflito']) t[x] += r[x] || 0; t.produtos_faltando.push(...(r.produtos_faltando || [])); } return t; };
      const s = await somar(true);
      const resumo = `${n(s.clonados)} anúncio(s) serão clonados para ${nome}, como rascunho.` + (s.sem_produto ? `\n${n(s.sem_produto)} ficam de fora: o produto não está no cadastro de ${nome} (${[...new Set(s.produtos_faltando)].slice(0, 8).join(', ')}).` : '')
        + (s.ja_no_destino ? `\n${n(s.ja_no_destino)} já estão publicados lá (mesmo SKU).` : '') + (s.ja_clonados ? `\n${n(s.ja_clonados)} já foram clonados e enviados.` : '') + (s.incompletos ? `\n${n(s.incompletos)} não foram criados pelo portal e não dá para clonar completo.` : '')
        + (s.sem_compatibilidade ? `\n${n(s.sem_compatibilidade)} não têm compatibilidade de veículos na origem e vão sem ela.` : '');
      if (!s.clonados) return msg('cln-msg', resumo.replace(/\n/g, ' '));
      if (!(await confirmarTela(resumo + '\n\nNada é enviado ao Mercado Livre.', 'Clonar'))) return msg('cln-msg', 'Nada foi clonado.');
      const r = await somar(false); c.sel.clear();
      return fim('__MCLN', `${n(r.clonados)} anúncio(s) clonados para ${nome}${r.conflito ? `; ${n(r.conflito)} não puderam ser gravados porque o SKU já tem rascunho nesse cadastro` : ''}. Eles estão em Anúncios › Cadastro via API, na situação “A enviar”, lote “Clone de …”.`, true);
    }
    if (acao === 'clp-copiar') {
      const nomeP = clnNome(null, c.destino);
      const produtos = [...c.psel].map((k) => ({ fornecedor: k.split('\u0001')[0], codigo: k.split('\u0001')[1] })); if (!produtos.length) return msg('clp-msg', 'Marque os produtos que quer clonar.');
      const s = await post('/api/clonar/produtos', { produtos, simular: true }); if (s.erro) return msg('clp-msg', s.erro);
      if (!s.para_copiar) return msg('clp-msg', 'Os produtos marcados já existem no cadastro de destino.');
      if (!(await confirmarTela(`${n(s.para_copiar)} produto(s) serão clonados para o cadastro de ${nomeP}, com custo, peso, dados fiscais e vínculos de SKU.` + (s.componentes ? `\nInclui ${n(s.componentes)} produto(s) que compõem os kits marcados.` : '') + (s.ja_no_destino ? `\n${n(s.ja_no_destino)} já existem lá e não são alterados.` : ''), 'Clonar produtos'))) return;
      const r = await post('/api/clonar/produtos', { produtos }); if (r.erro) return msg('clp-msg', r.erro);
      c.psel.clear(); return fim('__MCLP', r.aviso + ' Agora dá para clonar os anúncios desses produtos, em Clonar › 2. Clonar anúncios.', true);
    }
  } catch (e) { if (e.message !== 'login') msg(acao.startsWith('clp') ? 'clp-msg' : acao === 'cln-volta' ? 'cln-quadro-msg' : 'cln-msg', e.message || 'Não consegui concluir agora. Tente de novo.'); }
  finally { b.disabled = false; }
});
