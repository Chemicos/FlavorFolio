export type RecipeImageType = "main" | "step"

type RecipeImageReference = {
  imageFileName?: string | null
  cookingSteps?: Array<{
    imageFileName?: string | null
  }>
}

export function resolveRecipeImagePath(
  value: unknown,
  type: RecipeImageType
): string | null {
  if (typeof value !== "string") return null

  const path = value.trim()

  if (!path) return null

  const validMain =
    /^(recipe_uploads|recipe_edit_uploads)\/[^/]+\/[^/]+\/main\/[a-zA-Z0-9._-]+$/

  const validStep =
    /^(recipe_uploads|recipe_edit_uploads)\/[^/]+\/[^/]+\/steps\/\d+\/[a-zA-Z0-9._-]+$/

  if (
    path.startsWith("recipe_uploads/") ||
    path.startsWith("recipe_edit_uploads/")
  ) {
    return (
      type === "main"
        ? validMain.test(path)
        : validStep.test(path)
    )
      ? path
      : null
  }

  if (
    path.includes("/") ||
    path.includes("\\") ||
    path === "." ||
    path === ".."
  ) {
    return null
  }

  const directory =
    type === "main"
      ? "recipe_images"
      : "cooking_steps_images"

  return `${directory}/${path}`
}

export function collectRecipeImagePaths(
  recipe: RecipeImageReference
): Set<string> {
  const paths = new Set<string>()

  const mainPath = resolveRecipeImagePath(
    recipe.imageFileName,
    "main"
  )

  if (mainPath) paths.add(mainPath)

  for (const step of (
    Array.isArray(recipe.cookingSteps)
      ? recipe.cookingSteps
      : []
  )) {
    const stepPath = resolveRecipeImagePath(
      step.imageFileName,
      "step"
    )

    if (stepPath) paths.add(stepPath)
  }

  return paths
}

export function findRemovedRecipeImages(
  previous: RecipeImageReference,
  next: RecipeImageReference
): string[] {
  const previousPaths = collectRecipeImagePaths(previous)
  const nextPaths = collectRecipeImagePaths(next)

  return [...previousPaths].filter(
    (path) => !nextPaths.has(path)
  )
}