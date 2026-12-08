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

-- ---------------------------------------------------------------------------
-- CRM v2 (analise do Clinicorp, 04/12/2026): comparecimento, origem,
-- follow-up, vendido x recebido, retornos e catalogo de procedimentos.
-- Tudo idempotente: colunas novas nascem nulas e nada existente muda de valor.
-- ---------------------------------------------------------------------------

ALTER TABLE pacientes ADD COLUMN IF NOT EXISTS hora_consulta       TIME;
ALTER TABLE pacientes ADD COLUMN IF NOT EXISTS confirmado          BOOLEAN;
ALTER TABLE pacientes ADD COLUMN IF NOT EXISTS remarcacoes         INTEGER NOT NULL DEFAULT 0;
ALTER TABLE pacientes ADD COLUMN IF NOT EXISTS indicado_por        TEXT;
ALTER TABLE pacientes ADD COLUMN IF NOT EXISTS data_nascimento     DATE;
ALTER TABLE pacientes ADD COLUMN IF NOT EXISTS data_fechamento     DATE;
ALTER TABLE pacientes ADD COLUMN IF NOT EXISTS sessoes_contratadas INTEGER;
ALTER TABLE pacientes ADD COLUMN IF NOT EXISTS sessoes_feitas      INTEGER NOT NULL DEFAULT 0;
ALTER TABLE pacientes ADD COLUMN IF NOT EXISTS resolvido_por       TEXT;
CREATE INDEX IF NOT EXISTS idx_pac_fechamento ON pacientes (data_fechamento);

-- Venda conta na data em que fechou. Os fechamentos antigos fecharam na consulta.
UPDATE pacientes SET data_fechamento = data_consulta
 WHERE fechou IS TRUE AND data_fechamento IS NULL AND data_consulta IS NOT NULL;

-- Orcamento feito na avaliacao. Fechou ou Perdeu encerra; o resto pede contato.
CREATE TABLE IF NOT EXISTS oportunidades (
  id              SERIAL PRIMARY KEY,
  paciente_id     INTEGER NOT NULL REFERENCES pacientes(id) ON DELETE CASCADE,
  procedimento    TEXT,
  valor           NUMERIC(10,2),
  status          TEXT NOT NULL DEFAULT 'em_aberto',
  motivo_perda    TEXT,
  proximo_contato DATE,
  data_fechamento DATE,
  conta_venda     BOOLEAN NOT NULL DEFAULT false,
  criado_por      TEXT,
  criado_em       TIMESTAMPTZ NOT NULL DEFAULT now(),
  atualizado_em   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_opo_paciente ON oportunidades (paciente_id);
CREATE INDEX IF NOT EXISTS idx_opo_contato  ON oportunidades (proximo_contato);

-- Dinheiro que entrou, na data em que entrou (separado da venda).
CREATE TABLE IF NOT EXISTS recebimentos (
  id          SERIAL PRIMARY KEY,
  paciente_id INTEGER REFERENCES pacientes(id) ON DELETE SET NULL,
  data        DATE NOT NULL,
  valor       NUMERIC(10,2) NOT NULL,
  forma       TEXT,
  descricao   TEXT,
  criado_por  TEXT,
  criado_em   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_rec_data ON recebimentos (data);
CREATE INDEX IF NOT EXISTS idx_rec_paciente ON recebimentos (paciente_id);

-- Catalogo unico de procedimentos: preco, sessoes do pacote e intervalo de retorno.
CREATE TABLE IF NOT EXISTS procedimentos (
  id            SERIAL PRIMARY KEY,
  nome          TEXT NOT NULL UNIQUE,
  preco         NUMERIC(10,2),
  sessoes       INTEGER NOT NULL DEFAULT 1,
  retorno_dias  INTEGER,
  ativo         BOOLEAN NOT NULL DEFAULT true,
  atualizado_em TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Ponto de partida. So a toxina tem intervalo definido (4 a 5 meses, da analise);
-- os outros ficam sem retorno ate a clinica informar.
INSERT INTO procedimentos (nome, retorno_dias) VALUES
  ('Toxina botulínica', 135),
  ('Preenchimento', NULL),
  ('Bioestimulador de colágeno', NULL),
  ('Full face', NULL)
ON CONFLICT (nome) DO NOTHING;

-- ---------------------------------------------------------------------------
-- CRM comercial (04/12/2026): regua de follow-up do lead antes da consulta,
-- historico de contatos e entrada automatica de leads pelo Tintim.
-- ---------------------------------------------------------------------------

ALTER TABLE pacientes ADD COLUMN IF NOT EXISTS crm_status       TEXT;
-- Venda registrada ao marcar o lead como Realizado (quantos ml de produto).
ALTER TABLE pacientes ADD COLUMN IF NOT EXISTS venda_ml         NUMERIC(6,1);
ALTER TABLE pacientes ADD COLUMN IF NOT EXISTS fu_feitos        INTEGER NOT NULL DEFAULT 0;
ALTER TABLE pacientes ADD COLUMN IF NOT EXISTS proximo_contato  DATE;
ALTER TABLE pacientes ADD COLUMN IF NOT EXISTS ultimo_contato   DATE;
ALTER TABLE pacientes ADD COLUMN IF NOT EXISTS ultimo_resultado TEXT;
ALTER TABLE pacientes ADD COLUMN IF NOT EXISTS motivo_perda     TEXT;
ALTER TABLE pacientes ADD COLUMN IF NOT EXISTS tintim_ref       TEXT;
CREATE INDEX IF NOT EXISTS idx_pac_crm      ON pacientes (crm_status);
CREATE INDEX IF NOT EXISTS idx_pac_proximo  ON pacientes (proximo_contato);
CREATE INDEX IF NOT EXISTS idx_pac_telefone ON pacientes (telefone);

-- Quem ja tinha consulta marcada entra como agendada; o resto, como novo para hoje.
UPDATE pacientes SET crm_status = 'agendada' WHERE crm_status IS NULL AND data_consulta IS NOT NULL;
UPDATE pacientes SET crm_status = 'novo', proximo_contato = COALESCE(proximo_contato, data_contato)
 WHERE crm_status IS NULL;

CREATE TABLE IF NOT EXISTS historico (
  id          SERIAL PRIMARY KEY,
  paciente_id INTEGER NOT NULL REFERENCES pacientes(id) ON DELETE CASCADE,
  data        DATE NOT NULL,
  texto       TEXT NOT NULL,
  autor       TEXT,
  criado_em   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_hist_paciente ON historico (paciente_id);

-- Cada chamada do Tintim fica guardada (sem nada alem do que ele mandou) para
-- conferir o formato e reprocessar se o leitor errar algum campo.
CREATE TABLE IF NOT EXISTS tintim_eventos (
  id          SERIAL PRIMARY KEY,
  recebido_em TIMESTAMPTZ NOT NULL DEFAULT now(),
  corpo       JSONB,
  paciente_id INTEGER,
  resultado   TEXT
);

-- ---------------------------------------------------------------------------
-- Agenda de atendimentos (08/12/2026): a agenda do Clinicorp como ela e, com a
-- cor de cada horario. Separada de pacientes para nao entrar no funil do
-- trafego. Valor, origem e compareceu ficam em branco ate alguem preencher.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS atendimentos (
  id            SERIAL PRIMARY KEY,
  data          DATE NOT NULL,
  paciente      TEXT NOT NULL,
  cor           TEXT,
  cor_hex       TEXT,
  o_que_fez     TEXT NOT NULL,
  tipo          TEXT NOT NULL DEFAULT 'Paciente',
  observacao    TEXT,
  valor         NUMERIC(10,2),
  origem        TEXT,
  compareceu    BOOLEAN,
  criado_por    TEXT,
  criado_em     TIMESTAMPTZ NOT NULL DEFAULT now(),
  atualizado_em TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (data, paciente, o_que_fez)
);
CREATE INDEX IF NOT EXISTS idx_atend_data ON atendimentos (data);
ALTER TABLE atendimentos ADD COLUMN IF NOT EXISTS hora     TIME;
ALTER TABLE atendimentos ADD COLUMN IF NOT EXISTS hora_fim TIME;
