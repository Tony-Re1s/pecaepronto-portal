# Como trabalhar neste repositório

Regras obrigatórias para qualquer pessoa — ou agente — que mexa no código da Peça & Pronto.

## 1. Nada de dado pessoal no repositório

Nunca entra no código, em comentários, em exemplos, em nomes de arquivo, em imagens, em mensagens de commit nem em log de Actions:

- nome, e-mail, telefone ou endereço de pessoa real
- CPF, CNPJ, RG ou qualquer documento
- dados bancários, cartão ou valor financeiro real
- qualquer outra informação que identifique um cliente, sócio ou fornecedor

Em exemplo e em teste, usar dado fictício. Se descobrir dado pessoal já exposto no repositório, **avisar o dono antes de continuar** — não basta apagar no commit seguinte, porque o histórico guarda.

## 2. Segredo nenhum no código nem no banco

Chave, senha, token, URL de banco e endereço privado de aplicação ficam em **variável de ambiente da função** (secret do Neon). Nunca em arquivo do repositório e nunca em tabela do banco.

Hoje os segredos entram assim:

1. O valor é cadastrado em **Settings › Secrets and variables › Actions** do repositório (campo mascarado).
2. O workflow **"Cadastrar segredos nas funcoes"** leva o valor para as funções do Neon.
3. Nenhum valor é impresso em log.

O deploy do Neon **mescla** as variáveis: a que não for enviada continua como está. Por isso `PORTAL_CHAVE_MESTRA` e `TOKEN_KEY` sobrevivem a qualquer deploy.

Se precisar ler um segredo no código, use o `seg()` de cada serviço, nunca o `cfg()`.

## 3. Alteração entra por pull request

Toda mudança vai em branch e pull request. **Quem publica o merge é o dono do repositório.** Nenhum agente faz merge.

No corpo do PR, escrever o que muda e o que precisa ser feito à mão depois (cadastrar variável, rodar workflow, abrir uma URL).

## 4. Conferir a sintaxe antes de subir

Os workflows rodam `node --check` antes de publicar, mas confira localmente também. Erro de sintaxe derruba a função em produção.

## 5. Ler a documentação do Mercado Livre antes de escrever código que fala com a API

Antes de implementar qualquer chamada à API do ML, ler a página oficial daquela operação. Chute custa tempo e gera erro em produção. Ver também `POLITICAS-API-MERCADOLIVRE.md`.

## 6. Escrita no Mercado Livre é travada por padrão

Existem duas travas: a geral (Admin) e a de cada loja (Admin › Travas por loja). As duas precisam estar ligadas para a fila gravar no ML. Deixar desligadas fora do momento do uso.

A loja **LOJÃO SJ (700202509)** não recebe escrita nem envio. Nunca.

## 7. Estrutura

| Pasta | Vai para | Publicada por |
|---|---|---|
| `api/` | função `portal` no Neon | Publicar API do portal |
| `mlauth/` | função `mlauth` no Neon | Publicar conexão com o Mercado Livre |
| `bot/` | função `central` no Neon | Publicar bot central |
| `web/` | Cloudflare Pages | automático |

Ao mudar `web/app.js` ou `web/app.css`, **trocar o número de versão (`?v=`) em `web/index.html`**, senão o navegador serve o arquivo velho.
