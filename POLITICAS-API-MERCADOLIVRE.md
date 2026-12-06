# Políticas do Mercado Livre para chamadas de API — consultar ANTES de qualquer chamada

**Premissa do portal (definida pelo Tony em 06/12/2026):** nas consultas e chamadas do aplicativo à API do Mercado Livre, a **segurança das contas vem em primeiro lugar** e tudo segue as políticas do Mercado Livre. Decisões de gestão dos anúncios (cadastro, formato, nome, duplicidade) são do Tony e não entram nesta premissa.

Regra de trabalho: antes de criar ou mudar qualquer chamada à API, reler este documento e a página oficial do recurso. Se houver dúvida, não chamar e perguntar.

Fontes oficiais lidas em 06/12/2026 (developers.mercadolivre.com.br/pt-br/…):
bloqueio-de-aplicacoes (15/04/2026), seguranca-de-aplicacoes (23/06/2026), desenvolvimento-seguro (30/12/2025), boas-praticas-para-usar-a-plataforma (30/12/2025), validacoes-e-requisitos-de-seguranca (29/12/2025), praticas-de-cybersecurity (29/12/2025), permissoes-funcionais (21/11/2025), gerenciar-ips-de-um-aplicativo (30/12/2025), erro-403 (02/04/2025), consideracoes-de-design (09/09/2026), FAQ "Rate limit / Erro 429" (05/05/2026), gerenciamento-de-vendas, itens-e-buscas, produto-receba-notificacoes, desenvolvimento-in-house, developer-partner-program.

---

## 1. O que bloqueia o aplicativo (e para TODAS as lojas ligadas a ele)

Um aplicativo bloqueado não opera nenhuma API do Mercado Livre nem do Mercado Pago, e todas as lojas que usam o portal param juntas. As lojas passam a receber `401 unauthorized_scopes`.

| Motivo | O que significa | Como o portal evita |
|---|---|---|
| `NOT_COMPLY_KYC` | dados da conta dona do app incompletos ou divergentes | manter "Meus dados" da conta PECAEPRONTOOFICIAL corretos e validados |
| `NOT_COMPLY_T&C_RULES` | infração aos Termos e Condições | seguir as boas práticas da seção 6 |
| `EXCESSIVE_API_CALL` | volume excessivo de chamadas **ou uso incorreto de access token**; excesso de erros 400 não previstos também conta | fila com ritmo controlado, backoff no 429, parar ao repetir erro 4xx, token certo de cada loja |
| `INTEGRATORS_DATA_INFRACTION` | "tráfego de dados": **usar apenas leitura, sem consumir APIs que gerem valor** | não fazer leitura em massa sem finalidade; buscar só o que uma tela/análise usa; o portal deve evoluir para usos que geram valor (responder perguntas, nota fiscal, estoque, anúncios) |

## 2. Limite de chamadas (rate limit) e erro 429

- O limite é aplicado principalmente **por aplicativo (Client ID) e por endpoint** — soma das chamadas de todas as lojas.
- No 429: **backoff exponencial com jitter**, reduzir concorrência, distribuir as chamadas no tempo, evitar picos e retries em massa.
- Respeitar o limite de cada endpoint (ex.: alguns não aceitam multiget; visitas é 1 por consulta).
- **Não misturar** `scroll_id` com `offset/limit`. Scroll expira: consumir as páginas continuamente.
- Mais de 1000 itens/perguntas: `search_type=scan` sem offset.
- Pedido de aumento de cota só com evidência de uso legítimo.
- No portal: toda chamada passa pela fila (`ml_jobs`), lote por minuto configurável no Admin, uma chamada por vez com pausa, e o 429 devolve os jobs à fila com espera crescente.

## 3. Token e autorização (OAuth)

- `/oauth/token` com parâmetros **no corpo**, nunca na URL.
- Enviar o access token **em toda chamada**, inclusive recursos públicos, e sempre o **token do dono da informação** (nunca o token de uma loja para consultar outra).
- Usar `state` aleatório e de uso único no login do ML e conferi-lo no retorno (o portal faz: 10 minutos, uso único).
- `redirect_uri` exatamente igual à cadastrada no app.
- Tokens guardados criptografados; segredos só em variáveis de ambiente, nunca no código nem no GitHub. Segredo vazado é trocado na hora.

## 4. Dados pessoais (comprador e vendedor)

Princípios oficiais: **minimização** (guardar só o estritamente necessário), **limitação de uso** (só para a finalidade declarada), **retenção limitada** (apagar quando não precisar mais), **segurança**.

- São dados sensíveis (PII): e-mail, telefone, **endereço de envio**, documento (CPF/CNPJ de pessoa), nome do comprador.
- PII deve ser **criptografada no banco**, **mascarada nos logs** (melhor: só IDs) e com **acesso restrito** por nível.
- Ter **registro de quem acessou** dado sensível e o que fez.
- Ter **política de retenção** e conseguir **apagar** os dados se o usuário pedir.
- No portal: vendas guardam só o ID do comprador; endereço/documento só quando a nota fiscal ou o envio precisarem, criptografados; nada de PII em `console.log` nem na fila.

## 5. Notificações (webhooks)

- Responder **HTTP 200 rapidamente** (o portal responde em até 300 ms e grava em paralelo).
- **Validar a origem**: só aceitar notificação do nosso `application_id` e de loja cadastrada e conectada; conferir o `resource` antes de consultar.
- Tópicos úteis: `orders_v2` (vendas, recomendado), `items`, `questions`, `shipments`.
- A notificação só avisa; os dados são buscados depois pela fila, com o token da loja.

## 6. Boas práticas que geram moderação/suspensão das contas das lojas

- **Não enviar mensagens automáticas** (templates, "recebemos sua compra", status de envio). Mensagem só pelos "motivos para comunicar".
- **Não alterar o template das etiquetas** do Mercado Livre.
- **Não clonar** anúncios nem imagens.
- Itens de catálogo publicados em catálogo; **autopeças sempre com compatibilidades** e exceções informadas.
- **Não fazer web crawling** do site; sempre usar a API.
- Ações em massa nas contas têm grande impacto: fazer aos poucos, com auditoria e possibilidade de desfazer (o portal tem trava de escrita desligada por padrão).

## 7. Permissões funcionais (escopos do app)

- Somente leitura = GET; leitura e escrita = PUT/POST/DELETE.
- Permissões: Usuários (padrão), Publicação e sincronização, Comunicação pré e pós-venda, Publicidade, Métricas do negócio, Vendas e envios, Promoções/cupons/descontos, Faturamento.
- Falta de permissão retorna `403 PA_UNAUTHORIZED_RESULT_FROM_POLICIES`. Ligar só as permissões que o portal realmente usa.

## 8. Erro 403 — checar antes de insistir

Causas: app bloqueado/desabilitado, permissão insuficiente, usuário inativo/suspenso, IP fora da lista, escopo desligado, **token que não é do dono da informação**, usuário sem validação de dados. **Não repetir** a chamada em loop; parar e investigar.

## 9. Segurança do próprio portal (requisitos do guia oficial)

- Toda funcionalidade autenticada; **autorização no servidor** (o menu é só visual).
- **Validação de dados no servidor**, com lista do que é permitido (allow list); consultas ao banco parametrizadas.
- Logs que respondam "quem fez o quê, quando e com que resultado", **sem PII**.
- Proteção contra automação em ações que alteram (POST/PUT/DELETE).
- Criptografia adequada: AES-GCM-256 (confidencialidade), HMAC-SHA256 (integridade). Dependências atualizadas.

## 10. Limites úteis dos recursos

- **Pedidos (`/orders/search`)**: guardados por até **12 meses**; como vendedor, os cancelados são filtrados. Filtros por `order.date_created.from/to`, `order.date_last_updated.from/to`, `order.status`.
- **Itens**: `/users/{id}/items/search` (scan acima de 1000); detalhes em lote por `/items?ids=` com `attributes=` para reduzir a resposta.
- Usar `attributes=` para pedir só os campos necessários.

## 11. Checklist antes de cada nova chamada

1. A chamada é necessária para uma tela ou ação que gera valor? (evitar leitura sem finalidade)
2. Usa o token da loja dona da informação?
3. Passa pela fila, com ritmo e backoff no 429?
4. Pede só os campos necessários (`attributes`) e o menor período possível?
5. Guarda só o necessário? PII criptografada e fora dos logs?
6. Trata 4xx sem repetir em loop?
7. Se escreve (PUT/POST/DELETE): passa pela trava de escrita, tem auditoria e "antes" para desfazer?
