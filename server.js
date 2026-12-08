'use strict';

const path = require('path');
const express = require('express');
const { migrar } = require('./src/db');
const { sincronizarUsuarios, usuarioDaRequisicao } = require('./src/auth');
const rotas = require('./src/rotas');
const crm = require('./src/crm');
const atendimentos = require('./src/atendimentos');

const PORT = process.env.PORT || 3000;
const PUBLICO = path.join(__dirname, 'public');

const app = express();
app.set('trust proxy', 1);          // Railway fica atras de proxy: habilita cookie secure
app.disable('x-powered-by');
app.use(express.json({ limit: '256kb' }));
app.use(express.urlencoded({ extended: true, limit: '256kb' }));   // o Tintim pode mandar como formulario

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  next();
});

app.get('/health', (req, res) => res.json({ status: 'ok' }));

app.use('/api', crm.router);
app.use('/api', atendimentos.router);
app.use('/api', rotas);

/* Paginas: o painel exige sessao; o resto e estatico.
   A checagem aqui so evita mostrar a casca a quem nao entrou. O dado de
   paciente e barrado na API, que e onde ele de fato sai. */
const PAGINAS_LIVRES = new Set(['/login.html', '/taxas.html', '/sw.js', '/manifest.webmanifest']);

app.get(['/', '/index.html'], (req, res, next) => {
  usuarioDaRequisicao(req)
    .then((u) => (u ? next() : res.redirect('/login.html')))
    .catch(() => res.redirect('/login.html'));
});

app.use(express.static(PUBLICO, {
  extensions: ['html'],
  setHeaders(res, caminho) {
    const nome = path.basename(caminho);
    if (nome === 'sw.js' || nome.endsWith('.html')) res.setHeader('Cache-Control', 'no-cache');
    else if (caminho.includes(path.sep + 'icons' + path.sep)) res.setHeader('Cache-Control', 'public, max-age=86400');
    else res.setHeader('Cache-Control', 'no-cache');
  }
}));

app.use((req, res) => {
  if (req.path.startsWith('/api/')) return res.status(404).json({ erro: 'rota nao encontrada' });
  if (PAGINAS_LIVRES.has(req.path) || path.extname(req.path)) return res.status(404).send('Not found');
  res.redirect('/');
});

app.use((err, req, res, next) => {
  console.error('Erro nao tratado:', err.message);
  if (res.headersSent) return next(err);
  res.status(500).json({ erro: 'falha interna' });
});

/* Confere os segredos sem nunca imprimir o valor.
   Pega o caso em que uma referencia do Railway nao foi resolvida e ficou
   gravada como texto, o que transformaria o token numa string adivinhavel. */
function conferirSegredos() {
  const jd = process.env.JARVIS_TOKEN_SHA256;
  console.log(jd ? (/^[0-9a-f]{64}$/i.test(jd.trim()) ? 'JARVIS_TOKEN_SHA256: ok (porta do JARVIS ligada).' : 'JARVIS_TOKEN_SHA256 invalida: precisa ser o sha256 em hexadecimal (64 caracteres).') : 'JARVIS_TOKEN_SHA256 nao definida: a porta do JARVIS fica desligada.');
  [['RESUMO_TOKEN', 32], ['PUBLIC_TOKEN', 24], ['TINTIM_TOKEN', 16]].forEach(([nome, minimo]) => {
    const v = process.env[nome];
    if (!v) return console.warn(`${nome} nao definida: a rota correspondente fica desligada.`);
    if (v.includes('${') || v.includes('}}')) {
      return console.error(`${nome} parece uma referencia nao resolvida. Troque por um valor aleatorio no Railway.`);
    }
    if (v.length < minimo) return console.warn(`${nome} tem so ${v.length} caracteres; use ao menos ${minimo}.`);
    console.log(`${nome}: ok (${v.length} caracteres).`);
  });
}

(async () => {
  try {
    await migrar();
    await sincronizarUsuarios();
    conferirSegredos();
  } catch (e) {
    console.error('Falha ao preparar o banco:', e.message);
    process.exit(1);
  }
  app.listen(PORT, '0.0.0.0', () => console.log(`Painel de metas na porta ${PORT}`));
  crm.sincronizacaoAutomatica();
})();
