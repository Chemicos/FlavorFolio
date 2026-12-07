import { collection, doc, getDocFromServer, onSnapshot, runTransaction, serverTimestamp } from "@firebase/firestore"
import { auth, db, functions } from "../../../firebase-config"
import { httpsCallable } from "firebase/functions"

export interface ToggleReelSaveResult {
  isSaved: boolean
  savesCount: number
}

interface SetReelSavedInput {
  reelId: string
  saved: boolean
  requestId: string
}

interface SetReelSavedResult {
  reelId: string
  saved: boolean
  changed: boolean
  alreadyCompleted: boolean
  savesCount: number
}

const setReelSavedCallable = httpsCallable<
  SetReelSavedInput,
  SetReelSavedResult
>(functions, "setReelSaved")

// export async function toggleReelSave({
//   reelId,
//   userId,
// }: {
//   reelId: string
//   userId: string
// }): Promise<ToggleReelSaveResult> {
//   if (!reelId) {
//     throw new Error("Reel id is required.")
//   }

//   if (!userId) {
//     throw new Error("You must be signed in to save a reel.")
//   }

//   const reelRef = doc(db, "reels", reelId)

//   const savedReelRef = doc(db, "users", userId, "savedReels", reelId)

//   return runTransaction(db, async (transaction) => {
//     const [reelSnapshot, savedReelSnapshot] = await Promise.all([
//       transaction.get(reelRef),
//       transaction.get(savedReelRef),
//     ])

//     if (!reelSnapshot.exists()) {
//       throw new Error("Reel does not exist.")
//     }

//     const reelData = reelSnapshot.data()

//     const currentSavesCount = Number(
//       reelData.savesCount ??
//       reelData.stats?.savesCount ??
//       0
//     )

//     if (savedReelSnapshot.exists()) {
//       const nextSavesCount = Math.max(
//         0,
//         currentSavesCount - 1
//       )

//       transaction.delete(savedReelRef)

//       transaction.set(
//         reelRef,
//         {
//           savesCount: nextSavesCount,
//           updatedAt: serverTimestamp(),
//         },
//         {merge: true}
//       )

//       return {
//         isSaved: false,
//         savesCount: nextSavesCount,
//       }
//     }

//     const nextSavesCount = currentSavesCount + 1

//     transaction.set(savedReelRef, {
//       reelId,
//       userId,
//       savedAt: serverTimestamp(),
//     })

//     transaction.set(
//       reelRef,
//       {
//         savesCount: nextSavesCount,
//         updatedAt: serverTimestamp(),
//       },
//       {merge: true}
//     )

//     return {
//       isSaved: true,
//       savesCount: nextSavesCount,
//     }
//   })
// }

export async function setReelSaved({
  reelId,
  saved,
  requestId = crypto.randomUUID(),
}: {
  reelId: string
  saved: boolean
  requestId?: string
}): Promise<SetReelSavedResult> {
  if (!reelId) {
    throw new Error("Reel id is required.")
  }

  if (!auth.currentUser) {
    throw new Error("You must be signed in to save a reel.")
  }

  const result = await setReelSavedCallable({
    reelId,
    saved,
    requestId,
  })

  return result.data
}

export async function toggleReelSave({
  reelId,
  userId,
}: {
  reelId: string
  userId: string
}): Promise<ToggleReelSaveResult> {
  if (!reelId) {
    throw new Error("Reel id is required.")
  }

  if (!userId || auth.currentUser?.uid !== userId) {
    throw new Error("You must be signed in to save a reel.")
  }

  const savedReelRef = doc(db, "users", userId, "savedReels", reelId)

  const savedSnapshot = await getDocFromServer(savedReelRef)

  const result = await setReelSaved({
    reelId,
    saved: !savedSnapshot.exists(),
  })

  return {
    isSaved: result.saved,
    savesCount: result.savesCount,
  }
}

export function subscribeToSavedReelIds({
  userId,
  onChange,
  onError,
}: {
  userId: string
  onChange: (reelIds: string[]) => void
  onError: (error: Error) => void
}) {
  const savedReelsRef = collection(db, "users", userId, "savedReels")

  return onSnapshot(
    savedReelsRef,
    (snapshot) => {
      onChange(
        snapshot.docs.map((documentSnapshot) => {
          const data = documentSnapshot.data()

          return String(
            data.reelId || documentSnapshot.id
          )
        })
      )
    },
    onError
  )
}