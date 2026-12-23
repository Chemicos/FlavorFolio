import {
    HttpsError,
    type CallableRequest,
} from "firebase-functions/v2/https"

export function requireVerifiedUser(
    request: CallableRequest<unknown>
): string {
    if (!request.auth?.uid) {
        throw new HttpsError(
            "unauthenticated",
            "You must be signed in."
        )
    }

    if (request.auth.token.email_verified !== true) {
        throw new HttpsError(
            "permission-denied",
            "You must verify your email address first."
        )
    }

    return request.auth.uid
}