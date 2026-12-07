import { randomUUID } from "node:crypto"

import { initializeApp, deleteApp } from "firebase/app"

import {
  getAuth,
  connectAuthEmulator,
  signInWithEmailAndPassword,
  signOut,
} from "firebase/auth"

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
const functions = getFunctions(app, "europe-west1")

connectAuthEmulator(
  auth,
  "http://127.0.0.1:9099",
  { disableWarnings: true }
)

connectFunctionsEmulator(
  functions,
  "127.0.0.1",
  5001
)

const email = "tester@flavorfolio.test"
const password = "tester"

const beginReelCreation = httpsCallable(
  functions,
  "beginReelCreation"
)

const finalizeReelCreation = httpsCallable(
  functions,
  "finalizeReelCreation"
)

let passed = 0
let failed = 0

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

async function main() {
  const credentials = await signInWithEmailAndPassword(
    auth,
    email,
    password
  )

  const userId = credentials.user.uid
  const requestId = randomUUID()

  const day =
    process.env.TEST_DAY ||
    new Date().toISOString().slice(0, 10)

  console.log("\nAuthenticated as:", userId)
  console.log("\n=== RATE LIMIT ANTI-BYPASS TESTS ===\n")

  await expectError(
    "RL-01 Direct reservation after daily limit",
    "functions/resource-exhausted",
    () =>
      beginReelCreation({
        requestId: randomUUID(),
      })
  )

  const concurrentRequests = Array.from(
    { length: 5 },
    () =>
      beginReelCreation({
        requestId: randomUUID(),
      })
  )

  const results = await Promise.allSettled(
    concurrentRequests
  )

  const allRejected = results.every(
    (result) =>
      result.status === "rejected" &&
      result.reason?.code === "functions/resource-exhausted"
  )

  if (allRejected) {
    passed++
    console.log("[PASS] RL-02 Concurrent reservations")
  } else {
    failed++
    console.error("[FAIL] RL-02 Concurrent reservations")
    console.error(results)
  }

  await expectError(
    "RL-03 Invalid request ID",
    "functions/invalid-argument",
    () =>
      beginReelCreation({
        requestId: "../invalid",
      })
  )

  await signOut(auth)

  await expectError(
    "RL-04 Unauthenticated reservation",
    "functions/unauthenticated",
    () =>
      beginReelCreation({
        requestId: randomUUID(),
      })
  )

  await signInWithEmailAndPassword(
    auth,
    email,
    password
  )

  const finalizePayload = {
    requestId,
    day,
    title: "Anti-bypass test",
    description: "Testing direct reel finalization.",
    meal: "dinner",
    visibility: "public",
    durationSeconds: 20,
  }

  await expectError(
    "RL-05 Finalize with unauthorized video path",
    "functions/invalid-argument",
    () =>
      finalizeReelCreation({
        ...finalizePayload,
        videoPath: `reel_uploads/another-user/${requestId}/video`,
      })
  )

  await expectError(
    "RL-06 Finalize without uploaded video",
    "functions/failed-precondition",
    () =>
      finalizeReelCreation({
        ...finalizePayload,
        videoPath: `reel_uploads/${userId}/${requestId}/video`,
      })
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