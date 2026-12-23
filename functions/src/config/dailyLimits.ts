export const DAILY_LIMITS ={
    editRecipe: 4,
    createReel: 3,
    createReelComment: 3,
    shareReel: 3,
    createRecipe: 3,
    comment: 10,
    rating: 5,
    save: 5,
    follow: 5,
    message: 10,
    reaction: 10,
    share: 3,
    block: 5,
    passwordChange: 3,
    editProfile: 5,
    changeProfileImage: 3,
    changeBannerImage: 3,
} as const

export type RateLimitAction = keyof typeof DAILY_LIMITS
