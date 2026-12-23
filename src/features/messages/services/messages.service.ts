import { addDoc, collection, deleteDoc, doc, documentId, getDoc, getDocs, increment, limit, onSnapshot, orderBy, query, serverTimestamp, setDoc, updateDoc, where, writeBatch } from "@firebase/firestore"
import { auth, db, functions, storage } from "../../../firebase-config"
import { ChatMessage, Conversation, ConversationParticipant, SharedRecipeMessage, SharedReelMessage } from "../types/messages.types"
import { deleteObject, getDownloadURL, ref, uploadBytes } from "firebase/storage"
import { httpsCallable } from "firebase/functions"
import { resolveStorageUrl } from "../../../utils/resolveStorageItems"

interface ShareReelCallableInput {
  reelId: string
  receiverId: string
  requestId: string
}

interface ShareReelCallableResult {
  conversationId: string
  messageId: string
  sharesCount: number
  alreadyCompleted: boolean
}

const shareReelCallable = httpsCallable<
  ShareReelCallableInput,
  ShareReelCallableResult
>(functions, "shareReel")

interface ShareRecipeCallableInput {
  recipeId: string
  receiverId: string
  requestId: string
}

interface ShareRecipeCallableResult {
  conversationId: string
  messageId: string
  alreadyCompleted: boolean
}

const shareRecipeCallable = httpsCallable<
  ShareRecipeCallableInput,
  ShareRecipeCallableResult
>(functions, "shareRecipe")

interface SendMessageCallableInput {
  conversationId: string
  receiverId: string
  text: string
  requestId: string
}

interface SendMessageCallableResult {
  conversationId: string
  messageId: string
  alreadyCompleted: boolean
}

const sendMessageCallable = httpsCallable<
  SendMessageCallableInput,
  SendMessageCallableResult
>(functions, "sendMessage")

interface BeginImageMessageInput {
  conversationId: string
  receiverId: string
  requestId: string
  text: string
}

interface BeginImageMessageResult {
  requestId: string
  uploadPath: string
  expiresAt: number
  status: "active" | "completed"
}

interface FinalizeImageMessageInput {
  requestId: string
  text: string
}

interface FinalizeImageMessageResult {
  conversationId: string
  messageId: string
  alreadyCompleted: boolean
}

interface CancelImageMessageResult {
  cancelled: boolean
  alreadyCompleted: boolean
  messageId: string
}

const beginImageMessageCallable = httpsCallable<
  BeginImageMessageInput,
  BeginImageMessageResult
>(functions, "beginImageMessage")

const finalizeImageMessageCallable = httpsCallable<
  FinalizeImageMessageInput,
  FinalizeImageMessageResult
>(functions, "finalizeImageMessage")

const cancelImageMessageCallable = httpsCallable<
  { requestId: string },
  CancelImageMessageResult
>(functions, "cancelImageMessage")

const FIRESTORE_IN_QUERY_LIMIT = 30

function chunkArray<T>(items: T[], chunkSize: number): T[][] {
  const chunks: T[][] = []

  for (
    let index = 0;
    index < items.length;
    index += chunkSize
  ) {
    chunks.push(
      items.slice(index, index + chunkSize)
    )
  }

  return chunks
}

export async function fetchConversationParticipants(
  userIds: string[]
): Promise<
  Record<string, ConversationParticipant>
> {
  const uniqueUserIds = [
    ...new Set(
      userIds
        .map((userId) => userId.trim())
        .filter(Boolean)
    ),
  ]

  if (!uniqueUserIds.length) {
    return {}
  }

  const userIdGroups = chunkArray(
    uniqueUserIds,
    FIRESTORE_IN_QUERY_LIMIT
  )

  const snapshots = await Promise.all(
    userIdGroups.map((userIdGroup) =>
      getDocs(
        query(
          collection(db, "users"),
          where(
            documentId(),
            "in",
            userIdGroup
          )
        )
      )
    )
  )

  const participants: Record<string,ConversationParticipant> = {}

  snapshots.forEach((snapshot) => {
    snapshot.docs.forEach((docSnap) => {
      const data = docSnap.data()

      participants[docSnap.id] = {
        userId: docSnap.id,
        username:
          data.username ||
          data.displayName ||
          "Unknown user",
        profileImage:
          data.profileImage || "",
      }
    })
  })

  return participants
}

export function getDirectConversationId(currentUserId: string, targetUserId: string) {
  return [currentUserId, targetUserId].sort().join("_")
}

async function isBlockedBetweenUsers(currentUserId: string, targetUserId: string) {
    const [currentBlockedTarget, currentBlockedByTarget] = await Promise.all([
        getDoc(doc(db, "users", currentUserId, "blockedUsers", targetUserId)),
        getDoc(doc(db, "users", currentUserId, "blockedBy", targetUserId)),
    ])

    return currentBlockedTarget.exists() || currentBlockedByTarget.exists()
}

export async function areUsersMutualFollowers(currentUserId: string, targetUserId: string) {
    const [currentFollowsTarget, targetFollowsCurrent] = await Promise.all([
        getDoc(doc(db, "users", currentUserId, "following", targetUserId)),
        getDoc(doc(db, "users", targetUserId, "following", currentUserId)),
    ])

    return currentFollowsTarget.exists() && targetFollowsCurrent.exists()
}

export async function canMessageUser(currentUserId: string, targetUserId: string) {
    if (currentUserId === targetUserId) return false

    const isBlocked = await isBlockedBetweenUsers(currentUserId, targetUserId)
    if (isBlocked) return false

    const isMutualFollow = await areUsersMutualFollowers(currentUserId, targetUserId)
    if (!isMutualFollow) return false

    return true
}

export async function createOrOpenDirectConversation({
  currentUserId,
  targetUserId,
}: {
  currentUserId: string
  targetUserId: string
}) {
  const allowed = await canMessageUser(currentUserId, targetUserId)

  if (!allowed) {
    throw new Error("You cannot message this user.")
  }

  const conversationId = getDirectConversationId(currentUserId, targetUserId)
  const conversationRef = doc(db, "conversations", conversationId)
  const existingConversation = await getDoc(conversationRef)

  if (existingConversation.exists()) {
    return conversationId
  }

  const [currentUserSnap, targetUserSnap] = await Promise.all([
    getDoc(doc(db, "users", currentUserId)),
    getDoc(doc(db, "users", targetUserId)),
  ])

  if (!currentUserSnap.exists() || !targetUserSnap.exists()) {
    throw new Error("User profile not found.")
  }

  const currentUser = currentUserSnap.data()
  const targetUser = targetUserSnap.data()

  await setDoc(conversationRef, {
    conversationId,
    type: "direct",
    participantIds: [currentUserId, targetUserId],
    participants: {
      [currentUserId]: {
        userId: currentUserId,
        username: currentUser.username || "Unknown",
        profileImage: currentUser.profileImage || "",
      },
      [targetUserId]: {
        userId: targetUserId,
        username: targetUser.username || "Unknown",
        profileImage: targetUser.profileImage || "",
      },
    },
    lastMessage: null,
    unreadCount: {
        [currentUserId]: 0,
        [targetUserId]: 0,
    },
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  })

    return conversationId
}

// export async function sendMessage({
//     conversationId,
//     senderId,
//     receiverId,
//     text,
// }: {
//     conversationId: string
//     senderId: string
//     receiverId: string
//     text: string
// }) {
//     const cleanText = text.trim()

//     if (!cleanText) return

//     const conversationRef = doc(
//         db,
//         "conversations",
//         conversationId
//     )

//     const conversationSnap = await getDoc(
//         conversationRef
//     )

//     if (!conversationSnap.exists()) {
//         throw new Error("Conversation not found.")
//     }

//     const allowed = await canMessageUser(
//         senderId,
//         receiverId
//     )

//     if (!allowed) {
//         throw new Error(
//         "You can’t send messages unless you follow each other."
//         )
//     }

//     const messageRef = doc(
//         collection(
//         db,
//         "conversations",
//         conversationId,
//         "messages"
//         )
//     )

//     const batch = writeBatch(db)

//     batch.set(messageRef, {
//         messageId: messageRef.id,
//         conversationId,
//         senderId,
//         receiverId,
//         text: cleanText,
//         type: "text",
//         isDeleted: false,
//         createdAt: serverTimestamp(),
//     })

//     batch.update(conversationRef, {
//         lastMessage: {
//         text: cleanText,
//         senderId,
//         type: "text",
//         createdAt: serverTimestamp(),
//         },
//         [`unreadCount.${receiverId}`]: increment(1),
//         updatedAt: serverTimestamp(),
//     })

//     await batch.commit()

//     return messageRef.id
// }

export async function sendMessage({
  conversationId,
  senderId,
  receiverId,
  text,
  requestId = crypto.randomUUID(),
}: {
  conversationId: string
  senderId: string
  receiverId: string
  text: string
  requestId?: string
}) {
  if (!senderId || auth.currentUser?.uid !== senderId) {
    throw new Error(
      "You must be signed in to send messages."
    )
  }

  const cleanText = text.trim()

  if (!cleanText) return

  const result = await sendMessageCallable({
    conversationId,
    receiverId,
    text: cleanText,
    requestId,
  })

  return result.data.messageId
}

export function subscribeToConversations(
    currentUserId: string,
    callback: (conversations: Conversation[]) => void,
    onError?: (error: Error) => void
) {
    const conversationsQuery = query(
        collection(db, "conversations"),
        where("participantIds", "array-contains", currentUserId),
        orderBy("updatedAt", "desc")
    )

    return onSnapshot(
        conversationsQuery,
        (snapshot) => {
        const conversations = snapshot.docs.map((docSnap) => ({
            ...(docSnap.data() as Conversation),
            conversationId: docSnap.id,
        }))

        callback(conversations)
        },
        onError
    )
}

// async function resolveMessageMediaUrls(
//     message: ChatMessage
// ): Promise<ChatMessage> {
//     if (message.type === "recipe" && message.recipe) {
//         const image = await resolveStorageUrl(
//             message.recipe.image
//         )

//         return {
//             ...message,
//             recipe: {
//                 ...message.recipe,
//                 image,
//             },
//         }
//     }

//     if (message.type === "reel" && message.reel) {
//         const [videoUrl, thumbnail] = await Promise.all([
//             resolveStorageUrl(message.reel.videoUrl),
//             resolveStorageUrl(message.reel.thumbnail),
//         ])

//         return {
//             ...message,
//             reel: {
//                 ...message.reel,
//                 videoUrl,
//                 thumbnail,
//             },
//         }
//     }

//     return message
// }

async function resolveMessageMediaUrls(
  message: ChatMessage
): Promise<ChatMessage> {
  if (message.type === "image") {
    const imageUrl = await resolveStorageUrl(
      message.imageUrl
    )

    return {
      ...message,
      imageUrl,
    }
  }

  if (message.type === "recipe" && message.recipe) {
    const image = await resolveStorageUrl(
      message.recipe.image
    )

    return {
      ...message,
      recipe: {
        ...message.recipe,
        image,
      },
    }
  }

  if (message.type === "reel" && message.reel) {
    const [videoUrl, thumbnail] = await Promise.all([
      resolveStorageUrl(message.reel.videoUrl),
      resolveStorageUrl(message.reel.thumbnail),
    ])

    return {
      ...message,
      reel: {
        ...message.reel,
        videoUrl,
        thumbnail,
      },
    }
  }

  return message
}

export function subscribeToConversationMessages(
    conversationId: string,
    callback: (messages: ChatMessage[]) => void,
    onError?: (error: Error) => void
) {
    const messagesQuery = query(
        collection(db, "conversations", conversationId, "messages"),
        orderBy("createdAt", "asc"),
        limit(80)
    )

    let isActive = true
    let snapshotVersion = 0

    const unsubscribe = onSnapshot(
        messagesQuery,
        async (snapshot) => {
            const currentVersion = ++snapshotVersion

            try {
                const messages = snapshot.docs.map((docSnap) => ({
                    ...(docSnap.data() as ChatMessage),
                    messageId: docSnap.id,
                }))

                const resolvedMessages = await Promise.all(messages.map(resolveMessageMediaUrls))

                if (!isActive || currentVersion !== snapshotVersion) {
                    return
                }

                callback(resolvedMessages)
            } catch (error) {
                if (!isActive || currentVersion !== snapshotVersion) {
                    return
                }

                onError?.(
                    error instanceof Error
                        ? error
                        : new Error("Failed to load messages.")
                )
            }
        },
        (error) => {
            snapshotVersion++
            onError?.(error)
        }
    )

    return () => {
        isActive = false
        unsubscribe()
    }
}

export async function markConversationAsRead({
    conversationId,
    userId,
}: {
    conversationId: string
    userId: string
}) {
    const conversationRef = doc(db, "conversations", conversationId)

    await updateDoc(conversationRef, {
        [`unreadCount.${userId}`]: 0,
        [`lastReadAt.${userId}`]: serverTimestamp(),
    })
}

export async function deleteMessage({
    conversationId,
    messageId,
    currentUserId,
}: {
    conversationId: string
    messageId: string
    currentUserId: string
}) {
    const messageRef = doc(
        db,
        "conversations",
        conversationId,
        "messages",
        messageId
    )

    const messageSnap = await getDoc(messageRef)

    if (!messageSnap.exists()) {
        throw new Error("Message not found.")
    }

    const messageData = messageSnap.data()

    if (messageData.senderId !== currentUserId) {
        throw new Error("You can only delete your own messages.")
    }

    if (messageData.type === "image" && messageData.imagePath) {
        try {
            await deleteObject(ref(storage, messageData.imagePath))
        } catch (error: any) {
            if (error?.code !== "storage/object-not-found") {
                console.error("Failed to delete message image:", error)
            }
        }
    }

    await deleteDoc(messageRef)

    const latestMessagesQuery = query(
        collection(db, "conversations", conversationId, "messages"),
        orderBy("createdAt", "desc"),
        limit(1)
    )

    const latestMessagesSnap = await getDocs(latestMessagesQuery)
    const conversationRef = doc(db, "conversations", conversationId)

    if (latestMessagesSnap.empty) {
        await updateDoc(conversationRef, {
        lastMessage: null,
        updatedAt: serverTimestamp(),
        })

        return
    }

    const latestMessage = latestMessagesSnap.docs[0].data()

    await updateDoc(conversationRef, {
        lastMessage: {
            text:
                latestMessage.text ||
                (latestMessage.type === "image" ? "Sent an image" : ""),
            type: latestMessage.type || "text",
            senderId: latestMessage.senderId || "",
            createdAt: latestMessage.createdAt || serverTimestamp(),
        },
        updatedAt: latestMessage.createdAt || serverTimestamp(),
    })
}

// function buildMessageImagePath({
//     conversationId,
//     senderId,
//     file,
// }: {
//     conversationId: string
//     senderId: string
//     file: File
// }) {
//     const extension = file.name.split(".").pop() || "jpg"
//     const fileName = `${Date.now()}_${crypto.randomUUID()}.${extension}`

//     return {
//         fileName,
//         path: `conversation_images/${conversationId}/${senderId}/${fileName}`,
//     }
// }

// function validateImageFile(file: File) {
//     const allowedTypes = ["image/jpeg", "image/png", "image/webp"]

//     if (!allowedTypes.includes(file.type)) {
//         throw new Error("Only JPG, PNG or WEBP images are allowed.")
//     }

//     const maxSizeMb = 8
//     const maxSizeBytes = maxSizeMb * 1024 * 1024

//     if (file.size > maxSizeBytes) {
//         throw new Error(`Image must be smaller than ${maxSizeMb}MB.`)
//     }
// }

function validateImageFile(file: File) {
  const allowedTypes = [
    "image/jpeg",
    "image/png",
    "image/webp",
  ]

  if (!allowedTypes.includes(file.type)) {
    throw new Error(
      "Only JPG, PNG or WEBP images are allowed."
    )
  }

  if (file.size <= 0) {
    throw new Error("The selected image is empty.")
  }

  const maxSizeMb = 8
  const maxSizeBytes = maxSizeMb * 1024 * 1024

  if (file.size > maxSizeBytes) {
    throw new Error(
      `Image must be smaller than ${maxSizeMb}MB.`
    )
  }
}

export async function sendImageMessage({
  conversationId,
  senderId,
  receiverId,
  file,
  text = "",
  requestId = crypto.randomUUID(),
}: {
  conversationId: string
  senderId: string
  receiverId: string
  file: File
  text?: string
  requestId?: string
}) {
  if (!senderId || auth.currentUser?.uid !== senderId) {
    throw new Error(
      "You must be signed in to send messages."
    )
  }

  validateImageFile(file)

  const cleanText = text.trim()

  if (cleanText.length > 2000) {
    throw new Error(
      "Message cannot exceed 2000 characters."
    )
  }

  const beginResponse = await beginImageMessageCallable({
    conversationId,
    receiverId,
    requestId,
    text: cleanText,
  })

  const session = beginResponse.data

  if (session.status === "completed") {
    return session.requestId
  }

  try {
    const storageRef = ref(
      storage,
      session.uploadPath
    )

    await uploadBytes(storageRef, file, {
      contentType: file.type,

      customMetadata: {
        senderId,
        requestId: session.requestId,
      },
    })

    const result = await finalizeImageMessageCallable({
      requestId: session.requestId,
      text: cleanText,
    })

    return result.data.messageId
  } catch (error) {
    try {
      const cancelResponse =
        await cancelImageMessageCallable({
          requestId: session.requestId,
        })

      if (cancelResponse.data.alreadyCompleted) {
        return cancelResponse.data.messageId
      }
    } catch (cancelError) {
      console.error(
        "Failed to cancel image message:",
        cancelError
      )
    }

    throw error
  }
}

// export async function sendImageMessage({
//     conversationId,
//     senderId,
//     receiverId,
//     file,
//     text = "",
// }: {
//     conversationId: string
//     senderId: string
//     receiverId: string
//     file: File
//     text?: string
// }) {
//     validateImageFile(file)

//     const conversationRef = doc(
//         db,
//         "conversations",
//         conversationId
//     )

//     const conversationSnap = await getDoc(
//         conversationRef
//     )

//     if (!conversationSnap.exists()) {
//         throw new Error("Conversation not found.")
//     }

//     const allowed = await canMessageUser(
//         senderId,
//         receiverId
//     )

//     if (!allowed) {
//         throw new Error(
//         "You can’t send messages unless you follow each other."
//         )
//     }

//     const { fileName, path } = buildMessageImagePath({
//         conversationId,
//         senderId,
//         file,
//     })

//     const storageRef = ref(storage, path)

//     await uploadBytes(storageRef, file, {
//         contentType: file.type,
//     })

//     const imageUrl = await getDownloadURL(storageRef)
//     const cleanText = text.trim()

//     const messageRef = doc(
//         collection(
//         db,
//         "conversations",
//         conversationId,
//         "messages"
//         )
//     )

//     const batch = writeBatch(db)

//     batch.set(messageRef, {
//         messageId: messageRef.id,
//         conversationId,
//         senderId,
//         receiverId,
//         text: cleanText,
//         type: "image",
//         imageUrl,
//         imagePath: path,
//         imageFileName: fileName,
//         isDeleted: false,
//         createdAt: serverTimestamp(),
//     })

//     batch.update(conversationRef, {
//         lastMessage: {
//         text: cleanText || "Sent an image",
//         senderId,
//         type: "image",
//         createdAt: serverTimestamp(),
//         },
//         [`unreadCount.${receiverId}`]: increment(1),
//         updatedAt: serverTimestamp(),
//     })

//     try {
//         await batch.commit()
//     } catch (error) {
//         try {
//         await deleteObject(storageRef)
//         } catch (cleanupError) {
//         console.error(
//             "Failed to clean up message image:",
//             cleanupError
//         )
//         }

//         throw error
//     }

//     return messageRef.id
// }

// export async function shareRecipeMessage({
//     senderId,
//     receiverId,
//     recipe,
// }: {
//     senderId: string
//     receiverId: string
//     recipe: SharedRecipeMessage
// }) {
//     const allowed = await canMessageUser(
//         senderId,
//         receiverId
//     )

//     if (!allowed) {
//         throw new Error(
//         "You can’t share recipes unless you follow each other."
//         )
//     }

//     const conversationId =
//         await createOrOpenDirectConversation({
//         currentUserId: senderId,
//         targetUserId: receiverId,
//         })

//     const conversationRef = doc(
//         db,
//         "conversations",
//         conversationId
//     )

//     const messageRef = doc(
//         collection(
//         db,
//         "conversations",
//         conversationId,
//         "messages"
//         )
//     )

//     const batch = writeBatch(db)

//     batch.set(messageRef, {
//         messageId: messageRef.id,
//         conversationId,
//         senderId,
//         receiverId,
//         text: "",
//         type: "recipe",
//         recipe,
//         isDeleted: false,
//         createdAt: serverTimestamp(),
//     })

//     batch.update(conversationRef, {
//         lastMessage: {
//         text: `Shared a recipe: ${recipe.title}`,
//         senderId,
//         type: "recipe",
//         createdAt: serverTimestamp(),
//         },
//         [`unreadCount.${receiverId}`]: increment(1),
//         updatedAt: serverTimestamp(),
//     })

//     await batch.commit()

//     return {
//         conversationId,
//         messageId: messageRef.id,
//     }
// }

// export async function shareReelMessage({
//   senderId,
//   receiverId,
//   reel,
// }: {
//   senderId: string
//   receiverId: string
//   reel: SharedReelMessage
// }) {
//   const allowed = await canMessageUser(senderId, receiverId)

//   if (!allowed) {
//     throw new Error(
//       "You can’t share reels unless you follow each other."
//     )
//   }

//   const conversationId =
//     await createOrOpenDirectConversation({
//       currentUserId: senderId,
//       targetUserId: receiverId,
//     })

//   const conversationRef = doc(db, "conversations", conversationId)

//   const reelRef = doc(db, "reels", reel.reelId)

//   const reelSnapshot = await getDoc(reelRef)

//   if (!reelSnapshot.exists()) {
//     throw new Error("Reel does not exist.")
//   }

//   const messageRef = doc(
//     collection(db, "conversations", conversationId, "messages")
//   )

//   const batch = writeBatch(db)

//   batch.set(messageRef, {
//     messageId: messageRef.id,
//     conversationId,
//     senderId,
//     receiverId,
//     text: "",
//     type: "reel",
//     reel,
//     isDeleted: false,
//     createdAt: serverTimestamp(),
//   })

//   batch.update(conversationRef, {
//     lastMessage: {
//       text: `Shared a reel: ${reel.title}`,
//       senderId,
//       type: "reel",
//       createdAt: serverTimestamp(),
//     },
//     [`unreadCount.${receiverId}`]: increment(1),
//     updatedAt: serverTimestamp(),
//   })

//   batch.update(reelRef, {
//     sharesCount: increment(1),
//     updatedAt: serverTimestamp(),
//   })

//   await batch.commit()

//   return {
//     conversationId,
//     messageId: messageRef.id,
//   }
// }

export async function shareRecipeMessage({
  senderId,
  receiverId,
  recipe,
  requestId = crypto.randomUUID(),
}: {
  senderId: string
  receiverId: string
  recipe: SharedRecipeMessage
  requestId?: string
}) {
  if (!senderId || auth.currentUser?.uid !== senderId) {
    throw new Error(
      "You must be signed in to share recipes."
    )
  }

  const result = await shareRecipeCallable({
    recipeId: recipe.recipeId,
    receiverId,
    requestId,
  })

  return result.data
}

export async function shareReelMessage({
  senderId,
  receiverId,
  reel,
  requestId = crypto.randomUUID(),
}: {
  senderId: string
  receiverId: string
  reel: SharedReelMessage
  requestId?: string
}) {
  if (!senderId || auth.currentUser?.uid !== senderId) {
    throw new Error(
      "You must be signed in to share reels."
    )
  }

  const result = await shareReelCallable({
    reelId: reel.reelId,
    receiverId,
    requestId,
  })

  return result.data
}