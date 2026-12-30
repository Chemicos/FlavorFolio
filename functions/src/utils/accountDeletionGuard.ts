import { getFirestore, type Transaction } from "firebase-admin/firestore"
import { HttpsError } from "firebase-functions/v2/https"

export async function assertAccountNotDeleting(
  userId: string,
  transaction?: Transaction
): Promise<void> {
  const jobRef = getFirestore().collection("accountDeletionJobs").doc(userId)
  const snapshot = transaction
    ? await transaction.get(jobRef)
    : await jobRef.get()

  if (snapshot.exists) {
    throw new HttpsError(
      "failed-precondition",
      "This account is undergoing deletion."
    )
  }
}
