import type { ProductType } from "@/lib/products/types"
import type { ChannelAdapter } from "./types"

/**
 * Whether a channel carries a kind of product at all.
 *
 * A different question from readiness. Readiness asks whether this listing
 * meets the channel's rules, and the answer changes as the creator works. This
 * asks whether the channel has anywhere to put the product, and the answer is
 * the channel's: an app does not become sellable on a design marketplace by
 * being described better.
 *
 * Asked wherever Fanwise would offer to start a listing: the product page's
 * cards, a Publish Everywhere run, and the action that builds a listing. A
 * listing that already exists is left alone by all three. Changing a product's
 * type does not unpublish anything, and hiding the card for a listing a channel
 * is still holding would leave the creator no way to see or correct it.
 */
export function acceptsProductType(
  adapter: Pick<ChannelAdapter, "excludedProductTypes">,
  productType: ProductType,
): boolean {
  return !(adapter.excludedProductTypes ?? []).includes(productType)
}
