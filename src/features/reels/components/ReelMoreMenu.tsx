import MoreHorizRoundedIcon from "@mui/icons-material/MoreHorizRounded"
import DeleteOutlineRoundedIcon from "@mui/icons-material/DeleteOutlineRounded"

import { useRef, useState } from "react"
import { useDismissibleLayer } from "../../../hooks/useDismissibleLayer"
import { Reel } from "../types/reel.types"
import { AnimatePresence, motion } from "motion/react"

interface ReelDeleteMenuProps {
    reel: Reel
    currentUserId: string | null
    canDeleteAnyReel?: boolean
    onDelete?: (reel: Reel) => void
}

export default function ReelMoreMenu({
    reel,
    currentUserId,
    canDeleteAnyReel = false,
    onDelete, 
}: ReelDeleteMenuProps) {
    
    const [isOpen, setIsOpen] = useState(false)

    const menuRef = useRef<HTMLDivElement | null>(null)

    useDismissibleLayer({
        isOpen,
        refs: [menuRef],
        onDismiss: () => setIsOpen(false),
    })

    const canDelete = Boolean(
        currentUserId &&
        onDelete &&
        (
            reel.userId === currentUserId ||
            canDeleteAnyReel
        )
    )

    if (!canDelete) return null

    return (
        <div
            ref={menuRef}
            className="relative shrink-0"
            onClick={(event) => event.stopPropagation()}
        >
            <button
                type="button"
                aria-label="More reel options"
                aria-expanded={isOpen}
                onClick={() => setIsOpen((previous) => !previous)}
                className="flex h-9 w-9 items-center justify-center rounded-full bg-black/25 text-white backdrop-blur-md transition hover:bg-white/10"
            >
                <MoreHorizRoundedIcon sx={{ fontSize: 22 }} />
            </button>

            <AnimatePresence>
                {isOpen && (
                    <motion.div
                        initial={{ opacity: 0, y: -4, scale: 0.96 }}
                        animate={{ opacity: 1, y: 0, scale: 1 }}
                        exit={{ opacity: 0, y: -4, scale: 0.96 }}
                        transition={{ duration: 0.15 }}
                        className="absolute right-0 top-full z-50 mt-2 w-44 overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--dropdown-bg)] p-1 shadow-[var(--shadow-dropdown)]"
                    >
                        <button
                            type="button"
                            onClick={() => {
                                setIsOpen(false)
                                onDelete?.(reel)
                            }}
                            className="flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left text-sm text-[var(--danger-text)] transition hover:bg-[var(--danger-soft-hover)]"
                        >
                            <DeleteOutlineRoundedIcon sx={{ fontSize: 18 }} />
                            Delete reel
                        </button>
                    </motion.div>
                )}
            </AnimatePresence>
        </div>
    )
}
