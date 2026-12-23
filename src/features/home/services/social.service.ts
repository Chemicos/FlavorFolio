import { doc, getDocFromServer } from "@firebase/firestore"
import { auth, db } from "../../../firebase-config"
import { toggleProfileFollow } from "../../profile/services/profileConnections.service"

interface ToggleFollowInput {
  currentUserId: string
  authorId: string
  authorUsername: string
  authorProfileImage: string
  currentUsername: string
  currentProfileImage: string
}

export async function toggleFollowUser(
  input: ToggleFollowInput
): Promise<boolean> {
  if (auth.currentUser?.uid !== input.currentUserId) {
    throw new Error("Invalid authenticated user.")
  }

  const followingRef = doc(db, "users", input.currentUserId, "following", input.authorId)

  const followingSnap = await getDocFromServer(followingRef)

  return toggleProfileFollow({
    currentUserId: input.currentUserId,
    targetUserId: input.authorId,
    isCurrentlyFollowing: followingSnap.exists(),
    currentUsername: input.currentUsername,
    currentProfileImage: input.currentProfileImage,
    targetUsername: input.authorUsername,
    targetProfileImage: input.authorProfileImage,
  })
}