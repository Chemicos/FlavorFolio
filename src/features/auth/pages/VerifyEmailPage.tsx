import { onAuthStateChanged, sendEmailVerification, signOut, User } from "firebase/auth"
import { useEffect, useState } from "react"
import { useLocation, useNavigate } from "react-router-dom"
import { auth } from "../../../firebase-config"

import CircularProgress from "@mui/material/CircularProgress"
import MarkEmailUnreadRoundedIcon from "@mui/icons-material/MarkEmailUnreadRounded"
import { Button } from "@mui/material"

const RESEND_COOLDOWN = 60

export default function VerifyEmailPage() {
   const navigate = useNavigate()
    const location = useLocation()

    const [user, setUser] = useState<User | null>(null)
    const [isLoading, setIsLoading] = useState(true)
    const [isChecking, setIsChecking] = useState(false)
    const [isResending, setIsResending] = useState(false)

    const [cooldown, setCooldown] = useState(
        location.state?.emailSent === true
            ? RESEND_COOLDOWN
            : 0
    )

    const [error, setError] = useState(
        location.state?.emailSent === false
            ? "Unable to send the verification email. Please try again."
            : ""
    )

    const [success, setSuccess] = useState("")

    useEffect(() => {
        return onAuthStateChanged(auth, (currentUser) => {
            setUser(currentUser)
            setIsLoading(false)

            if (!currentUser) {
                navigate("/login", { replace: true })
            }
        })
    }, [navigate])

    useEffect(() => {
        if (cooldown <= 0) return

        const timeout = window.setTimeout(() => {
            setCooldown((previous) => Math.max(0, previous - 1))
        }, 1000)

        return () => window.clearTimeout(timeout)
    }, [cooldown])

    useEffect(() => {
        if (location.state?.emailSent === true) {
            setCooldown(RESEND_COOLDOWN)
            setError("")
        }

        if (location.state?.emailSent === false) {
            setError(
                "Unable to send the verification email. Please try again."
            )
        }
    }, [location.state])

    const handleCheckVerification = async () => {
        const currentUser = auth.currentUser

        if (!currentUser || isChecking || isResending) return

        setIsChecking(true)
        setError("")
        setSuccess("")

        try {
            await currentUser.reload()

            if (!currentUser.emailVerified) {
                setError(
                    "Your email has not been verified yet. Please check your inbox."
                )
                return
            }

            await currentUser.getIdToken(true)

            sessionStorage.setItem(
                "authFeedback",
                JSON.stringify({
                    type: "success",
                    message: "Your email has been verified successfully."
                })
            )

            navigate("/home", { replace: true })
        } catch (error) {
            console.error(error)
            setError("Unable to check email verification.")
        } finally {
            setIsChecking(false)
        }
    }

    const handleResendVerification = async () => {
        const currentUser = auth.currentUser

        if (
            !currentUser ||
            cooldown > 0 ||
            isResending ||
            isChecking
        ) return

        setIsResending(true)
        setError("")
        setSuccess("")

        try {
            await currentUser.reload()

            if (currentUser.emailVerified) {
                await currentUser.getIdToken(true)
                navigate("/home", { replace: true })
                return
            }

            await sendEmailVerification(currentUser)

            setCooldown(RESEND_COOLDOWN)
            setSuccess("A new verification email has been sent.")
        } catch (error) {
            console.error(error)
            setError("Unable to resend the verification email. Try again later.")
        } finally {
            setIsResending(false)
        }
    }

    const handleSignOut = async () => {
        try {
            await signOut(auth)
            navigate("/login", { replace: true })
        } catch (error) {
            console.error(error)
            setError("Unable to sign out. Please try again.")
        }
    }

    if (isLoading) {
        return (
            <div className="flex min-h-screen items-center justify-center bg-[#0b0b0c]">
                <CircularProgress sx={{ color: "#e17e00" }} />
            </div>
        )
    }

    if (!user) return null

    return (
        <main
            className="relative flex min-h-screen items-center justify-center px-4 py-10"
            style={{
                backgroundImage: "radial-gradient(circle at top, #8a5101 35%, #733000 45%, #000 75%)"
            }}
        >
            <div className="absolute inset-0 bg-[#0b0b0c]/45" />

            <div className="relative z-10 flex w-full max-w-[460px] flex-col items-center rounded-lg bg-[#0b0b0c]/70 px-8 py-10 text-center backdrop-blur-2xl">
                <div className="mb-6 flex h-16 w-16 items-center justify-center rounded-full bg-[#e17e00]/15 text-[#e17e00]">
                    <MarkEmailUnreadRoundedIcon sx={{ fontSize: 32 }} />
                </div>

                <h1 className="text-2xl font-semibold text-white">
                    Verify your email
                </h1>

                <p className="mt-3 text-sm leading-6 text-[#a8b3cf]/70">
                    To activate your account, follow the verification
                    link sent to your email address.
                </p>

                <p className="mt-2 break-all text-sm font-medium text-[#e17e00]">
                    {user.email}
                </p>

                <p className="mt-5 text-xs leading-5 text-[#a8b3cf]/50">
                    Can't find the email? Check your spam or junk folder.
                </p>

                {error && (
                    <p role="alert" className="mt-5 text-sm text-red-400">
                        {error}
                    </p>
                )}

                {success && (
                    <p role="status" className="mt-5 text-sm text-green-400">
                        {success}
                    </p>
                )}

                <Button
                    fullWidth
                    variant="contained"
                    disabled={isChecking || isResending}
                    onClick={handleCheckVerification}
                    sx={{
                        mt: 4,
                        py: 1.5,
                        textTransform: "none",
                        borderRadius: "8px",
                        backgroundColor: "#e17e00",
                        color: "#fff",
                        "&:hover": {
                            backgroundColor: "#c96f00",
                        },
                    }}
                >
                    {isChecking ? "Checking..." : "I've verified my email"}
                </Button>

                <Button
                    fullWidth
                    variant="text"
                    disabled={cooldown > 0 || isResending || isChecking}
                    onClick={handleResendVerification}
                    sx={{
                        mt: 1,
                        py: 1.5,
                        color: "#e17e00",
                        textTransform: "none",
                        "&.Mui-disabled": {
                            color: "rgba(168,179,207,0.35)",
                        },
                    }}
                >
                    {isResending
                        ? "Sending..."
                        : cooldown > 0
                            ? `Resend email in ${cooldown}s`
                            : "Resend verification email"}
                </Button>

                <button
                    type="button"
                    disabled={isChecking || isResending}
                    onClick={handleSignOut}
                    className="mt-5 text-sm text-[#a8b3cf]/60 transition hover:text-white disabled:opacity-40"
                >
                    Back to sign in
                </button>
            </div>
        </main>
    )
}
