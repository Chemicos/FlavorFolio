import { getFirestore } from "firebase-admin/firestore"
import { onDocumentCreated } from "firebase-functions/v2/firestore"
import { onSchedule } from "firebase-functions/v2/scheduler"

import {
  processContentDeletionJob,
} from "./contentDeletion.service"

const REGION = "europe-west1"

export const cleanupDeletedContent = onDocumentCreated(
  {
    document: "contentDeletionJobs/{jobId}",
    region: REGION,
    timeoutSeconds: 540,
    maxInstances: 2,
    memory: "512MiB",
  },
  async (event) => {
    await processContentDeletionJob(
      event.params.jobId
    )
  }
)

export const retryContentDeletionJobs = onSchedule(
  {
    schedule: "every 30 minutes",
    timeZone: "Etc/UTC",
    region: REGION,
    maxInstances: 1,
    timeoutSeconds: 540,
    memory: "512MiB",
    retryCount: 0,
  },
  async () => {
    const snapshot = await getFirestore()
      .collection("contentDeletionJobs")
      .where("nextAttemptAt", "<=", Date.now())
      .orderBy("nextAttemptAt")
      .limit(1)
      .get()

    for (const document of snapshot.docs) {
      await processContentDeletionJob(document.id)
    }
  }
)