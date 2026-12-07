import { FieldValue, getFirestore } from "firebase-admin/firestore"
import { logger } from "firebase-functions"
import { HttpsError, onCall } from "firebase-functions/v2/https"

const REGION = "europe-west1"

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

export const deleteReelComment = onCall(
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
          "Sign in to delete comments."
        )
      }

      const reelId = requireId(
        request.data?.reelId,
        "reelId"
      )

      const commentId = requireId(
        request.data?.commentId,
        "commentId"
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
        .doc(commentId)

      return await db.runTransaction(async (transaction) => {
        const [reelSnap, userSnap, commentSnap] =
          await Promise.all([
            transaction.get(reelRef),
            transaction.get(userRef),
            transaction.get(commentRef),
          ])

        if (!userSnap.exists) {
          throw new HttpsError(
            "permission-denied",
            "User profile not found."
          )
        }

        if (!reelSnap.exists) {
          throw new HttpsError(
            "not-found",
            "Reel not found."
          )
        }

        const reel = reelSnap.data()!
        const user = userSnap.data()!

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

        if (!commentSnap.exists) {
          return {
            deleted: false,
            commentsCount: currentCount,
          }
        }

        const comment = commentSnap.data()!

        const isAdmin =
          user.role === "admin" ||
          user.admin === true

        if (
          comment.userId !== userId &&
          !isAdmin
        ) {
          throw new HttpsError(
            "permission-denied",
            "You cannot delete this comment."
          )
        }

        const nextCount = Math.max(
          0,
          currentCount - 1
        )

        transaction.delete(commentRef)

        transaction.update(reelRef, {
          commentsCount: nextCount,
          "stats.commentsCount": nextCount,
          updatedAt: FieldValue.serverTimestamp(),
        })

        return {
          deleted: true,
          commentsCount: nextCount,
        }
      })
    } catch (error) {
      if (error instanceof HttpsError) {
        throw error
      }

      logger.error("deleteReelComment failed", error)

      throw new HttpsError(
        "internal",
        "Unable to delete comment."
      )
    }
  }
)