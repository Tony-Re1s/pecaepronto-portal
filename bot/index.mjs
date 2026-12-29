// Peça & Pronto Central — bot do Telegram: etiquetas e perguntas do ML (respostas vão para a fila, sob a trava de escrita)
const DB = process.env.DATABASE_URL;
const AI_URL = process.env.NEON_AI_GATEWAY_BASE_URL;
const AI_TOKEN = process.env.NEON_AI_GATEWAY_TOKEN;
const MODELO = 'claude-sonnet-5-5';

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


let TOKEN = null;
async function tg(method, body) {
  TOKEN = TOKEN || (await seg('telegram_bot_token'));
  const r = await fetch(`https://api.telegram.org/bot${TOKEN}/${method}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  return r.json();
}
const enviar = (chat_id, text, extra = {}) => tg('sendMessage', { chat_id, text, parse_mode: 'HTML', ...extra });
const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const PROMPT = `Você lê etiquetas de embalagem de peças CenterParts (guarnições/borrachas automotivas) a partir de uma foto.
A etiqueta tem: logo CENTER, "Guarnicoes Linha Unificada", logo CENTERFLEX, uma linha de DESCRIÇÃO em maiúsculas abreviadas
(ex.: "BORR PT PALIO 96/04 STRADA/SIENA 2/4P 3.8M GOTA PREMIUM"), o CÓDIGO de 7 dígitos logo abaixo (ex.: 8515550),
um desenho do perfil, código de barras EAN-13 (ex.: 7 908428 402266) e "Data de Embalagem: dd/mm/aaaa".
Abreviações: BORR PT = borracha de porta; PEST = pestana; CAN/CANAL = canaleta; 2/4P = 2 e 4 portas; DIANT = dianteira;
TRAS = traseira; LD/LE = lado direito/esquerdo; C/ABA = com aba; S/ABA = sem aba; ORIG = original; anos "96/04" = 1996 a 2004;
ano aberto "08/" = de 2008 em diante (ano_fim null); "/90" = até 1990. Linha: PREMIUM, MAX, RINO, ORIGINAL ou vazio.
O ano escrito vale para o grupo de carros que vem depois dele, salvo carro com ano próprio.\nA etiqueta pode trazer uma lista longa de aplicações por montadora (ex.: \"VW: Gol/Parati (95/...)\", \"GM: ...\", \"IMPORTADOS: ...\"): NÃO resuma essa lista em obs: coloque cada carro como um item em aplicacoes (montadora, modelo, anos e o texto como está impresso); em veiculos ficam só os carros da linha de DESCRIÇÃO; \"(95/...)\" = de 1995 em diante; \"(todos)\" ou sem ano = ano_ini e ano_fim null.
Se algum caractere estiver coberto ou borrado, deduza pelo contexto e marque confianca "media"; se não der para ler o código, "baixa".
Se a imagem NÃO for uma etiqueta, responda {"eh_etiqueta": false}.
Responda SOMENTE um JSON válido, sem texto extra, neste formato:
{"eh_etiqueta":true,"codigo":"","ean":"","texto_original":"","tipo":"","montadora":"","veiculos":[{"modelo":"","ano_ini":null,"ano_fim":null}],"aplicacoes":[{"montadora":"","modelo":"","ano_ini":null,"ano_fim":null,"texto":""}],
"ano_ini":null,"ano_fim":null,"portas":"","comprimento_m":null,"perfil":"","linha":"","data_embalagem":"aaaa-mm-dd","confianca":"alta|media|baixa","obs":""}`;

const hoje = () => `Data de hoje: ${new Date().toISOString().slice(0, 10)}. Datas de embalagem até hoje são normais.\n`;

// Esquema da leitura da etiqueta (usado como "ferramenta" na API da Anthropic)
const FERRAMENTA_ETIQUETA = {
  name: 'registrar_etiqueta',
  description: 'Registra os dados lidos da etiqueta da embalagem CenterParts.',
  input_schema: {
    type: 'object',
    properties: {
      eh_etiqueta: { type: 'boolean' },
      codigo: { type: 'string' }, ean: { type: 'string' }, texto_original: { type: 'string' }, tipo: { type: 'string' }, montadora: { type: 'string' },
      veiculos: { type: 'array', items: { type: 'object', properties: { montadora: { type: 'string' }, modelo: { type: 'string' }, ano_ini: { type: ['integer', 'null'] }, ano_fim: { type: ['integer', 'null'] } }, required: ['modelo'] } },
      aplicacoes: { type: 'array', description: 'Lista COMPLETA de aplicações impressa no corpo da etiqueta (abaixo da descrição), um item por carro.',
        items: { type: 'object', properties: { montadora: { type: 'string' }, modelo: { type: 'string' }, ano_ini: { type: ['integer', 'null'] }, ano_fim: { type: ['integer', 'null'] }, texto: { type: 'string' } }, required: ['modelo'] } },
      ano_ini: { type: ['integer', 'null'] }, ano_fim: { type: ['integer', 'null'] }, portas: { type: 'string' }, comprimento_m: { type: ['number', 'null'] },
      perfil: { type: 'string' }, linha: { type: 'string' }, data_embalagem: { type: 'string' }, confianca: { type: 'string', enum: ['alta', 'media', 'baixa'] }, obs: { type: 'string' },
    },
    required: ['eh_etiqueta'],
  },
};
class ErroJSON extends Error {}
const TENTATIVAS_LEITURA = 3;
function extrairJSON(txt) {
  const limpo = String(txt || '').replace(/```(?:json)?/gi, '');
  const m = limpo.match(/\{[\s\S]*\}/);
  if (!m) throw new ErroJSON('IA não devolveu JSON');
  try { return JSON.parse(m[0]); } catch (_) {}
  try { return JSON.parse(m[0].replace(/,\s*([}\]])/g, '$1')); } // vírgula sobrando antes de } ou ]
  catch (err) { throw new ErroJSON('IA devolveu JSON quebrado: ' + err.message); }
}
const REFORCO_JSON = '\n\nATENÇÃO: a resposta anterior veio com JSON inválido. Responda APENAS o objeto JSON, completo e válido, começando em { e terminando em }, sem texto antes ou depois e sem crases.';

// Lê a etiqueta e, se a IA devolver JSON quebrado, tenta de novo sozinha (até TENTATIVAS_LEITURA vezes).
async function lerEtiquetaComRetentativa(b64, mime, aoRepetir) {
  let ultimo;
  for (let t = 1; t <= TENTATIVAS_LEITURA; t++) {
    try { return await lerEtiqueta(b64, mime, t > 1 ? REFORCO_JSON : ''); }
    catch (err) {
      if (!(err instanceof ErroJSON)) throw err;
      ultimo = err;
      console.error(`leitura etiqueta: tentativa ${t} com JSON quebrado`, err.message);
      if (t < TENTATIVAS_LEITURA && aoRepetir) { try { await aoRepetir(t + 1); } catch (_) {} }
    }
  }
  ultimo.message = `${ultimo.message} (após ${TENTATIVAS_LEITURA} tentativas)`;
  throw ultimo;
}

// Usa a chave própria que estiver no app_config (Anthropic, OpenAI ou Gemini); sem nenhuma, usa o AI Gateway do Neon.
async function lerEtiqueta(b64, mime, reforco = '') {
  const modelo = await cfg('ia_modelo');
  const kA = await seg('anthropic_api_key'), kO = await seg('openai_api_key'), kG = await seg('gemini_api_key');
  if (kA || !(kO || kG)) {
    const url = kA ? 'https://api.anthropic.com/v1/messages' : `${AI_URL}/anthropic/v1/messages`;
    const auth = kA ? { 'x-api-key': kA } : { authorization: `Bearer ${AI_TOKEN}` };
    const conteudo = [{ type: 'image', source: { type: 'base64', media_type: mime, data: b64 } }, { type: 'text', text: hoje() + PROMPT + reforco }];
    let r = await fetch(url, {
      method: 'POST',
      headers: { ...auth, 'content-type': 'application/json', 'anthropic-version': '2023-06-01' },
      // A resposta vem pela "ferramenta" com esquema fixo: a API entrega o objeto já montado, sem texto para interpretar
      // (evita o JSON quebrado em etiquetas com lista longa de carros, como as de porta-malas).
      body: JSON.stringify({ model: modelo || MODELO, max_tokens: 3000, tools: [FERRAMENTA_ETIQUETA], tool_choice: { type: 'tool', name: FERRAMENTA_ETIQUETA.name },
        messages: [{ role: 'user', content: conteudo }] }),
    });
    // se o serviço recusar o formato com ferramenta (400), volta ao pedido simples em texto
    if (r.status === 400) r = await fetch(url, { method: 'POST', headers: { ...auth, 'content-type': 'application/json', 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model: modelo || MODELO, max_tokens: 3000, messages: [{ role: 'user', content: conteudo }] }) });
    const j = await r.json();
    if (!r.ok) throw new Error('IA: ' + (j.error?.message || r.status));
    const uso = (j.content || []).find((c) => c.type === 'tool_use');
    if (uso && uso.input && typeof uso.input === 'object') return uso.input;
    return extrairJSON((j.content || []).filter((c) => c.type === 'text').map((c) => c.text).join(''));
  }
  if (kO) {
    const r = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST', headers: { authorization: `Bearer ${kO}`, 'content-type': 'application/json' },
      body: JSON.stringify({ model: modelo || 'gpt-4.1-mini', response_format: { type: 'json_object' }, messages: [{ role: 'user', content: [
        { type: 'text', text: hoje() + PROMPT + reforco }, { type: 'image_url', image_url: { url: `data:${mime};base64,${b64}` } }] }] }),
    });
    const j = await r.json();
    if (!r.ok) throw new Error('IA: ' + (j.error?.message || r.status));
    return extrairJSON(j.choices?.[0]?.message?.content);
  }
  const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${modelo || 'gemini-2.5-flash'}:generateContent`, {
    method: 'POST', headers: { 'x-goog-api-key': kG, 'content-type': 'application/json' },
    body: JSON.stringify({ contents: [{ parts: [{ inline_data: { mime_type: mime, data: b64 } }, { text: hoje() + PROMPT + reforco }] }],
      generationConfig: { responseMimeType: 'application/json' } }),
  });
  const j = await r.json();
  if (!r.ok) throw new Error('IA: ' + (j.error?.message || r.status));
  return extrairJSON((j.candidates?.[0]?.content?.parts || []).map((p) => p.text || '').join(''));
}

// ===== Correção por texto ou áudio (pedido do Tony, 07/12/2026) =====
// Quem conhece a peça manda um áudio (ou texto) dizendo o que serve. O que ele disser vale como verdade, mas SÓ para o que
// ele citar: se falar só da Zafira, corrige só a Zafira; o resto da leitura fica como está.
async function baixarArquivo(file_id) {
  TOKEN = TOKEN || (await seg('telegram_bot_token'));
  const f = await tg('getFile', { file_id });
  if (!f.ok) throw new Error('getFile falhou');
  const r = await fetch(`https://api.telegram.org/file/bot${TOKEN}/${f.result.file_path}`);
  return Buffer.from(await r.arrayBuffer());
}
async function transcreverAudio(buf, mime) {
  const kG = await seg('gemini_api_key'), kO = await seg('openai_api_key');
  if (kG) {
    const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${(await cfg('ia_modelo_audio')) || 'gemini-2.5-flash'}:generateContent`, {
      method: 'POST', headers: { 'x-goog-api-key': kG, 'content-type': 'application/json' },
      body: JSON.stringify({ contents: [{ parts: [{ inline_data: { mime_type: mime, data: buf.toString('base64') } },
        { text: 'Transcreva este áudio em português do Brasil, palavra por palavra, sem comentar. É sobre peças de carro (borrachas), modelos e anos de veículos.' }] }] }),
    });
    const j = await r.json(); if (!r.ok) throw new Error('transcrição: ' + (j.error?.message || r.status));
    return (j.candidates?.[0]?.content?.parts || []).map((x) => x.text || '').join('').trim();
  }
  if (kO) {
    const fd = new FormData();
    fd.append('file', new Blob([buf], { type: mime }), 'audio.ogg'); fd.append('model', 'whisper-1'); fd.append('language', 'pt');
    const r = await fetch('https://api.openai.com/v1/audio/transcriptions', { method: 'POST', headers: { authorization: `Bearer ${kO}` }, body: fd });
    const j = await r.json(); if (!r.ok) throw new Error('transcrição: ' + (j.error?.message || r.status));
    return String(j.text || '').trim();
  }
  return null; // sem serviço de transcrição configurado
}
const FERRAMENTA_CORRECAO = {
  name: 'aplicar_correcao',
  description: 'Converte a correção falada/escrita pelo especialista em alterações na leitura da etiqueta. Inclua SOMENTE o que ele citou.',
  input_schema: { type: 'object', properties: {
    veiculos: { type: 'array', items: { type: 'object', properties: { modelo: { type: 'string' }, montadora: { type: 'string' }, ano_ini: { type: ['integer', 'null'] }, ano_fim: { type: ['integer', 'null'] },
      acao: { type: 'string', enum: ['alterar', 'incluir', 'remover'] } }, required: ['modelo', 'acao'] } },
    campos: { type: 'object', properties: { codigo: { type: 'string' }, linha: { type: 'string' }, portas: { type: 'string' }, comprimento_m: { type: ['number', 'null'] }, perfil: { type: 'string' }, tipo: { type: 'string' } } },
    resumo: { type: 'string', description: 'Uma frase curta dizendo o que foi corrigido.' } }, required: ['veiculos', 'resumo'] },
};
async function interpretarCorrecao(et, fala) {
  const kA = await seg('anthropic_api_key');
  const url = kA ? 'https://api.anthropic.com/v1/messages' : `${AI_URL}/anthropic/v1/messages`;
  const auth = kA ? { 'x-api-key': kA } : { authorization: `Bearer ${AI_TOKEN}` };
  const atual = (et.veiculos || []).map((v) => `${v.modelo} (${v.ano_ini ?? '…'}–${v.ano_fim ?? 'atual'})`).join('; ');
  const prompt = `Etiqueta CenterParts lida: "${et.texto_original || ''}", código ${et.codigo || '?'}, linha ${et.linha || '—'}.
Carros como estão hoje: ${atual || '—'}.
Um especialista em peças corrigiu dizendo: "${fala}".
Regras: o que ele disser é verdade. Altere SOMENTE os carros e campos que ele citou; não mexa no resto. "alterar" muda os anos de um carro que já está na lista,
"incluir" adiciona um carro novo, "remover" tira um carro que ele disse que não serve. Anos com 4 dígitos ("97" = 1997, "2005" = 2005); "em diante" = ano_fim null.`;
  const r = await fetch(url, { method: 'POST', headers: { ...auth, 'content-type': 'application/json', 'anthropic-version': '2023-06-01' },
    body: JSON.stringify({ model: (await cfg('ia_modelo')) || MODELO, max_tokens: 1500, tools: [FERRAMENTA_CORRECAO], tool_choice: { type: 'tool', name: FERRAMENTA_CORRECAO.name },
      messages: [{ role: 'user', content: prompt }] }) });
  const j = await r.json(); if (!r.ok) throw new Error('IA: ' + (j.error?.message || r.status));
  const uso = (j.content || []).find((c) => c.type === 'tool_use');
  if (!uso) throw new Error('IA não devolveu a correção');
  return uso.input;
}
async function aplicarCorrecao(chat, id, fala, origem) {
  const [et] = await q(`select id, codigo, texto_original, linha, veiculos, extracao from etiquetas where id=$1`, [id]);
  if (!et) return enviar(chat, `Não achei a etiqueta #${id}.`);
  const reg = `[${new Date().toISOString().slice(0, 16).replace('T', ' ')} · ${origem}] ${fala}`;
  let c;
  try { c = await interpretarCorrecao(et, fala); }
  catch (err) {
    await q(`update etiquetas set correcao=coalesce(correcao||E'\\n','')||$1, status='corrigida' where id=$2`, [reg, id]);
    return enviar(chat, `Anotei a correção na etiqueta #${id}, mas não consegui aplicar sozinho (${esc(String(err.message).slice(0, 80))}). Ela fica para conferência.`);
  }
  const vs = Array.isArray(et.veiculos) ? et.veiculos.map((v) => ({ ...v })) : [];
  for (const m of c.veiculos || []) {
    const k = chaveModelo(m.modelo), i = vs.findIndex((v) => chaveModelo(v.modelo) === k);
    if (m.acao === 'remover') { if (i >= 0) vs.splice(i, 1); continue; }
    const novo = { ...(i >= 0 ? vs[i] : {}), modelo: m.modelo, ...(m.montadora ? { montadora: m.montadora } : {}), ano_ini: m.ano_ini ?? null, ano_fim: m.ano_fim ?? null,
      regra: 'correção do especialista', revisar: false };
    if (i >= 0) vs[i] = novo; else vs.push(novo);
  }
  const f = c.campos || {};
  const ext = { ...(et.extracao || {}), veiculos: vs, revisar: vs.filter((v) => v.revisar).map((v) => v.modelo), correcoes: [...((et.extracao || {}).correcoes || []), { em: new Date().toISOString(), origem, fala, resumo: c.resumo }] };
  await q(`update etiquetas set veiculos=$1::jsonb, extracao=$2::jsonb, correcao=coalesce(correcao||E'\\n','')||$3, status='corrigida',
      codigo=coalesce(nullif($4,''),codigo), linha=coalesce(nullif($5,''),linha), portas=coalesce(nullif($6,''),portas), perfil=coalesce(nullif($7,''),perfil),
      comprimento_m=coalesce($8::numeric,comprimento_m), tipo=coalesce(nullif($9,''),tipo) where id=$10`,
    [JSON.stringify(vs), JSON.stringify(ext), reg, f.codigo ? String(f.codigo).replace(/\D/g, '') : '', f.linha ? String(f.linha).toUpperCase() : '', f.portas || '', f.perfil || '', f.comprimento_m ?? null, f.tipo || '', id]);
  const lista = vs.map((v) => `• ${v.modelo} (${v.ano_ini ?? '…'}–${v.ano_fim ?? 'atual'})${v.regra === 'correção do especialista' ? ' ✏️' : ''}${v.revisar ? ' ⚠️' : ''}`).join('\n');
  return enviar(chat, `✏️ <b>Etiqueta #${id} corrigida</b>${origem === 'áudio' ? ` (pelo áudio: <i>"${esc(fala.slice(0, 300))}"</i>)` : ''}\n${esc(c.resumo || '')}\n\n<b>Carros agora:</b>\n${esc(lista)}\n\n✏️ = corrigido por você. O resto ficou como estava.`);
}
async function baixarFoto(file_id) {
  const f = await tg('getFile', { file_id });
  if (!f.ok) throw new Error('getFile falhou');
  const r = await fetch(`https://api.telegram.org/file/bot${TOKEN}/${f.result.file_path}`);
  const buf = Buffer.from(await r.arrayBuffer());
  const ext = (f.result.file_path.split('.').pop() || '').toLowerCase();
  const mime = ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : 'image/jpeg';
  return { buf, mime };
}

function resumo(e, cat, dup) {
  const anos = e.ano_ini ? `${e.ano_ini} a ${e.ano_fim ?? 'atual'}` : '—';
  const veic = (e.veiculos || []).map((v) => `\n• ${v.revisar ? '⚠️ ' : ''}${v.modelo}${v.ano_ini || v.ano_fim ? ` (${v.ano_ini ?? '…'}–${v.ano_fim ?? 'atual'})` : ''}${v.regra ? ` — <i>${v.regra}</i>` : ''}`).join('');
  let t = `<b>Etiqueta lida</b> (confiança: ${esc(e.confianca)})\n\n` +
    `<b>Código:</b> ${esc(e.codigo)}\n<b>EAN:</b> ${esc(e.ean)}\n<b>Texto:</b> ${esc(e.texto_original)}\n\n` +
    `<b>Tipo:</b> ${esc(e.tipo)}\n<b>Montadora:</b> ${esc(e.montadora)}\n<b>Veículos:</b> ${esc(veic)}\n<b>Anos:</b> ${anos}\n` +
    `<b>Portas:</b> ${esc(e.portas)}\n<b>Comprimento:</b> ${e.comprimento_m ? String(e.comprimento_m).replace('.', ',') + ' m' : '—'}\n` +
    `<b>Perfil:</b> ${esc(e.perfil)}\n<b>Linha:</b> ${esc(e.linha)}\n<b>Embalagem:</b> ${esc(e.data_embalagem)}`;
  const apl = Array.isArray(e.aplicacoes) ? e.aplicacoes : [];
  if (apl.length) t += `\n\n<b>Aplicações na etiqueta (${apl.length}):</b>\n` + apl.map((a) => `• ${esc([a.montadora, a.modelo].filter(Boolean).join(' '))}${a.ano_ini || a.ano_fim ? ` (${a.ano_ini ?? '…'}–${a.ano_fim ?? 'atual'})` : ''}`).join('\n');
  if (Array.isArray(e.revisar) && e.revisar.length) t += `\n\n⚠️ <b>Revisar (não sobe sem conferir):</b> ${esc(e.revisar.join(', '))}`;
  if (e.obs) t += `\n<i>${esc(e.obs)}</i>`;
  t += cat ? `\n\n✅ Código conhecido: já temos ${cat.qtd_anuncios} anúncio(s) dessa peça.` : `\n\n🆕 Código ainda sem anúncio nosso.`;
  if (dup) t += `\n⚠️ Esse código já foi enviado antes (registro #${dup}).`;
  return t + `\n\nEstá certo?`;
}

async function tratarFoto(msg, usuario) {
  const chat = msg.chat.id;
  const file_id = msg.photo ? msg.photo[msg.photo.length - 1].file_id : msg.document.file_id;
  await tg('sendChatAction', { chat_id: chat, action: 'typing' });
  const { buf, mime } = await baixarFoto(file_id);
  let e;
  const aoRepetir = (t) => enviar(chat, `⚠️ A leitura dessa etiqueta veio com erro. Estou tentando de novo sozinho (tentativa ${t} de ${TENTATIVAS_LEITURA})…`, { reply_to_message_id: msg.message_id });
  try { e = await lerEtiquetaComRetentativa(buf.toString('base64'), mime, aoRepetir); }
  catch (err) {
    const [r] = await q(`insert into etiquetas(chat_id,enviado_por,telegram_file_id,foto,status,extracao,msg_id) values($1,$2,$3,decode($4,'base64'),'erro',$5,$6) returning id`,
      [chat, usuario, file_id, buf.toString('base64'), JSON.stringify({ erro: String(err.message), avisado: true }), msg.message_id]);
    const txt = err instanceof ErroJSON
      ? `❌ Não consegui ler essa etiqueta depois de ${TENTATIVAS_LEITURA} tentativas. Guardei a foto (#${r.id}) e ela entra na próxima releitura automática. Se puder, mande outra foto, de frente e bem nítida.`
      : `📥 Foto recebida e guardada (#${r.id}). A leitura automática vai ser feita em seguida e eu te mostro o resultado aqui.`;
    return enviar(chat, txt, { reply_to_message_id: msg.message_id });
  }
  return responderLeitura(chat, usuario, file_id, buf, e, msg.message_id, null);
}

const cap = (x) => (x ? String(x).trim().toLowerCase().replace(/^./, (c) => c.toUpperCase()) : x);
function normalizar(e) {
  e.tipo = cap(e.tipo); e.perfil = cap(e.perfil); e.montadora = cap(e.montadora);
  e.linha = e.linha ? String(e.linha).trim().toUpperCase() : e.linha;
  e.portas = e.portas ? String(e.portas).toUpperCase().replace(/\s|P$/g, '') : e.portas;
  e.codigo = e.codigo ? String(e.codigo).replace(/\D/g, '') : e.codigo;
  e.ean = e.ean ? String(e.ean).replace(/\D/g, '') : e.ean;
  (e.veiculos || []).forEach((v) => { v.modelo = v.modelo ? String(v.modelo).trim().replace(/\b\w/g, (c) => c.toUpperCase()) : v.modelo; });
  return e;
}

// Regra dos anos (combinada em 07/12/2026): o ano escrito na descrição vale para o grupo de carros do nome, mas só para os carros
// fabricados nesse período (FIPE, tabela fipe_modelos, com 1 ano de tolerância). Carro que não era fabricado nesse período não herda
// o ano: vale o ano que a lista de aplicações da etiqueta traz para ele. Sem isso, o carro vai para "revisar" (não sobe).
const chaveModelo = (m) => String(m || '').trim().split(/[\s/]+/)[0].toUpperCase().replace(/^S-?10$/, 'S10').replace(/^D-?20$/, 'D-20');
async function aplicarRegraAnos(e) {
  const vs = Array.isArray(e.veiculos) ? e.veiculos : [];
  if (!vs.length) return e;
  const fipe = {}; for (const r of await q('select modelo, ano_ini, ano_fim from fipe_modelos')) fipe[r.modelo] = r;
  const apl = Array.isArray(e.aplicacoes) ? e.aplicacoes : [];
  const daEtiqueta = (m) => apl.find((a) => chaveModelo(a.modelo) === chaveModelo(m) || String(a.modelo || '').toUpperCase().split(/[\s/]+/).includes(chaveModelo(m)));
  for (const v of vs) {
    const f = fipe[chaveModelo(v.modelo)];
    const ini = v.ano_ini ?? e.ano_ini ?? null, fim = v.ano_fim ?? e.ano_fim ?? null;
    if (!f) { v.regra = 'modelo não encontrado na FIPE: conferir'; v.revisar = true; continue; }
    const fIni = f.ano_ini <= 1985 ? -Infinity : f.ano_ini; // a FIPE não tem anos antes de 1985
    const dentro = ini == null && fim == null ? true : (ini ?? -Infinity) <= f.ano_fim + 1 && (fim ?? Infinity) >= fIni - 1;
    if (dentro) {
      v.ano_ini = ini == null ? (fIni === -Infinity ? null : f.ano_ini) : (fIni === -Infinity ? ini : Math.max(ini, f.ano_ini));
      v.ano_fim = fim == null ? f.ano_fim : Math.min(fim, f.ano_fim);
      v.regra = ini == null && fim == null ? 'sem ano no nome: anos da FIPE' : 'ano do nome, dentro da fabricação (FIPE)';
      continue;
    }
    const a = daEtiqueta(v.modelo);
    const periodo = `${ini ?? '…'}–${fim ?? 'atual'}`;
    if (a) {
      v.ano_ini = a.ano_ini ?? f.ano_ini; v.ano_fim = a.ano_fim ?? f.ano_fim;
      v.regra = `não era fabricado em ${periodo}: vale o ano da etiqueta${a.ano_ini == null && a.ano_fim == null ? ' (todos = anos da FIPE)' : ''}`;
    } else {
      v.ano_ini = null; v.ano_fim = null; v.revisar = true;
      v.regra = `não era fabricado em ${periodo} e a etiqueta não traz ano para ele: revisar`;
    }
  }
  e.revisar = vs.filter((v) => v.revisar).map((v) => v.modelo);
  return e;
}
async function responderLeitura(chat, usuario, file_id, buf, e, msgId, idExistente) {
  normalizar(e);
  if (!e.eh_etiqueta) return enviar(chat, 'Essa foto não parece uma etiqueta CenterParts. Manda a foto da etiqueta, de frente e bem nítida.');
  try { await aplicarRegraAnos(e); } catch (err) { console.error('regra dos anos', err.message); }
  const cat = e.codigo ? (await q('select * from catalogo_anunciado where codigo=$1', [e.codigo]))[0] : null;
  const dup = e.codigo ? (await q(`select min(id) id from etiquetas where codigo=$1 and status in ('lida','confirmada')`, [e.codigo]))[0]?.id : null;
  const vals = [e.codigo, e.ean, e.texto_original, e.tipo, e.montadora, JSON.stringify(e.veiculos || []), e.ano_ini, e.ano_fim, e.portas, e.comprimento_m,
    e.perfil, e.linha, /^\d{4}-\d{2}-\d{2}$/.test(e.data_embalagem || '') ? e.data_embalagem : null, e.confianca, JSON.stringify(e), dup, JSON.stringify(Array.isArray(e.aplicacoes) ? e.aplicacoes : [])];
  let row;
  if (idExistente) {
    [row] = await q(`update etiquetas set codigo=$1,ean=$2,texto_original=$3,tipo=$4,montadora=$5,veiculos=$6::jsonb,ano_ini=$7::int,ano_fim=$8::int,portas=$9,
      comprimento_m=$10::numeric,perfil=$11,linha=$12,data_embalagem=$13::date,confianca=$14,extracao=$15::jsonb,duplicada_de=$16::bigint,aplicacoes=$17::jsonb,status='lida' where id=$18 returning id`,
      [...vals, idExistente]);
  } else {
    [row] = await q(`insert into etiquetas(codigo,ean,texto_original,tipo,montadora,veiculos,ano_ini,ano_fim,portas,comprimento_m,perfil,linha,data_embalagem,confianca,extracao,duplicada_de,aplicacoes,
      chat_id,enviado_por,telegram_file_id,foto,msg_id)
      values($1,$2,$3,$4,$5,$6::jsonb,$7::int,$8::int,$9,$10::numeric,$11,$12,$13::date,$14,$15::jsonb,$16::bigint,$17::jsonb,$18,$19,$20,decode($21,'base64'),$22::bigint) returning id`,
      [...vals, chat, usuario, file_id, buf.toString('base64'), msgId]);
  }
  const extra = { reply_markup: { inline_keyboard: [[
    { text: '✅ Certo', callback_data: `ok:${row.id}` }, { text: '✏️ Corrigir', callback_data: `fix:${row.id}` }]] } };
  if (msgId) extra.reply_to_message_id = msgId;
  return enviar(chat, resumo(e, cat, dup).replace('<b>Etiqueta lida</b>', `<b>Etiqueta #${row.id} lida</b>`), extra);
}

async function reprocessar() {
  const pend = await q(`select id, chat_id, enviado_por, telegram_file_id, msg_id, extracao, translate(encode(foto,'base64'), E'\n', '') b64 from etiquetas where status='erro' order by id limit 20`);
  let ok = 0;
  for (const p of pend) {
    try {
      const e = await lerEtiquetaComRetentativa(p.b64, 'image/jpeg');
      if (!e.eh_etiqueta) { await q(`update etiquetas set status='nao_etiqueta' where id=$1`, [p.id]); continue; }
      await responderLeitura(p.chat_id, p.enviado_por, p.telegram_file_id, Buffer.from(p.b64, 'base64'), e, p.msg_id, p.id); ok++;
    } catch (err) {
      const jaAvisado = !!p.extracao?.avisado;
      if (!jaAvisado && p.chat_id) {
        try { await enviar(p.chat_id, `❌ Ainda não consegui ler a etiqueta #${p.id}. Se puder, mande outra foto, de frente e bem nítida.`, p.msg_id ? { reply_to_message_id: p.msg_id } : {}); } catch (_) {}
      }
      await q(`update etiquetas set extracao=$1 where id=$2`, [JSON.stringify({ erro: String(err.message), avisado: jaAvisado || !!p.chat_id }), p.id]);
    }
  }
  return { pendentes: pend.length, lidas: ok };
}


// ===== Perguntas do ML pelo Telegram (avisos enviados pelo worker; aqui só os botões) =====
async function iaTexto(prompt) {
  const kA = await seg('anthropic_api_key'), kO = await seg('openai_api_key'), kG = await seg('gemini_api_key');
  if (kA || !(kO || kG)) {
    const r = await fetch(kA ? 'https://api.anthropic.com/v1/messages' : `${AI_URL}/anthropic/v1/messages`, { method: 'POST',
      headers: { ...(kA ? { 'x-api-key': kA } : { authorization: `Bearer ${AI_TOKEN}` }), 'content-type': 'application/json', 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model: (await cfg('ia_modelo_texto')) || 'claude-haiku-5-5', max_tokens: 600, messages: [{ role: 'user', content: prompt }] }) });
    const j = await r.json(); if (!r.ok) throw new Error(j.error?.message || r.status);
    return (j.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('');
  }
  if (kO) {
    const r = await fetch('https://api.openai.com/v1/chat/completions', { method: 'POST', headers: { authorization: `Bearer ${kO}`, 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'gpt-4.1-mini', messages: [{ role: 'user', content: prompt }] }) });
    const j = await r.json(); if (!r.ok) throw new Error(j.error?.message || r.status); return j.choices?.[0]?.message?.content || '';
  }
  const r = await fetch('https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent', { method: 'POST', headers: { 'x-goog-api-key': kG, 'content-type': 'application/json' },
    body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }] }) });
  const j = await r.json(); if (!r.ok) throw new Error(j.error?.message || r.status); return (j.candidates?.[0]?.content?.parts || []).map((x) => x.text || '').join('');
}
// ---------- avisos: cada pessoa liga e desliga os assuntos ----------
// Mesmos assuntos de ASSUNTO_DO_AVISO em mlauth/index.mjs, que é quem envia.
const ASSUNTOS = { vendas: 'Vendas', perguntas: 'Perguntas', reclamacoes: 'Reclamações e devoluções', financeiro: 'Financeiro (contas a pagar)', anuncios: 'Anúncios e margem',
  estoque: 'Estoque mínimo', resumo: 'Resumo do dia', sistema: 'Erros do sistema' };
async function telaAvisos(chat) {
  const [b] = await q(`select to_jsonb(b.avisos_off) avisos_off, (select string_agg(l.apelido, ', ' order by l.apelido) from lojas l where (b.usuario_id is null and l.ml_user_id=b.ml_user_id)
      or exists (select 1 from acessos a where a.usuario_id=b.usuario_id and a.ml_user_id=l.ml_user_id and a.papel in ('dono','socio','gerente'))) lojas from bot_usuarios b where b.chat_id=$1`, [chat]);
  const off = (b && b.avisos_off) || [];
  return { text: `🔔 <b>Seus avisos</b>\nLojas: ${esc((b && b.lojas) || 'nenhuma ligada a você ainda')}\n\nToque para ligar ou desligar. Vale só para você e para todas as suas lojas.`, parse_mode: 'HTML',
    reply_markup: { inline_keyboard: Object.entries(ASSUNTOS).map(([k, t]) => [{ text: `${off.includes(k) ? '🔕' : '✅'} ${t}`, callback_data: 'av:' + k }]) } };
}
// pergunta de uma loja a que esta conversa tem acesso (ninguém mexe em pergunta de outra loja)
async function perguntaDoChat(chat, id) {
  // com usuário do portal ligado à conversa, vale o papel dele naquela loja; sem usuário, a loja e o papel da própria conversa
  const [g] = await q(`select g.*, i.titulo, i.preco, i.estoque, i.dados, l.dono_id, l.apelido, l.escrita_ativa, coalesce(a.papel, b.papel) papel from ml_perguntas g join bot_usuarios b on b.chat_id=$1 and b.ativo
      left join acessos a on a.usuario_id=b.usuario_id and a.ml_user_id=g.ml_user_id
      join lojas l on l.ml_user_id=g.ml_user_id left join ml_itens i on i.id=g.item_id
      where g.id=$2::bigint and (a.papel in ('dono','socio','gerente') or (b.usuario_id is null and b.ml_user_id=g.ml_user_id))`, [chat, id]);
  return g;
}
async function responderPergunta(chat, g, texto) {
  if (!['admin', 'dono', 'socio', 'gerente'].includes(g.papel)) return enviar(chat, 'Seu acesso no bot não permite responder perguntas.');
  if (g.status !== 'UNANSWERED') return enviar(chat, `A pergunta #${g.id} já foi respondida.`);
  if (!g.escrita_ativa) return enviar(chat, `A loja ${esc(g.apelido)} está com o envio ao Mercado Livre desligado no portal. Responda a pergunta #${g.id} direto no Mercado Livre.`);
  texto = String(texto || '').trim().slice(0, 2000);
  if (texto.length < 2) return enviar(chat, 'Resposta vazia.');
  const [j] = await q(`insert into ml_jobs(tipo, referencia, metodo, caminho, corpo, status, ml_user_id) values('responder',$1,'POST','/answers',$2::jsonb,'pendente',$3) returning id`,
    [String(g.id), JSON.stringify({ question_id: Number(g.id), text: texto }), g.ml_user_id]);
  const trava = (await cfg('fila_escrita_ativa')) === 'sim';
  return enviar(chat, `Resposta da pergunta #${g.id} na fila (item ${j.id}).${trava ? ' Vai ao Mercado Livre em até 1 minuto.' : '\n⚠️ A trava de escrita está desligada: só vai ao ML quando for liberada no Admin do portal.'}`);
}
async function sugerirPergunta(chat, g) {
  const modelos = await q(`select titulo, texto from respostas_modelo where dono_id=$1 and ativo order by id limit 30`, [g.dono_id]);
  const attrs = ((g.dados && g.dados.attributes) || []).filter((a) => a.v).slice(0, 40).map((a) => a.id + ': ' + a.v).join('; ');
  const loja = /^PECAEPRONTO/i.test(g.apelido || '') ? 'Peça & Pronto' : g.apelido || 'da loja';
  const prompt = `Você responde perguntas de compradores no Mercado Livre para a loja ${loja} (autopeças).
Regras: português do Brasil, cordial e curto (até 350 caracteres), sem e-mail, telefone, link ou pedido para comprar fora do ML. Não invente: se a informação não estiver no anúncio, diga que vai confirmar ou peça o ano/modelo/versão do carro. Termine com "Equipe ${loja}".
Anúncio: ${g.titulo || g.item_id}. Preço: R$ ${g.preco ?? '?'}. Estoque: ${g.estoque ?? '?'}. Ficha técnica: ${attrs || '—'}.
${modelos.length ? 'Respostas-modelo da loja (use quando servirem):\n' + modelos.map((m) => '- ' + m.titulo + ': ' + m.texto).join('\n') : ''}
Pergunta do comprador: "${String(g.texto || '').slice(0, 1000)}"
Responda só com o texto da resposta.`;
  let txt;
  try { txt = String(await iaTexto(prompt)).trim().slice(0, 2000); } catch (e) { return enviar(chat, 'A IA não respondeu agora. Tente de novo ou use ✍️ Responder.'); }
  await q(`update ml_perguntas set sugestao=$1, sugestao_em=now() where id=$2`, [txt, g.id]);
  return enviar(chat, `🤖 Sugestão para a pergunta #${g.id}:\n\n${esc(txt)}`, { reply_markup: { inline_keyboard: [[{ text: '✅ Enviar esta', callback_data: 'penv:' + g.id }, { text: '✍️ Editar', callback_data: 'presp:' + g.id }]] } });
}

async function tratarUpdate(u) {
  if (u.callback_query) {
    const cq = u.callback_query, chat = cq.message.chat.id;
    const autorizado = (await q('select 1 from bot_usuarios where chat_id=$1 and ativo', [chat])).length;
    if (!autorizado) return tg('answerCallbackQuery', { callback_query_id: cq.id });
    const [acao, id] = cq.data.split(':');
    if (acao === 'av') {
      if (!ASSUNTOS[id]) return tg('answerCallbackQuery', { callback_query_id: cq.id });
      const [r] = await q(`update bot_usuarios set avisos_off = case when $2::text = any(avisos_off) then array_remove(avisos_off, $2::text) else array_append(avisos_off, $2::text) end
          where chat_id=$1 returning $2::text = any(avisos_off) desligado`, [chat, id]);
      await tg('answerCallbackQuery', { callback_query_id: cq.id, text: `${ASSUNTOS[id]}: ${r && r.desligado ? 'desligado 🔕' : 'ligado ✅'}` });
      return tg('editMessageText', { chat_id: chat, message_id: cq.message.message_id, ...(await telaAvisos(chat)) });
    }
    if (acao === 'ok') {
      await q(`update etiquetas set status='confirmada' where id=$1 and chat_id=$2`, [id, chat]);
      await tg('editMessageReplyMarkup', { chat_id: chat, message_id: cq.message.message_id, reply_markup: { inline_keyboard: [] } });
      await tg('answerCallbackQuery', { callback_query_id: cq.id, text: 'Gravado ✅' });
      return enviar(chat, `Etiqueta #${id} confirmada e gravada. Pode mandar a próxima.`);
    }
    if (acao === 'fix') {
      await q(`update etiquetas set status='corrigir' where id=$1 and chat_id=$2`, [id, chat]);
      await tg('answerCallbackQuery', { callback_query_id: cq.id });
      return enviar(chat, `Corrigir a etiqueta #${id}: responda a esta mensagem com um <b>áudio</b> 🎤 ou um texto dizendo o que serve (ex.: "a Zafira é de 2001 a 2012", "não serve na Spin", "linha MAX"). Só o que você citar é corrigido; o resto fica como está.`,
        { reply_markup: { force_reply: true } });
    }
    if (['psug', 'presp', 'pign', 'penv'].includes(acao)) {
      const g = await perguntaDoChat(chat, id);
      await tg('answerCallbackQuery', { callback_query_id: cq.id, text: g ? '' : 'Pergunta não encontrada' });
      if (!g) return;
      if (acao === 'pign') return tg('editMessageReplyMarkup', { chat_id: chat, message_id: cq.message.message_id, reply_markup: { inline_keyboard: [] } });
      if (acao === 'psug') return sugerirPergunta(chat, g);
      if (acao === 'penv') { await tg('editMessageReplyMarkup', { chat_id: chat, message_id: cq.message.message_id, reply_markup: { inline_keyboard: [] } }); return responderPergunta(chat, g, g.sugestao); }
      return enviar(chat, `Escreva a resposta da pergunta #${g.id} respondendo a esta mensagem.\n\n“${esc(g.texto)}”`, { reply_markup: { force_reply: true } });
    }
    return;
  }
  const msg = u.message || u.edited_message;
  if (!msg) return;
  const chat = msg.chat.id;
  const usuario = [msg.from?.first_name, msg.from?.last_name].filter(Boolean).join(' ') || String(chat);
  const texto = (msg.text || '').trim();
  const autorizado = (await q('select 1 from bot_usuarios where chat_id=$1 and ativo', [chat])).length;

  if (!autorizado) {
    const m = texto.match(/^\/start\s+(\S+)/);
    if (m && m[1].toUpperCase() === (await cfg('bot_convite'))) {
      await q(`insert into bot_usuarios(chat_id,nome,usuario) values($1,$2,$3) on conflict (chat_id) do update set ativo=true`, [chat, usuario, msg.from?.username]);
      return enviar(chat, `Olá, ${esc(usuario)}! Acesso liberado.\n\nÉ só mandar a <b>foto de cada etiqueta</b>, de frente e nítida (uma foto por etiqueta). Eu leio, mostro o que entendi e você confirma.\n\n/resumo mostra quantas já foram gravadas.\n/reprocessar lê de novo as fotos que deram erro.`);
    }
    return enviar(chat, 'Este é o bot interno da Peça & Pronto. Para usar, mande /start seguido do código de convite.');
  }

  if (msg.photo || (msg.document && /^image\//.test(msg.document.mime_type || ''))) return tratarFoto(msg, usuario);

  if (msg.reply_to_message && /pergunta #(\d+)/.test(msg.reply_to_message.text || '') && texto) {
    const g = await perguntaDoChat(chat, msg.reply_to_message.text.match(/pergunta #(\d+)/)[1]);
    if (!g) return enviar(chat, 'Pergunta não encontrada.');
    return responderPergunta(chat, g, texto);
  }
  // correção em resposta à etiqueta: texto ou áudio (voz do Telegram ou arquivo de áudio)
  const refEt = msg.reply_to_message && /etiqueta #(\d+)/i.exec(msg.reply_to_message.text || msg.reply_to_message.caption || '');
  if (refEt && (msg.voice || msg.audio)) {
    const id = refEt[1], arq = msg.voice || msg.audio;
    let fala;
    try { fala = await transcreverAudio(await baixarArquivo(arq.file_id), arq.mime_type || 'audio/ogg'); }
    catch (err) { return enviar(chat, `Não consegui ouvir o áudio agora (${esc(String(err.message).slice(0, 80))}). Pode escrever a correção?`); }
    if (fala === null) return enviar(chat, 'Ainda não consigo ouvir áudio: falta ligar o serviço de transcrição. Por enquanto, escreva a correção respondendo à etiqueta.');
    if (!fala) return enviar(chat, 'Não entendi nada no áudio. Pode mandar de novo ou escrever?');
    return aplicarCorrecao(chat, id, fala, 'áudio');
  }
  if (refEt && texto) return aplicarCorrecao(chat, refEt[1], texto, 'texto');
  if (/^\/avisos\b/.test(texto)) return tg('sendMessage', { chat_id: chat, ...(await telaAvisos(chat)) });
  if (texto.startsWith('/reprocessar')) {
    // liberado para qualquer usuário ativo do bot (pedido do Tony, 07/12/2026)
    const ok = (await q(`select 1 from bot_usuarios where chat_id=$1 and ativo`, [chat])).length;
    if (!ok) return enviar(chat, 'Para usar esse comando, entre no bot com /start e o código de convite.');
    const r = await reprocessar();
    return enviar(chat, `Reprocessadas: ${r.lidas} de ${r.pendentes} fotos pendentes.`);
  }
  if (texto.startsWith('/resumo')) {
    const [r] = await q(`select count(*) filter (where status in ('confirmada','corrigida')) ok, count(*) filter (where status='lida') pend,
      count(*) filter (where status in ('corrigir','erro')) prob, count(distinct codigo) filter (where status in ('confirmada','corrigida')) codigos from etiquetas`);
    return enviar(chat, `<b>Resumo das etiquetas</b>\nGravadas: ${r.ok} (${r.codigos} códigos diferentes)\nAguardando confirmação: ${r.pend}\nCom problema: ${r.prob}`);
  }
  return enviar(chat, 'Manda a foto da etiqueta 📷 (ou /resumo, ou /reprocessar para ler de novo as que deram erro). Para escolher os avisos que você recebe: /avisos');
}

// Quem põe chamada na fila do Mercado Livre acorda o motor da fila (função mlauth) logo depois de responder.
// O endereço sai do próprio endereço desta função (mesmo branch, outro slug); a chave é a de admin, só em variável.
async function acordarFila(req) {
  try {
    const host = new URL(req.url).host;
    if (!host.includes('-central.compute.')) return;
    const chave = await seg('admin_key');
    if (!chave) return;
    const r = await fetch(`https://${host.replace('-central.compute.', '-mlauth.compute.')}/worker`, { headers: { 'x-admin-key': chave } });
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
    if (url.pathname === '/setup') {
      const secret = await seg('telegram_webhook_secret');
      const r = await tg('setWebhook', { url: `${url.origin}/tg`, secret_token: secret, allowed_updates: ['message', 'edited_message', 'callback_query'] });
      const me = await tg('getMe', {});
      return Response.json({ webhook: r.ok, descricao: r.description, bot: me.result?.username });
    }
    if (url.pathname === '/tg' && req.method === 'POST') {
      if (req.headers.get('x-telegram-bot-api-secret-token') !== (await seg('telegram_webhook_secret'))) return new Response('no', { status: 401 });
      const u = await req.json();
      const novo = await q('insert into bot_updates(update_id) values($1) on conflict do nothing returning update_id', [u.update_id]);
      if (!novo.length) return new Response('ok');
      try { await tratarUpdate(u); } catch (e) { console.error(e); }
      return new Response('ok');
    }
    return Response.json({ ok: true, servico: 'Peça & Pronto Central' });
  },
};

export default {
  async fetch(req) {
    try { return await servico.fetch(req); } finally { await depoisDaResposta(req); }
  },
};
