import { onCall } from "firebase-functions/v2/https"
import { requireVerifiedUser } from "../utils/requireVerifiedUser"
import {
  requestContentDeletion,
} from "../content/contentDeletion.service"

export const deleteReel = onCall(
  {
    region: "europe-west1",
    enforceAppCheck: false,
  },
  async (request) => {
    const userId = requireVerifiedUser(request)

    return requestContentDeletion({
      kind: "reel",
      contentId: request.data?.reelId,
      actorUserId: userId,
    })
  }
)