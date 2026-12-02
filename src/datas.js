'use strict';

// Todas as datas do painel sao do fuso da clinica. Calcular em UTC erraria o dia
// em toda virada de meia-noite (a secretaria lanca as 21h, o UTC ja virou).
const TZ = 'America/Sao_Paulo';

const fmtISO = new Intl.DateTimeFormat('en-CA', {
  timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit'
});

/** Data de hoje na clinica, como 'AAAA-MM-DD'. */
function hoje() {
  return fmtISO.format(new Date());
}

/** True se a string e uma data ISO valida de calendario. */
function valida(iso) {
  if (typeof iso !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return false;
  const d = new Date(iso + 'T12:00:00Z');
  return !Number.isNaN(d.getTime()) && fmtUTC(d) === iso;
}

function fmtUTC(d) {
  return d.toISOString().slice(0, 10);
}

/** Soma (ou subtrai) dias a uma data ISO. Meio-dia UTC evita tropeco de horario de verao. */
function soma(iso, n) {
  const d = new Date(iso + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return fmtUTC(d);
}

/** Primeiro dia do mes da data dada. */
function inicioMes(iso) {
  return iso.slice(0, 8) + '01';
}

/** Ultimo dia do mes da data dada. */
function fimMes(iso) {
  const [a, m] = iso.split('-').map(Number);
  const d = new Date(Date.UTC(a, m, 0, 12));
  return fmtUTC(d);
}

/** Quantos dias tem o mes da data dada. */
function diasNoMes(iso) {
  return Number(fimMes(iso).slice(8, 10));
}

/** Janela dos ultimos N dias terminando na data dada (inclusive). */
function ultimosDias(iso, n) {
  return { de: soma(iso, -(n - 1)), ate: iso };
}

/** Dias que faltam no mes, contando a propria data. */
function diasRestantes(iso) {
  return Number(fimMes(iso).slice(8, 10)) - Number(iso.slice(8, 10)) + 1;
}

module.exports = {
  TZ, hoje, valida, soma, inicioMes, fimMes, diasNoMes, ultimosDias, diasRestantes
};
