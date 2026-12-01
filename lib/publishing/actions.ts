"use server"

import { redirect } from "next/navigation"
import { revalidatePath } from "next/cache"
import { createClient } from "@/lib/supabase/server"
import { routes } from "@/lib/routes"
import { evaluate, resolvedDraft } from "@/lib/channels/listings"
import { revokeDeliveryLinks } from "@/lib/delivery/links"
import { findAdapter } from "@/lib/channels/registry"
import type { AdapterSubject, Channel, ChannelListing } from "@/lib/channels/types"
import type { Product, ProductAsset } from "@/lib/products/types"
import { imagesFingerprint } from "@/lib/channels/images"
import { mergeManualSteps, readyToActivate } from "./manual-steps"
import { awaitingReview } from "@/lib/ai/review"
import { approveListing } from "@/lib/ai/approve"
import { startPublication } from "./start"
import { listChannels, listConnections, listProductListings } from "@/lib/channels/queries"
import { planRun, runInputs, runSummary } from "./run"
import { recordEvent } from "./events"
import { productPublishBlocker } from "@/lib/products/publish-gate"

/**
 * Publishing, from the creator's side.
 *
 * Every action re-establishes the caller and the workspace. "The page rendered
 * the button" is not authorization (docs/security.md rule 7), and it is
 * especially not authorization for the one action in the product that spends
 * someone else's money and puts their name on a storefront.
 */

export interface PublishState {
  error: string | null
  notice: string | null
  /**
   * True when an external write is actually on its way, as opposed to a
   * refusal or an operation that had already happened.
   *
   * The panel watches for the send to land so it can say "Sent" and then go
   * quiet, and it needs to know whether there is anything to wait for. A flag
   * rather than the caller matching on the notice text: the copy is written
   * for a person and should stay free to change without breaking a condition.
   */
  sending?: boolean
  /**
   * True when completing a step started the activation job. The panel keeps
   * watching until the listing reads live or failed, for the same reason it
   * watches a send: one refresh at the moment of the click lands before the job
   * does, and the card then says "not live" about a product that went live
   * three seconds later.
   */
  activating?: boolean
}

async function requireWorkspace(workspaceSlug: string) {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) redirect("/sign-in")

  const { data: workspace, error } = await supabase
    .from("workspaces")
    .select("id, slug")
    .eq("slug", workspaceSlug)
    .maybeSingle()

  if (error) throw error
  if (!workspace) redirect("/")

  return { supabase, user, workspace }
}

/** Everything the publish path needs, loaded once and scoped to the workspace. */
async function loadListing(
  supabase: Awaited<ReturnType<typeof createClient>>,
  workspaceId: string,
  listingId: string,
) {
  const { data, error } = await supabase
    .from("channel_listings")
    .select("*, channel:channels(*), connection:channel_connections(*)")
    .eq("id", listingId)
    .eq("workspace_id", workspaceId)
    .maybeSingle()

  if (error) throw error
  if (!data) return null

  const { channel, connection, ...listing } = data as ChannelListing & {
    channel: Channel
    connection: { metadata: unknown; status: string } | null
  }

  const { data: product } = await supabase
    .from("products")
    .select("*")
    .eq("id", listing.product_id)
    .eq("workspace_id", workspaceId)
    .maybeSingle()

  if (!product) return null

  const { data: assets } = await supabase
    .from("product_assets")
    .select("*")
    .eq("product_id", listing.product_id)
    .eq("workspace_id", workspaceId)

  const subject: AdapterSubject = {
    product: product as Product,
    assets: (assets ?? []) as ProductAsset[],
    connectionMetadata: (connection?.metadata as Record<string, unknown>) ?? {},
  }

  return { listing, channel, connection, product: product as Product, subject }
}

/**
 * Publishes one listing to one channel.
 *
 * Three refusals before anything is queued, in increasing order of how much it
 * would cost to get them wrong: a channel that cannot publish, a connection
 * that is not usable, and a listing the channel would reject. The third is the
 * important one. Readiness is recomputed here rather than trusted from the page
 * that rendered the button, because the button was rendered from a snapshot of
 * the world that may be minutes old, and publishing a listing that fails its
 * own requirements is how a creator finds out about a rule from a marketplace
 * rejection email instead of from Fanwise.
 */
export async function publishListingAction(
  workspaceSlug: string,
  listingId: string,
): Promise<PublishState> {
  const { supabase, workspace } = await requireWorkspace(workspaceSlug)

  const loaded = await loadListing(supabase, workspace.id, listingId)
  if (!loaded) return { error: "That listing could not be found.", notice: null }

  const { listing, channel, connection, product, subject } = loaded

  const adapter = findAdapter(channel.key)
  if (!adapter) return { error: "That channel is not available.", notice: null }

  // The UI does not offer this on a channel that cannot do it, and the server
  // refuses it anyway. An assisted channel has no publish method at all, so
  // this is the line that turns a crafted request into a message rather than a
  // TypeError.
  if (!adapter.capabilities.automaticPublish || !adapter.publish) {
    return {
      error: `${adapter.name} cannot be published to automatically. You submit this listing yourself.`,
      notice: null,
    }
  }

  if (!connection || connection.status !== "active") {
    return {
      error: `${adapter.name} is not connected. Reconnect it and try again.`,
      notice: null,
    }
  }

  const blocker = await productPublishBlocker({
    workspaceId: workspace.id,
    workspaceSlug,
    product: product as Product,
  })
  if (blocker) return { error: blocker, notice: null }

  const draft = resolvedDraft(listing, product, adapter)
  const { readiness } = evaluate(adapter, draft, subject)
  if (!readiness.ready) {
    const first = readiness.blocking[0]
    return {
      error:
        readiness.blocking.length === 1
          ? `This listing is not ready: ${first?.message ?? first?.label}`
          : `This listing has ${readiness.blocking.length} things to fix before it can be published.`,
      notice: null,
    }
  }

  // docs/ai-merchandising.md: no first generation reaches a marketplace
  // without a person saying so. The person is saying so now: this click is
  // the approval, and it is stamped before the send so the record shows who
  // vouched for the copy that went. The button said "Review and publish".
  if (awaitingReview(listing)) {
    const approved = await approveListing({ supabase, workspaceId: workspace.id, listingId })
    if (approved.kind === "error") return { error: approved.message, notice: null }
  }

  const outcome = await startPublication({
    supabase,
    workspaceId: workspace.id,
    listingId,
    kind: "publish",
    draft,
    generation: listing.publish_generation,
    ...(adapter.pace ? { queue: adapter.pace.queue } : {}),
  })

  if (outcome.kind === "error") return { error: outcome.message, notice: null }

  if (outcome.kind === "started" || outcome.kind === "retried") {
    // Only now, and only after the job row exists. A listing marked publishing
    // with no job behind it is a listing stuck on a spinner forever.
    await supabase
      .from("channel_listings")
      .update({ status: "publishing" })
      .eq("id", listingId)
      .eq("workspace_id", workspace.id)
  }

  revalidatePath(routes.product(workspaceSlug, product.slug), "layout")

  switch (outcome.kind) {
    case "already_done":
      return { error: null, notice: `This listing is already published to ${adapter.name}.` }
    case "already_running":
      return { error: null, notice: "This listing is already being published." }
    case "retried":
      return { error: null, notice: `Trying ${adapter.name} again.` }
    default:
      return { error: null, notice: `Publishing to ${adapter.name}.` }
  }
}

/**
 * Sends an edited listing to a channel that already has it.
 *
 * The counterpart to publishListingAction, and the caller `kind: "update"` was
 * built for and never had. Without it the adapter declared `automaticUpdate`
 * while nothing in the product could invoke it, which is invariant 8 read
 * backwards: the UI must not offer what a provider cannot do, and a capability
 * a provider has that the UI never offers is the same gap seen from the other
 * side.
 *
 * Not named updateListingAction: that already exists in lib/channels/actions
 * and saves an edit to Fanwise's own row. This one is a publication, so it is
 * named for the vocabulary the UI uses.
 */
export async function publishChangesAction(
  workspaceSlug: string,
  listingId: string,
): Promise<PublishState> {
  const { supabase, workspace } = await requireWorkspace(workspaceSlug)

  const loaded = await loadListing(supabase, workspace.id, listingId)
  if (!loaded) return { error: "That listing could not be found.", notice: null }

  const { listing, channel, connection, product, subject } = loaded

  const adapter = findAdapter(channel.key)
  if (!adapter) return { error: "That channel is not available.", notice: null }

  // Same shape as publish: the UI does not offer it where the capability is
  // absent, and the server refuses it anyway.
  if (!adapter.capabilities.automaticUpdate || !adapter.update) {
    return {
      error: `${adapter.name} cannot receive an update automatically. You edit this listing there yourself.`,
      notice: null,
    }
  }

  if (!connection || connection.status !== "active") {
    return {
      error: `${adapter.name} is not connected. Reconnect it and try again.`,
      notice: null,
    }
  }

  const blocker = await productPublishBlocker({
    workspaceId: workspace.id,
    workspaceSlug,
    product: product as Product,
  })
  if (blocker) return { error: blocker, notice: null }

  // An update is an edit to something that exists. Without an external id there
  // is nothing to update, and productSet without an identifier would create a
  // second product rather than change the first.
  if (listing.status !== "published" || !listing.external_listing_id) {
    return { error: `Publish this listing to ${adapter.name} first.`, notice: null }
  }

  const draft = resolvedDraft(listing, product, adapter)
  const { readiness } = evaluate(adapter, draft, subject)
  if (!readiness.ready) {
    const first = readiness.blocking[0]
    return {
      error:
        readiness.blocking.length === 1
          ? `This listing is not ready: ${first?.message ?? first?.label}`
          : `This listing has ${readiness.blocking.length} things to fix before it can be sent.`,
      notice: null,
    }
  }

  // Same as publish: the click is the approval, stamped before the send.
  if (awaitingReview(listing)) {
    const approved = await approveListing({ supabase, workspaceId: workspace.id, listingId })
    if (approved.kind === "error") return { error: approved.message, notice: null }
  }

  const outcome = await startPublication({
    supabase,
    workspaceId: workspace.id,
    listingId,
    kind: "update",
    draft,
    images: imagesFingerprint(subject),
    generation: listing.publish_generation,
    ...(adapter.pace ? { queue: adapter.pace.queue } : {}),
  })

  if (outcome.kind === "error") return { error: outcome.message, notice: null }

  /*
   * Deliberately does not set status to `publishing`.
   *
   * Publish does, because there the listing is not on the channel yet and the
   * spinner is the whole truth. Here the product is live while the write is in
   * flight, and flipping the row would make the panel report a live product as
   * not live for as long as the job takes. The button's own pending state is
   * the feedback, and recordSuccess rewrites the row when the channel answers.
   */

  revalidatePath(routes.product(workspaceSlug, product.slug), "layout")

  switch (outcome.kind) {
    case "already_done":
      return { error: null, notice: `${adapter.name} already has these changes.` }
    case "already_running":
      return { error: null, notice: "These changes are already on their way.", sending: true }
    case "retried":
      return { error: null, notice: `Trying ${adapter.name} again.`, sending: true }
    default:
      return { error: null, notice: `Sending your changes to ${adapter.name}.`, sending: true }
  }
}

/**
 * Withdraws a listing's download addresses and sends the channel new ones.
 *
 * For a channel that delivers by link (ADR 0012), this is how a creator cuts
 * off an address that has been shared. The old addresses stop working the
 * moment they are revoked; the update that follows gives the channel new ones,
 * and until it lands a buyer who tries to download is refused rather than
 * served through the leaked link.
 *
 * A fresh operation every time, so the update is never mistaken for the last
 * one: the listing's words have not changed, and without the revocation's own
 * mark in the key the idempotency check would answer "already has these
 * changes" and the new addresses would never be sent.
 */
export async function replaceDeliveryLinksAction(
  workspaceSlug: string,
  listingId: string,
): Promise<PublishState> {
  const { supabase, workspace } = await requireWorkspace(workspaceSlug)

  const loaded = await loadListing(supabase, workspace.id, listingId)
  if (!loaded) return { error: "That listing could not be found.", notice: null }
  const { listing, channel, connection, product, subject } = loaded

  const adapter = findAdapter(channel.key)
  if (!adapter?.deliversByLink || !adapter.update) {
    return { error: "This channel does not deliver through a Fanwise link.", notice: null }
  }
  if (!connection || connection.status !== "active") {
    return { error: `${adapter.name} is not connected. Reconnect it and try again.`, notice: null }
  }
  if (listing.status !== "published" || !listing.external_listing_id) {
    return { error: `Publish this listing to ${adapter.name} first.`, notice: null }
  }

  const revokedAt = new Date().toISOString()
  try {
    await revokeDeliveryLinks({ workspaceId: workspace.id, listingId })
  } catch (cause) {
    console.error("[delivery] could not revoke links", cause)
    return { error: "The download link could not be replaced. Try again.", notice: null }
  }

  const outcome = await startPublication({
    supabase,
    workspaceId: workspace.id,
    listingId,
    kind: "update",
    draft: resolvedDraft(listing, product, adapter),
    images: `${imagesFingerprint(subject)}#delivery-links-replaced:${revokedAt}`,
    generation: listing.publish_generation,
    ...(adapter.pace ? { queue: adapter.pace.queue } : {}),
  })

  revalidatePath(routes.product(workspaceSlug, product.slug), "layout")

  if (outcome.kind === "error") {
    return {
      error: `The old link is withdrawn, but ${adapter.name} could not be sent the new one yet. Use Publish changes to try again.`,
      notice: null,
    }
  }
  return {
    error: null,
    notice: `The old download link no longer works. Sending ${adapter.name} the new one.`,
    sending: true,
  }
}

/**
 * Records that a human did something the channel's API cannot do.
 *
 * ADR 0001's file step is the only instance at A5. Completing the last step
 * that gates activation is what takes the provider object live, so this is a
 * two-part action: a claim by a person, and then an external write that trusts
 * the claim. It is trusted because there is nothing to verify it against, which
 * is exactly why the product was created as a draft rather than live.
 */
export async function completeManualStepAction(
  workspaceSlug: string,
  listingId: string,
  stepKey: string,
): Promise<PublishState> {
  const { supabase, user, workspace } = await requireWorkspace(workspaceSlug)

  const loaded = await loadListing(supabase, workspace.id, listingId)
  if (!loaded) return { error: "That listing could not be found.", notice: null }

  const { listing, channel, product } = loaded

  const adapter = findAdapter(channel.key)
  if (!adapter) return { error: "That channel is not available.", notice: null }

  const spec = adapter.manualSteps.find((step) => step.key === stepKey)
  if (!spec) return { error: "That step does not exist on this channel.", notice: null }

  // A step is work outstanding on something that exists. Completing one against
  // a listing that was never published would activate nothing and record a
  // claim about a product the channel has never seen.
  if (listing.status !== "published" || !listing.external_listing_id) {
    return { error: "Publish this listing before completing its steps.", notice: null }
  }

  const { error: upsertError } = await supabase.from("listing_manual_steps").upsert(
    {
      workspace_id: workspace.id,
      channel_listing_id: listingId,
      step_key: stepKey,
      completed_at: new Date().toISOString(),
      completed_by: user.id,
    },
    { onConflict: "channel_listing_id,step_key" },
  )

  if (upsertError) {
    console.error("[publishing] could not complete manual step", upsertError)
    return { error: "That could not be saved. Try again.", notice: null }
  }

  const { data: rows } = await supabase
    .from("listing_manual_steps")
    .select("*")
    .eq("channel_listing_id", listingId)
    .eq("workspace_id", workspace.id)

  const states = mergeManualSteps(adapter.manualSteps, rows ?? [])
  revalidatePath(routes.product(workspaceSlug, product.slug), "layout")

  if (!readyToActivate(states) || !adapter.activate) {
    return { error: null, notice: "Step marked done." }
  }

  const outcome = await startPublication({
    supabase,
    workspaceId: workspace.id,
    listingId,
    kind: "activate",
    draft: resolvedDraft(listing, product, adapter),
    generation: listing.publish_generation,
    ...(adapter.pace ? { queue: adapter.pace.queue } : {}),
  })

  if (outcome.kind === "error") {
    return {
      error: `That step was saved, but ${adapter.name} could not be told to take the product live. Try again.`,
      notice: null,
    }
  }

  return { error: null, notice: `Taking the product live on ${adapter.name}.`, activating: true }
}

/**
 * Publish Everywhere: one click, one job per channel that can take one.
 *
 * The deciding is in ./run and is a pure function over plain facts, so every
 * case it can produce is tested without a database. What is left here is the
 * part that needs the world: reading the channels, the connections and the
 * listings, then starting the jobs the plan names.
 *
 * Three things this deliberately does not do.
 *
 * It does not retry the run as a unit. A failed channel is retried on its own
 * card, because the other channels' outcomes stand and re-running them would
 * be a no-op the idempotency key refuses anyway.
 *
 * It does not write a status on the product. A product is never published; its
 * listings are (ADR 0005), so what comes back is a count and the per-channel
 * cards say the rest.
 *
 * And it does not skip a channel silently. Everything Fanwise knows about is in
 * the plan with a reason attached, including channels this workspace has never
 * connected, which is what stops "publish everywhere" from quietly meaning
 * "publish to the two you set up in March".
 */
export async function publishEverywhereAction(
  workspaceSlug: string,
  productId: string,
): Promise<PublishState> {
  const { supabase, workspace } = await requireWorkspace(workspaceSlug)

  const { data: productRow } = await supabase
    .from("products")
    .select("*")
    .eq("id", productId)
    .eq("workspace_id", workspace.id)
    .maybeSingle()

  if (!productRow) return { error: "That product could not be found.", notice: null }
  const product = productRow as Product

  const blocker = await productPublishBlocker({
    workspaceId: workspace.id,
    workspaceSlug,
    product: product as Product,
  })
  if (blocker) return { error: blocker, notice: null }

  const [channels, connections, listings] = await Promise.all([
    listChannels(),
    listConnections(workspace.id),
    listProductListings(product, workspace.id),
  ])

  // The same mapping the product page uses to decide what the button says, so
  // the button and the action cannot disagree about what one click will do.
  const plan = planRun(
    runInputs({ productType: product.product_type, channels, connections, listings }),
  )
  const runId = crypto.randomUUID()

  const {
    data: { user },
  } = await supabase.auth.getUser()

  // Written before anything is started, and naming every channel including the
  // ones nothing will be done about. A run that is interrupted halfway still
  // leaves a record of what it set out to do.
  await recordEvent(supabase, {
    workspaceId: workspace.id,
    type: "publish_run_started",
    productId: product.id,
    runId,
    actorUserId: user?.id ?? null,
    payload: {
      starts: plan.starts.map((start) => ({ channel: start.channelName, kind: start.kind })),
      skips: plan.skips.map((skip) => ({ channel: skip.channelName, reason: skip.reason })),
    },
  })

  let started = 0
  const refused: string[] = []

  for (const start of plan.starts) {
    /*
     * Loaded one listing at a time rather than in a single query. A product is
     * on a handful of channels, and loadListing is the same path the
     * single-channel publish takes: the same subject, the same approval stamp,
     * the same idempotency key. A faster bespoke query here would be a second
     * way to build the same thing, and the two would drift.
     */
    const loaded = await loadListing(supabase, workspace.id, start.listingId)
    if (!loaded) {
      refused.push(start.channelName)
      continue
    }

    const { listing, subject } = loaded
    const adapter = findAdapter(loaded.channel.key)
    if (!adapter) {
      refused.push(start.channelName)
      continue
    }

    // The click is the approval, stamped before the send, exactly as it is on a
    // single channel. docs/ai-merchandising.md: no first generation reaches a
    // marketplace without a person saying so, and this is them saying so for
    // every channel at once.
    if (awaitingReview(listing)) {
      const approved = await approveListing({
        supabase,
        workspaceId: workspace.id,
        listingId: listing.id,
      })
      if (approved.kind === "error") {
        refused.push(start.channelName)
        continue
      }
    }

    const draft = resolvedDraft(listing, product, adapter)
    const outcome = await startPublication(
      start.kind === "update"
        ? {
            supabase,
            workspaceId: workspace.id,
            listingId: listing.id,
            kind: "update",
            draft,
            images: imagesFingerprint(subject),
            generation: listing.publish_generation,
            runId,
            ...(adapter.pace ? { queue: adapter.pace.queue } : {}),
          }
        : {
            supabase,
            workspaceId: workspace.id,
            listingId: listing.id,
            kind: "publish",
            draft,
            generation: listing.publish_generation,
            runId,
            ...(adapter.pace ? { queue: adapter.pace.queue } : {}),
          },
    )

    if (outcome.kind === "error") {
      refused.push(start.channelName)
      continue
    }

    // Only a publish moves the listing, and only once a job exists behind it.
    // An update leaves the row alone: the product is live while the write is in
    // flight, and saying otherwise would report a live product as not live.
    if (start.kind === "publish" && (outcome.kind === "started" || outcome.kind === "retried")) {
      await supabase
        .from("channel_listings")
        .update({ status: "publishing" })
        .eq("id", listing.id)
        .eq("workspace_id", workspace.id)
    }

    started += 1
  }

  revalidatePath(routes.product(workspaceSlug, product.slug), "layout")

  const summary = runSummary(plan)
  if (refused.length > 0) {
    return {
      error: `${refused.join(", ")} could not be started. The rest are on their way.`,
      notice: summary,
      sending: started > 0,
    }
  }

  return { error: null, notice: summary, sending: started > 0 }
}
