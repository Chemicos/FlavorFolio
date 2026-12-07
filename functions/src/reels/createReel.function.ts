import { HttpsError, onCall } from "firebase-functions/v2/https"
import { finalizeDailyAction, RateLimitError, reserveDailyAction } from "../services/rateLimiter.service"
import { logger } from "firebase-functions"
import { FieldValue, getFirestore } from "firebase-admin/firestore"
import { getDownloadURL, getStorage } from "firebase-admin/storage"

const REGION = "europe-west1"
const MAX_VIDEO_BYTES = 200 * 1024 * 1024
const BUCKET = "flavorfolio-eaecb.appspot.com"

const VIDEO_TYPES = [
  "video/mp4",
  "video/webm",
  "video/quicktime",
]

const MEAL_TYPES = [
  "breakfast",
  "lunch",
  "dinner",
  "dessert",
  "snack",
]

function requireObject(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new HttpsError("invalid-argument", "Invalid request body.")
  }

  return value as Record<string, unknown>
}

function requireString(
  value: unknown,
  field: string,
  min: number,
  max: number
): string {
  if (typeof value !== "string") {
    throw new HttpsError("invalid-argument", `Invalid ${field}.`)
  }

  const normalized = value.trim()

  if (normalized.length < min || normalized.length > max) {
    throw new HttpsError(
      "invalid-argument",
      `${field} must have ${min}-${max} characters.`
    )
  }

  return normalized
}

function requireRequestId(value: unknown): string {
  const requestId = requireString(value, "requestId", 8, 128)

  if (!/^[a-zA-Z0-9_-]{8,128}$/.test(requestId)) {
    throw new HttpsError("invalid-argument", "Invalid requestId.")
  }

  return requestId
}

function handleError(error: unknown): never {
  if (error instanceof HttpsError) throw error

  if (error instanceof RateLimitError) {
    if (error.code === "limit-exceeded") {
      throw new HttpsError("resource-exhausted", "You've reached your daily reel publishing limit. Try again tomorrow.")
    }

    if (
      error.code === "reservation-expired" ||
      error.code === "reservation-not-found"
    ) {
      throw new HttpsError("failed-precondition", error.message)
    }

    throw new HttpsError("invalid-argument", error.message)
  }

  logger.error("Reel creation failed", error)
  throw new HttpsError("internal", "Unable to process reel creation.")
}

async function checkPostingPermission(userId: string) {
  const snap = await getFirestore().collection("users").doc(userId).get()

  if (!snap.exists) {
    throw new HttpsError("permission-denied", "User profile not found.")
  }

  const user = snap.data()!

  if (user.restrictions?.canPostReels === false) {
    throw new HttpsError(
      "permission-denied",
      "You are not allowed to publish reels."
    )
  }

  return user
}

export const beginReelCreation = onCall(
  {
    region: REGION,
    enforceAppCheck: false,
  },
  async (request) => {
    try {
      const userId = request.auth?.uid

      if (!userId) {
        throw new HttpsError("unauthenticated", "Sign in to post reels.")
      }

      const input = requireObject(request.data)
      const requestId = requireRequestId(input.requestId)

      await checkPostingPermission(userId)

      const reservation = await reserveDailyAction({
        userId,
        action: "createReel",
        requestId,
        reservationMinutes: 60,

        performWrites: (transaction, result) => {
          transaction.create(
            getFirestore().collection("reelUploadSessions").doc(requestId),
            {
              userId,
              requestId,
              day: result.day,
              expiresAt: result.expiresAt,
              status: "active",
              createdAt: FieldValue.serverTimestamp(),
            }
          )
        },
      })

      return {
        ...reservation,
        uploadPrefix: `reel_uploads/${userId}/${requestId}/`,
      }
    } catch (error) {
      return handleError(error)
    }
  }
)

export const finalizeReelCreation = onCall(
  {
    region: REGION,
    enforceAppCheck: false,
  },
  async (request) => {
    try {
      const userId = request.auth?.uid

      if (!userId) {
        throw new HttpsError("unauthenticated", "Sign in to post reels.")
      }

      const input = requireObject(request.data)

      const requestId = requireRequestId(input.requestId)
      const day = requireString(input.day, "day", 10, 10)

      const title = requireString(input.title, "title", 3, 100)
      const description = requireString(
        input.description,
        "description",
        10,
        500
      )

      const meal = requireString(input.meal, "meal", 1, 30)
      const visibility = requireString(
        input.visibility,
        "visibility",
        1,
        20
      )

      const videoPath = requireString(
        input.videoPath,
        "videoPath",
        1,
        500
      )

      const durationSeconds = input.durationSeconds

      if (!MEAL_TYPES.includes(meal)) {
        throw new HttpsError("invalid-argument", "Invalid meal type.")
      }

      if (!["public", "private"].includes(visibility)) {
        throw new HttpsError("invalid-argument", "Invalid visibility.")
      }

      if (
        typeof durationSeconds !== "number" ||
        !Number.isFinite(durationSeconds) ||
        durationSeconds <= 0 ||
        durationSeconds > 3600
      ) {
        throw new HttpsError(
          "invalid-argument",
          "Invalid video duration."
        )
      }

      const expectedVideoPath = `reel_uploads/${userId}/${requestId}/video`

      if (videoPath !== expectedVideoPath) {
        throw new HttpsError(
            "invalid-argument",
            "Invalid reel upload path."
        )
      }

      const user = await checkPostingPermission(userId)

      const file = getStorage().bucket(BUCKET).file(videoPath)
      const [exists] = await file.exists()

      if (!exists) {
        throw new HttpsError(
          "failed-precondition",
          "Uploaded reel video not found."
        )
      }

      const [metadata] = await file.getMetadata()

      const size = Number(metadata.size || 0)

      if (
        !VIDEO_TYPES.includes(metadata.contentType || "") ||
        !Number.isFinite(size) ||
        size <= 0 ||
        size > MAX_VIDEO_BYTES ||
        metadata.metadata?.userId !== userId ||
        metadata.metadata?.requestId !== requestId
      ) {
        throw new HttpsError(
          "invalid-argument",
          "Invalid uploaded video."
        )
      }

      const videoUrl = process.env.FIREBASE_STORAGE_EMULATOR_HOST
        ? `gs://${file.bucket.name}/${file.name}`
        : await getDownloadURL(file)

      const db = getFirestore()
      const reelRef = db.collection("reels").doc(requestId)
      const sessionRef = db
        .collection("reelUploadSessions")
        .doc(requestId)

      await finalizeDailyAction({
        userId,
        action: "createReel",
        requestId,
        day,

        validateBeforeWrites: async (transaction) => {
          const [sessionSnap, existingReelSnap] = await Promise.all([
            transaction.get(sessionRef),
            transaction.get(reelRef),
          ])

          if (!sessionSnap.exists) {
            throw new HttpsError(
              "failed-precondition",
              "Reel upload session not found."
            )
          }

          const session = sessionSnap.data()!

          if (
            session.userId !== userId ||
            session.day !== day ||
            session.requestId !== requestId ||
            session.status !== "active"
          ) {
            throw new HttpsError(
              "failed-precondition",
              "Invalid reel upload session."
            )
          }

          if (existingReelSnap.exists) {
            throw new HttpsError(
              "already-exists",
              "A reel already exists for this request."
            )
          }
        },

        performWrites: (transaction) => {
          transaction.create(reelRef, {
            reelId: requestId,
            userId,

            author: {
              userId,
              username: user.username || "Unknown",
              profileImage: user.profileImage || "",
            },

            title,
            description,
            meal,
            visibility,

            videoUrl,
            videoFileName: videoPath,
            thumbnailUrl: "",
            durationSeconds: Math.round(durationSeconds),

            status: "published",
            isPublished: true,

            stats: {
              likesCount: 0,
              commentsCount: 0,
              savesCount: 0,
              sharesCount: 0,
              viewsCount: 0,
            },

            // Legacy counters used by existing reel services.
            likesCount: 0,
            commentsCount: 0,
            savesCount: 0,
            sharesCount: 0,
            viewsCount: 0,

            recipeId: null,

            createdAt: FieldValue.serverTimestamp(),
            updatedAt: FieldValue.serverTimestamp(),
            publishedAt: FieldValue.serverTimestamp(),
          })

          transaction.update(sessionRef, {
            status: "completed",
            completedAt: FieldValue.serverTimestamp(),
          })
        },
      })

      return {
        reelId: reelRef.id,
        videoUrl,
        status: "published",
      }
    } catch (error) {
      return handleError(error)
    }
  }
)