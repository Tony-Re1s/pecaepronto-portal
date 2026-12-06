# Portal Peça & Pronto

- `web/` — site estático (Cloudflare Pages, pasta de saída `web`, sem build).
- `api/` — API do portal (Neon Function `portal`), só leitura nesta fase.

Login: Google (ID token verificado na API); só entra e-mail cadastrado em `usuarios` com acesso em `acessos`.
Nada é escrito no Mercado Livre por este portal nesta fase.
