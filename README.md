# Chat Backend (Node.js + TypeScript, PostgreSQL, Firestore)

Users, chats and membership live in PostgreSQL. Messages, read receipts and last-seen pointers live in Firestore.

## Run
```bash
cp .env.example .env          # fill DATABASE_URL + Firebase settings
npm install
npm run db:init               # applies schema.sql
npm run dev                   # http://localhost:3000
```
Firestore: use a service-account key (`GOOGLE_APPLICATION_CREDENTIALS`) or the emulator
(`firebase emulators:start --only firestore`, then set `FIRESTORE_EMULATOR_HOST=127.0.0.1:8080`).
No composite indexes are needed: queries only order by `createdAt`.

## Data model
**PostgreSQL**: `users`, `chats` (`type` direct|group, `direct_key` UNIQUE), `chat_members`.
**Firestore**
```
chats/{chatId}/messages/{messageId}                   senderId, text, createdAt, editedAt, deleted
chats/{chatId}/messages/{messageId}/receipts/{userId} userId, readAt
chats/{chatId}/lastSeen/{userId}                      userId, messageId, updatedAt
```

## Design notes
- **One 1:1 chat per pair**: `direct_key = sorted(userA:userB)` with a UNIQUE constraint and `ON CONFLICT DO NOTHING`, so concurrent calls can't create duplicates; the endpoint is idempotent.
- **Ordering**: `createdAt` is a Firestore *server* timestamp (no client clock skew). `GET messages` returns the latest `limit` messages oldest to newest; pass `before=<messageId>` to page backwards.
- **Read receipts**: idempotent (first read time is kept). Senders can't mark their own messages read.
- **Last seen**: only moves forward; an older messageId is ignored (`updated: false`).
- **Membership** is enforced via PostgreSQL on every write endpoint. Authentication is out of scope; IDs come from the request as the spec states. In production, derive the user from a verified token.
- Delete is a soft delete (keeps ordering and receipts intact).

## Endpoints
| Method | Path | Body / Query |
|---|---|---|
| POST | `/users` (helper) | `{name}` |
| POST | `/chat/create` | `{userAId, userBId}` -> `{chatId}` |
| POST | `/chat/:chatId/message/send` | `{senderId, text}` |
| GET | `/chat/:chatId/messages?limit=50&before=` | |
| POST | `/chat/:chatId/message/:messageId/read` | `{userId}` |
| GET | `/chat/:chatId/message/:messageId/receipts` | |
| POST | `/chat/:chatId/lastseen` | `{userId, messageId}` |
| GET | `/chat/:chatId/lastseen/:userId` | |
| GET | `/user/:userId/chats` | |
| POST | `/chat/group` (bonus) | `{creatorId, name, memberIds[]}` |
| POST | `/chat/:chatId/members` (bonus) | `{requesterId, userId}` |
| DELETE | `/chat/:chatId/members/:userId` (bonus) | `{requesterId}` |
| PATCH | `/chat/:chatId/message/:messageId` (bonus) | `{senderId, text}` |
| DELETE | `/chat/:chatId/message/:messageId` (bonus) | `{senderId}` |

## Quick test
```bash
A=$(curl -s -XPOST localhost:3000/users -H 'content-type: application/json' -d '{"name":"Asha"}' | jq -r .id)
B=$(curl -s -XPOST localhost:3000/users -H 'content-type: application/json' -d '{"name":"Ravi"}' | jq -r .id)
C=$(curl -s -XPOST localhost:3000/chat/create -H 'content-type: application/json' -d "{\"userAId\":\"$A\",\"userBId\":\"$B\"}" | jq -r .chatId)
curl -XPOST localhost:3000/chat/$C/message/send -H 'content-type: application/json' -d "{\"senderId\":\"$A\",\"text\":\"Hi!\"}"
curl "localhost:3000/chat/$C/messages?limit=50"
```
