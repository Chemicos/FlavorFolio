import { randomUUID } from "node:crypto"

import {
  initializeApp,
  deleteApp,
} from "firebase/app"

import {
  getAuth,
  connectAuthEmulator,
  signInWithEmailAndPassword,
} from "firebase/auth"

import {
  getFirestore,
  connectFirestoreEmulator,
  doc,
  getDoc,
  setDoc,
  updateDoc,
  deleteDoc,
  increment,
  serverTimestamp,
  terminate,
} from "firebase/firestore"

const app = initializeApp({
  apiKey: "demo-key",
  projectId: "flavorfolio-eaecb",
  appId: "demo-app",
})

const auth = getAuth(app)
const db = getFirestore(app)

connectAuthEmulator(
  auth,
  "http://127.0.0.1:9099",
  { disableWarnings: true }
)

connectFirestoreEmulator(
  db,
  "127.0.0.1",
  8080
)

const email = "tester@flavorfolio.test"
const password = "tester"

const targetUserId = process.argv[2]

let passed = 0
let failed = 0

async function expectDenied(name, operation) {
  try {
    await operation()

    console.error(`[FAIL] ${name} - Operation allowed`)
    failed++
  } catch (error) {
    if (error.code === "permission-denied") {
      console.log(`[PASS] ${name}`)
      passed++
      return
    }

    console.error(`[FAIL] ${name} - ${error.code}`)
    console.error(error.message)
    failed++
  }
}

async function main() {
  if (!targetUserId) {
    throw new Error("Provide a target user UID.")
  }

  const credentials = await signInWithEmailAndPassword(
    auth,
    email,
    password
  )

  const userId = credentials.user.uid
  const tokenResult = await credentials.user.getIdTokenResult(true)

  if (tokenResult.claims.email_verified !== true) {
    throw new Error("The test account must have a verified email.")
  }

  if (userId === targetUserId) {
    throw new Error("The target user must be a different account.")
  }

  const userRef = doc(db, "users", userId)
  const targetUserRef = doc(db, "users", targetUserId)

  const [userSnap, targetSnap] = await Promise.all([
    getDoc(userRef),
    getDoc(targetUserRef),
  ])

  if (!userSnap.exists() || !targetSnap.exists()) {
    throw new Error("Test user profiles are missing.")
  }

  const followingRef = doc(
    db,
    "users",
    userId,
    "following",
    targetUserId
  )

  const followerRef = doc(
    db,
    "users",
    targetUserId,
    "followers",
    userId
  )

  const blockedRef = doc(
    db,
    "users",
    userId,
    "blockedUsers",
    targetUserId
  )

  const blockedByRef = doc(
    db,
    "users",
    targetUserId,
    "blockedBy",
    userId
  )

  const notificationRef = doc(
    db,
    "users",
    targetUserId,
    "notifications",
    `follow_${userId}`
  )

  const followOperationRef = doc(
    db,
    "userFollowOperations",
    randomUUID()
  )

  const blockOperationRef = doc(
    db,
    "userBlockOperations",
    randomUUID()
  )

  console.log("\n=== SOCIAL ANTI-BYPASS TESTS ===\n")

  await expectDenied("SC-01 Direct following write", () =>
    setDoc(followingRef, {
      userId: targetUserId,
      followedAt: serverTimestamp(),
    })
  )

  await expectDenied("SC-02 Direct follower write", () =>
    setDoc(followerRef, {
      userId,
      followedAt: serverTimestamp(),
    })
  )

  await expectDenied("SC-03 Direct following delete", () =>
    deleteDoc(followingRef)
  )

  await expectDenied("SC-04 Direct follower delete", () =>
    deleteDoc(followerRef)
  )

  await expectDenied("SC-05 Direct blocked user write", () =>
    setDoc(blockedRef, {
      userId: targetUserId,
      blockedAt: serverTimestamp(),
    })
  )

  await expectDenied("SC-06 Direct blockedBy write", () =>
    setDoc(blockedByRef, {
      userId,
      blockedAt: serverTimestamp(),
    })
  )

  await expectDenied("SC-07 Direct blocked user delete", () =>
    deleteDoc(blockedRef)
  )

  await expectDenied("SC-08 Direct blockedBy delete", () =>
    deleteDoc(blockedByRef)
  )

  await expectDenied("SC-09 Modify own followingCount", () =>
    updateDoc(userRef, {
      "stats.followingCount": increment(100),
    })
  )

  await expectDenied("SC-10 Modify another user's followersCount", () =>
    updateDoc(targetUserRef, {
      "stats.followersCount": increment(100),
    })
  )

  await expectDenied("SC-11 Modify own blockedCount", () =>
    updateDoc(userRef, {
      "stats.blockedCount": increment(100),
    })
  )

  await expectDenied("SC-12 Replace entire stats map", () =>
    updateDoc(userRef, {
      stats: {
        followingCount: 999,
        followersCount: 999,
        blockedCount: 999,
      },
    })
  )

  await expectDenied("SC-13 Direct follow notification write", () =>
    setDoc(notificationRef, {
      type: "user_followed",
      recipientUserId: targetUserId,
      actorUserId: userId,
      actorUsername: "Tester",
      actorProfileImage: "",
      title: "New follower",
      message: "Tester started following you.",
      read: false,
      createdAt: serverTimestamp(),
    })
  )

  await expectDenied("SC-14 Direct follow notification delete", () =>
    deleteDoc(notificationRef)
  )

  await expectDenied("SC-15 Direct follow operation write", () =>
    setDoc(followOperationRef, {
      userId,
      targetUserId,
      followed: true,
    })
  )

  await expectDenied("SC-16 Direct block operation write", () =>
    setDoc(blockOperationRef, {
      userId,
      targetUserId,
      blocked: true,
    })
  )

  await expectDenied("SC-17 Direct follow operation read", () =>
    getDoc(followOperationRef)
  )

  await expectDenied("SC-18 Direct block operation read", () =>
    getDoc(blockOperationRef)
  )

  console.log("\n=== TEST SUMMARY ===")
  console.log(`Passed: ${passed}`)
  console.log(`Failed: ${failed}`)
  console.log(`Total: ${passed + failed}`)

  if (failed > 0) {
    process.exitCode = 1
  }
}

main()
  .catch((error) => {
    console.error(error)
    process.exitCode = 1
  })
  .finally(async () => {
    await auth.signOut()
    await terminate(db)
    await deleteApp(app)
  })