import { useCallback, useEffect, useRef, useState } from "react";
import { ViewRecipeComment } from "../components/recipe-view-drawer/ViewRecipeCommentList";
import { listenToRecipeComments } from "../services/comments.service";
import { FirebaseError } from "firebase/app";
import { doc, getDocFromServer } from "@firebase/firestore";
import { db } from "../../../firebase-config";

export function useRecipeComments(
    recipeId?: string,
    enabled = true
) {
    const [comments, setComments] = useState<ViewRecipeComment[]>([])
    const [isLoadingComments, setIsLoadingComments] = useState(true)
    const [commentsError, setCommentsError] = useState<string | null>(null)
    const [unavailableRecipeId, setUnavailableRecipeId] = useState<string | null>(null)
    const [subscriptionVersion, setSubscriptionVersion] = useState(0)

    const unsubscribeRef = useRef<(() => void) | null>(null)

    const stopListening = useCallback(() => {
        unsubscribeRef.current?.()
        unsubscribeRef.current = null
    }, [])

    const restartListening = useCallback(() => {
        setSubscriptionVersion((previous) => previous + 1)
    }, [])

    useEffect(() => {
        if (!recipeId || !enabled) {
            setIsLoadingComments(false)
            return
        }

        let active = true

        setComments([])
        setCommentsError(null)
        setUnavailableRecipeId(null)
        setIsLoadingComments(true)

        const unsubscribe = listenToRecipeComments(
            recipeId,
            (nextComments) => {
                if (!active) return

                setComments(nextComments)
                setIsLoadingComments(false)
            },
            async (error) => {
                if (!active) return

                if (
                    error instanceof FirebaseError &&
                    error.code === "permission-denied"
                ) {
                    try {
                        const recipeSnapshot = await getDocFromServer(
                            doc(db, "recipes", recipeId)
                        )

                        if (!active) return

                        if (!recipeSnapshot.exists()) {
                            setUnavailableRecipeId(recipeId)
                            setComments([])
                            setIsLoadingComments(false)
                            return
                        }
                    } catch (checkError) {
                        if (!active) return

                        if (
                            checkError instanceof FirebaseError &&
                            checkError.code === "permission-denied"
                        ) {
                            setUnavailableRecipeId(recipeId)
                            setComments([])
                            setIsLoadingComments(false)
                            return
                        }

                        console.error(
                            "Failed to verify recipe availability:",
                            checkError
                        )
                    }
                }

                if (!active) return

                console.error(
                    "Failed to listen to recipe comments:",
                    error
                )

                setComments([])
                setCommentsError("Unable to load comments.")
                setIsLoadingComments(false)
            }
        )

        const cleanup = () => {
            active = false
            unsubscribe()
        }

        unsubscribeRef.current = cleanup

        return () => {
            cleanup()

            if (unsubscribeRef.current === cleanup) {
                unsubscribeRef.current = null
            }
        }
    }, [recipeId, enabled, subscriptionVersion])

    return {
        comments,
        isLoadingComments,
        commentsError,
        isRecipeUnavailable:
            Boolean(recipeId && unavailableRecipeId === recipeId),
        stopListening,
        restartListening,
    }
}