import { PoolClient } from "pg";
import { pool } from "./db";
import { HttpError } from "./errors";

export interface ChatSummary {
  id: string;
  type: "direct" | "group";
  name: string | null;
  memberIds: string[];
  createdAt: string;
}

async function assertUsersExist(ids: string[], client: PoolClient | typeof pool = pool): Promise<void> {
  const unique = [...new Set(ids)];
  const { rows } = await client.query<{ id: string }>(
    "SELECT id FROM users WHERE id = ANY($1::uuid[])",
    [unique]
  );
  if (rows.length !== unique.length) throw new HttpError(404, "One or more users not found");
}

export async function createUser(name: string): Promise<{ id: string; name: string }> {
  const { rows } = await pool.query<{ id: string; name: string }>(
    "INSERT INTO users(name) VALUES ($1) RETURNING id, name",
    [name]
  );
  return rows[0]!;
}

/** Idempotent: always returns the same chat for a given pair, even under concurrent calls. */
export async function createOrGetDirectChat(userAId: string, userBId: string): Promise<string> {
  if (userAId === userBId) throw new HttpError(400, "Cannot create a chat with yourself");
  await assertUsersExist([userAId, userBId]);

  const directKey = [userAId, userBId].sort().join(":");
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const inserted = await client.query<{ id: string }>(
      `INSERT INTO chats(type, direct_key, created_by) VALUES ('direct', $1, $2)
       ON CONFLICT (direct_key) DO NOTHING RETURNING id`,
      [directKey, userAId]
    );
    let chatId: string;
    if (inserted.rows[0]) {
      chatId = inserted.rows[0].id;
      await client.query(
        "INSERT INTO chat_members(chat_id, user_id) SELECT $1, unnest($2::uuid[])",
        [chatId, [userAId, userBId]]
      );
    } else {
      const existing = await client.query<{ id: string }>(
        "SELECT id FROM chats WHERE direct_key = $1",
        [directKey]
      );
      chatId = existing.rows[0]!.id;
    }
    await client.query("COMMIT");
    return chatId;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

export async function chatExists(chatId: string): Promise<boolean> {
  const { rowCount } = await pool.query("SELECT 1 FROM chats WHERE id = $1", [chatId]);
  return (rowCount ?? 0) > 0;
}

export async function assertChatExists(chatId: string): Promise<void> {
  if (!(await chatExists(chatId))) throw new HttpError(404, "Chat not found");
}

export async function assertMember(chatId: string, userId: string): Promise<void> {
  await assertChatExists(chatId);
  const { rowCount } = await pool.query(
    "SELECT 1 FROM chat_members WHERE chat_id = $1 AND user_id = $2",
    [chatId, userId]
  );
  if ((rowCount ?? 0) === 0) throw new HttpError(403, "User is not a member of this chat");
}

export async function listUserChats(userId: string): Promise<ChatSummary[]> {
  await assertUsersExist([userId]);
  const { rows } = await pool.query<{
    id: string; type: "direct" | "group"; name: string | null; created_at: Date; member_ids: string[];
  }>(
    `SELECT c.id, c.type, c.name, c.created_at,
            array_agg(m2.user_id::text ORDER BY m2.joined_at) AS member_ids
       FROM chat_members me
       JOIN chats c         ON c.id = me.chat_id
       JOIN chat_members m2 ON m2.chat_id = c.id
      WHERE me.user_id = $1
      GROUP BY c.id
      ORDER BY c.created_at DESC`,
    [userId]
  );
  return rows.map((r) => ({
    id: r.id,
    type: r.type,
    name: r.name,
    memberIds: r.member_ids,
    createdAt: r.created_at.toISOString(),
  }));
}

/* ---------- Bonus: group chats ---------- */

export async function createGroupChat(creatorId: string, name: string, memberIds: string[]): Promise<string> {
  const all = [...new Set([creatorId, ...memberIds])];
  await assertUsersExist(all);

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const { rows } = await client.query<{ id: string }>(
      "INSERT INTO chats(type, name, created_by) VALUES ('group', $1, $2) RETURNING id",
      [name, creatorId]
    );
    const chatId = rows[0]!.id;
    await client.query(
      "INSERT INTO chat_members(chat_id, user_id) SELECT $1, unnest($2::uuid[])",
      [chatId, all]
    );
    await client.query("COMMIT");
    return chatId;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

async function assertGroupAdmin(chatId: string, requesterId: string): Promise<void> {
  const { rows } = await pool.query<{ type: string; created_by: string | null }>(
    "SELECT type, created_by FROM chats WHERE id = $1",
    [chatId]
  );
  const chat = rows[0];
  if (!chat) throw new HttpError(404, "Chat not found");
  if (chat.type !== "group") throw new HttpError(400, "Not a group chat");
  if (chat.created_by !== requesterId) throw new HttpError(403, "Only the group creator can manage members");
}

export async function addGroupMember(chatId: string, requesterId: string, userId: string): Promise<void> {
  await assertGroupAdmin(chatId, requesterId);
  await assertUsersExist([userId]);
  await pool.query(
    "INSERT INTO chat_members(chat_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING",
    [chatId, userId]
  );
}

export async function removeGroupMember(chatId: string, requesterId: string, userId: string): Promise<void> {
  // A member may remove themselves; otherwise only the creator may remove people.
  if (requesterId !== userId) await assertGroupAdmin(chatId, requesterId);
  else await assertMember(chatId, requesterId);
  await pool.query("DELETE FROM chat_members WHERE chat_id = $1 AND user_id = $2", [chatId, userId]);
}
