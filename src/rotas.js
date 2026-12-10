'use strict';

const express = require('express');
const { q, lerConfig, gravarConfig, num } = require('./db');
const auth = require('./auth');
const M = require('./metricas');
const D = require('./datas');
const { anota } = require('./crm');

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
    hora_consulta: p.hora_consulta ? String(p.hora_consulta).slice(0, 5) : null,
    confirmado: p.confirmado,
    remarcacoes: p.remarcacoes || 0,
    indicado_por: p.indicado_por,
    data_nascimento: iso(p.data_nascimento),
    data_fechamento: iso(p.data_fechamento),
    sessoes_contratadas: p.sessoes_contratadas,
    sessoes_feitas: p.sessoes_feitas || 0,
    resolvido_por: p.resolvido_por,
    crm_status: p.crm_status,
    fu_feitos: p.fu_feitos || 0,
    proximo_contato: iso(p.proximo_contato),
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
  if (p.data_consulta && p.confirmado === true) return 'confirmado';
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

function horaOuNulo(v, erros) {
  if (v === undefined || v === null || v === '') return null;
  const m = /^([01]\d|2[0-3]):([0-5]\d)/.exec(String(v));
  if (!m) { erros.push('hora invalida'); return null; }
  return m[1] + ':' + m[2];
}

function inteiroOuNulo(v, campo, erros) {
  if (v === undefined || v === null || v === '') return null;
  const x = parseInt(v, 10);
  if (!Number.isInteger(x) || x < 0 || x > 999) { erros.push(campo + ' invalido'); return null; }
  return x;
}

const quem = (req) => (req.usuario && req.usuario.login) || null;

/** Venda feita na Hoje: conta no dia da consulta, ou hoje se a consulta e futura. */
function dataDaVenda(dataConsulta) {
  const h = D.hoje();
  const c = iso(dataConsulta);
  return c && c <= h ? c : h;
}

/** Procedimento do catalogo pelo nome, sem diferenca de maiuscula. */
async function doCatalogo(nome) {
  if (!nome) return null;
  const { rows } = await q('SELECT * FROM procedimentos WHERE lower(nome) = lower($1) LIMIT 1', [String(nome).trim()]);
  return rows[0] || null;
}

/** Retorno e pacote saem do catalogo quando ninguem preencheu na mao. */
async function aplicaCatalogo(id, procedimento, dataVenda) {
  const cat = await doCatalogo(procedimento);
  if (!cat) return;
  if (cat.retorno_dias) {
    await q('UPDATE pacientes SET data_retorno = $1 WHERE id = $2 AND data_retorno IS NULL',
      [D.soma(dataVenda, cat.retorno_dias), id]);
  }
  if (cat.sessoes > 1) {
    await q('UPDATE pacientes SET sessoes_contratadas = $1 WHERE id = $2 AND sessoes_contratadas IS NULL',
      [cat.sessoes, id]);
  }
}

async function registraRecebimento(req, pacienteId, data, valor, forma, descricao) {
  await q(
    `INSERT INTO recebimentos (paciente_id, data, valor, forma, descricao, criado_por)
     VALUES ($1,$2,$3,$4,$5,$6)`,
    [pacienteId, data, valor, textoOuNulo(forma, 40), textoOuNulo(descricao, 200), quem(req)]
  );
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
    cond.push(`(nome ILIKE $${vals.length} OR telefone ILIKE $${vals.length} OR indicado_por ILIKE $${vals.length})`);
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
  const nascimento   = dataOuNulo(b.data_nascimento, 'data_nascimento', erros);
  const hora = horaOuNulo(b.hora_consulta, erros);
  const valor = valorOuNulo(b.valor, erros);
  const indicadoPor = textoOuNulo(b.indicado_por, 120);
  if (origem === 'indicacao' && !indicadoPor) erros.push('diga quem indicou');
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
        data_consulta, compareceu, fechou, procedimento_fechado, valor, data_retorno, observacao,
        hora_consulta, indicado_por, data_nascimento, data_fechamento, crm_status, proximo_contato)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19) RETURNING *`,
    [nome, textoOuNulo(b.telefone, 40), dataContato, origem, textoOuNulo(b.procedimento_interesse, 120),
     statusDerivado(base), dataConsulta, base.compareceu, base.fechou,
     textoOuNulo(b.procedimento_fechado, 120), valor, dataRetorno, textoOuNulo(b.observacao, 1000),
     hora, indicadoPor, nascimento, base.fechou ? dataDaVenda(dataConsulta) : null,
     dataConsulta ? 'agendada' : 'novo', dataConsulta ? null : dataContato]
  );
  await anota(rows[0].id, dataContato, 'Cadastrado' + (dataConsulta ? ' com consulta marcada' : '') +
    (rows[0].procedimento_interesse ? ', interesse em ' + rows[0].procedimento_interesse : ''), quem(req));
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
  if (b.indicado_por !== undefined) push('indicado_por', textoOuNulo(b.indicado_por, 120));
  if (b.data_nascimento !== undefined) push('data_nascimento', dataOuNulo(b.data_nascimento, 'data_nascimento', erros));
  if (b.hora_consulta !== undefined) push('hora_consulta', horaOuNulo(b.hora_consulta, erros));
  if (b.data_fechamento !== undefined) {
    const d = dataOuNulo(b.data_fechamento, 'data_fechamento', erros);
    if (d) push('data_fechamento', d);
  }
  if (b.sessoes_contratadas !== undefined) push('sessoes_contratadas', inteiroOuNulo(b.sessoes_contratadas, 'sessoes', erros));
  if (b.sessoes_feitas !== undefined) push('sessoes_feitas', inteiroOuNulo(b.sessoes_feitas, 'sessoes feitas', erros) || 0);
  if (b.data_consulta !== undefined && iso(atual.data_consulta) !== (b.data_consulta || null)) {
    push('confirmado', null);   // consulta mudou de dia: a confirmacao antiga nao vale
    if (b.data_consulta) { push('crm_status', 'agendada'); push('proximo_contato', null); }
  }
  const origemFinal = b.origem !== undefined ? String(b.origem).trim().toLowerCase() : atual.origem;
  const indicadoFinal = b.indicado_por !== undefined ? textoOuNulo(b.indicado_por, 120) : atual.indicado_por;
  if (origemFinal === 'indicacao' && !indicadoFinal) erros.push('diga quem indicou');
  if (erros.length) return res.status(400).json({ erro: erros.join('; ') });

  const futuro = {
    compareceu: b.compareceu !== undefined ? boolOuNulo(b.compareceu) : atual.compareceu,
    fechou:     b.fechou     !== undefined ? boolOuNulo(b.fechou)     : atual.fechou,
    data_consulta: b.data_consulta !== undefined
      ? dataOuNulo(b.data_consulta, 'data_consulta', []) : atual.data_consulta,
    status: b.status !== undefined ? b.status : atual.status,
    confirmado: b.data_consulta !== undefined && iso(atual.data_consulta) !== (b.data_consulta || null)
      ? null : atual.confirmado
  };
  // Marcou fechou na ficha: a venda ganha data se ainda nao tinha.
  if (futuro.fechou === true && !atual.data_fechamento && b.data_fechamento === undefined) {
    push('data_fechamento', dataDaVenda(futuro.data_consulta));
  }
  if (futuro.fechou !== true && atual.fechou === true) push('data_fechamento', null);
  push('status', statusDerivado(futuro));
  set.push('atualizado_em = now()');

  vals.push(id);
  const { rows } = await q(`UPDATE pacientes SET ${set.join(', ')} WHERE id = $${vals.length} RETURNING *`, vals);
  res.json({ paciente: limpaPaciente(rows[0]) });
}));

/**
 * Aba Hoje: um toque por paciente.
 *  confirmou  -> confirmado
 *  compareceu -> veio (o resultado da venda fica para depois)
 *  faltou     -> faltou
 *  remarcou   -> nova data (e hora); volta a ser agendado, conta uma remarcacao
 *  fechou     -> veio e fechou: valor, procedimento e, se entrou dinheiro, o recebido
 *  nao_fechou -> veio e nao fechou: opcionalmente abre o orcamento com proximo contato
 *  desfazer   -> limpa o resultado (veio, faltou, fechou) para marcar de novo
 */
router.post('/pacientes/:id/acao', auth.exigeLogin, aw(async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const b = req.body || {};
  const acao = String(b.acao || '');
  if (!Number.isInteger(id)) return res.status(400).json({ erro: 'id invalido' });

  const atual = (await q('SELECT * FROM pacientes WHERE id = $1', [id])).rows[0];
  if (!atual) return res.status(404).json({ erro: 'paciente nao encontrado' });

  const erros = [];
  const x = {
    compareceu: atual.compareceu, fechou: atual.fechou, confirmado: atual.confirmado,
    valor: atual.valor, procedimento_fechado: atual.procedimento_fechado,
    data_consulta: iso(atual.data_consulta), hora_consulta: atual.hora_consulta,
    data_fechamento: iso(atual.data_fechamento), remarcacoes: atual.remarcacoes || 0
  };
  let recebido = null, orcamento = null;

  if (acao === 'confirmou') { x.confirmado = true; }
  else if (acao === 'compareceu') { x.compareceu = true; }
  else if (acao === 'faltou') { x.compareceu = false; x.fechou = null; x.data_fechamento = null; }
  else if (acao === 'remarcou') {
    const nova = dataOuNulo(b.data_consulta, 'nova data', erros);
    if (!nova) erros.push('informe a nova data');
    x.data_consulta = nova;
    x.hora_consulta = horaOuNulo(b.hora_consulta, erros);
    x.confirmado = null; x.compareceu = null; x.fechou = null; x.data_fechamento = null;
    x.remarcacoes += 1;
  }
  else if (acao === 'fechou') {
    x.compareceu = true; x.fechou = true;
    x.valor = valorOuNulo(b.valor, erros);
    if (x.valor === null) erros.push('informe o valor fechado');
    x.procedimento_fechado = textoOuNulo(b.procedimento_fechado, 120);
    x.data_fechamento = x.data_fechamento || dataDaVenda(x.data_consulta);
    recebido = valorOuNulo(b.recebido, erros);
  }
  else if (acao === 'nao_fechou') {
    x.compareceu = true; x.fechou = false; x.data_fechamento = null;
    if (b.orcamento) {
      const o = b.orcamento;
      orcamento = {
        procedimento: textoOuNulo(o.procedimento, 120),
        valor: valorOuNulo(o.valor, erros),
        proximo_contato: dataOuNulo(o.proximo_contato, 'proximo contato', erros)
      };
    }
  }
  else if (acao === 'desfazer') { x.compareceu = null; x.fechou = null; x.data_fechamento = null; }
  else erros.push('acao invalida');

  if (erros.length) return res.status(400).json({ erro: erros.join('; ') });

  const status = statusDerivado(x);
  const { rows } = await q(
    `UPDATE pacientes SET compareceu=$1, fechou=$2, valor=$3, procedimento_fechado=$4, status=$5,
            confirmado=$6, data_consulta=$7, hora_consulta=$8, data_fechamento=$9, remarcacoes=$10,
            resolvido_por=$11, crm_status = CASE WHEN $7::date IS NOT NULL THEN 'agendada' ELSE crm_status END,
            atualizado_em=now()
      WHERE id=$12 RETURNING *`,
    [x.compareceu, x.fechou, x.valor, x.procedimento_fechado, status, x.confirmado, x.data_consulta,
     x.hora_consulta, x.data_fechamento, x.remarcacoes, quem(req), id]
  );

  if (acao === 'fechou') {
    await aplicaCatalogo(id, x.procedimento_fechado, x.data_fechamento);
    if (recebido) await registraRecebimento(req, id, D.hoje(), recebido, b.forma, 'Entrada no fechamento');
  }
  if (orcamento && (orcamento.procedimento || orcamento.valor || orcamento.proximo_contato)) {
    await q(
      `INSERT INTO oportunidades (paciente_id, procedimento, valor, status, proximo_contato, criado_por)
       VALUES ($1,$2,$3,'follow_up',$4,$5)`,
      [id, orcamento.procedimento, orcamento.valor, orcamento.proximo_contato || D.soma(D.hoje(), 2), quem(req)]
    );
  }
  const final = (await q('SELECT * FROM pacientes WHERE id = $1', [id])).rows[0] || rows[0];
  res.json({ paciente: limpaPaciente(final) });
}));

/** Pacote: uma sessao feita (ou desfeita, com delta -1). */
router.post('/pacientes/:id/sessao', auth.exigeLogin, aw(async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const delta = (req.body || {}).delta === -1 ? -1 : 1;
  const { rows } = await q(
    `UPDATE pacientes SET sessoes_feitas = GREATEST(0, LEAST(COALESCE(sessoes_contratadas, 999), sessoes_feitas + $1)),
            atualizado_em = now() WHERE id = $2 RETURNING *`, [delta, id]);
  if (!rows[0]) return res.status(404).json({ erro: 'paciente nao encontrado' });
  res.json({ paciente: limpaPaciente(rows[0]) });
}));

/** Ficha completa: paciente, orcamentos e recebimentos. */
router.get('/pacientes/:id', auth.exigeLogin, aw(async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!Number.isInteger(id)) return res.status(400).json({ erro: 'id invalido' });
  const p = (await q('SELECT * FROM pacientes WHERE id = $1', [id])).rows[0];
  if (!p) return res.status(404).json({ erro: 'paciente nao encontrado' });
  const [opos, recs, hist] = await Promise.all([
    q('SELECT * FROM oportunidades WHERE paciente_id = $1 ORDER BY criado_em DESC', [id]),
    q('SELECT * FROM recebimentos WHERE paciente_id = $1 ORDER BY data DESC, id DESC', [id]),
    q('SELECT * FROM historico WHERE paciente_id = $1 ORDER BY data DESC, id DESC', [id])
  ]);
  res.json({
    paciente: limpaPaciente(p),
    oportunidades: opos.rows.map(limpaOportunidade),
    recebimentos: recs.rows.map(limpaRecebimento),
    historico: hist.rows.map((h) => ({ id: h.id, data: iso(h.data), texto: h.texto, autor: h.autor }))
  });
}));

/** Excluir lead ou paciente (cadastro errado ou repetido). Recebimentos ficam, sem o nome. */
router.delete('/pacientes/:id', auth.exigeLogin, aw(async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!Number.isInteger(id)) return res.status(400).json({ erro: 'id invalido' });
  const { rows } = await q('DELETE FROM pacientes WHERE id = $1 RETURNING nome', [id]);
  if (!rows[0]) return res.status(404).json({ erro: 'paciente nao encontrado' });
  console.log('Paciente ' + id + ' excluido por ' + quem(req));
  res.json({ ok: true });
}));

/* ---------------- oportunidades (orcamento e follow-up) ---------------- */

function limpaOportunidade(o) {
  return {
    id: o.id, paciente_id: o.paciente_id, nome: o.nome, telefone: o.telefone,
    procedimento: o.procedimento,
    valor: o.valor === null || o.valor === undefined ? null : Number(o.valor),
    status: o.status, motivo_perda: o.motivo_perda,
    proximo_contato: iso(o.proximo_contato), data_fechamento: iso(o.data_fechamento),
    criado_por: o.criado_por, criado_em: o.criado_em
  };
}

function limpaRecebimento(r) {
  return {
    id: r.id, paciente_id: r.paciente_id, nome: r.nome, data: iso(r.data), valor: Number(r.valor),
    forma: r.forma, descricao: r.descricao, criado_por: r.criado_por
  };
}

router.post('/oportunidades', auth.exigeLogin, aw(async (req, res) => {
  const b = req.body || {};
  const erros = [];
  const pid = parseInt(b.paciente_id, 10);
  if (!Number.isInteger(pid)) erros.push('paciente invalido');
  const valor = valorOuNulo(b.valor, erros);
  const proximo = dataOuNulo(b.proximo_contato, 'proximo contato', erros);
  if (erros.length) return res.status(400).json({ erro: erros.join('; ') });
  const { rows } = await q(
    `INSERT INTO oportunidades (paciente_id, procedimento, valor, status, proximo_contato, criado_por)
     VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
    [pid, textoOuNulo(b.procedimento, 120), valor, proximo ? 'follow_up' : 'em_aberto', proximo, quem(req)]
  );
  res.status(201).json({ oportunidade: limpaOportunidade(rows[0]) });
}));

/**
 * Muda o orcamento. Fechou vira venda: se o paciente ainda nao tinha fechado,
 * ele passa a fechado com esse valor (entra no funil); se ja tinha, a venda
 * conta pela propria oportunidade, na data de hoje.
 */
router.patch('/oportunidades/:id', auth.exigeLogin, aw(async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const atual = (await q('SELECT * FROM oportunidades WHERE id = $1', [id])).rows[0];
  if (!atual) return res.status(404).json({ erro: 'orcamento nao encontrado' });

  const b = req.body || {};
  const erros = [];
  const novo = {
    procedimento: b.procedimento !== undefined ? textoOuNulo(b.procedimento, 120) : atual.procedimento,
    valor: b.valor !== undefined ? valorOuNulo(b.valor, erros) : atual.valor,
    status: b.status !== undefined ? String(b.status) : atual.status,
    motivo_perda: b.motivo_perda !== undefined ? textoOuNulo(b.motivo_perda, 200) : atual.motivo_perda,
    proximo_contato: b.proximo_contato !== undefined ? dataOuNulo(b.proximo_contato, 'proximo contato', erros) : iso(atual.proximo_contato)
  };
  if (!M.STATUS_OPORTUNIDADE.includes(novo.status)) erros.push('status invalido');
  if (novo.status === 'perdeu' && !novo.motivo_perda) erros.push('diga o motivo da perda');
  if (novo.status === 'fechou' && !(Number(novo.valor) > 0)) erros.push('informe o valor fechado');
  const recebido = valorOuNulo(b.recebido, erros);
  if (erros.length) return res.status(400).json({ erro: erros.join('; ') });

  let contaVenda = atual.conta_venda;
  let dataFech = iso(atual.data_fechamento);
  const fechandoAgora = novo.status === 'fechou' && atual.status !== 'fechou';

  if (fechandoAgora) {
    dataFech = D.hoje();
    const p = (await q('SELECT * FROM pacientes WHERE id = $1', [atual.paciente_id])).rows[0];
    if (p && p.fechou !== true) {
      contaVenda = false;
      await q(
        `UPDATE pacientes SET fechou = true, compareceu = COALESCE(compareceu, true), valor = $1,
                procedimento_fechado = $2, data_fechamento = $3, status = 'fechou',
                resolvido_por = $4, atualizado_em = now() WHERE id = $5`,
        [novo.valor, novo.procedimento, dataFech, quem(req), atual.paciente_id]
      );
      await aplicaCatalogo(atual.paciente_id, novo.procedimento, dataFech);
    } else {
      contaVenda = true;
    }
  } else if (novo.status !== 'fechou' && atual.status === 'fechou') {
    // Reabriu um fechamento: desfaz a venda que ele tinha criado.
    if (!atual.conta_venda) {
      await q(
        `UPDATE pacientes SET fechou = false, data_fechamento = NULL, status = 'nao_fechou', atualizado_em = now()
          WHERE id = $1 AND fechou`, [atual.paciente_id]);
    }
    contaVenda = false;
    dataFech = null;
  }

  const { rows } = await q(
    `UPDATE oportunidades SET procedimento=$1, valor=$2, status=$3, motivo_perda=$4, proximo_contato=$5,
            data_fechamento=$6, conta_venda=$7, atualizado_em=now() WHERE id=$8 RETURNING *`,
    [novo.procedimento, novo.valor, novo.status, novo.status === 'perdeu' ? novo.motivo_perda : null,
     ['fechou', 'perdeu'].includes(novo.status) ? null : novo.proximo_contato, dataFech, contaVenda, id]
  );
  if (fechandoAgora && recebido) {
    await registraRecebimento(req, atual.paciente_id, D.hoje(), recebido, b.forma, 'Entrada no fechamento do orçamento');
  }
  res.json({ oportunidade: limpaOportunidade(rows[0]) });
}));

/* ---------------- recebimentos (dinheiro que entrou) ---------------- */

router.get('/recebimentos', auth.exigeLogin, aw(async (req, res) => {
  const ate = D.valida(req.query.ate) ? req.query.ate : D.hoje();
  const de  = D.valida(req.query.de)  ? req.query.de  : D.inicioMes(ate);
  const { rows } = await q(
    `SELECT r.*, p.nome FROM recebimentos r LEFT JOIN pacientes p ON p.id = r.paciente_id
      WHERE r.data BETWEEN $1 AND $2 ORDER BY r.data DESC, r.id DESC`, [de, ate]);
  res.json({ de, ate, recebimentos: rows.map(limpaRecebimento) });
}));

router.post('/recebimentos', auth.exigeLogin, aw(async (req, res) => {
  const b = req.body || {};
  const erros = [];
  const pid = b.paciente_id ? parseInt(b.paciente_id, 10) : null;
  const data = dataOuNulo(b.data, 'data', erros) || D.hoje();
  const valor = valorOuNulo(b.valor, erros);
  if (!(valor > 0)) erros.push('informe o valor recebido');
  if (erros.length) return res.status(400).json({ erro: erros.join('; ') });
  await registraRecebimento(req, Number.isInteger(pid) ? pid : null, data, valor, b.forma, b.descricao);
  res.status(201).json({ ok: true });
}));

router.delete('/recebimentos/:id', auth.exigeLogin, aw(async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const { rowCount } = await q('DELETE FROM recebimentos WHERE id = $1', [id]);
  if (!rowCount) return res.status(404).json({ erro: 'recebimento nao encontrado' });
  res.json({ ok: true });
}));

/* ---------------- retornos e catalogo ---------------- */

router.get('/retornos', auth.exigeLogin, aw(async (req, res) => {
  const hoje = D.hoje();
  const r = await M.retornosEPacotes(hoje);
  res.json({
    hoje,
    retornos: r.retornos.map((p) => ({
      id: p.id, nome: p.nome, telefone: p.telefone, data_retorno: iso(p.data_retorno),
      procedimento: p.procedimento_fechado, data_fechamento: iso(p.data_fechamento)
    })),
    pacotes: r.pacotes.map((p) => ({
      id: p.id, nome: p.nome, telefone: p.telefone, procedimento: p.procedimento_fechado,
      sessoes_contratadas: p.sessoes_contratadas, sessoes_feitas: p.sessoes_feitas,
      data_fechamento: iso(p.data_fechamento)
    }))
  });
}));

const limpaProcedimento = (p) => ({
  id: p.id, nome: p.nome, preco: p.preco === null ? null : Number(p.preco),
  sessoes: p.sessoes, retorno_dias: p.retorno_dias, ativo: p.ativo
});

router.get('/procedimentos', auth.exigeLogin, aw(async (req, res) => {
  const { rows } = await q('SELECT * FROM procedimentos ORDER BY ativo DESC, nome');
  res.json({ procedimentos: rows.map(limpaProcedimento) });
}));

function camposProcedimento(b, erros) {
  return {
    nome: textoOuNulo(b.nome, 80),
    preco: valorOuNulo(b.preco, erros),
    sessoes: inteiroOuNulo(b.sessoes, 'sessoes', erros) || 1,
    retorno_dias: inteiroOuNulo(b.retorno_dias, 'retorno', erros),
    ativo: b.ativo === undefined ? true : boolOuNulo(b.ativo) !== false
  };
}

router.post('/procedimentos', auth.exigeLogin, aw(async (req, res) => {
  const erros = [];
  const c = camposProcedimento(req.body || {}, erros);
  if (!c.nome) erros.push('nome obrigatorio');
  if (erros.length) return res.status(400).json({ erro: erros.join('; ') });
  const dup = await doCatalogo(c.nome);
  if (dup) return res.status(400).json({ erro: 'ja existe "' + dup.nome + '" no catalogo' });
  const { rows } = await q(
    `INSERT INTO procedimentos (nome, preco, sessoes, retorno_dias, ativo) VALUES ($1,$2,$3,$4,$5) RETURNING *`,
    [c.nome, c.preco, c.sessoes, c.retorno_dias, c.ativo]);
  res.status(201).json({ procedimento: limpaProcedimento(rows[0]) });
}));

router.patch('/procedimentos/:id', auth.exigeLogin, aw(async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const erros = [];
  const c = camposProcedimento(req.body || {}, erros);
  if (!c.nome) erros.push('nome obrigatorio');
  if (erros.length) return res.status(400).json({ erro: erros.join('; ') });
  const dup = await doCatalogo(c.nome);
  if (dup && dup.id !== id) return res.status(400).json({ erro: 'ja existe "' + dup.nome + '" no catalogo' });
  const { rows } = await q(
    `UPDATE procedimentos SET nome=$1, preco=$2, sessoes=$3, retorno_dias=$4, ativo=$5, atualizado_em=now()
      WHERE id=$6 RETURNING *`, [c.nome, c.preco, c.sessoes, c.retorno_dias, c.ativo, id]);
  if (!rows[0]) return res.status(404).json({ erro: 'procedimento nao encontrado' });
  res.json({ procedimento: limpaProcedimento(rows[0]) });
}));

/** Consultas marcadas para uma data (padrao: hoje). */
router.get('/hoje', auth.exigeLogin, aw(async (req, res) => {
  const data = D.valida(req.query.data) ? req.query.data : D.hoje();
  const [cons, fu] = await Promise.all([
    q('SELECT * FROM pacientes WHERE data_consulta = $1 ORDER BY hora_consulta NULLS LAST, nome', [data]),
    M.followUps(data)
  ]);
  res.json({ data, consultas: cons.rows.map(limpaPaciente), follow_ups: fu.map(limpaOportunidade) });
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
  const [dOntem, d7, funil, origens, meta, retornos, preenchido, cfg, fu] = await Promise.all([
    M.periodo(ontem, ontem),
    M.periodo(sete.de, sete.ate),
    M.funilMes(data),
    M.porOrigem(D.inicioMes(data), D.fimMes(data)),
    M.metaDoMes(data),
    M.retornosProximos(data, 7, false),
    M.diaPreenchido(ontem),
    lerConfig(),
    M.followUps(data)
  ]);
  // Consulta que ja passou e segue sem Veio/Faltou: o buraco que zerava as faltas no Clinicorp.
  const pend = (await q(
    `SELECT COUNT(*)::int AS total, MIN(data_consulta) AS mais_antiga FROM pacientes
      WHERE data_consulta BETWEEN $1 AND $2 AND compareceu IS NULL`, [D.soma(data, -30), ontem])).rows[0];
  // O mesmo buraco na agenda do Clinicorp: atendimento passado sem Veio/Faltou e sem valor pago.
  const pendAg = (await q(
    `SELECT COUNT(*)::int AS total, MIN(data) AS mais_antiga FROM (${M.AGENDA_SQL}) g
      WHERE data BETWEEN $1 AND $2 AND NOT veio AND NOT faltou`, [D.soma(data, -30), ontem])).rows[0];
  return {
    data, ontem,
    follow_ups_pendentes: fu.length,
    consultas_sem_resultado: { total: pend.total, mais_antiga: iso(pend.mais_antiga) },
    agenda_sem_resultado: { total: pendAg.total, mais_antiga: iso(pendAg.mais_antiga) },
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
    `SELECT to_char(date_trunc('month', data), 'YYYY-MM') AS mes,
            COALESCE(SUM(valor), 0)::float                 AS faturamento,
            COUNT(*)::int                                  AS fechamentos
       FROM (${M.VENDAS_SQL}) v
      WHERE data BETWEEN $1 AND $2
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
  delete p.follow_ups_pendentes;
  delete p.consultas_sem_resultado;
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
      ticket_medio: 'vendido / vendas (pela data do fechamento)',
      vendido: 'soma das vendas pela data em que fecharam',
      recebido: 'soma do dinheiro que entrou, pela data da entrada',
      custo_comparecimento: 'investimento / comparecimentos de origem trafego',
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
