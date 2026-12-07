import { FieldValue, getFirestore } from "firebase-admin/firestore"
import { logger } from "firebase-functions"
import { HttpsError, onCall } from "firebase-functions/v2/https"

const REGION = "europe-west1"

type SaveReelInput = {
  reelId: string
  saved: boolean
  requestId: string
}

type SaveReelResult = {
  reelId: string
  saved: boolean
  changed: boolean
  alreadyCompleted: boolean
  savesCount: number
}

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

export const setReelSaved = onCall(
  {
    region: REGION,
    enforceAppCheck: false,
  },
  async (request): Promise<SaveReelResult> => {
    try {
      const userId = request.auth?.uid

      if (!userId) {
        throw new HttpsError(
          "unauthenticated",
          "Sign in to save reels."
        )
      }

      const input = request.data as Partial<SaveReelInput> | null

      if (
        !input ||
        typeof input !== "object" ||
        Array.isArray(input)
      ) {
        throw new HttpsError(
          "invalid-argument",
          "Invalid request body."
        )
      }

      const reelId = requireId(input.reelId, "reelId")
      const requestId = requireId(input.requestId, "requestId")

      if (typeof input.saved !== "boolean") {
        throw new HttpsError(
          "invalid-argument",
          "saved must be a boolean."
        )
      }

      const desiredSaved = input.saved
      const db = getFirestore()

      const reelRef = db.collection("reels").doc(reelId)
      const userRef = db.collection("users").doc(userId)
      const savedRef = userRef.collection("savedReels").doc(reelId)

      const operationRef = db
        .collection("reelSaveOperations")
        .doc(requestId)

      return await db.runTransaction(async (transaction) => {
        const existingOperation = await transaction.get(operationRef)

        if (existingOperation.exists) {
          const previous = existingOperation.data()!

          if (
            previous.userId !== userId ||
            previous.reelId !== reelId ||
            previous.saved !== desiredSaved
          ) {
            throw new HttpsError(
              "invalid-argument",
              "Request ID belongs to another operation."
            )
          }

          return {
            reelId,
            saved: previous.saved,
            changed: previous.changed,
            alreadyCompleted: true,
            savesCount: previous.savesCount,
          }
        }

        const [reelSnap, userSnap, savedSnap] = await Promise.all([
          transaction.get(reelRef),
          transaction.get(userRef),
          transaction.get(savedRef),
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

        const reel = reelSnap.data()!
        const ownerId = reel.userId

        if (
          typeof ownerId !== "string" ||
          !ownerId
        ) {
          throw new HttpsError(
            "failed-precondition",
            "Reel owner is missing."
          )
        }

        const currentlySaved = savedSnap.exists
        const changed = currentlySaved !== desiredSaved

        if (
          desiredSaved &&
          !currentlySaved &&
          (
            reel.status !== "published" ||
            (
              reel.visibility !== "public" &&
              ownerId !== userId
            )
          )
        ) {
          throw new HttpsError(
            "permission-denied",
            "This reel is not available for saving."
          )
        }

        const rawSavesCount =
          reel.savesCount ??
          reel.stats?.savesCount ??
          0

        const currentSavesCount =
          typeof rawSavesCount === "number" &&
          Number.isSafeInteger(rawSavesCount) &&
          rawSavesCount >= 0
            ? rawSavesCount
            : 0

        let nextSavesCount = currentSavesCount

        if (changed) {
          const delta = desiredSaved ? 1 : -1

          nextSavesCount = Math.max(
            0,
            currentSavesCount + delta
          )

          if (desiredSaved) {
            transaction.create(savedRef, {
              reelId,
              userId,
              savedAt: FieldValue.serverTimestamp(),
            })
          } else {
            transaction.delete(savedRef)
          }
        }

        if (
          changed ||
          reel.savesCount !== nextSavesCount ||
          reel.stats?.savesCount !== nextSavesCount
        ) {
          transaction.update(reelRef, {
            savesCount: nextSavesCount,
            "stats.savesCount": nextSavesCount,
            updatedAt: FieldValue.serverTimestamp(),
          })
        }

        transaction.create(operationRef, {
          userId,
          reelId,
          requestId,
          saved: desiredSaved,
          changed,
          savesCount: nextSavesCount,
          createdAt: FieldValue.serverTimestamp(),
        })

        return {
          reelId,
          saved: desiredSaved,
          changed,
          alreadyCompleted: false,
          savesCount: nextSavesCount,
        }
      })
    } catch (error) {
      if (error instanceof HttpsError) {
        throw error
      }

      logger.error("setReelSaved failed", error)

      throw new HttpsError(
        "internal",
        "Unable to update saved reel."
      )
    }
  }
)