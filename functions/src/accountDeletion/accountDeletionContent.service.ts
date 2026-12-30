import { getFirestore } from "firebase-admin/firestore"
import { requestOwnedContentDeletionForAccount } from "../content/contentDeletion.service"
import { assertCleanupJob, createBudget, drainQuery } from "./accountDeletionShared.service"

export async function queueAccountContentDeletion(userId: string, maxItems = 50): Promise<boolean> {
  await assertCleanupJob(userId)
  const db = getFirestore()
  const budget = createBudget(maxItems)

  for (const kind of ["recipe", "reel"] as const) {
    const collection = kind === "recipe" ? "recipes" : "reels"
    if (!(await drainQuery(db.collection(collection).where("userId", "==", userId), budget, async (document) => {
      await requestOwnedContentDeletionForAccount({ kind, contentId: document.id, ownerId: userId })
    }))) return false
  }
  return true
}

export async function checkAccountContentDeletion(userId: string): Promise<{
  ready: boolean
  blockedJobId?: string
  blockedStatus?: string
}> {
  await assertCleanupJob(userId)
  const jobs = getFirestore().collection("contentDeletionJobs").where("ownerId", "==", userId)

  const blocked = await jobs.where("status", "in", ["failed", "completed_with_warnings"]).limit(1).get()
  if (!blocked.empty) {
    return {
      ready: false,
      blockedJobId: blocked.docs[0].id,
      blockedStatus: blocked.docs[0].data().status,
    }
  }

  const outstanding = await jobs.where("status", "!=", "completed").limit(1).get()
  return { ready: outstanding.empty }
}
