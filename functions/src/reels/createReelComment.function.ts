import { FieldValue, getFirestore } from "firebase-admin/firestore"
import { logger } from "firebase-functions"
import { HttpsError, onCall } from "firebase-functions/v2/https"
import {
  cancelDailyAction,
  finalizeDailyAction,
  RateLimitError,
  reserveDailyAction,
} from "../services/rateLimiter.service"

const REGION = "europe-west1"
const MAX_COMMENT_LENGTH = 500

function requireId(value: unknown, field: string): string {
  if (
    typeof value !== "string" ||
    !/^[a-zA-Z0-9_-]{8,128}$/.test(value)
  ) {
    throw new HttpsError(
      "invalid-argument",
      `Invalid ${field}.`
    )
  }

  return value
}

function requireComment(value: unknown): string {
  if (typeof value !== "string") {
    throw new HttpsError(
      "invalid-argument",
      "Invalid comment."
    )
  }

  const text = value.trim()

  if (!text || text.length > MAX_COMMENT_LENGTH) {
    throw new HttpsError(
      "invalid-argument",
      "Comment must contain between 1 and 500 characters."
    )
  }

  return text
}

export const createReelComment = onCall(
  {
    region: REGION,
    enforceAppCheck: false,
  },
  async (request) => {
    try {
      const userId = request.auth?.uid

      if (!userId) {
        throw new HttpsError(
          "unauthenticated",
          "Sign in to comment."
        )
      }

      const reelId = requireId(
        request.data?.reelId,
        "reelId"
      )

      const requestId = requireId(
        request.data?.requestId,
        "requestId"
      )

      const comment = requireComment(
        request.data?.text
      )

      const db = getFirestore()

      const reelRef = db
        .collection("reels")
        .doc(reelId)

      const userRef = db
        .collection("users")
        .doc(userId)

      const commentRef = reelRef
        .collection("comments")
        .doc(requestId)

      const [initialUserSnap, initialReelSnap, existingComment] =
        await Promise.all([
          userRef.get(),
          reelRef.get(),
          commentRef.get(),
        ])

      if (!initialUserSnap.exists) {
        throw new HttpsError(
          "failed-precondition",
          "User profile not found."
        )
      }

      if (!initialReelSnap.exists) {
        throw new HttpsError(
          "not-found",
          "Reel not found."
        )
      }

      const initialUser = initialUserSnap.data()!
      const initialReel = initialReelSnap.data()!

      if (initialUser.restrictions?.canComment === false) {
        throw new HttpsError(
          "permission-denied",
          "You are not allowed to publish comments."
        )
      }

      if (
        initialReel.status !== "published" ||
        (
          initialReel.visibility !== "public" &&
          initialReel.userId !== userId
        )
      ) {
        throw new HttpsError(
          "permission-denied",
          "You cannot comment on this reel."
        )
      }

      if (existingComment.exists) {
        const previous = existingComment.data()!

        if (
          previous.userId !== userId ||
          previous.originalComment !== comment
        ) {
          throw new HttpsError(
            "invalid-argument",
            "Request ID belongs to another operation."
          )
        }

        return {
          commentId: requestId,
          alreadyCompleted: true,
        }
      }

      const reservation = await reserveDailyAction({
        userId,
        action: "createReelComment",
        requestId,
      })

      let username = "User"
      let profileImage = ""
      let nextCommentsCount = 0

      try {
        const completed = await finalizeDailyAction({
          userId,
          action: "createReelComment",
          requestId,
          day: reservation.day,

          validateBeforeWrites: async (transaction) => {
            const [reelSnap, userSnap, commentSnap] =
              await Promise.all([
                transaction.get(reelRef),
                transaction.get(userRef),
                transaction.get(commentRef),
              ])

            if (!reelSnap.exists) {
              throw new HttpsError(
                "not-found",
                "Reel not found."
              )
            }

            if (!userSnap.exists) {
              throw new HttpsError(
                "failed-precondition",
                "User profile not found."
              )
            }

            const user = userSnap.data()!
            const reel = reelSnap.data()!

            if (user.restrictions?.canComment === false) {
              throw new HttpsError(
                "permission-denied",
                "You are not allowed to publish comments."
              )
            }

            if (
              reel.status !== "published" ||
              (
                reel.visibility !== "public" &&
                reel.userId !== userId
              )
            ) {
              throw new HttpsError(
                "permission-denied",
                "You cannot comment on this reel."
              )
            }

            if (commentSnap.exists) {
              throw new HttpsError(
                "already-exists",
                "Comment already exists."
              )
            }

            username =
              user.username ||
              user.displayName ||
              user.firstName ||
              "User"

            profileImage =
              user.profileImage ||
              user.profileImageUrl ||
              ""

            const rawCount =
              reel.commentsCount ??
              reel.stats?.commentsCount ??
              0

            const currentCount =
              typeof rawCount === "number" &&
              Number.isSafeInteger(rawCount) &&
              rawCount >= 0
                ? rawCount
                : 0

            nextCommentsCount = currentCount + 1
          },

          performWrites: (transaction) => {
            transaction.create(commentRef, {
              reelId,
              userId,
              username,
              profileImage,
              comment,
              originalComment: comment,
              edited: false,
              createdAt: FieldValue.serverTimestamp(),
              updatedAt: FieldValue.serverTimestamp(),
            })

            transaction.update(reelRef, {
              commentsCount: nextCommentsCount,
              "stats.commentsCount": nextCommentsCount,
              updatedAt: FieldValue.serverTimestamp(),
            })
          },
        })

        return {
          commentId: requestId,
          alreadyCompleted: !completed,
        }
      } catch (error) {
        try {
          await cancelDailyAction({
            userId,
            action: "createReelComment",
            requestId,
            day: reservation.day,
          })
        } catch (cancelError) {
          logger.error(
            "Failed to cancel reel comment reservation",
            cancelError
          )
        }

        throw error
      }
    } catch (error) {
      if (error instanceof HttpsError) {
        throw error
      }

      if (error instanceof RateLimitError) {
        if (error.code === "limit-exceeded") {
          throw new HttpsError(
            "resource-exhausted",
            "You've reached your daily reel commenting limit. Try again tomorrow."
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

      logger.error("createReelComment failed", error)

      throw new HttpsError(
        "internal",
        "Unable to publish comment."
      )
    }
  }
)