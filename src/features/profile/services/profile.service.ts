import { collection, doc, getDoc, getDocs, onSnapshot, query, serverTimestamp, updateDoc, where, writeBatch } from "@firebase/firestore"
import { auth, db, functions, storage } from "../../../firebase-config"
import { deleteObject, getDownloadURL, ref, uploadBytes } from "firebase/storage"
import { buildRecipeKeywords, buildUserKeywords } from "../../../utils/searchKeywords"
import { ProfileVisibility } from "../../account-settings/services/privacy.service"
import { httpsCallable } from "firebase/functions"

export interface UserRestrictions {
  canPostRecipes: boolean
  canPostReels: boolean
  canComment: boolean
}
export type ProfileViewMode = "grid" | "list"
export interface UserPreferences {
  language: string
  theme: string
  profileViewMode: ProfileViewMode
}

export interface MyProfileData {
  uid: string
  username: string
  firstName: string
  lastName: string
  bio: string
  profileImage: string
  bannerImage: string
  location: string
  website: string

  privacy: {
    profileVisibility: ProfileVisibility
    showInSearch: boolean
  }

  preferences: UserPreferences

  createdAt?: {
    seconds: number
    nanoseconds: number
  }
  stats: {
    recipesCount: number
    followersCount: number
    followingCount: number
    savedRecipesCount: number
  }

  restrictions: UserRestrictions
}

export interface UpdateMyProfilePayload {
  firstName: string
  lastName: string
  username: string
  bio: string
  location: string
  website: string
}

type ProfileImageKind = "avatar" | "banner"

interface ProfileImageUploadResult {
  kind: ProfileImageKind
  imageUrl: string
  fileName: string
  alreadyCompleted: boolean
}

async function uploadProfileImage({
  userId,
  file,
  kind,
}: {
  userId: string
  file: File
  kind: ProfileImageKind
}): Promise<ProfileImageUploadResult> {
  if (!userId || auth.currentUser?.uid !== userId) {
    throw new Error(
      "You must be signed in to update your profile image."
    )
  }

  if (!file || file.size <= 0) {
    throw new Error("Please select an image.")
  }

  const allowedTypes = [
    "image/jpeg",
    "image/png",
    "image/webp",
  ]

  if (!allowedTypes.includes(file.type)) {
    throw new Error(
      "Only JPEG, PNG and WebP images are supported."
    )
  }

  const maxSizeMB = kind === "avatar" ? 5 : 8

  if (file.size > maxSizeMB * 1024 * 1024) {
    throw new Error(
      `Image cannot exceed ${maxSizeMB} MB.`
    )
  }

  const requestId = crypto.randomUUID()

  const beginProfileImageUpload = httpsCallable<
    {
      requestId: string
      kind: ProfileImageKind
    },
    {
      uploadPath: string
    }
  >(functions, "beginProfileImageUpload")

  const finalizeProfileImageUpload = httpsCallable<
    {
      requestId: string
      kind: ProfileImageKind
    },
    ProfileImageUploadResult
  >(functions, "finalizeProfileImageUpload")

  const reservation = await beginProfileImageUpload({
    requestId,
    kind,
  })

  const imageRef = ref(
    storage,
    reservation.data.uploadPath
  )

  await uploadBytes(imageRef, file, {
    contentType: file.type,
    customMetadata: {
      userId,
      requestId,
      kind,
    },
  })

  const result = await finalizeProfileImageUpload({
    requestId,
    kind,
  })

  return result.data
}

export function normalizeUserRestrictions(
  value: any
): UserRestrictions {
  return {
    canPostRecipes:
      value?.canPostRecipes !== false,

    canPostReels:
      value?.canPostReels !== false,

    canComment:
      value?.canComment !== false,
  }
}

export function normalizeUserPreferences(value: any): UserPreferences {
  return {
    language: value?.language || "en",
    theme: value?.theme || "dark",
    profileViewMode: value?.profileViewMode === "list" ? "list" : "grid"
  }
}

// export async function updateMyProfile({
//   userId,
//   payload,
// }: {
//   userId: string
//   payload: UpdateMyProfilePayload
// }) {
//   if (!userId) throw new Error("User id is required.")

//   const userRef = doc(db, "users", userId)
//   const userSnap = await getDoc(userRef)

//   if (!userSnap.exists()) {
//     throw new Error("User profile not found.")
//   }

//   const userData = userSnap.data()
//   const nextUsername = payload.username.trim()

//   await updateDoc(userRef, {
//     firstName: payload.firstName.trim(),
//     lastName: payload.lastName.trim(),
//     username: nextUsername,
//     bio: payload.bio.trim(),
//     userDescription: payload.bio.trim(),
//     location: payload.location.trim(),
//     website: payload.website.trim(),
//     searchKeywords: buildUserKeywords({
//       ...userData,
//       firstName: payload.firstName,
//       lastName: payload.lastName,
//       username: payload.username,
//       bio: payload.bio,
//       userDescription: payload.bio,
//       location: payload.location,
//       website: payload.website,
//       email: userData.email || "",
//     }),
//     updatedAt: serverTimestamp(),
//   })

//   try {
//     await propagateUserProfileIdentity({
//       userId,
//       username: nextUsername,
//       profileImage: userData.profileImage || "",
//     })  
//   } catch (error) {
//     console.error("Failed to propagate profile identity:", error)
//   }
// }

export async function updateMyProfile({
  userId,
  payload,
}: {
  userId: string
  payload: UpdateMyProfilePayload
}) {
  if (!userId || auth.currentUser?.uid !== userId) {
    throw new Error("You must be signed in to edit your profile.")
  }

  const editProfile = httpsCallable<
    {
      requestId: string
      profile: UpdateMyProfilePayload
    },
    {
      updated: boolean
      usernameChanged: boolean
      alreadyCompleted: boolean
    }
  >(functions, "editProfile")

  const response = await editProfile({
    requestId: crypto.randomUUID(),
    profile: payload,
  })

  return response.data
}

// async function propagateUserProfileIdentity({
//   userId,
//   username,
//   profileImage,
// }: {
//   userId: string
//   username: string
//   profileImage?: string
// }) {
//   const recipesQuery = query(
//     collection(db, "recipes"),
//     where("userId", "==", userId)
//   )

//   const recipesSnapshot = await getDocs(recipesQuery)

//   for (const recipeDoc of recipesSnapshot.docs) {
//     const batch = writeBatch(db)
//     const recipeData = recipeDoc.data()

//     batch.update(recipeDoc.ref, {
//       user: username,
//       "author.username": username,

//       ...(profileImage
//         ? {
//             "author.profileImage": profileImage,
//           }
//         : {}),

//       searchKeywords: buildRecipeKeywords({
//         ...recipeData,
//         authorUsername: username,
//       }),

//       authorIdentityUpdatedAt: serverTimestamp(),
//     })

//     const commentsRef = collection(db, "recipes", recipeDoc.id, "comments")
//     const commentsQuery = query(commentsRef, where("userId", "==", userId))
//     const commentsSnapshot = await getDocs(commentsQuery)

//     commentsSnapshot.docs.forEach((commentDoc) => {

//       batch.update(commentDoc.ref, {
//         username,

//         ...(profileImage
//           ? {
//               profileImage,
//             }
//           : {}),

//         authorIdentityUpdatedAt: serverTimestamp(),
//       })
//     })

//     await batch.commit()
//   }
// }

export async function updateProfileViewMode({
  userId,
  viewMode
}: {
  userId: string
  viewMode: ProfileViewMode
}) {
  if (!userId) throw new Error("User id is required")
  const userRef = doc(db, "users", userId)

  await updateDoc(userRef, {
    "preferences.profileViewMode": viewMode,
    updatedAt: serverTimestamp()
  })
}

// export async function updateProfileAvatarImage({
//   userId,
//   file,
// }: {
//   userId: string
//   file: File
// }) {
//   if (!userId) throw new Error("User id is required.")
//   if (!file) throw new Error("Profile image is required.")

//   const userRef = doc(db, "users", userId)
//   const userSnap = await getDoc(userRef)

//   if (!userSnap.exists()) {
//     throw new Error("User profile not found.")
//   }

//   const userData = userSnap.data()
//   const username = userData.username || ""

//   const profileImageRef = ref(storage, `user_images/${userId}`)

//   await uploadBytes(profileImageRef, file)

//   const profileImage = await getDownloadURL(profileImageRef)

//   await updateDoc(userRef, {
//     profileImage,
//     profileImageFileName: userId,
//     updatedAt: serverTimestamp(),
//   })

//   await propagateUserProfileIdentity({
//     userId,
//     username,
//     profileImage,
//   })

//   return {
//     profileImage,
//     profileImageFileName: userId,
//   }
// }



export function subscribeToMyProfile(
  userId: string,
  onChange: (profile: MyProfileData) => void,
  onError: (error: Error) => void
) {
  const userRef = doc(db, "users", userId)

  return onSnapshot(
    userRef,
    (snapshot) => {
      if (!snapshot.exists()) {
        onError(new Error("User profile not found."))
        return
      }

      const data = snapshot.data()

      onChange({
        uid: snapshot.id,
        username: data.username || "",
        firstName: data.firstName || "",
        lastName: data.lastName || "",
        bio: data.bio || data.userDescription || "",
        profileImage: data.profileImage || "",
        bannerImage: data.bannerImage || "",
        location: data.location || "",
        website: data.website || "",
        createdAt: data.createdAt || undefined,

        privacy: {
          profileVisibility: data.privacy?.profileVisibility || "public",
          showInSearch: data.privacy?.showInSearch ?? true,
        },

        preferences: normalizeUserPreferences(data.preferences),

        stats: {
          recipesCount: Number(data.stats?.recipesCount || 0),
          followersCount: Number(data.stats?.followersCount || 0),
          followingCount: Number(data.stats?.followingCount || 0),
          savedRecipesCount: Number(data.stats?.savedRecipesCount || 0),
        },

        restrictions: normalizeUserRestrictions(data.restrictions),
      })
    },
    onError
  )
}

// async function deleteStorageFile(path: string) {
//   try {
//     await deleteObject(ref(storage, path))
//   } catch (error: any) {
//     if (error?.code === "storage/object-not-found") return
//     console.error(`Failed to delete storage file: ${path}`, error)
//   }
// }

// export async function updateProfileBannerImage({
//   userId,
//   file,
// }: {
//   userId: string
//   file: File
// }) {
//   if (!userId) throw new Error("User id is required.")
//   if (!file) throw new Error("Banner image is required.")

//   const userRef = doc(db, "users", userId)
//   const userSnap = await getDoc(userRef)

//   if (!userSnap.exists()) {
//     throw new Error("User profile not found.")
//   }

//   const userData = userSnap.data()
//   const previousBannerFileName = userData.bannerImageFileName || ""

//   const bannerImageFileName = `${Date.now()}_${file.name}`
//   const bannerRef = ref(storage, `user_banner_images/${userId}/${bannerImageFileName}`)

//   await uploadBytes(bannerRef, file)

//   const bannerImage = await getDownloadURL(bannerRef)

//   await updateDoc(userRef, {
//     bannerImage,
//     bannerImageFileName,
//     updatedAt: serverTimestamp(),
//   })

//   if (previousBannerFileName) {
//     await deleteStorageFile(`user_banner_images/${userId}/${previousBannerFileName}`)
//   }

//   return {
//     bannerImage,
//     bannerImageFileName,
//   }
// }

export async function updateProfileAvatarImage({
  userId,
  file,
}: {
  userId: string
  file: File
}) {
  const result = await uploadProfileImage({
    userId,
    file,
    kind: "avatar",
  })

  return {
    profileImage: result.imageUrl,
    profileImageFileName: result.fileName,
  }
}

export async function updateProfileBannerImage({
  userId,
  file,
}: {
  userId: string
  file: File
}) {
  const result = await uploadProfileImage({
    userId,
    file,
    kind: "banner",
  })

  return {
    bannerImage: result.imageUrl,
    bannerImageFileName: result.fileName,
  }
}

export async function fetchMyProfile(userId: string): Promise<MyProfileData> {
  if (!userId) {
    throw new Error("User id is required.")
  }

  const userRef = doc(db, "users", userId)
  const userSnap = await getDoc(userRef)

  if (!userSnap.exists()) {
    throw new Error("User profile not found.")
  }

  const data = userSnap.data()

  return {
    uid: userSnap.id,
    username: data.username || "",
    firstName: data.firstName || "",
    lastName: data.lastName || "",
    bio: data.bio || data.userDescription || "",
    profileImage: data.profileImage || "",
    bannerImage: data.bannerImage || "",
    location: data.location || "",
    website: data.website || "",
    createdAt: data.createdAt || undefined,

    privacy: {
      profileVisibility: data.privacy?.profileVisibility || "public",
      showInSearch: data.privacy?.showInSearch ?? true,
    },

    preferences: normalizeUserPreferences(data.preferences),

    stats: {
      recipesCount: Number(data.stats?.recipesCount || 0),
      followersCount: Number(data.stats?.followersCount || 0),
      followingCount: Number(data.stats?.followingCount || 0),
      savedRecipesCount: Number(data.stats?.savedRecipesCount || 0),
    },

    restrictions: normalizeUserRestrictions(data.restrictions)
  }
}