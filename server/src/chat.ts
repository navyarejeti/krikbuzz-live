import { EventEmitter } from 'node:events';
import { pool } from './db';

export interface ChatMessage {
  id: number;
  matchId: string;
  userId: number;
  name: string;
  text: string;
  createdAt: string;
}

type ChatRow = Omit<ChatMessage, 'id' | 'createdAt'> & { id: string; createdAt: Date };
const columns = 'm.id, m.match_id AS "matchId", m.user_id AS "userId", u.name, m.text, m.created_at AS "createdAt"';
const chatEvents = new EventEmitter();

export function onChatPosted(listener: (message: ChatMessage) => void) {
  chatEvents.on('message', listener);
  return () => chatEvents.off('message', listener);
}

function asChatMessage(row: ChatRow): ChatMessage {
  return { ...row, id: Number(row.id), createdAt: row.createdAt.toISOString() };
}

export async function allowChatAttempt(userId: number) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    // One attempt at a time per user, even across processes. No lock during the AI call.
    const { rowCount } = await client.query('SELECT 1 FROM users WHERE id = $1 FOR NO KEY UPDATE', [userId]);
    if (!rowCount) {
      await client.query('COMMIT');
      return false;
    }
    await client.query(
      "DELETE FROM chat_attempts WHERE user_id = $1 AND attempted_at <= clock_timestamp() - interval '10 seconds'", [userId],
    );
    const { rowCount: inserted } = await client.query(
      'INSERT INTO chat_attempts (user_id) SELECT $1 WHERE (SELECT COUNT(*) FROM chat_attempts WHERE user_id = $1) < 5', [userId],
    );
    await client.query('COMMIT');
    return Boolean(inserted);
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

export async function saveChat(matchId: string, userId: number, text: string) {
  const { rows: [row] } = await pool.query<ChatRow>(
    `WITH m AS (INSERT INTO chat_messages (match_id, user_id, text) VALUES ($1, $2, $3) RETURNING *)
     SELECT ${columns} FROM m JOIN users u ON u.id = m.user_id`, [matchId, userId, text],
  );
  const message = asChatMessage(row);
  chatEvents.emit('message', message);
  return message;
}

export async function listChat(matchId: string) {
  const { rows } = await pool.query<ChatRow>(
    `SELECT ${columns} FROM chat_messages m JOIN users u ON u.id = m.user_id
     WHERE m.match_id = $1 ORDER BY m.id DESC LIMIT 50`, [matchId],
  );
  return rows.reverse().map(asChatMessage);
}
