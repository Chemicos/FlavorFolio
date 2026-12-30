import {
  FieldValue,
  getFirestore,
} from "firebase-admin/firestore"
import { getDownloadURL, getStorage } from "firebase-admin/storage"
import { logger } from "firebase-functions"
import { HttpsError, onCall } from "firebase-functions/v2/https"
import { onSchedule } from "firebase-functions/v2/scheduler"

import {
  reserveDailyAction,
  finalizeDailyAction,
  RateLimitError,
} from "../services/rateLimiter.service"

import { requireVerifiedUser } from "../utils/requireVerifiedUser"

const REGION = "europe-west1"
const BUCKET = "flavorfolio-eaecb.appspot.com"

const CLEANUP_DELAY_MS = 24 * 60 * 60 * 1000

const IMAGE_TYPES = [
  "image/jpeg",
  "image/png",
  "image/webp",
]

type ImageKind = "avatar" | "banner"

type UploadSession = {
  userId: string
  requestId: string
  kind: ImageKind
  day: string
  expiresAt: number
  status: "active" | "completed" | "expired"
  uploadPath: string
  imageUrl?: string
  fileName?: string
  cleanupAt?: number
  replacedBannerPath?: string
}

function requireRequestId(value: unknown): string {
  if (
    typeof value !== "string" ||
    !/^[a-zA-Z0-9][a-zA-Z0-9_-]{7,127}$/.test(value)
  ) {
    throw new HttpsError(
      "invalid-argument",
      "Invalid request ID."
    )
  }

  return value
}

function requireKind(value: unknown): ImageKind {
  if (value !== "avatar" && value !== "banner") {
    throw new HttpsError(
      "invalid-argument",
      "Invalid image kind."
    )
  }

  return value
}

function getAction(kind: ImageKind) {
  return kind === "avatar"
    ? "changeProfileImage"
    : "changeBannerImage"
}

function getMaxBytes(kind: ImageKind) {
  return kind === "avatar"
    ? 5 * 1024 * 1024
    : 8 * 1024 * 1024
}

function getUploadPath(
  userId: string,
  requestId: string,
  kind: ImageKind
) {
  return kind === "avatar"
    ? `user_images/${userId}/${requestId}`
    : `user_banner_images/${userId}/${requestId}`
}

function getFileName(
  userId: string,
  requestId: string,
  kind: ImageKind
) {
  return kind === "avatar"
    ? `${userId}/${requestId}`
    : requestId
}

function getSafeBannerPath(
  userId: string,
  fileName: unknown
): string {
  if (
    typeof fileName !== "string" ||
    !fileName ||
    fileName.includes("/") ||
    fileName === "." ||
    fileName === ".."
  ) {
    return ""
  }

  return `user_banner_images/${userId}/${fileName}`
}

async function resolveImageUrl(path: string): Promise<string> {
  const file = getStorage().bucket(BUCKET).file(path)

  const emulatorHost = process.env.FIREBASE_STORAGE_EMULATOR_HOST

  if (!emulatorHost) {
    return getDownloadURL(file)
  }

  const endpoint =
    `http://${emulatorHost}/v0/b/${encodeURIComponent(BUCKET)}/o/${encodeURIComponent(path)}`

  const response = await fetch(endpoint, {
    headers: {
      Authorization: "Bearer owner",
    },
  })

  if (!response.ok) {
    throw new HttpsError(
      "internal",
      "Unable to resolve uploaded image."
    )
  }

  const metadata = await response.json() as {
    downloadTokens?: string
  }

  const token = metadata.downloadTokens?.split(",")[0]

  if (!token) {
    throw new HttpsError(
      "internal",
      "Image download token not found."
    )
  }

  return `${endpoint}?alt=media&token=${encodeURIComponent(token)}`
}

function handleError(error: unknown): never {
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

  logger.error("Profile image operation failed", error)

  throw new HttpsError(
    "internal",
    "Unable to update profile image."
  )
}

export const beginProfileImageUpload = onCall(
  {
    region: REGION,
    enforceAppCheck: false,
  },
  async (request) => {
    try {
      const userId = requireVerifiedUser(request)
      const requestId = requireRequestId(request.data?.requestId)
      const kind = requireKind(request.data?.kind)

      const db = getFirestore()

      const userSnap = await db
        .collection("users")
        .doc(userId)
        .get()

      if (!userSnap.exists) {
        throw new HttpsError(
          "not-found",
          "User profile not found."
        )
      }

      const uploadPath = getUploadPath(
        userId,
        requestId,
        kind
      )

      const sessionRef = db
        .collection("profileImageUploadSessions")
        .doc(requestId)

      const reservation = await reserveDailyAction({
        userId,
        requestId,
        action: getAction(kind),
        reservationMinutes: 15,

        performWrites: (transaction, result) => {
          transaction.create(sessionRef, {
            userId,
            requestId,
            kind,
            uploadPath,
            day: result.day,
            expiresAt: result.expiresAt,
            cleanupAt: result.expiresAt + CLEANUP_DELAY_MS,
            status: "active",
            createdAt: FieldValue.serverTimestamp(),
          })
        },
      })

      return {
        ...reservation,
        kind,
        uploadPath,
      }
    } catch (error) {
      return handleError(error)
    }
  }
)

export const finalizeProfileImageUpload = onCall(
  {
    region: REGION,
    enforceAppCheck: false,
  },
  async (request) => {
    try {
      const userId = requireVerifiedUser(request)
      const requestId = requireRequestId(request.data?.requestId)
      const kind = requireKind(request.data?.kind)

      const db = getFirestore()

      const userRef = db.collection("users").doc(userId)

      const sessionRef = db
        .collection("profileImageUploadSessions")
        .doc(requestId)

      const sessionSnap = await sessionRef.get()

      if (!sessionSnap.exists) {
        throw new HttpsError(
          "failed-precondition",
          "Image upload session not found."
        )
      }

      const session = sessionSnap.data() as UploadSession

      const uploadPath = getUploadPath(
        userId,
        requestId,
        kind
      )

      if (
        session.userId !== userId ||
        session.requestId !== requestId ||
        session.kind !== kind ||
        session.uploadPath !== uploadPath
      ) {
        throw new HttpsError(
          "permission-denied",
          "Invalid image upload session."
        )
      }

      if (session.status === "completed") {
        return {
          kind,
          imageUrl: session.imageUrl,
          fileName: session.fileName,
          alreadyCompleted: true,
        }
      }

      if (
        session.status !== "active" ||
        session.expiresAt <= Date.now()
      ) {
        throw new HttpsError(
          "failed-precondition",
          "Image upload session has expired."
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

      const size = Number(metadata.size || 0)

      if (
        !Number.isFinite(size) ||
        size <= 0 ||
        size > getMaxBytes(kind) ||
        !IMAGE_TYPES.includes(metadata.contentType || "") ||
        metadata.metadata?.userId !== userId ||
        metadata.metadata?.requestId !== requestId ||
        metadata.metadata?.kind !== kind
      ) {
        throw new HttpsError(
          "invalid-argument",
          "Invalid uploaded image."
        )
      }

      const imageUrl = await resolveImageUrl(uploadPath)

      const fileName = getFileName(
        userId,
        requestId,
        kind
      )

      let previousBannerPath = ""
      let username = ""

      const completed = await finalizeDailyAction({
        userId,
        requestId,
        day: session.day,
        action: getAction(kind),

        validateBeforeWrites: async (transaction) => {
          const [currentSessionSnap, userSnap] = await Promise.all([
            transaction.get(sessionRef),
            transaction.get(userRef),
          ])

          if (!userSnap.exists || !currentSessionSnap.exists) {
            throw new HttpsError(
              "not-found",
              "User profile or upload session not found."
            )
          }

          const currentSession =
            currentSessionSnap.data() as UploadSession

          if (
            currentSession.userId !== userId ||
            currentSession.kind !== kind ||
            currentSession.requestId !== requestId ||
            currentSession.uploadPath !== uploadPath ||
            currentSession.day !== session.day ||
            currentSession.status !== "active" ||
            currentSession.expiresAt <= Date.now()
          ) {
            throw new HttpsError(
              "failed-precondition",
              "Invalid image upload session."
            )
          }

          const user = userSnap.data()!

          username = user.username || ""

          if (kind === "banner") {
            previousBannerPath = getSafeBannerPath(
              userId,
              user.bannerImageFileName
            )
          }
        },

        performWrites: (transaction) => {
          transaction.update(
            userRef,
            kind === "avatar"
              ? {
                  profileImage: imageUrl,
                  profileImageFileName: fileName,
                  updatedAt: FieldValue.serverTimestamp(),
                }
              : {
                  bannerImage: imageUrl,
                  bannerImageFileName: fileName,
                  updatedAt: FieldValue.serverTimestamp(),
                }
          )

          if (kind === "avatar") {
            const jobRef = db
              .collection("profileIdentitySyncJobs")
              .doc(`avatar_${requestId}`)

            transaction.create(jobRef, {
              userId,
              requestId,
              username,
              profileImage: imageUrl,
              status: "pending",
              createdAt: FieldValue.serverTimestamp(),
            })
          }

          const shouldCleanupBanner =
            kind === "banner" &&
            Boolean(previousBannerPath) &&
            previousBannerPath !== uploadPath

          transaction.update(sessionRef, {
            status: "completed",
            imageUrl,
            fileName,
            completedAt: FieldValue.serverTimestamp(),

            ...(shouldCleanupBanner
              ? {
                  replacedBannerPath: previousBannerPath,
                  cleanupAt: Date.now() + CLEANUP_DELAY_MS,
                }
              : {
                  cleanupAt: FieldValue.delete(),
                }),
          })
        },
      })

      if (!completed) {
        const previousSession = (
          await sessionRef.get()
        ).data() as UploadSession

        return {
          kind,
          imageUrl: previousSession.imageUrl,
          fileName: previousSession.fileName,
          alreadyCompleted: true,
        }
      }

      return {
        kind,
        imageUrl,
        fileName,
        alreadyCompleted: false,
      }
    } catch (error) {
      return handleError(error)
    }
  }
)

export const cleanupProfileImages = onSchedule(
  {
    schedule: "every day 04:00",
    timeZone: "Etc/UTC",
    region: REGION,
    maxInstances: 1,
    timeoutSeconds: 540,
    retryCount: 0,
  },
  async () => {
    const db = getFirestore()
    const bucket = getStorage().bucket(BUCKET)

    const now = Date.now()

    const sessions = await db
      .collection("profileImageUploadSessions")
      .where("cleanupAt", "<=", now)
      .orderBy("cleanupAt", "asc")
      .limit(50)
      .get()

    for (const sessionDoc of sessions.docs) {
      try {
        const path = await db.runTransaction(async (transaction) => {
          const snapshot = await transaction.get(sessionDoc.ref)

          if (!snapshot.exists) return null

          const session = snapshot.data() as UploadSession

          if (
            typeof session.cleanupAt !== "number" ||
            session.cleanupAt > now ||
            !session.userId ||
            session.requestId !== snapshot.id ||
            !["avatar", "banner"].includes(session.kind)
          ) {
            return null
          }

          const expectedPath = getUploadPath(
            session.userId,
            session.requestId,
            session.kind
          )

          const abandoned =
            session.status === "active" ||
            session.status === "expired"

          if (
            abandoned &&
            (
              session.expiresAt > now ||
              session.uploadPath !== expectedPath
            )
          ) {
            return null
          }

          let imagePath = ""

          if (abandoned) {
            imagePath = expectedPath
          } else if (
            session.status === "completed" &&
            session.kind === "banner" &&
            session.replacedBannerPath
          ) {
            const prefix =
              `user_banner_images/${session.userId}/`

            if (session.replacedBannerPath.startsWith(prefix)) {
              imagePath = getSafeBannerPath(
                session.userId,
                session.replacedBannerPath.slice(prefix.length)
              )
            }
          }

          if (!imagePath) {
            transaction.update(snapshot.ref, {
              cleanupAt: FieldValue.delete(),
              cleanupStatus: "invalid",
            })

            return null
          }

          const userSnap = await transaction.get(
            db.collection("users").doc(session.userId)
          )

          const user = userSnap.data()

          const currentImagePath =
            session.kind === "avatar"
              ? `user_images/${user?.profileImageFileName || ""}`
              : getSafeBannerPath(
                  session.userId,
                  user?.bannerImageFileName
                )

          if (currentImagePath === imagePath) {
            transaction.update(snapshot.ref, {
              cleanupAt: FieldValue.delete(),
              cleanupStatus: "protected",
            })

            return null
          }

          if (abandoned) {
            transaction.update(snapshot.ref, {
              status: "expired",
            })
          }

          return imagePath
        })

        if (!path) continue

        await bucket.file(path).delete({
          ignoreNotFound: true,
        })

        await sessionDoc.ref.update({
          cleanupAt: FieldValue.delete(),
          cleanupStatus: "completed",
          cleanedAt: FieldValue.serverTimestamp(),
        })
      } catch (error) {
        logger.error("Profile image cleanup failed", {
          requestId: sessionDoc.id,
          error,
        })

        await sessionDoc.ref.update({
          cleanupAt: Date.now() + CLEANUP_DELAY_MS,
          cleanupAttempts: FieldValue.increment(1),
        })
      }
    }
  }
)