-- Migración inicial - WATAQUIZ (Supabase / PostgreSQL)
-- Desactivar RLS para el MVP: el servidor (service role) es el único que escribe.
-- El frontend solo lee/escanea vía Socket.IO al servidor.

CREATE TABLE IF NOT EXISTS users_session (
  id            TEXT PRIMARY KEY,
  nickname      TEXT NOT NULL,
  avatar_id     TEXT NOT NULL,
  socket_id     TEXT,
  room_id       TEXT,
  connected     BOOLEAN NOT NULL DEFAULT true,
  score         INTEGER NOT NULL DEFAULT 0,
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS rooms (
  id            TEXT PRIMARY KEY,
  code          TEXT NOT NULL UNIQUE,
  host_id       TEXT NOT NULL,
  is_private    BOOLEAN NOT NULL DEFAULT false,
  max_players   INTEGER NOT NULL DEFAULT 10,
  config_json   JSONB NOT NULL DEFAULT '{}',
  status        TEXT NOT NULL DEFAULT 'lobby',
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS room_players (
  room_id       TEXT NOT NULL,
  session_id    TEXT NOT NULL,
  joined_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  is_host       BOOLEAN NOT NULL DEFAULT false,
  PRIMARY KEY (room_id, session_id)
);

CREATE TABLE IF NOT EXISTS game_state (
  room_id         TEXT PRIMARY KEY,
  current_minigame TEXT NOT NULL,
  current_round   INTEGER NOT NULL DEFAULT 1,
  phase           TEXT NOT NULL DEFAULT 'lobby',
  turn_order      JSONB NOT NULL DEFAULT '[]',
  timer_ends_at   TIMESTAMPTZ,
  payload_json    JSONB NOT NULL DEFAULT '{}',
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS scores (
  room_id   TEXT NOT NULL,
  session_id TEXT NOT NULL,
  minigame  TEXT NOT NULL,
  points    INTEGER NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (room_id, session_id, minigame)
);

CREATE TABLE IF NOT EXISTS questions (
  id            TEXT PRIMARY KEY,
  tematica      TEXT NOT NULL,
  subtematica   TEXT NOT NULL,
  tipo          TEXT NOT NULL,
  enunciado     TEXT NOT NULL,
  opciones_json JSONB NOT NULL,
  correcta      TEXT NOT NULL,
  media_url     TEXT,
  media_type    TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS assets (
  id            TEXT PRIMARY KEY,
  tipo          TEXT NOT NULL,
  tematica      TEXT NOT NULL,
  subtematica   TEXT NOT NULL,
  url           TEXT NOT NULL,
  formato       TEXT NOT NULL,
  estado        TEXT NOT NULL DEFAULT 'pendiente',
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Índices útiles
CREATE INDEX IF NOT EXISTS idx_rooms_code ON rooms(code);
CREATE INDEX IF NOT EXISTS idx_room_players_room ON room_players(room_id);
CREATE INDEX IF NOT EXISTS idx_scores_room ON scores(room_id);
CREATE INDEX IF NOT EXISTS idx_questions_tema ON questions(tematica, subtematica, tipo);
CREATE INDEX IF NOT EXISTS idx_assets_estado ON assets(estado);

-- Nota: RLS desactivado por defecto en tablas nuevas; el servidor usa service role.
-- Si activás RLS, agregá políticas que permitan lectura pública de questions/assets.
