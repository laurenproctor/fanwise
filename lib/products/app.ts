import {
  APP_ARCHITECTURES,
  APP_CATEGORIES,
  type AppArchitecture,
  type AppCategory,
  type AppMetadata,
} from "./metadata"
import type { Product, ProductAsset } from "./types"

/**
 * A Mac app's facts in words, and what it needs before it can be published.
 *
 * Pure, so the editor, the publish gate, the FactSheet and the public page all
 * say the same thing about the same record and a test can hold them to it
 * without a database.
 */

export const APP_ARCHITECTURE_LABELS: Record<AppArchitecture, string> = {
  apple_silicon: "Apple silicon",
  intel: "Intel",
}

export const APP_CATEGORY_LABELS: Record<AppCategory, string> = {
  business: "Business",
  developer_tools: "Developer Tools",
  education: "Education",
  entertainment: "Entertainment",
  finance: "Finance",
  games: "Games",
  graphics_design: "Graphics & Design",
  health_fitness: "Health & Fitness",
  lifestyle: "Lifestyle",
  music: "Music",
  news: "News",
  photography: "Photography",
  productivity: "Productivity",
  reference: "Reference",
  social: "Social",
  utilities: "Utilities",
  video: "Video",
  writing: "Writing",
}

/** The file types a Mac app is shipped in. Lowercase, without the dot. */
export const APP_BUILD_EXTENSIONS = ["dmg", "pkg", "zip"] as const

/**
 * The chips, as a buyer reads them.
 *
 * Both is "Universal (Apple silicon and Intel)": the word Apple uses, with the
 * two it stands for, because a buyer checking whether an app runs on their Mac
 * is looking for their chip by name.
 */
export function architectureSummary(
  architectures: readonly AppArchitecture[] | undefined,
): string | null {
  const present = APP_ARCHITECTURES.filter((a) => architectures?.includes(a))
  if (present.length === 0) return null
  if (present.length === APP_ARCHITECTURES.length) return "Universal (Apple silicon and Intel)"
  return APP_ARCHITECTURE_LABELS[present[0]!]
}

/** "macOS 13.0 or later", or null when the creator has not said. */
export function systemRequirement(minimumOsVersion: string | undefined): string | null {
  const version = minimumOsVersion?.trim()
  return version ? `macOS ${version} or later` : null
}

export function isAppCategory(value: string): value is AppCategory {
  return (APP_CATEGORIES as readonly string[]).includes(value)
}

function extensionOf(filename: string): string {
  const dot = filename.lastIndexOf(".")
  return dot < 0 ? "" : filename.slice(dot + 1).toLowerCase()
}

/** The ready files a buyer would download: a disk image, an installer or a zip. */
export function appBuilds(assets: readonly ProductAsset[]): ProductAsset[] {
  return assets.filter(
    (asset) =>
      asset.asset_state === "ready" &&
      (asset.asset_type === "deliverable" || asset.asset_type === "archive") &&
      (APP_BUILD_EXTENSIONS as readonly string[]).includes(extensionOf(asset.filename)),
  )
}

export interface AppCheck {
  key: "build" | "version" | "minimum_os" | "architectures" | "price"
  label: string
  done: boolean
  /** What to do about it, said as the next move. */
  hint: string
}

export interface AppReadiness {
  checks: AppCheck[]
  /** The checks that stop every channel, in the order they are worth fixing. */
  blockingAll: AppCheck[]
  ready: boolean
}

/**
 * What a Mac app needs before any channel is asked to carry it.
 *
 * Deterministic, like every readiness check in Fanwise: the same record and the
 * same files give the same answer. These five are the ones no shop can do
 * without. A buyer has to receive something, has to know which release it is,
 * and has to be able to tell whether it runs on their Mac before they pay.
 */
export function appReadiness(params: {
  product: Pick<Product, "base_price" | "version">
  metadata: AppMetadata
  assets: readonly ProductAsset[]
}): AppReadiness {
  const { product, metadata, assets } = params
  const price = product.base_price === null ? null : Number(product.base_price)

  const checks: AppCheck[] = [
    {
      key: "build",
      label: "A build to download",
      done: appBuilds(assets).length > 0,
      hint: "Upload the app as a .dmg, .pkg or .zip, as a deliverable.",
    },
    {
      key: "version",
      label: "A version number",
      done: Boolean(product.version?.trim()),
      hint: "Enter the version in the product record, such as 2.1.",
    },
    {
      key: "minimum_os",
      label: "The oldest macOS it runs on",
      done: Boolean(metadata.minimumOsVersion?.trim()),
      hint: "Enter the minimum macOS version, such as 13.0.",
    },
    {
      key: "architectures",
      label: "The chips it is built for",
      done: (metadata.architectures?.length ?? 0) > 0,
      hint: "Choose Apple silicon, Intel, or both.",
    },
    {
      key: "price",
      label: "A price",
      done: price !== null && Number.isFinite(price) && price >= 0,
      hint: "Enter a base price in the product record. Zero is a free app.",
    },
  ]

  const blockingAll = checks.filter((check) => !check.done)
  return { checks, blockingAll, ready: blockingAll.length === 0 }
}
