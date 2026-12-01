import { loadFontWorkspace } from "@/lib/fonts/queries"
import { appReadiness } from "./app"
import { parseMetadata } from "./metadata"
import { listProductAssets } from "./queries"
import type { Product } from "./types"

/**
 * What stops a product reaching any channel, before any channel's own rules.
 *
 * Every action that sends a product somewhere asks this first — Publish,
 * Publish changes, a retry and Publish Everywhere — so a blocker cannot be
 * stepped around by pressing a different button. A button being disabled on
 * the screen is a courtesy; this is the rule.
 *
 * Two kinds of product have checks of their own. A font has its workspace's
 * readiness blockers that stop all publishing (a buyer file, a price, the
 * licences sold and their terms). A Mac app has the five in `appReadiness`: a
 * build, a version, the oldest macOS it runs on, the chips it is built for and
 * a price. Every other product type goes straight to its channels'
 * requirements, exactly as before. Returns the sentence to show, or null.
 */
export async function productPublishBlocker(params: {
  workspaceId: string
  workspaceSlug: string
  product: Product
}): Promise<string | null> {
  if (params.product.product_type === "app") {
    const metadata = parseMetadata(params.product.metadata)
    const assets = await listProductAssets(params.product.id)
    const readiness = appReadiness({
      product: params.product,
      // A product switched to an app before its details were ever saved holds
      // another kind's metadata, which states none of an app's facts.
      metadata: metadata.kind === "app" ? metadata : { kind: "app" },
      assets,
    })
    return sentence(readiness.blockingAll.map((check) => check.label))
  }

  if (params.product.product_type !== "font") return null

  const { readiness } = await loadFontWorkspace(params)
  return sentence(readiness.blockingAll.map((check) => check.label))
}

function sentence(labels: readonly string[]): string | null {
  const first = labels[0]
  if (!first) return null
  return labels.length === 1
    ? `Publishing is blocked: ${first.toLowerCase()}.`
    : `Publishing is blocked by ${labels.length} issues, starting with: ${first.toLowerCase()}.`
}
