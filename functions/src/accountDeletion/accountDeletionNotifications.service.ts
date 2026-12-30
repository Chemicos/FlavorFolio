import { getFirestore } from "firebase-admin/firestore"
import { assertCleanupJob, createBudget, drainQuery } from "./accountDeletionShared.service"

export async function cleanupAccountNotifications(userId: string, maxItems = 100): Promise<boolean> {
  await assertCleanupJob(userId)
  const db = getFirestore()
  const budget = createBudget(maxItems)

  if (!(await drainQuery(db.collectionGroup("notifications").where("actorUserId", "==", userId), budget, async (document) => {
    const userRef = document.ref.parent.parent
    if (!userRef || userRef.parent.path !== "users") {
      throw new Error("Invalid notification reference.")
    }
    await db.runTransaction(async (transaction) => {
      const current = await transaction.get(document.ref)
      if (current.exists && current.data()?.actorUserId === userId) {
        transaction.delete(document.ref)
      }
    })
  }))) return false

  return drainQuery(db.collection("users").doc(userId).collection("notifications"), budget, async (document) => {
    await document.ref.delete()
  })
}
