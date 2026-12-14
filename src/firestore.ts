import { applicationDefault, getApps, initializeApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import { config } from "./config";

if (getApps().length === 0) {
  const usingEmulator = Boolean(process.env.FIRESTORE_EMULATOR_HOST);
  initializeApp({
    projectId: config.FIREBASE_PROJECT_ID,
    ...(usingEmulator ? {} : { credential: applicationDefault() }),
  });
}

export const firestore = getFirestore();

/*
 * Firestore layout
 *   chats/{chatId}/messages/{messageId}            { senderId, text, createdAt, editedAt, deleted }
 *   chats/{chatId}/messages/{messageId}/receipts/{userId}   { userId, readAt }
 *   chats/{chatId}/lastSeen/{userId}               { userId, messageId, updatedAt }
 */
export const messagesCol = (chatId: string) =>
  firestore.collection("chats").doc(chatId).collection("messages");

export const receiptsCol = (chatId: string, messageId: string) =>
  messagesCol(chatId).doc(messageId).collection("receipts");

export const lastSeenCol = (chatId: string) =>
  firestore.collection("chats").doc(chatId).collection("lastSeen");
