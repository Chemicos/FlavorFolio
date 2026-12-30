import { CircularProgress } from "@mui/material";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useMyProfile } from "../hooks/useMyProfile";
import { useDebounce } from "../../recipe-review/hooks/useDebounce";
import { AnimatePresence, motion } from "motion/react";
import { useMyProfileRecipes } from "../hooks/useMyProfileRecipes";

import MyProfileHeader from "../components/MyProfileHeader";
import ProfileRecipeTabs, { ProfileRecipeTabItem, ProfileRecipeTabValue } from "../components/ProfileRecipeTabs";
import ProfileContentToolbar, { ProfileContentSortValue, ProfileContentViewMode } from "../components/ProfileContentToolbar";
import ProfileRecipeGrid, { ProfileRecipeGridItem } from "../components/ProfileRecipeGrid";
import ProfileRecipeGridSkeleton from "../components/ProfileRecipeGridSkeleton";
import MyProfileEditForm from "../components/MyProfileEditForm";
import { useSnackbar } from "../../../components/layout/SnackbarProvider";
import { Recipe } from "../../home/types";
import { CurrentUserCardData } from "../../home/types/recipeCard.types";
import { fetchProfileRecipeById, subscribeToProfileRecipeById } from "../services/profileRecipes.service";
import ViewRecipeDrawer from "../../home/components/recipe-view-drawer/ViewRecipeDrawer";
import PostRecipeDrawer from "../../home/components/post-recipe/PostRecipeDrawer";
import { useNavigate, useSearchParams } from "react-router-dom";
import DeleteWarningDialog from "../../home/components/recipe-view-drawer/DeleteWarningDialog";
import MyProfileEditFormLoading from "../components/MyProfileEditFormLoading";
import { ProfileConnectionType, subscribeToMyFollowingUserIds } from "../services/profileConnections.service";
import ProfileConnectionsModal from "../components/ProfileConnectionsModal";
import { blockUser, subscribeToBlockedByUserIds, subscribeToBlockedUserIds } from "../../account-settings/services/blockedUsers.service";
import { SharedRecipeMessage, SharedReelMessage } from "../../messages/types/messages.types";
import ShareRecipeModal from "../../messages/components/ShareRecipeModal";
import { useUserCapabilities } from "../../../components/permissions/UserCapabilitiesContext";
import { useMyProfileReels } from "../hooks/useMyProfileReels";
import ProfileReelGridSkeleton from "../components/ProfileReelGridSkeleton";
import ProfileReelGrid from "../components/ProfileReelGrid";
import { Reel } from "../../reels/types/reel.types";
import ReelCommentModal from "../../reels/components/ReelCommentModal";
import ViewReelDrawer from "../../reels/components/ViewReelDrawer";
import { useLikedReels } from "../../reels/hooks/useLikedReels";
import { useSavedReels } from "../../reels/hooks/useSavedReels";
import ProfileContentSwitcher from "../components/ProfileContentSwitcher";
import ReelCommentsSlider from "../../reels/components/ReelCommentsSlider";
import { FirebaseError } from "firebase/app";
import { useReelDeletion } from "../../reels/hooks/useReelDeletion";
import ReelDeleteDialog from "../../reels/components/ReelDeleteDialog";

type ProfileContentType = "recipes" | "reels"

export default function MyProfilePage() {
  const navigate = useNavigate()
  const [activeRecipeTab, setActiveRecipeTab] = useState<ProfileRecipeTabValue>("my-recipes")
  const { 
    userId,
    profile, 
    isLoading: isProfileLoading,
    isBannerUploading,
    isAvatarUploading,
    uploadBannerImage,
    uploadAvatarImage,
    isProfileSaving,
    saveProfile,
    updateViewModePreference,
  } = useMyProfile()

  const {
    recipes,
    savedRecipes,
    isLoading: isRecipesLoading,
    isActionLoading,
    error: recipesError,
    deleteRecipe,
    setRecipes,
    setSavedRecipes,
  } = useMyProfileRecipes(userId)

  
  const [selectedRecipe, setSelectedRecipe] = useState<Recipe | null>(null)
  const [selectedRecipeId, setSelectedRecipeId] = useState<string | null>(null)
  const [isRecipeDrawerLoading, setIsRecipeDrawerLoading] = useState(false)
  
  const [selectedReel, setSelectedReel] = useState<Reel | null>(null)
  const [commentsReel, setCommentsReel] = useState<Reel | null>(null)

  const {likedReelIds} = useLikedReels()
  const {savedReelIds} = useSavedReels()
  
  const [editingRecipe, setEditingRecipe] = useState<Recipe | null>(null)
  const [isRecipeEditLoading, setIsRecipeEditLoading] = useState(false)
  const isProfileOverlayOpen = Boolean(
    selectedRecipe ||
    editingRecipe ||
    isRecipeDrawerLoading ||
    isRecipeEditLoading ||
    selectedReel ||
    commentsReel
  )
  
  const { showSnackbar } = useSnackbar()
  const {restrictions} = useUserCapabilities()
  
  const [searchQuery, setSearchQuery] = useState("")
  const debouncedSearchQuery = useDebounce(searchQuery, 1000)
  const isSearching = searchQuery.trim() !== debouncedSearchQuery.trim()
  
  const [searchParams, setSearchParams] = useSearchParams()
  const recipeIdFromUrl = searchParams.get("recipeId")
  
  const [contentType, setContentType] = useState<ProfileContentType>("recipes")
  const [sortBy, setSortBy] = useState<ProfileContentSortValue>("latest")
  const [category, setCategory] = useState("all")
  const [viewMode, setViewMode] = useState<ProfileContentViewMode>("grid")
  const [isEditingProfile, setIsEditingProfile] = useState(false)
  const [isProfileEditLoading, setIsProfileEditLoading] = useState(false)
  
  const [recipeToDelete, setRecipeToDelete] = useState<ProfileRecipeGridItem | null>(null)
  
  const [recipeToShare, setRecipeToShare] = useState<SharedRecipeMessage | null>(null)
  const [reelToShare, setReelToShare] = useState<SharedReelMessage | null>(null)
  
  const {
    reels,
    savedReels,
    setReels,
    setSavedReels,
    isLoading: isReelsLoading,
    isSavedReelsLoading,
    error: reelsError,
  } = useMyProfileReels(userId, savedReelIds)

  const reelDeletion = useReelDeletion({
    currentUserId: userId,

    onRequested: () => {
        setCommentsReel(null)
    },

    onDeleted: (reelId) => {
        setReels((previous) =>
            previous.filter(
                (reel) => reel.reelId !== reelId
            )
        )

        setSavedReels((previous) =>
            previous.filter(
                (reel) => reel.reelId !== reelId
            )
        )

        setSelectedReel((previous) =>
            previous?.reelId === reelId
                ? null
                : previous
        )

        setCommentsReel(null)
    },
  })
  const isCurrentReelsLoading = isReelsLoading || (activeRecipeTab === "saved-recipes" && isSavedReelsLoading)
  
  const buildSharedRecipeFromRecipe = (recipe: Recipe): SharedRecipeMessage => ({
    recipeId: recipe.recipeId || recipe.id || "",
    title: recipe.title || "Untitled recipe",
    image: recipe.image || "",
    authorUsername:
      recipe.author?.username ||
      recipe.user ||
      profile?.username ||
      "Unknown",
    cuisine: recipe.cuisine || "",
    meal: recipe.meal || "",
    difficulty: recipe.difficulty || "",
    durationMinutes: Number(recipe.durationMinutes || 0),
  })

  const buildSharedRecipeFromGridItem = (
    recipe: ProfileRecipeGridItem
  ): SharedRecipeMessage => ({
    recipeId: recipe.id || "",
    title: recipe.title || "Untitled recipe",
    image: recipe.image || "",
    authorUsername: profile?.username || "Unknown",
    cuisine: recipe.category || "",
    meal: recipe.meal || "",
    difficulty: recipe.difficulty || "",
    durationMinutes: Number(recipe.durationMinutes || 0),
  })

  const handleShareRecipeFromDrawer = (recipe: Recipe) => {
    setRecipeToShare(buildSharedRecipeFromRecipe(recipe))
  }

  const handleShareRecipeFromGrid = (recipe: ProfileRecipeGridItem) => {
    setRecipeToShare(buildSharedRecipeFromGridItem(recipe))
  }

  const [followingUserIds, setFollowingUserIds] = useState<string[]>([])
  
  const [connectionsModalType, setConnectionsModalType] = useState<ProfileConnectionType | null>(null)
  
  const [blockedUserIds, setBlockedUserIds] = useState<string[]>([])
  const [blockedByUserIds, setBlockedByUserIds] = useState<string[]>([])
  const [isBlockLoading, setIsBlockLoading] = useState(false)
  
  const profileTabs = useMemo<ProfileRecipeTabItem[]>(() => {
    if (contentType === "reels") {
      return [
        {
          value: "my-recipes",
          label: "Published",
          count: reels.filter((reel) => reel.status === "published").length,
        },
        {
          value: "saved-recipes",
          label: "Saved",
          count: savedReelIds.length,
        },
        {
          value: "pending-recipes",
          label: "Pending",
          count: reels.filter((reel) => reel.status === "pending").length,
        },
        {
          value: "needs-revision",
          label: "Needs revision",
          count: reels.filter((reel) => reel.status === "needs_revision").length,
        },
        {
          value: "drafts",
          label: "Drafts",
          count: reels.filter((reel) => reel.status === "draft").length,
        },
      ]
    }

    return [
      {
        value: "my-recipes",
        label: "Published",
        count: recipes.filter((recipe) => recipe.status === "published").length,
      },
      {
        value: "saved-recipes",
        label: "Saved",
        count: savedRecipes.length,
      },
      {
        value: "pending-recipes",
        label: "Pending",
        count: recipes.filter((recipe) => recipe.status === "pending").length,
      },
      {
        value: "needs-revision",
        label: "Needs revision",
        count: recipes.filter((recipe) => recipe.status === "needs_revision").length,
      },
      {
        value: "drafts",
        label: "Drafts",
        count: recipes.filter((recipe) => recipe.status === "draft").length,
      },
    ]
  }, [contentType, recipes, savedRecipes, reels, savedReelIds])

  const categories = useMemo(
    () => ["Breakfast", "Lunch", "Dinner", "Dessert", "Snack"],[]
  )

  const currentUser = useMemo<CurrentUserCardData | null>(() => {
    if (!userId || !profile) return null

    return {
      uid: userId,
      username: profile.username || "",
      profileImage: profile.profileImage || "",
    }
  }, [userId, profile])
  
  useEffect(() => {
    if (!profile?.preferences?.profileViewMode) return

    setViewMode(profile.preferences.profileViewMode)
  }, [profile?.preferences?.profileViewMode])

  useEffect(() => {
    if (!userId) {
      setFollowingUserIds([])
      return
    }

    const unsubscribe = subscribeToMyFollowingUserIds({
      userId,
      onChange: setFollowingUserIds,
      onError: (error) => {
        console.error("Failed to load following user ids:", error)
      },
    })

    return () => unsubscribe()
  }, [userId])

  useEffect(() => {
    if (!userId) {
      setBlockedUserIds([])
      setBlockedByUserIds([])
      return
    }

    const unsubBlocked = subscribeToBlockedUserIds({
      userId,
      onChange: setBlockedUserIds,
      onError: (error) => console.error("Failed to load blocked users:", error),
    })

    const unsubBlockedBy = subscribeToBlockedByUserIds({
      userId,
      onChange: setBlockedByUserIds,
      onError: (error) => console.error("Failed to load blocked by users:", error),
    })

    return () => {
      unsubBlocked()
      unsubBlockedBy()
    }
  }, [userId])

  const handleBlockCommentAuthor = async (user: {
    userId: string
    username: string
    profileImage?: string
  }) => {
    if (!userId || user.userId === userId || isBlockLoading) return

    try {
      setIsBlockLoading(true)

      await blockUser({
        currentUserId: userId,
        targetUserId: user.userId,
        targetUsername: user.username || "User",
        targetProfileImage: user.profileImage || "",
      })

      setSavedRecipes((prev) =>
        prev.filter((recipe) => recipe.userId !== user.userId)
      )

      setBlockedUserIds((prev) =>
        prev.includes(user.userId) ? prev : [...prev, user.userId]
      )

      setFollowingUserIds((prev) => prev.filter((id) => id !== user.userId))

      showSnackbar(`${user.username} has been blocked.`, "success")
    } catch (error) {
      console.error("Failed to block comment author:", error)
      showSnackbar("Failed to block user. Please try again.", "error")
    } finally {
      setIsBlockLoading(false)
    }
  }

  const handleOpenShareReel = (reel: Reel) => {
    setReelToShare({
      reelId: reel.reelId,
      title: reel.title || "Recipe reel",
      description: reel.description || "",
      videoUrl: reel.videoUrl || "",
      thumbnail: reel.thumbnail || "",
      authorUsername: reel.author?.username || profile?.username || "Unknown",
      meal: reel.meal || "",
      durationSeconds: Number(reel.duration || 0),
    })
  }

  const handleOpenRecipeDrawer = (recipe: ProfileRecipeGridItem) => {
    setEditingRecipe(null)
    setSelectedRecipeId(recipe.id)

    setSearchParams((currentParams) => {
      const nextParams = new URLSearchParams(currentParams)
      nextParams.set("recipeId", recipe.id)
      return nextParams
    }, {replace: true})
  }

  const handleOpenProfileEditor = async () => {
    setIsProfileEditLoading(true)
    setIsEditingProfile(false)

    await new Promise((resolve) => setTimeout(resolve, 220))

    setIsEditingProfile(true)
    setIsProfileEditLoading(false)
  }

  useEffect(() => {
    if (!selectedRecipeId) {
      setSelectedRecipe(null)
      return
    }

    setIsRecipeDrawerLoading(true)

    const unsubscribe = subscribeToProfileRecipeById(
      selectedRecipeId,
      (recipe) => {
        setSelectedRecipe(recipe)
        setIsRecipeDrawerLoading(false)
      },
      (error) => {
        console.error("Failed to subscribe to selected recipe:", error)
        showSnackbar("Failed to load recipe updates.", "error")
        setIsRecipeDrawerLoading(false)
      }
    )

    return () => unsubscribe()
  }, [selectedRecipeId, showSnackbar])

  const handleEditRecipe = async (recipe: Recipe) => {
    setIsRecipeEditLoading(true)
    setEditingRecipe(null)
    setSelectedRecipeId(null)
    setSelectedRecipe(null)

    setSearchParams((currentParams) => {
      const nextParams = new URLSearchParams(currentParams)
      nextParams.delete("recipeId")
      return nextParams
    }, {replace: true})

    await new Promise((resolve) => setTimeout(resolve, 220))

    setEditingRecipe(recipe)
    setIsRecipeEditLoading(false)
  }

  const handleViewModeChange = async (nextViewMode: ProfileContentViewMode) => {
    if (nextViewMode === viewMode) return
    const previousViewMode = viewMode

    setViewMode(nextViewMode)

    try {
      await updateViewModePreference(nextViewMode)
    } catch (error) {
      console.error("Failed to save profile view preference:", error)

      setViewMode(previousViewMode)
      showSnackbar("Failed to save view preference.", "error")
    }
  }

  const handleRatingStateChange = useCallback((recipeId: string, stats: {
    averageRating: number
    ratingsCount: number
    ratingSum?: number
  }) => {
    const nextRating = Number(stats.averageRating || 0)

    setRecipes((prev) =>
      prev.map((recipe) =>
        recipe.id === recipeId
          ? { ...recipe, rating: nextRating }
          : recipe
      )
    )

    setSavedRecipes((prev) =>
      prev.map((recipe) =>
        recipe.id === recipeId
          ? { ...recipe, rating: nextRating }
          : recipe
      )
    )

    setSelectedRecipe((prev) => {
      if (!prev || prev.recipeId !== recipeId) return prev

      return {
        ...prev,
        stats: {
          ...prev.stats,
          averageRating: nextRating,
          ratingsCount: stats.ratingsCount,
          ratingsSum: stats.ratingSum ?? prev.stats?.ratingsSum ?? 0,
        },
      }
    })

    showSnackbar("Recipe rating updated successfully.", "success")
  }, [setRecipes, setSavedRecipes, showSnackbar])

  const handleFollowStateChange = useCallback((
    authorUserId: string,
    isNowFollowing: boolean,
    nextFollowersCount?: number
  ) => {
    setFollowingUserIds((prev) =>
      isNowFollowing
        ? Array.from(new Set([...prev, authorUserId]))
        : prev.filter((id) => id !== authorUserId)
    )

    setSelectedRecipe((prev) => {
      if (!prev || prev.userId !== authorUserId) return prev

      const currentCount = Number(prev.author?.followersCount || 0)

      return {
        ...prev,
        author: {
          ...prev.author,
          followersCount:
            typeof nextFollowersCount === "number"
              ? nextFollowersCount
              : Math.max(0, currentCount + (isNowFollowing ? 1 : -1)),
        },
      }
    })

    showSnackbar(
      isNowFollowing ? "Creator followed." : "Creator unfollowed.",
      isNowFollowing ? "success" : "info"
    )
  }, [showSnackbar])

  const handleCommentStateChange = useCallback((
    recipeId: string,
    nextCommentsCount: number
  ) => {
    const normalizedCount = Number(nextCommentsCount || 0)

    setRecipes((prev) =>
      prev.map((recipe) =>
        recipe.id === recipeId
          ? { ...recipe, commentsCount: normalizedCount }
          : recipe
      )
    )

    setSavedRecipes((prev) =>
      prev.map((recipe) =>
        recipe.id === recipeId
          ? { ...recipe, commentsCount: normalizedCount }
          : recipe
      )
    )

    setSelectedRecipe((prev) => {
      if (!prev || prev.recipeId !== recipeId) return prev

      const currentCount = Number(prev.stats?.commentsCount || 0)
      if (currentCount === normalizedCount) return prev

      return {
        ...prev,
        stats: {
          ...prev.stats,
          commentsCount: normalizedCount,
        },
      }
    })
  }, [setRecipes, setSavedRecipes])

  const handleReelLikeStateChange = useCallback((
    reelId: string,
    _isLiked: boolean,
    likesCount: number
  ) => {
    const normalizedLikesCount = Number(likesCount || 0)

    setReels((prev) => prev.map((reel) =>
      reel.reelId === reelId 
        ? {
          ...reel,
          stats: {
            ...reel.stats,
            likesCount: normalizedLikesCount,
          }
        } : reel
    ))

    setSelectedReel((prev) => {
      if (!prev || prev.reelId !== reelId) return prev

      return {
        ...prev,
        stats: {
          ...prev.stats,
          likesCount: normalizedLikesCount,
        }
      }
    })
  }, [setReels])

  const handleReelSaveStateChange = useCallback((reelId: string, _isSaved: boolean, savesCount: number) => {
    const normalizedSavesCount = Number(savesCount || 0)

    setReels((prev) =>
      prev.map((reel) =>
        reel.reelId === reelId
          ? {
              ...reel,
              stats: {
                ...reel.stats,
                savesCount: normalizedSavesCount,
              },
            }
          : reel
      )
    )

    setSelectedReel((prev) => {
      if (!prev || prev.reelId !== reelId) return prev

      return {
        ...prev,
        stats: {
          ...prev.stats,
          savesCount: normalizedSavesCount,
        },
      }
    })
  }, [setReels])

  const handleViewDrawerRecipeEdit = async (recipe: Recipe) => {
    const recipeId = recipe.recipeId || recipe.id

    if (recipe.status === "needs_revision") {
      navigate(`/needs-revision?recipeId=${recipeId}`)
      return
    }

    await handleEditRecipe(recipe)
  }

  const handleProfileRecipeEdit = async (recipe: ProfileRecipeGridItem) => {
    if (recipe.status === "needs_revision") {
      navigate(`/needs-revision?recipeId=${recipe.id}`)
      return
    }

    const fullRecipe = await fetchProfileRecipeById(recipe.id)

    handleEditRecipe(fullRecipe)
  }

  const handleAuthorProfileClick = useCallback((authorId: string) => {
    setSelectedRecipeId(null)
    setSelectedRecipe(null)
    setEditingRecipe(null)

    if (authorId === userId) {
      navigate("/profile")
      return
    }

    navigate(`/users/${authorId}`)
  }, [navigate, userId])

  const visibleRecipes = useMemo(() => {
    const query = debouncedSearchQuery.trim().toLowerCase()
    const sourceRecipes = activeRecipeTab === "saved-recipes" ? savedRecipes : recipes
    const filteredBlockedRecipes = sourceRecipes.filter(
      (recipe) => !blockedUserIds.includes(recipe.userId)
    )

    const filteredByTab = filteredBlockedRecipes.filter((recipe) => {
      if (activeRecipeTab === "my-recipes") {
        return recipe.status === "published"
      }

      if (activeRecipeTab === "pending-recipes") {
        return recipe.status === "pending"
      }

      if (activeRecipeTab === "needs-revision") {
        return recipe.status === "needs_revision"
      }

      if (activeRecipeTab === "drafts") {
        return recipe.status === "draft"
      }

      if (activeRecipeTab === "saved-recipes") {
        return true
      }

      return true
    })


    const filteredBySearch = filteredByTab.filter((recipe) => {
      if (!query) return true

      return [
        recipe.title,
        recipe.meal,
        recipe.difficulty,
        recipe.category,
        recipe.status,
      ]
        .join(" ")
        .toLowerCase()
        .includes(query)
    })

    const filteredByCategory = filteredBySearch.filter((recipe) => {
      if (category === "all") return true

      return recipe.category.toLowerCase() === category.toLowerCase()
    })

    return [...filteredByCategory].sort((a, b) => {
      if (sortBy === "oldest") {
        return (
          new Date(a.createdAt || "").getTime() -
          new Date(b.createdAt || "").getTime()
        )
      }

      if (sortBy === "popular") {
        return b.savesCount + b.commentsCount - (a.savesCount + a.commentsCount)
      }

      if (sortBy === "highest-rated") {
        return b.rating - a.rating
      }

      return (
        new Date(b.createdAt || "").getTime() -
        new Date(a.createdAt || "").getTime()
      )
    })
  }, [recipes, savedRecipes, activeRecipeTab, debouncedSearchQuery, category, sortBy, blockedUserIds])

  const visibleReels = useMemo(() => {
    const query = debouncedSearchQuery.trim().toLowerCase()

    const sourceReels = activeRecipeTab === "saved-recipes" ? savedReels : reels

    const filteredByTab = sourceReels.filter((reel) => {
      if (activeRecipeTab === "my-recipes") {
        return reel.status === "published"
      }

      if (activeRecipeTab === "pending-recipes") {
        return reel.status === "pending"
      }

      if (activeRecipeTab === "needs-revision") {
        return reel.status === "needs_revision"
      }

      if (activeRecipeTab === "drafts") {
        return reel.status === "draft"
      }

      if (activeRecipeTab === "saved-recipes") {
        return true
      }

      return true
    })

    const filteredBySearch = filteredByTab.filter((reel) => {
      if (!query) return true

      return [
        reel.title,
        reel.description,
        reel.meal,
        reel.status,
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase()
        .includes(query)
    })

    return [...filteredBySearch].sort((a, b) => {
      const getTime = (value: any) => {
        if (!value) return 0

        if (typeof value.seconds === "number") {
          return value.seconds * 1000
        }

        const parsed = new Date(value).getTime()
        return Number.isNaN(parsed) ? 0 : parsed
      }

      if (sortBy === "oldest") {
        return getTime(a.createdAt) - getTime(b.createdAt)
      }

      if (sortBy === "popular") {
        const aScore =
          Number(a.stats.likesCount || 0) +
          Number(a.stats.commentsCount || 0) +
          Number(a.stats.viewsCount || 0)

        const bScore =
          Number(b.stats.likesCount || 0) +
          Number(b.stats.commentsCount || 0) +
          Number(b.stats.viewsCount || 0)

        return bScore - aScore
      }

      return getTime(b.createdAt) - getTime(a.createdAt)
    })
  }, [reels, savedReels, activeRecipeTab, debouncedSearchQuery, sortBy])

  useEffect(() => {
    if (!recipeIdFromUrl) return

    setEditingRecipe(null)
    setSelectedRecipe(null)
    setSelectedRecipeId(recipeIdFromUrl)
  }, [recipeIdFromUrl])

  useEffect(() => {
    if (!isProfileOverlayOpen) return

    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = "hidden"

    return () => {
      document.body.style.overflow = previousOverflow
    }
  }, [isProfileOverlayOpen])

  const handleCloseRecipeDrawer = () => {
    setSelectedRecipeId(null)
    setSelectedRecipe(null)
    setIsRecipeDrawerLoading(false)

    setSearchParams((currentParams) => {
      const nextParams = new URLSearchParams(currentParams)
      nextParams.delete("recipeId")
      return nextParams
    }, { replace: true })
  }

  const handleCloseReelDrawer = () => {
    setSelectedReel(null)
    setCommentsReel(null)
  }

  return (
    <div className="relative min-h-screen bg-[var(--bg-primary)] text-[var(--text-primary)] transition-colors duration-200">
      <div className="relative">
        <div className="mx-auto flex w-full max-w-[1900px] items-start gap-6 px-6 pt-20 xl:px-10">
          <main 
            className="mx-auto min-w-0 w-full max-w-[1400px] flex-1">
            {isProfileEditLoading ? (
              <MyProfileEditFormLoading />
            ): isEditingProfile ? (
              <MyProfileEditForm
                profile={profile}
                isSaving={isProfileSaving}
                onCancel={() => setIsEditingProfile(false)}
                onSave={async (payload) => {
                  try {
                    await saveProfile(payload)

                    setIsEditingProfile(false)

                    showSnackbar(
                      "Profile updated successfully.",
                      "success"
                    )
                  } catch (error) {
                    if (
                      error instanceof FirebaseError &&
                      [
                        "functions/resource-exhausted",
                        "functions/invalid-argument",
                        "functions/permission-denied",
                      ].includes(error.code)
                    ) {
                      showSnackbar(error.message, "error")
                      return
                    }

                    console.error("Failed to update profile:", error)

                    showSnackbar(
                      "Failed to update profile. Please try again.",
                      "error"
                    )
                  }
                }}
              />
            ): (
              <MyProfileHeader
                username={profile?.username || "User"}
                fullName={profile?.fullName || "User"}
                bio={profile?.bio || "Food lover & recipe creator."}
                profileImage={profile?.profileImage || ""}
                bannerImage={profile?.bannerImage || ""}
                location={profile?.location || "Location not set"}
                website={profile?.website || "Website not set"}
                joinedLabel={profile?.joinedLabel || "Joined recently"}
                recipesCount={recipes.length}
                followersCount={profile?.stats.followersCount || 0}
                followingCount={profile?.stats.followingCount || 0}
                restrictions={restrictions}
                onEditProfile={handleOpenProfileEditor}
                onChangeAvatar={async (file) => {
                  try {
                    await uploadAvatarImage(file)

                    showSnackbar(
                      "Profile picture updated successfully.",
                      "success"
                    )
                  } catch (error) {
                    showSnackbar(
                      error instanceof Error
                        ? error.message
                        : "Failed to update profile picture.",
                      "error"
                    )
                  }
                }}
                isAvatarUploading={isAvatarUploading}
                onChangeBanner={async (file) => {
                  try {
                    await uploadBannerImage(file)

                    showSnackbar(
                      "Profile banner updated successfully.",
                      "success"
                    )
                  } catch (error) {
                    showSnackbar(
                      error instanceof Error
                        ? error.message
                        : "Failed to update profile banner.",
                      "error"
                    )
                  }
                }}
                isBannerUploading={isBannerUploading}
                onFollowersClick={() => setConnectionsModalType("followers")}
                onFollowingClick={() => setConnectionsModalType("following")}
              />
            )}

            <div className="sticky top-16 z-40 bg-[var(--bg-primary)] pb-5 transition-colors">
              <ProfileRecipeTabs
                activeTab={activeRecipeTab}
                onTabChange={setActiveRecipeTab}
                tabs={profileTabs}
              />

              <div className="mt-4 flex">
                {/* <div className="inline-flex rounded-xl border border-[var(--border)] bg-[var(--surface-muted)] p-1">
                  {[
                    {
                      value: "recipes" as const,
                      label: "Recipes",
                      icon: RestaurantRoundedIcon,
                    },
                    {
                      value: "reels" as const,
                      label: "Reels",
                      icon: SmartDisplayRoundedIcon,
                    },
                  ].map((item) => {
                    const isActive = contentType === item.value
                    const Icon = item.icon

                    return (
                      <button
                        key={item.value}
                        type="button"
                        onClick={() => {
                          setContentType(item.value)
                          setSearchQuery("")
                        }}
                        className={[
                          "relative min-w-[108px] rounded-lg px-4 py-2 text-sm font-semibold",
                          "transition-colors duration-200",
                          isActive
                            ? "text-[var(--text-on-accent)]"
                            : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]",
                        ].join(" ")}
                      >
                        {isActive && (
                          <motion.span
                            layoutId="profile-content-toggle"
                            className="absolute inset-0 rounded-lg bg-[var(--accent)] shadow-[var(--shadow-card)]"
                            transition={{
                              type: "spring",
                              stiffness: 420,
                              damping: 32,
                              mass: 0.7,
                            }}
                          />
                        )}

                        <span className="relative z-10 flex items-center justify-center gap-2">
                          <Icon sx={{fontSize: 17}} />
                          {item.label}
                        </span>
                      </button>
                    )
                  })}
                </div> */}

                <ProfileContentSwitcher 
                  value={contentType}
                  onChange={setContentType}
                />
              </div>

              <ProfileContentToolbar
                contentType={contentType}
                searchQuery={searchQuery}
                onSearchQueryChange={setSearchQuery}
                resultCount={contentType === "recipes" ? visibleRecipes.length : visibleReels.length}
                sortBy={sortBy}
                onSortByChange={setSortBy}
                category={category}
                onCategoryChange={setCategory}
                viewMode={viewMode}
                onViewModeChange={handleViewModeChange}
                categories={categories}
              />
            </div>


            {contentType === "recipes" ? (
              (isRecipesLoading || isSearching) && (
                <ProfileRecipeGridSkeleton viewMode={viewMode} count={8} />
              )
            ) : (
              (isCurrentReelsLoading || isSearching) && (
                <ProfileReelGridSkeleton viewMode={viewMode} count={10} />
              )
            )}

            {contentType === "recipes" && recipesError && (
              <div className="mt-6 rounded-2xl border border-[var(--danger-border)] bg-[var(--danger-soft)] p-6 text-sm text-[var(--danger-text)]">
                {recipesError}
              </div>
            )}

            {contentType === "reels" && reelsError && (
              <div className="mt-6 rounded-2xl border border-[var(--danger-border)] bg-[var(--danger-soft)] p-6 text-sm text-[var(--danger-text)]">
                {reelsError}
              </div>
            )}

            <AnimatePresence mode="wait" initial={false}>
            <motion.div
              key={contentType}
              initial={{opacity: 0, y: 8}}
              animate={{opacity: 1, y: 0}}
              exit={{opacity: 0, y: -6}}
              transition={{
                duration: 0.18,
                ease: [0.22, 1, 0.36, 1],
              }}
            >
              {contentType === "recipes" && !isRecipesLoading && !isSearching && !recipesError && (
                <ProfileRecipeGrid
                  recipes={visibleRecipes}
                  viewMode={viewMode}
                  currentUserId={userId}
                  onRecipeClick={handleOpenRecipeDrawer}
                  onRecipeEdit={handleProfileRecipeEdit}
                  onRecipeDelete={(recipe) => {
                    setRecipeToDelete(recipe)
                  }}
                  onRecipeShare={handleShareRecipeFromGrid}
                />
              )}

              {contentType === "reels" && !isCurrentReelsLoading && !isSearching && !reelsError && (
                <ProfileReelGrid 
                  reels={visibleReels} 
                  viewMode={viewMode}
                  currentUserId={userId}
                  onReelClick={(reel) => {
                    setSelectedReel(reel)
                  }}
                  onReelEdit={(reel) => {
                    console.log("Edit reel:", reel)
                  }}
                  onReelDelete={reelDeletion.requestReelDeletion}
                  onReelShare={(reel) => {
                    console.log("Share reel:", reel)
                  }}
                />
              )}
            </motion.div>
          </AnimatePresence>

          </main>

          <ProfileConnectionsModal
            isOpen={Boolean(connectionsModalType)}
            userId={userId}
            currentUserId={userId}
            type={connectionsModalType || "followers"}
            onClose={() => setConnectionsModalType(null)}
          />

          <AnimatePresence>
            {(selectedRecipe || isRecipeDrawerLoading) && !editingRecipe && !isRecipeEditLoading && (
              <motion.div
                className="fixed inset-0 z-[80] flex items-center justify-center bg-black/50 p-5 backdrop-blur-[2px]"
                initial={{opacity: 0}}
                animate={{opacity: 1}}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.2, ease: "easeOut" }}
                onClick={(event) => {
                  if (event.target === event.currentTarget) {
                    handleCloseRecipeDrawer()
                  }
                }}
              >
                {isRecipeDrawerLoading ? (
                  <CircularProgress 
                    size={34}
                    thickness={4.5}
                    sx={{color: "var(--accent)"}}
                  />
                ): selectedRecipe && currentUser ? (
                  <ViewRecipeDrawer
                    recipe={selectedRecipe}
                    currentUser={currentUser}
                    savedRecipes={savedRecipes.map((recipe) => ({
                      recipeId: recipe.id,
                    }))}
                    followingUserIds={followingUserIds}
                    authorFollowersCount={
                      Number(selectedRecipe.author?.followersCount || 0)
                    }
                    onShareRecipe={handleShareRecipeFromDrawer}
                    onAuthorClick={handleAuthorProfileClick}
                    onClose={handleCloseRecipeDrawer}
                    onFollowStateChange={handleFollowStateChange}
                    onFavoriteStateChange={(recipeId, isNowSaved) => {
                      if (!selectedRecipe) return

                      if (isNowSaved) {
                        showSnackbar("Recipe saved.", "success")
                        return
                      }

                      showSnackbar("Recipe removed from saved recipes.", "info")

                      if (activeRecipeTab === "saved-recipes") {
                        setSelectedRecipeId(null)
                        setSelectedRecipe(null)
                      }
                    }}
                    onRatingStateChange={handleRatingStateChange}
                    onCommentStateChange={handleCommentStateChange}
                    onEditRecipe={handleViewDrawerRecipeEdit}
                    onDeleteRecipe={(recipeId) => {
                      setRecipes((previous) =>
                          previous.filter((recipe) => recipe.id !== recipeId)
                      )

                      setSavedRecipes((previous) =>
                          previous.filter((recipe) => recipe.id !== recipeId)
                      )

                      setSelectedRecipeId(null)
                      setSelectedRecipe(null)
                      setEditingRecipe(null)

                      showSnackbar("Recipe deleted successfully.", "success")
                    }}
                    onBlockUser={handleBlockCommentAuthor}
                    blockedUserIds={blockedUserIds}
                    blockedByUserIds={blockedByUserIds}
                  />
                ): null}
              </motion.div>
            )}
          </AnimatePresence>

          <AnimatePresence>
            {(editingRecipe || isRecipeEditLoading) && (
              <motion.div
                className="fixed inset-0 z-[80] flex items-center justify-center bg-black/50 p-5 backdrop-blur-[2px]"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.2, ease: "easeOut" }}
                onClick={(event) => {
                  if (event.target === event.currentTarget && !isRecipeEditLoading) {
                    setEditingRecipe(null)
                  }
                }}
              >
                {isRecipeEditLoading ? (
                  <CircularProgress
                    size={34}
                    thickness={4.5}
                    sx={{ color: "var(--accent)" }}
                  />
                ) : editingRecipe && currentUser ? (
                  <PostRecipeDrawer
                    currentUser={currentUser}
                    mode="edit"
                    recipeToEdit={editingRecipe}
                    onClose={() => setEditingRecipe(null)}
                    onSubmitSuccess={() => setEditingRecipe(null)}
                    onUpdateSuccess={() => {
                      showSnackbar(
                        "Recipe changes saved as draft.",
                        "success",
                        {
                          label: "View Revision & Drafts",
                          onClick: () => navigate("/needs-revision"),
                        }
                      )

                      setEditingRecipe(null)
                    }}
                  />
                ) : null}
              </motion.div>
            )}
          </AnimatePresence>

          <AnimatePresence>
            {selectedReel && (
              <motion.div
                key="reel-drawer"
                className="fixed inset-0 z-[80] flex items-center justify-center bg-black/55 p-5 backdrop-blur-[2px]"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{
                  duration: 0.2,
                  ease: "easeOut",
                }}
                onClick={(event) => {
                  if (event.target === event.currentTarget) {
                    handleCloseReelDrawer()
                  }
                }}
              >
                <ReelCommentsSlider
                  isCommentsOpen={Boolean(commentsReel)}
                  onCloseComments={() => setCommentsReel(null)}
                  reel={
                    <ViewReelDrawer
                      reel={selectedReel}
                      currentUserId={userId}
                      isLiked={likedReelIds.includes(selectedReel.reelId)}
                      isSaved={savedReelIds.includes(selectedReel.reelId)}
                      onClose={handleCloseReelDrawer}
                      onCommentsClick={setCommentsReel}
                      onShareClick={handleOpenShareReel}
                      onLikeStateChange={handleReelLikeStateChange}
                      onSaveStateChange={handleReelSaveStateChange}
                      canDeleteAnyReel={reelDeletion.canDeleteAnyReel}
                      onDeleteReel={reelDeletion.requestReelDeletion}
                      isDeletePending={reelDeletion.reelToDelete?.reelId === selectedReel.reelId}
                    />
                  }
                  comments={
                    commentsReel ? (
                      <ReelCommentModal
                        key={`reel-comments-${commentsReel.reelId}`}
                        reel={commentsReel}
                        variant="attached"
                        onClose={() => setCommentsReel(null)}
                      />
                    ) : null
                  }
                />
              </motion.div>
            )}
          </AnimatePresence>

          <DeleteWarningDialog
            isOpen={Boolean(recipeToDelete)}
            isDeleting={isActionLoading}
            title="Delete recipe?"
            description={
              recipeToDelete
                ? `Are you sure you want to delete "${recipeToDelete.title}"? This action cannot be undone. The recipe, its ingredients, steps, comments and ratings will no longer be available.`
                : "This action cannot be undone. The recipe, its ingredients, steps, comments and ratings will no longer be available."
            }
            confirmLabel="Delete"
            onCancel={() => {
              if (isActionLoading) return
              setRecipeToDelete(null)
            }}
            onConfirm={async () => {
              if (!recipeToDelete) return

              try {
                await deleteRecipe(recipeToDelete.id)

                if (selectedRecipeId === recipeToDelete.id) {
                  setSelectedRecipeId(null)
                  setSelectedRecipe(null)
                }

                if (editingRecipe?.recipeId === recipeToDelete.id) {
                  setEditingRecipe(null)
                }

                setRecipeToDelete(null)
                showSnackbar("Recipe deleted successfully.", "success")
              } catch (error) {
                console.error("Failed to delete recipe:", error)
                showSnackbar("Failed to delete recipe. Please try again.", "error")
              }
            }}
          />

          <ReelDeleteDialog deletion={reelDeletion} />

          <ShareRecipeModal
            isOpen={Boolean(recipeToShare)}
            currentUserId={userId}
            recipe={recipeToShare}
            onClose={() => setRecipeToShare(null)}
            onShared={(username) => {
              showSnackbar(`Recipe shared with ${username}.`, "success")
              setRecipeToShare(null)
            }}
          />

          <ShareRecipeModal
            isOpen={Boolean(reelToShare)}
            currentUserId={userId}
            reel={reelToShare}
            onClose={() => setReelToShare(null)}
            onShared={(username) => {
              showSnackbar(
                `Reel shared with ${username}.`,
                "success"
              )

              setReelToShare(null)
            }}
          />
        </div>
      </div>
    </div>
  )
}
