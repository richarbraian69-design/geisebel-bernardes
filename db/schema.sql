-- Schema do painel diario + CRM da Dra. Geisebel Bernardes.
-- Idempotente: roda inteiro a cada boot sem quebrar nada que ja exista.

CREATE TABLE IF NOT EXISTS usuarios (
  id            SERIAL PRIMARY KEY,
  login         TEXT NOT NULL UNIQUE,
  nome          TEXT NOT NULL,
  senha_hash    TEXT NOT NULL,
  criado_em     TIMESTAMPTZ NOT NULL DEFAULT now(),
  atualizado_em TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS sessoes (
  token      TEXT PRIMARY KEY,
  usuario_id INTEGER NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
  criada_em  TIMESTAMPTZ NOT NULL DEFAULT now(),
  expira_em  TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessoes_expira ON sessoes (expira_em);

-- Uma linha por paciente. Espelha as 13 colunas da planilha.
CREATE TABLE IF NOT EXISTS pacientes (
  id                     SERIAL PRIMARY KEY,
  nome                   TEXT NOT NULL,
  telefone               TEXT,
  data_contato           DATE NOT NULL,
  origem                 TEXT NOT NULL,
  procedimento_interesse TEXT,
  status                 TEXT NOT NULL DEFAULT 'novo',
  data_consulta          DATE,
  compareceu             BOOLEAN,
  fechou                 BOOLEAN,
  procedimento_fechado   TEXT,
  valor                  NUMERIC(10,2),
  data_retorno           DATE,
  observacao             TEXT,
  criado_em              TIMESTAMPTZ NOT NULL DEFAULT now(),
  atualizado_em          TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_pac_contato  ON pacientes (data_contato);
CREATE INDEX IF NOT EXISTS idx_pac_consulta ON pacientes (data_consulta);
CREATE INDEX IF NOT EXISTS idx_pac_retorno  ON pacientes (data_retorno);
CREATE INDEX IF NOT EXISTS idx_pac_status   ON pacientes (status);
CREATE INDEX IF NOT EXISTS idx_pac_origem   ON pacientes (origem);

-- Investimento e leads do trafego, um registro por dia.
CREATE TABLE IF NOT EXISTS dias (
  data          DATE PRIMARY KEY,
  investimento  NUMERIC(10,2) NOT NULL DEFAULT 0,
  leads_meta    INTEGER NOT NULL DEFAULT 0,
  criado_em     TIMESTAMPTZ NOT NULL DEFAULT now(),
  atualizado_em TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Config chave/valor: meta do mes, ticket alvo, valor da consulta e metas de taxa.
CREATE TABLE IF NOT EXISTS config (
  chave         TEXT PRIMARY KEY,
  valor         TEXT NOT NULL,
  atualizado_em TIMESTAMPTZ NOT NULL DEFAULT now()
);

INSERT INTO config (chave, valor) VALUES
  ('meta_mes',           '100000'),
  ('ticket_alvo',        '8000'),
  ('valor_consulta',     '150'),
  ('meta_agendamento',   '5'),
  ('meta_comparecimento','80'),
  ('meta_fechamento',    '70'),
  ('meta_cpl',           '18'),
  ('anotacao',           '')
ON CONFLICT (chave) DO NOTHING;
