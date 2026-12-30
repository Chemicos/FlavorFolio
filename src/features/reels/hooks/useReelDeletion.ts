import { useEffect, useRef, useState } from "react"
import { useSnackbar } from "../../../components/layout/SnackbarProvider"
import { Reel } from "../types/reel.types"
import { doc, getDoc } from "@firebase/firestore"
import { db } from "../../../firebase-config"
import { deleteReel } from "../services/reels.service"


interface UseReelDeletionProps {
    currentUserId: string | null
    onDeleted: (reelId: string) => void
    onRequested?: (reel: Reel) => void
}

export function useReelDeletion({
    currentUserId,
    onDeleted,
    onRequested,
}: UseReelDeletionProps) {
    const { showSnackbar } = useSnackbar()

    const [reelToDelete, setReelToDelete] = useState<Reel | null>(null)
    const [isDeletingReel, setIsDeletingReel] = useState(false)
    const [adminUserId, setAdminUserId] = useState<string | null>(null)
    const deletingRef = useRef(false)

    useEffect(() => {
        let active = true

        setAdminUserId(null)

        if (!currentUserId) return

        getDoc(doc(db, "users", currentUserId))
            .then((snapshot) => {
                if (!active) return

                const user = snapshot.data()

                if (
                    user?.admin === true ||
                    user?.role === "admin"
                ) {
                    setAdminUserId(currentUserId)
                }
            })
            .catch((error) => {
                console.error("Failed to verify admin role:", error)
            })

        return () => {
            active = false
        }
    }, [currentUserId])

    const canDeleteAnyReel = Boolean(
        currentUserId &&
        adminUserId === currentUserId
    )

    const requestReelDeletion = (reel: Reel) => {
        if (!currentUserId || deletingRef.current) return

        if (
            reel.userId !== currentUserId &&
            !canDeleteAnyReel
        ) {
            return
        }

        onRequested?.(reel)
        setReelToDelete(reel)
    }

    const cancelReelDeletion = () => {
        if (deletingRef.current) return

        setReelToDelete(null)
    }

    const confirmReelDeletion = async () => {
        if (!reelToDelete || deletingRef.current) return

        deletingRef.current = true
        setIsDeletingReel(true)

        try {
            await deleteReel(reelToDelete.reelId)

            onDeleted(reelToDelete.reelId)

            setReelToDelete(null)

            showSnackbar(
                "Reel deleted successfully.",
                "success"
            )
        } catch (error) {
            console.error("Failed to delete reel:", error)

            showSnackbar(
                "Failed to delete reel. Please try again.",
                "error"
            )
        } finally {
            deletingRef.current = false
            setIsDeletingReel(false)
        }
    }

    return {
        reelToDelete,
        isDeletingReel,
        canDeleteAnyReel,
        requestReelDeletion,
        cancelReelDeletion,
        confirmReelDeletion,
    }
}