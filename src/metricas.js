'use strict';

const { q, lerConfig, num } = require('./db');
const D = require('./datas');

/* Vocabulario fixo, sem acento no banco (a tela mostra com acento). */
const ORIGENS = ['trafego', 'organico', 'google', 'indicacao', 'retorno', 'outro'];
const STATUS  = ['novo', 'em_conversa', 'agendado', 'confirmado', 'compareceu', 'faltou', 'fechou', 'nao_fechou'];
const STATUS_OPORTUNIDADE = ['em_aberto', 'follow_up', 'fechou', 'perdeu'];

/* Agenda do Clinicorp (tabela atendimentos) que ainda nao esta no CRM: o
   mesmo nome com consulta, venda ou entrada no mesmo dia ja conta pelo CRM, e
   a linha da agenda fica de fora para nao contar duas vezes. */
const MESMO_NOME = (alias) => `lower(trim(p.nome)) = lower(trim(${alias}.paciente))`;
const SEM_CRM_NO_DIA = (campoData) => `NOT EXISTS (SELECT 1 FROM pacientes p
     WHERE ${MESMO_NOME('a')} AND p.${campoData} = a.data)`;

/* Toda venda: a do paciente (primeiro fechamento), as oportunidades fechadas
   depois que ja contam por conta propria (segundo procedimento do mesmo
   paciente) e os atendimentos da agenda com valor pago, na data do
   atendimento (sem origem preenchida, contam como 'outro'). Assim nenhuma
   venda nova muda a data de uma venda antiga. */
const VENDAS_SQL = `
  SELECT p.id AS paciente_id, p.origem, p.valor, p.data_fechamento AS data
    FROM pacientes p WHERE p.fechou AND p.data_fechamento IS NOT NULL
  UNION ALL
  SELECT o.paciente_id, p.origem, o.valor, o.data_fechamento AS data
    FROM oportunidades o JOIN pacientes p ON p.id = o.paciente_id
   WHERE o.status = 'fechou' AND o.conta_venda AND o.data_fechamento IS NOT NULL
  UNION ALL
  SELECT NULL::int AS paciente_id, COALESCE(a.origem, 'outro') AS origem, a.valor, a.data
    FROM atendimentos a
   WHERE a.tipo = 'Paciente' AND a.valor > 0
     AND ${SEM_CRM_NO_DIA('data_fechamento')}
     AND NOT EXISTS (SELECT 1 FROM oportunidades o JOIN pacientes p ON p.id = o.paciente_id
          WHERE ${MESMO_NOME('a')} AND o.status = 'fechou' AND o.data_fechamento = a.data)`;

/* Entradas de dinheiro: os recebimentos lancados e o "Valor Pago" da agenda
   (o que nao tiver entrada da mesma paciente no mesmo dia). */
const RECEBIDO_SQL = `
  SELECT valor, data FROM recebimentos
  UNION ALL
  SELECT a.valor, a.data FROM atendimentos a
   WHERE a.tipo = 'Paciente' AND a.valor > 0
     AND NOT EXISTS (SELECT 1 FROM recebimentos r JOIN pacientes p ON p.id = r.paciente_id
          WHERE ${MESMO_NOME('a')} AND r.data = a.data)`;

/* Consultas da agenda para o funil (comparecimento e fechamento). Retorno sem
   pagamento nao e oportunidade de venda e fica de fora. Veio = marcado Veio,
   ou pagou no dia sem marcacao. */
const AGENDA_SQL = `
  SELECT a.data, COALESCE(a.origem, 'outro') AS origem,
         (a.compareceu IS TRUE OR (a.compareceu IS NULL AND COALESCE(a.valor, 0) > 0)) AS veio,
         (a.compareceu IS FALSE) AS faltou,
         (COALESCE(a.valor, 0) > 0) AS pagou
    FROM atendimentos a
   WHERE a.tipo = 'Paciente' AND (a.o_que_fez <> 'Retorno' OR COALESCE(a.valor, 0) > 0)
     AND ${SEM_CRM_NO_DIA('data_consulta')}`;

const pct = (a, b) => (b > 0 ? (a / b) * 100 : null);
const div = (a, b) => (b > 0 ? a / b : null);
const n = (v) => Number(v || 0);

/**
 * Numeros de um periodo.
 *
 * Duas datas diferentes governam o funil, de proposito:
 *  - leads e agendamentos olham data_contato (coorte: dos leads que entraram,
 *    quantos agendaram). O numerador e sempre parte do denominador.
 *  - comparecimento, fechamento e faturamento olham data_consulta (o que
 *    aconteceu na agenda naquele periodo).
 *
 * Por ser coorte, a taxa de agendamento de um dia recente ainda sobe: um lead
 * de ontem pode marcar consulta amanha. Por isso o resumo marca 'maturando'.
 */
async function periodo(de, ate) {
  const [coorte, agenda, vendas, dias, retornos, receb, ag] = await Promise.all([
    q(`SELECT
         COUNT(*)::int                                                               AS leads,
         COUNT(*) FILTER (WHERE origem = 'trafego')::int                             AS leads_trafego,
         COUNT(*) FILTER (WHERE data_consulta IS NOT NULL)::int                      AS agendados,
         COUNT(*) FILTER (WHERE data_consulta IS NOT NULL
                            AND origem = 'trafego')::int                             AS agendados_trafego
       FROM pacientes WHERE data_contato BETWEEN $1 AND $2`, [de, ate]),

    q(`SELECT
         COUNT(*)::int                                                               AS consultas,
         COUNT(*) FILTER (WHERE compareceu IS NOT NULL)::int                         AS consultas_resolvidas,
         COUNT(*) FILTER (WHERE confirmado)::int                                     AS confirmados,
         COUNT(*) FILTER (WHERE compareceu)::int                                     AS compareceram,
         COUNT(*) FILTER (WHERE compareceu AND origem = 'trafego')::int              AS compareceram_trafego,
         COUNT(*) FILTER (WHERE compareceu IS FALSE)::int                            AS faltaram,
         COUNT(*) FILTER (WHERE fechou)::int                                         AS fecharam,
         COUNT(*) FILTER (WHERE compareceu AND fechou IS NOT TRUE)::int              AS consultas_avulsas,
         COALESCE(SUM(remarcacoes), 0)::int                                          AS remarcacoes
       FROM pacientes WHERE data_consulta BETWEEN $1 AND $2`, [de, ate]),

    // Venda conta na data em que fechou, que pode ser dias depois da consulta (follow-up).
    q(`SELECT
         COUNT(*)::int                                                               AS vendas,
         COUNT(*) FILTER (WHERE origem = 'trafego')::int                             AS vendas_trafego,
         COALESCE(SUM(valor), 0)::float                                              AS faturamento,
         COALESCE(SUM(valor) FILTER (WHERE origem = 'trafego'), 0)::float            AS faturamento_trafego
       FROM (${VENDAS_SQL}) v WHERE data BETWEEN $1 AND $2`, [de, ate]),

    q(`SELECT COALESCE(SUM(investimento), 0)::float AS investimento,
              COALESCE(SUM(leads_meta), 0)::int     AS leads_trafego_meta,
              COUNT(*)::int                         AS dias_lancados
       FROM dias WHERE data BETWEEN $1 AND $2`, [de, ate]),

    q(`SELECT COUNT(*)::int AS retornos_marcados
       FROM pacientes WHERE data_retorno BETWEEN $1 AND $2`, [de, ate]),

    // O valor da agenda e o "Valor Pago" do Clinicorp: entra como venda e como entrada.
    q(`SELECT COALESCE(SUM(valor), 0)::float AS recebido, COUNT(*)::int AS recebimentos
       FROM (${RECEBIDO_SQL}) r WHERE data BETWEEN $1 AND $2`, [de, ate]),

    q(`SELECT COUNT(*)::int                                        AS consultas,
              COUNT(*) FILTER (WHERE veio OR faltou)::int          AS consultas_resolvidas,
              COUNT(*) FILTER (WHERE veio)::int                    AS compareceram,
              COUNT(*) FILTER (WHERE veio AND origem = 'trafego')::int AS compareceram_trafego,
              COUNT(*) FILTER (WHERE faltou)::int                  AS faltaram,
              COUNT(*) FILTER (WHERE pagou)::int                   AS fecharam
       FROM (${AGENDA_SQL}) g WHERE data BETWEEN $1 AND $2`, [de, ate])
  ]);

  const c = coorte.rows[0], a = agenda.rows[0], v = vendas.rows[0];
  const d = dias.rows[0], r = retornos.rows[0], rc = receb.rows[0];
  // A agenda do Clinicorp soma no comparecimento e no fechamento (o CRM segue
  // sozinho na coorte de leads e agendamentos, que mede o trafego).
  const g = ag.rows[0];
  for (const k of ['consultas', 'consultas_resolvidas', 'compareceram', 'compareceram_trafego', 'faltaram', 'fecharam']) {
    a[k] = n(a[k]) + n(g[k]);
  }
  const cfg = await lerConfig();
  const valorConsulta = num(cfg.valor_consulta, 150);

  // Consultas que compareceram e nao fecharam rendem a consulta avulsa.
  // Fica em card proprio: a meta continua medindo so os fechamentos.
  const faturamentoConsultas = n(a.consultas_avulsas) * valorConsulta;

  return {
    de,
    ate,

    // volumes
    leads: n(c.leads),
    leads_trafego_cadastrados: n(c.leads_trafego),
    leads_trafego_meta: n(d.leads_trafego_meta),
    agendados: n(c.agendados),
    agendados_trafego: n(c.agendados_trafego),
    consultas: n(a.consultas),
    consultas_agenda: n(g.consultas),
    consultas_resolvidas: n(a.consultas_resolvidas),
    consultas_pendentes: n(a.consultas) - n(a.consultas_resolvidas),
    confirmados: n(a.confirmados),
    remarcacoes: n(a.remarcacoes),
    compareceram: n(a.compareceram),
    compareceram_trafego: n(a.compareceram_trafego),
    faltaram: n(a.faltaram),
    fecharam: n(a.fecharam),
    vendas: n(v.vendas),
    fecharam_trafego: n(v.vendas_trafego),
    consultas_avulsas: n(a.consultas_avulsas),
    retornos_marcados: n(r.retornos_marcados),

    // dinheiro: vendido (data do fechamento) e recebido (data da entrada)
    investimento: n(d.investimento),
    faturamento: n(v.faturamento),
    vendido: n(v.faturamento),
    recebido: n(rc.recebido),
    recebimentos: n(rc.recebimentos),
    faturamento_trafego: n(v.faturamento_trafego),
    faturamento_consultas: faturamentoConsultas,
    dias_lancados: n(d.dias_lancados),

    /* taxas (null quando nao ha denominador: a tela mostra tracinho, nao zero)

       Comparecimento e fechamento saem em dois pares, porque respondem
       perguntas diferentes:
       - sobre resolvidas / sobre quem compareceu: isola a etapa. Consulta
         ainda sem resultado fica de fora, e quem faltou nao conta como
         venda perdida na cadeira.
       - sobre marcadas / sobre consultas: a conta simples de conferir na
         mao, que fica mais baixa no comeco do mes porque consultas
         futuras ja estao no denominador.
       Fechamento olha as consultas do periodo (inclusive as que fecharam
       depois, no follow-up); ticket e faturamento olham a data da venda. */
    taxa_agendamento:    pct(n(c.agendados), n(c.leads)),
    taxa_comparecimento: pct(n(a.compareceram), n(a.consultas_resolvidas)),
    taxa_fechamento:     pct(n(a.fecharam), n(a.compareceram)),
    taxa_comparecimento_sobre_marcadas: pct(n(a.compareceram), n(a.consultas)),
    taxa_fechamento_sobre_consultas:    pct(n(a.fecharam), n(a.consultas)),
    ticket_medio:        div(n(v.faturamento), n(v.vendas)),
    cpl:                 div(n(d.investimento), n(d.leads_trafego_meta)),
    custo_agendamento:   div(n(d.investimento), n(c.agendados_trafego)),
    custo_comparecimento: div(n(d.investimento), n(a.compareceram_trafego)),
    cac:                 div(n(d.investimento), n(v.vendas_trafego)),
    retorno_trafego:     div(n(v.faturamento_trafego), n(d.investimento))
  };
}

/**
 * Funil e dinheiro quebrados por origem. Cada etapa usa a mesma data do
 * periodo(): leads e agendados por contato, comparecimento por consulta,
 * venda pela data do fechamento. So o trafego tem investimento lancado, entao
 * so ele ganha custos e retorno.
 */
async function porOrigem(de, ate) {
  const [leads, agenda, vendas, dias, ag] = await Promise.all([
    q(`SELECT origem, COUNT(*)::int AS leads,
              COUNT(*) FILTER (WHERE data_consulta IS NOT NULL)::int AS agendados
       FROM pacientes WHERE data_contato BETWEEN $1 AND $2 GROUP BY origem`, [de, ate]),
    q(`SELECT origem, COUNT(*) FILTER (WHERE compareceu)::int AS compareceram
       FROM pacientes WHERE data_consulta BETWEEN $1 AND $2 GROUP BY origem`, [de, ate]),
    q(`SELECT origem, COUNT(*)::int AS fechamentos, COALESCE(SUM(valor), 0)::float AS faturamento
       FROM (${VENDAS_SQL}) v WHERE data BETWEEN $1 AND $2 GROUP BY origem`, [de, ate]),
    q(`SELECT COALESCE(SUM(investimento), 0)::float AS investimento,
              COALESCE(SUM(leads_meta), 0)::int AS leads_meta
       FROM dias WHERE data BETWEEN $1 AND $2`, [de, ate]),
    q(`SELECT origem, COUNT(*)::int AS consultas, COUNT(*) FILTER (WHERE veio)::int AS compareceram
       FROM (${AGENDA_SQL}) g WHERE data BETWEEN $1 AND $2 GROUP BY origem`, [de, ate])
  ]);

  const mapa = {};
  const linha = (o) => (mapa[o] = mapa[o] || { origem: o, leads: 0, agendados: 0, compareceram: 0, fechamentos: 0, faturamento: 0 });
  for (const o of ORIGENS) linha(o);
  for (const r of leads.rows)  Object.assign(linha(r.origem), { leads: r.leads, agendados: r.agendados });
  for (const r of agenda.rows) linha(r.origem).compareceram = r.compareceram;
  for (const r of vendas.rows) Object.assign(linha(r.origem), { fechamentos: r.fechamentos, faturamento: r.faturamento });
  // Agenda do Clinicorp: cada consulta marcada conta como agendada e, se veio, como comparecimento.
  for (const r of ag.rows) {
    const l = linha(r.origem);
    l.agendados += r.consultas;
    l.compareceram += r.compareceram;
  }

  const inv = n(dias.rows[0].investimento);
  const t = mapa.trafego;
  t.investimento = inv;
  // CPL segue a regra do painel: leads lancados do Meta; sem lancamento, os cadastrados.
  t.custo_lead = div(inv, n(dias.rows[0].leads_meta) || t.leads);
  t.custo_comparecimento = div(inv, t.compareceram);
  t.custo_venda = div(inv, t.fechamentos);
  t.retorno = div(t.faturamento, inv);
  return Object.values(mapa);
}

/** Funil do mes: leads -> agendados -> compareceram -> fecharam. */
async function funilMes(iso) {
  const de = D.inicioMes(iso), ate = D.fimMes(iso);
  const m = await periodo(de, ate);
  return {
    de, ate,
    etapas: [
      { chave: 'leads',        nome: 'Leads',         valor: m.leads },
      { chave: 'agendados',    nome: 'Agendados',     valor: m.agendados + m.consultas_agenda },
      { chave: 'compareceram', nome: 'Compareceram',  valor: m.compareceram },
      { chave: 'fecharam',     nome: 'Fecharam',      valor: m.fecharam }
    ],
    mes: m
  };
}

/** Pacientes com retorno marcado nos proximos N dias. */
async function retornosProximos(iso, dias = 7, soPrimeiroNome = false) {
  const { rows } = await q(
    `SELECT id, nome, data_retorno, procedimento_fechado
       FROM pacientes
      WHERE data_retorno BETWEEN $1 AND $2
      ORDER BY data_retorno, nome`,
    [iso, D.soma(iso, dias)]
  );
  return rows.map((r) => ({
    id: r.id,
    nome: soPrimeiroNome ? String(r.nome).trim().split(/\s+/)[0] : r.nome,
    data_retorno: r.data_retorno instanceof Date ? r.data_retorno.toISOString().slice(0, 10) : r.data_retorno,
    procedimento: r.procedimento_fechado || null
  }));
}

/** Oportunidades abertas com contato marcado ate a data (atrasadas inclusive). */
async function followUps(iso) {
  const { rows } = await q(
    `SELECT o.*, p.nome, p.telefone
       FROM oportunidades o JOIN pacientes p ON p.id = o.paciente_id
      WHERE o.status IN ('em_aberto', 'follow_up') AND o.proximo_contato <= $1
      ORDER BY o.proximo_contato, p.nome`,
    [iso]
  );
  return rows;
}

/**
 * Aba Retornos: quem tem retorno vencido (ate 60 dias atras) ou nos proximos
 * 30 dias, e os pacotes com sessoes por fazer.
 */
async function retornosEPacotes(iso) {
  const [ret, pac] = await Promise.all([
    q(`SELECT id, nome, telefone, data_retorno, procedimento_fechado, data_fechamento
         FROM pacientes
        WHERE data_retorno BETWEEN $1 AND $2
        ORDER BY data_retorno, nome`, [D.soma(iso, -60), D.soma(iso, 30)]),
    q(`SELECT id, nome, telefone, procedimento_fechado, sessoes_contratadas, sessoes_feitas, data_fechamento
         FROM pacientes
        WHERE fechou AND sessoes_contratadas > 1 AND sessoes_feitas < sessoes_contratadas
        ORDER BY data_fechamento NULLS LAST, nome`)
  ]);
  return { retornos: ret.rows, pacotes: pac.rows };
}

/** O dia teve algum lancamento? Usado pelo 'preenchido' do resumo. */
async function diaPreenchido(iso) {
  const { rows } = await q(
    `SELECT
       (SELECT COUNT(*) FROM dias WHERE data = $1)::int            AS dia,
       (SELECT COUNT(*) FROM pacientes WHERE data_contato = $1)::int  AS contatos,
       (SELECT COUNT(*) FROM pacientes WHERE data_consulta = $1)::int AS consultas`,
    [iso]
  );
  const r = rows[0];
  return {
    preenchido: n(r.dia) + n(r.contatos) + n(r.consultas) > 0,
    dia_lancado: n(r.dia) > 0,
    contatos: n(r.contatos),
    consultas: n(r.consultas)
  };
}

/** Progresso contra a meta do mes, a partir do que foi lancado. */
async function metaDoMes(iso) {
  const cfg = await lerConfig();
  const meta = num(cfg.meta_mes, 100000);
  const de = D.inicioMes(iso), ate = D.fimMes(iso);
  const m = await periodo(de, ate);
  const falta = Math.max(0, meta - m.faturamento);
  const restantes = D.diasRestantes(iso);
  const ticket = num(cfg.ticket_alvo, 8000);
  return {
    meta,
    faturado: m.faturamento,
    falta,
    pc: meta > 0 ? (m.faturamento / meta) * 100 : null,
    dias_restantes: restantes,
    por_dia: restantes > 0 ? falta / restantes : null,
    procedimentos_restantes: ticket > 0 ? Math.ceil(falta / ticket) : null,
    ticket_alvo: ticket,
    faturamento_consultas: m.faturamento_consultas
  };
}

module.exports = {
  VENDAS_SQL, RECEBIDO_SQL, AGENDA_SQL, ORIGENS, STATUS, STATUS_OPORTUNIDADE, followUps, retornosEPacotes, periodo, porOrigem, funilMes, retornosProximos, diaPreenchido, metaDoMes
};
