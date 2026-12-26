import type { Db, Row } from "./db.ts";
import type { ChatMessage, User } from "../shared/types.ts";

const SELECT = "SELECT c.*, u.name FROM chat c JOIN users u ON u.id = c.user_id";
const toMessage = (r: Row, name: string = r.name): ChatMessage =>
  ({ id: Number(r.id), matchId: r.match_id, userId: r.user_id, name, text: r.text, ts: new Date(r.created_at).toISOString() });

export class Chat {
  private readonly db: Db;
  constructor(db: Db) { this.db = db; }

  async recent(matchId: string): Promise<ChatMessage[]> {
    const rows = await this.db.query(`${SELECT} WHERE c.match_id = $1 ORDER BY c.id DESC LIMIT 50`, [matchId]);
    return rows.reverse().map((r) => toMessage(r));
  }

  /** Messages stored after `id`, for an instance that may not have been told about them. */
  async after(matchId: string, id: number): Promise<ChatMessage[]> {
    const rows = await this.db.query(`${SELECT} WHERE c.match_id = $1 AND c.id > $2 ORDER BY c.id LIMIT 100`, [matchId, id]);
    return rows.map((r) => toMessage(r));
  }

  async lastId(matchId: string): Promise<number> {
    const [r] = await this.db.query("SELECT max(id) AS id FROM chat WHERE match_id = $1", [matchId]);
    return Number(r?.id ?? 0);
  }

  async post(matchId: string, user: User, text: string): Promise<ChatMessage> {
    const [row] = await this.db.query("INSERT INTO chat (match_id, user_id, text) VALUES ($1,$2,$3) RETURNING *", [matchId, user.id, text]);
    return toMessage(row!, user.name);
  }
}
