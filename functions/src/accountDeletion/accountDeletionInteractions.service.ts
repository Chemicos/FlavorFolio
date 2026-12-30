import { FieldValue, getFirestore, type DocumentReference } from "firebase-admin/firestore"
import {
  assertCleanupJob,
  createBudget,
  drainQuery,
  isValidId,
  normalizeCount,
} from "./accountDeletionShared.service"

type Relation = "following" | "followers" | "blockedUsers" | "blockedBy"

const relations: Relation[] = ["following", "followers", "blockedUsers", "blockedBy"]
const reciprocal: Record<Relation, Relation> = {
  following: "followers",
  followers: "following",
  blockedUsers: "blockedBy",
  blockedBy: "blockedUsers",
}
const otherCount: Record<Relation, string | null> = {
  following: "followersCount",
  followers: "followingCount",
  blockedUsers: null,
  blockedBy: "blockedCount",
}

async function unlinkRelation(userId: string, peerId: string, relation: Relation) {
  if (!isValidId(peerId)) throw new Error("Invalid social relation ID.")

  const db = getFirestore()
  const userRef = db.collection("users").doc(userId)
  const peerRef = db.collection("users").doc(peerId)
  const ownRef = userRef.collection(relation).doc(peerId)
  const otherRef = peerRef.collection(reciprocal[relation]).doc(userId)

  await db.runTransaction(async (transaction) => {
    const [own, other, peer] = await Promise.all([
      transaction.get(ownRef),
      transaction.get(otherRef),
      transaction.get(peerRef),
    ])

    if (own.exists) transaction.delete(ownRef)
    if (other.exists) transaction.delete(otherRef)

    const countField = otherCount[relation]
    if (other.exists && peer.exists && peerId !== userId && countField) {
      transaction.update(peerRef, {
        [`stats.${countField}`]: Math.max(0, normalizeCount(peer.data()?.stats?.[countField]) - 1),
        updatedAt: FieldValue.serverTimestamp(),
      })
    }

    if (relation === "following") {
      transaction.delete(peerRef.collection("notifications").doc(`follow_${userId}`))
    }
    if (relation === "followers") {
      transaction.delete(userRef.collection("notifications").doc(`follow_${peerId}`))
    }
  })
}

type ContentInteraction = "savedRecipes" | "savedReels" | "likedReels"

async function removeContentInteraction(reference: DocumentReference, kind: ContentInteraction) {
  const db = getFirestore()
  const contentId = reference.id
  if (!isValidId(contentId)) throw new Error("Invalid content reference.")

  const isRecipe = kind === "savedRecipes"
  const countField = kind === "likedReels" ? "likesCount" : "savesCount"
  const contentRef = db.collection(isRecipe ? "recipes" : "reels").doc(contentId)

  await db.runTransaction(async (transaction) => {
    const [interaction, content] = await Promise.all([
      transaction.get(reference),
      transaction.get(contentRef),
    ])
    if (!interaction.exists) return

    transaction.delete(reference)
    if (!content.exists) return

    const data = content.data()!
    const currentCount = normalizeCount(isRecipe
      ? data.stats?.[countField]
      : data[countField] ?? data.stats?.[countField])
    const nextCount = Math.max(0, currentCount - 1)

    transaction.update(contentRef, isRecipe
      ? { [`stats.${countField}`]: nextCount }
      : {
          [countField]: nextCount,
          [`stats.${countField}`]: nextCount,
          updatedAt: FieldValue.serverTimestamp(),
        })
  })
}

async function removeRating(reference: DocumentReference, userId: string) {
  const db = getFirestore()
  const recipeRef = reference.parent.parent
  if (!recipeRef || recipeRef.parent.path !== "recipes" || reference.id !== userId) {
    throw new Error("Invalid rating reference.")
  }

  await db.runTransaction(async (transaction) => {
    const [rating, recipe] = await Promise.all([
      transaction.get(reference),
      transaction.get(recipeRef),
    ])
    if (!rating.exists) return

    if (!recipe.exists) {
      transaction.delete(reference)
      return
    }

    const value = rating.data()?.value
    const stats = recipe.data()?.stats || {}
    const count = stats.ratingsCount
    const sum = stats.ratingsSum

    if (!Number.isSafeInteger(value) || value < 1 || value > 5 ||
        !Number.isSafeInteger(count) || count < 1 ||
        !Number.isSafeInteger(sum) || sum < value ||
        sum - value < count - 1 || sum - value > 5 * (count - 1)) {
      throw new Error(`Rating counters require reconciliation: ${recipeRef.path}`)
    }

    const nextCount = count - 1
    const nextSum = sum - value

    transaction.delete(reference)
    transaction.update(recipeRef, {
      "stats.ratingsCount": nextCount,
      "stats.ratingsSum": nextSum,
      "stats.averageRating": nextCount ? nextSum / nextCount : 0,
    })
  })
}

async function removeReaction(reference: DocumentReference, userId: string) {
  const db = getFirestore()
  await db.runTransaction(async (transaction) => {
    const reaction = await transaction.get(reference)
    if (!reaction.exists) return

    const data = reaction.data()!
    if (data.userId !== userId || !isValidId(data.recipeId) || !isValidId(data.commentId) ||
        (data.type !== "like" && data.type !== "dislike")) {
      throw new Error("Invalid comment reaction.")
    }

    const commentRef = db.collection("recipes").doc(data.recipeId).collection("comments").doc(data.commentId)
    const comment = await transaction.get(commentRef)

    transaction.delete(reference)
    if (!comment.exists || comment.data()?.isDeleted === true) return

    const field = data.type === "like" ? "likesCount" : "dislikesCount"
    const commentData = comment.data()!
    transaction.update(commentRef, {
      [field]: Math.max(0, normalizeCount(commentData[field]) - 1),
      updatedAt: FieldValue.serverTimestamp(),
    })

    if (isValidId(commentData.userId)) {
      transaction.delete(db.collection("users").doc(commentData.userId)
        .collection("notifications").doc(`reaction_${data.commentId}_${userId}`))
    }
  })
}

export async function cleanupAccountInteractions(userId: string, maxItems = 100): Promise<boolean> {
  await assertCleanupJob(userId)
  const db = getFirestore()
  const userRef = db.collection("users").doc(userId)
  const budget = createBudget(maxItems)

  for (const relation of relations) {
    if (!(await drainQuery(userRef.collection(relation), budget, async (document) => {
      await unlinkRelation(userId, document.id, relation)
    }))) return false

    const reverse = reciprocal[relation]
    if (!(await drainQuery(db.collectionGroup(reverse).where("userId", "==", userId), budget, async (document) => {
      const peerRef = document.ref.parent.parent
      if (!peerRef || peerRef.parent.path !== "users" || document.id !== userId) {
        throw new Error("Invalid reciprocal social reference.")
      }
      await unlinkRelation(userId, peerRef.id, relation)
    }))) return false
  }

  const kinds: ContentInteraction[] = ["savedRecipes", "savedReels", "likedReels"]
  for (const kind of kinds) {
    if (!(await drainQuery(userRef.collection(kind), budget, async (document) => {
      await removeContentInteraction(document.ref, kind)
    }))) return false
  }

  if (!(await drainQuery(db.collectionGroup("ratings").where("userId", "==", userId), budget, async (document) => {
    await removeRating(document.ref, userId)
  }))) return false

  return drainQuery(db.collection("commentReactions").where("userId", "==", userId), budget, async (document) => {
    await removeReaction(document.ref, userId)
  })
}
