import { FieldValue, getFirestore } from "firebase-admin/firestore"
import { logger } from "firebase-functions"
import { HttpsError, onCall } from "firebase-functions/v2/https"


const REGION = "europe-west1"

function requireReelId(value: unknown): string {
  if (
    typeof value !== "string" ||
    !/^[a-zA-Z0-9_-]{1,128}$/.test(value)
  ) {
    throw new HttpsError(
      "invalid-argument",
      "Invalid reel ID."
    )
  }

  return value
}

export const toggleReelLike = onCall(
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
          "Sign in to like reels."
        )
      }

      const reelId = requireReelId(request.data?.reelId)

      const db = getFirestore()

      const reelRef = db.collection("reels").doc(reelId)

      const userRef = db.collection("users").doc(userId)

      const likedReelRef = userRef.collection("likedReels").doc(reelId)

      return await db.runTransaction(async (transaction) => {
        const [
          userSnapshot,
          reelSnapshot,
          likedReelSnapshot,
        ] = await Promise.all([
          transaction.get(userRef),
          transaction.get(reelRef),
          transaction.get(likedReelRef),
        ])

        if (!userSnapshot.exists) {
          throw new HttpsError(
            "permission-denied",
            "User profile not found."
          )
        }

        if (!reelSnapshot.exists) {
          throw new HttpsError(
            "not-found",
            "Reel does not exist."
          )
        }

        const reelData = reelSnapshot.data()!

        const isOwner = reelData.userId === userId

        const isLiked = likedReelSnapshot.exists

        if (
          !isLiked &&
          (
            reelData.status !== "published" ||
            (
              reelData.visibility !== "public" &&
              !isOwner
            )
          )
        ) {
          throw new HttpsError(
            "permission-denied",
            "You cannot like this reel."
          )
        }

        const rawLikesCount =
          reelData.likesCount ??
          reelData.stats?.likesCount ??
          0

        const currentLikesCount =
          typeof rawLikesCount === "number" &&
          Number.isSafeInteger(rawLikesCount) &&
          rawLikesCount >= 0
            ? rawLikesCount
            : 0

        const nextIsLiked = !isLiked

        const nextLikesCount = nextIsLiked
          ? currentLikesCount + 1
          : Math.max(0, currentLikesCount - 1)

        if (nextIsLiked) {
          transaction.create(likedReelRef, {
            reelId,
            userId,
            likedAt: FieldValue.serverTimestamp(),
          })
        } else {
          transaction.delete(likedReelRef)
        }

        transaction.update(reelRef, {
          likesCount: nextLikesCount,
          "stats.likesCount": nextLikesCount,
          updatedAt: FieldValue.serverTimestamp(),
        })

        return {
          isLiked: nextIsLiked,
          likesCount: nextLikesCount,
        }
      })
    } catch (error) {
      if (error instanceof HttpsError) {
        throw error
      }

      logger.error("Failed to toggle reel like", error)

      throw new HttpsError(
        "internal",
        "Unable to update reel like."
      )
    }
  }
)