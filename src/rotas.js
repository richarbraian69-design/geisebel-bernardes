'use strict';

const express = require('express');
const { q, lerConfig, gravarConfig, num } = require('./db');
const auth = require('./auth');
const M = require('./metricas');
const D = require('./datas');

const router = express.Router();

/* ---------------- helpers ---------------- */

const iso = (v) => (v instanceof Date ? v.toISOString().slice(0, 10) : v || null);

function limpaPaciente(p) {
  return {
    id: p.id,
    nome: p.nome,
    telefone: p.telefone,
    data_contato: iso(p.data_contato),
    origem: p.origem,
    procedimento_interesse: p.procedimento_interesse,
    status: p.status,
    data_consulta: iso(p.data_consulta),
    compareceu: p.compareceu,
    fechou: p.fechou,
    procedimento_fechado: p.procedimento_fechado,
    valor: p.valor === null || p.valor === undefined ? null : Number(p.valor),
    data_retorno: iso(p.data_retorno),
    observacao: p.observacao,
    criado_em: p.criado_em,
    atualizado_em: p.atualizado_em
  };
}

/** Status segue o que aconteceu, sem a secretaria precisar escolher na mao. */
function statusDerivado(p) {
  if (p.fechou === true) return 'fechou';
  if (p.fechou === false && p.compareceu === true) return 'nao_fechou';
  if (p.compareceu === false) return 'faltou';
  if (p.compareceu === true) return 'compareceu';
  if (p.data_consulta) return 'agendado';
  return p.status && M.STATUS.includes(p.status) ? p.status : 'novo';
}

const textoOuNulo = (v, max = 300) => {
  if (v === undefined || v === null) return null;
  const s = String(v).trim();
  return s ? s.slice(0, max) : null;
};

function dataOuNulo(v, campo, erros) {
  if (v === undefined || v === null || v === '') return null;
  if (!D.valida(String(v))) { erros.push(`${campo} invalida`); return null; }
  return String(v);
}

function boolOuNulo(v) {
  if (v === true || v === 'true' || v === 1 || v === '1' || v === 'sim') return true;
  if (v === false || v === 'false' || v === 0 || v === '0' || v === 'nao') return false;
  return null;
}

function valorOuNulo(v, erros) {
  if (v === undefined || v === null || v === '') return null;
  const x = typeof v === 'number' ? v : parseFloat(String(v).replace(/\./g, '').replace(',', '.'));
  if (!Number.isFinite(x) || x < 0) { erros.push('valor invalido'); return null; }
  return Math.round(x * 100) / 100;
}

const aw = (fn) => (req, res) => fn(req, res).catch((e) => {
  console.error('Erro na rota', req.method, req.path, e.message);
  res.status(500).json({ erro: 'falha interna' });
});

/* ---------------- sessao ---------------- */

router.post('/login', aw(auth.login));
router.post('/logout', aw(auth.logout));

router.get('/eu', aw(async (req, res) => {
  const u = await auth.usuarioDaRequisicao(req);
  if (!u) return res.status(401).json({ erro: 'sem sessao' });
  res.json({ usuario: { login: u.login, nome: u.nome }, hoje: D.hoje() });
}));

/* ---------------- pacientes ---------------- */

router.get('/pacientes', auth.exigeLogin, aw(async (req, res) => {
  const cond = [];
  const vals = [];

  if (req.query.busca) {
    vals.push('%' + String(req.query.busca).trim() + '%');
    cond.push(`(nome ILIKE $${vals.length} OR telefone ILIKE $${vals.length})`);
  }
  if (req.query.status && M.STATUS.includes(req.query.status)) {
    vals.push(req.query.status);
    cond.push(`status = $${vals.length}`);
  }
  if (req.query.origem && M.ORIGENS.includes(req.query.origem)) {
    vals.push(req.query.origem);
    cond.push(`origem = $${vals.length}`);
  }

  const limite = Math.min(500, Math.max(1, parseInt(req.query.limite, 10) || 200));
  const where = cond.length ? 'WHERE ' + cond.join(' AND ') : '';
  const { rows } = await q(
    `SELECT * FROM pacientes ${where} ORDER BY COALESCE(data_consulta, data_contato) DESC, id DESC LIMIT ${limite}`,
    vals
  );
  res.json({ pacientes: rows.map(limpaPaciente), total: rows.length });
}));

router.post('/pacientes', auth.exigeLogin, aw(async (req, res) => {
  const b = req.body || {};
  const erros = [];

  const nome = textoOuNulo(b.nome, 120);
  if (!nome) erros.push('nome obrigatorio');

  const origem = String(b.origem || '').trim().toLowerCase();
  if (!M.ORIGENS.includes(origem)) erros.push('origem invalida');

  const dataContato = b.data_contato ? dataOuNulo(b.data_contato, 'data_contato', erros) : D.hoje();
  const dataConsulta = dataOuNulo(b.data_consulta, 'data_consulta', erros);
  const dataRetorno  = dataOuNulo(b.data_retorno, 'data_retorno', erros);
  const valor = valorOuNulo(b.valor, erros);
  if (erros.length) return res.status(400).json({ erro: erros.join('; ') });

  const base = {
    compareceu: boolOuNulo(b.compareceu),
    fechou: boolOuNulo(b.fechou),
    data_consulta: dataConsulta,
    status: b.status
  };

  const { rows } = await q(
    `INSERT INTO pacientes
       (nome, telefone, data_contato, origem, procedimento_interesse, status,
        data_consulta, compareceu, fechou, procedimento_fechado, valor, data_retorno, observacao)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING *`,
    [nome, textoOuNulo(b.telefone, 40), dataContato, origem, textoOuNulo(b.procedimento_interesse, 120),
     statusDerivado(base), dataConsulta, base.compareceu, base.fechou,
     textoOuNulo(b.procedimento_fechado, 120), valor, dataRetorno, textoOuNulo(b.observacao, 1000)]
  );
  res.status(201).json({ paciente: limpaPaciente(rows[0]) });
}));

router.patch('/pacientes/:id', auth.exigeLogin, aw(async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!Number.isInteger(id)) return res.status(400).json({ erro: 'id invalido' });

  const atual = (await q('SELECT * FROM pacientes WHERE id = $1', [id])).rows[0];
  if (!atual) return res.status(404).json({ erro: 'paciente nao encontrado' });

  const b = req.body || {};
  const erros = [];
  const set = [];
  const vals = [];
  const push = (col, v) => { vals.push(v); set.push(`${col} = $${vals.length}`); };

  if (b.nome !== undefined) {
    const nome = textoOuNulo(b.nome, 120);
    if (!nome) erros.push('nome nao pode ficar vazio'); else push('nome', nome);
  }
  if (b.telefone !== undefined) push('telefone', textoOuNulo(b.telefone, 40));
  if (b.origem !== undefined) {
    const o = String(b.origem).trim().toLowerCase();
    if (!M.ORIGENS.includes(o)) erros.push('origem invalida'); else push('origem', o);
  }
  if (b.procedimento_interesse !== undefined) push('procedimento_interesse', textoOuNulo(b.procedimento_interesse, 120));
  if (b.procedimento_fechado !== undefined) push('procedimento_fechado', textoOuNulo(b.procedimento_fechado, 120));
  if (b.observacao !== undefined) push('observacao', textoOuNulo(b.observacao, 1000));
  if (b.data_contato !== undefined) {
    const d = dataOuNulo(b.data_contato, 'data_contato', erros);
    if (d) push('data_contato', d);
  }
  if (b.data_consulta !== undefined) push('data_consulta', dataOuNulo(b.data_consulta, 'data_consulta', erros));
  if (b.data_retorno !== undefined)  push('data_retorno',  dataOuNulo(b.data_retorno, 'data_retorno', erros));
  if (b.compareceu !== undefined) push('compareceu', boolOuNulo(b.compareceu));
  if (b.fechou !== undefined) push('fechou', boolOuNulo(b.fechou));
  if (b.valor !== undefined) push('valor', valorOuNulo(b.valor, erros));
  if (erros.length) return res.status(400).json({ erro: erros.join('; ') });

  const futuro = {
    compareceu: b.compareceu !== undefined ? boolOuNulo(b.compareceu) : atual.compareceu,
    fechou:     b.fechou     !== undefined ? boolOuNulo(b.fechou)     : atual.fechou,
    data_consulta: b.data_consulta !== undefined
      ? dataOuNulo(b.data_consulta, 'data_consulta', []) : atual.data_consulta,
    status: b.status !== undefined ? b.status : atual.status
  };
  push('status', statusDerivado(futuro));
  set.push('atualizado_em = now()');

  vals.push(id);
  const { rows } = await q(`UPDATE pacientes SET ${set.join(', ')} WHERE id = $${vals.length} RETURNING *`, vals);
  res.json({ paciente: limpaPaciente(rows[0]) });
}));

/** Aba Hoje: dois toques para resolver a consulta. */
router.post('/pacientes/:id/acao', auth.exigeLogin, aw(async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const acao = String((req.body || {}).acao || '');
  if (!Number.isInteger(id)) return res.status(400).json({ erro: 'id invalido' });

  const atual = (await q('SELECT * FROM pacientes WHERE id = $1', [id])).rows[0];
  if (!atual) return res.status(404).json({ erro: 'paciente nao encontrado' });

  const erros = [];
  let compareceu = atual.compareceu, fechou = atual.fechou;
  let valor = atual.valor, procedimento = atual.procedimento_fechado;

  if (acao === 'compareceu') { compareceu = true; }
  else if (acao === 'faltou') { compareceu = false; fechou = null; }
  else if (acao === 'fechou') {
    compareceu = true; fechou = true;
    valor = valorOuNulo((req.body || {}).valor, erros);
    if (valor === null) erros.push('informe o valor fechado');
    procedimento = textoOuNulo((req.body || {}).procedimento_fechado, 120);
  }
  else if (acao === 'nao_fechou') { compareceu = true; fechou = false; }
  else erros.push('acao invalida');

  if (erros.length) return res.status(400).json({ erro: erros.join('; ') });

  const status = statusDerivado({ compareceu, fechou, data_consulta: atual.data_consulta });
  const { rows } = await q(
    `UPDATE pacientes SET compareceu=$1, fechou=$2, valor=$3, procedimento_fechado=$4,
            status=$5, atualizado_em=now() WHERE id=$6 RETURNING *`,
    [compareceu, fechou, valor, procedimento, status, id]
  );
  res.json({ paciente: limpaPaciente(rows[0]) });
}));

/** Consultas marcadas para uma data (padrao: hoje). */
router.get('/hoje', auth.exigeLogin, aw(async (req, res) => {
  const data = D.valida(req.query.data) ? req.query.data : D.hoje();
  const { rows } = await q(
    'SELECT * FROM pacientes WHERE data_consulta = $1 ORDER BY (compareceu IS NOT NULL), nome', [data]
  );
  res.json({ data, consultas: rows.map(limpaPaciente) });
}));

/* ---------------- dias (investimento e leads do trafego) ---------------- */

router.get('/dias', auth.exigeLogin, aw(async (req, res) => {
  const ate = D.valida(req.query.ate) ? req.query.ate : D.hoje();
  const de  = D.valida(req.query.de)  ? req.query.de  : D.soma(ate, -29);
  const { rows } = await q(
    'SELECT data, investimento::float, leads_meta FROM dias WHERE data BETWEEN $1 AND $2 ORDER BY data DESC',
    [de, ate]
  );
  res.json({ de, ate, dias: rows.map((r) => ({ data: iso(r.data), investimento: Number(r.investimento), leads_meta: r.leads_meta })) });
}));

router.put('/dias/:data', auth.exigeLogin, aw(async (req, res) => {
  const data = req.params.data;
  if (!D.valida(data)) return res.status(400).json({ erro: 'data invalida' });

  const erros = [];
  const investimento = valorOuNulo((req.body || {}).investimento, erros) || 0;
  const leadsBruto = (req.body || {}).leads_meta;
  const leads = parseInt(leadsBruto, 10);
  if (leadsBruto !== undefined && leadsBruto !== '' && (!Number.isInteger(leads) || leads < 0)) erros.push('leads invalidos');
  if (erros.length) return res.status(400).json({ erro: erros.join('; ') });

  const { rows } = await q(
    `INSERT INTO dias (data, investimento, leads_meta, atualizado_em)
     VALUES ($1,$2,$3,now())
     ON CONFLICT (data) DO UPDATE SET investimento=EXCLUDED.investimento,
       leads_meta=EXCLUDED.leads_meta, atualizado_em=now()
     RETURNING data, investimento::float, leads_meta`,
    [data, investimento, Number.isInteger(leads) && leads >= 0 ? leads : 0]
  );
  res.json({ dia: { data: iso(rows[0].data), investimento: Number(rows[0].investimento), leads_meta: rows[0].leads_meta } });
}));

/* ---------------- config ---------------- */

router.get('/config', auth.exigeLogin, aw(async (req, res) => res.json({ config: await lerConfig() })));

router.put('/config', auth.exigeLogin, aw(async (req, res) => {
  const permitidas = ['meta_mes', 'ticket_alvo', 'valor_consulta', 'meta_agendamento',
                      'meta_comparecimento', 'meta_fechamento', 'meta_cpl', 'anotacao'];
  const b = req.body || {};
  for (const k of permitidas) {
    if (b[k] === undefined) continue;
    const v = k === 'anotacao' ? String(b[k]).slice(0, 300) : num(b[k], null);
    if (k !== 'anotacao' && (v === null || v < 0)) return res.status(400).json({ erro: `${k} invalido` });
    await gravarConfig(k, v);
  }
  res.json({ config: await lerConfig() });
}));

/** Migra meta e anotacao que estavam no localStorage, uma unica vez. */
router.post('/migrar-local', auth.exigeLogin, aw(async (req, res) => {
  const cfg = await lerConfig();
  if (cfg.migrado_local === '1') return res.json({ migrado: false, motivo: 'ja migrado' });

  const b = req.body || {};
  const aplicou = [];
  const meta = num(b.meta, null);
  if (meta !== null && meta > 0) { await gravarConfig('meta_mes', meta); aplicou.push('meta_mes'); }
  if (typeof b.anotacao === 'string' && b.anotacao.trim()) {
    await gravarConfig('anotacao', b.anotacao.slice(0, 300)); aplicou.push('anotacao');
  }
  await gravarConfig('migrado_local', '1');
  res.json({ migrado: true, aplicou });
}));

/* ---------------- painel ---------------- */

async function montaPainel(data) {
  const ontem = D.soma(data, -1);
  const sete = D.ultimosDias(data, 7);
  const [dOntem, d7, funil, origens, meta, retornos, preenchido, cfg] = await Promise.all([
    M.periodo(ontem, ontem),
    M.periodo(sete.de, sete.ate),
    M.funilMes(data),
    M.porOrigem(D.inicioMes(data), D.fimMes(data)),
    M.metaDoMes(data),
    M.retornosProximos(data, 7, false),
    M.diaPreenchido(ontem),
    lerConfig()
  ]);
  return {
    data, ontem,
    periodos: { ontem: dOntem, sete_dias: d7, mes: funil.mes },
    funil: funil.etapas,
    origens, meta, retornos,
    ontem_preenchido: preenchido,
    config: cfg,
    metas_taxa: {
      agendamento: num(cfg.meta_agendamento, 5),
      comparecimento: num(cfg.meta_comparecimento, 80),
      fechamento: num(cfg.meta_fechamento, 70),
      cpl: num(cfg.meta_cpl, 18),
      ticket: num(cfg.ticket_alvo, 8000)
    }
  };
}

router.get('/painel', auth.exigeLogin, aw(async (req, res) => {
  const data = D.valida(req.query.data) ? req.query.data : D.hoje();
  res.json(await montaPainel(data));
}));

/** Faturamento fechado por mes, para o grafico 'Mes a mes'. */
router.get('/meses', auth.exigeLogin, aw(async (req, res) => {
  const ate = D.valida(req.query.ate) ? req.query.ate : D.hoje();
  const quantos = Math.min(24, Math.max(2, parseInt(req.query.n, 10) || 6));
  const inicio = D.inicioMes(D.soma(D.inicioMes(ate), -((quantos - 1) * 28 + 3)));

  const { rows } = await q(
    `SELECT to_char(date_trunc('month', data_consulta), 'YYYY-MM') AS mes,
            COALESCE(SUM(valor) FILTER (WHERE fechou), 0)::float    AS faturamento,
            COUNT(*) FILTER (WHERE fechou)::int                     AS fechamentos
       FROM pacientes
      WHERE data_consulta BETWEEN $1 AND $2
      GROUP BY 1 ORDER BY 1`,
    [inicio, D.fimMes(ate)]
  );

  const porMes = {};
  for (const r of rows) porMes[r.mes] = r;

  // Devolve a serie completa, inclusive os meses sem nada lancado.
  const serie = [];
  let cursor = D.inicioMes(ate);
  for (let i = 0; i < quantos; i++) {
    const chave = cursor.slice(0, 7);
    const achado = porMes[chave];
    serie.unshift({
      mes: chave,
      faturamento: achado ? achado.faturamento : 0,
      fechamentos: achado ? achado.fechamentos : 0,
      vazio: !achado
    });
    cursor = D.inicioMes(D.soma(cursor, -1));
  }
  res.json({ meses: serie });
}));

/** Link so de leitura: mesmas taxas, sem nome e sem telefone. */
router.get('/taxas-publicas', auth.exigeTokenPublico, aw(async (req, res) => {
  const data = D.valida(req.query.data) ? req.query.data : D.hoje();
  const p = await montaPainel(data);
  delete p.retornos;
  delete p.config;
  res.json(p);
}));

/* ---------------- resumo da manha ---------------- */

router.get('/resumo', auth.exigeTokenResumo, aw(async (req, res) => {
  const data = D.valida(req.query.data) ? req.query.data : D.soma(D.hoje(), -1);
  const sete = D.ultimosDias(data, 7);

  const [dia, d7, mes, meta, origens, retornos, preenchido] = await Promise.all([
    M.periodo(data, data),
    M.periodo(sete.de, sete.ate),
    M.periodo(D.inicioMes(data), D.fimMes(data)),
    M.metaDoMes(data),
    M.porOrigem(D.inicioMes(data), D.fimMes(data)),
    M.retornosProximos(D.hoje(), 7, true),
    M.diaPreenchido(data)
  ]);

  res.json({
    data,
    gerado_em: new Date().toISOString(),
    fuso: D.TZ,
    preenchido: preenchido.preenchido,
    detalhe_preenchimento: preenchido,
    dia,
    sete_dias: d7,
    mes,
    meta,
    origens,
    retornos_proximos_7_dias: retornos,
    definicoes: {
      taxa_agendamento: 'agendados / leads do periodo (coorte por data de contato)',
      taxa_comparecimento: 'compareceram / consultas ja resolvidas',
      taxa_comparecimento_sobre_marcadas: 'compareceram / todas as consultas marcadas no periodo',
      taxa_fechamento: 'fecharam / compareceram',
      taxa_fechamento_sobre_consultas: 'fecharam / todas as consultas do periodo',
      ticket_medio: 'faturamento / fechamentos',
      cpl: 'investimento / leads do trafego lancados',
      custo_agendamento: 'investimento / agendamentos de origem trafego',
      cac: 'investimento / fechamentos de origem trafego',
      retorno_trafego: 'faturamento de origem trafego / investimento',
      faturamento: 'soma dos fechamentos; a consulta avulsa fica em faturamento_consultas'
    },
    observacao: 'A taxa de agendamento e de coorte: leads do periodo que marcaram consulta. '
      + 'Os dias mais recentes ainda sobem conforme leads antigos agendam. '
      + 'Comparecimento e fechamento vem em dois pares: veja definicoes.'
  });
}));

/* ---------------- CSV (copia de seguranca) ---------------- */

const csvCampo = (v) => {
  if (v === null || v === undefined) return '';
  const s = String(v);
  // Prefixo no sinal evita que a planilha interprete o texto como formula.
  const seguro = /^[=+\-@\t\r]/.test(s) ? "'" + s : s;
  return /[",;\n\r]/.test(seguro) ? '"' + seguro.replace(/"/g, '""') + '"' : seguro;
};

router.get('/csv', auth.exigeLogin, aw(async (req, res) => {
  const { rows } = await q('SELECT * FROM pacientes ORDER BY data_contato, id');
  const cab = ['Nome', 'Telefone', 'Data do contato', 'Origem', 'Procedimento de interesse',
    'Status', 'Data da consulta', 'Compareceu?', 'Fechou?', 'Procedimento fechado',
    'Valor (R$)', 'Retorno (data)', 'Observação'];
  const simNao = (b) => (b === true ? 'Sim' : b === false ? 'Não' : '');

  const linhas = [cab.map(csvCampo).join(';')];
  for (const r of rows) {
    linhas.push([
      r.nome, r.telefone, iso(r.data_contato), r.origem, r.procedimento_interesse, r.status,
      iso(r.data_consulta), simNao(r.compareceu), simNao(r.fechou), r.procedimento_fechado,
      r.valor === null ? '' : String(Number(r.valor).toFixed(2)).replace('.', ','),
      iso(r.data_retorno), r.observacao
    ].map(csvCampo).join(';'));
  }

  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="pacientes-${D.hoje()}.csv"`);
  res.send('﻿' + linhas.join('\r\n'));  // BOM para o Excel abrir com acento certo
}));

module.exports = router;
