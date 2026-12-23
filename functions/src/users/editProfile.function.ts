import { createHash } from "node:crypto"
import { FieldValue, getFirestore } from "firebase-admin/firestore"
import { logger } from "firebase-functions"
import { HttpsError, onCall } from "firebase-functions/v2/https"
import {
  executeDailyActions,
  RateLimitError,
} from "../services/rateLimiter.service"
import { requireVerifiedUser } from "../utils/requireVerifiedUser"
import { buildUserKeywords } from "../utils/searchKeywords"

const REGION = "europe-west1"

type EditProfilePayload = {
  firstName: string
  lastName: string
  username: string
  bio: string
  location: string
  website: string
}

type EditProfileResult = {
  updated: boolean
  usernameChanged: boolean
  alreadyCompleted: boolean
}

function requireObject(
  value: unknown
): Record<string, unknown> {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value)
  ) {
    throw new HttpsError(
      "invalid-argument",
      "Invalid request body."
    )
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
    throw new HttpsError(
      "invalid-argument",
      `Invalid ${field}.`
    )
  }

  const normalized = value.trim()

  if (
    normalized.length < min ||
    normalized.length > max
  ) {
    throw new HttpsError(
      "invalid-argument",
      min === 0
        ? `${field} cannot exceed ${max} characters.`
        : `${field} must have ${min}-${max} characters.`
    )
  }

  return normalized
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

function validateWebsite(website: string) {
  if (!website) return

  try {
    const url = new URL(website)

    if (
      !["http:", "https:"].includes(url.protocol) ||
      !url.hostname ||
      url.username ||
      url.password
    ) {
      throw new Error("Invalid URL.")
    }
  } catch {
    throw new HttpsError(
      "invalid-argument",
      "Website must be a valid HTTP or HTTPS URL."
    )
  }
}

function normalizePayload(
  value: unknown
): EditProfilePayload {
  const input = requireObject(value)

  const payload = {
    firstName: requireString(input.firstName, "First name", 0, 50),
    lastName: requireString(input.lastName, "Last name", 0, 50),
    username: requireString(input.username, "Username", 3, 50),
    bio: requireString(input.bio, "Bio", 0, 160),
    location: requireString(input.location, "Location", 0, 100),
    website: requireString(input.website, "Website", 0, 2048),
  }

  validateWebsite(payload.website)

  return payload
}

export const editProfile = onCall(
  {
    region: REGION,
    enforceAppCheck: false,
  },
  async (request): Promise<EditProfileResult> => {
    try {
      const userId = requireVerifiedUser(request)

      const input = requireObject(request.data)
      const requestId = requireRequestId(input.requestId)
      const payload = normalizePayload(input.profile)

      const payloadHash = createHash("sha256")
        .update(JSON.stringify(payload))
        .digest("hex")

      const db = getFirestore()

      const userRef = db.collection("users").doc(userId)

      const operationRef = db
        .collection("profileEditOperations")
        .doc(requestId)

      const syncJobRef = db
        .collection("profileIdentitySyncJobs")
        .doc(requestId)

      return await executeDailyActions<EditProfileResult>({
        userId,
        actions: ["editProfile"],
        requestId,

        readCompleted: async (transaction) => {
          const operationSnap = await transaction.get(operationRef)

          if (!operationSnap.exists) {
            return null
          }

          const operation = operationSnap.data()!

          if (
            operation.userId !== userId ||
            operation.payloadHash !== payloadHash
          ) {
            throw new HttpsError(
              "invalid-argument",
              "Request ID belongs to another operation."
            )
          }

          return {
            updated: true,
            usernameChanged: operation.usernameChanged === true,
            alreadyCompleted: true,
          }
        },

        perform: async (transaction, day) => {
          const userSnap = await transaction.get(userRef)

          if (!userSnap.exists) {
            throw new HttpsError(
              "not-found",
              "User profile not found."
            )
          }

          const user = userSnap.data()!

          const usernameChanged =
            user.username !== payload.username

          transaction.update(userRef, {
            ...payload,
            userDescription: payload.bio,

            searchKeywords: buildUserKeywords({
              ...payload,
              email: user.email || "",
            }),

            updatedAt: FieldValue.serverTimestamp(),
          })

          if (usernameChanged) {
            transaction.create(syncJobRef, {
              userId,
              requestId,
              username: payload.username,
              status: "pending",
              createdAt: FieldValue.serverTimestamp(),
            })
          }

          transaction.create(operationRef, {
            userId,
            requestId,
            payloadHash,
            usernameChanged,
            day,
            createdAt: FieldValue.serverTimestamp(),
          })

          return {
            updated: true,
            usernameChanged,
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

        throw new HttpsError(
          "invalid-argument",
          error.message
        )
      }

      logger.error("editProfile failed", error)

      throw new HttpsError(
        "internal",
        "Unable to update profile."
      )
    }
  }
)