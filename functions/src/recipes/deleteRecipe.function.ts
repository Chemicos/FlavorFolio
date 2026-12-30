import { onCall } from "firebase-functions/v2/https"
import { requireVerifiedUser } from "../utils/requireVerifiedUser"
import {
  requestContentDeletion,
} from "../content/contentDeletion.service"

export const deleteRecipe = onCall(
  {
    region: "europe-west1",
    enforceAppCheck: false,
  },
  async (request) => {
    const userId = requireVerifiedUser(request)

    return requestContentDeletion({
      kind: "recipe",
      contentId: request.data?.recipeId,
      actorUserId: userId,
    })
  }
)