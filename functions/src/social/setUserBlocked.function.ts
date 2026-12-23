import {
  FieldValue,
  getFirestore,
  type Transaction,
} from "firebase-admin/firestore"
import { logger } from "firebase-functions"
import { HttpsError, onCall } from "firebase-functions/v2/https"
import {
  executeDailyActions,
  RateLimitError,
} from "../services/rateLimiter.service"
import { requireVerifiedUser } from "../utils/requireVerifiedUser"

const REGION = "europe-west1"

type BlockInput = {
  targetUserId: string
  blocked: boolean
  requestId: string
}

type BlockResult = {
  targetUserId: string
  isBlocked: boolean
  changed: boolean
  alreadyCompleted: boolean
}

function requireId(
  value: unknown,
  field: string,
  minLength = 1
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

export const setUserBlocked = onCall(
  {
    region: REGION,
    enforceAppCheck: false,
  },
  async (request): Promise<BlockResult> => {
    try {
      const userId = requireVerifiedUser(request)

      const input = request.data as Partial<BlockInput> | null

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

      const targetUserId = requireId(
        input.targetUserId,
        "targetUserId"
      )

      const requestId = requireId(
        input.requestId,
        "requestId",
        8
      )

      if (typeof input.blocked !== "boolean") {
        throw new HttpsError(
          "invalid-argument",
          "blocked must be a boolean."
        )
      }

      if (userId === targetUserId) {
        throw new HttpsError(
          "invalid-argument",
          "You cannot block yourself."
        )
      }

      const desiredBlocked = input.blocked
      const db = getFirestore()

      const userRef = db.collection("users").doc(userId)

      const targetUserRef = db
        .collection("users")
        .doc(targetUserId)

      const blockedRef = userRef
        .collection("blockedUsers")
        .doc(targetUserId)

      const blockedByRef = targetUserRef
        .collection("blockedBy")
        .doc(userId)

      const followingRef = userRef
        .collection("following")
        .doc(targetUserId)

      const followerRef = targetUserRef
        .collection("followers")
        .doc(userId)

      const reverseFollowingRef = targetUserRef
        .collection("following")
        .doc(userId)

      const reverseFollowerRef = userRef
        .collection("followers")
        .doc(targetUserId)

      const notificationRef = targetUserRef
        .collection("notifications")
        .doc(`follow_${userId}`)

      const reverseNotificationRef = userRef
        .collection("notifications")
        .doc(`follow_${targetUserId}`)

      const operationRef = db
        .collection("userBlockOperations")
        .doc(requestId)

      const readCompleted = async (
        transaction: Transaction
      ): Promise<BlockResult | null> => {
        const operationSnap = await transaction.get(operationRef)

        if (!operationSnap.exists) {
          return null
        }

        const operation = operationSnap.data()!

        if (
          operation.userId !== userId ||
          operation.targetUserId !== targetUserId ||
          operation.blocked !== desiredBlocked
        ) {
          throw new HttpsError(
            "invalid-argument",
            "Request ID belongs to another operation."
          )
        }

        return {
          targetUserId,
          isBlocked: operation.blocked,
          changed: operation.changed,
          alreadyCompleted: true,
        }
      }

      const perform = async (
        transaction: Transaction,
        day: string
      ): Promise<BlockResult> => {
        const [
          userSnap,
          targetUserSnap,
          blockedSnap,
          blockedBySnap,
          followingSnap,
          followerSnap,
          reverseFollowingSnap,
          reverseFollowerSnap,
        ] = await Promise.all([
          transaction.get(userRef),
          transaction.get(targetUserRef),
          transaction.get(blockedRef),
          transaction.get(blockedByRef),
          transaction.get(followingRef),
          transaction.get(followerRef),
          transaction.get(reverseFollowingRef),
          transaction.get(reverseFollowerRef),
        ])

        if (!userSnap.exists) {
          throw new HttpsError(
            "not-found",
            "User profile not found."
          )
        }

        if (desiredBlocked && !targetUserSnap.exists) {
          throw new HttpsError(
            "not-found",
            "Target user not found."
          )
        }

        const user = userSnap.data()!
        const targetUser = targetUserSnap.data() || {}

        const userUpdates: Record<string, number | FieldValue> = {}
        const targetUpdates: Record<string, number | FieldValue> = {}

        const currentlyBlocked = blockedSnap.exists

        let changed =
          blockedSnap.exists !== desiredBlocked ||
          blockedBySnap.exists !== desiredBlocked

        if (desiredBlocked) {
          if (!blockedSnap.exists) {
            transaction.create(blockedRef, {
              userId: targetUserId,
              username: targetUser.username || "User",
              profileImageUrl:
                targetUser.profileImage ||
                targetUser.profileImageUrl ||
                "",
              blockedAt: FieldValue.serverTimestamp(),
            })
          }

          if (!blockedBySnap.exists) {
            transaction.create(blockedByRef, {
              userId,
              blockedAt: FieldValue.serverTimestamp(),
            })
          }

          if (followingSnap.exists) {
            transaction.delete(followingRef)

            userUpdates["stats.followingCount"] = Math.max(
              0,
              normalizeCount(user.stats?.followingCount) - 1
            )

            changed = true
          }

          if (followerSnap.exists) {
            transaction.delete(followerRef)

            targetUpdates["stats.followersCount"] = Math.max(
              0,
              normalizeCount(targetUser.stats?.followersCount) - 1
            )

            changed = true
          }

          if (reverseFollowingSnap.exists) {
            transaction.delete(reverseFollowingRef)

            targetUpdates["stats.followingCount"] = Math.max(
              0,
              normalizeCount(targetUser.stats?.followingCount) - 1
            )

            changed = true
          }

          if (reverseFollowerSnap.exists) {
            transaction.delete(reverseFollowerRef)

            userUpdates["stats.followersCount"] = Math.max(
              0,
              normalizeCount(user.stats?.followersCount) - 1
            )

            changed = true
          }

          if (changed) {
            transaction.delete(notificationRef)
            transaction.delete(reverseNotificationRef)
          }
        } else {
          if (blockedSnap.exists) {
            transaction.delete(blockedRef)
          }

          if (blockedBySnap.exists) {
            transaction.delete(blockedByRef)
          }
        }

        if (currentlyBlocked !== desiredBlocked) {
          userUpdates["stats.blockedCount"] = Math.max(
            0,
            normalizeCount(user.stats?.blockedCount) +
              (desiredBlocked ? 1 : -1)
          )
        }

        if (Object.keys(userUpdates).length > 0) {
          transaction.update(userRef, {
            ...userUpdates,
            updatedAt: FieldValue.serverTimestamp(),
          })
        }

        if (Object.keys(targetUpdates).length > 0) {
          transaction.update(targetUserRef, {
            ...targetUpdates,
            updatedAt: FieldValue.serverTimestamp(),
          })
        }

        if (changed || !desiredBlocked) {
          transaction.create(operationRef, {
            userId,
            targetUserId,
            requestId,
            blocked: desiredBlocked,
            changed,
            day,
            createdAt: FieldValue.serverTimestamp(),
          })
        }

        return {
          targetUserId,
          isBlocked: desiredBlocked,
          changed,
          alreadyCompleted: false,
        }
      }

      if (desiredBlocked) {
        return await db.runTransaction(async (transaction) => {
          const previousResult = await readCompleted(transaction)

          if (previousResult !== null) {
            return previousResult
          }

          const day = new Date().toISOString().slice(0, 10)

          return perform(transaction, day)
        })
      }

      return await executeDailyActions<BlockResult>({
        userId,
        actions: ["block"],
        requestId,
        readCompleted,
        perform,
      })
    } catch (error) {
      if (error instanceof HttpsError) {
        throw error
      }

      if (error instanceof RateLimitError) {
        if (error.code === "limit-exceeded") {
          throw new HttpsError(
            "resource-exhausted",
            "You've reached your daily unblock limit. Try again tomorrow."
          )
        }

        throw new HttpsError(
          "invalid-argument",
          error.message
        )
      }

      logger.error("setUserBlocked failed", error)

      throw new HttpsError(
        "internal",
        "Unable to update block status."
      )
    }
  }
)