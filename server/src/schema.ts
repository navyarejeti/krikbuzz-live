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
`;
