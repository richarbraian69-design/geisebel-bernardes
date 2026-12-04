'use strict';

/* CRM comercial: o caminho do lead ate a consulta marcada.
   A comercial registra cada contato (follow-up) com um resultado; a regua
   decide o proximo contato e o status. Leads do Tintim entram sozinhos. */

const express = require('express');
const crypto = require('crypto');
const { q } = require('./db');
const auth = require('./auth');
const D = require('./datas');

const router = express.Router();

const STATUS_CRM = ['novo', 'em_atendimento', 'avaliando', 'vai_agendar', 'aguardando_pagamento', 'agendada', 'realizado', 'perdida'];
const EM_ANDAMENTO = ['novo', 'em_atendimento', 'avaliando', 'vai_agendar', 'aguardando_pagamento'];
const AGENDADAS = ['agendada', 'realizado'];
const ROTULO_CRM = { novo: 'Novo', em_atendimento: 'Em atendimento', avaliando: 'Avaliando', vai_agendar: 'Vai agendar depois',
  aguardando_pagamento: 'Aguardando pagamento', agendada: 'Agendada', realizado: 'Realizado', perdida: 'Perdida' };
const MAX_FU = 7;
/** Dias ate o proximo contato depois do FU n (indice 0 = depois do FU 1). */
const REGUA = [1, 2, 2, 3, 7, 15];

const RESULTADOS = {
  nao_respondeu:      'Não respondeu',
  respondeu_parou:    'Respondeu e parou',
  avaliando:          'Avaliando',
  vai_agendar:        'Vai agendar depois',
  agendou:            'Agendou',
  reagiu:             'Reagiu à mensagem',
  sem_interesse:      'Sem interesse',
  outro_profissional: 'Fez com outro profissional'
};

const iso = (v) => (v instanceof Date ? v.toISOString().slice(0, 10) : v || null);
const quem = (req) => (req.usuario && req.usuario.login) || null;
const aw = (fn) => (req, res) => fn(req, res).catch((e) => {
  console.error('Erro na rota', req.method, req.path, e.message);
  res.status(500).json({ erro: 'falha interna' });
});

function texto(v, max = 300) {
  if (v === undefined || v === null) return null;
  const s = String(v).trim();
  return s ? s.slice(0, max) : null;
}

/** So os digitos; para comparar telefone ignora DDI e o 9 extra. */
const digitos = (t) => String(t || '').replace(/\D/g, '');
const chaveTelefone = (t) => digitos(t).slice(-8);

function limpaLead(p) {
  return {
    id: p.id, nome: p.nome, telefone: p.telefone, origem: p.origem, indicado_por: p.indicado_por,
    interesse: p.procedimento_interesse, data_contato: iso(p.data_contato),
    crm_status: p.crm_status, fu_feitos: p.fu_feitos || 0, proximo_contato: iso(p.proximo_contato),
    ultimo_contato: iso(p.ultimo_contato), ultimo_resultado: p.ultimo_resultado, motivo_perda: p.motivo_perda,
    data_consulta: iso(p.data_consulta), hora_consulta: p.hora_consulta ? String(p.hora_consulta).slice(0, 5) : null,
    status: p.status, observacao: p.observacao, data_nascimento: iso(p.data_nascimento)
  };
}

async function anota(pacienteId, data, textoHist, autor) {
  await q('INSERT INTO historico (paciente_id, data, texto, autor) VALUES ($1,$2,$3,$4)',
    [pacienteId, data || D.hoje(), String(textoHist).slice(0, 500), autor]);
}

/* ---------------- lista ---------------- */

router.get('/crm/leads', auth.exigeLogin, aw(async (req, res) => {
  const cond = [];
  const vals = [];
  const add = (sql, v) => { vals.push(v); cond.push(sql.replace('$?', '$' + vals.length)); };

  if (req.query.busca) {
    const b = String(req.query.busca).trim();
    const dig = digitos(b);
    if (dig.length >= 3 && dig.length === b.replace(/[\s()+-]/g, '').length) add("regexp_replace(COALESCE(telefone,''), '\\D', '', 'g') LIKE $?", '%' + dig);
    else add('nome ILIKE $?', '%' + b + '%');
  }
  if (req.query.origem) add('origem = $?', String(req.query.origem));
  if (req.query.interesse) add('procedimento_interesse ILIKE $?', String(req.query.interesse));

  const where = cond.length ? 'WHERE ' + cond.join(' AND ') : '';
  const { rows } = await q(
    `SELECT * FROM pacientes ${where}
      ORDER BY proximo_contato NULLS LAST, data_contato DESC, id DESC LIMIT 1000`, vals);

  const leads = rows.map(limpaLead);
  const contagem = { andamento: 0, agendadas: 0, perdidas: 0, todos: leads.length };
  for (const l of leads) {
    if (EM_ANDAMENTO.includes(l.crm_status)) contagem.andamento++;
    else if (AGENDADAS.includes(l.crm_status)) contagem.agendadas++;
    else if (l.crm_status === 'perdida') contagem.perdidas++;
  }
  const aba = String(req.query.aba || 'andamento');
  const filtrados = leads.filter((l) =>
    aba === 'todos' ? true
      : aba === 'agendadas' ? AGENDADAS.includes(l.crm_status)
      : aba === 'perdidas' ? l.crm_status === 'perdida'
      : EM_ANDAMENTO.includes(l.crm_status));

  const interesses = [...new Set(leads.map((l) => l.interesse).filter(Boolean))].sort();
  res.json({ hoje: D.hoje(), leads: filtrados, contagem, interesses, max_fu: MAX_FU, resultados: RESULTADOS });
}));

router.get('/crm/leads/:id/historico', auth.exigeLogin, aw(async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const { rows } = await q('SELECT * FROM historico WHERE paciente_id = $1 ORDER BY data DESC, id DESC', [id]);
  res.json({ historico: rows.map((h) => ({ id: h.id, data: iso(h.data), texto: h.texto, autor: h.autor })) });
}));

/* ---------------- registrar follow-up ---------------- */

/** O que a regua faz com cada resultado. Exportada para a tela mostrar antes de salvar. */
function proximoPasso(lead, resultado, dataContato, extra) {
  const fu = (lead.fu_feitos || 0) + 1;
  const reguaProx = fu < MAX_FU ? D.soma(dataContato, REGUA[Math.min(fu - 1, REGUA.length - 1)]) : null;
  let status = lead.crm_status === 'novo' ? 'novo' : (lead.crm_status || 'em_atendimento');
  let proximo = reguaProx;
  let motivo = null;

  switch (resultado) {
    case 'nao_respondeu':
      if (!reguaProx) { status = 'perdida'; motivo = 'Sem resposta depois de ' + MAX_FU + ' follow-ups'; }
      break;
    case 'respondeu_parou':
    case 'reagiu':
      status = reguaProx ? 'em_atendimento' : 'perdida';
      if (!reguaProx) motivo = 'Parou de responder depois de ' + MAX_FU + ' follow-ups';
      break;
    case 'avaliando':
      status = 'avaliando';
      proximo = reguaProx || D.soma(dataContato, 7);
      break;
    case 'vai_agendar':
      status = 'vai_agendar';
      proximo = extra.retomar_em || D.soma(dataContato, 7);
      break;
    case 'agendou':
      status = 'agendada';
      proximo = null;
      break;
    case 'sem_interesse':
    case 'outro_profissional':
      status = 'perdida';
      proximo = null;
      motivo = RESULTADOS[resultado];
      break;
    default:
      return null;
  }
  return { fu, status, proximo, motivo };
}

router.post('/crm/leads/:id/fu', auth.exigeLogin, aw(async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const lead = (await q('SELECT * FROM pacientes WHERE id = $1', [id])).rows[0];
  if (!lead) return res.status(404).json({ erro: 'lead nao encontrado' });

  const b = req.body || {};
  const resultado = String(b.resultado || '');
  if (!RESULTADOS[resultado]) return res.status(400).json({ erro: 'escolha o resultado' });
  const dataContato = D.valida(b.data) ? b.data : D.hoje();
  const retomar = D.valida(b.retomar_em) ? b.retomar_em : null;

  let consulta = null, hora = null;
  if (resultado === 'agendou') {
    if (!D.valida(b.data_consulta)) return res.status(400).json({ erro: 'informe a data da consulta' });
    consulta = b.data_consulta;
    hora = /^([01]\d|2[0-3]):[0-5]\d$/.test(String(b.hora_consulta || '')) ? b.hora_consulta : null;
  }

  const passo = proximoPasso(lead, resultado, dataContato, { retomar_em: retomar });
  const nota = texto(b.nota, 400);

  if (consulta) {
    await q(
      `UPDATE pacientes SET fu_feitos=$1, crm_status=$2, proximo_contato=NULL, ultimo_contato=$3, ultimo_resultado=$4,
              data_consulta=$5, hora_consulta=$6, confirmado=NULL, compareceu=NULL, fechou=NULL,
              status='agendado', atualizado_em=now() WHERE id=$7`,
      [passo.fu, passo.status, dataContato, RESULTADOS[resultado], consulta, hora, id]);
  } else {
    await q(
      `UPDATE pacientes SET fu_feitos=$1, crm_status=$2, proximo_contato=$3, ultimo_contato=$4, ultimo_resultado=$5,
              motivo_perda=COALESCE($6, motivo_perda), atualizado_em=now() WHERE id=$7`,
      [passo.fu, passo.status, passo.proximo, dataContato, RESULTADOS[resultado], passo.motivo, id]);
  }

  await anota(id, dataContato,
    'FU ' + passo.fu + ': ' + RESULTADOS[resultado] +
    (consulta ? ' para ' + consulta.slice(8, 10) + '/' + consulta.slice(5, 7) + (hora ? ' às ' + hora : '') : '') +
    (nota ? ' · ' + nota : ''), quem(req));

  const atual = (await q('SELECT * FROM pacientes WHERE id = $1', [id])).rows[0];
  res.json({ lead: limpaLead(atual) });
}));

/** Muda so a data do proximo contato (o "Reagendar" da regua). */
router.patch('/crm/leads/:id/proximo', auth.exigeLogin, aw(async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const data = (req.body || {}).data;
  if (!D.valida(data)) return res.status(400).json({ erro: 'data invalida' });
  const { rows } = await q('UPDATE pacientes SET proximo_contato=$1, atualizado_em=now() WHERE id=$2 RETURNING *', [data, id]);
  if (!rows[0]) return res.status(404).json({ erro: 'lead nao encontrado' });
  await anota(id, D.hoje(), 'Próximo contato remarcado para ' + data.slice(8, 10) + '/' + data.slice(5, 7), quem(req));
  res.json({ lead: limpaLead(rows[0]) });
}));

/** Troca o status direto na tabela, sem registrar follow-up. */
router.patch('/crm/leads/:id/status', auth.exigeLogin, aw(async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const status = String((req.body || {}).status || '');
  if (!STATUS_CRM.includes(status)) return res.status(400).json({ erro: 'status invalido' });
  const atual = (await q('SELECT * FROM pacientes WHERE id = $1', [id])).rows[0];
  if (!atual) return res.status(404).json({ erro: 'lead nao encontrado' });
  if (atual.crm_status === status) return res.json({ lead: limpaLead(atual) });

  // Em andamento precisa de proximo contato; fora dele, a regua para.
  const proximo = EM_ANDAMENTO.includes(status) ? (iso(atual.proximo_contato) || D.hoje()) : null;
  const { rows } = await q(
    `UPDATE pacientes SET crm_status=$1, proximo_contato=$2,
            motivo_perda = CASE WHEN $1 = 'perdida' THEN COALESCE(motivo_perda, 'Marcada como perdida') ELSE NULL END,
            atualizado_em=now() WHERE id=$3 RETURNING *`, [status, proximo, id]);
  await anota(id, D.hoje(), 'Status: ' + (ROTULO_CRM[atual.crm_status] || atual.crm_status) + ' → ' + ROTULO_CRM[status], quem(req));
  res.json({ lead: limpaLead(rows[0]) });
}));

/** Volta um lead perdido para o andamento. */
router.post('/crm/leads/:id/reabrir', auth.exigeLogin, aw(async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const { rows } = await q(
    `UPDATE pacientes SET crm_status='em_atendimento', motivo_perda=NULL, proximo_contato=$1, atualizado_em=now()
      WHERE id=$2 RETURNING *`, [D.hoje(), id]);
  if (!rows[0]) return res.status(404).json({ erro: 'lead nao encontrado' });
  await anota(id, D.hoje(), 'Lead reaberto', quem(req));
  res.json({ lead: limpaLead(rows[0]) });
}));

/* ---------------- Tintim ---------------- */

/* O Tintim nao publica o formato do webhook. O leitor procura os campos pelo
   nome em qualquer nivel do JSON e guarda o corpo inteiro em tintim_eventos,
   para conferir e ajustar sem perder nenhum lead. */
function procura(obj, nomes, prof = 0) {
  if (!obj || typeof obj !== 'object' || prof > 5) return null;
  for (const k of Object.keys(obj)) {
    if (nomes.includes(k.toLowerCase()) && obj[k] !== null && typeof obj[k] !== 'object' && String(obj[k]).trim()) {
      return String(obj[k]).trim();
    }
  }
  for (const k of Object.keys(obj)) {
    if (obj[k] && typeof obj[k] === 'object') {
      const achou = procura(obj[k], nomes, prof + 1);
      if (achou) return achou;
    }
  }
  return null;
}

function leTintim(corpo) {
  const telefone = procura(corpo, ['phone', 'telefone', 'phone_number', 'whatsapp', 'celular', 'number', 'numero', 'contact_phone', 'from']);
  const nome = procura(corpo, ['name', 'nome', 'contact_name', 'push_name', 'pushname', 'full_name', 'lead_name']);
  const fonte = procura(corpo, ['source', 'origem', 'utm_source', 'channel', 'canal', 'platform', 'plataforma', 'tracking_source']);
  const campanha = procura(corpo, ['campaign', 'campanha', 'utm_campaign', 'campaign_name', 'ad_name', 'anuncio']);
  const ref = procura(corpo, ['id', 'lead_id', 'conversation_id', 'contact_id']);
  return { telefone, nome, fonte, campanha, ref };
}

function origemDaFonte(fonte, campanha) {
  const f = (String(fonte || '') + ' ' + String(campanha || '')).toLowerCase();
  if (/google|gads|adwords/.test(f)) return 'google';
  if (/org[aâ]nic|organic|direct|direto/.test(f)) return 'organico';
  if (/meta|facebook|instagram|fb|ig|an[uú]ncio|ads|paid|pago|campa/.test(f)) return 'trafego';
  return f.trim() ? 'outro' : 'trafego';
}

function tokenConfere(recebido) {
  const certo = process.env.TINTIM_TOKEN;
  if (!certo || certo.length < 16 || !recebido) return false;
  const a = Buffer.from(String(recebido)), b = Buffer.from(certo);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

router.post('/tintim/webhook', aw(async (req, res) => {
  const token = req.query.token || req.get('x-webhook-token') || req.get('authorization');
  if (!tokenConfere(String(token || '').replace(/^Bearer\s+/i, ''))) {
    return res.status(401).json({ erro: 'token invalido' });
  }
  const corpo = req.body || {};
  const ev = (await q('INSERT INTO tintim_eventos (corpo) VALUES ($1) RETURNING id', [JSON.stringify(corpo).slice(0, 60000)])).rows[0];

  const l = leTintim(corpo);
  const chave = chaveTelefone(l.telefone);
  if (chave.length < 8) {
    await q('UPDATE tintim_eventos SET resultado=$1 WHERE id=$2', ['sem telefone', ev.id]);
    return res.json({ ok: true, criado: false, motivo: 'sem telefone' });   // 200: o Tintim desliga o webhook em erro
  }

  const existente = (await q(
    `SELECT id FROM pacientes WHERE right(regexp_replace(COALESCE(telefone,''), '\\D', '', 'g'), 8) = $1
      ORDER BY id DESC LIMIT 1`, [chave])).rows[0];
  if (existente) {
    await q('UPDATE tintim_eventos SET resultado=$1, paciente_id=$2 WHERE id=$3', ['ja existia', existente.id, ev.id]);
    return res.json({ ok: true, criado: false, paciente_id: existente.id });
  }

  const hoje = D.hoje();
  const origem = origemDaFonte(l.fonte, l.campanha);
  const nome = l.nome || 'Lead ' + digitos(l.telefone).slice(-4);
  const { rows } = await q(
    `INSERT INTO pacientes (nome, telefone, data_contato, origem, status, crm_status, proximo_contato, tintim_ref, observacao)
     VALUES ($1,$2,$3,$4,'novo','novo',$3,$5,$6) RETURNING id`,
    [nome.slice(0, 120), l.telefone.slice(0, 40), hoje, origem, l.ref ? l.ref.slice(0, 80) : null,
     l.campanha ? 'Campanha: ' + l.campanha.slice(0, 200) : null]);
  await anota(rows[0].id, hoje, 'Entrou pelo Tintim' + (l.campanha ? ' (' + l.campanha.slice(0, 120) + ')' : ''), 'tintim');
  await q('UPDATE tintim_eventos SET resultado=$1, paciente_id=$2 WHERE id=$3', ['criado', rows[0].id, ev.id]);
  res.json({ ok: true, criado: true, paciente_id: rows[0].id });
}));

/** Ultimas chegadas do Tintim, para conferir se a integracao esta viva. */
router.get('/tintim/eventos', auth.exigeLogin, aw(async (req, res) => {
  const { rows } = await q('SELECT id, recebido_em, resultado, paciente_id FROM tintim_eventos ORDER BY id DESC LIMIT 20');
  res.json({ ligado: !!(process.env.TINTIM_TOKEN && process.env.TINTIM_TOKEN.length >= 16), eventos: rows });
}));

module.exports = { router, anota, STATUS_CRM, ROTULO_CRM, RESULTADOS, leTintim, origemDaFonte };
