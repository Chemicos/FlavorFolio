import { DocumentReference, FieldValue, getFirestore, Query, QueryDocumentSnapshot, Timestamp } from "firebase-admin/firestore"
import { HttpsError } from "firebase-functions/v2/https"
import { collectRecipeImagePaths } from "../recipes/recipeImagePaths.service"
import { getStorage } from "firebase-admin/storage"
import { logger } from "firebase-functions"
import { assertAccountNotDeleting } from "../utils/accountDeletionGuard"


type ContentKind = "recipe" | "reel"

type DeletionJob = {
  kind: ContentKind
  contentId: string
  ownerId: string
  requestedBy: string
  mediaPaths: string[]
  status: string
  attempts: number
  nextAttemptAt?: number
}

const MAX_ATTEMPTS = 3
const LEASE_MS = 15 * 60 * 1000
const RETRY_DELAY_MS = 30 * 60 * 1000

function isValidId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[a-zA-Z0-9_-]{1,128}$/.test(value)
  )
}

function normalizeCount(value: unknown): number {
  return typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value >= 0
    ? value
    : 0
}

async function enqueueContentDeletion({
  kind,
  contentId,
  actorUserId,
  accountCleanup = false,
}: {
  kind: ContentKind
  contentId: unknown
  actorUserId: string
  accountCleanup?: boolean
}) {
  if (!isValidId(contentId)) {
    throw new HttpsError(
      "invalid-argument",
      `Invalid ${kind} ID.`
    )
  }

  const db = getFirestore()

  const contentRef = db
    .collection(kind === "recipe" ? "recipes" : "reels")
    .doc(contentId)

  const actorRef = db.collection("users").doc(actorUserId)

  const jobRef = db
    .collection("contentDeletionJobs")
    .doc(`${kind}_${contentId}`)

  return db.runTransaction(async (transaction) => {
    if (!accountCleanup) {
      await assertAccountNotDeleting(actorUserId, transaction)
    }

    const [actorSnap, contentSnap, jobSnap, accountJobSnap] =
      await Promise.all([
        transaction.get(actorRef),
        transaction.get(contentRef),
        transaction.get(jobRef),
        accountCleanup
          ? transaction.get(db.collection("accountDeletionJobs").doc(actorUserId))
          : Promise.resolve(null),
      ])

    if (accountCleanup) {
      if (!accountJobSnap?.exists ||
          accountJobSnap.data()?.userId !== actorUserId ||
          accountJobSnap.data()?.status !== "processing") {
        throw new HttpsError("failed-precondition", "Account deletion job is not processing.")
      }
    } else if (!actorSnap.exists) {
      throw new HttpsError("permission-denied", "User profile not found.")
    }

    const actor = actorSnap.data()
    const isAdmin = !accountCleanup && (
      actor?.admin === true || actor?.role === "admin"
    )

    if (jobSnap.exists) {
      const job = jobSnap.data() as DeletionJob

      if (job.ownerId !== actorUserId && !isAdmin) {
        throw new HttpsError(
          "permission-denied",
          "You cannot delete this content."
        )
      }

      if (contentSnap.exists) {
        throw new HttpsError("failed-precondition", "Content document unexpectedly exists.")
      }

      return {
        contentId,
        jobId: jobRef.id,
        status: job.status,
        alreadyRequested: true,
      }
    }

    if (!contentSnap.exists) {
      throw new HttpsError(
        "not-found",
        `${kind} not found.`
      )
    }

    const content = contentSnap.data()!
    const ownerId = content.userId

    if (!isValidId(ownerId)) {
      throw new HttpsError(
        "failed-precondition",
        "Invalid content owner."
      )
    }

    if (ownerId !== actorUserId && !isAdmin) {
      throw new HttpsError(
        "permission-denied",
        "You cannot delete this content."
      )
    }

    const mediaPaths =
      kind === "recipe"
        ? [...collectRecipeImagePaths(content)]
        : [`reel_uploads/${ownerId}/${contentId}/video`]

    transaction.create(jobRef, {
      kind,
      contentId,
      ownerId,
      requestedBy: actorUserId,
      mediaPaths,
      status: "pending",
      attempts: 0,
      nextAttemptAt: Date.now(),
      createdAt: FieldValue.serverTimestamp(),
    })

    transaction.delete(contentRef)

    return {
      contentId,
      jobId: jobRef.id,
      status: "pending",
      alreadyRequested: false,
    }
  })
}

export async function requestContentDeletion(input: {
  kind: ContentKind
  contentId: unknown
  actorUserId: string
}) {
  return enqueueContentDeletion({
    kind: input.kind,
    contentId: input.contentId,
    actorUserId: input.actorUserId,
  })
}

export async function requestOwnedContentDeletionForAccount(input: {
  kind: ContentKind
  contentId: string
  ownerId: string
}) {
  return enqueueContentDeletion({
    kind: input.kind,
    contentId: input.contentId,
    actorUserId: input.ownerId,
    accountCleanup: true,
  })
}

async function drainQuery(
  query: Query,
  handler: (
    snapshot: QueryDocumentSnapshot
  ) => Promise<void>
) {
  while (true) {
    const snapshot = await query.limit(100).get()

    if (snapshot.empty) return

    for (const document of snapshot.docs) {
      await handler(document)
    }
  }
}

async function deleteSavedRecipeReference(
  reference: DocumentReference
) {
  const db = getFirestore()
  const userRef = reference.parent.parent

  if (
    !userRef ||
    userRef.parent.path !== "users"
  ) {
    throw new Error("Invalid saved recipe reference.")
  }

  await db.runTransaction(async (transaction) => {
    const [savedSnap, userSnap] = await Promise.all([
      transaction.get(reference),
      transaction.get(userRef),
    ])

    if (!savedSnap.exists) return

    transaction.delete(reference)

    if (!userSnap.exists) return

    const currentCount = normalizeCount(
      userSnap.data()?.stats?.savedRecipesCount
    )

    transaction.update(userRef, {
      "stats.savedRecipesCount":
        Math.max(0, currentCount - 1),
    })
  })
}

async function deleteRecipeReferences(
  recipeId: string
) {
  const db = getFirestore()

  await drainQuery(
    db.collectionGroup("savedRecipes")
      .where("recipeId", "==", recipeId),
    async (snapshot) => {
      await deleteSavedRecipeReference(snapshot.ref)
    }
  )

  await drainQuery(
    db.collection("commentReactions")
      .where("recipeId", "==", recipeId),
    async (snapshot) => {
      const reaction = snapshot.data()

      const batch = db.batch()

      batch.delete(snapshot.ref)

      if (
        isValidId(reaction.commentId) &&
        isValidId(reaction.userId)
      ) {
        const commentSnap = await db
          .collection("recipes")
          .doc(recipeId)
          .collection("comments")
          .doc(reaction.commentId)
          .get()

        const commentOwnerId =
          commentSnap.data()?.userId

        if (isValidId(commentOwnerId)) {
          batch.delete(
            db.collection("users")
              .doc(commentOwnerId)
              .collection("notifications")
              .doc(
                `reaction_${reaction.commentId}_${reaction.userId}`
              )
          )
        }
      }

      await batch.commit()
    }
  )

  await drainQuery(
    db.collectionGroup("notifications")
      .where("recipeId", "==", recipeId),
    async (snapshot) => {
      await snapshot.ref.delete()
    }
  )
}

async function deleteReelReferences(
  reelId: string
) {
  const db = getFirestore()

  await drainQuery(
    db.collectionGroup("savedReels")
      .where("reelId", "==", reelId),
    async (snapshot) => {
      await snapshot.ref.delete()
    }
  )

  await drainQuery(
    db.collectionGroup("likedReels")
      .where("reelId", "==", reelId),
    async (snapshot) => {
      await snapshot.ref.delete()
    }
  )

  await drainQuery(
    db.collectionGroup("notifications")
      .where("reelId", "==", reelId),
    async (snapshot) => {
      await snapshot.ref.delete()
    }
  )
}

async function removeSharedContent(
  kind: ContentKind,
  contentId: string
) {
  const db = getFirestore()

  const field =
    kind === "recipe"
      ? "recipe.recipeId"
      : "reel.reelId"

  const text =
    kind === "recipe"
      ? "This recipe is no longer available."
      : "This reel is no longer available."

  await drainQuery(
    db.collectionGroup("messages")
      .where(field, "==", contentId),

    async (snapshot) => {
      const conversationRef =
        snapshot.ref.parent.parent

      if (!conversationRef) {
        throw new Error("Invalid conversation reference.")
      }

      await db.runTransaction(async (transaction) => {
        const [messageSnap, conversationSnap] =
          await Promise.all([
            transaction.get(snapshot.ref),
            transaction.get(conversationRef),
          ])

        if (!messageSnap.exists) return

        const message = messageSnap.data()!

        const sharedId =
          kind === "recipe"
            ? message.recipe?.recipeId
            : message.reel?.reelId

        if (sharedId !== contentId) return

        const lastMessage =
          conversationSnap.data()?.lastMessage

        const isLastMessage =
          lastMessage?.type === kind &&
          lastMessage?.senderId === message.senderId &&
          lastMessage?.createdAt instanceof Timestamp &&
          message.createdAt instanceof Timestamp &&
          lastMessage.createdAt.isEqual(message.createdAt)

        transaction.update(snapshot.ref, {
          type: "text",
          text: message.isDeleted ? "" : text,
          [kind]: FieldValue.delete(),
        })

        if (conversationSnap.exists && isLastMessage) {
          transaction.update(conversationRef, {
            "lastMessage.type": "text",
            "lastMessage.text": text,
          })
        }
      })
    }
  )
}

async function canDeleteMediaPath(
  job: DeletionJob,
  path: string
): Promise<boolean> {
  const segments = path.split("/")

  if (
    segments.some(
      (segment) =>
        !segment ||
        segment === "." ||
        segment === ".." ||
        segment.includes("\\")
    )
  ) {
    return false
  }

  if (job.kind === "reel") {
    return path ===
      `reel_uploads/${job.ownerId}/${job.contentId}/video`
  }

  if (
    segments[0] !== "recipe_uploads" &&
    segments[0] !== "recipe_edit_uploads"
  ) {
    return false
  }

  if (segments[1] !== job.ownerId) {
    return false
  }

  const validMain =
    segments.length === 5 &&
    segments[3] === "main"

  const validStep =
    segments.length === 6 &&
    segments[3] === "steps" &&
    /^\d+$/.test(segments[4])

  if (!validMain && !validStep) return false

  if (segments[0] === "recipe_uploads") {
    return segments[2] === job.contentId
  }

  const sessionSnap = await getFirestore()
    .collection("recipeEditSessions")
    .doc(segments[2])
    .get()

  const session = sessionSnap.data()

  return (
    session?.userId === job.ownerId &&
    session?.recipeId === job.contentId
  )
}

async function cleanupContentMedia(
  job: DeletionJob
): Promise<string[]> {
  const db = getFirestore()
  const bucket = getStorage().bucket()

  const protectedPaths = new Set<string>()

  const deletePath = async (path: string) => {
    const allowed = await canDeleteMediaPath(job, path)

    if (!allowed) {
      protectedPaths.add(path)
      return false
    }

    await bucket.file(path).delete({
      ignoreNotFound: true,
    })

    return true
  }

  for (const path of job.mediaPaths) {
    await deletePath(path)
  }

  if (job.kind === "recipe") {
    const cleanupJobs = await db
      .collection("recipeImageCleanupJobs")
      .where("recipeId", "==", job.contentId)
      .get()

    for (const cleanupDoc of cleanupJobs.docs) {
      const cleanup = cleanupDoc.data()

      if (
        cleanup.userId !== job.ownerId ||
        typeof cleanup.imagePath !== "string"
      ) {
        continue
      }

      const deleted = await deletePath(cleanup.imagePath)

      if (deleted) {
        await cleanupDoc.ref.delete()
      }
    }
  }

  return [...protectedPaths]
}

export async function processContentDeletionJob(
  jobId: string
) {
  const db = getFirestore()

  const jobRef = db
    .collection("contentDeletionJobs")
    .doc(jobId)

  const claimedJob = await db.runTransaction(
    async (transaction) => {
      const snapshot = await transaction.get(jobRef)

      if (!snapshot.exists) return null

      const job = snapshot.data() as DeletionJob
      const now = Date.now()

      if (
        job.status !== "pending" &&
        job.status !== "processing"
      ) {
        return null
      }

      if ((job.nextAttemptAt ?? 0) > now) {
        return null
      }

      if (job.attempts >= MAX_ATTEMPTS) {
        transaction.update(jobRef, {
          status: "failed",
          nextAttemptAt: FieldValue.delete(),
        })

        return null
      }

      const attempts = job.attempts + 1

      transaction.update(jobRef, {
        status: "processing",
        attempts,
        nextAttemptAt: now + LEASE_MS,
        startedAt: FieldValue.serverTimestamp(),
      })

      return {
        ...job,
        attempts,
      }
    }
  )

  if (!claimedJob) return

  try {
    const { kind, contentId } = claimedJob

    const contentRef = db
      .collection(kind === "recipe" ? "recipes" : "reels")
      .doc(contentId)

    const contentSnap = await contentRef.get()

    if (contentSnap.exists) {
      throw new Error(
        "Content document unexpectedly exists."
      )
    }

    if (kind === "recipe") {
      await deleteRecipeReferences(contentId)
    } else {
      await deleteReelReferences(contentId)
    }

    await removeSharedContent(kind, contentId)

    await db.recursiveDelete(contentRef)

    const protectedPaths =
      await cleanupContentMedia(claimedJob)

    await jobRef.update({
      status: protectedPaths.length
        ? "completed_with_warnings"
        : "completed",
      protectedMediaPaths: protectedPaths,
      completedAt: FieldValue.serverTimestamp(),
      lastError: null,
      nextAttemptAt: FieldValue.delete(),
    })
  } catch (error) {
    logger.error("Content deletion failed", {
      jobId,
      error,
    })

    const failed =
      claimedJob.attempts >= MAX_ATTEMPTS

    await jobRef.update({
      status: failed ? "failed" : "pending",
      lastError:
        error instanceof Error
          ? error.message
          : String(error),
      nextAttemptAt: failed
        ? FieldValue.delete()
        : Date.now() + RETRY_DELAY_MS,
    })
  }
}