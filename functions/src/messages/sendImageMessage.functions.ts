import { createHash } from "node:crypto"
import {
  FieldValue,
  getFirestore,
  type DocumentReference,
  type Transaction,
} from "firebase-admin/firestore"
import { getStorage } from "firebase-admin/storage"
import { logger } from "firebase-functions"
import { HttpsError, onCall } from "firebase-functions/v2/https"
import {
  cancelDailyAction,
  finalizeDailyAction,
  RateLimitError,
  reserveDailyAction,
} from "../services/rateLimiter.service"
import { requireVerifiedUser } from "../utils/requireVerifiedUser"

const REGION = "europe-west1"
const BUCKET = "flavorfolio-eaecb.appspot.com"
const MAX_IMAGE_BYTES = 8 * 1024 * 1024
const MAX_MESSAGE_LENGTH = 2000

const IMAGE_TYPES = [
  "image/jpeg",
  "image/png",
  "image/webp",
]

type ImageMessageSession = {
  requestId: string
  senderId: string
  receiverId: string
  conversationId: string
  day: string
  uploadPath: string
  textHash: string
  expiresAt: number
  status: "active" | "completed" | "cancelled"
}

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

function requireRequestId(value: unknown): string {
  const requestId = requireId(value, "requestId", 36, 36)

  if (
    !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(
      requestId
    )
  ) {
    throw new HttpsError(
      "invalid-argument",
      "Invalid request ID."
    )
  }

  return requestId
}

function requireText(value: unknown): string {
  if (typeof value !== "string") {
    throw new HttpsError(
      "invalid-argument",
      "Invalid message text."
    )
  }

  const text = value.trim()

  if (text.length > MAX_MESSAGE_LENGTH) {
    throw new HttpsError(
      "invalid-argument",
      `Message cannot exceed ${MAX_MESSAGE_LENGTH} characters.`
    )
  }

  return text
}

function hashText(text: string): string {
  return createHash("sha256")
    .update(text)
    .digest("hex")
}

function getSessionRef(requestId: string) {
  return getFirestore()
    .collection("messageUploadSessions")
    .doc(requestId)
}

function getUploadPath(
  senderId: string,
  requestId: string
) {
  return `message_uploads/${senderId}/${requestId}/image`
}

function handleError(error: unknown): never {
  if (error instanceof HttpsError) {
    throw error
  }

  if (error instanceof RateLimitError) {
    if (error.code === "limit-exceeded") {
      throw new HttpsError(
        "resource-exhausted",
        "You've reached your daily messaging limit. Try again tomorrow."
      )
    }

    if (
      error.code === "reservation-expired" ||
      error.code === "reservation-not-found"
    ) {
      throw new HttpsError(
        "failed-precondition",
        error.message
      )
    }

    throw new HttpsError(
      "invalid-argument",
      error.message
    )
  }

  logger.error("Image message failed", error)

  throw new HttpsError(
    "internal",
    "Unable to process image message."
  )
}

async function validateConversation(
  senderId: string,
  receiverId: string,
  conversationId: string,
  transaction?: Transaction
) {
  const db = getFirestore()

  const senderRef = db.collection("users").doc(senderId)
  const receiverRef = db.collection("users").doc(receiverId)

  const conversationRef = db
    .collection("conversations")
    .doc(conversationId)

  const read = (reference: DocumentReference) =>
    transaction
      ? transaction.get(reference)
      : reference.get()

  const [
    senderSnap,
    receiverSnap,
    conversationSnap,
    senderFollowing,
    receiverFollowing,
    senderBlocked,
    receiverBlocked,
  ] = await Promise.all([
    read(senderRef),
    read(receiverRef),
    read(conversationRef),
    read(senderRef.collection("following").doc(receiverId)),
    read(receiverRef.collection("following").doc(senderId)),
    read(senderRef.collection("blockedUsers").doc(receiverId)),
    read(receiverRef.collection("blockedUsers").doc(senderId)),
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
    !senderFollowing.exists ||
    !receiverFollowing.exists ||
    senderBlocked.exists ||
    receiverBlocked.exists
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
}

export const beginImageMessage = onCall(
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

      const requestId = requireRequestId(
        request.data?.requestId
      )

      const text = requireText(request.data?.text ?? "")
      const textHash = hashText(text)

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

      const sessionRef = getSessionRef(requestId)
      const uploadPath = getUploadPath(senderId, requestId)

      const validateExistingSession = (
        session: ImageMessageSession
      ) => {
        if (
          session.senderId !== senderId ||
          session.receiverId !== receiverId ||
          session.conversationId !== conversationId ||
          session.requestId !== requestId ||
          session.textHash !== textHash ||
          session.uploadPath !== uploadPath
        ) {
          throw new HttpsError(
            "invalid-argument",
            "Request ID belongs to another operation."
          )
        }

        if (session.status === "completed") {
          return {
            requestId,
            uploadPath,
            expiresAt: session.expiresAt,
            status: "completed",
          }
        }

        if (
          session.status !== "active" ||
          session.expiresAt <= Date.now()
        ) {
          throw new HttpsError(
            "failed-precondition",
            "Upload session is no longer active."
          )
        }

        return {
          requestId,
          uploadPath,
          expiresAt: session.expiresAt,
          status: "active",
        }
      }

      const existingSession = await sessionRef.get()

      if (existingSession.exists) {
        return validateExistingSession(
          existingSession.data() as ImageMessageSession
        )
      }

      await validateConversation(
        senderId,
        receiverId,
        conversationId
      )

      await reserveDailyAction({
        userId: senderId,
        action: "message",
        requestId,
        reservationMinutes: 15,

        performWrites: (transaction, result) => {
          transaction.create(sessionRef, {
            requestId,
            senderId,
            receiverId,
            conversationId,
            day: result.day,
            uploadPath,
            textHash,
            expiresAt: result.expiresAt,
            status: "active",
            createdAt: FieldValue.serverTimestamp(),
          })
        },
      })

      const sessionSnapshot = await sessionRef.get()

      if (!sessionSnapshot.exists) {
        throw new HttpsError(
          "failed-precondition",
          "Upload session not found."
        )
      }

      return validateExistingSession(
        sessionSnapshot.data() as ImageMessageSession
      )
    } catch (error) {
      return handleError(error)
    }
  }
)

export const finalizeImageMessage = onCall(
  {
    region: REGION,
    enforceAppCheck: false,
  },
  async (request) => {
    try {
      const senderId = requireVerifiedUser(request)

      const requestId = requireRequestId(
        request.data?.requestId
      )

      const text = requireText(request.data?.text ?? "")
      const textHash = hashText(text)

      const db = getFirestore()
      const sessionRef = getSessionRef(requestId)
      const sessionSnapshot = await sessionRef.get()

      if (!sessionSnapshot.exists) {
        throw new HttpsError(
          "failed-precondition",
          "Upload session not found."
        )
      }

      const session =
        sessionSnapshot.data() as ImageMessageSession

      const uploadPath = getUploadPath(senderId, requestId)

      if (
        session.senderId !== senderId ||
        session.requestId !== requestId ||
        session.uploadPath !== uploadPath ||
        session.textHash !== textHash
      ) {
        throw new HttpsError(
          "permission-denied",
          "Invalid upload session."
        )
      }

      const { conversationId, receiverId, day } = session

      if (session.status === "completed") {
        return {
          conversationId,
          messageId: requestId,
          alreadyCompleted: true,
        }
      }

      if (
        session.status !== "active" ||
        session.expiresAt <= Date.now()
      ) {
        throw new HttpsError(
          "failed-precondition",
          "Upload session is no longer active."
        )
      }

      const file = getStorage()
        .bucket(BUCKET)
        .file(uploadPath)

      const [exists] = await file.exists()

      if (!exists) {
        throw new HttpsError(
          "failed-precondition",
          "Uploaded image not found."
        )
      }

      const [metadata] = await file.getMetadata()
      const imageSize = Number(metadata.size || 0)

      if (
        !Number.isFinite(imageSize) ||
        imageSize <= 0 ||
        imageSize > MAX_IMAGE_BYTES ||
        !IMAGE_TYPES.includes(metadata.contentType || "") ||
        metadata.metadata?.senderId !== senderId ||
        metadata.metadata?.requestId !== requestId
      ) {
        throw new HttpsError(
          "invalid-argument",
          "Invalid uploaded image."
        )
      }

      const imageUrl = `gs://${BUCKET}/${uploadPath}`

      const conversationRef = db
        .collection("conversations")
        .doc(conversationId)

      const messageRef = conversationRef
        .collection("messages")
        .doc(requestId)

      const completed = await finalizeDailyAction({
        userId: senderId,
        action: "message",
        requestId,
        day,

        validateBeforeWrites: async (transaction) => {
          const [currentSessionSnapshot, messageSnapshot] =
            await Promise.all([
              transaction.get(sessionRef),
              transaction.get(messageRef),
            ])

          if (!currentSessionSnapshot.exists) {
            throw new HttpsError(
              "failed-precondition",
              "Upload session not found."
            )
          }

          const currentSession =
            currentSessionSnapshot.data() as ImageMessageSession

          if (
            currentSession.senderId !== senderId ||
            currentSession.receiverId !== receiverId ||
            currentSession.conversationId !== conversationId ||
            currentSession.requestId !== requestId ||
            currentSession.uploadPath !== uploadPath ||
            currentSession.day !== day ||
            currentSession.textHash !== textHash ||
            currentSession.status !== "active" ||
            currentSession.expiresAt <= Date.now()
          ) {
            throw new HttpsError(
              "failed-precondition",
              "Invalid upload session."
            )
          }

          if (messageSnapshot.exists) {
            throw new HttpsError(
              "already-exists",
              "Message already exists."
            )
          }

          await validateConversation(
            senderId,
            receiverId,
            conversationId,
            transaction
          )
        },

        performWrites: (transaction) => {
          transaction.create(messageRef, {
            messageId: requestId,
            conversationId,
            senderId,
            receiverId,
            text,
            type: "image",
            imageUrl,
            imagePath: uploadPath,
            imageFileName: "image",
            isDeleted: false,
            createdAt: FieldValue.serverTimestamp(),
          })

          transaction.update(conversationRef, {
            lastMessage: {
              text: text || "Sent an image",
              type: "image",
              senderId,
              createdAt: FieldValue.serverTimestamp(),
            },
            [`unreadCount.${receiverId}`]:
              FieldValue.increment(1),
            updatedAt: FieldValue.serverTimestamp(),
          })

          transaction.update(sessionRef, {
            status: "completed",
            completedAt: FieldValue.serverTimestamp(),
          })
        },
      })

      return {
        conversationId,
        messageId: requestId,
        alreadyCompleted: !completed,
      }
    } catch (error) {
      return handleError(error)
    }
  }
)

export const cancelImageMessage = onCall(
  {
    region: REGION,
    enforceAppCheck: false,
  },
  async (request) => {
    try {
      const senderId = requireVerifiedUser(request)

      const requestId = requireRequestId(
        request.data?.requestId
      )

      const sessionRef = getSessionRef(requestId)
      const db = getFirestore()

      const session = await db.runTransaction(
        async (transaction) => {
          const snapshot = await transaction.get(sessionRef)

          if (!snapshot.exists) {
            throw new HttpsError(
              "not-found",
              "Upload session not found."
            )
          }

          const data =
            snapshot.data() as ImageMessageSession

          if (
            data.senderId !== senderId ||
            data.requestId !== requestId ||
            data.uploadPath !== getUploadPath(
              senderId,
              requestId
            )
          ) {
            throw new HttpsError(
              "permission-denied",
              "Invalid upload session."
            )
          }

          if (data.status === "completed") {
            return data
          }

          if (data.status === "active") {
            transaction.update(sessionRef, {
              status: "cancelled",
              cancelledAt: FieldValue.serverTimestamp(),
            })
          }

          return data
        }
      )

      if (session.status === "completed") {
        return {
          cancelled: false,
          alreadyCompleted: true,
          messageId: requestId,
        }
      }

      await cancelDailyAction({
        userId: senderId,
        action: "message",
        requestId,
        day: session.day,
      })

      const file = getStorage()
        .bucket(BUCKET)
        .file(session.uploadPath)

      try {
        await file.delete()
      } catch (error) {
        if ((error as { code?: number }).code !== 404) {
          throw error
        }
      }

      return {
        cancelled: true,
        alreadyCompleted: false,
        messageId: requestId,
      }
    } catch (error) {
      return handleError(error)
    }
  }
)