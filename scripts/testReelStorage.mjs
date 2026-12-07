import { randomUUID } from "node:crypto"

import { initializeApp, deleteApp } from "firebase/app"

import {
  getAuth,
  connectAuthEmulator,
  signInWithEmailAndPassword,
  signOut,
} from "firebase/auth"

import {
  getFirestore,
  connectFirestoreEmulator,
  collection,
  getDocs,
  query,
  where,
} from "firebase/firestore"

import {
  getStorage,
  connectStorageEmulator,
  ref,
  uploadBytes,
  deleteObject,
  getMetadata,
} from "firebase/storage"

const app = initializeApp({
  apiKey: "demo-key",
  projectId: "flavorfolio-eaecb",
  appId: "demo-app",
  storageBucket: "flavorfolio-eaecb.appspot.com",
})

const auth = getAuth(app)
const db = getFirestore(app)
const storage = getStorage(app)

connectAuthEmulator(
  auth,
  "http://127.0.0.1:9099",
  { disableWarnings: true }
)

connectFirestoreEmulator(db, "127.0.0.1", 8080)
connectStorageEmulator(storage, "127.0.0.1", 9199)

const email = "tester@flavorfolio.test"
const password = "tester"

const testBytes = new Uint8Array([1, 2, 3, 4])

let passed = 0
let failed = 0

async function expectDenied(
  label,
  operation,
  expectedCodes = ["storage/unauthorized"]
) {
  try {
    await operation()

    failed++
    console.error(`[FAIL] ${label} - Operation allowed`)
  } catch (error) {
    if (expectedCodes.includes(error.code)) {
      passed++
      console.log(`[PASS] ${label}`)
    } else {
      failed++

      console.error(
        `[FAIL] ${label} - Unexpected error: ${error.code}`
      )
    }
  }
}

async function main() {
  const credentials = await signInWithEmailAndPassword(
    auth,
    email,
    password
  )

  const userId = credentials.user.uid

  const requestId = randomUUID()
  const otherUserId = "another-user"

  const metadata = {
    contentType: "video/mp4",
    customMetadata: {
      userId,
      requestId,
    },
  }

  const reelsQuery = query(
    collection(db, "reels"),
    where("userId", "==", userId),
    where("status", "==", "published")
  )

  const snapshot = await getDocs(reelsQuery)

  const existingReel = snapshot.docs.find((item) =>
    item.data().videoFileName ===
      `reel_uploads/${userId}/${item.id}/video`
  )

  if (!existingReel) {
    throw new Error(
      "No published reel using the new upload workflow was found."
    )
  }

  const existingRequestId = existingReel.id
  const existingVideoPath = existingReel.data().videoFileName

  const existingVideoRef = ref(storage, existingVideoPath)

  await getMetadata(existingVideoRef)

  const completedSessionMetadata = {
    contentType: "video/mp4",
    customMetadata: {
      userId,
      requestId: existingRequestId,
    },
  }

  console.log("\nAuthenticated as:", userId)
  console.log("Target reel:", existingReel.id)

  console.log("\n=== STORAGE ANTI-BYPASS TESTS ===\n")

  await expectDenied("ST-01 Upload without session", () =>
    uploadBytes(
      ref(
        storage,
        `reel_uploads/${userId}/${requestId}/video`
      ),
      testBytes,
      metadata
    )
  )

  await expectDenied("ST-02 Upload as another user", () =>
    uploadBytes(
      ref(
        storage,
        `reel_uploads/${otherUserId}/${requestId}/video`
      ),
      testBytes,
      {
        contentType: "video/mp4",
        customMetadata: {
          userId: otherUserId,
          requestId,
        },
      }
    )
  )

  await signOut(auth)

  await expectDenied(
    "ST-03 Unauthenticated upload",
    () =>
      uploadBytes(
        ref(
          storage,
          `reel_uploads/${userId}/${requestId}/video`
        ),
        testBytes,
        metadata
      ),
    [
      "storage/unauthenticated",
      "storage/unauthorized",
    ]
  )

  await signInWithEmailAndPassword(auth, email, password)

  await expectDenied("ST-04 Upload using legacy path", () =>
    uploadBytes(
      ref(
        storage,
        `reels/${userId}/${requestId}/video.mp4`
      ),
      testBytes,
      metadata
    )
  )

  await expectDenied("ST-05 Reuse completed session", () =>
    uploadBytes(
      existingVideoRef,
      testBytes,
      completedSessionMetadata
    )
  )

  await expectDenied("ST-06 Overwrite existing video", () =>
    uploadBytes(
      existingVideoRef,
      testBytes,
      metadata
    )
  )

  await expectDenied("ST-07 Delete existing video", () =>
    deleteObject(existingVideoRef)
  )

  await expectDenied("ST-08 Upload additional video", () =>
    uploadBytes(
      ref(
        storage,
        `reel_uploads/${userId}/${existingRequestId}/extra.mp4`
      ),
      testBytes,
      completedSessionMetadata
    )
  )

  console.log("\n=== TEST SUMMARY ===")
  console.log("Passed:", passed)
  console.log("Failed:", failed)
  console.log("Total:", passed + failed)

  if (failed > 0) {
    process.exitCode = 1
  }
}

main()
  .catch((error) => {
    console.error("\nTest execution failed:", error)
    process.exitCode = 1
  })
  .finally(async () => {
    await auth.signOut()
    await deleteApp(app)
  })