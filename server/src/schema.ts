// Run on every startup. IF NOT EXISTS makes it safe to run again.
// Kept as a .ts string (not a .sql file) because tsc does not copy .sql files into dist.
export const schema = `
CREATE TABLE IF NOT EXISTS users (
  id            SERIAL PRIMARY KEY,
  email         TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  name          TEXT NOT NULL,
  role          TEXT NOT NULL DEFAULT 'fan' CHECK (role IN ('fan', 'admin')),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- One row per match. Holds the match position; the row is locked (FOR UPDATE)
-- while a ball is being played, so two writers can never take the same seq.
CREATE TABLE IF NOT EXISTS matches (
  id           TEXT PRIMARY KEY,
  title        TEXT NOT NULL,
  cycle        INT NOT NULL DEFAULT 1,
  innings      INT NOT NULL DEFAULT 1 CHECK (innings IN (1, 2)),
  striker      INT NOT NULL DEFAULT 0,
  non_striker  INT NOT NULL DEFAULT 1,
  next_bat     INT NOT NULL DEFAULT 2,
  target       INT,
  last_seq     BIGINT NOT NULL DEFAULT 0
);

-- Every delivery, in order. seq is global per match and never resets, even when the demo loops.
CREATE TABLE IF NOT EXISTS balls (
  match_id      TEXT NOT NULL REFERENCES matches(id),
  seq           BIGINT NOT NULL,
  cycle         INT NOT NULL,
  innings       INT NOT NULL,
  over          INT NOT NULL,
  ball          INT,
  legal         BOOLEAN NOT NULL,
  runs_off_bat  INT NOT NULL,
  extra_type    TEXT NOT NULL CHECK (extra_type IN ('none', 'wide', 'noball', 'bye', 'legbye')),
  extra_runs    INT NOT NULL,
  wicket        BOOLEAN NOT NULL,
  batter        TEXT NOT NULL,
  bowler        TEXT NOT NULL,
  dismissed     TEXT,
  PRIMARY KEY (match_id, seq)
);
CREATE INDEX IF NOT EXISTS balls_innings ON balls (match_id, cycle, innings);

ALTER TABLE balls ADD COLUMN IF NOT EXISTS commentary_pending BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE balls ADD COLUMN IF NOT EXISTS commentary TEXT;
ALTER TABLE balls ADD COLUMN IF NOT EXISTS commentary_source TEXT;
CREATE INDEX IF NOT EXISTS balls_pending_commentary ON balls (match_id, seq) WHERE commentary_pending;

CREATE TABLE IF NOT EXISTS commentary_templates (
  delivery_key TEXT PRIMARY KEY,
  line TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS predictions (
  match_id      TEXT NOT NULL REFERENCES matches(id),
  cycle         INT NOT NULL,
  innings       INT NOT NULL CHECK (innings IN (1, 2)),
  over          INT NOT NULL CHECK (over > 0),
  user_id       INT NOT NULL REFERENCES users(id),
  bucket        TEXT NOT NULL CHECK (bucket IN ('0-5', '6-10', '11+')),
  points        SMALLINT CHECK (points IN (0, 3, 10)),
  actual_runs   INT,
  voided        BOOLEAN NOT NULL DEFAULT false,
  PRIMARY KEY (match_id, cycle, innings, over, user_id)
);
CREATE INDEX IF NOT EXISTS predictions_by_fan ON predictions (match_id, user_id, cycle DESC, innings DESC, over DESC);

CREATE TABLE IF NOT EXISTS chat_messages (
  id            BIGSERIAL PRIMARY KEY,
  match_id      TEXT NOT NULL REFERENCES matches(id),
  user_id       INT NOT NULL REFERENCES users(id),
  text          TEXT NOT NULL CHECK (char_length(text) BETWEEN 1 AND 280),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS chat_by_match ON chat_messages (match_id, id DESC);

CREATE TABLE IF NOT EXISTS chat_attempts (
  user_id       INT NOT NULL REFERENCES users(id),
  attempted_at  TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS chat_attempts_by_fan ON chat_attempts (user_id, attempted_at);
`;
