// Portal Peça & Pronto — fase 1: login Google + telas de leitura com dados reais.
const API = 'https://br-super-snow-bedc2d1d-portal.compute.c-9.us-east-2.aws.neon.tech';
const MOCK = 'https://claude.ai/artifact/WmUS8b3kWbtGDNQa6Bj6gK';

const guardar = { get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch {} }, del(k) { try { localStorage.removeItem(k); } catch {} } };
let TOKEN = guardar.get('pp_token');
let EU = null;

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const dt = (s) => (s ? new Date(s).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }) : '—');
const n = (x) => (x ?? 0).toLocaleString('pt-BR');
const $app = () => document.getElementById('app');

async function api(caminho, opts = {}) {
  const r = await fetch(API + caminho, { ...opts, headers: { 'content-type': 'application/json', ...(TOKEN ? { authorization: 'Bearer ' + TOKEN } : {}), ...(opts.headers || {}) } });
  if (r.status === 401) { sair(); throw new Error('login'); }
  return r.json();
}

// ---------- menu (mesma organização do mock) ----------
const GRUPOS = [
  ['Vendas', [['Vendas, envios e lucro'], ['Análise de vendas e frete'], ['Expedição'], ['Devoluções']]],
  ['Comunicação', [['Perguntas (IA)'], ['Respostas e automações'], ['Mensagens e reclamações']]],
  ['Produtos', [['Produtos e fornecedores'], ['Estoque e compras'], ['Kits'], ['Fotos e capas'], ['Etiquetas (bot)', 'etiquetas']]],
  ['Anúncios', [['Anúncios'], ['Cadastro via API'], ['Edição em massa'], ['Compatibilidade'], ['Multicontas e cópia'], ['Promoções e Ads'], ['Infrações e qualidade']]],
  ['Financeiro', [['Financeiro e DRE'], ['Notas fiscais'], ['Fiscal (NCM)'], ['Certificado digital (A1)', 'certificado']]],
  ['Métricas', [['Raio-X do anúncio'], ['Concorrência e mercado'], ['Relatórios']]],
  ['Conta', [['Empresas e lojas', 'empresas'], ['Fila e histórico', 'fila'], ['Domínios', 'dominios'], ['Acessos e convites'], ['Admin (parâmetros)'], ['FAQ e links oficiais']]],
];
function grupoDa(rota) { for (const [g, it] of GRUPOS) if (it.some((i) => i[1] === rota)) return g; return null; }
function topo(rota) {
  const ag = grupoDa(rota);
  const lojas = (EU?.lojas || []).map((l) => `<option>${esc(l.apelido)}</option>`).join('');
  return `<header class="topo"><a class="marca" href="#painel"><span class="selo">P&amp;</span>Peça &amp; Pronto</a>
    <div class="usuario">${lojas ? `<select aria-label="Loja">${lojas}</select>` : ''}<span>${esc(EU?.nome || EU?.email || '')}</span><button class="btn" onclick="sair()">Sair</button></div></header>
  <nav class="menu" aria-label="Menu principal"><a href="#painel" class="${rota === 'painel' ? 'ativo' : ''}">Painel</a>
  ${GRUPOS.map(([g, it]) => `<details><summary class="${g === ag ? 'ativo' : ''}">${g} ▾</summary><div class="sub">
    ${it.map(([t, r]) => (r ? `<a href="#${r}">${t}</a>` : `<a class="em-breve" href="#em-breve">${t} · em breve</a>`)).join('')}</div></details>`).join('')}</nav>`;
}
document.addEventListener('click', (e) => { document.querySelectorAll('nav.menu details[open]').forEach((d) => { if (!d.contains(e.target) || e.target.closest('.sub a')) d.open = false; }); });
document.addEventListener('toggle', (e) => { if (e.target.matches?.('nav.menu details') && e.target.open) document.querySelectorAll('nav.menu details[open]').forEach((d) => d !== e.target && (d.open = false)); }, true);

// ---------- telas ----------
const TELAS = {
  async painel() {
    const p = await api('/api/painel');
    return `<div><h1>Painel</h1><div class="sub-titulo">Dados reais, somente leitura. Escrita no ML: ${p.escrita_global ? '<span class="pill ok">ligada</span>' : '<span class="pill">desligada (trava geral)</span>'}</div></div>
    <div class="grade">
      <div class="kpi"><span>Códigos no catálogo</span><strong>${n(p.catalogo.codigos)}</strong><small>${n(p.catalogo.anuncios)} anúncios</small></div>
      <div class="kpi"><span>Etiquetas gravadas</span><strong>${n(p.etiquetas.gravadas)}</strong><small>${n(p.etiquetas.codigos)} códigos</small></div>
      <div class="kpi"><span>Etiquetas a conferir</span><strong>${n(p.etiquetas.a_conferir)}</strong><small>${n(p.etiquetas.problema)} com problema</small></div>
      <div class="kpi"><span>Fila do ML</span><strong>${n(p.fila.pendentes)}</strong><small>${n(p.fila.bloqueados)} bloqueados · ${n(p.fila.erros)} erros</small></div>
      <div class="kpi"><span>Avisos do ML (24 h)</span><strong>${n(p.eventos.hoje)}</strong><small>último: ${dt(p.eventos.ultimo)}</small></div>
    </div>
    <div class="bloco"><h2>Minhas lojas</h2><div class="tabela"><table><thead><tr><th>Loja</th><th>Papel</th><th>Escrita no ML</th></tr></thead><tbody>
      ${p.lojas.map((l) => `<tr><td>${esc(l.apelido)}</td><td>${esc(l.papel)}</td><td>${l.escrita_ativa ? '<span class="pill ok">ligada</span>' : '<span class="pill">desligada</span>'}</td></tr>`).join('') || '<tr><td colspan="3" class="vazio">Nenhuma loja liberada.</td></tr>'}
    </tbody></table></div></div>
    <div class="aviso">Portal em teste. As outras telas estão no mock e vão sendo ligadas aos dados aos poucos.</div>`;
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
    <div class="bloco"><h2>Fila</h2><div class="tabela"><table><thead><tr><th>#</th><th>Quando</th><th>Tipo</th><th>Referência</th><th>Status</th><th>HTTP</th></tr></thead><tbody>
      ${f.map((j) => `<tr><td>${j.id}</td><td>${dt(j.criado_em)}</td><td>${esc(j.tipo)}</td><td>${esc(j.referencia)}</td><td><span class="pill ${cor[j.status] || ''}">${esc(j.status)}</span></td><td>${j.http_status ?? ''}</td></tr>`).join('') || '<tr><td colspan="6" class="vazio">Fila vazia.</td></tr>'}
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
    const lista = await api('/api/certificado');
    const lojas = (EU?.lojas || []).filter((l) => l.papel === 'dono' || EU?.admin_sistema);
    const d = (x) => (x ? new Date(x).toLocaleDateString('pt-BR') : '—');
    const dias = (x) => (x ? Math.floor((new Date(x) - Date.now()) / 864e5) : null);
    setTimeout(prepararCert, 0);
    return `<div><h1>Certificado digital (A1)</h1><div class="sub-titulo">Usado só para assinar a NF-e. O arquivo e a senha ficam cifrados no banco e nunca aparecem em tela.</div></div>
    <div class="aviso" id="empcert">Empresa desta loja: carregando…</div>
    <div class="bloco"><h2>Enviar certificado</h2>${lojas.length ? `<form id="fcert" class="form-cert" autocomplete="off">
      <label>Loja<select name="loja">${lojas.map((l) => `<option value="${esc(l.id)}">${esc(l.apelido)}</option>`).join('')}</select></label>
      <label>Arquivo do certificado (.pfx ou .p12)<input type="file" name="arq" accept=".pfx,.p12" required></label>
      <label>Senha do certificado<input type="password" name="senha" required autocomplete="new-password"></label>
      <button class="btn primario" type="submit">Conferir e salvar</button><div id="mcert"></div></form>`
      : '<div class="aviso">Só o dono da loja pode enviar o certificado.</div>'}</div>
    ${lojas.length ? `<div class="bloco"><h2>Teste de conexão com a SEFAZ-SP</h2><div class="sub-titulo">Só pergunta se o serviço está no ar, usando o certificado. Não emite nota.</div>
      <p><button class="btn primario" id="btsefaz" type="button">Testar homologação</button></p><div id="msefaz"></div></div>
    <div class="bloco"><h2>Nota fiscal de teste (homologação)</h2><div class="sub-titulo">Emite uma NF-e de R$ 10,00 sem valor fiscal, só para testar a emissão.</div>
      <p><button class="btn primario" id="btnfe" type="button">Emitir nota de teste</button></p><div id="mnfe"></div>
      <div class="tabela"><table><thead><tr><th>Quando</th><th>Nº</th><th>Chave</th><th>Resultado</th><th>Protocolo</th></tr></thead><tbody id="lnfe"><tr><td colspan="5" class="vazio">Carregando…</td></tr></tbody></table></div></div>` : ''}
    <div class="bloco"><h2>Certificados enviados</h2><div class="tabela"><table><thead><tr><th>Enviado</th><th>Titular</th><th>CNPJ</th><th>Válido até</th><th>Situação</th><th>Por</th></tr></thead><tbody>
    ${lista.map((c) => { const f = dias(c.valido_ate); return `<tr><td>${dt(c.enviado_em)}</td><td>${esc(c.titular)}</td><td>${esc(c.cnpj)}</td><td>${d(c.valido_ate)}${f != null ? ` <span class="pill ${f < 30 ? 'erro' : f < 60 ? 'alerta' : 'ok'}">${f} dias</span>` : ''}</td><td>${c.ativo ? '<span class="pill ok">em uso</span>' : '<span class="pill">substituído</span>'}</td><td>${esc(c.enviado_por)}</td></tr>`; }).join('') || '<tr><td colspan="6" class="vazio">Nenhum certificado enviado.</td></tr>'}
    </tbody></table></div></div>`;
  },
  async empresas() {
    const lojas = (EU?.lojas || []).filter((l) => l.papel === 'dono' || EU?.admin_sistema);
    setTimeout(prepararEmpresa, 0);
    return `<div><h1>Empresas e lojas</h1><div class="sub-titulo">Cada conta do Mercado Livre fica ligada à empresa (CNPJ) que emite as notas dela. Quem tem várias empresas cadastra uma por loja.</div></div>
    ${lojas.length ? `<div class="bloco"><h2>Dados da empresa (emitente das notas)</h2><div class="sub-titulo">Precisam ser iguais ao cadastro na SEFAZ (CADESP). O CEP preenche o endereço e o código do município.</div>
      <form id="femit" class="form-cert form-emit" autocomplete="off">
        <label>Loja (conta do Mercado Livre)<select name="loja">${lojas.map((l) => `<option value="${esc(l.id)}">${esc(l.apelido)}</option>`).join('')}</select></label>
        <label>Tipo da loja<select name="tipo"><option value="cnpj">CNPJ — emite nota fiscal</option><option value="cpf">CPF — não emite nota fiscal</option></select></label>
        <label>Razão social / nome do titular<input name="xNome" maxlength="60" required></label>
        <label>Nome fantasia<input name="xFant" maxlength="60"></label>
        <label>CNPJ<input name="cnpj" inputmode="numeric" required></label>
        <label>Inscrição estadual<input name="ie" inputmode="numeric" required></label>
        <label>Regime<select name="crt"><option value="4">MEI (Simples Nacional – MEI)</option><option value="1">Simples Nacional</option><option value="3">Regime normal</option></select></label>
        <label>CEP<input name="CEP" inputmode="numeric" required></label>
        <label>Rua<input name="xLgr" maxlength="60" required></label>
        <label>Número<input name="nro" maxlength="60" required></label>
        <label>Complemento<input name="xCpl" maxlength="60"></label>
        <label>Bairro<input name="xBairro" maxlength="60" required></label>
        <label>Cidade<input name="xMun" maxlength="60" required></label>
        <label>Código IBGE do município<input name="cMun" inputmode="numeric" required></label>
        <label>Telefone<input name="fone" inputmode="tel"></label>
        <label>E-mail<input name="email" type="email" maxlength="60"></label>
        <button class="btn primario" type="submit">Salvar dados da empresa</button><div id="memit"></div></form></div>` : '<div class="aviso">Só o dono da loja pode ver e editar os dados da empresa.</div>'}`;
  },
  async 'em-breve'() {
    return `<h1>Em construção</h1><div class="aviso">Esta tela ainda não está ligada aos dados. Veja como ela vai ficar no <a href="${MOCK}" target="_blank" rel="noopener">mock do portal</a>.</div>`;
  },
};

// ---------- certificado: leitura no navegador (confere a senha antes de enviar) ----------
function carregarForge() {
  return window.forge ? Promise.resolve() : new Promise((ok, falha) => { const sc = document.createElement('script');
    sc.src = 'https://cdnjs.cloudflare.com/ajax/libs/forge/1.3.1/forge.min.js'; sc.onload = ok; sc.onerror = falha; document.head.appendChild(sc); });
}
function prepararCert() {
  const bs = document.getElementById('btsefaz');
  if (bs) bs.onclick = async () => {
    const m = document.getElementById('msefaz'), loja = document.querySelector('#fcert select[name=loja]')?.value;
    bs.disabled = true; m.innerHTML = '<div class="aviso">Conectando na SEFAZ-SP (homologação)…</div>';
    try {
      const r = await api('/api/sefaz/status?amb=2&loja=' + encodeURIComponent(loja));
      m.innerHTML = r.cStat ? `<div class="aviso ${r.cStat === '107' ? 'ok' : 'erro'}">SEFAZ respondeu: <b>${esc(r.cStat)} — ${esc(r.xMotivo)}</b> · ambiente ${esc(r.ambiente)} · ${esc(r.ms)} ms</div>`
        : `<div class="aviso erro">${esc(r.erro || 'Sem resposta')}${r.detalhe ? ' · ' + esc(r.detalhe) : ''}${r.http ? ' · HTTP ' + esc(r.http) : ''}</div>`;
    } catch { m.innerHTML = '<div class="aviso erro">Falhou. Tente de novo.</div>'; } finally { bs.disabled = false; }
  };
  const lojaSel = () => document.querySelector('#fcert select[name=loja]')?.value;
  const listarNfe = async () => { const el = document.getElementById('lnfe'); if (!el) return; const l = await api('/api/nfe');
    el.innerHTML = l.map((n) => `<tr><td>${dt(n.criado_em)}</td><td>${esc(n.serie)}-${esc(n.numero)}</td><td style="font-size:12px">${esc(n.chave)}</td><td><span class="pill ${n.status === 'autorizada' ? 'ok' : 'erro'}">${esc(n.cstat || '')} ${esc(n.xmotivo || n.status)}</span></td><td>${esc(n.protocolo || '')}</td></tr>`).join('') || '<tr><td colspan="5" class="vazio">Nenhuma nota de teste ainda.</td></tr>'; };
  listarNfe();
  const ec = document.getElementById('empcert');
  if (ec) api('/api/emitente?loja=' + encodeURIComponent(lojaSel() || (EU?.lojas || [])[0]?.id)).then((r) => { const e = r.emitente;
    ec.innerHTML = e?.tipo === 'cpf' ? 'Esta loja é de <b>CPF</b> e não emite nota fiscal. <a href="#empresas">Alterar em Empresas e lojas</a>' : e ? `Empresa desta loja: <b>${esc(e.xNome)}</b> · CNPJ ${esc(e.cnpj)} · IE ${esc(e.ie)} · <a href="#empresas">ver/editar em Empresas e lojas</a>` : 'Esta loja ainda não tem empresa cadastrada. <a href="#empresas">Cadastrar em Empresas e lojas</a>'; });
  const bn = document.getElementById('btnfe');
  if (bn) bn.onclick = async () => {
    const m = document.getElementById('mnfe'); bn.disabled = true; m.innerHTML = '<div class="aviso">Montando, assinando e enviando a nota para a SEFAZ-SP…</div>';
    try { const r = await api('/api/nfe/teste', { method: 'POST', body: JSON.stringify({ loja: lojaSel() }) });
      m.innerHTML = r.cStat ? `<div class="aviso ${r.cStat === '100' ? 'ok' : 'erro'}">Nota ${esc(r.serie)}-${esc(r.numero)}: <b>${esc(r.cStat)} — ${esc(r.xMotivo)}</b>${r.protocolo ? ' · protocolo ' + esc(r.protocolo) : ''}</div>`
        : `<div class="aviso erro">${esc(r.erro || 'Sem resposta')}${r.detalhe ? ' · ' + esc(r.detalhe) : ''}</div>`;
      listarNfe();
    } catch { m.innerHTML = '<div class="aviso erro">Falhou. Tente de novo.</div>'; } finally { bn.disabled = false; }
  };
  const f = document.getElementById('fcert'); if (!f) return;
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
      const temChave = (p12.getBags({ bagType: o.pkcs8ShroudedKeyBag })[o.pkcs8ShroudedKeyBag] || []).length || (p12.getBags({ bagType: o.keyBag })[o.keyBag] || []).length;
      const c = certs.find((x) => !(x.getExtension('basicConstraints') || {}).cA) || certs[0];
      const kb = (p12.getBags({ bagType: o.pkcs8ShroudedKeyBag })[o.pkcs8ShroudedKeyBag] || [])[0] || (p12.getBags({ bagType: o.keyBag })[o.keyBag] || [])[0];
      const key_pem = kb?.key ? forge.pki.privateKeyToPem(kb.key) : '';
      const cert_pem = c ? [c, ...certs.filter((x) => x !== c)].map((x) => forge.pki.certificateToPem(x)).join('') : '';
      if (!c || !temChave) throw new Error('O arquivo não tem o certificado com a chave privada (precisa ser o A1 .pfx).');
      const cn = c.subject.getField('CN')?.value || '';
      const cnpj = (cn.match(/(\d{14})\s*$/) || [])[1] || '';
      if (c.validity.notAfter < new Date()) throw new Error('Este certificado está vencido.');
      const r = await api('/api/certificado', { method: 'POST', body: JSON.stringify({ loja: f.loja.value, nome_arquivo: arq.name, pfx_b64: btoa(bin), senha, key_pem, cert_pem,
        titular: cn.replace(/:\d{14}\s*$/, ''), cnpj, valido_de: c.validity.notBefore, valido_ate: c.validity.notAfter }) });
      f.senha.value = '';
      if (r.erro) throw new Error(r.erro);
      msg(`Certificado salvo: ${r.titular} · CNPJ ${r.cnpj || '—'} · válido até ${new Date(r.valido_ate).toLocaleDateString('pt-BR')}.`, 'ok');
      setTimeout(rotear, 2500);
    } catch (e) { msg(e.message || 'Falhou. Tente de novo.', 'erro'); } finally { bt.disabled = false; }
  });
}

function prepararEmpresa() {
  const fe = document.getElementById('femit'); if (!fe) return;
  const carregar = () => { [...fe.elements].forEach((el) => { if (el.name && el.name !== 'loja' && el.tagName !== 'BUTTON') el.value = el.name === 'crt' ? '4' : el.name === 'tipo' ? 'cnpj' : ''; });
    api('/api/emitente?loja=' + encodeURIComponent(fe.loja.value)).then((r) => { const v = r.emitente || { ...(r.sugestao || {}) };
      for (const [k, val] of Object.entries(v)) if (fe[k] && k !== 'loja' && val != null) fe[k].value = val;
      fe.tipo.value = v.tipo || 'cnpj'; ajustarTipo(); }); };
  const ajustarTipo = () => { const cpf = fe.tipo.value === 'cpf';
    [...fe.elements].forEach((el) => { if (!el.name || ['loja', 'tipo', 'xNome'].includes(el.name) || el.tagName === 'BUTTON') return;
      el.closest('label').style.display = cpf ? 'none' : ''; if (el.hasAttribute('required') || el.dataset.req) { el.dataset.req = '1'; el.required = !cpf; } }); };
  fe.tipo.addEventListener('change', ajustarTipo);
  fe.loja.addEventListener('change', carregar); carregar();
    fe.CEP.addEventListener('blur', async () => {
      const cep = fe.CEP.value.replace(/\D/g, ''); if (cep.length !== 8) return;
      try { const c = await (await fetch(`https://viacep.com.br/ws/${cep}/json/`)).json();
        if (!c.erro) { fe.xLgr.value = c.logradouro || fe.xLgr.value; fe.xBairro.value = c.bairro || fe.xBairro.value; fe.xMun.value = c.localidade || ''; fe.cMun.value = c.ibge || ''; if (!fe.xCpl.value) fe.xCpl.value = c.complemento || ''; }
      } catch {}
    });
    fe.addEventListener('submit', async (ev) => {
      ev.preventDefault(); const m = document.getElementById('memit');
      const dados = Object.fromEntries(new FormData(fe)); dados.loja = fe.loja.value;
      const r = await api('/api/emitente', { method: 'POST', body: JSON.stringify(dados) });
      m.innerHTML = r.ok ? '<div class="aviso ok">Dados da empresa salvos.</div>' : `<div class="aviso erro">${esc(r.erro || 'Falhou')}</div>`;
    });
  }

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
    const tela = TELAS[rota] || TELAS.painel;
    $app().innerHTML = topo(rota) + '<main><div class="carregando">Carregando…</div></main>';
    $app().querySelector('main').innerHTML = await tela();
  } catch (e) { if (e.message !== 'login') $app().insertAdjacentHTML('beforeend', '<main><div class="aviso">Não consegui carregar agora. Tente de novo.</div></main>'); }
}
window.addEventListener('hashchange', rotear);
rotear();
