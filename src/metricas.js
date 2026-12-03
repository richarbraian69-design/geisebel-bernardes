'use strict';

const { q, lerConfig, num } = require('./db');
const D = require('./datas');

/* Vocabulario fixo, sem acento no banco (a tela mostra com acento). */
const ORIGENS = ['trafego', 'indicacao', 'retorno', 'organico', 'outro'];
const STATUS  = ['novo', 'em_conversa', 'agendado', 'compareceu', 'faltou', 'fechou', 'nao_fechou'];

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
  const [coorte, agenda, dias, retornos] = await Promise.all([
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
         COUNT(*) FILTER (WHERE compareceu)::int                                     AS compareceram,
         COUNT(*) FILTER (WHERE compareceu IS FALSE)::int                            AS faltaram,
         COUNT(*) FILTER (WHERE fechou)::int                                         AS fecharam,
         COUNT(*) FILTER (WHERE fechou AND origem = 'trafego')::int                  AS fecharam_trafego,
         COUNT(*) FILTER (WHERE compareceu AND fechou IS NOT TRUE)::int              AS consultas_avulsas,
         COALESCE(SUM(valor) FILTER (WHERE fechou), 0)::float                        AS faturamento,
         COALESCE(SUM(valor) FILTER (WHERE fechou AND origem = 'trafego'), 0)::float AS faturamento_trafego
       FROM pacientes WHERE data_consulta BETWEEN $1 AND $2`, [de, ate]),

    q(`SELECT COALESCE(SUM(investimento), 0)::float AS investimento,
              COALESCE(SUM(leads_meta), 0)::int     AS leads_trafego_meta,
              COUNT(*)::int                         AS dias_lancados
       FROM dias WHERE data BETWEEN $1 AND $2`, [de, ate]),

    q(`SELECT COUNT(*)::int AS retornos_marcados
       FROM pacientes WHERE data_retorno BETWEEN $1 AND $2`, [de, ate])
  ]);

  const c = coorte.rows[0], a = agenda.rows[0], d = dias.rows[0], r = retornos.rows[0];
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
    consultas_resolvidas: n(a.consultas_resolvidas),
    consultas_pendentes: n(a.consultas) - n(a.consultas_resolvidas),
    compareceram: n(a.compareceram),
    faltaram: n(a.faltaram),
    fecharam: n(a.fecharam),
    fecharam_trafego: n(a.fecharam_trafego),
    consultas_avulsas: n(a.consultas_avulsas),
    retornos_marcados: n(r.retornos_marcados),

    // dinheiro
    investimento: n(d.investimento),
    faturamento: n(a.faturamento),
    faturamento_trafego: n(a.faturamento_trafego),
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
         futuras ja estao no denominador. */
    taxa_agendamento:    pct(n(c.agendados), n(c.leads)),
    taxa_comparecimento: pct(n(a.compareceram), n(a.consultas_resolvidas)),
    taxa_fechamento:     pct(n(a.fecharam), n(a.compareceram)),
    taxa_comparecimento_sobre_marcadas: pct(n(a.compareceram), n(a.consultas)),
    taxa_fechamento_sobre_consultas:    pct(n(a.fecharam), n(a.consultas)),
    ticket_medio:        div(n(a.faturamento), n(a.fecharam)),
    cpl:                 div(n(d.investimento), n(d.leads_trafego_meta)),
    custo_agendamento:   div(n(d.investimento), n(c.agendados_trafego)),
    cac:                 div(n(d.investimento), n(a.fecharam_trafego)),
    retorno_trafego:     div(n(a.faturamento_trafego), n(d.investimento))
  };
}

/** Faturamento e leads quebrados por origem. */
async function porOrigem(de, ate) {
  const [leads, vendas] = await Promise.all([
    q(`SELECT origem, COUNT(*)::int AS leads
       FROM pacientes WHERE data_contato BETWEEN $1 AND $2 GROUP BY origem`, [de, ate]),
    q(`SELECT origem, COUNT(*) FILTER (WHERE fechou)::int AS fechamentos,
              COALESCE(SUM(valor) FILTER (WHERE fechou), 0)::float AS faturamento
       FROM pacientes WHERE data_consulta BETWEEN $1 AND $2 GROUP BY origem`, [de, ate])
  ]);

  const mapa = {};
  for (const o of ORIGENS) mapa[o] = { origem: o, leads: 0, fechamentos: 0, faturamento: 0 };
  for (const r of leads.rows)  (mapa[r.origem] = mapa[r.origem] || { origem: r.origem, leads: 0, fechamentos: 0, faturamento: 0 }).leads = r.leads;
  for (const r of vendas.rows) {
    const m = (mapa[r.origem] = mapa[r.origem] || { origem: r.origem, leads: 0, fechamentos: 0, faturamento: 0 });
    m.fechamentos = r.fechamentos;
    m.faturamento = r.faturamento;
  }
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
      { chave: 'agendados',    nome: 'Agendados',     valor: m.agendados },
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
  ORIGENS, STATUS, periodo, porOrigem, funilMes, retornosProximos, diaPreenchido, metaDoMes
};
