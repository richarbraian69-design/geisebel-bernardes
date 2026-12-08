'use strict';

/* Agenda de atendimentos: o que a clinica marcou no Clinicorp, com a cor do
   horario. Nao mexe em pacientes nem no funil do trafego. A importacao e
   idempotente (data + paciente + o que fez); valor, origem e compareceu so
   mudam pelo PATCH, para a importacao nunca apagar o que foi preenchido. */

const express = require('express');
const { q } = require('./db');
const auth = require('./auth');
const D = require('./datas');
const { ORIGENS } = require('./metricas');

const router = express.Router();

const TIPOS = ['Paciente', 'Compromisso', 'Bloqueio'];
// Nao sao venda: ficam fora da contagem de procedimentos.
const NAO_PROCEDIMENTO = ['Retorno', 'Consulta nova'];

const horaOk = (v) => v === undefined || v === null || v === '' || /^([01]\d|2[0-3]):[0-5]\d$/.test(String(v));
const horaOuNulo = (v) => (v === undefined || v === null || v === '' ? null : String(v));

const iso = (v) => (v instanceof Date ? v.toISOString().slice(0, 10) : v || null);

const texto = (v, max) => {
  if (v === undefined || v === null) return null;
  const s = String(v).trim();
  return s ? s.slice(0, max) : null;
};

function limpa(a) {
  return {
    id: a.id,
    data: iso(a.data),
    hora: a.hora ? String(a.hora).slice(0, 5) : null,
    hora_fim: a.hora_fim ? String(a.hora_fim).slice(0, 5) : null,
    paciente: a.paciente,
    cor: a.cor,
    cor_hex: a.cor_hex,
    o_que_fez: a.o_que_fez,
    tipo: a.tipo,
    observacao: a.observacao,
    valor: a.valor === null || a.valor === undefined ? null : Number(a.valor),
    origem: a.origem,
    compareceu: a.compareceu
  };
}

const aw = (fn) => (req, res) => fn(req, res).catch((e) => {
  console.error('Erro na rota', req.method, req.path, e.message);
  res.status(500).json({ erro: 'falha interna' });
});

/** Contadores do mes: procedimentos por tipo, consultas novas e ocupacao por semana. */
function resumoDoMes(linhas) {
  const pacientes = linhas.filter((a) => a.tipo === 'Paciente');
  const porTipo = {};
  for (const a of pacientes) {
    if (NAO_PROCEDIMENTO.includes(a.o_que_fez)) continue;
    porTipo[a.o_que_fez] = (porTipo[a.o_que_fez] || 0) + 1;
  }
  const semanas = {};
  for (const a of pacientes) {
    const k = D.soma(a.data, -new Date(a.data + 'T12:00:00Z').getUTCDay()); // domingo da semana
    semanas[k] = (semanas[k] || 0) + 1;
  }
  const lista = Object.keys(semanas).sort().map((k) => ({ inicio: k, atendimentos: semanas[k] }));
  const media = lista.length ? lista.reduce((s, x) => s + x.atendimentos, 0) / lista.length : 0;
  for (const s of lista) s.baixa = media > 0 && s.atendimentos < media * 0.5;
  return {
    procedimentos: Object.values(porTipo).reduce((s, n) => s + n, 0),
    por_tipo: Object.entries(porTipo).sort((a, b) => b[1] - a[1]).map(([nome, n]) => ({ nome, n })),
    consultas_novas: pacientes.filter((a) => a.o_que_fez === 'Consulta nova').length,
    retornos: pacientes.filter((a) => a.o_que_fez === 'Retorno').length,
    pacientes_unicas: new Set(pacientes.map((a) => a.paciente.toLowerCase())).size,
    semanas: lista
  };
}

/** Atendimentos de um intervalo e o resumo do mes da data inicial. */
router.get('/atendimentos', auth.exigeLogin, aw(async (req, res) => {
  const hoje = D.hoje();
  const de = D.valida(req.query.de) ? req.query.de : hoje;
  const ate = D.valida(req.query.ate) ? req.query.ate : D.soma(de, 6);
  const mes = (D.valida(req.query.mes + '-01') ? req.query.mes : de.slice(0, 7));
  const [lista, doMes] = await Promise.all([
    q('SELECT * FROM atendimentos WHERE data BETWEEN $1 AND $2 ORDER BY data, hora NULLS LAST, id', [de, ate]),
    q("SELECT * FROM atendimentos WHERE to_char(data, 'YYYY-MM') = $1 ORDER BY data, id", [mes])
  ]);
  const doMesLimpo = doMes.rows.map(limpa);
  res.json({ hoje, de, ate, mes, atendimentos: lista.rows.map(limpa), resumo: resumoDoMes(doMesLimpo) });
}));

/** Importa (ou atualiza) atendimentos em lote. Nao toca em valor, origem nem compareceu. */
router.post('/atendimentos/lote', auth.exigeLogin, aw(async (req, res) => {
  const itens = Array.isArray((req.body || {}).itens) ? req.body.itens : null;
  if (!itens || !itens.length) return res.status(400).json({ erro: 'mande itens: [...]' });
  if (itens.length > 500) return res.status(400).json({ erro: 'no maximo 500 por lote' });
  const erros = [];
  itens.forEach((a, i) => {
    if (!D.valida(String(a.data || ''))) erros.push(`item ${i + 1}: data invalida`);
    if (!texto(a.paciente, 120)) erros.push(`item ${i + 1}: falta paciente`);
    if (!texto(a.o_que_fez, 80)) erros.push(`item ${i + 1}: falta o que fez`);
    if (a.tipo && !TIPOS.includes(a.tipo)) erros.push(`item ${i + 1}: tipo invalido`);
    if (a.cor_hex && !/^#[0-9a-f]{6}$/i.test(a.cor_hex)) erros.push(`item ${i + 1}: cor_hex invalida`);
    if (!horaOk(a.hora) || !horaOk(a.hora_fim)) erros.push(`item ${i + 1}: hora invalida (HH:MM)`);
  });
  if (erros.length) return res.status(400).json({ erro: erros.slice(0, 10).join('; ') });

  let novos = 0, atualizados = 0;
  for (const a of itens) {
    const { rows } = await q(
      `INSERT INTO atendimentos (data, paciente, cor, cor_hex, o_que_fez, tipo, observacao, criado_por, hora, hora_fim)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
       ON CONFLICT (data, paciente, o_que_fez) DO UPDATE SET cor=EXCLUDED.cor, cor_hex=EXCLUDED.cor_hex,
         tipo=EXCLUDED.tipo, observacao=EXCLUDED.observacao,
         hora=COALESCE(EXCLUDED.hora, atendimentos.hora), hora_fim=COALESCE(EXCLUDED.hora_fim, atendimentos.hora_fim),
         atualizado_em=now()
       RETURNING (xmax = 0) AS novo`,
      [a.data, texto(a.paciente, 120), texto(a.cor, 40), texto(a.cor_hex, 7), texto(a.o_que_fez, 80),
        a.tipo || 'Paciente', texto(a.observacao, 300), (req.usuario && req.usuario.login) || null,
        horaOuNulo(a.hora), horaOuNulo(a.hora_fim)]
    );
    if (rows[0].novo) novos++; else atualizados++;
  }
  res.json({ novos, atualizados });
}));

/** O que a equipe preenche depois: valor, origem e se compareceu. */
router.patch('/atendimentos/:id', auth.exigeLogin, aw(async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!Number.isInteger(id)) return res.status(400).json({ erro: 'id invalido' });
  const b = req.body || {};
  const sets = [], vals = [];
  const push = (c, v) => { vals.push(v); sets.push(`${c} = $${vals.length}`); };

  if ('valor' in b) {
    if (b.valor === null || b.valor === '') push('valor', null);
    else {
      const x = typeof b.valor === 'number' ? b.valor : parseFloat(String(b.valor).replace(/\./g, '').replace(',', '.'));
      if (!Number.isFinite(x) || x < 0) return res.status(400).json({ erro: 'valor invalido' });
      push('valor', Math.round(x * 100) / 100);
    }
  }
  if ('origem' in b) {
    if (b.origem === null || b.origem === '') push('origem', null);
    else if (!ORIGENS.includes(b.origem)) return res.status(400).json({ erro: 'origem invalida' });
    else push('origem', b.origem);
  }
  if ('compareceu' in b) {
    if (b.compareceu === null || b.compareceu === '') push('compareceu', null);
    else if (b.compareceu === true || b.compareceu === 'true') push('compareceu', true);
    else if (b.compareceu === false || b.compareceu === 'false') push('compareceu', false);
    else return res.status(400).json({ erro: 'compareceu invalido' });
  }
  if (!sets.length) return res.status(400).json({ erro: 'nada para mudar' });
  vals.push(id);
  const { rows } = await q(
    `UPDATE atendimentos SET ${sets.join(', ')}, atualizado_em = now() WHERE id = $${vals.length} RETURNING *`, vals);
  if (!rows.length) return res.status(404).json({ erro: 'atendimento nao encontrado' });
  res.json({ atendimento: limpa(rows[0]) });
}));

module.exports = { router, resumoDoMes };
