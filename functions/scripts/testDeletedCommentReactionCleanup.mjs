import { randomUUID } from "node:crypto"
import {
  initializeApp,
  getApps,
} from "firebase-admin/app"
import {
  FieldValue,
  getFirestore,
} from "firebase-admin/firestore"

const PROJECT_ID = "flavorfolio-eaecb"

if (
  process.env.FIRESTORE_EMULATOR_HOST !== "127.0.0.1:8080" &&
  process.env.FIRESTORE_EMULATOR_HOST !== "localhost:8080"
) {
  throw new Error(
    "Refusing to run outside the local Firestore Emulator."
  )
}

if (getApps().length === 0) {
  initializeApp({ projectId: PROJECT_ID })
}

const db = getFirestore()
const suffix = randomUUID().slice(0, 8)

const recipeId = `cleanup-recipe-${suffix}`
const ownerId = `cleanup-owner-${suffix}`
const actorId = `cleanup-actor-${suffix}`

const recipeRef = db.collection("recipes").doc(recipeId)
const commentsRef = recipeRef.collection("comments")

const sleep = (ms) =>
  new Promise((resolve) => setTimeout(resolve, ms))

async function waitUntilDeleted(ref, label) {
  for (let attempt = 0; attempt < 40; attempt++) {
    const snapshot = await ref.get()

    if (!snapshot.exists) {
      console.log(`PASS: ${label}`)
      return
    }

    await sleep(250)
  }

  throw new Error(`FAIL: ${label} was not deleted`)
}

async function seedReaction(commentRef) {
  const commentId = commentRef.id

  const reactionRef = db
    .collection("commentReactions")
    .doc(`${recipeId}_${commentId}_${actorId}`)

  const notificationRef = db
    .collection("users")
    .doc(ownerId)
    .collection("notifications")
    .doc(`reaction_${commentId}_${actorId}`)

  await reactionRef.set({
    recipeId,
    commentId,
    userId: actorId,
    type: "like",
    createdAt: FieldValue.serverTimestamp(),
  })

  await notificationRef.set({
    type: "comment_like",
    recipientUserId: ownerId,
    actorUserId: actorId,
    recipeId,
    commentId,
    read: false,
    createdAt: FieldValue.serverTimestamp(),
  })

  return { reactionRef, notificationRef }
}

async function run() {
  await recipeRef.set({
    userId: ownerId,
    title: "Comment cleanup test",
    status: "published",
    visibility: "public",
  })

  // =====================================================
  // TEST A — SOFT DELETE
  // =====================================================

  const rootRef = commentsRef.doc(`soft-${suffix}`)

  await rootRef.set({
    userId: ownerId,
    username: "TestOwner",
    comment: "Original comment",
    parentCommentId: null,
    repliesCount: 1,
    likesCount: 1,
    dislikesCount: 0,
    isDeleted: false,
    createdAt: FieldValue.serverTimestamp(),
  })

  const softReaction = await seedReaction(rootRef)

  await rootRef.update({
    comment: "",
    userId: "",
    username: "Deleted user",
    profileImage: "",
    isDeleted: true,
    likesCount: 0,
    dislikesCount: 0,
    deletedAt: FieldValue.serverTimestamp(),
  })

  await waitUntilDeleted(
    softReaction.reactionRef,
    "Soft Delete removes reaction"
  )

  await waitUntilDeleted(
    softReaction.notificationRef,
    "Soft Delete removes notification"
  )

  const rootAfter = await rootRef.get()

  if (
    !rootAfter.exists ||
    rootAfter.data()?.isDeleted !== true
  ) {
    throw new Error(
      "FAIL: Soft-deleted parent was not preserved"
    )
  }

  console.log("PASS: Soft Delete preserves parent placeholder")

  // =====================================================
  // TEST B — HARD DELETE
  // =====================================================

  const replyRef = commentsRef.doc(`hard-${suffix}`)

  await replyRef.set({
    userId: ownerId,
    username: "TestOwner",
    comment: "Reply to delete",
    parentCommentId: rootRef.id,
    likesCount: 1,
    dislikesCount: 0,
    isDeleted: false,
    createdAt: FieldValue.serverTimestamp(),
  })

  const hardReaction = await seedReaction(replyRef)

  await replyRef.delete()

  await waitUntilDeleted(
    hardReaction.reactionRef,
    "Hard Delete removes reaction"
  )

  await waitUntilDeleted(
    hardReaction.notificationRef,
    "Hard Delete removes notification"
  )

  console.log("\nALL COMMENT REACTION CLEANUP TESTS PASSED")
}

try {
  await run()
} finally {
  await db.terminate()
}