import {
  DocumentData,
  DocumentReference,
  FieldPath,
  FieldValue,
  getFirestore,
  Query,
} from "firebase-admin/firestore"
import { logger } from "firebase-functions"
import { onDocumentCreated } from "firebase-functions/v2/firestore"
import { buildRecipeKeywords } from "../utils/searchKeywords"

const REGION = "europe-west1"
const PAGE_SIZE = 100

async function syncCollection({
  query,
  userRef,
  username,
  profileImage,
  getUpdates,
  afterPage,
}: {
  query: Query
  userRef: DocumentReference
  username: string
  profileImage: string
  getUpdates: (data: DocumentData) => DocumentData | null
  afterPage?: (ids: string[]) => Promise<boolean>
}): Promise<boolean> {
  const db = getFirestore()

  let lastId: string | undefined

  while (true) {
    let pageQuery = query
      .orderBy(FieldPath.documentId())
      .limit(PAGE_SIZE)

    if (lastId) {
      pageQuery = pageQuery.startAfter(lastId)
    }

    const ids = await db.runTransaction(async (transaction) => {
      const userSnap = await transaction.get(userRef)

      if (
        !userSnap.exists ||
        userSnap.data()?.username !== username ||
        (userSnap.data()?.profileImage || "") !== profileImage
      ) {
        return null
      }

      const snapshot = await transaction.get(pageQuery)

      for (const document of snapshot.docs) {
        const updates = getUpdates(document.data())

        if (updates) {
          transaction.update(document.ref, updates)
        }
      }

      return snapshot.docs.map((document) => document.id)
    })

    if (ids === null) return false

    if (ids.length === 0) return true

    if (afterPage && !(await afterPage(ids))) {
      return false
    }

    if (ids.length < PAGE_SIZE) {
      return true
    }

    lastId = ids[ids.length - 1]
  }
}

export const syncProfileIdentity = onDocumentCreated(
  {
    document: "profileIdentitySyncJobs/{requestId}",
    region: REGION,
    timeoutSeconds: 540,
    retry: false,
  },
  async (event) => {
    if (!event.data) return

    const db = getFirestore()
    const jobRef = event.data.ref

    const job = await db.runTransaction(async (transaction) => {
      const snapshot = await transaction.get(jobRef)

      if (
        !snapshot.exists ||
        snapshot.data()?.status !== "pending"
      ) {
        return null
      }

      const data = snapshot.data()!

      transaction.update(jobRef, {
        status: "processing",
        startedAt: FieldValue.serverTimestamp(),
      })

      return data
    })

    if (!job) return

    const userId = job.userId as string
    const username = job.username as string

    const userRef = db.collection("users").doc(userId)

    try {
      const currentUserSnap = await userRef.get()

      const profileImage = currentUserSnap.data()?.profileImage || ""

      if (
        !currentUserSnap.exists ||
        currentUserSnap.data()?.username !== username ||
        (
          typeof job.profileImage === "string" &&
          job.profileImage !== profileImage
        )
      ) {
        await jobRef.update({
          status: "superseded",
          completedAt: FieldValue.serverTimestamp(),
        })

        return
      }

      const completed = await syncCollection({
        query: db
          .collection("recipes")
          .where("userId", "==", userId),

        userRef,
        username,
        profileImage,

        getUpdates: (recipe) => {
          const searchKeywords = buildRecipeKeywords({
            ...recipe,
            user: username,
            authorUsername: username,
          })

          if (
            recipe.user === username &&
            recipe.author?.username === username &&
            (recipe.author?.profileImage || "") === profileImage &&
            (
              !("authorUsername" in recipe) ||
              recipe.authorUsername === username
            ) &&
            JSON.stringify(recipe.searchKeywords ?? []) === JSON.stringify(searchKeywords)
          ) {
            return null
          }

          return {
            user: username,
            "author.username": username,
            "author.profileImage": profileImage,

            ...(
              "authorUsername" in recipe
                ? { authorUsername: username }
                : {}
            ),

            searchKeywords,
            authorIdentityUpdatedAt: FieldValue.serverTimestamp(),
          }
        },

        afterPage: async (recipeIds) => {
          for (const recipeId of recipeIds) {
            const completed = await syncCollection({
              query: db
                .collection("recipes")
                .doc(recipeId)
                .collection("comments")
                .where("userId", "==", userId),

              userRef,
              username,
              profileImage,

              getUpdates: (comment) => {
                if (
                  comment.isDeleted === true ||
                  (
                    comment.username === username &&
                    (comment.profileImage || "") === profileImage
                  )
                ) {
                  return null
                }

                return {
                  username,
                  profileImage,
                  authorIdentityUpdatedAt: FieldValue.serverTimestamp(),
                }
              },
            })

            if (!completed) return false
          }

          return true
        },
      })

      await jobRef.update({
        status: completed ? "completed" : "superseded",
        completedAt: FieldValue.serverTimestamp(),
      })
    } catch (error) {
      logger.error("Profile identity synchronization failed", {
        userId,
        error,
      })

      await jobRef.update({
        status: "failed",
        failedAt: FieldValue.serverTimestamp(),
      })
    }
  }
)