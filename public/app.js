/* Painel diario + CRM da Dra. Geisebel Bernardes.
   Os numeros vem da API; o simulador roda no navegador. */
(function () {
  'use strict';

  /* ================= formatos ================= */
  var BRL  = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL', maximumFractionDigits: 0 });
  var BRL2 = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL', minimumFractionDigits: 2, maximumFractionDigits: 2 });
  var N0   = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 0 });
  var N1   = new Intl.NumberFormat('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 });

  var el = function (id) { return document.getElementById(id); };
  var MESES = ['Janeiro','Fevereiro','Março','Abril','Maio','Junho','Julho','Agosto','Setembro','Outubro','Novembro','Dezembro'];
  var MES_CURTO = ['Jan','Fev','Mar','Abr','Mai','Jun','Jul','Ago','Set','Out','Nov','Dez'];
  var WD = ['Dom','Seg','Ter','Qua','Qui','Sex','Sáb'];

  var ROTULO_ORIGEM = { trafego:'Anúncio Meta', organico:'Instagram orgânico', google:'Google', indicacao:'Indicação',
                        retorno:'Paciente antiga', outro:'Outros' };
  var ROTULO_STATUS = { novo:'Novo', em_conversa:'Em conversa', agendado:'Agendado', confirmado:'Confirmou',
                        compareceu:'Veio', faltou:'Faltou', fechou:'Fechou', nao_fechou:'Não fechou' };
  var ROTULO_OPO = { em_aberto:'Em aberto', follow_up:'Follow-up', fechou:'Fechou', perdeu:'Perdeu' };
  var MOTIVOS_PERDA = ['Achou caro', 'Vai pensar / sumiu', 'Fechou em outra clínica', 'Não é o momento', 'Outro'];
  var CAT = [];              // catálogo de procedimentos
  var CORES = ['#2563EB','#8B5CF6','#10B981','#F59E0B','#EC4899','#06B6D4','#6366F1','#EF4444'];

  function corDoNome(nome) {
    var s = 0;
    for (var i = 0; i < nome.length; i++) s = (s * 31 + nome.charCodeAt(i)) >>> 0;
    return CORES[s % CORES.length];
  }
  function iniciais(nome) {
    var p = String(nome || '?').trim().split(/\s+/);
    return ((p[0] || '?')[0] + (p.length > 1 ? p[p.length - 1][0] : '')).toUpperCase();
  }
  /** Data ISO -> '02/12'. Nunca passa por new Date() local, que desloca o dia. */
  function dataCurta(iso) {
    if (!iso) return '—';
    var p = iso.split('-');
    return p[2] + '/' + p[1];
  }
  /** Data ISO somada de n dias, sem fuso. */
  function somaDias(iso, n) {
    var p = iso.split('-');
    var d = new Date(Date.UTC(Number(p[0]), Number(p[1]) - 1, Number(p[2]) + n, 12));
    return d.toISOString().slice(0, 10);
  }
  /** Link do WhatsApp com o número limpo; DDI 55 quando faltar. */
  function linkWa(tel, texto) {
    var d = String(tel || '').replace(/\D/g, '');
    if (!d) return null;
    if (d.length <= 11) d = '55' + d;
    return 'https://wa.me/' + d + (texto ? '?text=' + encodeURIComponent(texto) : '');
  }
  function botaoWa(tel, texto) {
    var u = linkWa(tel, texto);
    return u ? '<a class="wa" href="' + u + '" target="_blank" rel="noopener"><svg viewBox="0 0 24 24"><path d="M21 11.5a8.4 8.4 0 0 1-12.4 7.4L3 21l2.1-5.4A8.5 8.5 0 1 1 21 11.5z"/></svg>WhatsApp</a>' : '';
  }
  function primeiroNome(n) { return String(n || '').trim().split(/\s+/)[0]; }
  function pctTxt(v, casas) { return v === null || v === undefined ? '—' : N1.format(v) + '%'; }
  function dinTxt(v) { return v === null || v === undefined ? '—' : BRL.format(v); }

  /* ================= rede ================= */
  function api(caminho, opcoes) {
    var o = opcoes || {};
    o.credentials = 'same-origin';
    if (o.body && typeof o.body !== 'string') {
      o.headers = Object.assign({ 'content-type': 'application/json' }, o.headers || {});
      o.body = JSON.stringify(o.body);
    }
    return fetch('/api' + caminho, o).then(function (r) {
      if (r.status === 401) { location.href = '/login.html'; throw new Error('sessão expirada'); }
      return r.json().then(function (j) {
        if (!r.ok) throw new Error(j.erro || 'falha na requisição');
        return j;
      }).catch(function (e) {
        if (e instanceof SyntaxError) throw new Error('resposta inesperada do servidor');
        throw e;
      });
    });
  }

  var tToast;
  function toast(msg, erro) {
    var t = el('toast');
    t.textContent = msg;
    t.classList.toggle('erro', !!erro);
    t.classList.add('on');
    clearTimeout(tToast);
    tToast = setTimeout(function () { t.classList.remove('on'); }, 2800);
  }

  /* ================= modal ================= */
  function abreModal(html) {
    el('modal-cx').innerHTML = '<div class="puxador"></div>' + html;
    el('modal').classList.add('on');
    document.body.style.overflow = 'hidden';
  }
  function fechaModal() {
    el('modal').classList.remove('on');
    document.body.style.overflow = '';
  }
  el('modal').addEventListener('click', function (ev) { if (ev.target === this) fechaModal(); });
  document.addEventListener('keydown', function (ev) { if (ev.key === 'Escape') fechaModal(); });

  /* ================= estado ================= */
  var P = null;              // resposta de /api/painel
  var CHAVE_SIM = 'metas-sim-v3';
  var S = { inv: 200, cpl: 18, ag: 5, fe: 70, tk: 8000, ou: 0, dias: 30 };
  var META = 100000;
  var nota = '';
  var hojeISO = null;

  function salvaSim() { try { localStorage.setItem(CHAVE_SIM, JSON.stringify(S)); } catch (e) {} }
  function carregaSim() {
    try {
      var o = JSON.parse(localStorage.getItem(CHAVE_SIM) || 'null');
      if (o) for (var k in S) if (typeof o[k] === 'number' && isFinite(o[k])) S[k] = o[k];
    } catch (e) {}
  }

  /* ================= navegação ================= */
  var ABAS = [
    { id: 'hoje',      nome: 'Hoje',      icone: 'M8 2v4M16 2v4M3 10h18M5 4h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2' },
    { id: 'agenda',    nome: 'Agenda',    icone: 'M3 9h18M8 2v4M16 2v4M5 4h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2M8 13h2M14 13h2M8 17h2M14 17h2' },
    { id: 'crm',       nome: 'CRM',       icone: 'M3 4h18l-7 8.5V19l-4 2v-8.5z' },
    { id: 'painel',    nome: 'Painel',    icone: 'M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-7H9v7H4a1 1 0 0 1-1-1z' },
    { id: 'dia',       nome: 'Dia',       icone: 'M7 16v-4M12 16V8M17 16v-6M4 4h16v16H4z' },
    { id: 'metas',     nome: 'Metas',     icone: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18M12 7a5 5 0 1 0 0 10 5 5 0 0 0 0-10M12 11a1 1 0 1 0 0 2 1 1 0 0 0 0-2' }
  ];
  var abaAtual = 'hoje';

  function montaNav() {
    // No computador a navegacao e so a barra de icones da esquerda; no celular, a barra de baixo.
    var rodape = el('navmob');
    rodape.innerHTML = '';
    ABAS.forEach(function (a) {
      var m = document.createElement('button');
      m.dataset.aba = a.id;
      m.innerHTML = '<svg viewBox="0 0 24 24"><path d="' + a.icone + '"/></svg><span>' + a.nome + '</span>';
      m.addEventListener('click', function () { vaPara(a.id); });
      rodape.appendChild(m);
    });
  }

  function vaPara(id) {
    abaAtual = id;
    var aba = ABAS.filter(function (a) { return a.id === id; })[0];
    if (aba) el('titulo-aba').textContent = aba.nome;
    if (id !== 'crm') fechaGaveta();
    ABAS.forEach(function (a) {
      var ativa = a.id === id;
      var v = el('v-' + a.id);
      if (v) v.classList.toggle('on', ativa);
    });
    document.querySelectorAll('[data-aba]').forEach(function (b) {
      b.classList.toggle('on', b.dataset.aba === id);
    });
    document.querySelectorAll('[data-ir]').forEach(function (b) {
      b.classList.toggle('on', b.dataset.ir === id);
    });
    window.scrollTo({ top: 0, behavior: 'auto' });
    if (id === 'hoje') carregaHoje();
    if (id === 'pacientes') carregaPacientes();
    if (id === 'crm') carregaCRM();
    if (id === 'agenda') carregaAgenda();
    if ((id === 'painel' || id === 'metas') && P) carregaPainel();   // sempre com os números do banco
    if (id === 'dia') carregaDias();
  }
  document.querySelectorAll('[data-ir]').forEach(function (b) {
    b.addEventListener('click', function () { vaPara(b.dataset.ir); });
  });

  /* ================= PAINEL ================= */

  function carregaPainel() {
    return api('/painel').then(function (dados) {
      P = dados;
      hojeISO = dados.data;
      META = Number(dados.meta.meta) || 100000;
      nota = dados.config.anotacao || '';

      var primeiraVez = !localStorage.getItem(CHAVE_SIM);
      if (primeiraVez) semeiaSimulador();
      S.dias = S.dias || diasNoMes(hojeISO);

      el('me').textContent = '··';
      api('/eu').then(function (r) { el('me').textContent = iniciais(r.usuario.nome); }).catch(function () {});

      montaMes();
      montaCenarios();
      sincronizaControles();
      renderPainel();
      carregaMeses();
    });
  }

  /* Na primeira abertura os sliders partem do que foi medido, mas só quando há
     amostra suficiente. Semear com 3 consultas produz uma projeção absurda, e
     a projeção absurda é a que vira decisão de orçamento. Sem amostra, parte
     das metas configuradas. */
  var MINIMO = { cpl: 20, ag: 30, fe: 5, tk: 3 };

  function semeiaSimulador() {
    var m = P.periodos.mes, mt = P.metas_taxa;
    S.cpl = (m.cpl && m.leads_trafego_meta >= MINIMO.cpl) ? m.cpl : (mt.cpl || 18);
    S.ag  = (m.taxa_agendamento && m.leads >= MINIMO.ag) ? m.taxa_agendamento : (mt.agendamento || 5);
    S.fe  = (m.taxa_fechamento && m.compareceram >= MINIMO.fe) ? m.taxa_fechamento : (mt.fechamento || 70);
    S.tk  = (m.ticket_medio && m.fecharam >= MINIMO.tk) ? m.ticket_medio : (mt.ticket || 8000);

    var invDia = m.dias_lancados >= 5 ? m.investimento / m.dias_lancados : 0;
    if (invDia > 0) S.inv = Math.round(invDia / 10) * 10;

    S.cpl = Math.min(45, Math.max(5, S.cpl));
    S.ag  = Math.min(20, Math.max(1, S.ag));
    S.fe  = Math.min(100, Math.max(20, S.fe));
    S.tk  = Math.min(20000, Math.max(2000, S.tk));
    S.inv = Math.min(600, Math.max(0, S.inv));
    S.dias = diasNoMes(hojeISO);
    salvaSim();
  }

  function diasNoMes(isoData) {
    var p = isoData.split('-');
    return new Date(Date.UTC(Number(p[0]), Number(p[1]), 0)).getUTCDate();
  }

  /* ---- grade de dias ---- */
  var NDIAS = 30, DIAHOJE = 1, LARG = 38;

  function montaMes() {
    var p = hojeISO.split('-');
    var ano = Number(p[0]), mes = Number(p[1]) - 1;
    NDIAS = diasNoMes(hojeISO);
    DIAHOJE = Number(p[2]);

    el('t-ritmo').textContent = 'Ritmo de ' + MESES[mes];
    el('hdr-mes').textContent = MESES[mes] + ' ' + ano;

    var dh = el('days'); dh.innerHTML = '';
    for (var i = 1; i <= NDIAS; i++) {
      var wd = new Date(Date.UTC(ano, mes, i)).getUTCDay();
      var fds = (wd === 0 || wd === 6);
      var c = document.createElement('div');
      c.className = 'day' + (fds ? ' we' : '') + (i === DIAHOJE ? ' now' : '');
      c.innerHTML = (i === DIAHOJE ? '<span class="pin"></span>' : '') +
        '<span class="d">' + WD[wd] + '</span><span class="n">' + i + '</span>';
      dh.appendChild(c);
    }

    var TR = [
      { k: 'leads', nm: 'Leads',         sb: 'chegam no WhatsApp',   ic: '💬', cls: 'g', bg: '#ECFDF5' },
      { k: 'agen',  nm: 'Agendamentos',  sb: 'consultas marcadas',   ic: '📅', cls: 'v', bg: '#F5F3FF' },
      { k: 'proc',  nm: 'Procedimentos', sb: 'fechados na consulta', ic: '🤝', cls: 's', bg: '#EFF6FF' },
      { k: 'fat',   nm: 'Faturamento',   sb: 'total do mês',         ic: '💰', cls: 'i', bg: '#EEF2FF' }
    ];
    var lr = el('tl-rows'), tr = el('tl-tracks');
    lr.innerHTML = ''; tr.innerHTML = '';
    TR.forEach(function (t) {
      var r = document.createElement('div');
      r.className = 'row';
      r.innerHTML = '<div class="dot" style="background:' + t.bg + '">' + t.ic + '</div>' +
        '<div><div class="nm">' + t.nm + '</div><div class="sb">' + t.sb + '</div></div>';
      lr.appendChild(r);

      var w = document.createElement('div');
      w.className = 'trow';
      var cells = '<div class="cells">';
      for (var i = 1; i <= NDIAS; i++) {
        var wd = new Date(Date.UTC(ano, mes, i)).getUTCDay();
        cells += '<div class="cell' + ((wd === 0 || wd === 6) ? ' we' : '') + '"><i></i></div>';
      }
      cells += '</div><div class="bar ' + t.cls + '" id="bar-' + t.k + '"><span class="bn"></span>' +
               '<span class="bc"><b></b><span></span></span></div>';
      w.innerHTML = cells;
      tr.appendChild(w);
    });

    var nl = el('nowline');
    nl.hidden = false;
    nl.style.left = ((DIAHOJE - 0.5) * LARG) + 'px';
    var r = el('tl-r');
    if (r && DIAHOJE > 6) r.scrollLeft = Math.max(0, (DIAHOJE - 6) * LARG);
  }

  /* ---- simulação ---- */
  function calc() {
    var invMes = S.inv * S.dias;
    var leads = S.cpl > 0 ? invMes / S.cpl : 0;
    var agen = leads * (S.ag / 100);
    var proc = agen * (S.fe / 100);
    var fatTrf = proc * S.tk;
    var fatTot = fatTrf + S.ou;
    var alvo = Math.max(0, META - S.ou);
    var procNec = S.tk > 0 ? alvo / S.tk : 0;
    var agenNec = S.fe > 0 ? procNec / (S.fe / 100) : Infinity;
    var leadNec = S.ag > 0 ? agenNec / (S.ag / 100) : Infinity;
    return {
      invMes: invMes, leads: leads, leadDia: S.dias > 0 ? leads / S.dias : 0,
      agen: agen, proc: proc, fatTrf: fatTrf, fatTot: fatTot,
      pc: META > 0 ? fatTot / META * 100 : 0,
      cac: proc > 0 ? invMes / proc : 0, roas: invMes > 0 ? fatTrf / invMes : 0,
      cad: agen > 0 ? S.dias / agen : 0,
      procNec: procNec, agenNec: agenNec, leadNec: leadNec
    };
  }

  function renderPainel() {
    if (!P) return;
    var d = calc();

    el('hdr-meta').textContent = BRL.format(META);

    /* --- alerta do dia anterior --- */
    // Os avisos do dia agora ficam no topo da Hoje; o Painel fica só com os números.
    var al = el('alerta-dia') || document.createElement('div');
    if (!P.ontem_preenchido.dia_lancado) {
      al.innerHTML = '<div class="aviso"><span class="ai">📌</span><div>O dia ' + dataCurta(P.ontem) +
        ' ainda não teve investimento e leads lançados. Sem isso, CPL, custo por agendamento e CAC ficam sem base.' +
        ' <b style="text-decoration:underline;cursor:pointer" id="ir-dia">Lançar agora</b></div></div>';
      var b = al.querySelector('#ir-dia');
      if (b) b.addEventListener('click', function () { vaPara('dia'); el('d-data').value = P.ontem; });
    } else al.innerHTML = '';

    var sr = P.consultas_sem_resultado;
    if (sr && sr.total > 0) {
      al.insertAdjacentHTML('beforeend', '<div class="aviso"><span class="ai">⚠️</span><div>' + sr.total +
        ' consulta' + (sr.total === 1 ? '' : 's') + ' dos últimos 30 dias ainda sem Veio ou Faltou (a mais antiga em ' +
        dataCurta(sr.mais_antiga) + '). Sem isso o comparecimento não é medido. ' +
        '<b style="text-decoration:underline;cursor:pointer" id="ir-pend">Marcar agora</b></div></div>');
      al.querySelector('#ir-pend').addEventListener('click', function () { el('hoje-data').value = sr.mais_antiga; vaPara('hoje'); });
    }
    var sa = P.agenda_sem_resultado;
    if (sa && sa.total > 0) {
      al.insertAdjacentHTML('beforeend', '<div class="aviso"><span class="ai">⚠️</span><div>' + sa.total +
        ' atendimento' + (sa.total === 1 ? '' : 's') + ' da Agenda dos últimos 30 dias sem valor e sem Veio ou Faltou (o mais antigo em ' +
        dataCurta(sa.mais_antiga) + '). Sem isso o comparecimento e as vendas do mês ficam incompletos. ' +
        '<b style="text-decoration:underline;cursor:pointer" id="ir-pend-ag">Preencher na Agenda</b></div></div>');
      al.querySelector('#ir-pend-ag').addEventListener('click', function () { vaPara('agenda'); });
    }
    if (P.follow_ups_pendentes > 0) {
      al.insertAdjacentHTML('beforeend', '<div class="aviso neutro"><span class="ai">💬</span><div>' + P.follow_ups_pendentes +
        ' follow-up' + (P.follow_ups_pendentes === 1 ? '' : 's') + ' de orçamento para hoje. ' +
        '<b style="text-decoration:underline;cursor:pointer" id="ir-fu">Ver na aba Hoje</b></div></div>');
      al.querySelector('#ir-fu').addEventListener('click', function () { el('hoje-data').value = hojeISO; vaPara('hoje'); });
    }

    /* --- orb e projeção --- */
    var pc = Math.max(0, d.pc);
    el('orb-pc').textContent = N0.format(Math.round(Math.min(999, pc))) + '%';
    var orb = el('orb');
    orb.classList.toggle('good', pc >= 100);
    orb.classList.toggle('warn', pc < 80);
    el('fat').textContent = N0.format(Math.round(d.fatTot));
    var gap = d.fatTot - META;
    el('cap').textContent = gap >= 0
      ? 'A projeção passa a meta em ' + BRL.format(gap) + ', investindo ' + BRL.format(d.invMes) + ' no mês.'
      : 'Faltam ' + BRL.format(-gap) + ' para a meta de ' + BRL.format(META) + '.';

    var pl = el('pills'); pl.innerHTML = '';
    function pz(txt, cls) {
      var s = document.createElement('span');
      s.className = 'pz' + (cls ? ' ' + cls : '');
      s.textContent = txt;
      pl.appendChild(s);
    }
    pz(N1.format(d.roas) + 'x de retorno', d.roas >= 8 ? 'ok' : 'bad');
    pz(N0.format(Math.round(d.proc)) + ' procedimentos');
    pz('CAC ' + BRL.format(d.cac), d.cac <= S.tk * 0.25 ? 'ok' : 'bad');

    /* --- barras do ritmo --- */
    var un = function (v) { return N0.format(Math.round(v)); };
    var mil = function (v) { return v >= 1000 ? 'R$ ' + N0.format(Math.round(v / 1000)) + ' mil' : BRL.format(v); };
    var linhas = {
      leads: { got: d.leads,  need: d.leadNec, fmt: un,  gap: un },
      agen:  { got: d.agen,   need: d.agenNec, fmt: un,  gap: un },
      proc:  { got: d.proc,   need: d.procNec, fmt: un,  gap: un },
      fat:   { got: d.fatTot, need: META,      fmt: function (v) { return BRL.format(v); }, gap: mil }
    };
    var nomes = { leads: 'Leads', agen: 'Agendamentos', proc: 'Procedimentos', fat: 'Faturamento' };
    var largura = NDIAS * LARG - 8;
    Object.keys(linhas).forEach(function (k) {
      var r = linhas[k], bar = el('bar-' + k);
      if (!bar) return;
      var frac = (isFinite(r.need) && r.need > 0) ? Math.min(1, r.got / r.need) : 0;
      bar.style.width = Math.max(132, largura * frac) + 'px';
      bar.querySelector('.bn').textContent = nomes[k] + ' · ' + r.fmt(r.got) + ' de ' + (isFinite(r.need) ? r.fmt(r.need) : '—');
      var pronto = frac >= 0.999;
      bar.querySelector('.bc b').style.background = pronto ? '#10B981' : '#F43F5E';
      bar.querySelector('.bc span').textContent = pronto ? 'No ritmo'
        : (isFinite(r.need) ? 'faltam ' + r.gap(Math.max(0, r.need - r.got)) : 'sem meta');
    });

    renderTaxas();
    renderFunil();
    renderOrigens();
    renderOndeEstamos();
    renderVendidoRecebido();
    renderAlavancas(d);
    renderRitmo(d);
    marcaCenarios();


  }

  /* ---- taxas medidas vs meta ---- */
  function renderTaxas() {
    var qual = el('tx-periodo').value;
    var m = P.periodos[qual];
    var mt = P.metas_taxa;
    el('tx-periodo-l').textContent = qual === 'ontem' ? 'Ontem ' + dataCurta(P.ontem)
      : qual === 'sete_dias' ? 'Últimos 7 dias' : 'Mês inteiro';

    var itens = [
      { k: 'Lead → agendamento', v: m.taxa_agendamento,    meta: mt.agendamento,    tipo: 'pct', maior: true,
        base: m.agendados + ' de ' + m.leads + ' leads' },
      { k: 'Comparecimento',     v: m.taxa_comparecimento, meta: mt.comparecimento, tipo: 'pct', maior: true,
        base: m.compareceram + ' de ' + m.consultas_resolvidas + ' consultas' },
      { k: 'Fechamento',         v: m.taxa_fechamento,     meta: mt.fechamento,     tipo: 'pct', maior: true,
        base: m.fecharam + ' de ' + m.compareceram + ' que vieram' },
      { k: 'Comparecimento s/ marcadas', v: m.taxa_comparecimento_sobre_marcadas, meta: null, tipo: 'pct', maior: true,
        base: m.compareceram + ' de ' + m.consultas + ' marcadas' },
      { k: 'Fechamento s/ consultas',    v: m.taxa_fechamento_sobre_consultas,    meta: null, tipo: 'pct', maior: true,
        base: m.fecharam + ' de ' + m.consultas + ' consultas' },
      { k: 'Retornos marcados',  v: m.retornos_marcados,   meta: null,              tipo: 'un',  maior: true,
        base: 'com retorno agendado no periodo' },
      { k: 'Ticket médio',       v: m.ticket_medio,        meta: mt.ticket,         tipo: 'rs',  maior: true,
        base: m.fecharam + ' fechamento' + (m.fecharam === 1 ? '' : 's') },
      { k: 'Custo por lead',     v: m.cpl,                 meta: mt.cpl,            tipo: 'rs',  maior: false,
        base: dinTxt(m.investimento) + ' / ' + m.leads_trafego_meta + ' leads' },
      { k: 'Custo por agend.',   v: m.custo_agendamento,   meta: null,              tipo: 'rs',  maior: false,
        base: m.agendados_trafego + ' do tráfego' },
      { k: 'Custo por comparec.', v: m.custo_comparecimento, meta: null,            tipo: 'rs',  maior: false,
        base: m.compareceram_trafego + ' do tráfego vieram' },
      { k: 'CAC',                v: m.cac,                 meta: null,              tipo: 'rs',  maior: false,
        base: m.fecharam_trafego + ' fechamento' + (m.fecharam_trafego === 1 ? '' : 's') + ' do tráfego' },
      { k: 'Retorno do tráfego', v: m.retorno_trafego,     meta: null,              tipo: 'x',   maior: true,
        base: dinTxt(m.faturamento_trafego) + ' sobre o investido' }
    ];

    var PRINCIPAIS = ['Lead → agendamento', 'Comparecimento', 'Fechamento', 'Ticket médio', 'Custo por lead', 'CAC'];
    if (!taxasTodas) itens = itens.filter(function (it) { return PRINCIPAIS.indexOf(it.k) >= 0; });
    el('tx-todas').textContent = taxasTodas ? 'Mostrar só as principais' : 'Ver todas as taxas';
    var alvo = el('taxas'); alvo.innerHTML = '';
    itens.forEach(function (it) {
      var txt = it.v === null || it.v === undefined ? '—'
        : it.tipo === 'pct' ? N1.format(it.v) + '%'
        : it.tipo === 'rs' ? BRL.format(it.v)
        : it.tipo === 'un' ? N0.format(it.v)
        : N1.format(it.v) + 'x';

      // A cor diz se está bom; a seta diz para que lado saiu da meta.
      // Um CPL acima da meta é ▲ e vermelho ao mesmo tempo, e isso é o certo.
      var classe = 'cinza', seta = '';
      if (it.v !== null && it.v !== undefined && it.meta) {
        var bom = it.maior ? it.v >= it.meta : it.v <= it.meta;
        classe = bom ? 'verde' : 'vermelho';
        seta = it.v >= it.meta ? '▲' : '▼';
      }
      var metaTxt = it.meta
        ? ('meta ' + (it.tipo === 'pct' ? N1.format(it.meta) + '%' : BRL.format(it.meta)))
        : it.base;

      var c = document.createElement('div');
      c.className = 'tx';
      c.innerHTML = '<div class="k">' + it.k + '</div>' +
        '<div class="linha"><span class="v ' + classe + '">' + txt + '</span>' +
        '<span class="seta ' + classe + '">' + seta + '</span></div>' +
        '<div class="m">' + metaTxt + '</div>';
      alvo.appendChild(c);
    });

    if (m.consultas_pendentes > 0) {
      var aviso = document.createElement('div');
      aviso.className = 'tx';
      aviso.style.gridColumn = '1 / -1';
      aviso.innerHTML = '<div class="m" style="margin:0">' + m.consultas_pendentes +
        ' consulta' + (m.consultas_pendentes === 1 ? '' : 's') +
        ' sem resultado marcado neste período. O comparecimento só conta as já resolvidas.</div>';
      alvo.appendChild(aviso);
    }
  }
  var taxasTodas = false;
  el('tx-periodo').addEventListener('change', renderTaxas);
  el('tx-todas').addEventListener('click', function () { taxasTodas = !taxasTodas; renderTaxas(); });

  /* ---- funil ---- */
  function renderFunil() {
    var f = P.funil, max = Math.max.apply(null, f.map(function (e) { return e.valor; })) || 1;
    var cores = ['linear-gradient(90deg,#34D399,#10B981)', 'linear-gradient(90deg,#8B5CF6,#6D4AED)',
                 'linear-gradient(90deg,#93C5FD,#60A5FA)', 'linear-gradient(90deg,#818CF8,#6366F1)'];
    var alvo = el('funil'); alvo.innerHTML = '';
    f.forEach(function (e, i) {
      var pctLarg = Math.max(3, (e.valor / max) * 100);
      var w = document.createElement('div');
      w.className = 'fet';
      w.innerHTML = '<span class="fn">' + e.nome + '</span>' +
        '<span class="fb"><i style="width:' + pctLarg + '%;background:' + cores[i] + '"></i></span>' +
        '<span class="fv">' + N0.format(e.valor) + '</span>';
      alvo.appendChild(w);
    });
  }

  /* ---- por origem ---- */
  function renderOrigens() {
    var lista = P.origens.filter(function (o) { return o.leads > 0 || o.faturamento > 0 || o.compareceram > 0; })
      .sort(function (a, b) { return b.faturamento - a.faturamento || b.leads - a.leads; });
    var alvo = el('origens'); alvo.innerHTML = '';
    if (!lista.length) {
      alvo.innerHTML = '<div class="vazio"><b>Nada lançado ainda</b>Os leads aparecem aqui conforme forem cadastrados.</div>';
      return;
    }
    var h = '<div class="tab-wrap"><table class="tab-org"><thead><tr><th>Origem</th><th>Leads</th><th>Agend.</th>' +
      '<th>Vieram</th><th>Vendas</th><th>Vendido</th></tr></thead><tbody>';
    lista.forEach(function (o) {
      h += '<tr><td>' + (ROTULO_ORIGEM[o.origem] || o.origem) + '</td><td>' + o.leads + '</td><td>' + o.agendados +
        '</td><td>' + o.compareceram + '</td><td>' + o.fechamentos + '</td><td>' + BRL.format(o.faturamento) + '</td></tr>';
    });
    h += '</tbody></table></div>';

    var t = P.origens.filter(function (o) { return o.origem === 'trafego'; })[0];
    if (t && t.investimento > 0) {
      h += '<div class="stats" style="margin-top:12px">' +
        '<div class="stat"><div class="k">Custo por lead</div><div class="v">' + (t.custo_lead === null ? '—' : BRL2.format(t.custo_lead)) + '</div><div class="d">Anúncio Meta</div></div>' +
        '<div class="stat"><div class="k">Por comparecimento</div><div class="v">' + dinTxt(t.custo_comparecimento) + '</div><div class="d">' + t.compareceram + ' vieram</div></div>' +
        '<div class="stat"><div class="k">Por venda</div><div class="v">' + dinTxt(t.custo_venda) + '</div><div class="d">' + t.fechamentos + ' vendas</div></div>' +
        '<div class="stat"><div class="k">Retorno</div><div class="v">' + (t.retorno === null ? '—' : N1.format(t.retorno) + '<em>x</em>') + '</div><div class="d">sobre ' + BRL.format(t.investimento) + '</div></div>' +
        '</div>';
    }
    alvo.innerHTML = h;
  }

  /* ---- o mês em números ---- */
  function renderVendidoRecebido() {
    var m = P.periodos.mes, mt = P.meta;
    var p = hojeISO.split('-');
    el('t-resumo').textContent = MESES[Number(p[1]) - 1] + ' em números';
    var pc = mt.meta > 0 ? mt.faturado / mt.meta * 100 : 0;
    var esperado = DIAHOJE / NDIAS * 100;     // onde o mês deveria estar hoje, em linha reta
    el('mb-vend').textContent = BRL.format(mt.faturado);
    el('mb-meta').textContent = BRL.format(mt.meta);
    el('mb-pc').textContent = N0.format(Math.round(pc)) + '%';
    var fill = el('mb-fill');
    fill.style.width = Math.min(100, pc) + '%';
    fill.classList.toggle('atras', pc < esperado);
    el('mb-hoje').style.left = Math.min(100, esperado) + '%';
    el('mb-sub').textContent = mt.falta <= 0 ? 'Meta batida.'
      : 'Faltam ' + BRL.format(mt.falta) + ' em ' + mt.dias_restantes + ' dia' + (mt.dias_restantes === 1 ? '' : 's') +
        ': ' + BRL.format(mt.por_dia || 0) + ' por dia, ou cerca de ' + mt.procedimentos_restantes +
        ' procedimento' + (mt.procedimentos_restantes === 1 ? '' : 's') + '. ' +
        (pc < esperado ? 'Abaixo do ritmo (a linha marca onde o mês deveria estar hoje).' : 'No ritmo.');

    el('vr-rec').innerHTML = '<em>R$ </em>' + N0.format(Math.round(m.recebido));
    el('vr-rec-d').textContent = m.recebimentos + ' entrada' + (m.recebimentos === 1 ? '' : 's');
    el('rs-leads').textContent = N0.format(m.leads);
    el('rs-leads-d').textContent = m.agendados + ' agendaram (' + pctTxt(m.taxa_agendamento) + ')';
    el('rs-vieram').textContent = N0.format(m.compareceram);
    el('rs-vieram-d').textContent = 'de ' + m.consultas_resolvidas + ' consultas (' + pctTxt(m.taxa_comparecimento) + ')';
    el('rs-fech').textContent = N0.format(m.fecharam);
    el('rs-fech-d').textContent = 'de ' + m.compareceram + ' que vieram (' + pctTxt(m.taxa_fechamento) + ')';
    el('vr-tk').innerHTML = m.ticket_medio === null ? '—' : '<em>R$ </em>' + N0.format(Math.round(m.ticket_medio));
    el('vr-vend-d').textContent = m.vendas + ' venda' + (m.vendas === 1 ? '' : 's') + ' no mês';
  }
  el('b-receb').addEventListener('click', function () { modalRecebimento(null); });

  /* ---- onde estamos ---- */
  function renderOndeEstamos() {
    var m = P.meta;
    el('s-feito').innerHTML = '<em>R$ </em>' + N0.format(Math.round(m.faturado));
    el('s-feito-d').textContent = m.pc !== null ? N0.format(Math.round(m.pc)) + '% da meta' : 'do mês';
    el('s-falta').innerHTML = '<em>R$ </em>' + N0.format(Math.round(m.falta));
    el('s-falta-d').textContent = 'para a meta';
    el('s-pf').textContent = m.procedimentos_restantes === null ? '—' : N0.format(m.procedimentos_restantes);
    el('s-pf-d').textContent = 'no ticket de ' + BRL.format(m.ticket_alvo);
    el('s-pd').innerHTML = m.por_dia === null ? '—' : '<em>R$ </em>' + N0.format(Math.round(m.por_dia));
    el('s-pd-d').textContent = m.dias_restantes + ' dia' + (m.dias_restantes === 1 ? '' : 's') + ' no mês';

    var avulsas = P.periodos.mes.consultas_avulsas;
    el('avulsas-v').innerHTML = '<em>R$ </em>' + N0.format(Math.round(P.periodos.mes.faturamento_consultas));
    el('avulsas-c').textContent = avulsas + ' veio e não fechou';
  }

  /* ---- alavancas ---- */
  function alavancas(d) {
    var cplNec = (isFinite(d.leadNec) && d.leadNec > 0) ? d.invMes / d.leadNec : NaN;
    var agNec  = d.leads > 0 ? (d.procNec / (S.fe / 100)) / d.leads * 100 : NaN;
    var feNec  = d.agen > 0 ? d.procNec / d.agen * 100 : NaN;
    var invNec = (isFinite(d.leadNec) && S.dias > 0) ? d.leadNec * S.cpl / S.dias : NaN;
    return [
      { k: 'cpl', ic: '💸', n: 'Custo por lead', c: 'Hoje em ' + BRL2.format(S.cpl),
        txt: isFinite(cplNec) && cplNec > 0 ? BRL2.format(cplNec) : 'fora de alcance',
        ok: cplNec >= S.cpl, gap: isFinite(cplNec) && S.cpl > 0 ? Math.abs(cplNec - S.cpl) / S.cpl : 9 },
      { k: 'ag', ic: '📅', n: 'Lead vira agendamento', c: 'Hoje em ' + N1.format(S.ag) + '%',
        txt: isFinite(agNec) && agNec <= 100 ? N1.format(agNec) + '%' : 'acima de 100%',
        ok: agNec <= S.ag, gap: isFinite(agNec) && S.ag > 0 ? Math.abs(agNec - S.ag) / S.ag : 9 },
      { k: 'fe', ic: '🤝', n: 'Consulta vira procedimento', c: 'Hoje em ' + N1.format(S.fe) + '%',
        txt: isFinite(feNec) && feNec <= 100 ? N1.format(feNec) + '%' : 'acima de 100%',
        ok: feNec <= S.fe, gap: isFinite(feNec) && S.fe > 0 ? Math.abs(feNec - S.fe) / S.fe : 9 },
      { k: 'inv', ic: '📈', n: 'Investimento por dia', c: 'Hoje em ' + BRL.format(S.inv),
        txt: isFinite(invNec) ? BRL.format(invNec) : 'fora de alcance',
        ok: invNec <= S.inv, gap: isFinite(invNec) && S.inv > 0 ? Math.abs(invNec - S.inv) / S.inv : 9 }
    ];
  }

  function renderAlavancas(d) {
    var L = el('levers'); L.innerHTML = '';
    var linhas = alavancas(d);
    var pend = linhas.filter(function (r) { return !r.ok && isFinite(r.gap); })
      .sort(function (a, b) { return a.gap - b.gap; });
    var quente = pend.length ? pend[0].k : null;

    linhas.forEach(function (r) {
      var w = document.createElement('div');
      w.className = 'lv' + (r.k === quente ? ' hot' : '');
      w.innerHTML = '<div class="li">' + r.ic + '</div>' +
        '<div class="lb"><div class="n">' + r.n + '</div><div class="c">' + r.c + '</div></div>' +
        '<div class="lr"><div class="need ' + (r.ok ? 'ok' : 'no') + '">' + r.txt + '</div>' +
        '<div class="tag ' + (r.ok ? 'ok' : 'no') + '">' + (r.ok ? 'com folga' : 'precisa mover') + '</div></div>';
      L.appendChild(w);
    });

    el('lev-note').textContent = 'Para bater ' + BRL.format(META) + ' são necessários ' +
      N0.format(Math.ceil(d.procNec)) + ' procedimentos no ticket de ' + BRL.format(S.tk) + '.' +
      (quente ? ' A alavanca destacada é a que exige o menor movimento.' : ' Nos números atuais a meta já fecha.');
  }

  function renderRitmo(d) {
    el('s-ld').textContent = N1.format(d.leadDia);
    el('s-lm').textContent = N0.format(Math.round(d.leads)) + ' no mês';
    el('s-ag').textContent = N0.format(Math.round(d.agen));
    el('s-ag-d').textContent = d.agen > 0 ? ('1 a cada ' + N1.format(d.cad) + ' dias') : 'nenhum';
    el('s-pr').textContent = N0.format(Math.round(d.proc));
    el('s-pr-d').textContent = N1.format(d.proc / 4.3) + ' por semana';
    el('s-iv').innerHTML = '<em>R$ </em>' + N0.format(Math.round(d.invMes));
    el('s-iv-d').textContent = BRL.format(S.inv) + ' por dia';
    el('s-cac').innerHTML = '<em>R$ </em>' + N0.format(Math.round(d.cac));
    el('s-ro').innerHTML = N1.format(d.roas) + '<em>x</em>';

    var ok = d.fatTot >= META && META > 0;
    el('bonus').classList.toggle('hot', ok);
    el('bonus-v').textContent = ok ? BRL.format(d.fatTot * 0.01) : 'R$ 0';
    el('bonus-t').textContent = ok ? 'liberado' : 'bloqueado';
    el('bonus-t').className = 'tag ' + (ok ? 'ok' : 'no');
  }

  /* ---- mês a mês ---- */
  function carregaMeses() {
    api('/meses?n=6').then(function (r) {
      var c = el('chart'); c.innerHTML = '';
      var max = Math.max.apply(null, r.meses.map(function (m) { return m.faturamento; }).concat([META])) * 1.12 || 1;
      r.meses.forEach(function (m) {
        var mesNum = Number(m.mes.slice(5, 7)) - 1;
        var h = Math.max(4, (m.faturamento / max) * 104);
        var w = document.createElement('div');
        w.className = 'bc';
        var cls = 'bb' + (m.faturamento >= META && META > 0 ? ' hl' : '');
        w.innerHTML = '<div class="bv">' + (m.vazio ? '—' : N0.format(Math.round(m.faturamento / 1000)) + 'k') + '</div>' +
          '<div class="' + cls + '" style="height:' + h + 'px"></div>' +
          '<div class="bl">' + MES_CURTO[mesNum] + '</div>';
        c.appendChild(w);
      });
      var vazios = r.meses.filter(function (m) { return m.vazio; }).length;
      el('chart-note').textContent = vazios
        ? 'Meses sem barra ainda não têm procedimento lançado no painel.'
        : 'Soma dos procedimentos fechados em cada mês.';
    }).catch(function () {});
  }

  /* ---- cenários ---- */
  function cenarios() {
    var mt = P ? P.metas_taxa : { cpl: 18, agendamento: 5, fechamento: 70 };
    var m = P ? P.periodos.mes : null;
    return [
      { id: 'real', nm: 'Números reais', ic: '📍', d: 'medido no mês',
        v: m && m.cpl ? { cpl: m.cpl, ag: m.taxa_agendamento || mt.agendamento, fe: m.taxa_fechamento || mt.fechamento }
                      : { cpl: mt.cpl, ag: mt.agendamento, fe: mt.fechamento } },
      { id: 'meta',   nm: 'Meta',         ic: '🎯', d: 'as metas de taxa', v: { cpl: mt.cpl, ag: mt.agendamento, fe: mt.fechamento } },
      { id: 'julho',  nm: 'Julho',        ic: '📗', d: 'CPL 21,61',        v: { cpl: 21.61, ag: 6.5, fe: 76.9 } },
      { id: 'agosto', nm: 'Agosto',       ic: '🏆', d: 'CPL 10,49',        v: { cpl: 10.49, ag: 4.9, fe: 80.0 } }
    ];
  }

  function montaCenarios() {
    var s = el('scn'); s.innerHTML = '';
    cenarios().forEach(function (p) {
      var b = document.createElement('button');
      b.className = 'sc'; b.type = 'button'; b.dataset.cen = p.id;
      b.innerHTML = '<div class="ci">' + p.ic + '</div><div class="cn">' + p.nm + '</div>' +
        '<div class="cd">' + p.d + '</div><div class="cb" data-v>—</div>';
      b.addEventListener('click', function () {
        S.cpl = Math.min(45, Math.max(5, p.v.cpl));
        S.ag  = Math.min(20, Math.max(1, p.v.ag));
        S.fe  = Math.min(100, Math.max(20, p.v.fe));
        sincronizaControles(); renderPainel(); salvaSim();
      });
      s.appendChild(b);
    });
  }

  function marcaCenarios() {
    cenarios().forEach(function (p) {
      var b = document.querySelector('.sc[data-cen="' + p.id + '"]');
      if (!b) return;
      var on = Math.abs(p.v.cpl - S.cpl) < 0.13 && Math.abs(p.v.ag - S.ag) < 0.06 && Math.abs(p.v.fe - S.fe) < 0.3;
      b.classList.toggle('on', on);
      var inv = S.inv * S.dias;
      var f = (p.v.cpl > 0 ? inv / p.v.cpl : 0) * (p.v.ag / 100) * (p.v.fe / 100) * S.tk + S.ou;
      b.querySelector('[data-v]').textContent = META > 0 ? N0.format(Math.round(f / META * 100)) + '% da meta' : '—';
    });
  }

  /* ---- controles ---- */
  var MAPA = [
    ['r-inv', 'inv', 'v-inv', function (v) { return BRL.format(v); }],
    ['r-cpl', 'cpl', 'v-cpl', function (v) { return BRL2.format(v); }],
    ['r-ag',  'ag',  'v-ag',  function (v) { return N1.format(v) + '%'; }],
    ['r-fe',  'fe',  'v-fe',  function (v) { return N1.format(v) + '%'; }],
    ['r-tk',  'tk',  'v-tk',  function (v) { return BRL.format(v); }],
    ['r-ou',  'ou',  'v-ou',  function (v) { return BRL.format(v); }]
  ];

  function sincronizaControles() {
    MAPA.forEach(function (m) { el(m[0]).value = S[m[1]]; el(m[2]).textContent = m[3](S[m[1]]); });
    el('i-meta').value = META;
    el('i-dias').value = S.dias;
    if (!P) return;
    var m = P.periodos.mes;
    el('h-cpl').textContent = 'Medido no mês: ' + (m.cpl ? BRL2.format(m.cpl) : 'sem dado ainda');
    el('h-ag').textContent  = 'Medido no mês: ' + pctTxt(m.taxa_agendamento);
    el('h-fe').textContent  = 'Medido no mês: ' + pctTxt(m.taxa_fechamento);
    el('h-tk').textContent  = 'Medido no mês: ' + (m.ticket_medio ? BRL.format(m.ticket_medio) : 'sem fechamento ainda');
    el('h-inv').textContent = m.dias_lancados
      ? 'Média lançada: ' + BRL.format(m.investimento / m.dias_lancados) + ' por dia'
      : 'Verba só de captação de leads';
  }

  MAPA.forEach(function (m) {
    el(m[0]).addEventListener('input', function () {
      S[m[1]] = parseFloat(this.value);
      el(m[2]).textContent = m[3](S[m[1]]);
      renderPainel(); salvaSim();
    });
  });

  var tMeta;
  el('i-meta').addEventListener('input', function () {
    var v = parseFloat(this.value);
    META = isFinite(v) && v >= 0 ? v : 0;
    renderPainel();
    clearTimeout(tMeta);
    tMeta = setTimeout(function () {
      api('/config', { method: 'PUT', body: { meta_mes: META } })
        .then(function () { return carregaPainel(); })
        .catch(function (e) { toast(e.message, true); });
    }, 900);
  });

  el('i-dias').addEventListener('input', function () {
    var v = parseInt(this.value, 10);
    S.dias = isFinite(v) && v > 0 ? v : 1;
    renderPainel(); salvaSim();
  });


  /* ================= catálogo ================= */
  function carregaCatalogo() {
    return api('/procedimentos').then(function (r) {
      CAT = r.procedimentos;
      el('dl-proc').innerHTML = CAT.filter(function (c) { return c.ativo; })
        .map(function (c) { return '<option value="' + esc(c.nome) + '">'; }).join('');
    }).catch(function () {});
  }
  function precoDoCatalogo(nome) {
    var n = String(nome || '').trim().toLowerCase();
    for (var i = 0; i < CAT.length; i++) if (CAT[i].nome.toLowerCase() === n) return CAT[i].preco;
    return null;
  }

  function cabecalhoModal(titulo) {
    return '<div class="modal-h"><h3>' + titulo + '</h3>' +
      '<button class="ico" data-fechar><svg viewBox="0 0 24 24"><path d="M18 6 6 18M6 6l12 12"/></svg></button></div>';
  }
  function ligaFechar() {
    el('modal-cx').querySelector('[data-fechar]').addEventListener('click', fechaModal);
  }
  /** Grupo de botões de escolha única. Devolve uma função que lê o valor. */
  function ligaChips(id, aoMudar) {
    var valor = null, box = el(id);
    var on = box.querySelector('button.on');
    if (on) valor = on.dataset.v;
    box.querySelectorAll('button').forEach(function (b) {
      b.addEventListener('click', function () {
        box.querySelectorAll('button').forEach(function (x) { x.classList.remove('on'); });
        b.classList.add('on');
        valor = b.dataset.v;
        if (aoMudar) aoMudar(valor);
      });
    });
    return function () { return valor; };
  }
  function chipsHtml(id, mapa, atual) {
    return '<div class="chips" id="' + id + '">' + Object.keys(mapa).map(function (k) {
      return '<button type="button" data-v="' + k + '"' + (k === atual ? ' class="on"' : '') + '>' + mapa[k] + '</button>';
    }).join('') + '</div>';
  }

  /* ================= HOJE ================= */
  /** Topo da Hoje: o que falta fazer, cada item leva direto para onde resolve. */
  function renderPendencias(followUps) {
    var alvo = el('hoje-pend');
    if (!P) { alvo.innerHTML = ''; return; }
    var itens = [];
    var sr = P.consultas_sem_resultado;
    if (sr && sr.total > 0) itens.push({ n: sr.total, t: 'consulta' + (sr.total === 1 ? '' : 's') + ' passada' + (sr.total === 1 ? '' : 's') + ' sem Veio/Faltou',
      ir: function () { el('hoje-data').value = sr.mais_antiga; carregaHoje(); } });
    if (followUps && followUps.length) itens.push({ n: followUps.length, t: 'follow-up' + (followUps.length === 1 ? '' : 's') + ' de orçamento',
      ir: function () { el('fu-lista').scrollIntoView({ behavior: 'smooth' }); } });
    if (RET_ATRASADOS > 0) itens.push({ n: RET_ATRASADOS, t: 'retorno' + (RET_ATRASADOS === 1 ? '' : 's') + ' para chamar', ir: function () { vaPara('crm'); el('crm-aba').value = 'retornos'; mostraRetornosCRM(true); } });
    if (!P.ontem_preenchido.dia_lancado) itens.push({ n: '', t: 'Lançar investimento e leads de ' + dataCurta(P.ontem),
      ir: function () { vaPara('dia'); el('d-data').value = P.ontem; preencheDia(); } });
    alvo.innerHTML = '';
    var box = document.createElement('div');
    box.className = 'pend';
    if (!itens.length) box.innerHTML = '<button class="ok" type="button">Tudo em dia</button>';
    itens.forEach(function (it) {
      var b = document.createElement('button');
      b.type = 'button';
      b.innerHTML = (it.n !== '' ? '<b>' + it.n + '</b>' : '') + '<span>' + it.t + '</span>';
      b.addEventListener('click', it.ir);
      box.appendChild(b);
    });
    alvo.appendChild(box);
  }
  var RET_ATRASADOS = 0;
  function contaRetornos() {
    return api('/retornos').then(function (r) {
      RET_ATRASADOS = r.retornos.filter(function (x) { return x.data_retorno <= r.hoje; }).length;
    }).catch(function () {});
  }

  function carregaHoje() {
    var data = el('hoje-data').value || hojeISO;
    el('hoje-data').value = data;
    el('hoje-lista').innerHTML = '<div class="carregando">Carregando...</div>';
    api('/hoje?data=' + encodeURIComponent(data)).then(function (r) {
      el('hoje-titulo').textContent = data === hojeISO ? 'Consultas de hoje' : 'Consultas de ' + dataCurta(data);
      var alvo = el('hoje-lista');
      var c = r.consultas;
      var conta = function (f) { return c.filter(f).length; };
      el('hoje-resumo').innerHTML = c.length ? (
        '<span>' + c.length + ' marcada' + (c.length === 1 ? '' : 's') + '</span>' +
        '<span>' + conta(function (p) { return p.confirmado; }) + ' confirmaram</span>' +
        '<span>' + conta(function (p) { return p.compareceu === true; }) + ' vieram</span>' +
        '<span>' + conta(function (p) { return p.compareceu === false; }) + ' faltaram</span>' +
        '<span>' + conta(function (p) { return p.fechou === true; }) + ' fecharam</span>') : '';
      if (!c.length) {
        alvo.innerHTML = '<div class="vazio"><b>Nenhuma consulta nesta data</b>' +
          'Cadastre o lead com a data da consulta, ou marque a data na ficha da paciente.</div>';
      } else {
        alvo.innerHTML = '';
        c.forEach(function (p) { alvo.appendChild(cartaoHoje(p)); });
      }
      renderFollowUps(r.follow_ups);
      renderPendencias(r.follow_ups);
    }).catch(function (e) { el('hoje-lista').innerHTML = '<div class="vazio">' + esc(e.message) + '</div>'; });
  }
  el('hoje-data').addEventListener('change', carregaHoje);

  function cartaoHoje(p) {
    var w = document.createElement('div');
    w.className = 'hoje-card st-' + p.status;

    var topo = '<div class="hoje-top">' +
      (p.hora_consulta ? '<span class="hora">' + p.hora_consulta + '</span>' : '') +
      '<div class="pini" style="background:' + corDoNome(p.nome) + '">' + iniciais(p.nome) + '</div>' +
      '<div class="pdados"><div class="pnome">' + esc(p.nome) + '</div>' +
      '<div class="pmeta">' + (ROTULO_ORIGEM[p.origem] || p.origem) +
      (p.procedimento_interesse ? ' · ' + esc(p.procedimento_interesse) : '') +
      (p.remarcacoes ? ' · remarcou ' + p.remarcacoes + 'x' : '') + '</div></div>' +
      '<span class="tag tag-' + p.status + '">' + (ROTULO_STATUS[p.status] || p.status) + '</span></div>';

    var corpo;
    var desfazer = ' <span class="link" data-acao="desfazer">desfazer</span>';
    if (p.fechou === true) {
      corpo = '<div class="linha-res">Fechou ' + (p.procedimento_fechado ? esc(p.procedimento_fechado) + ' · ' : '') +
        BRL.format(p.valor || 0) + desfazer + '</div>';
    } else if (p.fechou === false) {
      corpo = '<div class="linha-res">Veio e não fechou.' + desfazer + '</div>';
    } else if (p.compareceu === false) {
      corpo = '<div class="linha-res">Faltou. ' + botaoWa(p.telefone, 'Oi, ' + primeiroNome(p.nome) + '! Sentimos sua falta hoje. Vamos remarcar sua consulta?') +
        ' <button class="btn peq" data-acao="remarcou">Remarcar</button>' + desfazer + '</div>';
    } else if (p.compareceu === true) {
      corpo = '<div class="acoes">' +
        '<button class="acao forte" data-acao="fechou">Fechou o procedimento</button>' +
        '<button class="acao" data-acao="nao_fechou" style="grid-column:span 2">Não fechou (orçamento e follow-up)</button>' +
        '</div><div class="linha-res" style="margin-top:8px">Veio.' + desfazer + '</div>';
    } else {
      corpo = '<div class="acoes q4">' +
        '<button class="acao azul' + (p.confirmado ? ' on' : '') + '" data-acao="confirmou">' + (p.confirmado ? 'Confirmou ✓' : 'Confirmou') + '</button>' +
        '<button class="acao ok" data-acao="compareceu">Veio</button>' +
        '<button class="acao ruim" data-acao="faltou">Faltou</button>' +
        '<button class="acao" data-acao="remarcou">Remarcou</button>' +
        '</div>' +
        (p.telefone && !p.confirmado ? '<div class="linha-res" style="margin-top:8px">' +
          botaoWa(p.telefone, 'Oi, ' + primeiroNome(p.nome) + '! Passando para confirmar sua consulta' +
            (p.hora_consulta ? ' às ' + p.hora_consulta : '') + ' com a Dra. Geisebel. Podemos confirmar?') + '</div>' : '');
    }
    w.innerHTML = topo + corpo;

    w.querySelectorAll('[data-acao]').forEach(function (b) {
      b.addEventListener('click', function () {
        var acao = b.dataset.acao;
        if (acao === 'fechou') return modalFechou(p);
        if (acao === 'nao_fechou') return modalNaoFechou(p);
        if (acao === 'remarcou') return modalRemarcou(p);
        aplicaAcao(p.id, { acao: acao });
      });
    });
    return w;
  }

  function aplicaAcao(id, corpo, aviso) {
    return api('/pacientes/' + id + '/acao', { method: 'POST', body: corpo })
      .then(function () {
        toast(aviso || 'Atualizado');
        if (abaAtual === 'hoje') carregaHoje();
        if (abaAtual === 'pacientes') carregaPacientes();
        carregaPainel();
      })
      .catch(function (e) { toast(e.message, true); throw e; });
  }

  function camposVenda(procInicial) {
    return '<div class="form-2">' +
      '<div class="campo"><label for="m-proc">Procedimento</label>' +
      '<input type="text" id="m-proc" list="dl-proc" placeholder="Escolha do catálogo" value="' + esc(procInicial || '') + '"></div>' +
      '<div class="campo"><label for="m-valor">Valor fechado (R$)</label>' +
      '<input type="number" id="m-valor" step="0.01" min="0" inputmode="decimal"></div></div>' +
      '<div class="form-2">' +
      '<div class="campo"><label for="m-rec">Entrou hoje (R$)</label>' +
      '<input type="number" id="m-rec" step="0.01" min="0" inputmode="decimal" placeholder="0 se ainda não pagou"></div>' +
      '<div class="campo"><label for="m-forma">Forma</label><select id="m-forma">' +
      '<option value="">—</option><option>Pix</option><option>Cartão de crédito</option><option>Cartão de débito</option>' +
      '<option>Dinheiro</option><option>Boleto</option></select></div></div>';
  }
  function ligaPrecoCatalogo() {
    var pr = el('m-proc'), v = el('m-valor');
    var aplica = function () {
      var preco = precoDoCatalogo(pr.value);
      if (preco && !v.value) v.value = preco;
    };
    pr.addEventListener('change', aplica);
    aplica();
  }

  function modalFechou(p) {
    abreModal(cabecalhoModal(esc(primeiroNome(p.nome)) + ' fechou') +
      '<div class="form-g">' + camposVenda(p.procedimento_interesse) + '</div>' +
      '<p class="note" style="margin-top:0;border:none;padding-top:0">O vendido entra na meta hoje. O "entrou hoje" vai para o recebido; parcelas lançam-se depois na ficha.</p>' +
      '<button class="btn-full" id="m-ok">Confirmar fechamento</button>');
    ligaFechar(); ligaPrecoCatalogo();
    el('m-valor').focus();
    el('m-ok').addEventListener('click', function () {
      var v = parseFloat(el('m-valor').value);
      if (!isFinite(v) || v <= 0) return toast('Informe o valor fechado', true);
      fechaModal();
      aplicaAcao(p.id, { acao: 'fechou', valor: v, procedimento_fechado: el('m-proc').value,
        recebido: el('m-rec').value || null, forma: el('m-forma').value }, 'Fechamento registrado');
    });
  }

  function modalNaoFechou(p) {
    abreModal(cabecalhoModal(esc(primeiroNome(p.nome)) + ' não fechou') +
      '<p class="lead" style="margin-top:0">Se a doutora passou orçamento, registre para o follow-up aparecer na aba Hoje no dia marcado.</p>' +
      '<div class="form-g"><div class="form-2">' +
      '<div class="campo"><label for="m-proc">Procedimento orçado</label><input type="text" id="m-proc" list="dl-proc" value="' + esc(p.procedimento_interesse || '') + '"></div>' +
      '<div class="campo"><label for="m-valor">Valor do orçamento (R$)</label><input type="number" id="m-valor" step="0.01" min="0" inputmode="decimal"></div></div>' +
      '<div class="campo"><label for="m-prox">Próximo contato</label><input type="date" id="m-prox" value="' + somaDias(hojeISO, 2) + '"></div></div>' +
      '<button class="btn-full" id="m-ok">Salvar com follow-up</button>' +
      '<button class="btn-full claro" id="m-sem" style="margin-top:8px">Sem orçamento</button>');
    ligaFechar(); ligaPrecoCatalogo();
    el('m-ok').addEventListener('click', function () {
      fechaModal();
      aplicaAcao(p.id, { acao: 'nao_fechou', orcamento: {
        procedimento: el('m-proc').value, valor: el('m-valor').value || null, proximo_contato: el('m-prox').value || null
      } }, 'Follow-up marcado para ' + dataCurta(el('m-prox').value || somaDias(hojeISO, 2)));
    });
    el('m-sem').addEventListener('click', function () { fechaModal(); aplicaAcao(p.id, { acao: 'nao_fechou' }); });
  }

  function modalRemarcou(p) {
    abreModal(cabecalhoModal('Remarcar ' + esc(primeiroNome(p.nome))) +
      '<div class="form-g"><div class="form-2">' +
      '<div class="campo"><label for="m-data">Nova data</label><input type="date" id="m-data" min="' + hojeISO + '"></div>' +
      '<div class="campo"><label for="m-hora">Horário</label><input type="time" id="m-hora" value="' + (p.hora_consulta || '') + '"></div>' +
      '</div></div><button class="btn-full" id="m-ok">Remarcar</button>');
    ligaFechar();
    el('m-data').focus();
    el('m-ok').addEventListener('click', function () {
      var d = el('m-data').value;
      if (!d) return toast('Escolha a nova data', true);
      fechaModal();
      aplicaAcao(p.id, { acao: 'remarcou', data_consulta: d, hora_consulta: el('m-hora').value || null },
        'Remarcada para ' + dataCurta(d));
    });
  }

  /* ---- follow-ups ---- */
  function renderFollowUps(lista) {
    var alvo = el('fu-lista');
    if (!lista || !lista.length) {
      alvo.innerHTML = '<div class="vazio"><b>Nenhum follow-up para hoje</b>Os orçamentos de quem veio e não fechou aparecem aqui no dia do próximo contato.</div>';
      return;
    }
    alvo.innerHTML = '';
    lista.forEach(function (o) { alvo.appendChild(cartaoFollowUp(o, function () { carregaHoje(); carregaPainel(); })); });
  }

  function cartaoFollowUp(o, depois) {
    var w = document.createElement('div');
    w.className = 'hoje-card st-nao_fechou';
    var atrasado = o.proximo_contato && o.proximo_contato < hojeISO;
    w.innerHTML = '<div class="hoje-top">' +
      '<div class="pini" style="background:' + corDoNome(o.nome || '?') + '">' + iniciais(o.nome) + '</div>' +
      '<div class="pdados"><div class="pnome">' + esc(o.nome) + '</div>' +
      '<div class="pmeta">' + (o.procedimento ? esc(o.procedimento) : 'Orçamento') +
      (o.valor ? ' · ' + BRL.format(o.valor) : '') +
      ' · <span class="' + (atrasado ? 'atrasado' : '') + '">contato ' + dataCurta(o.proximo_contato) + '</span></div></div>' +
      botaoWa(o.telefone, 'Oi, ' + primeiroNome(o.nome) + '! Tudo bem? Ficou alguma dúvida sobre o ' +
        (o.procedimento || 'procedimento') + ' que conversamos com a Dra. Geisebel?') + '</div>' +
      '<div class="acoes q4">' +
      '<button class="acao forte" style="grid-column:auto" data-f="fechou">Fechou</button>' +
      '<button class="acao" data-f="adiar">Adiar</button>' +
      '<button class="acao ruim" data-f="perdeu">Perdeu</button>' +
      '<button class="acao" data-f="ficha">Ficha</button></div>';
    w.querySelector('[data-f="fechou"]').addEventListener('click', function () { modalOpoFechou(o, depois); });
    w.querySelector('[data-f="adiar"]').addEventListener('click', function () { modalAdiar(o, depois); });
    w.querySelector('[data-f="perdeu"]').addEventListener('click', function () { modalPerdeu(o, depois); });
    w.querySelector('[data-f="ficha"]').addEventListener('click', function () { abreFicha(o.paciente_id); });
    return w;
  }

  function mudaOpo(o, corpo, aviso, depois) {
    return api('/oportunidades/' + o.id, { method: 'PATCH', body: corpo })
      .then(function () { toast(aviso); if (depois) depois(); })
      .catch(function (e) { toast(e.message, true); });
  }

  function modalOpoFechou(o, depois) {
    abreModal(cabecalhoModal(esc(primeiroNome(o.nome)) + ' fechou o orçamento') +
      '<div class="form-g">' + camposVenda(o.procedimento) + '</div>' +
      '<button class="btn-full" id="m-ok">Confirmar fechamento</button>');
    ligaFechar();
    if (o.valor) el('m-valor').value = o.valor;
    ligaPrecoCatalogo();
    el('m-ok').addEventListener('click', function () {
      var v = parseFloat(el('m-valor').value);
      if (!isFinite(v) || v <= 0) return toast('Informe o valor fechado', true);
      fechaModal();
      mudaOpo(o, { status: 'fechou', valor: v, procedimento: el('m-proc').value,
        recebido: el('m-rec').value || null, forma: el('m-forma').value }, 'Venda registrada', depois);
    });
  }

  function modalAdiar(o, depois) {
    abreModal(cabecalhoModal('Próximo contato') +
      '<div class="chips" id="m-ad" style="margin-bottom:12px">' +
      [[1, 'Amanhã'], [3, 'Em 3 dias'], [7, 'Em 1 semana'], [15, 'Em 15 dias']].map(function (x) {
        return '<button type="button" data-v="' + x[0] + '">' + x[1] + '</button>';
      }).join('') + '</div>' +
      '<div class="form-g"><div class="campo"><label for="m-prox">Ou escolha a data</label><input type="date" id="m-prox" min="' + hojeISO + '"></div></div>' +
      '<button class="btn-full" id="m-ok">Salvar</button>');
    ligaFechar();
    ligaChips('m-ad', function (v) { el('m-prox').value = somaDias(hojeISO, Number(v)); });
    el('m-ok').addEventListener('click', function () {
      var d = el('m-prox').value;
      if (!d) return toast('Escolha quando falar de novo', true);
      fechaModal();
      mudaOpo(o, { status: 'follow_up', proximo_contato: d }, 'Próximo contato em ' + dataCurta(d), depois);
    });
  }

  function modalPerdeu(o, depois) {
    var mapa = {};
    MOTIVOS_PERDA.forEach(function (m) { mapa[m] = m; });
    abreModal(cabecalhoModal('Por que não fechou?') + chipsHtml('m-mot', mapa, null) +
      '<div class="form-g" style="margin-top:12px"><div class="campo"><label for="m-obs">Detalhe (opcional)</label><input type="text" id="m-obs"></div></div>' +
      '<button class="btn-full" id="m-ok">Marcar como perdido</button>');
    ligaFechar();
    var motivo = ligaChips('m-mot');
    el('m-ok').addEventListener('click', function () {
      if (!motivo()) return toast('Escolha o motivo', true);
      var txt = motivo() + (el('m-obs').value.trim() ? ': ' + el('m-obs').value.trim() : '');
      fechaModal();
      mudaOpo(o, { status: 'perdeu', motivo_perda: txt }, 'Orçamento encerrado', depois);
    });
  }


  /* ================= excluir ================= */
  /** Botão de excluir em dois toques: o primeiro pede confirmação, o segundo apaga. */
  function ligaExcluir(botao, p, depois) {
    if (!botao) return;
    botao.addEventListener('click', function () {
      if (botao.dataset.conf !== '1') {
        botao.dataset.conf = '1';
        botao.classList.add('conf');
        botao.textContent = 'Toque de novo para excluir ' + primeiroNome(p.nome);
        setTimeout(function () {
          if (!botao.isConnected) return;
          botao.dataset.conf = '';
          botao.classList.remove('conf');
          botao.textContent = 'Excluir este cadastro';
        }, 4000);
        return;
      }
      botao.disabled = true;
      api('/pacientes/' + p.id, { method: 'DELETE' })
        .then(function () { toast(primeiroNome(p.nome) + ' excluída'); depois(); })
        .catch(function (e) { botao.disabled = false; toast(e.message, true); });
    });
  }

  /* ================= CRM ================= */
  var CRM = { aba: 'andamento', modo: 'tabela', dados: null };
  var ROTULO_CRM = { novo: 'Novo', em_atendimento: 'Em atendimento', avaliando: 'Avaliando',
                     vai_agendar: 'Vai agendar depois', aguardando_pagamento: 'Aguardando pagamento',
                     agendada: 'Agendada', realizado: 'Realizado', perdida: 'Perdida' };
  var COLUNAS_FUNIL = ['novo', 'em_atendimento', 'avaliando', 'vai_agendar', 'aguardando_pagamento'];
  var ATIVOS_CRM = COLUNAS_FUNIL;
  var REGUA = [1, 1];
  var MAX_FU = 3;

  function carregaCRM() {
    var qs = ['aba=' + CRM.aba];
    if (el('crm-busca').value.trim()) qs.push('busca=' + encodeURIComponent(el('crm-busca').value.trim()));
    if (el('crm-origem').value) qs.push('origem=' + encodeURIComponent(el('crm-origem').value));
    if (el('crm-interesse').value) qs.push('interesse=' + encodeURIComponent(el('crm-interesse').value));
    return api('/crm/leads?' + qs.join('&')).then(function (r) {
      CRM.dados = r;
      /** Linha embaixo do CRM: se o Tintim está mandando leads e o botão de importar os antigos. */
  function statusTintim() {
    api('/tintim/eventos').then(function (r) {
      var ult = r.eventos.filter(function (e) { return e.resultado === 'criado'; })[0];
      var partes = [];
      partes.push(r.ligado ? (ult ? 'Tintim ligado · último lead recebido em ' +
        new Date(ult.recebido_em).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })
        : 'Tintim ligado · nenhum lead recebido ainda') : 'Tintim ainda não ligado');
      el('crm-tintim').innerHTML = esc(partes.join('')) +
        (r.api_ligada ? ' · <b class="link-btn" id="crm-importar" style="padding:0">Importar leads antigos do Tintim</b>' : '');
      if (el('crm-importar')) el('crm-importar').addEventListener('click', modalImportar);
    }).catch(function () {});
  }

  function modalImportar() {
    abreModal(cabecalhoModal('Importar do Tintim') +
      '<p class="lead" style="margin-top:0">Traz as conversas do Tintim que ainda não estão no CRM. Telefone repetido não duplica. Quem entrou nos últimos 7 dias já fica com contato para hoje; os mais antigos entram sem data, para você decidir.</p>' +
      '<div class="chips" id="imp-dias" style="margin-bottom:14px">' +
      [[7, '7 dias'], [30, '30 dias'], [90, '90 dias'], [180, '6 meses']].map(function (x) {
        return '<button type="button" data-v="' + x[0] + '"' + (x[0] === 30 ? ' class="on"' : '') + '>' + x[1] + '</button>';
      }).join('') + '</div>' +
      '<button class="btn-full" id="imp-ok">Importar</button>');
    ligaFechar();
    var dias = ligaChips('imp-dias');
    el('imp-ok').addEventListener('click', function () {
      el('imp-ok').disabled = true;
      el('imp-ok').textContent = 'Importando...';
      api('/tintim/importar', { method: 'POST', body: { dias: Number(dias()) } }).then(function (r) {
        fechaModal();
        toast(r.criados + ' lead' + (r.criados === 1 ? '' : 's') + ' novo' + (r.criados === 1 ? '' : 's') + ' de ' + r.lidos + ' no Tintim');
        carregaCRM(); carregaPainel();
      }).catch(function (e) { el('imp-ok').disabled = false; el('imp-ok').textContent = 'Importar'; toast(e.message, true); });
    });
  }

  var ROT_ABA = { andamento: 'Em andamento', agendadas: 'Agendadas', perdidas: 'Perdidas', todos: 'Todos' };
      Array.prototype.forEach.call(el('crm-aba').options, function (o) {
        if (ROT_ABA[o.value]) o.textContent = ROT_ABA[o.value] + ' (' + (r.contagem[o.value] || 0) + ')';
      });
      var sel = el('crm-interesse'), atual = sel.value;
      sel.innerHTML = '<option value="">Todos os interesses</option>' + r.interesses.map(function (i) {
        return '<option' + (i === atual ? ' selected' : '') + '>' + esc(i) + '</option>';
      }).join('');
      renderCRM();
      statusTintim();
    }).catch(function (e) { el('crm-corpo').innerHTML = '<div class="vazio">' + esc(e.message) + '</div>'; });
  }

  function barraFU(l) {
    var h = '<span class="fu">';
    for (var i = 1; i <= MAX_FU; i++) {
      var cls = i <= l.fu_feitos ? 'f' : (i === l.fu_feitos + 1 && l.proximo_contato ? (l.proximo_contato < CRM.dados.hoje ? 'p' : 'h') : '');
      h += '<i class="' + cls + '"></i>';
    }
    return h + '<span>' + Math.min(l.fu_feitos, MAX_FU) + '/' + MAX_FU + '</span></span>';
  }

  function diasEntre(a, b) {
    var pa = a.split('-'), pb = b.split('-');
    return Math.round((Date.UTC(pb[0], pb[1] - 1, pb[2]) - Date.UTC(pa[0], pa[1] - 1, pa[2])) / 86400000);
  }

  function leadPorId(id) {
    return CRM.dados.leads.filter(function (x) { return String(x.id) === String(id); })[0];
  }

  /* ---- balão junto ao botão (registrar FU e trocar status) ---- */
  function fechaPop() { el('pop').classList.remove('on'); el('pop').innerHTML = ''; }
  function abrePop(html, ancora) {
    var p = el('pop');
    p.innerHTML = html;
    p.classList.add('on');
    var r = ancora.getBoundingClientRect(), w = p.offsetWidth, h = p.offsetHeight;
    var x = Math.min(window.innerWidth - w - 12, Math.max(12, r.right - w));
    var y = r.bottom + 6;
    if (y + h > window.innerHeight - 12) y = Math.max(12, r.top - h - 6);
    p.style.left = x + 'px';
    p.style.top = y + 'px';
  }
  document.addEventListener('mousedown', function (ev) {
    var p = el('pop');
    if (p.classList.contains('on') && !p.contains(ev.target) && !ev.target.closest('[data-reg],[data-status],#gv-status')) fechaPop();
  });
  document.addEventListener('keydown', function (ev) { if (ev.key === 'Escape') fechaPop(); });
  window.addEventListener('scroll', fechaPop, true);

  function menuStatus(l, ancora) {
    var ordem = ['novo', 'em_atendimento', 'avaliando', 'vai_agendar', 'aguardando_pagamento', 'agendada', 'realizado', 'perdida'];
    abrePop('<div class="pop-tit">Status</div>' + ordem.map(function (k) {
      return '<button class="pop-op' + (k === l.crm_status ? ' on' : '') + '" data-st="' + k + '">' + ROTULO_CRM[k] +
        (k === l.crm_status ? '<span>✓</span>' : '') + '</button>';
    }).join(''), ancora);
    el('pop').querySelectorAll('[data-st]').forEach(function (b) {
      b.addEventListener('click', function () {
        var novo = b.dataset.st;
        fechaPop();
        if (novo === 'realizado') return popVenda(l, ancora);
        if (novo === l.crm_status) return;
        api('/crm/leads/' + l.id + '/status', { method: 'PATCH', body: { status: novo } })
          .then(function () { toast('Status: ' + ROTULO_CRM[novo]); depoisCRM(l.id, el('gaveta').classList.contains('on')); })
          .catch(function (e) { toast(e.message, true); });
      });
    });
  }

  /** Ao marcar Realizado: o que foi vendido (procedimento, ml e valor). Vira fechamento no painel. */
  function popVenda(l, ancora) {
    var num = function (v) { return v === null || v === undefined ? '' : String(v).replace('.', ','); };
    abrePop('<div class="pop-tit">Realizado · o que foi vendido?</div>' +
      '<div class="venda-form">' +
      '<label>Procedimento<input id="vd-proc" maxlength="120" value="' + esc(l.procedimento_fechado || l.interesse || '') + '" placeholder="Ex.: preenchimento labial"></label>' +
      '<div class="venda-2"><label>Quantidade (ml)<input id="vd-ml" inputmode="decimal" value="' + num(l.venda_ml) + '" placeholder="0"></label>' +
      '<label>Valor (R$)<input id="vd-valor" inputmode="decimal" value="' + num(l.valor) + '" placeholder="0,00"></label></div>' +
      '<div class="venda-bts"><button class="btn peq" id="vd-sem">Sem venda</button><button class="btn dark peq" id="vd-ok">Salvar</button></div>' +
      '</div>', ancora);
    var foco = el('vd-ml'); if (foco) foco.focus();
    function enviar(venda) {
      var corpo = { status: 'realizado' };
      if (venda) corpo.venda = venda;
      fechaPop();
      api('/crm/leads/' + l.id + '/status', { method: 'PATCH', body: corpo })
        .then(function () {
          toast(venda && venda.valor ? 'Realizado · ' + BRL2.format(Number(String(venda.valor).replace(/\./g, '').replace(',', '.')) || 0) : 'Status: Realizado');
          depoisCRM(l.id, el('gaveta').classList.contains('on'));
          if (abaAtual === 'agenda') carregaAgenda();
        })
        .catch(function (e) { toast(e.message, true); });
    }
    el('vd-sem').addEventListener('click', function () { enviar(null); });
    el('vd-ok').addEventListener('click', function () {
      var ml = el('vd-ml').value.trim(), valor = el('vd-valor').value.trim();
      if (!ml && !valor) return enviar(null);
      enviar({ procedimento: el('vd-proc').value.trim(), ml: ml, valor: valor });
    });
    el('pop').querySelectorAll('input').forEach(function (i) {
      i.addEventListener('keydown', function (ev) { if (ev.key === 'Enter') el('vd-ok').click(); });
    });
  }

  /** "2 ml · R$ 2.400" para quem foi Realizado com venda. */
  function vendaTxt(l) {
    if (l.crm_status !== 'realizado' || (l.valor === null && l.venda_ml === null)) return '';
    var p = [];
    if (l.venda_ml !== null) p.push(String(l.venda_ml).replace('.', ',') + ' ml');
    if (l.valor !== null) p.push(BRL.format(l.valor));
    return '<small class="venda-tx">' + p.join(' · ') + '</small>';
  }

  function vendaCurta(l) {
    var p = [];
    if (l.venda_ml !== null && l.venda_ml !== undefined) p.push(String(l.venda_ml).replace('.', ',') + ' ml');
    if (l.valor !== null && l.valor !== undefined && l.crm_status === 'realizado') p.push(BRL.format(l.valor));
    return p.length ? ' · ' + p.join(' · ') : '';
  }

  /* ---- agenda da semana (consultas marcadas) ---- */
  var AG = { inicio: null, dados: null };
  var AT = { dados: null, erro: null };
  var DIAS_AG = ['Domingo', 'Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado'];
  var AG_INI = 7, AG_FIM = 20; // horas mostradas

  function domingoDe(iso) {
    var d = new Date(iso + 'T12:00:00');
    d.setDate(d.getDate() - d.getDay());
    return d.toISOString().slice(0, 10);
  }
  function corAgenda(c) {
    if (c.crm_status === 'realizado' || c.fechou === true) return 'ag-ok';
    if (c.compareceu === false || c.status === 'faltou') return 'ag-falta';
    if (c.crm_status === 'perdida') return 'ag-perdida';
    if (c.confirmado === true) return 'ag-conf';
    return 'ag-marcada';
  }
  function carregaAgenda() {
    if (!AG.inicio) AG.inicio = domingoDe((CRM.dados && CRM.dados.hoje) || new Date().toLocaleDateString('sv-SE', { timeZone: 'America/Sao_Paulo' }));
    el('ag-corpo').innerHTML = '<div class="carregando">Carregando a agenda...</div>';
    el('at-corpo').innerHTML = '<div class="carregando">Carregando os atendimentos...</div>';
    var at = api('/atendimentos?de=' + AG.inicio + '&ate=' + somaDias(AG.inicio, 6) + '&mes=' + somaDias(AG.inicio, 3).slice(0, 7))
      .then(function (r) { AT.dados = r; }).catch(function (e) { AT.dados = null; AT.erro = e.message; });
    return Promise.all([api('/agenda?de=' + AG.inicio + '&ate=' + somaDias(AG.inicio, 6)), at]).then(function (rs) {
      AG.dados = rs[0]; renderAgenda();
      if (AT.dados) renderAtendimentos();
      else el('at-corpo').innerHTML = '<div class="vazio"><b>Não consegui abrir os atendimentos</b>' + esc(AT.erro || '') + '</div>';
    }).catch(function (e) { el('ag-corpo').innerHTML = '<div class="vazio"><b>Não consegui abrir a agenda</b>' + esc(e.message) + '</div>'; });
  }

  /* ---- atendimentos do Clinicorp (cor da agenda; valor, origem e presença preenchidos à mão) ---- */
  /** Texto preto ou branco conforme a cor de fundo do Clinicorp. */
  function tintaSobre(hex) {
    var m = /^#?([0-9a-f]{6})$/i.exec(hex || ''); if (!m) return '#222';
    var n = parseInt(m[1], 16), r = n >> 16, g = (n >> 8) & 255, b = n & 255;
    return (r * 299 + g * 587 + b * 114) / 1000 > 150 ? '#222' : '#fff';
  }
  function estiloAt(a) {
    var bg = a.cor_hex || '#ddd';
    return 'background:' + bg + ';color:' + tintaSobre(bg) + (/^#?f{6}$/i.test(bg) ? ';box-shadow:inset 0 0 0 1px #ccc' : '');
  }
  function renderAtendimentos() {
    var r = AT.dados, rs = r.resumo, mes = MESES[Number(r.mes.slice(5)) - 1];
    var h = '<div class="card-h"><h3>Atendimentos da semana</h3><div class="sp"></div><span class="cinza">cores como estão no Clinicorp</span></div>';
    h += '<div class="at-res"><div><b>' + rs.procedimentos + '</b><small>procedimentos em ' + mes + '</small></div>' +
      '<div><b>' + rs.consultas_novas + '</b><small>consultas novas</small></div>' +
      '<div><b>' + rs.retornos + '</b><small>retornos</small></div>' +
      '<div><b>' + rs.pacientes_unicas + '</b><small>pacientes no mês</small></div></div>';
    if (rs.por_tipo.length) {
      h += '<div class="at-tipos">' + rs.por_tipo.map(function (t) { return '<span>' + esc(t.nome) + ' <b>' + t.n + '</b></span>'; }).join('') + '</div>';
    }
    if (rs.semanas.length) {
      h += '<div class="at-sem">' + rs.semanas.map(function (s) {
        return '<span class="' + (s.baixa ? 'baixa' : '') + '">Semana de ' + dataCurta(s.inicio) + ': <b>' + s.atendimentos + '</b>' +
          (s.baixa ? ' · agenda vazia, vale reforçar o tráfego' : '') + '</span>';
      }).join('') + '</div>';
    }
    if (!r.atendimentos.length) {
      el('at-corpo').innerHTML = h + '<div class="vazio">Nenhum atendimento lançado nesta semana.</div>';
      return;
    }
    var opOrigem = '<option value="">Origem…</option>' + Object.keys(ROTULO_ORIGEM).map(function (k) {
      return '<option value="' + k + '">' + ROTULO_ORIGEM[k] + '</option>';
    }).join('');
    h += '<div class="at-lista">';
    var dia = null;
    r.atendimentos.forEach(function (a) {
      if (a.data !== dia) {
        dia = a.data;
        var wd = WD[new Date(a.data + 'T12:00:00Z').getUTCDay()];
        h += '<div class="at-dia' + (a.data === r.hoje ? ' hoje' : '') + '">' + wd + ' · ' + dataCurta(a.data) + '</div>';
      }
      var pac = a.tipo === 'Paciente';
      h += '<div class="at-l" data-at="' + a.id + '">' +
        '<i class="at-cor" style="background:' + esc(a.cor_hex || '#ccc') + '" title="' + esc(a.cor || '') + '"></i>' +
        '<div class="at-nm"><b>' + esc(a.paciente) + '</b><small>' + (a.hora ? a.hora + ' · ' : '') + esc(a.o_que_fez) + (a.cor ? ' · ' + esc(a.cor) : '') +
        (a.observacao ? ' · ' + esc(a.observacao) : '') + '</small></div>';
      if (pac) {
        h += '<input class="at-v" inputmode="decimal" placeholder="R$" value="' + (a.valor === null ? '' : String(a.valor).replace('.', ',')) + '">' +
          '<select class="at-o">' + opOrigem.replace('value="' + (a.origem || '§') + '"', 'value="' + a.origem + '" selected') + '</select>' +
          '<select class="at-c"><option value="">Presença…</option><option value="true"' + (a.compareceu === true ? ' selected' : '') + '>Compareceu</option>' +
          '<option value="false"' + (a.compareceu === false ? ' selected' : '') + '>Faltou</option></select>';
      } else {
        h += '<span class="cinza at-tp">' + esc(a.tipo) + '</span>';
      }
      h += '</div>';
    });
    h += '</div>';
    el('at-corpo').innerHTML = h;
    el('at-corpo').querySelectorAll('[data-at]').forEach(function (l) {
      var id = Number(l.dataset.at);
      function salva(corpo) {
        api('/atendimentos/' + id, { method: 'PATCH', body: corpo })
          .then(function () { toast('Salvo'); carregaPainel(); })   // valor, origem e presença mudam o Painel e as Metas
          .catch(function (e) { toast(e.message, true); });
      }
      var v = l.querySelector('.at-v'), o = l.querySelector('.at-o'), c = l.querySelector('.at-c');
      if (v) v.addEventListener('change', function () { salva({ valor: v.value.trim() }); });
      if (o) o.addEventListener('change', function () { salva({ origem: o.value }); });
      if (c) c.addEventListener('change', function () { salva({ compareceu: c.value }); });
    });
  }
  function renderAgenda() {
    var r = AG.dados, dias = [], i, ats = (AT.dados && AT.dados.atendimentos) || [];
    for (i = 0; i < 7; i++) dias.push(somaDias(AG.inicio, i));
    var fim = dias[6], titulo = dataCurta(dias[0]) + ' a ' + dataCurta(fim);
    var h = '<div class="ag-topo"><button class="btn peq" id="ag-ant" aria-label="Semana anterior">‹</button>' +
      '<button class="btn peq" id="ag-hoje">Hoje</button><button class="btn peq" id="ag-prox" aria-label="Próxima semana">›</button>' +
      '<b class="ag-tit">' + titulo + '</b><span class="cinza">' + r.consultas.length + ' consulta' + (r.consultas.length === 1 ? '' : 's') +
      (ats.length ? ' · ' + ats.length + ' atendimento' + (ats.length === 1 ? '' : 's') + ' do Clinicorp' : '') + '</span>' +
      '<span class="sp"></span><span class="ag-leg"><i class="ag-marcada"></i>Marcada<i class="ag-conf"></i>Confirmada<i class="ag-ok"></i>Realizada<i class="ag-falta"></i>Faltou</span></div>';
    var linhas = (AG_FIM - AG_INI) * 2;
    h += '<div class="ag-wrap"><div class="ag" style="grid-template-rows:auto auto repeat(' + linhas + ',28px)">';
    h += '<div class="ag-canto"></div>';
    dias.forEach(function (d, k) {
      h += '<div class="ag-dia' + (d === r.hoje ? ' hoje' : '') + '" style="grid-column:' + (k + 2) + '">' + Number(d.slice(8)) + ' · ' + DIAS_AG[k] + '</div>';
    });
    // faixa "sem horario"
    h += '<div class="ag-hora" style="grid-row:2">—</div>';
    dias.forEach(function (d, k) {
      var sem = r.consultas.filter(function (c) { return c.data_consulta === d && !c.hora_consulta; });
      h += '<div class="ag-sem" style="grid-column:' + (k + 2) + ';grid-row:2">' + sem.map(function (c) {
        return '<button class="ag-ev ' + corAgenda(c) + '" data-ag="' + c.id + '"><b>' + esc(c.nome) + '</b><small>sem horário' + vendaCurta(c) + '</small></button>';
      }).join('') + ats.filter(function (a) { return a.data === d && !a.hora; }).map(function (a) {
        return '<div class="ag-ev ag-at" style="' + estiloAt(a) + '" title="' + esc(a.paciente + ' · ' + a.o_que_fez + (a.cor ? ' · ' + a.cor : '')) + '"><b>' + esc(a.paciente) + '</b><small>' + esc(a.o_que_fez) + '</small></div>';
      }).join('') + '</div>';
    });
    for (i = 0; i < linhas; i++) {
      var hh = AG_INI + Math.floor(i / 2), mm = i % 2 ? '30' : '00';
      h += '<div class="ag-hora" style="grid-row:' + (i + 3) + '">' + hh + ':' + mm + '</div>';
      for (var k = 0; k < 7; k++) h += '<div class="ag-cel' + (dias[k] === r.hoje ? ' hoje' : '') + '" style="grid-column:' + (k + 2) + ';grid-row:' + (i + 3) + '"></div>';
    }
    r.consultas.filter(function (c) { return c.hora_consulta; }).forEach(function (c) {
      var k = dias.indexOf(c.data_consulta); if (k < 0) return;
      var p = c.hora_consulta.split(':'), slot = (Number(p[0]) - AG_INI) * 2 + (Number(p[1]) >= 30 ? 1 : 0);
      slot = Math.max(0, Math.min(linhas - 2, slot));
      h += '<button class="ag-ev ' + corAgenda(c) + '" data-ag="' + c.id + '" title="' + esc(c.nome + (c.interesse ? ' · ' + c.interesse : '')) + '" style="grid-column:' + (k + 2) + ';grid-row:' + (slot + 3) + ' / span 2">' +
        '<b>' + esc(c.nome) + '</b><small>' + c.hora_consulta + vendaCurta(c) + '</small></button>';
    });
    ats.filter(function (a) { return a.hora; }).forEach(function (a) {
      var k = dias.indexOf(a.data); if (k < 0) return;
      var p = a.hora.split(':'), slot = (Number(p[0]) - AG_INI) * 2 + (Number(p[1]) >= 30 ? 1 : 0), span = 2;
      if (a.hora_fim) {
        var f = a.hora_fim.split(':'), fimSlot = (Number(f[0]) - AG_INI) * 2 + (Number(f[1]) > 30 ? 2 : Number(f[1]) > 0 ? 1 : 0);
        span = Math.max(1, fimSlot - slot);
      }
      slot = Math.max(0, Math.min(linhas - 1, slot)); span = Math.min(span, linhas - slot);
      h += '<div class="ag-ev ag-at" title="' + esc(a.paciente + ' · ' + a.o_que_fez + (a.cor ? ' · ' + a.cor : '')) + '" style="' + estiloAt(a) +
        ';grid-column:' + (k + 2) + ';grid-row:' + (slot + 3) + ' / span ' + span + '"><b>' + esc(a.paciente) + '</b><small>' + a.hora +
        (a.hora_fim ? '–' + a.hora_fim : '') + ' · ' + esc(a.o_que_fez) + '</small></div>';
    });
    h += '</div></div>';
    el('ag-corpo').innerHTML = h;
    el('ag-ant').addEventListener('click', function () { AG.inicio = somaDias(AG.inicio, -7); carregaAgenda(); });
    el('ag-prox').addEventListener('click', function () { AG.inicio = somaDias(AG.inicio, 7); carregaAgenda(); });
    el('ag-hoje').addEventListener('click', function () { AG.inicio = domingoDe(r.hoje); carregaAgenda(); });
    el('ag-corpo').querySelectorAll('[data-ag]').forEach(function (b) {
      b.addEventListener('click', function () {
        var c = r.consultas.filter(function (x) { return x.id === Number(b.dataset.ag); })[0];
        if (!c) return;
        if (!CRM.dados) CRM.dados = { hoje: r.hoje, leads: [] };
        if (!CRM.dados.leads.some(function (x) { return x.id === c.id; })) CRM.dados.leads.push(c);
        abreGaveta(c.id);
      });
    });
  }

  function proxTxt(l) {
    if (l.crm_status === 'agendada') return '<span class="prox ok">Consulta ' + dataCurta(l.data_consulta) + (l.hora_consulta ? ' ' + l.hora_consulta : '') + '</span>';
    if (l.crm_status === 'perdida') return '<span class="prox ok">—</span>';
    if (!l.proximo_contato) return '<span class="prox ok">—</span>';
    var d = diasEntre(CRM.dados.hoje, l.proximo_contato);
    if (d === 0) return '<span class="prox hoje">Hoje<span class="pt"></span></span>';
    if (d < 0) return '<span class="prox atraso">' + dataCurta(l.proximo_contato) + '<span class="pt"></span><small>' + (-d) + ' dia' + (d === -1 ? '' : 's') + ' de atraso</small></span>';
    return '<span class="prox ok">' + dataCurta(l.proximo_contato) + '<small>' + (d === 1 ? 'amanhã' : 'em ' + d + ' dias') + '</small></span>';
  }

  function renderCRM() {
    var alvo = el('crm-corpo'), leads = CRM.dados.leads;
    if (!leads.length) {
      alvo.innerHTML = '<div class="vazio"><b>Nenhum lead aqui</b>' +
        (CRM.aba === 'andamento' ? 'Os leads novos aparecem aqui, já com o primeiro contato para hoje.' : 'Tente outra aba ou limpe os filtros.') + '</div>';
      return;
    }
    if (CRM.modo === 'funil') return renderFunilCRM(leads);
    var h = '<div class="tab-wrap"><table class="crm-tab"><thead><tr><th>Paciente</th><th>Origem</th><th>Interesse</th>' +
      '<th>Status</th><th>Follow-up</th><th>Próximo contato</th><th>Último resultado</th><th></th></tr></thead><tbody>';
    leads.forEach(function (l) {
      h += '<tr class="lin" data-id="' + l.id + '"><td><div class="nm">' + esc(l.nome) + '</div><div class="tel">' + esc(l.telefone || 'sem telefone') + '</div></td>' +
        '<td>' + (ROTULO_ORIGEM[l.origem] || esc(l.origem)) + '</td>' +
        '<td>' + (l.interesse ? esc(l.interesse) : '<span class="cinza">—</span>') + '</td>' +
        '<td><button class="st st-' + l.crm_status + ' st-sel" data-status="' + l.id + '">' + (ROTULO_CRM[l.crm_status] || l.crm_status) + '</button>' + vendaTxt(l) + '</td>' +
        '<td>' + barraFU(l) + '</td><td>' + proxTxt(l) + '</td>' +
        '<td class="ult">' + (l.ultimo_resultado ? esc(l.ultimo_resultado) + '<small>' + dataCurta(l.ultimo_contato) + '</small>' : '<span class="cinza">—</span>') + '</td>' +
        '<td>' + (ATIVOS_CRM.indexOf(l.crm_status) >= 0 ? '<button class="btn peq" data-reg="' + l.id + '">Registrar</button>' : '') + '</td></tr>';
    });
    alvo.innerHTML = h + '</tbody></table></div>';
    alvo.querySelectorAll('tr.lin').forEach(function (tr) {
      tr.addEventListener('click', function (ev) {
        if (ev.target.closest('[data-reg],[data-status]')) return;
        abreGaveta(Number(tr.dataset.id));
      });
    });
    alvo.querySelectorAll('[data-reg]').forEach(function (b) {
      b.addEventListener('click', function () { modalFU(leadPorId(b.dataset.reg), b); });
    });
    alvo.querySelectorAll('[data-status]').forEach(function (b) {
      b.addEventListener('click', function () { menuStatus(leadPorId(b.dataset.status), b); });
    });
  }

  function renderFunilCRM(leads) {
    var cols = CRM.aba === 'andamento' ? COLUNAS_FUNIL
      : CRM.aba === 'agendadas' ? ['agendada', 'realizado'] : CRM.aba === 'perdidas' ? ['perdida'] : COLUNAS_FUNIL.concat(['agendada', 'realizado', 'perdida']);
    var h = '<div class="kanban" style="grid-template-columns:repeat(' + cols.length + ',minmax(220px,1fr))">';
    cols.forEach(function (c) {
      var doStatus = leads.filter(function (l) { return l.crm_status === c; });
      h += '<div class="kcol" data-col="' + c + '"><h4><span class="st st-' + c + '">' + ROTULO_CRM[c] + '</span><span>' + doStatus.length + '</span></h4>';
      doStatus.forEach(function (l) {
        h += '<div class="kcard" draggable="true" data-id="' + l.id + '"><div class="nm">' + esc(l.nome) + '</div>' +
          '<div class="mt">' + (l.interesse ? esc(l.interesse) + ' · ' : '') + (ROTULO_ORIGEM[l.origem] || l.origem) + ' · entrou ' + dataCurta(l.data_contato) + '</div>' +
          '<div class="rd">' + barraFU(l) + proxTxt(l) + '</div>' + vendaTxt(l) + '</div>';
      });
      h += '</div>';
    });
    el('crm-corpo').innerHTML = h + '</div>';
    el('crm-corpo').querySelectorAll('.kcard').forEach(function (c) {
      c.addEventListener('click', function () { abreGaveta(Number(c.dataset.id)); });
      c.addEventListener('dragstart', function (ev) {
        ev.dataTransfer.effectAllowed = 'move';
        ev.dataTransfer.setData('text/plain', c.dataset.id);
        c.classList.add('arrastando');
      });
      c.addEventListener('dragend', function () { c.classList.remove('arrastando'); });
    });
    // Arrastar um cartao para outra coluna muda o status (Realizado pede a venda).
    el('crm-corpo').querySelectorAll('.kcol').forEach(function (col) {
      col.addEventListener('dragover', function (ev) { ev.preventDefault(); ev.dataTransfer.dropEffect = 'move'; col.classList.add('alvo'); });
      col.addEventListener('dragleave', function (ev) { if (!col.contains(ev.relatedTarget)) col.classList.remove('alvo'); });
      col.addEventListener('drop', function (ev) {
        ev.preventDefault();
        col.classList.remove('alvo');
        var l = leadPorId(ev.dataTransfer.getData('text/plain')), novo = col.dataset.col;
        if (!l || l.crm_status === novo) return;
        var card = el('crm-corpo').querySelector('.kcard[data-id="' + l.id + '"]');
        if (card) col.appendChild(card); // move na hora; o recarregar confirma
        if (novo === 'realizado') return popVenda(l, card || col);
        api('/crm/leads/' + l.id + '/status', { method: 'PATCH', body: { status: novo } })
          .then(function () { toast(primeiroNome(l.nome) + ': ' + ROTULO_CRM[novo]); depoisCRM(l.id, false); })
          .catch(function (e) { toast(e.message, true); carregaCRM(); });
      });
    });
  }

  /* ---- gaveta do lead ---- */
  function fechaGaveta() {
    el('gaveta').classList.remove('on');
    el('gaveta-fundo').classList.remove('on');
  }
  el('gaveta-fundo').addEventListener('click', fechaGaveta);
  document.addEventListener('keydown', function (ev) { if (ev.key === 'Escape' && !el('modal').classList.contains('on')) fechaGaveta(); });

  function idade(nasc) {
    if (!nasc || !CRM.dados) return null;
    var a = Number(CRM.dados.hoje.slice(0, 4)) - Number(nasc.slice(0, 4));
    if (CRM.dados.hoje.slice(5) < nasc.slice(5)) a--;
    return a;
  }

  function abreGaveta(id) {
    var l = CRM.dados.leads.filter(function (x) { return x.id === id; })[0];
    if (!l) return;
    var g = el('gaveta');
    var anos = idade(l.data_nascimento);
    var ativo = ATIVOS_CRM.indexOf(l.crm_status) >= 0;
    g.innerHTML =
      '<div class="gv-sec"><button class="gv-x" data-fechar-gv>×</button>' +
        '<h2 class="gv-nome">' + esc(l.nome) + '</h2>' +
        '<div class="gv-sub">' + esc(l.telefone || 'sem telefone') + (anos !== null ? ' · ' + anos + ' anos' : '') + '</div>' +
        '<div class="gv-tags"><span class="t">Origem: ' + (ROTULO_ORIGEM[l.origem] || esc(l.origem)) + (l.indicado_por ? ' (' + esc(l.indicado_por) + ')' : '') + '</span>' +
        botaoWa(l.telefone, 'Oi, ' + primeiroNome(l.nome) + '! Tudo bem?') + '</div></div>' +
      '<div class="gv-sec"><h4>Oportunidade<span class="sp"></span>' +
        (ativo ? '<button class="btn dark" id="gv-fu">Registrar FU ' + Math.min(MAX_FU, l.fu_feitos + 1) + '</button>' :
          l.crm_status === 'perdida' ? '<button class="btn" id="gv-reabrir">Reabrir</button>' : '') + '</h4>' +
        '<dl class="kv"><dt>Status</dt><dd><button class="st st-' + l.crm_status + ' st-sel" id="gv-status">' + ROTULO_CRM[l.crm_status] + '</button></dd>' +
        '<dt>Interesse</dt><dd>' + (l.interesse ? esc(l.interesse) : '—') + '</dd>' +
        '<dt>Entrada</dt><dd>' + dataCurta(l.data_contato) + '</dd>' +
        '<dt>Follow-up</dt><dd>' + barraFU(l) + '</dd>' +
        '<dt>Próximo</dt><dd>' + proxTxt(l) + (ativo ? ' <span class="link-btn" id="gv-remarcar" style="padding:0 0 0 6px">mudar data</span>' : '') + '</dd>' +
        (l.motivo_perda ? '<dt>Motivo</dt><dd>' + esc(l.motivo_perda) + '</dd>' : '') + '</dl></div>' +
      '<div class="gv-sec"><h4>Histórico</h4><ul class="hist" id="gv-hist"><li><b></b><small>Carregando...</small></li></ul></div>' +
      '<div class="gv-sec"><h4>Observações</h4><textarea class="gv-obs" id="gv-obs" placeholder="Preferências, restrições, o que conversaram...">' + esc(l.observacao || '') + '</textarea></div>' +
      '<div class="gv-sec gv-acoes"><button class="btn" id="gv-ficha">Ficha completa</button><button class="btn perigo" id="gv-excluir">Excluir este cadastro</button></div>';
    g.classList.add('on');
    el('gaveta-fundo').classList.add('on');
    g.scrollTop = 0;

    g.querySelector('[data-fechar-gv]').addEventListener('click', fechaGaveta);
    if (el('gv-fu')) el('gv-fu').addEventListener('click', function () { modalFU(l); });
    el('gv-status').addEventListener('click', function () { menuStatus(l, el('gv-status')); });
    if (el('gv-reabrir')) el('gv-reabrir').addEventListener('click', function () {
      api('/crm/leads/' + l.id + '/reabrir', { method: 'POST' }).then(function () { toast('Lead reaberto'); depoisCRM(l.id); })
        .catch(function (e) { toast(e.message, true); });
    });
    if (el('gv-remarcar')) el('gv-remarcar').addEventListener('click', function () { modalProximo(l); });
    el('gv-ficha').addEventListener('click', function () { fechaGaveta(); abreFicha(l.id); });
    ligaExcluir(el('gv-excluir'), l, function () { fechaGaveta(); carregaCRM(); carregaPainel(); });

    var tObs;
    el('gv-obs').addEventListener('input', function () {
      var v = this.value;
      clearTimeout(tObs);
      tObs = setTimeout(function () {
        api('/pacientes/' + l.id, { method: 'PATCH', body: { observacao: v } })
          .then(function () { l.observacao = v; }).catch(function (e) { toast(e.message, true); });
      }, 800);
    });

    api('/crm/leads/' + l.id + '/historico').then(function (r) {
      el('gv-hist').innerHTML = r.historico.length ? r.historico.map(function (h) {
        return '<li><b>' + dataCurta(h.data) + '</b><span>' + esc(h.texto) + (h.autor ? ' <small>· ' + esc(h.autor) + '</small>' : '') + '</span></li>';
      }).join('') : '<li><b></b><small>Nenhum contato registrado ainda.</small></li>';
    }).catch(function () {});
  }

  /** Recarrega a lista e reabre a gaveta do mesmo lead, se ele continuar na aba. */
  function depoisCRM(id, reabrir) {
    if (reabrir === undefined) reabrir = el('gaveta').classList.contains('on');
    carregaCRM().then(function () {
      if (reabrir && CRM.dados.leads.some(function (x) { return x.id === id; })) abreGaveta(id); else fechaGaveta();
    });
    carregaPainel();
  }

  /** O que acontece depois de cada resultado, igual à régua do servidor. */
  function efeitoFU(l, res, data) {
    var fu = l.fu_feitos + 1;
    var prox = fu < MAX_FU ? somaDias(data, REGUA[Math.min(fu - 1, REGUA.length - 1)]) : null;
    var proxTx = prox ? 'Próximo: <b>FU ' + (fu + 1) + ' em ' + dataCurta(prox) + '</b> (pela régua).' : '';
    switch (res) {
      case 'nao_respondeu': return prox ? proxTx : 'Era o último follow-up: o lead vai para <b>Perdidas</b>.';
      case 'respondeu_parou':
      case 'reagiu': return prox ? 'Status: <b>Em atendimento</b>. ' + proxTx : 'Era o último follow-up: o lead vai para <b>Perdidas</b>.';
      case 'avaliando': return 'Status: <b>Avaliando</b>. ' + (prox ? proxTx : 'Próximo contato em 7 dias.');
      case 'vai_agendar': return 'Status: <b>Vai agendar depois</b>. Escolha abaixo quando retomar.';
      case 'agendou': return 'O status muda para <b>Agendada</b>, a consulta aparece na aba Hoje no dia e os follow-ups param.';
      default: return 'O lead vai para <b>Perdidas</b> e os follow-ups param.';
    }
  }

  /** Registro do follow-up: no balão junto ao botão da tabela, ou em janela quando vem da gaveta. */
  function modalFU(l, ancora) {
    var R = CRM.dados.resultados;
    var n = Math.min(MAX_FU, l.fu_feitos + 1);
    var previsto = '';
    if (l.proximo_contato) {
      var d = diasEntre(CRM.dados.hoje, l.proximo_contato);
      previsto = '<div class="pop-sub">Previsto para ' + dataCurta(l.proximo_contato) +
        (d < 0 ? ', há ' + (-d) + ' dia' + (d === -1 ? '' : 's') : d === 0 ? ', hoje' : ', em ' + d + ' dia' + (d === 1 ? '' : 's')) +
        ' · <span class="pt-regua"></span>régua</div>';
    }
    var corpo =
      '<div class="res" id="fu-res">' + Object.keys(R).map(function (k) {
        return '<button type="button" data-v="' + k + '"><i></i>' + R[k] + '</button>';
      }).join('') + '</div>' +
      '<div class="form-g">' +
        '<div class="campo"><label for="fu-nota">Nota (opcional)</label><textarea id="fu-nota" placeholder="O que ela disse, preferência de horário..."></textarea></div>' +
        '<div class="campo"><label for="fu-data">Data do contato</label><input type="date" id="fu-data" value="' + CRM.dados.hoje + '" max="' + CRM.dados.hoje + '"></div>' +
        '<div class="form-2" id="fu-consulta" hidden>' +
          '<div class="campo"><label for="fu-dc">Data da consulta</label><input type="date" id="fu-dc" min="' + CRM.dados.hoje + '"></div>' +
          '<div class="campo"><label for="fu-hc">Horário</label><input type="time" id="fu-hc"></div></div>' +
        '<div class="campo" id="fu-retomar" hidden><label for="fu-rt">Retomar em</label><input type="date" id="fu-rt" value="' + somaDias(CRM.dados.hoje, 7) + '" min="' + CRM.dados.hoje + '"></div>' +
      '</div>' +
      '<div class="efeito" id="fu-efeito">Escolha o resultado para ver o que acontece em seguida.</div>';

    var fecha;
    if (ancora) {
      abrePop('<div class="pop-fu"><div class="pop-tit2">FU ' + n + ' de ' + MAX_FU + ' · ' + esc(l.nome) + '</div>' + previsto + corpo +
        '<div class="pop-rodape"><button class="link-btn" id="fu-reag" style="padding:0">Reagendar</button><span class="sp"></span>' +
        '<button class="btn" id="fu-cancel">Cancelar</button><button class="btn dark" id="fu-ok" disabled>Registrar</button></div></div>', ancora);
      fecha = fechaPop;
      el('fu-cancel').addEventListener('click', fechaPop);
      el('fu-reag').addEventListener('click', function () { fechaPop(); modalProximo(l); });
    } else {
      abreModal(cabecalhoModal('FU ' + n + ' de ' + MAX_FU + ' · ' + esc(primeiroNome(l.nome))) + previsto + corpo +
        '<button class="btn-full" id="fu-ok" disabled>Registrar</button>');
      ligaFechar();
      fecha = fechaModal;
    }

    var escolhido = null;
    var mostra = function () {
      el('fu-consulta').hidden = escolhido !== 'agendou';
      el('fu-retomar').hidden = escolhido !== 'vai_agendar';
      if (escolhido) el('fu-efeito').innerHTML = efeitoFU(l, escolhido, el('fu-data').value || CRM.dados.hoje);
      el('fu-ok').disabled = !escolhido;
    };
    el('fu-res').querySelectorAll('button').forEach(function (b) {
      b.addEventListener('click', function () {
        el('fu-res').querySelectorAll('button').forEach(function (x) { x.classList.remove('on'); });
        b.classList.add('on');
        escolhido = b.dataset.v;
        mostra();
      });
    });
    el('fu-data').addEventListener('change', mostra);
    el('fu-ok').addEventListener('click', function () {
      if (escolhido === 'agendou' && !el('fu-dc').value) return toast('Escolha a data da consulta', true);
      el('fu-ok').disabled = true;
      api('/crm/leads/' + l.id + '/fu', { method: 'POST', body: {
        resultado: escolhido, nota: el('fu-nota').value, data: el('fu-data').value,
        data_consulta: el('fu-dc').value || null, hora_consulta: el('fu-hc').value || null,
        retomar_em: el('fu-rt').value || null
      } }).then(function () {
        fecha();
        toast('FU registrado');
        depoisCRM(l.id);
      }).catch(function (e) { el('fu-ok').disabled = false; toast(e.message, true); });
    });
  }

  function modalProximo(l) {
    abreModal(cabecalhoModal('Próximo contato de ' + esc(primeiroNome(l.nome))) +
      '<div class="form-g"><div class="campo"><label for="px-data">Data</label><input type="date" id="px-data" min="' + CRM.dados.hoje + '" value="' + (l.proximo_contato || CRM.dados.hoje) + '"></div></div>' +
      '<button class="btn-full" id="px-ok">Salvar</button>');
    ligaFechar();
    el('px-ok').addEventListener('click', function () {
      api('/crm/leads/' + l.id + '/proximo', { method: 'PATCH', body: { data: el('px-data').value } })
        .then(function () { fechaModal(); toast('Próximo contato mudado'); depoisCRM(l.id); })
        .catch(function (e) { toast(e.message, true); });
    });
  }

  /** Retornos mora dentro do CRM: a opcao "Retornos" troca a lista pelos retornos, pacotes e catalogo. */
  function mostraRetornosCRM(sim) {
    el('crm-retornos').hidden = !sim;
    el('crm-corpo').hidden = sim;
    el('crm-tintim').hidden = sim;
    ['crm-origem', 'crm-interesse', 'crm-modo-sel'].forEach(function (i) { el(i).hidden = sim; });
    document.querySelector('.crm-busca').hidden = sim;
    if (sim) carregaRetornos();
  }
  el('crm-aba').addEventListener('change', function () {
    if (this.value === 'retornos') return mostraRetornosCRM(true);
    mostraRetornosCRM(false);
    CRM.aba = this.value; carregaCRM();
  });
  el('crm-modo-sel').addEventListener('change', function () {
    CRM.modo = this.value;
    if (CRM.dados) renderCRM();
  });
  var tCrm;
  el('crm-busca').addEventListener('input', function () { clearTimeout(tCrm); tCrm = setTimeout(carregaCRM, 300); });
  el('crm-origem').addEventListener('change', carregaCRM);
  el('crm-interesse').addEventListener('change', carregaCRM);
  el('crm-novo').addEventListener('click', modalNovoLead);

  /* ================= PACIENTES ================= */
  var tBusca;
  function carregaPacientes() {
    var qs = [];
    if (el('busca').value.trim()) qs.push('busca=' + encodeURIComponent(el('busca').value.trim()));
    if (el('f-status').value) qs.push('status=' + el('f-status').value);
    if (el('f-origem').value) qs.push('origem=' + el('f-origem').value);
    el('plista').innerHTML = '<div class="carregando">Carregando...</div>';
    api('/pacientes' + (qs.length ? '?' + qs.join('&') : '')).then(function (r) {
      var alvo = el('plista');
      if (!r.pacientes.length) {
        alvo.innerHTML = '<div class="vazio"><b>Nenhum paciente aqui</b>' +
          (el('busca').value || el('f-status').value || el('f-origem').value
            ? 'Tente limpar a busca ou os filtros.'
            : 'Toque em "Novo lead" para cadastrar o primeiro.') + '</div>';
        return;
      }
      alvo.innerHTML = '';
      r.pacientes.forEach(function (p) { alvo.appendChild(itemPaciente(p)); });
    }).catch(function (e) { el('plista').innerHTML = '<div class="vazio">' + esc(e.message) + '</div>'; });
  }

  function itemPaciente(p) {
    var b = document.createElement('button');
    b.className = 'pitem';
    b.innerHTML = '<div class="pini" style="background:' + corDoNome(p.nome) + '">' + iniciais(p.nome) + '</div>' +
      '<div class="pdados"><div class="pnome">' + esc(p.nome) + '</div>' +
      '<div class="pmeta">' + (ROTULO_ORIGEM[p.origem] || p.origem) +
      (p.indicado_por ? ' (' + esc(p.indicado_por) + ')' : '') + ' · contato ' + dataCurta(p.data_contato) +
      (p.data_consulta ? ' · consulta ' + dataCurta(p.data_consulta) : '') + '</div></div>' +
      '<div class="pdir"><span class="tag tag-' + p.status + '">' + (ROTULO_STATUS[p.status] || p.status) + '</span>' +
      (p.fechou && p.valor ? '<span class="pvalor">' + BRL.format(p.valor) + '</span>' : '') + '</div>';
    b.addEventListener('click', function () { abreFicha(p.id); });
    return b;
  }

  function opcoes(mapa, atual) {
    return Object.keys(mapa).map(function (k) {
      return '<option value="' + k + '"' + (k === atual ? ' selected' : '') + '>' + mapa[k] + '</option>';
    }).join('');
  }

  /** Cadastro rápido: nome, WhatsApp e origem. Consulta já marcada é opcional. */
  function modalNovoLead() {
    abreModal(cabecalhoModal('Novo lead') +
      '<div class="form-g">' +
        '<div class="campo"><label for="f-nome">Nome <span class="obrig">*</span></label><input type="text" id="f-nome" autocomplete="off"></div>' +
        '<div class="campo"><label for="f-tel">WhatsApp</label><input type="tel" id="f-tel" inputmode="tel" placeholder="(17) 99999-9999"></div>' +
        '<div class="campo"><label>De onde veio? <span class="obrig">*</span></label>' + chipsHtml('f-org', ROTULO_ORIGEM, null) + '</div>' +
        '<div class="campo" id="f-ind-box" hidden><label for="f-ind">Indicada por <span class="obrig">*</span></label><input type="text" id="f-ind" placeholder="Nome de quem indicou"></div>' +
        '<details class="mais"><summary>Já marcou consulta?</summary><div class="form-2">' +
          '<div class="campo"><label for="f-cons">Data da consulta</label><input type="date" id="f-cons" min="' + hojeISO + '"></div>' +
          '<div class="campo"><label for="f-hora">Horário</label><input type="time" id="f-hora"></div></div>' +
          '<div class="campo" style="margin-top:11px"><label for="f-pi">Procedimento de interesse</label><input type="text" id="f-pi" list="dl-proc"></div>' +
        '</details>' +
      '</div>' +
      '<button class="btn-full" id="f-ok">Cadastrar lead</button>');
    ligaFechar();
    el('f-nome').focus();
    var origem = ligaChips('f-org', function (v) { el('f-ind-box').hidden = v !== 'indicacao'; });

    el('f-ok').addEventListener('click', function () {
      var corpo = {
        nome: el('f-nome').value, telefone: el('f-tel').value, origem: origem(),
        indicado_por: el('f-ind').value, data_consulta: el('f-cons').value || null,
        hora_consulta: el('f-hora').value || null, procedimento_interesse: el('f-pi').value
      };
      if (!corpo.nome.trim()) return toast('O nome é obrigatório', true);
      if (!corpo.origem) return toast('Escolha de onde a paciente veio', true);
      if (corpo.origem === 'indicacao' && !corpo.indicado_por.trim()) return toast('Diga quem indicou', true);
      el('f-ok').disabled = true;
      api('/pacientes', { method: 'POST', body: corpo }).then(function () {
        fechaModal();
        toast('Lead cadastrado');
        if (abaAtual === 'crm') carregaCRM(); else carregaPacientes();
        carregaPainel();
      }).catch(function (e) { el('f-ok').disabled = false; toast(e.message, true); });
    });
  }

  /** Ficha: dados, orçamentos e recebimentos da paciente. */
  function abreFicha(id) {
    api('/pacientes/' + id).then(function (r) { modalFicha(r); }).catch(function (e) { toast(e.message, true); });
  }

  function modalFicha(r) {
    var p = r.paciente;
    var vazio = function (v) { return v === null || v === undefined ? '' : v; };
    var opos = r.oportunidades.map(function (o) {
      return '<div class="mini"><div class="mt">' + (o.procedimento ? esc(o.procedimento) : 'Orçamento') +
        (o.valor ? ' · ' + BRL.format(o.valor) : '') +
        '<small>' + (o.status === 'perdeu' ? esc(o.motivo_perda || '') :
          o.status === 'fechou' ? 'fechou em ' + dataCurta(o.data_fechamento) :
          o.proximo_contato ? 'próximo contato ' + dataCurta(o.proximo_contato) : 'sem data de contato') + '</small></div>' +
        '<span class="tag tag-' + o.status + '">' + ROTULO_OPO[o.status] + '</span>' +
        (o.status === 'em_aberto' || o.status === 'follow_up'
          ? '<button class="btn peq" data-opo="' + o.id + '">Atualizar</button>' : '') + '</div>';
    }).join('') || '<p class="note" style="margin:0;border:none;padding:0">Nenhum orçamento.</p>';
    var recs = r.recebimentos.map(function (x) {
      return '<div class="mini"><div class="mt">' + BRL2.format(x.valor) + '<small>' + dataCurta(x.data) +
        (x.forma ? ' · ' + esc(x.forma) : '') + (x.descricao ? ' · ' + esc(x.descricao) : '') + '</small></div>' +
        '<button class="btn peq" data-rec-del="' + x.id + '">Excluir</button></div>';
    }).join('') || '<p class="note" style="margin:0;border:none;padding:0">Nada recebido ainda.</p>';

    abreModal(cabecalhoModal(esc(p.nome)) +
      '<div style="display:flex;gap:8px;align-items:center;margin:-6px 0 14px">' +
        '<span class="tag tag-' + p.status + '">' + (ROTULO_STATUS[p.status] || p.status) + '</span>' +
        botaoWa(p.telefone, 'Oi, ' + primeiroNome(p.nome) + '!') + '</div>' +
      '<div class="form-g">' +
        '<div class="campo"><label for="f-nome">Nome <span class="obrig">*</span></label><input type="text" id="f-nome" value="' + esc(p.nome) + '" autocomplete="off"></div>' +
        '<div class="form-2">' +
          '<div class="campo"><label for="f-tel">WhatsApp</label><input type="tel" id="f-tel" inputmode="tel" value="' + esc(p.telefone || '') + '"></div>' +
          '<div class="campo"><label for="f-org">Origem <span class="obrig">*</span></label><select id="f-org">' + opcoes(ROTULO_ORIGEM, p.origem) + '</select></div>' +
        '</div>' +
        '<div class="campo" id="f-ind-box"' + (p.origem === 'indicacao' ? '' : ' hidden') + '><label for="f-ind">Indicada por</label><input type="text" id="f-ind" value="' + esc(p.indicado_por || '') + '"></div>' +
        '<div class="campo"><label for="f-pi">Procedimento de interesse</label><input type="text" id="f-pi" list="dl-proc" value="' + esc(p.procedimento_interesse || '') + '"></div>' +
        '<div class="form-2">' +
          '<div class="campo"><label for="f-cons">Data da consulta</label><input type="date" id="f-cons" value="' + (p.data_consulta || '') + '"></div>' +
          '<div class="campo"><label for="f-hora">Horário</label><input type="time" id="f-hora" value="' + (p.hora_consulta || '') + '"></div>' +
        '</div>' +
        '<details class="mais"' + (p.fechou ? ' open' : '') + '><summary>Venda, retorno e pacote</summary><div class="form-g">' +
          '<div class="form-2">' +
            '<div class="campo"><label for="f-pf">Procedimento fechado</label><input type="text" id="f-pf" list="dl-proc" value="' + esc(p.procedimento_fechado || '') + '"></div>' +
            '<div class="campo"><label for="f-val">Valor (R$)</label><input type="number" id="f-val" step="0.01" min="0" inputmode="decimal" value="' + vazio(p.valor) + '"></div>' +
          '</div>' +
          '<div class="form-2">' +
            '<div class="campo"><label for="f-df">Data da venda</label><input type="date" id="f-df" value="' + (p.data_fechamento || '') + '"></div>' +
            '<div class="campo"><label for="f-ret">Retorno previsto</label><input type="date" id="f-ret" value="' + (p.data_retorno || '') + '"></div>' +
          '</div>' +
          '<div class="form-2">' +
            '<div class="campo"><label for="f-sc">Sessões do pacote</label><input type="number" id="f-sc" min="0" step="1" value="' + vazio(p.sessoes_contratadas) + '"></div>' +
            '<div class="campo"><label for="f-sf">Sessões feitas</label><input type="number" id="f-sf" min="0" step="1" value="' + vazio(p.sessoes_feitas) + '"></div>' +
          '</div></div></details>' +
        '<details class="mais"><summary>Mais dados</summary><div class="form-g">' +
          '<div class="form-2">' +
            '<div class="campo"><label for="f-dc">Data do contato</label><input type="date" id="f-dc" value="' + (p.data_contato || '') + '"></div>' +
            '<div class="campo"><label for="f-nasc">Nascimento</label><input type="date" id="f-nasc" value="' + (p.data_nascimento || '') + '"></div>' +
          '</div>' +
          '<div class="campo"><label for="f-obs">Observação</label><textarea id="f-obs">' + esc(p.observacao || '') + '</textarea></div>' +
        '</div></details>' +
      '</div>' +
      '<button class="btn-full" id="f-ok">Salvar alterações</button>' +
      '<div class="ficha-sec" style="margin-top:16px"><h4>Orçamentos<span class="sp"></span><button class="btn peq" id="f-nova-opo">Novo orçamento</button></h4>' + opos + '</div>' +
      '<div class="ficha-sec"><h4>Recebimentos<span class="sp"></span><button class="btn peq" id="f-novo-rec">Lançar</button></h4>' + recs + '</div>' +
      ((r.historico || []).length ? '<div class="ficha-sec"><h4>Histórico</h4><ul class="hist">' +
        r.historico.slice(0, 12).map(function (h) {
          return '<li><b>' + dataCurta(h.data) + '</b><span>' + esc(h.texto) + (h.autor ? ' <small>· ' + esc(h.autor) + '</small>' : '') + '</span></li>';
        }).join('') + '</ul></div>' : '') +
      (p.resolvido_por ? '<p class="note" style="border:none;padding:0">Último resultado marcado por ' + esc(p.resolvido_por) + '.</p>' : '') +
      '<div class="ficha-sec"><button class="btn perigo" id="f-excluir">Excluir este cadastro</button></div>');

    ligaFechar();
    var reabre = function () { abreFicha(p.id); carregaPainel(); if (abaAtual === 'pacientes') carregaPacientes(); };
    el('f-org').addEventListener('change', function () { el('f-ind-box').hidden = this.value !== 'indicacao'; });

    el('f-ok').addEventListener('click', function () {
      var corpo = {
        nome: el('f-nome').value, telefone: el('f-tel').value, origem: el('f-org').value,
        indicado_por: el('f-ind').value, procedimento_interesse: el('f-pi').value,
        data_consulta: el('f-cons').value || null, hora_consulta: el('f-hora').value || null,
        procedimento_fechado: el('f-pf').value, data_retorno: el('f-ret').value || null,
        sessoes_contratadas: el('f-sc').value === '' ? null : el('f-sc').value,
        sessoes_feitas: el('f-sf').value === '' ? 0 : el('f-sf').value,
        data_contato: el('f-dc').value || undefined, data_nascimento: el('f-nasc').value || null,
        observacao: el('f-obs').value
      };
      var v = el('f-val').value;
      corpo.valor = v === '' ? null : v;
      if (el('f-df').value) corpo.data_fechamento = el('f-df').value;
      if (!corpo.nome.trim()) return toast('O nome é obrigatório', true);
      el('f-ok').disabled = true;
      api('/pacientes/' + p.id, { method: 'PATCH', body: corpo }).then(function () {
        fechaModal();
        toast('Paciente atualizada');
        if (abaAtual === 'pacientes') carregaPacientes();
        if (abaAtual === 'hoje') carregaHoje();
        carregaPainel();
      }).catch(function (e) { el('f-ok').disabled = false; toast(e.message, true); });
    });

    el('f-nova-opo').addEventListener('click', function () { modalNovaOpo(p, reabre); });
    ligaExcluir(el('f-excluir'), p, function () {
      fechaModal();
      if (abaAtual === 'pacientes') carregaPacientes();
      if (abaAtual === 'hoje') carregaHoje();
      if (abaAtual === 'crm') carregaCRM();
      carregaPainel();
    });
    el('f-novo-rec').addEventListener('click', function () { modalRecebimento(p, reabre); });
    el('modal-cx').querySelectorAll('[data-opo]').forEach(function (b) {
      b.addEventListener('click', function () {
        var o = r.oportunidades.filter(function (x) { return String(x.id) === b.dataset.opo; })[0];
        o.nome = p.nome; o.telefone = p.telefone;
        modalAtualizaOpo(o, reabre);
      });
    });
    el('modal-cx').querySelectorAll('[data-rec-del]').forEach(function (b) {
      b.addEventListener('click', function () {
        if (b.dataset.confirma !== '1') { b.dataset.confirma = '1'; b.textContent = 'Confirmar'; return; }
        api('/recebimentos/' + b.dataset.recDel, { method: 'DELETE' })
          .then(function () { toast('Recebimento excluído'); reabre(); })
          .catch(function (e) { toast(e.message, true); });
      });
    });
  }

  function modalAtualizaOpo(o, depois) {
    abreModal(cabecalhoModal('Orçamento de ' + esc(primeiroNome(o.nome))) +
      '<div class="acoes" style="margin-bottom:8px">' +
      '<button class="acao forte" data-f="fechou">Fechou</button>' +
      '<button class="acao" data-f="adiar">Adiar contato</button>' +
      '<button class="acao ruim" data-f="perdeu">Perdeu</button></div>');
    ligaFechar();
    el('modal-cx').querySelector('[data-f="fechou"]').addEventListener('click', function () { modalOpoFechou(o, depois); });
    el('modal-cx').querySelector('[data-f="adiar"]').addEventListener('click', function () { modalAdiar(o, depois); });
    el('modal-cx').querySelector('[data-f="perdeu"]').addEventListener('click', function () { modalPerdeu(o, depois); });
  }

  function modalNovaOpo(p, depois) {
    abreModal(cabecalhoModal('Novo orçamento') +
      '<div class="form-g"><div class="form-2">' +
      '<div class="campo"><label for="m-proc">Procedimento</label><input type="text" id="m-proc" list="dl-proc" value="' + esc(p.procedimento_interesse || '') + '"></div>' +
      '<div class="campo"><label for="m-valor">Valor (R$)</label><input type="number" id="m-valor" step="0.01" min="0" inputmode="decimal"></div></div>' +
      '<div class="campo"><label for="m-prox">Próximo contato</label><input type="date" id="m-prox" value="' + somaDias(hojeISO, 2) + '"></div></div>' +
      '<button class="btn-full" id="m-ok">Salvar orçamento</button>');
    ligaFechar(); ligaPrecoCatalogo();
    el('m-ok').addEventListener('click', function () {
      api('/oportunidades', { method: 'POST', body: {
        paciente_id: p.id, procedimento: el('m-proc').value, valor: el('m-valor').value || null,
        proximo_contato: el('m-prox').value || null
      } }).then(function () { toast('Orçamento salvo'); depois(); })
        .catch(function (e) { toast(e.message, true); });
    });
  }

  /** Dinheiro que entrou. Sem paciente, fica como entrada avulsa. */
  function modalRecebimento(p, depois) {
    abreModal(cabecalhoModal(p ? 'Recebimento de ' + esc(primeiroNome(p.nome)) : 'Lançar recebimento') +
      '<div class="form-g"><div class="form-2">' +
      '<div class="campo"><label for="m-rv">Valor (R$)</label><input type="number" id="m-rv" step="0.01" min="0" inputmode="decimal"></div>' +
      '<div class="campo"><label for="m-rd">Data em que entrou</label><input type="date" id="m-rd" value="' + hojeISO + '"></div></div>' +
      '<div class="form-2"><div class="campo"><label for="m-forma">Forma</label><select id="m-forma">' +
      '<option value="">—</option><option>Pix</option><option>Cartão de crédito</option><option>Cartão de débito</option>' +
      '<option>Dinheiro</option><option>Boleto</option></select></div>' +
      '<div class="campo"><label for="m-rdesc">Descrição</label><input type="text" id="m-rdesc" placeholder="' + (p ? 'Parcela 2 de 3' : 'Paciente X, parcela...') + '"></div></div></div>' +
      '<button class="btn-full" id="m-ok">Salvar recebimento</button>');
    ligaFechar();
    el('m-rv').focus();
    el('m-ok').addEventListener('click', function () {
      var v = parseFloat(el('m-rv').value);
      if (!isFinite(v) || v <= 0) return toast('Informe o valor', true);
      api('/recebimentos', { method: 'POST', body: {
        paciente_id: p ? p.id : null, valor: v, data: el('m-rd').value, forma: el('m-forma').value, descricao: el('m-rdesc').value
      } }).then(function () {
        toast('Recebimento lançado');
        if (depois) depois(); else { fechaModal(); carregaPainel(); }
      }).catch(function (e) { toast(e.message, true); });
    });
  }

  el('b-novo').addEventListener('click', modalNovoLead);
  el('b-novo-hoje').addEventListener('click', modalNovoLead);
  el('busca').addEventListener('input', function () {
    clearTimeout(tBusca);
    tBusca = setTimeout(carregaPacientes, 320);
  });
  el('f-status').addEventListener('change', carregaPacientes);
  el('f-origem').addEventListener('change', carregaPacientes);
  el('b-csv').addEventListener('click', function () { location.href = '/api/csv'; });

  /* ================= RETORNOS ================= */
  function carregaRetornos() {
    carregaCatalogo().then(renderCatalogo);
    api('/retornos').then(function (r) {
      var alvo = el('ret-lista');
      if (!r.retornos.length) {
        alvo.innerHTML = '<div class="vazio"><b>Nenhum retorno na janela</b>Quando uma paciente fecha um procedimento com intervalo no catálogo, o retorno aparece aqui.</div>';
      } else {
        alvo.innerHTML = '';
        r.retornos.forEach(function (x) {
          var atrasado = x.data_retorno < r.hoje;
          var w = document.createElement('div');
          w.className = 'pitem';
          w.innerHTML = '<div class="pini" style="background:' + corDoNome(x.nome) + '">' + iniciais(x.nome) + '</div>' +
            '<div class="pdados"><div class="pnome">' + esc(x.nome) + '</div>' +
            '<div class="pmeta">' + (x.procedimento ? esc(x.procedimento) + ' · ' : '') +
            '<span class="' + (atrasado ? 'atrasado' : '') + '">' + (atrasado ? 'devia voltar em ' : 'volta em ') + dataCurta(x.data_retorno) + '</span></div></div>' +
            '<div class="pdir">' + botaoWa(x.telefone, 'Oi, ' + primeiroNome(x.nome) + '! Já está na época do retorno do seu ' +
              (x.procedimento || 'procedimento') + ' com a Dra. Geisebel. Vamos agendar?') + '</div>';
          w.querySelector('.pdados').addEventListener('click', function () { abreFicha(x.id); });
          alvo.appendChild(w);
        });
      }

      var pac = el('pac-lista');
      if (!r.pacotes.length) {
        pac.innerHTML = '<div class="vazio"><b>Nenhum pacote em aberto</b>Pacotes com mais de 1 sessão aparecem aqui até a última.</div>';
        return;
      }
      pac.innerHTML = '';
      r.pacotes.forEach(function (x) {
        var w = document.createElement('div');
        w.className = 'pitem';
        w.innerHTML = '<div class="pdados"><div class="pnome">' + esc(x.nome) + '</div>' +
          '<div class="pmeta">' + esc(x.procedimento || 'Pacote') + ' · ' + x.sessoes_feitas + '/' + x.sessoes_contratadas + ' sessões</div>' +
          '<div class="sbar"><i style="width:' + Math.round(x.sessoes_feitas / x.sessoes_contratadas * 100) + '%"></i></div></div>' +
          '<div class="pdir"><button class="btn peq">+1 sessão</button></div>';
        w.querySelector('button').addEventListener('click', function () {
          api('/pacientes/' + x.id + '/sessao', { method: 'POST', body: { delta: 1 } })
            .then(function () { toast('Sessão registrada'); carregaRetornos(); })
            .catch(function (e) { toast(e.message, true); });
        });
        pac.appendChild(w);
      });
    }).catch(function (e) { el('ret-lista').innerHTML = '<div class="vazio">' + esc(e.message) + '</div>'; });
  }

  function renderCatalogo() {
    var alvo = el('proc-lista');
    if (!CAT.length) { alvo.innerHTML = '<div class="vazio"><b>Catálogo vazio</b>Cadastre os procedimentos da clínica.</div>'; return; }
    alvo.innerHTML = '';
    CAT.forEach(function (c) {
      var b = document.createElement('button');
      b.className = 'pitem';
      b.style.opacity = c.ativo ? '' : '.55';
      b.innerHTML = '<div class="pdados"><div class="pnome">' + esc(c.nome) + (c.ativo ? '' : ' (inativo)') + '</div>' +
        '<div class="pmeta">' + (c.sessoes > 1 ? c.sessoes + ' sessões · ' : '') +
        (c.retorno_dias ? 'retorno em ' + c.retorno_dias + ' dias' : '<span class="atrasado">sem intervalo de retorno</span>') + '</div></div>' +
        '<div class="pdir"><span class="pvalor">' + (c.preco ? BRL.format(c.preco) : '—') + '</span></div>';
      b.addEventListener('click', function () { modalProcedimento(c); });
      alvo.appendChild(b);
    });
  }

  function modalProcedimento(c) {
    var novo = !c;
    c = c || { sessoes: 1, ativo: true };
    abreModal(cabecalhoModal(novo ? 'Novo procedimento' : esc(c.nome)) +
      '<div class="form-g">' +
      '<div class="campo"><label for="c-nome">Nome</label><input type="text" id="c-nome" value="' + esc(c.nome || '') + '"></div>' +
      '<div class="form-2">' +
        '<div class="campo"><label for="c-preco">Preço (R$)</label><input type="number" id="c-preco" step="0.01" min="0" value="' + (c.preco === null || c.preco === undefined ? '' : c.preco) + '"></div>' +
        '<div class="campo"><label for="c-ses">Sessões do pacote</label><input type="number" id="c-ses" step="1" min="1" value="' + (c.sessoes || 1) + '"></div>' +
      '</div>' +
      '<div class="form-2">' +
        '<div class="campo"><label for="c-ret">Retorno em (dias)</label><input type="number" id="c-ret" step="1" min="0" placeholder="ex.: 135 = 4 a 5 meses" value="' + (c.retorno_dias || '') + '"></div>' +
        '<div class="campo"><label for="c-ativo">Situação</label><select id="c-ativo"><option value="true"' + (c.ativo ? ' selected' : '') + '>Ativo</option><option value="false"' + (c.ativo ? '' : ' selected') + '>Inativo</option></select></div>' +
      '</div></div>' +
      '<button class="btn-full" id="c-ok">' + (novo ? 'Adicionar' : 'Salvar') + '</button>');
    ligaFechar();
    el('c-ok').addEventListener('click', function () {
      var corpo = { nome: el('c-nome').value, preco: el('c-preco').value || null, sessoes: el('c-ses').value || 1,
        retorno_dias: el('c-ret').value || null, ativo: el('c-ativo').value === 'true' };
      if (!corpo.nome.trim()) return toast('Dê um nome', true);
      api(novo ? '/procedimentos' : '/procedimentos/' + c.id, { method: novo ? 'POST' : 'PATCH', body: corpo })
        .then(function () { fechaModal(); toast('Catálogo atualizado'); carregaCatalogo().then(renderCatalogo); })
        .catch(function (e) { toast(e.message, true); });
    });
  }
  el('b-novo-proc').addEventListener('click', function () { modalProcedimento(null); });

  /* ================= DIA ================= */
  function carregaDias() {
    if (!el('d-data').value) el('d-data').value = P ? P.ontem : hojeISO;
    preencheDia();
    api('/dias').then(function (r) {
      var alvo = el('dlista');
      if (!r.dias.length) {
        alvo.innerHTML = '<div class="vazio"><b>Nenhum dia lançado</b>Comece pelo dia de ontem.</div>';
        return;
      }
      alvo.innerHTML = '';
      r.dias.forEach(function (d) {
        var cpl = d.leads_meta > 0 ? d.investimento / d.leads_meta : null;
        var b = document.createElement('button');
        b.className = 'pitem';
        b.innerHTML = '<div class="pini" style="background:#6366F1">' + d.data.slice(8, 10) + '</div>' +
          '<div class="pdados"><div class="pnome">' + dataCurta(d.data) + '</div>' +
          '<div class="pmeta">' + d.leads_meta + ' leads · CPL ' + (cpl === null ? '—' : BRL2.format(cpl)) + '</div></div>' +
          '<div class="pdir"><span class="pvalor">' + BRL.format(d.investimento) + '</span></div>';
        b.addEventListener('click', function () {
          el('d-data').value = d.data;
          el('d-inv').value = d.investimento;
          el('d-leads').value = d.leads_meta;
          el('d-nota').textContent = 'Editando o dia ' + dataCurta(d.data) + '.';
          window.scrollTo({ top: 0, behavior: 'smooth' });
        });
        alvo.appendChild(b);
      });
    }).catch(function (e) { el('dlista').innerHTML = '<div class="vazio">' + e.message + '</div>'; });
  }

  function preencheDia() {
    var data = el('d-data').value;
    if (!data) return;
    api('/dias?de=' + data + '&ate=' + data).then(function (r) {
      var d = r.dias[0];
      el('d-inv').value = d ? d.investimento : '';
      el('d-leads').value = d ? d.leads_meta : '';
      el('d-nota').textContent = d
        ? 'Este dia já tem lançamento. Salvar substitui os valores.'
        : 'Este dia ainda não foi lançado.';
    }).catch(function () {});
  }
  el('d-data').addEventListener('change', preencheDia);

  el('b-salvar-dia').addEventListener('click', function () {
    var data = el('d-data').value;
    if (!data) return toast('Escolha a data', true);
    var b = el('b-salvar-dia');
    b.disabled = true;
    api('/dias/' + data, {
      method: 'PUT',
      body: { investimento: el('d-inv').value || 0, leads_meta: el('d-leads').value || 0 }
    }).then(function () {
      toast('Dia ' + dataCurta(data) + ' salvo');
      b.disabled = false;
      carregaDias();
      carregaPainel();
    }).catch(function (e) { b.disabled = false; toast(e.message, true); });
  });

  /* ================= topo ================= */
  el('b-sair').addEventListener('click', function () {
    api('/logout', { method: 'POST' }).then(function () { location.href = '/login.html'; })
      .catch(function () { location.href = '/login.html'; });
  });

  el('b-copy').addEventListener('click', function () {
    if (!P) return;
    var m = P.periodos.mes, o = P.periodos.ontem, meta = P.meta;
    var p = hojeISO.split('-');
    var t = 'METAS ' + MESES[Number(p[1]) - 1].toUpperCase() + ' ' + p[0] + '\n' +
      'Meta: ' + BRL.format(meta.meta) + '\n' +
      'Faturado: ' + BRL.format(meta.faturado) + ' (' + N0.format(Math.round(meta.pc || 0)) + '% da meta)\n' +
      'Falta: ' + BRL.format(meta.falta) + ' em ' + meta.dias_restantes + ' dias\n\n' +
      'MÊS\n' +
      'Leads: ' + m.leads + ' · Agendados: ' + (m.agendados + (m.consultas_agenda || 0)) + ' · Compareceram: ' + m.compareceram + ' · Fecharam: ' + m.fecharam + '\n' +
      'Agendamento: ' + pctTxt(m.taxa_agendamento) + ' · Comparecimento: ' + pctTxt(m.taxa_comparecimento) +
      ' · Fechamento: ' + pctTxt(m.taxa_fechamento) + '\n' +
      'Ticket: ' + dinTxt(m.ticket_medio) + ' · CPL: ' + (m.cpl ? BRL2.format(m.cpl) : '—') +
      ' · CAC: ' + dinTxt(m.cac) + '\n' +
      'Investido: ' + BRL.format(m.investimento) + ' · Retorno: ' + (m.retorno_trafego ? N1.format(m.retorno_trafego) + 'x' : '—') + '\n' +
      'Vendido: ' + BRL.format(m.vendido) + ' · Recebido: ' + BRL.format(m.recebido) + '\n\n' +
      'ONTEM (' + dataCurta(P.ontem) + ')\n' +
      'Leads: ' + o.leads + ' · Agendados: ' + o.agendados + ' · Consultas: ' + o.consultas +
      ' · Fecharam: ' + o.fecharam + ' (' + BRL.format(o.faturamento) + ')';

    function pronto() {
      el('copy-l').textContent = 'Copiado';
      setTimeout(function () { el('copy-l').textContent = 'Copiar resumo'; }, 1800);
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(t).then(pronto).catch(function () { alert(t); });
    } else alert(t);
  });

  function esc(s) {
    return String(s === null || s === undefined ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  /* ================= start ================= */
  el('f-status').innerHTML = '<option value="">Todos os status</option>' + opcoes(ROTULO_STATUS, null);
  el('f-origem').innerHTML = '<option value="">Todas as origens</option>' + opcoes(ROTULO_ORIGEM, null);
  el('crm-origem').innerHTML = '<option value="">Todas as origens</option>' + opcoes(ROTULO_ORIGEM, null);

  montaNav();
  carregaCatalogo();
  carregaSim();
  ABAS.forEach(function (a) { var v = el('v-' + a.id); if (v) v.classList.toggle('on', a.id === 'hoje'); });
  Promise.all([carregaPainel(), contaRetornos()]).then(function () { vaPara('hoje'); }).catch(function (e) {
    toast(e.message, true);
  });

  if ('serviceWorker' in navigator && window.isSecureContext) {
    window.addEventListener('load', function () {
      navigator.serviceWorker.register('/sw.js').catch(function () {});
    });
  }
})();
