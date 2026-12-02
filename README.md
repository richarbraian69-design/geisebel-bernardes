# Painel diário + CRM — Dra. Geisebel Bernardes

Painel de metas da clínica de harmonização facial, com lançamento de pacientes
pela secretária e taxas do funil calculadas automaticamente.

## Como está organizado

```
server.js              Express: serve a API e os estáticos
src/db.js              pool do Postgres, migração no boot, config chave/valor
src/datas.js           todas as datas em America/Sao_Paulo
src/auth.js            usuários do ambiente, sessão em cookie, tokens
src/metricas.js        taxas do funil, funil do mês, meta, retornos
src/rotas.js           endpoints da API
db/schema.sql          schema idempotente (roda inteiro a cada boot)
public/                index.html, login.html, taxas.html, app.js, estilo.css, sw.js
```

## Variáveis de ambiente

| Variável | Para que serve |
|---|---|
| `DATABASE_URL` | Postgres. No Railway, `${{Postgres.DATABASE_URL}}` |
| `APP_USERS` | `richar:SenhaDele,manu:SenhaDela,geisebel:SenhaDaDoutora`. Lida no boot e gravada no banco **só como hash bcrypt**. Trocar a variável e reiniciar troca a senha |
| `RESUMO_TOKEN` | Protege `GET /api/resumo`. Pelo menos 32 caracteres aleatórios |
| `PUBLIC_TOKEN` | Protege o link só de leitura `/taxas.html?t=...`. Pelo menos 24 caracteres |
| `TZ` | `America/Sao_Paulo` (opcional: o código já fixa o fuso nos cálculos) |

No boot o app confere os tokens e escreve no log se algum ficou ausente, curto
demais ou com uma referência não resolvida. Ele nunca imprime o valor.

## Telas

- **Painel** — ritmo do mês, taxas medidas contra a meta, funil, faturamento por
  origem, onde estamos, simulador, alavancas, cenários, mês a mês e a anotação.
- **Hoje** — consultas do dia, resolvidas em dois toques (Compareceu, Faltou,
  Fechou, Veio e não fechou).
- **Pacientes** — busca, filtro por status e origem, novo lead e edição.
- **Dia** — investimento e leads do tráfego de cada dia.
- **/taxas.html?t=TOKEN** — só as taxas, sem nome e sem telefone.

## Como as taxas são calculadas

Duas datas diferentes governam o funil, de propósito:

- **Leads e agendamentos** olham `data_contato` (coorte: dos leads que entraram
  no período, quantos marcaram consulta). O numerador é sempre parte do
  denominador. Por ser coorte, a taxa de um dia recente ainda sobe: um lead de
  ontem pode marcar consulta amanhã.
- **Comparecimento, fechamento e faturamento** olham `data_consulta` (o que
  aconteceu na agenda naquele período).

| Taxa | Conta |
|---|---|
| Lead → agendamento | agendados ÷ leads do período |
| Comparecimento | compareceram ÷ consultas já resolvidas |
| Fechamento | fecharam ÷ compareceram |
| Ticket médio | faturamento ÷ fechamentos |
| CPL | investimento ÷ leads do tráfego lançados |
| Custo por agendamento | investimento ÷ agendamentos de origem tráfego |
| CAC | investimento ÷ fechamentos de origem tráfego |
| Retorno do tráfego | faturamento de origem tráfego ÷ investimento |

Quando não há denominador, a taxa vem `null` e a tela mostra um traço, nunca
zero. Consultas marcadas sem resultado não entram no comparecimento.

**Faturamento do mês** soma só os fechamentos. A consulta de quem compareceu e
não fechou (R$ 150 por padrão) aparece num card separado, fora da meta.

## Resumo da manhã

```
GET /api/resumo?data=AAAA-MM-DD&token=RESUMO_TOKEN
```

Devolve os números do dia pedido e dos 7 dias, as taxas, a meta, quanto falta,
o faturamento por origem e os retornos marcados para os próximos 7 dias (só o
primeiro nome). Traz `"preenchido": false` quando o dia não teve lançamento
nenhum, e `detalhe_preenchimento` dizendo o que faltou.

## Rodar local

```bash
npm install
DATABASE_URL=postgresql://... APP_USERS="voce:suasenha" npm start
```

## Cópia de segurança

Botão **CSV** na aba Pacientes baixa as 13 colunas na mesma ordem da planilha
Google, com BOM para o Excel abrir os acentos certos.
