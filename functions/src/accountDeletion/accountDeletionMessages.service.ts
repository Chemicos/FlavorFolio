import { FieldPath, FieldValue, Timestamp, getFirestore, type DocumentReference } from "firebase-admin/firestore"
import { assertCleanupJob, createBudget, isValidId } from "./accountDeletionShared.service"

const DELETED_MESSAGE = "This message is no longer available."
const DELETED_USER = "Deleted user"

export type CleanupPage = { done: boolean; nextCursor: string | null }

function isConversationPath(path: string): boolean {
  return /^conversations\/[a-zA-Z0-9_-]{1,257}$/.test(path)
}

function isMessagePath(path: string): boolean {
  return /^conversations\/[a-zA-Z0-9_-]{1,257}\/messages\/[a-zA-Z0-9_-]{1,128}$/.test(path)
}

async function redactMessage(reference: DocumentReference, userId: string) {
  if (!isMessagePath(reference.path)) throw new Error("Invalid message reference.")
  const db = getFirestore()
  const conversationRef = reference.parent.parent!

  await db.runTransaction(async (transaction) => {
    const [message, conversation] = await Promise.all([
      transaction.get(reference),
      transaction.get(conversationRef),
    ])
    if (!message.exists || message.data()?.senderId !== userId) return

    const data = message.data()!
    if (!(data.createdAt instanceof Timestamp) || !isValidId(data.receiverId)) {
      throw new Error(`Invalid message metadata: ${reference.path}`)
    }

    transaction.set(reference, {
      messageId: reference.id,
      conversationId: conversationRef.id,
      senderId: userId,
      receiverId: data.receiverId,
      createdAt: data.createdAt,
      type: "text",
      text: DELETED_MESSAGE,
      isDeleted: true,
      deletionReason: "account_deleted",
    })

    const last = conversation.data()?.lastMessage
    if (conversation.exists && last?.senderId === userId &&
        last.createdAt instanceof Timestamp && last.createdAt.isEqual(data.createdAt)) {
      transaction.update(conversationRef, {
        lastMessage: {
          text: DELETED_MESSAGE,
          type: "text",
          senderId: userId,
          createdAt: data.createdAt,
          deletionReason: "account_deleted",
        },
      })
    }
  })
}

export async function cleanupAccountMessages(
  userId: string,
  cursor: string | null = null,
  maxItems = 100
): Promise<CleanupPage> {
  await assertCleanupJob(userId)
  createBudget(maxItems)
  const db = getFirestore()
  let query = db.collectionGroup("messages").where("senderId", "==", userId)
    .orderBy(FieldPath.documentId()).limit(maxItems)

  if (cursor) {
    if (!isMessagePath(cursor)) throw new Error("Invalid message cursor.")
    query = query.startAfter(db.doc(cursor))
  }

  const snapshot = await query.get()
  for (const document of snapshot.docs) await redactMessage(document.ref, userId)

  return {
    done: snapshot.size < maxItems,
    nextCursor: snapshot.size < maxItems ? null : snapshot.docs[snapshot.size - 1].ref.path,
  }
}

async function redactConversation(reference: DocumentReference, userId: string) {
  const db = getFirestore()
  await db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(reference)
    if (!snapshot.exists) return
    const data = snapshot.data()!
    if (!Array.isArray(data.participantIds) || !data.participantIds.includes(userId)) return

    const last = data.lastMessage
    const fields: Record<string, unknown> = {
      deletedParticipantIds: FieldValue.arrayUnion(userId),
    }
    if (last?.senderId === userId) {
      if (!(last.createdAt instanceof Timestamp)) throw new Error("Invalid conversation preview timestamp.")
      fields.lastMessage = {
        senderId: userId,
        type: "text",
        text: DELETED_MESSAGE,
        createdAt: last.createdAt,
        deletionReason: "account_deleted",
      }
    }

    transaction.update(reference, fields)
    transaction.update(reference,
      new FieldPath("participants", userId), { userId, username: DELETED_USER, profileImage: "", isDeleted: true },
      new FieldPath("unreadCount", userId), FieldValue.delete(),
      new FieldPath("lastReadAt", userId), FieldValue.delete()
    )
  })
}

export async function cleanupAccountConversations(
  userId: string,
  cursor: string | null = null,
  maxItems = 100
): Promise<CleanupPage> {
  await assertCleanupJob(userId)
  createBudget(maxItems)
  const db = getFirestore()
  let query = db.collection("conversations").where("participantIds", "array-contains", userId)
    .orderBy(FieldPath.documentId()).limit(maxItems)

  if (cursor) {
    if (!isConversationPath(cursor)) throw new Error("Invalid conversation cursor.")
    query = query.startAfter(db.doc(cursor))
  }

  const snapshot = await query.get()
  for (const document of snapshot.docs) await redactConversation(document.ref, userId)

  return {
    done: snapshot.size < maxItems,
    nextCursor: snapshot.size < maxItems ? null : snapshot.docs[snapshot.size - 1].ref.path,
  }
}
