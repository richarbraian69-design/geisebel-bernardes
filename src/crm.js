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
const MAX_FU = 3;
/** Dias ate o proximo contato depois do FU n (indice 0 = depois do FU 1). */
const REGUA = [1, 1]; // 3 contatos em 3 dias seguidos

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
    status: p.status, observacao: p.observacao, data_nascimento: iso(p.data_nascimento),
    compareceu: p.compareceu, fechou: p.fechou, confirmado: p.confirmado,
    procedimento_fechado: p.procedimento_fechado, valor: p.valor === null || p.valor === undefined ? null : Number(p.valor),
    venda_ml: p.venda_ml === null || p.venda_ml === undefined ? null : Number(p.venda_ml)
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
  const b = req.body || {};
  const status = String(b.status || '');
  if (!STATUS_CRM.includes(status)) return res.status(400).json({ erro: 'status invalido' });
  const atual = (await q('SELECT * FROM pacientes WHERE id = $1', [id])).rows[0];
  if (!atual) return res.status(404).json({ erro: 'lead nao encontrado' });

  // Realizado pode vir com a venda: procedimento, ml e valor. Vira fechamento (entra no faturamento).
  const venda = status === 'realizado' && b.venda && typeof b.venda === 'object' ? b.venda : null;
  let valor = null, ml = null, proc = null;
  if (venda) {
    valor = venda.valor === '' || venda.valor === undefined || venda.valor === null ? null : Number(String(venda.valor).replace(/\./g, '').replace(',', '.'));
    ml = venda.ml === '' || venda.ml === undefined || venda.ml === null ? null : Number(String(venda.ml).replace(',', '.'));
    proc = texto(venda.procedimento, 120) || atual.procedimento_interesse || null;
    if (valor !== null && (!Number.isFinite(valor) || valor < 0 || valor > 1e7)) return res.status(400).json({ erro: 'valor invalido' });
    if (ml !== null && (!Number.isFinite(ml) || ml < 0 || ml > 999)) return res.status(400).json({ erro: 'ml invalido' });
  }
  if (atual.crm_status === status && !venda) return res.json({ lead: limpaLead(atual) });

  // Em andamento precisa de proximo contato; fora dele, a regua para.
  const proximo = EM_ANDAMENTO.includes(status) ? (iso(atual.proximo_contato) || D.hoje()) : null;
  const { rows } = await q(
    `UPDATE pacientes SET crm_status=$1, proximo_contato=$2,
            motivo_perda = CASE WHEN $1 = 'perdida' THEN COALESCE(motivo_perda, 'Marcada como perdida') ELSE NULL END,
            atualizado_em=now() WHERE id=$3 RETURNING *`, [status, proximo, id]);
  let lead = rows[0];
  if (atual.crm_status !== status) {
    await anota(id, D.hoje(), 'Status: ' + (ROTULO_CRM[atual.crm_status] || atual.crm_status) + ' → ' + ROTULO_CRM[status], quem(req));
  }
  if (venda && (valor !== null || ml !== null)) {
    const r2 = await q(
      `UPDATE pacientes SET compareceu=true, fechou = CASE WHEN $1::numeric > 0 THEN true ELSE fechou END,
              status = CASE WHEN $1::numeric > 0 THEN 'fechou' ELSE status END,
              valor=$1, venda_ml=$2, procedimento_fechado=COALESCE($3, procedimento_fechado),
              data_fechamento = CASE WHEN $1::numeric > 0 THEN COALESCE(data_fechamento, data_consulta, $5::date) ELSE data_fechamento END,
              atualizado_em=now() WHERE id=$4 RETURNING *`, [valor, ml, proc, id, D.hoje()]);
    lead = r2.rows[0];
    await anota(id, D.hoje(), 'Venda: ' + (proc || 'procedimento') + (ml !== null ? ', ' + String(ml).replace('.', ',') + ' ml' : '') +
      (valor !== null ? ', R$ ' + valor.toLocaleString('pt-BR', { minimumFractionDigits: 2 }) : ''), quem(req));
  }
  res.json({ lead: limpaLead(lead) });
}));

/** Consultas da semana para a agenda (calendario). */
router.get('/agenda', auth.exigeLogin, aw(async (req, res) => {
  const de = D.valida(req.query.de) ? req.query.de : D.hoje();
  const ate = D.valida(req.query.ate) ? req.query.ate : D.soma(de, 6);
  const { rows } = await q(
    `SELECT * FROM pacientes WHERE data_consulta BETWEEN $1 AND $2
      ORDER BY data_consulta, hora_consulta NULLS FIRST, nome`, [de, ate]);
  res.json({ de, ate, hoje: D.hoje(), consultas: rows.map(limpaLead) });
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

/* Formato documentado em s.tintim.app/api/v2/docs/webhooks: os eventos de lead
   trazem o lead na raiz (phone, name, source, utm_*, ad, visit); o
   message.create traz o lead dentro de "lead". Para outro formato, o leitor
   cai numa busca por nome de campo, sem entrar em status/account/ad, cujos
   "name" nao sao da paciente. Todo corpo fica em tintim_eventos. */
const NAO_ENTRA = new Set(['status', 'account', 'ad', 'visit', 'location', 'form_submit', 'extra_data']);

function procura(obj, nomes, prof = 0) {
  if (!obj || typeof obj !== 'object' || prof > 5) return null;
  for (const k of Object.keys(obj)) {
    if (nomes.includes(k.toLowerCase()) && obj[k] !== null && typeof obj[k] !== 'object' && String(obj[k]).trim()) {
      return String(obj[k]).trim();
    }
  }
  for (const k of Object.keys(obj)) {
    if (obj[k] && typeof obj[k] === 'object' && !NAO_ENTRA.has(k)) {
      const achou = procura(obj[k], nomes, prof + 1);
      if (achou) return achou;
    }
  }
  return null;
}

const txt = (v) => (v === null || v === undefined || String(v).trim() === '' ? null : String(v).trim());

function leTintim(corpo) {
  const lead = corpo && corpo.lead && typeof corpo.lead === 'object' ? corpo.lead : corpo || {};
  const ad = lead.ad && typeof lead.ad === 'object' ? lead.ad : {};
  const visit = lead.visit && typeof lead.visit === 'object' ? lead.visit : {};
  return {
    evento: txt(corpo && corpo.event_type),
    telefone: txt(lead.phone) || procura(corpo, ['phone', 'telefone', 'phone_number', 'whatsapp', 'celular', 'number', 'numero', 'contact_phone', 'from']),
    nome: txt(lead.name) || procura(corpo, ['nome', 'contact_name', 'push_name', 'pushname', 'full_name', 'lead_name', 'name']),
    fonte: txt(lead.source) || procura(corpo, ['origem', 'utm_source', 'channel', 'canal', 'platform', 'plataforma', 'source']),
    campanha: txt(lead.utm_campaign) || txt(ad.campaign_name) || txt(visit.name) ||
      procura(corpo, ['campanha', 'utm_campaign', 'campaign_name', 'campaign', 'ad_name', 'anuncio']),
    ref: txt(lead.id),
    data: txt(lead.first_interaction_at) || txt(lead.first_message_datetime) || txt(lead.created_isoformat) || txt(lead.created)
  };
}

/** Rotulo do Tintim (Meta Ads, Google Ads, Outras, Nao rastreada) ou valor da API para a origem do painel. */
function origemDaFonte(fonte, campanha) {
  const f = String(fonte || '').toLowerCase();
  if (/google|gads|adwords/.test(f)) return 'google';
  if (/meta|facebook|instagram|\bfb\b|\big\b/.test(f)) return 'trafego';
  if (/org[aâ]nic|organic/.test(f)) return 'organico';
  if (/n[aã]o rastread|untracked|unknown|outras|outro|link/.test(f)) return 'outro';
  if (!f.trim()) return campanha ? 'trafego' : 'outro';
  return /an[uú]ncio|ads|paid|pago|campa/.test(f) ? 'trafego' : 'outro';
}

/** Data AAAA-MM-DD no fuso da clinica, de um ISO ou do "AAAA-MM-DD as HH:MM" do Tintim. */
function dataTintim(v) {
  if (!v) return null;
  const s = String(v);
  if (/^\d{4}-\d{2}-\d{2}T/.test(s)) {
    const d = new Date(s);
    if (!Number.isNaN(d.getTime())) return new Intl.DateTimeFormat('en-CA', { timeZone: D.TZ }).format(d);
  }
  return D.valida(s.slice(0, 10)) ? s.slice(0, 10) : null;
}

async function pacientePorTelefone(telefone) {
  const chave = chaveTelefone(telefone);
  if (chave.length < 8) return null;
  return (await q(
    `SELECT id, crm_status, origem FROM pacientes
      WHERE right(regexp_replace(COALESCE(telefone,''), '\\D', '', 'g'), 8) = $1 ORDER BY id DESC LIMIT 1`, [chave])).rows[0] || null;
}

/**
 * Cria o lead se o telefone ainda nao existe. Lead recente (ate 7 dias) entra
 * com contato para hoje; lead antigo entra sem data, para nao lotar a regua.
 * Devolve { criado, paciente_id, motivo }.
 */
async function registraLeadTintim(l, via) {
  if (chaveTelefone(l.telefone).length < 8) return { criado: false, motivo: 'sem telefone' };
  const existe = await pacientePorTelefone(l.telefone);
  if (existe) {
    // Atribuicao chegou depois (lead_source.update): corrige a origem de quem ainda nao foi trabalhado.
    if (l.evento === 'lead_source.update' && existe.crm_status === 'novo') {
      const origem = origemDaFonte(l.fonte, l.campanha);
      if (origem !== existe.origem) await q('UPDATE pacientes SET origem=$1, atualizado_em=now() WHERE id=$2', [origem, existe.id]);
      return { criado: false, paciente_id: existe.id, motivo: 'origem atualizada' };
    }
    return { criado: false, paciente_id: existe.id, motivo: 'ja existia' };
  }
  const hoje = D.hoje();
  const entrada = dataTintim(l.data) || hoje;
  const recente = entrada >= D.soma(hoje, -7);
  const origem = origemDaFonte(l.fonte, l.campanha);
  const nome = l.nome || 'Lead ' + digitos(l.telefone).slice(-4);
  const { rows } = await q(
    `INSERT INTO pacientes (nome, telefone, data_contato, origem, status, crm_status, proximo_contato, tintim_ref, observacao)
     VALUES ($1,$2,$3,$4,'novo','novo',$5,$6,$7) RETURNING id`,
    [nome.slice(0, 120), String(l.telefone).slice(0, 40), entrada, origem, recente ? hoje : null,
     l.ref ? String(l.ref).slice(0, 80) : null, l.campanha ? 'Campanha: ' + l.campanha.slice(0, 200) : null]);
  await anota(rows[0].id, entrada, (via === 'importacao' ? 'Importado do Tintim' : 'Entrou pelo Tintim') +
    (l.campanha ? ' (' + l.campanha.slice(0, 120) + ')' : ''), 'tintim');
  return { criado: true, paciente_id: rows[0].id };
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
  const r = await registraLeadTintim(leTintim(corpo), 'webhook');
  await q('UPDATE tintim_eventos SET resultado=$1, paciente_id=$2 WHERE id=$3',
    [r.criado ? 'criado' : r.motivo, r.paciente_id || null, ev.id]);
  res.json({ ok: true, criado: r.criado, paciente_id: r.paciente_id, motivo: r.motivo });   // sempre 200: o Tintim pausa o webhook em erro
}));

/* ---- importacao pela API do Tintim (token pessoal em TINTIM_API_TOKEN) ---- */

const TINTIM_API = process.env.TINTIM_API_URL || 'https://s.tintim.app/api/v2';   // a variavel so serve para teste
const apiLigada = () => !!(process.env.TINTIM_API_TOKEN && process.env.TINTIM_ACCOUNT);

async function tintimGet(caminho) {
  const r = await fetch(TINTIM_API + caminho, {
    headers: { Authorization: 'Bearer ' + process.env.TINTIM_API_TOKEN, Accept: 'application/json' },
    signal: AbortSignal.timeout(30000)
  });
  if (!r.ok) {
    const corpo = await r.text().catch(() => '');
    throw new Error('Tintim respondeu ' + r.status + (corpo ? ': ' + corpo.slice(0, 160) : ''));
  }
  return r.json();
}

/** Puxa as conversas desde a data e cria os leads que faltam. Pagina pelo next_cursor. */
async function importarTintim(desde) {
  const conta = encodeURIComponent(process.env.TINTIM_ACCOUNT);
  let cursor = null, lidos = 0, criados = 0, existiam = 0, paginas = 0;
  do {
    const qs = new URLSearchParams({ page_size: '100', first_message_start: desde });
    if (cursor) qs.set('cursor', cursor);
    const r = await tintimGet('/accounts/' + conta + '/leads?' + qs.toString());
    for (const item of r.results || []) {
      lidos++;
      const l = leTintim(item);
      if (!l.data) l.data = item.first_message_datetime || item.created;
      if (item.origin && typeof item.origin === 'object' && !l.campanha) {
        l.campanha = txt(item.origin.utm_campaign) || txt(item.origin.campaign_name) || txt(item.origin.name);
      }
      const res = await registraLeadTintim(l, 'importacao');
      if (res.criado) criados++; else if (res.paciente_id) existiam++;
    }
    cursor = r.next_cursor || null;
    paginas++;
    if (!cursor && r.has_next) break;   // sem cursor nao ha como seguir com seguranca
  } while (cursor && paginas < 50);
  return { desde, lidos, criados, ja_existiam: existiam };
}

router.post('/tintim/importar', auth.exigeLogin, aw(async (req, res) => {
  if (!apiLigada()) return res.status(400).json({ erro: 'a API do Tintim ainda nao foi ligada (falta o token no Railway)' });
  const dias = Math.min(365, Math.max(1, parseInt((req.body || {}).dias, 10) || 30));
  try {
    const r = await importarTintim(D.soma(D.hoje(), -dias));
    console.log('Importacao do Tintim: ' + r.criados + ' novos de ' + r.lidos + ' lidos (' + dias + ' dias)');
    res.json(r);
  } catch (e) {
    console.error('Importacao do Tintim falhou:', e.message);
    res.status(502).json({ erro: 'o Tintim nao respondeu: ' + e.message.slice(0, 200) });
  }
}));

/** Rede de seguranca: a cada 15 min busca os ultimos 2 dias, caso algum webhook tenha falhado. */
function sincronizacaoAutomatica() {
  if (!apiLigada()) return;
  const roda = () => importarTintim(D.soma(D.hoje(), -2))
    .then((r) => { if (r.criados) console.log('Tintim: ' + r.criados + ' lead(s) novo(s) pela sincronizacao'); })
    .catch((e) => console.error('Sincronizacao do Tintim falhou:', e.message));
  setTimeout(roda, 60 * 1000);
  setInterval(roda, 15 * 60 * 1000);
  console.log('Sincronizacao do Tintim ligada (a cada 15 min).');
}

/** Ultimas chegadas do Tintim, para conferir se a integracao esta viva. */
router.get('/tintim/eventos', auth.exigeLogin, aw(async (req, res) => {
  const { rows } = await q('SELECT id, recebido_em, resultado, paciente_id FROM tintim_eventos ORDER BY id DESC LIMIT 20');
  res.json({ ligado: !!(process.env.TINTIM_TOKEN && process.env.TINTIM_TOKEN.length >= 16), api_ligada: apiLigada(), eventos: rows });
}));

module.exports = { router, anota, STATUS_CRM, ROTULO_CRM, RESULTADOS, leTintim, origemDaFonte, sincronizacaoAutomatica };
