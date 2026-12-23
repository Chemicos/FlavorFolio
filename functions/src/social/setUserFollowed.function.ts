import { FieldValue, getFirestore } from "firebase-admin/firestore"
import { logger } from "firebase-functions"
import { HttpsError, onCall } from "firebase-functions/v2/https"
import {
  executeDailyActions,
  RateLimitError,
} from "../services/rateLimiter.service"
import { requireVerifiedUser } from "../utils/requireVerifiedUser"

const REGION = "europe-west1"

type FollowInput = {
  targetUserId: string
  followed: boolean
  requestId: string
}

type FollowResult = {
  targetUserId: string
  isFollowing: boolean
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

export const setUserFollowed = onCall(
  {
    region: REGION,
    enforceAppCheck: false,
  },
  async (request): Promise<FollowResult> => {
    try {
      const userId = requireVerifiedUser(request)

      const input = request.data as Partial<FollowInput> | null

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

      if (typeof input.followed !== "boolean") {
        throw new HttpsError(
          "invalid-argument",
          "followed must be a boolean."
        )
      }

      if (userId === targetUserId) {
        throw new HttpsError(
          "invalid-argument",
          "You cannot follow yourself."
        )
      }

      const desiredFollowed = input.followed
      const db = getFirestore()

      const userRef = db.collection("users").doc(userId)

      const targetUserRef = db
        .collection("users")
        .doc(targetUserId)

      const followingRef = userRef
        .collection("following")
        .doc(targetUserId)

      const followerRef = targetUserRef
        .collection("followers")
        .doc(userId)

      const blockedRef = userRef
        .collection("blockedUsers")
        .doc(targetUserId)

      const targetBlockedRef = targetUserRef
        .collection("blockedUsers")
        .doc(userId)

      const blockedByRef = userRef
        .collection("blockedBy")
        .doc(targetUserId)

      const targetBlockedByRef = targetUserRef
        .collection("blockedBy")
        .doc(userId)

      const notificationRef = targetUserRef
        .collection("notifications")
        .doc(`follow_${userId}`)

      const operationRef = db
        .collection("userFollowOperations")
        .doc(requestId)

      return await executeDailyActions<FollowResult>({
        userId,
        actions: ["follow"],
        requestId,

        readCompleted: async (transaction) => {
          const operationSnap = await transaction.get(operationRef)

          if (!operationSnap.exists) {
            return null
          }

          const operation = operationSnap.data()!

          if (
            operation.userId !== userId ||
            operation.targetUserId !== targetUserId ||
            operation.followed !== desiredFollowed
          ) {
            throw new HttpsError(
              "invalid-argument",
              "Request ID belongs to another operation."
            )
          }

          return {
            targetUserId,
            isFollowing: operation.followed,
            changed: operation.changed,
            alreadyCompleted: true,
          }
        },

        perform: async (transaction, day) => {
          const [
            userSnap,
            targetUserSnap,
            followingSnap,
            followerSnap,
            blockedSnap,
            targetBlockedSnap,
            blockedBySnap,
            targetBlockedBySnap,
          ] = await Promise.all([
            transaction.get(userRef),
            transaction.get(targetUserRef),
            transaction.get(followingRef),
            transaction.get(followerRef),
            transaction.get(blockedRef),
            transaction.get(targetBlockedRef),
            transaction.get(blockedByRef),
            transaction.get(targetBlockedByRef),
          ])

          if (!userSnap.exists || !targetUserSnap.exists) {
            throw new HttpsError(
              "not-found",
              "User profile not found."
            )
          }

          if (
            desiredFollowed &&
            (
              blockedSnap.exists ||
              targetBlockedSnap.exists ||
              blockedBySnap.exists ||
              targetBlockedBySnap.exists
            )
          ) {
            throw new HttpsError(
              "permission-denied",
              "You cannot follow this user."
            )
          }

          const user = userSnap.data()!
          const targetUser = targetUserSnap.data()!

          const currentlyFollowing = followingSnap.exists
          const currentlyFollower = followerSnap.exists

          const changed =
            currentlyFollowing !== desiredFollowed ||
            currentlyFollower !== desiredFollowed

          const username = user.username || "User"

          const targetUsername =
            targetUser.username || "User"

          const profileImage =
            user.profileImage ||
            user.profileImageUrl ||
            ""

          const targetProfileImage =
            targetUser.profileImage ||
            targetUser.profileImageUrl ||
            ""

          const followingCount = normalizeCount(
            user.stats?.followingCount
          )

          const followersCount = normalizeCount(
            targetUser.stats?.followersCount
          )

          if (desiredFollowed) {
            if (!currentlyFollowing) {
              transaction.create(followingRef, {
                userId: targetUserId,
                username: targetUsername,
                profileImageUrl: targetProfileImage,
                followedAt: FieldValue.serverTimestamp(),
              })

              transaction.update(userRef, {
                "stats.followingCount": followingCount + 1,
                updatedAt: FieldValue.serverTimestamp(),
              })
            }

            if (!currentlyFollower) {
              transaction.create(followerRef, {
                userId,
                username,
                profileImageUrl: profileImage,
                followedAt: FieldValue.serverTimestamp(),
              })

              transaction.update(targetUserRef, {
                "stats.followersCount": followersCount + 1,
                updatedAt: FieldValue.serverTimestamp(),
              })
            }

            if (changed) {
              transaction.set(notificationRef, {
                type: "user_followed",
                recipientUserId: targetUserId,
                actorUserId: userId,
                actorUsername: username,
                actorProfileImage: profileImage,
                title: "New follower",
                message: `${username} started following you.`,
                read: false,
                createdAt: FieldValue.serverTimestamp(),
              })
            }
          } else {
            if (currentlyFollowing) {
              transaction.delete(followingRef)

              transaction.update(userRef, {
                "stats.followingCount": Math.max(
                  0,
                  followingCount - 1
                ),
                updatedAt: FieldValue.serverTimestamp(),
              })
            }

            if (currentlyFollower) {
              transaction.delete(followerRef)

              transaction.update(targetUserRef, {
                "stats.followersCount": Math.max(
                  0,
                  followersCount - 1
                ),
                updatedAt: FieldValue.serverTimestamp(),
              })
            }

            transaction.delete(notificationRef)
          }

          transaction.create(operationRef, {
            userId,
            targetUserId,
            requestId,
            followed: desiredFollowed,
            changed,
            day,
            createdAt: FieldValue.serverTimestamp(),
          })

          return {
            targetUserId,
            isFollowing: desiredFollowed,
            changed,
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

      logger.error("setUserFollowed failed", error)

      throw new HttpsError(
        "internal",
        "Unable to update follow status."
      )
    }
  }
)