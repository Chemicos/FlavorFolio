import { getDownloadURL, ref } from "firebase/storage"
import { storage } from "../firebase-config"

const storageUrlCache = new Map<string, Promise<string>>()

export async function resolveStorageUrl(
    value: string | null | undefined
): Promise<string> {
    if (!value) return ""

    if (!value.startsWith("gs://")) {
        return value
    }

    const cached = storageUrlCache.get(value)

    if (cached) return cached

    const request = getDownloadURL(ref(storage, value))
        .catch((error) => {
            storageUrlCache.delete(value)
            console.error("Failed to resolve Storage URL:", value, error)
            return ""
        })

    storageUrlCache.set(value, request)

    return request
}

export async function resolveStorageImage(
    image: string | null | undefined
): Promise<string> {
    return resolveStorageUrl(image)
}