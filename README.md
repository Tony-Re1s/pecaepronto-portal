# Portal Peça & Pronto

Portal próprio que opera a loja no Mercado Livre: anúncios, estoque, vendas, perguntas, financeiro e nota fiscal.

**A documentação técnica completa está em [`docs/`](docs/)** — arquitetura, banco, fila de chamadas, regras da API do Mercado Livre, modelo de fornecedores, regras de anúncio, fiscal e pendências.

## As quatro partes

| Pasta | Vai para | O que faz |
|---|---|---|
| `web/` | Cloudflare Pages | Site estático, sem build. Todo o desenho e a navegação em `app.js` e `app.css`. |
| `api/` | Neon Function `portal` | A API do portal: telas, cadastro, financeiro, fiscal, emissão de nota. |
| `mlauth/` | Neon Function `mlauth` | Conexão com o Mercado Livre: token, avisos, fila de chamadas, avisos no Telegram. |
| `bot/` | Neon Function `central` | Bot do Telegram: leitura de etiquetas por IA, perguntas do ML com botões. |

## O essencial antes de mexer

- Leia o [`CONTRIBUTING.md`](CONTRIBUTING.md). Toda mudança entra por branch e pull request, e o merge é do dono do repositório.
- Leia o [`POLITICAS-API-MERCADOLIVRE.md`](POLITICAS-API-MERCADOLIVRE.md) antes de escrever qualquer chamada à API do Mercado Livre.
- Chaves e tokens não ficam no código: vêm de variáveis secretas da função (`DATABASE_URL`, `TOKEN_KEY`, gateway de IA) e da tabela `app_config`.
- Login por Google, com o ID token verificado na API. Só entra quem está em `usuarios` com acesso em `acessos`.
- Escrita no Mercado Livre passa por duas travas: a geral (`app_config.fila_escrita_ativa`) e a de cada loja (`lojas.escrita_ativa`). As duas precisam estar ligadas.
- Ao mexer em `web/app.js` ou `web/app.css`, troque o `?v=` em `web/index.html`.
