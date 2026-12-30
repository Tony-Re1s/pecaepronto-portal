# Políticas do Mercado Livre para chamadas de API — consultar ANTES de qualquer chamada

**Premissa do portal (definida pelo Tony em 06/12/2026):** nas consultas e chamadas do aplicativo à API do Mercado Livre, a **segurança das contas vem em primeiro lugar** e tudo segue as políticas do Mercado Livre. Decisões de gestão dos anúncios (cadastro, formato, nome, duplicidade) são do Tony e não entram nesta premissa.

Regra de trabalho: antes de criar ou mudar qualquer chamada à API, reler este documento e a página oficial do recurso. Se houver dúvida, não chamar e perguntar.

Fontes oficiais lidas em 06/12/2026 (developers.mercadolivre.com.br/pt-br/…):
bloqueio-de-aplicacoes (15/04/2026), seguranca-de-aplicacoes (23/06/2026), desenvolvimento-seguro (30/12/2025), boas-praticas-para-usar-a-plataforma (30/12/2025), validacoes-e-requisitos-de-seguranca (29/12/2025), praticas-de-cybersecurity (29/12/2025), permissoes-funcionais (21/11/2025), gerenciar-ips-de-um-aplicativo (30/12/2025), erro-403 (02/04/2025), consideracoes-de-design (09/09/2026), FAQ "Rate limit / Erro 429" (05/05/2026), gerenciamento-de-vendas, itens-e-buscas, produto-receba-notificacoes, desenvolvimento-in-house, developer-partner-program.

---

## 0. A forma certa de cada chamada — LER ANTES DE TODA DEMANDA

Pedido do Tony (24/12/2026): ler esta lista antes de cada demanda e atualizar sempre que aparecer erro novo. Tudo aqui saiu das respostas reais do Mercado Livre à nossa loja (fila `ml_jobs`, 06 a 24/12/2026).

### Subir e alterar anúncio

| O que fazer | Forma certa | O erro que já tivemos |
|---|---|---|
| Criar | `POST /items` com `family_name` (sem `title`), `category_id`, `price`, `currency_id`, `available_quantity`, `pictures`, `attributes` | faltou `family_name`, `currency_id` e `available_quantity` |
| Criar calha (MLB22295) | incluir o atributo `VEHICLE_PLACEMENT_SITE` = Janela | 288 recusas por falta dele |
| Clonar para outra loja | levar no `POST /items` os atributos `SELLER_PACKAGE_HEIGHT`, `WIDTH`, `LENGTH` ("41 cm") e `SELLER_PACKAGE_WEIGHT` ("2717 g") do anúncio de origem | 400 `item.attribute.missing.seller.package.dimensions` na UNI PLACE (29/12) |
| Foto por endereço (`source`) | conferir antes se o arquivo ainda existe; endereço 404 não é recusado, o anúncio nasce sem a foto (resposta 201). Depois de criar, comparar o número de fotos | 217 anúncios sem a capa na UNI PLACE (29/12) |
| Dados fiscais do SKU | `POST /items/fiscal_information`; loja no Lucro Presumido precisa de regra tributária (`tax_rule_id`), não mandar só o `csosn` | loja no Lucro Presumido: 20 recusas 10240 "A valid tax_rule_id is required" (29/12) |
| Descrição nova | `POST /items/{id}/description?api_version=2` com `{"plain_text":"..."}` | — |
| Trocar descrição que já existe | `PUT` no mesmo endereço, não `POST` | 8 recusas "already has a description" |
| Mudar título | `PUT /user-products-families/{family_id}` com `{"family_name":"..."}`; só sem venda; muda todos os itens da família | `PUT /items/{id}` com `title` ou `family_name` é recusado |
| Ativar | `PUT /items/{id}` `{"status":"active"}`, só depois da descrição confirmada | — |
| Trocar fotos | `PUT /items/{id}` com a lista **completa** em `pictures` (`id` ou `source`) | — |
| Excluir | 1º `{"status":"closed"}`, 2º `{"deleted":"true"}` (dois `PUT /items/{id}`) | anúncio em revisão (`under_review`) não fecha: resolver a moderação antes |

### Compatibilidade

| O que fazer | Forma certa | O erro que já tivemos |
|---|---|---|
| Gravar | `POST /user-products/{id}/compatibilities` com `domain_id` MLB-CARS_AND_VANS, `category_id` e `products` | apagar por `/items/{id}/compatibilities` é recusado: a nossa conta usa o endereço de `user-products` |
| Tirar veículo | `PUT` no mesmo endereço, com `delete.products` **e** `domain_id` e `category_id` | sem `domain_id` é recusado; `DELETE` sem corpo também |
| Ler | `GET` no mesmo endereço com `?main_domain_id=MLB-CARS_AND_VANS` | sem o parâmetro é recusado |
| Calha (MLB-VEHICLE_DEFLECTORS) | **não mandar**: a categoria não aceita compatibilidade | 357 recusas |

### Consultas

| O que ler | Forma certa | O erro que já tivemos |
|---|---|---|
| Vários anúncios | `GET /items/bulk?ids=` (usamos 20 por vez) com `attributes=` | `GET /items?ids=` foi desativado (403) |
| Visitas de um anúncio | `GET /items/visits?ids={1 anúncio}&date_from=AAAA-MM-DD&date_to=AAAA-MM-DD` | mais de 1 anúncio ou data com hora: 924 recusas de 16 a 24/12 |
| Visitas da loja | `GET /users/{id}/items_visits/time_window?last=7&unit=day` | — |
| Infrações | `GET /moderations/infractions/{user}?date_created_since=AAAA-MM-DD&limit=20` | `limit` acima de 20 é recusado |
| Motivo da moderação | `GET /moderations/last_moderation/{id}-ITM?language=PT` | 404 quer dizer que não está moderado |
| Qualidade (`/item/{id}/performance`) | só anúncio **ativo** | 205 recusas com anúncio pausado |

### Regras para qualquer lote

1. Testar **uma** chamada do formato novo e ver a resposta 200/201 antes de enfileirar o resto.
2. Dois erros iguais: parar o lote, corrigir e só então continuar. Não esperar terminar.
3. Job gravado na fila leva sempre `tipo`, `ml_user_id` e `usuario_id`.
4. Depois de um erro 500 ou de tempo esgotado na criação, conferir se o anúncio existe antes de repetir, para não duplicar.
5. O lote só está entregue depois de: criado, com descrição, ativo, erros da fila zerados e moderação lida no Mercado Livre.
6. "Título e/ou fotos não correspondem ao produto" com `waiting_for_patch` não se resolve esperando. O que já liberou: tirar siglas de versão do título, trocar a ordem das fotos ou usar a capa do ano certo.
7. Título: conferir se a versão é mesmo daquele carro (já saiu Golf em Gol, Weekend em Palio, Oroch em Duster).
8. Erro achado e não corrigido na hora vira pendência com dono e prazo, e é avisado ao Tony. O erro das visitas ficou anotado de 17/12 a 24/12 sem correção.
9. Apareceu erro novo: corrigir **e** acrescentar a linha aqui no mesmo dia.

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
- Itens de catálogo publicados em catálogo; **autopeças sempre com compatibilidades** e exceções informadas (menos calha, que não aceita; ver seção 0).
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
- **Itens**: `/users/{id}/items/search` (scan acima de 1000); detalhes em lote por `/items/bulk?ids=` (o antigo `/items?ids=` foi desativado) com `attributes=` para reduzir a resposta.
- Usar `attributes=` para pedir só os campos necessários.

## 11. Checklist antes de cada nova chamada

0. A forma da chamada está na seção 0? Se não estiver, ler a página oficial e testar uma antes do lote.
1. A chamada é necessária para uma tela ou ação que gera valor? (evitar leitura sem finalidade)
2. Usa o token da loja dona da informação?
3. Passa pela fila, com ritmo e backoff no 429?
4. Pede só os campos necessários (`attributes`) e o menor período possível?
5. Guarda só o necessário? PII criptografada e fora dos logs?
6. Trata 4xx sem repetir em loop?
7. Se escreve (PUT/POST/DELETE): passa pela trava de escrita, tem auditoria e "antes" para desfazer?
