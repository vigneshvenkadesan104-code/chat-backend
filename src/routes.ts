import { Router } from "express";
import { z } from "zod";
import * as chats from "./chatService";
import * as messages from "./messageService";
import { asyncHandler, parse } from "./errors";

const id = z.string().uuid();
const messageId = z.string().min(1).max(128);
const text = z.string().trim().min(1).max(4000);

export const router = Router();

/* ---- Users (helper endpoint so the API can be exercised end-to-end) ---- */
router.post("/users", asyncHandler(async (req, res) => {
  const { name } = parse(z.object({ name: z.string().trim().min(1).max(100) }), req.body);
  res.status(201).json(await chats.createUser(name));
}));

/* ---- 1. Create or get chat ---- */
router.post("/chat/create", asyncHandler(async (req, res) => {
  const { userAId, userBId } = parse(z.object({ userAId: id, userBId: id }), req.body);
  res.json({ chatId: await chats.createOrGetDirectChat(userAId, userBId) });
}));

/* ---- 2. Send message ---- */
router.post("/chat/:chatId/message/send", asyncHandler(async (req, res) => {
  const { chatId } = parse(z.object({ chatId: id }), req.params);
  const { senderId, text: body } = parse(z.object({ senderId: id, text }), req.body);
  await chats.assertMember(chatId, senderId);
  res.status(201).json(await messages.sendMessage(chatId, senderId, body));
}));

/* ---- 3. Get messages ---- */
router.get("/chat/:chatId/messages", asyncHandler(async (req, res) => {
  const { chatId } = parse(z.object({ chatId: id }), req.params);
  const { limit, before } = parse(
    z.object({ limit: z.coerce.number().int().min(1).max(200).default(50), before: messageId.optional() }),
    req.query
  );
  await chats.assertChatExists(chatId);
  res.json({ messages: await messages.getMessages(chatId, limit, before) });
}));

/* ---- 4. Mark message read ---- */
router.post("/chat/:chatId/message/:messageId/read", asyncHandler(async (req, res) => {
  const p = parse(z.object({ chatId: id, messageId }), req.params);
  const { userId } = parse(z.object({ userId: id }), req.body);
  await chats.assertMember(p.chatId, userId);
  res.json(await messages.markRead(p.chatId, p.messageId, userId));
}));

router.get("/chat/:chatId/message/:messageId/receipts", asyncHandler(async (req, res) => {
  const p = parse(z.object({ chatId: id, messageId }), req.params);
  await chats.assertChatExists(p.chatId);
  res.json({ receipts: await messages.getReceipts(p.chatId, p.messageId) });
}));

/* ---- 5. Update last seen message ---- */
router.post("/chat/:chatId/lastseen", asyncHandler(async (req, res) => {
  const { chatId } = parse(z.object({ chatId: id }), req.params);
  const body = parse(z.object({ userId: id, messageId }), req.body);
  await chats.assertMember(chatId, body.userId);
  res.json(await messages.updateLastSeen(chatId, body.userId, body.messageId));
}));

router.get("/chat/:chatId/lastseen/:userId", asyncHandler(async (req, res) => {
  const p = parse(z.object({ chatId: id, userId: id }), req.params);
  await chats.assertMember(p.chatId, p.userId);
  res.json({ lastSeen: await messages.getLastSeen(p.chatId, p.userId) });
}));

/* ---- 6. List user chats ---- */
router.get("/user/:userId/chats", asyncHandler(async (req, res) => {
  const { userId } = parse(z.object({ userId: id }), req.params);
  res.json({ chats: await chats.listUserChats(userId) });
}));

/* ---- Bonus: group chats ---- */
router.post("/chat/group", asyncHandler(async (req, res) => {
  const b = parse(
    z.object({ creatorId: id, name: z.string().trim().min(1).max(100), memberIds: z.array(id).max(255).default([]) }),
    req.body
  );
  res.status(201).json({ chatId: await chats.createGroupChat(b.creatorId, b.name, b.memberIds) });
}));

router.post("/chat/:chatId/members", asyncHandler(async (req, res) => {
  const { chatId } = parse(z.object({ chatId: id }), req.params);
  const b = parse(z.object({ requesterId: id, userId: id }), req.body);
  await chats.addGroupMember(chatId, b.requesterId, b.userId);
  res.status(204).end();
}));

router.delete("/chat/:chatId/members/:userId", asyncHandler(async (req, res) => {
  const p = parse(z.object({ chatId: id, userId: id }), req.params);
  const { requesterId } = parse(z.object({ requesterId: id }), req.body);
  await chats.removeGroupMember(p.chatId, requesterId, p.userId);
  res.status(204).end();
}));

/* ---- Bonus: edit / delete message ---- */
router.patch("/chat/:chatId/message/:messageId", asyncHandler(async (req, res) => {
  const p = parse(z.object({ chatId: id, messageId }), req.params);
  const b = parse(z.object({ senderId: id, text }), req.body);
  await chats.assertMember(p.chatId, b.senderId);
  res.json(await messages.editMessage(p.chatId, p.messageId, b.senderId, b.text));
}));

router.delete("/chat/:chatId/message/:messageId", asyncHandler(async (req, res) => {
  const p = parse(z.object({ chatId: id, messageId }), req.params);
  const { senderId } = parse(z.object({ senderId: id }), req.body);
  await chats.assertMember(p.chatId, senderId);
  await messages.deleteMessage(p.chatId, p.messageId, senderId);
  res.status(204).end();
}));
