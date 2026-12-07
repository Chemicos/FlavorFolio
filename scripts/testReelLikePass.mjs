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
  doc,
  getDocFromServer,
  getDocs,
  query,
  where,
  setDoc,
  updateDoc,
  deleteDoc,
  serverTimestamp,
} from "firebase/firestore"

import {
  getFunctions,
  connectFunctionsEmulator,
  httpsCallable,
} from "firebase/functions"

const app = initializeApp({
  apiKey: "demo-key",
  projectId: "flavorfolio-eaecb",
  appId: "demo-app",
  storageBucket: "flavorfolio-eaecb.appspot.com",
})

const auth = getAuth(app)
const db = getFirestore(app)
const functions = getFunctions(app, "europe-west1")

connectAuthEmulator(
  auth,
  "http://127.0.0.1:9099",
  { disableWarnings: true }
)

connectFirestoreEmulator(db, "127.0.0.1", 8080)

connectFunctionsEmulator(
  functions,
  "127.0.0.1",
  5001
)

const email = "tester@flavorfolio.test"
const password = "tester"

const toggleReelLike = httpsCallable(
  functions,
  "toggleReelLike"
)

let passed = 0
let failed = 0

function assert(condition, message) {
  if (!condition) {
    throw new Error(message)
  }
}

async function expectError(label, expectedCode, operation) {
  try {
    await operation()

    failed++
    console.error(`[FAIL] ${label} - Operation allowed`)
  } catch (error) {
    if (error.code === expectedCode) {
      passed++
      console.log(`[PASS] ${label}`)
    } else {
      failed++
      console.error(`[FAIL] ${label}`)
      console.error("Expected:", expectedCode)
      console.error("Received:", error.code)
      console.error("Message:", error.message)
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

    console.error(`[FAIL] ${label}`)
    console.error(error.code || error.message)
  }
}

async function verifyLikeState(
  reelRef,
  likedReelRef,
  expectedIsLiked,
  expectedLikesCount
) {
  const [reelSnapshot, likedReelSnapshot] =
    await Promise.all([
      getDocFromServer(reelRef),
      getDocFromServer(likedReelRef),
    ])

  const reelData = reelSnapshot.data()

  assert(
    likedReelSnapshot.exists() === expectedIsLiked,
    "Unexpected Like document state."
  )

  assert(
    reelData.likesCount === expectedLikesCount,
    "Unexpected legacy likesCount."
  )

  assert(
    reelData.stats?.likesCount === expectedLikesCount,
    "Unexpected stats.likesCount."
  )
}

async function main() {
  const credentials = await signInWithEmailAndPassword(
    auth,
    email,
    password
  )

  const userId = credentials.user.uid

  const reelsSnapshot = await getDocs(
    query(
      collection(db, "reels"),
      where("userId", "==", userId),
      where("status", "==", "published")
    )
  )

  if (reelsSnapshot.empty) {
    throw new Error(
      "Test account must own at least one published reel."
    )
  }

  const reelSnapshot = reelsSnapshot.docs[0]
  const reelId = reelSnapshot.id
  const reelRef = reelSnapshot.ref

  const likedReelRef = doc(
    db,
    "users",
    userId,
    "likedReels",
    reelId
  )

  const originalLikeSnapshot =
    await getDocFromServer(likedReelRef)

  const originalIsLiked =
    originalLikeSnapshot.exists()

  console.log("\nAuthenticated as:", userId)
  console.log("Target reel:", reelId)

  console.log(
    "\n=== REEL LIKE ANTI-BYPASS TESTS ===\n"
  )

  try {
    if (originalIsLiked) {
      await toggleReelLike({ reelId })
    }

    const initialReelSnapshot =
      await getDocFromServer(reelRef)

    const initialLikesCount = Number(
      initialReelSnapshot.data().likesCount ??
      initialReelSnapshot.data().stats?.likesCount ??
      0
    )

    await verifyLikeState(
      reelRef,
      likedReelRef,
      false,
      initialLikesCount
    )

    await expectError(
      "LIKE-AB-01 Direct Like creation",
      "permission-denied",
      () =>
        setDoc(likedReelRef, {
          reelId,
          userId,
          likedAt: serverTimestamp(),
        })
    )

    await expectError(
      "LIKE-AB-02 Modify legacy likesCount",
      "permission-denied",
      () =>
        updateDoc(reelRef, {
          likesCount: initialLikesCount + 9999,
        })
    )

    await expectError(
      "LIKE-AB-03 Modify stats.likesCount",
      "permission-denied",
      () =>
        updateDoc(reelRef, {
          "stats.likesCount": initialLikesCount + 9999,
        })
    )

    await expectSuccess(
      "LIKE-AB-04 Like through Cloud Function",
      async () => {
        const response = await toggleReelLike({
          reelId,
        })

        assert(
          response.data.isLiked === true,
          "Expected isLiked to be true."
        )

        assert(
          response.data.likesCount === initialLikesCount + 1,
          "Unexpected returned likesCount."
        )

        await verifyLikeState(
          reelRef,
          likedReelRef,
          true,
          initialLikesCount + 1
        )
      }
    )

    await expectError(
      "LIKE-AB-05 Direct Like document update",
      "permission-denied",
      () =>
        updateDoc(likedReelRef, {
          likedAt: serverTimestamp(),
        })
    )

    await expectError(
      "LIKE-AB-06 Direct Like deletion",
      "permission-denied",
      () => deleteDoc(likedReelRef)
    )

    await expectSuccess(
      "LIKE-AB-07 Unlike through Cloud Function",
      async () => {
        const response = await toggleReelLike({
          reelId,
        })

        assert(
          response.data.isLiked === false,
          "Expected isLiked to be false."
        )

        assert(
          response.data.likesCount === initialLikesCount,
          "Unexpected returned likesCount."
        )

        await verifyLikeState(
          reelRef,
          likedReelRef,
          false,
          initialLikesCount
        )
      }
    )

    await expectError(
      "LIKE-AB-08 Like nonexistent reel",
      "functions/not-found",
      () =>
        toggleReelLike({
          reelId: randomUUID(),
        })
    )

    await expectError(
      "LIKE-AB-09 Invalid reel ID",
      "functions/invalid-argument",
      () =>
        toggleReelLike({
          reelId: "../invalid",
        })
    )

    await signOut(auth)

    await expectError(
      "LIKE-AB-10 Unauthenticated Like",
      "functions/unauthenticated",
      () => toggleReelLike({ reelId })
    )

    await signInWithEmailAndPassword(
      auth,
      email,
      password
    )

    await expectSuccess(
      "LIKE-AB-11 Twenty consecutive interactions",
      async () => {
        for (let index = 0; index < 20; index++) {
          const expectedIsLiked = index % 2 === 0

          const expectedLikesCount =
            initialLikesCount + (expectedIsLiked ? 1 : 0)

          const response = await toggleReelLike({
            reelId,
          })

          assert(
            response.data.isLiked === expectedIsLiked,
            `Unexpected state at interaction ${index + 1}.`
          )

          assert(
            response.data.likesCount === expectedLikesCount,
            `Unexpected count at interaction ${index + 1}.`
          )

          await verifyLikeState(
            reelRef,
            likedReelRef,
            expectedIsLiked,
            expectedLikesCount
          )
        }
      }
    )
  } finally {
    if (!auth.currentUser) {
      await signInWithEmailAndPassword(
        auth,
        email,
        password
      )
    }

    const currentLikeSnapshot =
      await getDocFromServer(likedReelRef)

    if (
      currentLikeSnapshot.exists() !== originalIsLiked
    ) {
      await toggleReelLike({ reelId })
    }

    console.log("\nOriginal Like state restored.")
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