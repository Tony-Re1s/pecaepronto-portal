# Dados da FIPE (carros) — Peça & Pronto

Dados públicos da Tabela FIPE, guardados aqui para consulta sem precisar buscar de novo. Sem dados pessoais.

## Arquivos
- `fipe_carros_completo_tab339.json` — 2.399 versões de carros (tabela de referência 339, nov/2026). Chave "marcaId|versaoId"; campos `marca`, `versao`, `anos` (ex.: "2019 Flex"; 32000 = zero km, ignorar). Cobre bem Fiat, VW, GM, Renault, Citroën, Toyota, Honda, Jeep, Mitsubishi; parcial em Hyundai, Peugeot, Ford, Kia; sem Nissan, Chery, BYD.
- `versoes_fipe_borrachas.csv` — pesquisa anterior (06–07/12) dos carros dos anúncios de borracha: Marca, Veículo, Ano, Nome na FIPE/Webmotors, Versão considerada, Fonte.
- `fipe_ao_vivo_tab339.tsv` — consulta ao vivo de 14/12/2026 (1.238 versões, sem cabeçalho): `marcaId|versaoId`, nome da versão, anos (separados por vírgula; zero km e combustível removidos). Inclui Nissan, Chery, BYD, Hyundai, Peugeot, Ford, Kia e os modelos novos (Pulse, Tracker, Yaris, Tera etc.).

## Ids de marca (FIPE, tipo 1 = carros)
Fiat 21, Ford 22, GM 23, Honda 25, Hyundai 26, Jeep 29, Kia 31, Mercedes 39, Mitsubishi 41, Nissan 43, Peugeot 44, Renault 48, Toyota 56, VW 59, Citroën 13, Chery 245/161, BYD 238, RAM 185, Iveco 208, Dodge 17.

## Como consultar a FIPE ao vivo
- Só funciona pelo navegador do Mac (painel do Claude em veiculos.fipe.org.br). O servidor da nuvem leva 403 (fipe.org.br, parallelum, webmotors, tgpoli).
- `POST https://veiculos.fipe.org.br/api/veiculos/ConsultarModelos` (codigoTabelaReferencia=339, codigoTipoVeiculo=1, codigoMarca) e `ConsultarAnoModelo` (mais codigoModelo).
- `ConsultarModelosAtravesDoAno` devolve lista incompleta: não usar.
- Limite: ~160 pedidos seguidos levam 429 (Cloudflare). Pedir só o que falta, 2 s entre pedidos; se vier 429, esperar 1 min. Nunca contornar a proteção.
- FIPE só guarda versões que ainda têm preço: carros antigos vêm incompletos.
- Webmotors bloqueia (403/robots): não usar.
