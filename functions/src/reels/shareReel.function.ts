import { FieldValue, getFirestore, Transaction } from "firebase-admin/firestore"
import { logger } from "firebase-functions"
import { HttpsError, onCall } from "firebase-functions/v2/https"
import {
  executeDailyActions,
  RateLimitError,
} from "../services/rateLimiter.service"
import { requireVerifiedUser } from "../utils/requireVerifiedUser"

const REGION = "europe-west1"

function requireId(
  value: unknown,
  field: string,
  minLength = 8
): string {
  if (
    typeof value !== "string" ||
    value.length < minLength ||
    !/^[a-zA-Z0-9_-]{1,128}$/.test(value)
  ) {
    throw new HttpsError(
      "invalid-argument",
      `Invalid ${field}.`
    )
  }

  return value
}

function normalizeCount(value: unknown): number {
  return typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value >= 0
    ? value
    : 0
}

export const shareReel = onCall(
  {
    region: REGION,
    enforceAppCheck: false,
  },
  async (request) => {
    try {
      const senderId = requireVerifiedUser(request)

      const reelId = requireId(
        request.data?.reelId,
        "reelId"
      )

      const receiverId = requireId(
        request.data?.receiverId,
        "receiverId",
        1
      )

      const requestId = requireId(
        request.data?.requestId,
        "requestId"
      )

      if (senderId === receiverId) {
        throw new HttpsError(
          "invalid-argument",
          "You cannot share a reel with yourself."
        )
      }

      const db = getFirestore()

      const conversationId = [
        senderId,
        receiverId,
      ].sort().join("_")

      const senderRef = db.collection("users").doc(senderId)
      const receiverRef = db.collection("users").doc(receiverId)
      const reelRef = db.collection("reels").doc(reelId)

      const conversationRef = db
        .collection("conversations")
        .doc(conversationId)

      const messageRef = conversationRef
        .collection("messages")
        .doc(requestId)

      const operationRef = db
        .collection("reelShareOperations")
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

      async function getCompletedOperation(transaction: Transaction) {
        const snapshot = await transaction.get(operationRef)

        if (!snapshot.exists) {
          return null
        }

        const operation = snapshot.data()!

        if (
          operation.senderId !== senderId ||
          operation.receiverId !== receiverId ||
          operation.reelId !== reelId
        ) {
          throw new HttpsError(
            "invalid-argument",
            "Request ID belongs to another operation."
          )
        }

        return {
          conversationId: operation.conversationId as string,
          messageId: operation.messageId as string,
          sharesCount: operation.sharesCount as number,
          alreadyCompleted: true,
        }
      }

        return await executeDailyActions({
          userId: senderId,
          actions: ["message", "shareReel"],
          requestId,

          readCompleted: getCompletedOperation,

          perform: async (transaction, day) => {
            const [
              reelSnap,
              senderSnap,
              receiverSnap,
              senderFollowingSnap,
              receiverFollowingSnap,
              senderBlockedSnap,
              receiverBlockedSnap,
              conversationSnap,
              messageSnap,
              operationSnap,
            ] = await Promise.all([
              transaction.get(reelRef),
              transaction.get(senderRef),
              transaction.get(receiverRef),
              transaction.get(senderFollowingRef),
              transaction.get(receiverFollowingRef),
              transaction.get(senderBlockedRef),
              transaction.get(receiverBlockedRef),
              transaction.get(conversationRef),
              transaction.get(messageRef),
              transaction.get(operationRef),
            ])

            if (operationSnap.exists || messageSnap.exists) {
              throw new HttpsError(
                "already-exists",
                "This share operation already exists."
              )
            }

            if (!senderSnap.exists || !receiverSnap.exists) {
              throw new HttpsError(
                "failed-precondition",
                "User profile not found."
              )
            }

            if (!reelSnap.exists) {
              throw new HttpsError(
                "not-found",
                "Reel not found."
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
                "You cannot share reels with this user."
              )
            }

            const reel = reelSnap.data()!
            const sender = senderSnap.data()!
            const receiver = receiverSnap.data()!

            if (
              reel.status !== "published" ||
              reel.visibility !== "public"
            ) {
              throw new HttpsError(
                "permission-denied",
                "This reel is not available for sharing."
              )
            }

            if (conversationSnap.exists) {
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

            const sharedReel = {
              reelId,
              title: reel.title || "Recipe reel",
              description: reel.description || "",
              videoUrl: reel.videoUrl || "",
              thumbnail:
                reel.thumbnail ||
                reel.thumbnailUrl ||
                "",
              authorUsername:
                reel.author?.username ||
                reel.username ||
                "Unknown",
              meal: reel.meal || "",
              durationSeconds: Number(
                reel.durationSeconds ??
                reel.duration ??
                0
              ),
            }

            const nextSharesCount = normalizeCount(
              reel.sharesCount ??
              reel.stats?.sharesCount ??
              0
            ) + 1

            const lastMessage = {
              text: `Shared a reel: ${sharedReel.title}`,
              senderId,
              type: "reel",
              createdAt: FieldValue.serverTimestamp(),
            }

            if (!conversationSnap.exists) {
              transaction.create(conversationRef, {
                conversationId,
                type: "direct",
                participantIds: [senderId, receiverId],
                participants: {
                  [senderId]: {
                    userId: senderId,
                    username: sender.username || "Unknown",
                    profileImage: sender.profileImage || "",
                  },
                  [receiverId]: {
                    userId: receiverId,
                    username: receiver.username || "Unknown",
                    profileImage: receiver.profileImage || "",
                  },
                },
                lastMessage,
                unreadCount: {
                  [senderId]: 0,
                  [receiverId]: 1,
                },
                createdAt: FieldValue.serverTimestamp(),
                updatedAt: FieldValue.serverTimestamp(),
              })
            } else {
              transaction.update(conversationRef, {
                lastMessage,
                [`unreadCount.${receiverId}`]:
                  FieldValue.increment(1),
                updatedAt: FieldValue.serverTimestamp(),
              })
            }

          transaction.create(messageRef, {
            messageId: requestId,
            conversationId,
            senderId,
            receiverId,
            text: "",
            type: "reel",
            reel: sharedReel,
            isDeleted: false,
            createdAt: FieldValue.serverTimestamp(),
          })

          transaction.update(reelRef, {
            sharesCount: nextSharesCount,
            "stats.sharesCount": nextSharesCount,
            updatedAt: FieldValue.serverTimestamp(),
          })

          transaction.create(operationRef, {
            requestId,
            senderId,
            receiverId,
            reelId,
            conversationId,
            messageId: requestId,
            sharesCount: nextSharesCount,
            day,
            createdAt: FieldValue.serverTimestamp(),
          })

          return {
            conversationId,
            messageId: requestId,
            sharesCount: nextSharesCount,
            alreadyCompleted: false,
          }
        },
      })
    } catch (error) {
      if (error instanceof HttpsError) {
        throw error
      }

      if (error instanceof RateLimitError) {
        if (error.code === "limit-exceeded") {
          throw new HttpsError(
            "resource-exhausted",
            error.message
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

      logger.error("shareReel failed", error)

      throw new HttpsError(
        "internal",
        "Unable to share reel."
      )
    }
  }
)