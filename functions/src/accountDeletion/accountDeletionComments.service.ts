import { createHash } from "node:crypto"
import { FieldValue, Timestamp, getFirestore, type DocumentReference } from "firebase-admin/firestore"
import {
  assertCleanupJob,
  createBudget,
  drainQuery,
  isValidId,
  normalizeCount,
} from "./accountDeletionShared.service"

async function deleteAuthoredComment(reference: DocumentReference, userId: string) {
  const db = getFirestore()
  const contentRef = reference.parent.parent
  const kind = contentRef?.parent.path
  if (!contentRef || (kind !== "recipes" && kind !== "reels")) {
    throw new Error("Invalid comment parent.")
  }

  const taskRef = db.collection("accountDeletionJobs").doc(userId)
    .collection("commentCleanup")
    .doc(createHash("sha256").update(reference.path).digest("hex"))

  await db.runTransaction(async (transaction) => {
    const [comment, content] = await Promise.all([
      transaction.get(reference),
      transaction.get(contentRef),
    ])
    if (!comment.exists || comment.data()?.userId !== userId) return

    const data = comment.data()!
    const alreadyDeleted = data.isDeleted === true

    const parentId = data.parentCommentId
    const parentRef = kind === "recipes" && isValidId(parentId) && parentId !== reference.id
      ? contentRef.collection("comments").doc(parentId)
      : null

    const [parent, children] = await Promise.all([
      parentRef ? transaction.get(parentRef) : Promise.resolve(null),
      kind === "recipes" && !parentRef
        ? transaction.get(contentRef.collection("comments").where("parentCommentId", "==", reference.id).limit(1))
        : Promise.resolve(null),
    ])

    const keepPlaceholder = kind === "recipes" && !parentRef &&
      ((children?.size ?? 0) > 0 || normalizeCount(data.repliesCount) > 0)

    if (keepPlaceholder) {
      if (!(data.createdAt instanceof Timestamp)) throw new Error("Missing comment timestamp.")
      transaction.set(reference, {
        comment: "",
        createdAt: data.createdAt,
        parentCommentId: null,
        repliesCount: normalizeCount(data.repliesCount),
        userId: "",
        username: "Deleted user",
        profileImage: "",
        isDeleted: true,
        deletionReason: "account_deleted",
        deletedAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
        likesCount: 0,
        dislikesCount: 0,
      })
    } else {
      transaction.delete(reference)
      if (parentRef && parent?.exists) {
        transaction.update(parentRef, {
          repliesCount: Math.max(0, normalizeCount(parent.data()?.repliesCount) - 1),
          updatedAt: FieldValue.serverTimestamp(),
        })
      }
    }

    if (content.exists && !alreadyDeleted) {
      const contentData = content.data()!
      const count = normalizeCount(kind === "recipes"
        ? contentData.stats?.commentsCount
        : contentData.commentsCount ?? contentData.stats?.commentsCount)
      const nextCount = Math.max(0, count - 1)

      transaction.update(contentRef, kind === "recipes"
        ? { "stats.commentsCount": nextCount }
        : {
            commentsCount: nextCount,
            "stats.commentsCount": nextCount,
            updatedAt: FieldValue.serverTimestamp(),
          })
    }

    if (kind === "recipes") {
      transaction.set(taskRef, {
        recipeId: contentRef.id,
        commentId: reference.id,
      })
    }
  })
}

export async function cleanupAccountComments(userId: string, maxItems = 100): Promise<boolean> {
  await assertCleanupJob(userId)
  const db = getFirestore()
  const budget = createBudget(maxItems)

  if (!(await drainQuery(db.collectionGroup("comments").where("userId", "==", userId), budget, async (document) => {
    await deleteAuthoredComment(document.ref, userId)
  }))) return false

  if (!(await drainQuery(db.collectionGroup("comments").where("replyToUserId", "==", userId), budget, async (document) => {
    const parent = document.ref.parent.parent
    if (!parent || parent.parent.path !== "recipes") {
      throw new Error("Invalid reply reference.")
    }
    await db.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(document.ref)
      if (!snapshot.exists || snapshot.data()?.replyToUserId !== userId) return
      transaction.update(document.ref, {
        replyToUserId: "",
        replyToUsername: "Deleted user",
      })
    })
  }))) return false

  const tasksRef = db.collection("accountDeletionJobs").doc(userId).collection("commentCleanup")

  while (budget.remaining > 0) {
    const tasks = await tasksRef.limit(1).get()
    if (tasks.empty) return true

    const task = tasks.docs[0]
    const data = task.data()
    if (!isValidId(data.recipeId) || !isValidId(data.commentId)) {
      throw new Error("Invalid comment cleanup task.")
    }

    const finished = await drainQuery(db.collection("commentReactions")
      .where("recipeId", "==", data.recipeId)
      .where("commentId", "==", data.commentId), budget, async (document) => {
        const reactionUserId = document.data().userId
        const batch = db.batch()
        batch.delete(document.ref)
        if (isValidId(reactionUserId)) {
          batch.delete(db.collection("users").doc(userId).collection("notifications")
            .doc(`reaction_${data.commentId}_${reactionUserId}`))
        }
        await batch.commit()
      })

    if (!finished) return false
    await task.ref.delete()
    budget.remaining--
  }

  return false
}
