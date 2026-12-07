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
| `TINTIM_TOKEN` | Protege `POST /api/tintim/webhook?token=...`, que cria o lead no CRM a cada contato novo do Tintim (sem duplicar telefone). Pelo menos 16 caracteres. Cada chamada fica em `tintim_eventos` |
| `TINTIM_API_TOKEN` | Token pessoal do Tintim (Tokens de API). Liga o botão "Importar leads antigos do Tintim" no CRM e a sincronização de segurança a cada 15 min (últimos 2 dias) |
| `TINTIM_ACCOUNT` | O `code` da conta da Geisebel no Tintim (o UUID da URL do painel dela) |
| `JARVIS_TOKEN_SHA256` | Impressão digital (sha256 em hexadecimal) da chave do JARVIS. A chave fica só no `.env` do JARVIS; com `Authorization: Bearer <chave>` ele usa a API como o usuário `jarvis` (lê o painel, lança o Dia, cria leads, registra FU). Sem a variável, a porta fica fechada |
| `TZ` | `America/Sao_Paulo` (opcional: o código já fixa o fuso nos cálculos) |

No boot o app confere os tokens e escreve no log se algum ficou ausente, curto
demais ou com uma referência não resolvida. Ele nunca imprime o valor.

## Telas

O app abre na **Hoje**. A navegação é a barra de ícones da esquerda (no celular,
a barra de baixo): Hoje, CRM, Pacientes, Retornos, Painel, Dia e Metas.


- **Painel** — o mês em números (barra da meta com a linha de onde o mês deveria
  estar, recebido, leads, vieram, fecharam, ticket), as 6 taxas principais (as
  outras em "Ver todas"), funil, por origem, mês a mês e a anotação.
- **Metas** — ritmo do mês, projeção, onde estamos, simulador, alavancas,
  cenários e ritmo necessário.
- **Hoje** — consultas do dia por horário, um toque por paciente (Confirmou,
  Veio, Faltou, Remarcou) e depois Fechou ou Não fechou. A cor do cartão é o
  status. Embaixo, os follow-ups de orçamento do dia, com botão de WhatsApp.
- **CRM** — o lead até a consulta marcada. Abas Em andamento, Agendadas,
  Perdidas e Todos; filtros de origem e interesse; busca por nome ou final do
  telefone; visão Tabela ou Funil. A gaveta do lead registra cada follow-up
  (régua de 3 contatos em 3 dias seguidos: o resultado define status e próximo contato), mostra o
  histórico e as observações. "Agendou" já marca a consulta na Hoje.
- **Pacientes** (sem aba própria desde 07/12; a ficha abre pela gaveta do CRM) — busca (também por quem indicou), cadastro rápido de lead
  (nome, WhatsApp e origem obrigatória; indicação pede quem indicou) e a ficha
  com orçamentos (Em aberto, Follow-up, Fechou, Perdeu com motivo) e
  recebimentos.
- **Retornos** — retornos vencidos e dos próximos 30 dias, pacotes com sessões
  por fazer (+1 sessão) e o catálogo de procedimentos (preço, sessões, intervalo
  de retorno). Ao fechar um procedimento do catálogo, o retorno e o pacote são
  preenchidos sozinhos.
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

**Vendido x recebido.** A venda conta na data em que fechou (`data_fechamento`),
que pode ser dias depois da consulta, quando o orçamento fecha no follow-up. O
recebido é a tabela `recebimentos`, pela data em que o dinheiro entrou. A meta
mede o vendido. Um segundo procedimento do mesmo paciente fechado por orçamento
conta pela própria oportunidade (`conta_venda`), sem mexer na venda anterior.
A taxa de fechamento continua olhando as consultas do período.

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
