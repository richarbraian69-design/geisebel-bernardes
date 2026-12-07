'use strict';

const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const { q } = require('./db');

const COOKIE = 'sessao';
const DIAS_SESSAO = 30;

/* ---------- usuarios vindos do ambiente ----------
   APP_USERS = "richar:SenhaDoRichar,manu:SenhaDaManu,geisebel:SenhaDaDoutora"
   A senha e lida do ambiente e guardada no banco so como hash bcrypt.
   Trocar a variavel e reiniciar o servico atualiza a senha.                  */

/* Acento tem duas representacoes em Unicode: "a" + acento combinante (NFD) e o
   caractere unico (NFC). O mesmo "Trafego" digitado no Railway e no navegador
   pode virar bytes diferentes, e o bcrypt recusaria a senha certa sem explicar
   nada. Normalizar os dois lados em NFC fecha esse buraco. */
const norm = (s) => String(s === null || s === undefined ? '' : s).normalize('NFC');

function parseUsuarios(bruto) {
  const out = [];
  if (!bruto) return out;
  for (const parte of String(bruto).split(',')) {
    const t = parte.trim();
    if (!t) continue;
    const i = t.indexOf(':');
    if (i < 1) continue;
    const login = t.slice(0, i).trim().toLowerCase();
    // trim tambem na senha: quebra de linha colada na variavel e erro invisivel
    const senha = norm(t.slice(i + 1).trim());
    if (!login || !senha) continue;
    out.push({ login, senha });
  }
  return out;
}

const nomeBonito = (login) => login.charAt(0).toUpperCase() + login.slice(1);

async function sincronizarUsuarios() {
  const lista = parseUsuarios(process.env.APP_USERS);
  if (!lista.length) {
    console.warn('APP_USERS vazia: ninguem consegue entrar. Defina a variavel no Railway.');
    return 0;
  }
  for (const u of lista) {
    const hash = bcrypt.hashSync(u.senha, 10);
    await q(
      `INSERT INTO usuarios (login, nome, senha_hash, atualizado_em)
       VALUES ($1, $2, $3, now())
       ON CONFLICT (login) DO UPDATE SET senha_hash = EXCLUDED.senha_hash, atualizado_em = now()`,
      [u.login, nomeBonito(u.login), hash]
    );
  }
  console.log('Usuarios sincronizados:', lista.map((u) => u.login).join(', '));

  /* Senha com acento em variavel de ambiente atravessa campo do Railway,
     container e teclado, e cada etapa pode entregar bytes diferentes. Avisa
     sem revelar nada sobre o valor. */
  const comAcento = lista.filter((u) => /[^\x20-\x7E]/.test(u.senha)).map((u) => u.login);
  if (comAcento.length) {
    console.warn(`Senha com acento ou simbolo fora do ASCII: ${comAcento.join(', ')}. `
      + 'Prefira so letras e numeros, para nao depender do teclado de quem digita.');
  }

  return lista.length;
}

/* ---------- sessoes ---------- */

function lerCookies(req) {
  const out = {};
  const raw = req.headers.cookie;
  if (!raw) return out;
  for (const p of raw.split(';')) {
    const i = p.indexOf('=');
    if (i < 0) continue;
    out[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim());
  }
  return out;
}

async function criarSessao(res, usuarioId, seguro) {
  const token = crypto.randomBytes(32).toString('hex');
  const expira = new Date(Date.now() + DIAS_SESSAO * 864e5);
  await q('INSERT INTO sessoes (token, usuario_id, expira_em) VALUES ($1, $2, $3)',
    [token, usuarioId, expira]);
  res.cookie(COOKIE, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: seguro,
    maxAge: DIAS_SESSAO * 864e5,
    path: '/'
  });
  // Limpeza oportunista das sessoes vencidas.
  q('DELETE FROM sessoes WHERE expira_em < now()').catch(() => {});
}

async function usuarioDaRequisicao(req) {
  const token = lerCookies(req)[COOKIE];
  if (!token) return null;
  const { rows } = await q(
    `SELECT u.id, u.login, u.nome
       FROM sessoes s JOIN usuarios u ON u.id = s.usuario_id
      WHERE s.token = $1 AND s.expira_em > now()`,
    [token]
  );
  return rows[0] || null;
}

/** Chave do JARVIS: "Authorization: Bearer <chave>" entra como o usuario jarvis.
   No Railway fica so a impressao digital (JARVIS_TOKEN_SHA256); a chave mora no .env do JARVIS. */
function usuarioJarvis(req) {
  const digital = (process.env.JARVIS_TOKEN_SHA256 || '').trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(digital)) return null;
  const dado = (req.get('authorization') || '').replace(/^Bearer\s+/i, '').trim();
  if (dado.length < 32) return null;
  const hash = crypto.createHash('sha256').update(dado).digest('hex');
  if (!seguroIgual(hash, digital)) return null;
  return { id: null, login: 'jarvis', nome: 'JARVIS' };
}

/** Barra qualquer rota que toque em dado de paciente. */
function exigeLogin(req, res, next) {
  const jarvis = usuarioJarvis(req);
  if (jarvis) { req.usuario = jarvis; return next(); }
  usuarioDaRequisicao(req)
    .then((u) => {
      if (!u) return res.status(401).json({ erro: 'sem sessao' });
      req.usuario = u;
      next();
    })
    .catch((e) => res.status(500).json({ erro: e.message }));
}

/** Token do link so de leitura (taxas, sem nome nem telefone). */
function exigeTokenPublico(req, res, next) {
  const esperado = process.env.PUBLIC_TOKEN;
  if (!esperado) return res.status(503).json({ erro: 'link de leitura nao configurado' });
  const dado = req.query.t || req.get('x-token') || '';
  if (!seguroIgual(dado, esperado)) return res.status(401).json({ erro: 'token invalido' });
  next();
}

/** Token do resumo da manha. */
function exigeTokenResumo(req, res, next) {
  const esperado = process.env.RESUMO_TOKEN;
  if (!esperado) return res.status(503).json({ erro: 'RESUMO_TOKEN nao configurado' });
  const dado = req.query.token || req.get('x-token') ||
    (req.get('authorization') || '').replace(/^Bearer\s+/i, '');
  if (!seguroIgual(dado, esperado)) return res.status(401).json({ erro: 'token invalido' });
  next();
}

/** Comparacao em tempo constante, para o token nao vazar por cronometragem. */
function seguroIgual(a, b) {
  const x = Buffer.from(String(a || ''));
  const y = Buffer.from(String(b || ''));
  if (x.length !== y.length) return false;
  return crypto.timingSafeEqual(x, y);
}

async function login(req, res) {
  const { login: usuario, senha } = req.body || {};
  if (!usuario || !senha) return res.status(400).json({ erro: 'informe usuario e senha' });

  const { rows } = await q('SELECT id, login, nome, senha_hash FROM usuarios WHERE login = $1',
    [String(usuario).trim().toLowerCase()]);
  const u = rows[0];

  // Compara mesmo sem usuario, para nao revelar quais logins existem.
  const ref = u ? u.senha_hash : '$2a$10$invalidinvalidinvalidinvalidinvalidinvalidinvalidinvalidinv';
  const ok = bcrypt.compareSync(norm(senha).trim(), ref);
  if (!u || !ok) {
    console.warn(`Login recusado para "${String(usuario).trim().toLowerCase()}" `
      + `(usuario existe: ${u ? 'sim' : 'nao'}).`);
    return res.status(401).json({ erro: 'usuario ou senha incorretos' });
  }

  await criarSessao(res, u.id, ehSeguro(req));
  res.json({ ok: true, usuario: { login: u.login, nome: u.nome } });
}

async function logout(req, res) {
  const token = lerCookies(req)[COOKIE];
  if (token) await q('DELETE FROM sessoes WHERE token = $1', [token]).catch(() => {});
  res.clearCookie(COOKIE, { path: '/' });
  res.json({ ok: true });
}

const ehSeguro = (req) =>
  req.secure || (req.get('x-forwarded-proto') || '').split(',')[0].trim() === 'https';

module.exports = {
  COOKIE, sincronizarUsuarios, exigeLogin, exigeTokenPublico, exigeTokenResumo,
  usuarioDaRequisicao, login, logout, parseUsuarios
};
