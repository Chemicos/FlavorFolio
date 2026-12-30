import {
  getFirestore,
  type Query,
  type QueryDocumentSnapshot,
} from "firebase-admin/firestore"

export function isValidId(value: unknown): value is string {
  return typeof value === "string" && /^[a-zA-Z0-9_-]{1,128}$/.test(value)
}

export function normalizeCount(value: unknown): number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0
    ? value
    : 0
}

export async function assertCleanupJob(userId: string): Promise<void> {
  if (!isValidId(userId)) throw new Error("Invalid account ID.")

  const job = await getFirestore().collection("accountDeletionJobs").doc(userId).get()

  if (!job.exists || job.data()?.userId !== userId || job.data()?.status !== "processing") {
    throw new Error("A processing account deletion job is required.")
  }
}

export type WorkBudget = { remaining: number }

export function createBudget(maxItems: number): WorkBudget {
  if (!Number.isSafeInteger(maxItems) || maxItems < 1 || maxItems > 500) {
    throw new Error("Invalid cleanup batch size.")
  }
  return { remaining: maxItems }
}

export async function drainQuery(
  query: Query,
  budget: WorkBudget,
  handler: (document: QueryDocumentSnapshot) => Promise<void>
): Promise<boolean> {
  while (budget.remaining > 0) {
    const snapshot = await query.limit(Math.min(50, budget.remaining)).get()
    if (snapshot.empty) return true

    for (const document of snapshot.docs) {
      await handler(document)
      budget.remaining--
    }
  }

  return false
}
