import { createPortal } from "react-dom"
import { useReelDeletion } from "../hooks/useReelDeletion"
import DeleteWarningDialog from "../../home/components/recipe-view-drawer/DeleteWarningDialog"

interface ReelDeleteDialogProps {
    deletion: ReturnType<typeof useReelDeletion>
}

export default function ReelDeleteDialog({
    deletion,
}: ReelDeleteDialogProps) {
    const {
        reelToDelete,
        isDeletingReel,
        cancelReelDeletion,
        confirmReelDeletion,
    } = deletion

    return createPortal(
        <DeleteWarningDialog
            isOpen={Boolean(reelToDelete)}
            isDeleting={isDeletingReel}
            title="Delete reel?"
            description={`Are you sure you want to delete "${reelToDelete?.title || "this reel"}"? This action cannot be undone. The video, comments, likes and saves will no longer be available.`}
            confirmLabel="Delete"
            onCancel={cancelReelDeletion}
            onConfirm={confirmReelDeletion}
        />,
        document.body
    )
}