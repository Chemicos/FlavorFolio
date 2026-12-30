import { useState } from "react";
import ReelsFeed from "../components/ReelsFeed";
import { Reel } from "../types/reel.types";
import { useReels } from "../hooks/useReels";
import { AnimatePresence } from "motion/react";
import ReelCommentModal from "../components/ReelCommentModal";
import { useLikedReels } from "../hooks/useLikedReels";
import { SharedReelMessage } from "../../messages/types/messages.types";
import ShareRecipeModal from "../../messages/components/ShareRecipeModal";
import { useSnackbar } from "../../../components/layout/SnackbarProvider";
import { useSavedReels } from "../hooks/useSavedReels";
import { useReelDeletion } from "../hooks/useReelDeletion";
import ReelDeleteDialog from "../components/ReelDeleteDialog";


export default function ReelsPage() {
  const { showSnackbar } = useSnackbar()
  const [selectedReel, setSelectedReel] = useState<Reel | null>(null)
  const [reelToShare, setReelToShare] = useState<SharedReelMessage | null>(null)

  const {
    reels,
    isLoading,
    error,
    updateReelCommentsCount,
    updateReelLikesCount,
    updateReelSavesCount,
    removeReelFromFeed,
  } = useReels()

  const {currentUserId, likedReelIds,} = useLikedReels()
  const {savedReelIds} = useSavedReels()

  const reelDeletion = useReelDeletion({
      currentUserId,

      onRequested: () => {
          setSelectedReel(null)
      },

      onDeleted: (reelId) => {
          removeReelFromFeed(reelId)

          setSelectedReel((previous) =>
              previous?.reelId === reelId
                  ? null
                  : previous
          )
      },
  })

  const activeSelectedReel = selectedReel
    ? reels.find(
        (reel) =>
          reel.reelId === selectedReel.reelId
      ) || selectedReel
    : null

  const handleOpenShareReel = (
    reel: Reel
  ) => {
    setReelToShare({
      reelId: reel.reelId,
      title:
        reel.title || "Recipe reel",
      description:
        reel.description || "",
      videoUrl:
        reel.videoUrl || "",
      thumbnail:
        reel.thumbnail || "",
      authorUsername:
        reel.author?.username || "Unknown",
      meal:
        reel.meal || "",
      durationSeconds: Number(
        reel.duration || 0
      ),
    })
  }

  const handleActiveReelChange = (reelId: string) => {
    setSelectedReel((current) => {
      if (!current || current.reelId === reelId) {
        return current
      }

      return null
    })
  }

  return (
     <>
        <main className="fixed inset-x-0 bottom-0 top-16 overflow-hidden bg-[var(--bg-primary)]">
          <ReelsFeed
            reels={reels}
            isLoading={isLoading}
            error={error}
            currentUserId={currentUserId}
            likedReelIds={likedReelIds}
            savedReelIds={savedReelIds}
            onCommentsClick={setSelectedReel}
            onActiveReelChange={handleActiveReelChange}
            onShareClick={handleOpenShareReel}
            onLikeStateChange={(
              reelId,
              _isLiked,
              likesCount
            ) => {
              updateReelLikesCount(
                reelId,
                likesCount
              )
            }}
            onSaveStateChange={(
              reelId,
              _isSaved,
              savesCount
            ) => {
              updateReelSavesCount(
                reelId,
                savesCount
              )
            }}
            canDeleteAnyReel={reelDeletion.canDeleteAnyReel}
            onDeleteReel={reelDeletion.requestReelDeletion}
          />

          <AnimatePresence>
            {activeSelectedReel && (
              <ReelCommentModal
                key={activeSelectedReel.reelId}
                reel={activeSelectedReel}
                variant="feed"
                onClose={() =>
                  setSelectedReel(null)
                }
                onCommentsCountChange={
                  updateReelCommentsCount
                }
              />
            )}
          </AnimatePresence>

          <ShareRecipeModal
            isOpen={Boolean(reelToShare)}
            currentUserId={currentUserId}
            reel={reelToShare}
            onClose={() =>
              setReelToShare(null)
            }
            onShared={(username) => {
              showSnackbar(
                `Reel shared with ${username}.`,
                "success"
              )

              setReelToShare(null)
            }}
          />

          <ReelDeleteDialog deletion={reelDeletion} />
        </main>
    </>
  )
}
