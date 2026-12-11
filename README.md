# Portal Peça & Pronto

- `web/` — site estático (Cloudflare Pages, pasta de saída `web`, sem build).
- `api/` — API do portal (Neon Function `portal`), só leitura nesta fase.
- `bot/` — bot do Telegram (Neon Function `central`): leitura de etiquetas por IA (com nova tentativa automática quando a IA devolve JSON quebrado), perguntas do ML com botões.
- `mlauth/` — fila de consultas e sincronização com o ML + avisos no Telegram (Neon Function `mlauth`). Publicada sozinha pelo GitHub Actions quando `mlauth/` muda na main.

Chaves e tokens não ficam no código: vêm de variáveis secretas da função (`DATABASE_URL`, `TOKEN_KEY`, gateway de IA) e da tabela `app_config`.

Login: Google (ID token verificado na API); só entra e-mail cadastrado em `usuarios` com acesso em `acessos`.
Nada é escrito no Mercado Livre por este portal nesta fase.
