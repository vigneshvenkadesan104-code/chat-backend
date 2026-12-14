import { DocumentSnapshot, FieldValue, Timestamp } from "firebase-admin/firestore";
import { HttpError } from "./errors";
import { firestore, lastSeenCol, messagesCol, receiptsCol } from "./firestore";

export interface Message {
  id: string;
  chatId: string;
  senderId: string;
  text: string | null; // null once deleted
  createdAt: string | null;
  editedAt: string | null;
  deleted: boolean;
}

const iso = (ts: unknown): string | null => (ts instanceof Timestamp ? ts.toDate().toISOString() : null);

function toMessage(chatId: string, doc: DocumentSnapshot): Message {
  const d = doc.data() ?? {};
  const deleted = Boolean(d.deleted);
  return {
    id: doc.id,
    chatId,
    senderId: String(d.senderId),
    text: deleted ? null : String(d.text),
    createdAt: iso(d.createdAt),
    editedAt: iso(d.editedAt),
    deleted,
  };
}

async function getMessageOrThrow(chatId: string, messageId: string): Promise<DocumentSnapshot> {
  const snap = await messagesCol(chatId).doc(messageId).get();
  if (!snap.exists) throw new HttpError(404, "Message not found");
  return snap;
}

function compareTs(a: Timestamp, b: Timestamp): number {
  return a.seconds - b.seconds || a.nanoseconds - b.nanoseconds;
}

export async function sendMessage(chatId: string, senderId: string, text: string): Promise<Message> {
  const ref = messagesCol(chatId).doc();
  await ref.set({
    senderId,
    text,
    createdAt: FieldValue.serverTimestamp(), // server-side timestamp => consistent ordering
    editedAt: null,
    deleted: false,
  });
  return toMessage(chatId, await ref.get());
}

/** Returns the latest `limit` messages in ascending (oldest -> newest) order. */
export async function getMessages(chatId: string, limit: number, beforeMessageId?: string): Promise<Message[]> {
  let query = messagesCol(chatId).orderBy("createdAt", "desc").limit(limit);
  if (beforeMessageId) {
    const cursor = await getMessageOrThrow(chatId, beforeMessageId);
    query = query.startAfter(cursor);
  }
  const snap = await query.get();
  return snap.docs.map((d) => toMessage(chatId, d)).reverse();
}

export async function editMessage(chatId: string, messageId: string, senderId: string, text: string): Promise<Message> {
  const snap = await getMessageOrThrow(chatId, messageId);
  if (snap.get("senderId") !== senderId) throw new HttpError(403, "Only the sender can edit this message");
  if (snap.get("deleted")) throw new HttpError(409, "Message was deleted");
  await snap.ref.update({ text, editedAt: FieldValue.serverTimestamp() });
  return toMessage(chatId, await snap.ref.get());
}

/** Soft delete: keeps ordering and receipts intact, clears the content. */
export async function deleteMessage(chatId: string, messageId: string, senderId: string): Promise<void> {
  const snap = await getMessageOrThrow(chatId, messageId);
  if (snap.get("senderId") !== senderId) throw new HttpError(403, "Only the sender can delete this message");
  await snap.ref.update({ deleted: true, text: FieldValue.delete(), editedAt: FieldValue.serverTimestamp() });
}

/** Idempotent: the first read wins and later calls leave readAt untouched. */
export async function markRead(chatId: string, messageId: string, userId: string): Promise<{ readAt: string | null }> {
  const msg = await getMessageOrThrow(chatId, messageId);
  if (msg.get("senderId") === userId) throw new HttpError(400, "Cannot mark your own message as read");

  const ref = receiptsCol(chatId, messageId).doc(userId);
  try {
    await ref.create({ userId, readAt: FieldValue.serverTimestamp() });
  } catch (err) {
    if ((err as { code?: number }).code !== 6) throw err; // 6 = ALREADY_EXISTS
  }
  return { readAt: iso((await ref.get()).get("readAt")) };
}

export async function getReceipts(chatId: string, messageId: string): Promise<{ userId: string; readAt: string | null }[]> {
  await getMessageOrThrow(chatId, messageId);
  const snap = await receiptsCol(chatId, messageId).get();
  return snap.docs.map((d) => ({ userId: d.id, readAt: iso(d.get("readAt")) }));
}

/** Moves the user's last-seen pointer forward only; older messages are ignored. */
export async function updateLastSeen(
  chatId: string,
  userId: string,
  messageId: string
): Promise<{ messageId: string; updated: boolean }> {
  const msgSnap = await getMessageOrThrow(chatId, messageId);
  const newTs = msgSnap.get("createdAt") as Timestamp;
  const ref = lastSeenCol(chatId).doc(userId);

  return firestore.runTransaction(async (tx) => {
    const current = await tx.get(ref);
    if (current.exists) {
      const prev = await tx.get(messagesCol(chatId).doc(String(current.get("messageId"))));
      if (prev.exists && compareTs(prev.get("createdAt") as Timestamp, newTs) >= 0) {
        return { messageId: String(current.get("messageId")), updated: false };
      }
    }
    tx.set(ref, { userId, messageId, updatedAt: FieldValue.serverTimestamp() });
    return { messageId, updated: true };
  });
}

export async function getLastSeen(chatId: string, userId: string): Promise<{ messageId: string; updatedAt: string | null } | null> {
  const snap = await lastSeenCol(chatId).doc(userId).get();
  if (!snap.exists) return null;
  return { messageId: String(snap.get("messageId")), updatedAt: iso(snap.get("updatedAt")) };
}
