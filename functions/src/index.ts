import { getApps, initializeApp } from "firebase-admin/app";
import {setGlobalOptions} from "firebase-functions";
// import {onRequest} from "firebase-functions/https";
// import * as logger from "firebase-functions/logger";

// Start writing functions
// https://firebase.google.com/docs/functions/typescript
if (getApps().length === 0) {
    initializeApp()
}

export {
  beginRecipeCreation,
  finalizeRecipeCreation,
} from "./recipes/createRecipe.function"
export {
  deleteRecipe,
} from "./recipes/deleteRecipe.function"
export {
  beginReelCreation,
  finalizeReelCreation,
} from "./reels/createReel.function"
export {
  deleteReel
} from "./reels/deleteReel.function"
export {
  toggleReelLike,
} from "./reels/toggleReelLike.function"
export {
  setReelSaved,
} from "./reels/setReelSaved.function"
export {
  createReelComment,
} from "./reels/createReelComment.function"
export {
  deleteReelComment,
} from "./reels/deleteReelComment.function"
export {
  shareReel
} from "./reels/shareReel.function"
export {
  submitRecipeRevision,
} from "./recipes/submitRecipeRevision.function"
export {
  beginRecipeEdit,
  finalizeRecipeEdit,
} from "./recipes/editRecipe.function"
export {
  queueReplacedRecipeImages,
  processRecipeImageCleanupJobs,
} from "./recipes/recipeImageCleanup.function"
export {
  setRecipeSaved,
} from "./recipes/setRecipeSaved.function"
export {
  rateRecipe,
} from "./recipes/rateRecipe.function"
export {
  createRecipeComment,
} from "./recipes/createRecipeComment.function"
export {
  shareRecipe,
} from "./recipes/shareRecipe.function"
export {
  createRecipeReply,
} from "./recipes/createRecipeReply.function"
export {
  deleteRecipeComment,
} from "./recipes/deleteRecipeComment.function"
export {
  setRecipeCommentReaction,
} from "./recipes/setRecipeCommentReaction.function"
export {
  cleanupSoftDeletedCommentReactions,
  cleanupHardDeletedCommentReactions,
} from "./recipes/cleanupDeletedCommentReactions.function"
export {
  cleanupAbandonedRecipeUploads,
} from "./recipes/cleanupAbandonedRecipeUploads.function";

export {
  sendMessage,
} from "./messages/sendMessage.function"
export {
  beginImageMessage,
  finalizeImageMessage,
  cancelImageMessage,
} from "./messages/sendImageMessage.functions"
setGlobalOptions({maxInstances: 10});

export {
  setUserFollowed,
} from "./social/setUserFollowed.function"
export {
  setUserBlocked,
} from "./social/setUserBlocked.function"

export {
  editProfile,
} from "./users/editProfile.function"
export {
  syncProfileIdentity,
} from "./users/syncProfileIdentity.function"
export {
  beginProfileImageUpload,
  finalizeProfileImageUpload,
  cleanupProfileImages,
} from "./users/profileImages.function"

export {
  cleanupDeletedContent,
  retryContentDeletionJobs,
} from "./content/contentDeletion.functions"
