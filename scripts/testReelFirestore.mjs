import { randomUUID } from "node:crypto"

import { initializeApp, deleteApp } from "firebase/app"

import {
  getAuth,
  connectAuthEmulator,
  signInWithEmailAndPassword,
} from "firebase/auth"

import {
  getFirestore,
  connectFirestoreEmulator,
  collection,
  doc,
  getDoc,
  getDocs,
  query,
  where,
  setDoc,
  updateDoc,
  serverTimestamp,
} from "firebase/firestore"

const app = initializeApp({
  apiKey: "demo-key",
  projectId: "flavorfolio-eaecb",
  appId: "demo-app",
  storageBucket: "flavorfolio-eaecb.appspot.com",
})

const auth = getAuth(app)
const db = getFirestore(app)

connectAuthEmulator(
  auth,
  "http://127.0.0.1:9099",
  { disableWarnings: true }
)

connectFirestoreEmulator(db, "127.0.0.1", 8080)

const email = "tester@flavorfolio.test"
const password = "tester"

let passed = 0
let failed = 0

async function expectDenied(label, operation) {
  try {
    await operation()

    failed++
    console.error(`[FAIL] ${label} - Operation allowed`)
  } catch (error) {
    if (error.code === "permission-denied") {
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

async function expectSuccess(label, operation) {
  try {
    await operation()

    passed++
    console.log(`[PASS] ${label}`)
  } catch (error) {
    failed++

    console.error(
      `[FAIL] ${label} - ${error.code || error.message}`
    )
  }
}

async function main() {
  const credentials = await signInWithEmailAndPassword(
    auth,
    email,
    password
  )

  const userId = credentials.user.uid

  console.log("\nAuthenticated as:", userId)

  const reelsQuery = query(
    collection(db, "reels"),
    where("userId", "==", userId),
    where("status", "==", "published")
  )

  const snapshot = await getDocs(reelsQuery)

  if (snapshot.empty) {
    throw new Error(
      "Test account must own at least one published reel."
    )
  }

  const existingReel = snapshot.docs[0]
  const reelRef = existingReel.ref
  const reelData = existingReel.data()

  const originalVisibility = reelData.visibility
  const newVisibility =
    originalVisibility === "public" ? "private" : "public"

  const fakeReelId = randomUUID()
  const fakeRequestId = randomUUID()

  const fakeReelRef = doc(db, "reels", fakeReelId)

  const sessionRef = doc(
    db,
    "reelUploadSessions",
    fakeRequestId
  )

  const rateLimitsRef = doc(
    db,
    "rateLimits",
    userId,
    "days",
    process.env.TEST_DAY ||
      new Date().toISOString().slice(0, 10)
  )

  console.log("Target reel:", existingReel.id)
  console.log("\n=== FIRESTORE ANTI-BYPASS TESTS ===\n")

  await expectDenied("FS-01 Direct reel creation", () =>
    setDoc(fakeReelRef, {
      reelId: fakeReelId,
      userId,
      author: {
        userId,
        username: "Tester",
        profileImage: "",
      },
      title: "Bypass test reel",
      description: "Direct Firestore creation attempt.",
      meal: "dinner",
      visibility: "public",
      status: "published",
      isPublished: true,
      videoUrl: "https://example.com/video.mp4",
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    })
  )

  await expectDenied("FS-02 Modify title", () =>
    updateDoc(reelRef, {
      title: `${reelData.title} modified`,
    })
  )

  await expectDenied("FS-03 Modify description", () =>
    updateDoc(reelRef, {
      description: `${reelData.description} modified`,
    })
  )

  await expectDenied("FS-04 Modify meal", () =>
    updateDoc(reelRef, {
      meal: reelData.meal === "breakfast"
        ? "dinner"
        : "breakfast",
    })
  )

  await expectDenied("FS-05 Modify videoUrl", () =>
    updateDoc(reelRef, {
      videoUrl: "https://example.com/modified.mp4",
    })
  )

  await expectDenied("FS-06 Modify status", () =>
    updateDoc(reelRef, {
      status: "draft",
      isPublished: false,
    })
  )

  await expectDenied("FS-07 Modify ownership", () =>
    updateDoc(reelRef, {
      userId: "another-user",
    })
  )

  await expectDenied("FS-08 Modify author", () =>
    updateDoc(reelRef, {
      "author.username": "Fake author",
    })
  )

  await expectDenied("FS-09 Modify thumbnail", () =>
    updateDoc(reelRef, {
      thumbnailUrl: "https://example.com/thumbnail.png",
    })
  )

  await expectDenied("FS-10 Invalid visibility", () =>
    updateDoc(reelRef, {
      visibility: "everyone",
      updatedAt: serverTimestamp(),
    })
  )

  await expectDenied(
    "FS-11 Modify visibility and title",
    () =>
      updateDoc(reelRef, {
        visibility: newVisibility,
        title: "Modified through visibility",
        updatedAt: serverTimestamp(),
      })
  )

  await expectDenied("FS-12 Create upload session", () =>
    setDoc(sessionRef, {
      userId,
      requestId: fakeRequestId,
      status: "active",
      expiresAt: Date.now() + 3600000,
    })
  )

  await expectDenied("FS-13 Read rate limits", () =>
    getDoc(rateLimitsRef)
  )

  await expectDenied("FS-14 Reset rate limits", () =>
    setDoc(
      rateLimitsRef,
      {
        counts: {
          createReel: 0,
        },
      },
      { merge: true }
    )
  )

  await expectDenied("FS-15 Modify nested statistics", () =>
    updateDoc(reelRef, {
      "stats.likesCount": 999999,
    })
  )

  try {
    await expectSuccess("FS-16 Change visibility", async () => {
      await updateDoc(reelRef, {
        visibility: newVisibility,
        updatedAt: serverTimestamp(),
      })

      const updatedSnapshot = await getDoc(reelRef)

      if (updatedSnapshot.data()?.visibility !== newVisibility) {
        throw new Error("Visibility was not updated.")
      }
    })
  } finally {
    await expectSuccess("FS-17 Restore visibility", async () => {
      const currentSnapshot = await getDoc(reelRef)

      if (currentSnapshot.data()?.visibility !== originalVisibility) {
        await updateDoc(reelRef, {
          visibility: originalVisibility,
          updatedAt: serverTimestamp(),
        })
      }

      const restoredSnapshot = await getDoc(reelRef)

      if (restoredSnapshot.data()?.visibility !== originalVisibility) {
        throw new Error("Original visibility was not restored.")
      }
    })
  }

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