import { createHash } from "node:crypto"
import { FieldValue, getFirestore } from "firebase-admin/firestore"
import { logger } from "firebase-functions"
import { HttpsError, onCall } from "firebase-functions/v2/https"
import {
  executeDailyActions,
  RateLimitError,
} from "../services/rateLimiter.service"
import { requireVerifiedUser } from "../utils/requireVerifiedUser"

const REGION = "europe-west1"
const MAX_MESSAGE_LENGTH = 2000

function requireId(
  value: unknown,
  field: string,
  minLength = 1,
  maxLength = 128
): string {
  if (
    typeof value !== "string" ||
    value.length < minLength ||
    value.length > maxLength ||
    !/^[a-zA-Z0-9_-]+$/.test(value)
  ) {
    throw new HttpsError(
      "invalid-argument",
      `Invalid ${field}.`
    )
  }

  return value
}

export const sendMessage = onCall(
  {
    region: REGION,
    enforceAppCheck: false,
  },
  async (request) => {
    try {
      const senderId = requireVerifiedUser(request)

      const receiverId = requireId(
        request.data?.receiverId,
        "receiverId"
      )

      const conversationId = requireId(
        request.data?.conversationId,
        "conversationId",
        1,
        257
      )

      const requestId = requireId(
        request.data?.requestId,
        "requestId",
        8
      )

      if (typeof request.data?.text !== "string") {
        throw new HttpsError(
          "invalid-argument",
          "Invalid message."
        )
      }

      const text = request.data.text.trim()

      if (!text || text.length > MAX_MESSAGE_LENGTH) {
        throw new HttpsError(
          "invalid-argument",
          `Message must contain between 1 and ${MAX_MESSAGE_LENGTH} characters.`
        )
      }

      if (senderId === receiverId) {
        throw new HttpsError(
          "invalid-argument",
          "You cannot message yourself."
        )
      }

      const expectedConversationId = [
        senderId,
        receiverId,
      ].sort().join("_")

      if (conversationId !== expectedConversationId) {
        throw new HttpsError(
          "permission-denied",
          "Invalid conversation."
        )
      }

      const textHash = createHash("sha256")
        .update(text)
        .digest("hex")

      const db = getFirestore()

      const senderRef = db.collection("users").doc(senderId)
      const receiverRef = db.collection("users").doc(receiverId)

      const conversationRef = db
        .collection("conversations")
        .doc(conversationId)

      const messageRef = conversationRef
        .collection("messages")
        .doc(requestId)

      const operationRef = db
        .collection("messageSendOperations")
        .doc(requestId)

      const senderFollowingRef = senderRef
        .collection("following")
        .doc(receiverId)

      const receiverFollowingRef = receiverRef
        .collection("following")
        .doc(senderId)

      const senderBlockedRef = senderRef
        .collection("blockedUsers")
        .doc(receiverId)

      const receiverBlockedRef = receiverRef
        .collection("blockedUsers")
        .doc(senderId)

      return await executeDailyActions({
        userId: senderId,
        actions: ["message"],
        requestId,

        readCompleted: async (transaction) => {
          const snapshot = await transaction.get(operationRef)

          if (!snapshot.exists) {
            return null
          }

          const operation = snapshot.data()!

          if (
            operation.senderId !== senderId ||
            operation.receiverId !== receiverId ||
            operation.conversationId !== conversationId ||
            operation.textHash !== textHash ||
            operation.type !== "text"
          ) {
            throw new HttpsError(
              "invalid-argument",
              "Request ID belongs to another operation."
            )
          }

          return {
            conversationId,
            messageId: operation.messageId as string,
            alreadyCompleted: true,
          }
        },

        perform: async (transaction, day) => {
          const [
            senderSnap,
            receiverSnap,
            conversationSnap,
            senderFollowingSnap,
            receiverFollowingSnap,
            senderBlockedSnap,
            receiverBlockedSnap,
            messageSnap,
          ] = await Promise.all([
            transaction.get(senderRef),
            transaction.get(receiverRef),
            transaction.get(conversationRef),
            transaction.get(senderFollowingRef),
            transaction.get(receiverFollowingRef),
            transaction.get(senderBlockedRef),
            transaction.get(receiverBlockedRef),
            transaction.get(messageRef),
          ])

          if (!senderSnap.exists || !receiverSnap.exists) {
            throw new HttpsError(
              "failed-precondition",
              "User profile not found."
            )
          }

          if (!conversationSnap.exists) {
            throw new HttpsError(
              "not-found",
              "Conversation not found."
            )
          }

          if (
            !senderFollowingSnap.exists ||
            !receiverFollowingSnap.exists ||
            senderBlockedSnap.exists ||
            receiverBlockedSnap.exists
          ) {
            throw new HttpsError(
              "permission-denied",
              "You cannot message this user."
            )
          }

          const conversation = conversationSnap.data()!
          const participantIds = conversation.participantIds

          if (
            conversation.type !== "direct" ||
            !Array.isArray(participantIds) ||
            participantIds.length !== 2 ||
            !participantIds.includes(senderId) ||
            !participantIds.includes(receiverId)
          ) {
            throw new HttpsError(
              "permission-denied",
              "Invalid conversation."
            )
          }

          if (messageSnap.exists) {
            throw new HttpsError(
              "already-exists",
              "Message already exists."
            )
          }

          transaction.create(messageRef, {
            messageId: requestId,
            conversationId,
            senderId,
            receiverId,
            text,
            type: "text",
            isDeleted: false,
            createdAt: FieldValue.serverTimestamp(),
          })

          transaction.update(conversationRef, {
            lastMessage: {
              text,
              senderId,
              type: "text",
              createdAt: FieldValue.serverTimestamp(),
            },
            [`unreadCount.${receiverId}`]:
              FieldValue.increment(1),
            updatedAt: FieldValue.serverTimestamp(),
          })

          transaction.create(operationRef, {
            requestId,
            senderId,
            receiverId,
            conversationId,
            messageId: requestId,
            textHash,
            type: "text",
            day,
            createdAt: FieldValue.serverTimestamp(),
          })

          return {
            conversationId,
            messageId: requestId,
            alreadyCompleted: false,
          }
        },
      })
    } catch (error) {
      if (error instanceof HttpsError) {
        throw error
      }

      if (error instanceof RateLimitError) {
        throw new HttpsError(
          error.code === "limit-exceeded"
            ? "resource-exhausted"
            : "invalid-argument",
          error.message
        )
      }

      logger.error("sendMessage failed", error)

      throw new HttpsError(
        "internal",
        "Unable to send message."
      )
    }
  }
)