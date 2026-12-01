# Channel adapters

The adapter is the only place a provider name may appear. Everything else in the codebase
talks to the contract.

## Capability matrix

Declared per adapter. The UI reads capabilities and never offers an action the provider
cannot perform.

```ts
interface ChannelCapabilities {
  automaticPublish: boolean
  automaticUpdate: boolean
  metrics: boolean
  transactions: boolean
  digitalFileUpload: boolean
  imageUpload: boolean
  drafts: boolean
}
```

Current reality, from `docs/channel-feasibility.md`:

| Channel | Type | Publish | Update | Transactions | File upload | Image upload |
|---|---|---|---|---|---|---|
| Shopify | api | yes | yes | yes | **yes**, by a Fanwise link in the order email, ADR 0013 | yes |
| WooCommerce | api | yes | yes | yes | **yes**, by Fanwise download link, ADR 0012 | yes |
| Etsy | api | yes | yes | yes | **yes**, 5 files at 20 MB, built at A6 | yes |
| Creative Market | assisted | no | no | no | no | no |
| Behance | assisted | no | no | no | no | no |
| Adobe Stock | assisted | no | no | no | no | no |
| MyFonts | assisted | no | no | no | no | no |
| Gumroad | api | yes | yes | yes | **yes**, 20 GB by presigned multipart upload, built at B10 | yes |
| Envato | assisted | no | no | yes | no | no |

**Behance note.** Every `no` on that row is the permanent kind: the provider cannot. Its API
is read-only and closed, and Adobe's terms forbid the alternative. Built at B9 on 17 September
2026; the spec is `docs/channels/behance.md`.

**Gumroad note.** Its row changed on 11 September 2026 from assisted to api: the product
endpoints this matrix recorded as missing shipped in April 2026. Built at B10 on 16 September 2026 and its exit passed on 17 September 2026; the spec is
`docs/channels/gumroad.md`.

**Shopify note, resolved at A5.** The Admin API creates products but has no API for
attaching a buyer-downloadable file, and Shopify's own Digital Downloads app exposes none.
Re-verified 4 September 2026: still true. `docs/decisions/0001` took the assisted file step.
**Since 15 September 2026, ADR 0013:** the product carries a Fanwise download link in a
metafield, the shop's order confirmation email prints it after a one-time snippet (the adapter's
`deliverySetup`), and Shopify is `digitalFileUpload: true` with no manual step. The full spec is
`docs/channels/shopify.md`.

**Reading a listing inward is planned at B12 and is not in this matrix yet.** Importing a
listing a creator already sells adds one capability, `importListing`, present only where a
provider can be read back and permanently false for every assisted channel, which exposes no
read API at all. The matrix moves when the step opens rather than now, and the plan is
`docs/listing-import.md`. Two rules from it belong here: a provider's listing URL is parsed
inside its own adapter, because a hostname pattern in a shared util is a provider name
outside the adapter layer and the tree test is right to fail on it; and the mapping from a
provider payload to a canonical proposal is a pure function, so the whole of it is testable
without a network.

## Which products a channel carries

`excludedProductTypes` on the adapter, absent for a channel that carries everything. It is
declared in code for the reason capabilities are: it describes the channel. Etsy and
Behance exclude `app` (`docs/mac-apps.md`).

It is a different question from readiness. Readiness asks whether a listing meets the
channel's rules, and the answer changes as the creator works. This asks whether the channel
has anywhere to put the product at all. `acceptsProductType` in `lib/channels/acceptance.ts`
is asked in three places, each only while no listing exists for that product and
connection:

- `listingCards` leaves the channel's card out, so nothing offers to build a listing
- `planRun` skips it as `not_accepted`, ahead of every other reason
- `buildListingAction` refuses

A listing that already exists is untouched by all three, so changing a product's type never
hides or strands something a channel is holding.

## Images

Images are product assets, not listing fields. An adapter receives `subject.assets` and asks
`listingImages(subject)` (`lib/channels/images.ts`) for the ones a channel should receive:
ready cover and preview images, cover first, then the creator's order. The same function
orders the grid on the product page, so the two cannot drift, and `imagesFingerprint` feeds the
update idempotency key so an image-only edit is a change that reaches the channel.

How the bytes reach the channel is injected on `PublishContext`, never imported:

- `assetUrl(asset)`: a time-limited signed link to the source, for a provider that fetches by
  URL (Shopify, WooCommerce, Gumroad). Etsy fetches it itself and forwards bytes.
- `derivativeUrl(asset, spec)`: the same, to a rendition built by the derivative engine to an
  `ImageSpec` the adapter names. Rendered once per (source, spec) and cached as a derivative
  asset. Optional; only the runner supplies it.

**Image policy.** Every marketplace has three rules about a picture: the formats it accepts,
its byte ceiling, and how large a picture is worth sending. Each adapter states them as an
`ImagePolicy` (`lib/channels/image-policy.ts`), and `channelImage(context, policy, asset)`
returns either the source or a rendition that fits: scaled down inside the ceiling with the
`inside` fit, PNG kept as PNG where the channel takes it, everything else re-encoded as JPEG
under the byte ceiling. A source already inside the policy is sent as it is. A GIF is never
re-encoded. A rendition that cannot be built falls back to the source rather than failing the
publish. Renditions never crop: storefront grids crop for themselves, and the font workspace
shows the creator how much a square or 4:3 grid takes off so they can compose for it. The one
cropped shape in the catalog is Gumroad's square thumbnail, its own spec.

Policy keys name a shape (`fit-3000`), never a channel, so two channels with the same ceiling
share one cached rendition.

| Channel | Ceiling | Accepts | Bytes | Source |
|---|---|---|---|---|
| Shopify | 4472 on a side | JPEG, PNG, GIF, WebP, HEIC | 20 MB | Shopify's stated product image limits |
| WooCommerce | 2560 on a side | JPEG, PNG, GIF, WebP | 8 MB | WordPress scales anything wider than 2560 itself; the byte ceiling is a common PHP upload limit **[verify per store]** |
| Etsy | 3000 on a side | JPEG, PNG, GIF | 20 MB | Etsy recommends 2000 on the shortest side and refuses WebP; the byte ceiling is Etsy's stated maximum **[verify]** |
| Gumroad | 2560 on a side | JPEG, PNG, GIF | 50 MB | `docs/channels/gumroad.md` §6 |

**Alt text.** Each image carries its own alt text in `product_assets.metadata.altText`, written
by the creator or suggested by the model (ADR 0014). Adapters send it through `altTextFor(asset.metadata,
fallback)`, which falls back to the listing title, never the filename. Shopify `files[].alt`,
WooCommerce `images[].alt`, Etsy `alt_text`; Gumroad's covers take none.

## Manual steps

A channel may be able to publish and still be unable to do one necessary thing. Shopify is
the worked example: it creates the product but cannot receive the file the buyer downloads.

```ts
interface ManualStepSpec {
  key: string
  label: string
  description: string
  instructions: readonly string[]
  required: boolean
  gatesActivation: boolean
  needsDeliverable: boolean
}
```

Declared in the adapter, like capabilities and for the same reason. The database row records
only which step, on which listing, and whether a human has done it. A row that also carried
`required` would be a requirement somebody could edit away.

**`gatesActivation` is the honest version of "not finished yet".** An adapter that declares
it creates the provider object in a draft state and implements `activate`, which runs once
every gating step is complete. Nothing can be bought before the step is done, rather than
being buyable and labelled carefully. A unit test refuses a `gatesActivation` step on an
adapter with no `activate`, and refuses a channel that publishes, cannot upload the
deliverable, and asks nobody to.

**Fully published is derived, never stored:** published, with an external id, and no required
step incomplete. Computed on read in `lib/publishing/manual-steps.ts`. A stored copy could
disagree with the rows, and the disagreement would be invisible.

The five words a listing may be described by are `unpublished`, `publishing`,
`published_not_live`, `live` and `failed`. None of them can be read as "for sale" unless it
is.

## Merchandising profile

Since B1 every adapter declares a `merchandising` profile: audience, voice, structure, and
guidance per output field, each in prose the model can follow, plus a `promptVersion` that
moves whenever the text does. It is declared in code for the reason capabilities are, and it
is instruction only: nothing in a profile is a fact about any product, and the factuality
validator would refuse the copy if the model treated it as one.

`lib/ai/prompt.ts` renders the profile together with the channel's field limits, derived
from the same requirement specs the evaluator walks, into the stable prefix of the prompt.
The profile is the same bytes for every product on a channel, which is what lets the
provider cache it.

## Authorization

An adapter that Fanwise can authorize against declares an `oauth` member. Its absence is what
the UI reads to decide whether Connect starts an authorization or simply writes a row, so a
channel with no `oauth` is one Fanwise cannot connect to yet rather than one it pretends to.

Some providers never hand the credential to the browser: the store posts it to a server
endpoint and sends the person back with a yes or a no. Such an adapter declares `oauth.grant`
with `parse` and `verify`, the generic grant route (`app/api/channels/[channelKey]/oauth/grant`)
completes the connection from the POST, and the callback only reports. `exchange` is never
called for such a channel. WooCommerce is the first.

```ts
interface ChannelOAuth {
  accountHintLabel: string
  accountHintPlaceholder: string
  parseAccountHint(raw): { ok: true; value: string } | { ok: false; message: string }
  authorizeUrl(request): string
  verifyCallback(query): boolean
  exchange(params): Promise<OAuthGrant>
}
```

`parseAccountHint` is not a formatting convenience. The value becomes a hostname Fanwise
redirects a person to and then posts a client secret to, so it is validated against a fixed
pattern before it reaches a URL.

The callback route is generic in the channel key
(`app/api/channels/[channelKey]/oauth/callback`). A route named after a marketplace would put
a provider name in the application tree, and the next channel would copy the file rather than
reuse it.

## Webhooks

ADR 0015. A channel that tells Fanwise about events on a connected account declares
`webhooks`:

```ts
interface ChannelWebhooks {
  verify(rawBody: string, headers: Headers): boolean
  parse(rawBody: string, headers: Headers): ChannelWebhookEvent | null
  handle(event: ChannelWebhookEvent, context: WebhookContext): Promise<WebhookHandleResult>
}
```

The route (`app/api/channels/[channelKey]/webhook`) is generic for the reason the callback is,
and owns the receipt and the job; the adapter owns the signature, the shape and the act.
`verify` runs over the raw bytes before any field is read. `parse` returns null for a topic the
adapter does not act on and throws for a body that is not the shape its topic promises, which
the route acknowledges and logs rather than retries. `handle` runs on the worker once per
active connection to the account the delivery named, is handed `externalListingIds()` rather
than a database client, and must be safe to run twice. Its result is recorded on the receipt:
what was done, or a named reason nothing was.

An adapter that subscribes at authorization time does so inside `oauth.exchange`, from the
`webhookUrl` the shared flow hands it, and records the answer on the connection's metadata
under the generic keys in `lib/delivery/setup.ts`, best effort.

## Errors

`lib/channels/errors.ts` holds the shared vocabulary; each adapter owns the mapping into it,
because only the adapter knows what a given status means on that platform. Nothing
provider-shaped reaches a creator: the normalized message is shown, the raw response is
persisted on the `publication_jobs` row, and the two never swap places.

`retryable` is the field that earns its keep. Publishing runs in a background job, and a job
that cannot tell "the shop is briefly down" from "you asked for a scope you were not granted"
either retries forever or gives up on something that would have worked.

## Requirements

Defined at A3 in `lib/channels/types.ts`, evaluated by `lib/channels/requirements.ts`.

**Requirements are data, not code.** An earlier sketch gave every requirement its own
`validate()` function, which cannot satisfy rule 3 below: a spec carrying a function is code
by construction, and adding a channel would mean writing validation rather than writing
configuration. A single evaluator walks declarative specs instead.

```ts
type RequirementSpec =
  | { kind: "text";   field: ListingTextField;   minLength?: number; maxLength?: number }
  | { kind: "number"; field: ListingNumberField; min?: number; max?: number }
  | { kind: "tags";   minCount?: number; maxCount?: number; maxTagLength?: number }
  | { kind: "enum";   field: ListingTextField; allowed: readonly string[] }
  | { kind: "asset";  assetTypes: readonly AssetType[]; minCount: number }
  | { kind: "custom"; evaluate(draft, subject): { satisfied: boolean; message?: string } }
```

Each carries `key`, `label`, an optional `description`, and a `severity` of `error`,
`warning` or `info`. `custom` is the escape hatch for a genuinely odd rule, not the default
shape.

There is no separate `required` boolean. `severity: "error"` is what required means, because
two fields that must agree are two fields that can disagree.

```ts
interface RequirementResult {
  key: string
  label: string
  description?: string
  severity: "error" | "warning" | "info"
  satisfied: boolean
  message?: string
}
```

Deterministic and synchronous: no model, no network, no clock. The same product and draft
always produce the same result, which is the only reason a readiness number is worth showing.

**An `asset` rule counts only `ready` assets.** A pending row is a promise the finalize job
has not kept, and publishing against one ships a listing whose file may turn out to be
missing.

## Readiness

Errors resolved over errors total. Warnings are counted, displayed separately, and never
block. Two consequences, both easy to get wrong later:

- A channel with no error-severity rules is ready. The score is 1, not 0 and not `NaN`.
- `ready` is exactly "no unsatisfied errors". It is never the score crossing a threshold,
  because a threshold invites the idea that 90% ready is publishable, and it is not.

Readiness is computed on read, from the stored listing, never persisted. Requirements change
when an adapter changes, and a stored score would go stale silently: the listing would keep
claiming it was publishable under rules that no longer exist.

Since A4 a creator can hand-edit a listing, so readiness is judged on what is **stored**, not
on what the adapter would rebuild. Judging the rebuild would tell someone their edits were
fine when the thing that would actually be submitted is not.

## Inheritance and declared fields

Since 13 September 2026 a listing's `title`, `description`, `short_description` and `price`
inherit from the product while the column is empty. `buildListing` leaves them empty, and
`resolveListing` / `resolveDraft` in `lib/channels/listings.ts` fill them from the product on
every read: readiness, the runner's `PublishContext.listing`, the unsent-changes fingerprint,
snapshots, and the editor in the browser all call the same function. An inherited price brings
the product's currency. Customizing a field in the editor writes a value; "Use the product's"
empties it again.

Each adapter declares `fields`, the listing fields its channel has. The editor shows only those,
and resolution empties any other, so a product edit to a field a channel never sends does not
read as an unsent change there. Migration `20260913060000_listing_inheritance` emptied every
stored value that still matched its product.

## Constraints, for the editor

`lib/channels/constraints.ts` derives field limits from the same specs the evaluator walks,
so the editor's character counters and the rules that block publication cannot disagree. A
counter that contradicts the blocking rule is worse than no counter: it teaches a limit that
is not the real one.

Where a channel declares more than one rule for a field, the **strictest** bound wins. A
title passing a 120 character rule and failing an 80 character rule is a rejected title, and
the counter should show the first wall the creator will hit. Asset and custom rules yield no
constraint, because neither describes a limit the editor could render; both still block
through the evaluator.

## Saving versus publishing

The editor saves whatever the creator typed, including copy the channel would reject. This
is deliberate. Readiness is how they find out what is wrong, so refusing the save would put
the answer behind the fix. `lib/channels/schemas.ts` therefore bounds what is *storable*,
not what is *publishable*, and the requirement engine remains the only thing that decides
the second.

## Adding a channel

1. Write `docs/channels/<key>.md` first, with the field-level spec. `creative-market.md` is
   the worked example.
2. Declare capabilities honestly. Absent methods are how honesty is enforced, and unit tests
   check it in both directions: a declared capability must have its method, and an
   implemented method must be declared. An assisted adapter may never declare
   `automaticPublish` or `automaticUpdate`.
   Declare a capability false when the feature exists but the step that uses it has not
   arrived. `metrics` and `transactions` are false on both A3 mocks for exactly this reason,
   and false on Shopify too, which is a real channel that genuinely has both.
   **Two different reasons produce the same `false`, and the difference matters.** Shopify's
   `digitalFileUpload` is false because Shopify cannot; its `metrics` is false because
   Fanwise has not. Only the first is permanent, and only the first is a fact about the
   provider. Say which one it is in a comment.
3. Express the submission spec as data, not code, so a new assisted channel is a config file
   rather than a feature.
4. Requirements before transformations. Knowing what would be rejected is more valuable than
   generating something that will be.
5. Never add a provider string outside the adapter folder. A unit test reads the whole tree
   for it, case-insensitively: a provider name does not stop being one because it was written
   `SHOPIFY_CLIENT_ID` in an env schema or "Shopify" in a comment. This is why an adapter
   parses its own credentials rather than adding fields to `lib/env.ts`.

## Assisted channels

No `publish`. Status moves draft, ready, then published by human action with
`status_source = "self_reported"`. Nothing that implies verification may treat those rows as
equal to verified ones.

Since B9 the human action has a shape, declared on the adapter as data and rendered by
components that know no channel:

- `accountHint`: Connect asks for the account the creator will submit to, the adapter parses
  it, and the parsed value becomes `external_account_id`. Never alongside `oauth`.
- `choices`: the settings the channel's own form asks for beyond the listing fields, each
  `single`, `multiple` or `text`, stored in `channel_listings.metadata` under the key the
  adapter names and validated against the declaration on save. Requirements and the handoff
  read them back from `draft.metadata`.
- `handoffImages` and `buildHandoff`: the renditions the handoff hands over, named as shapes
  and built by the derivative engine when the listing is built, and the handoff in the
  channel's editor order, with steps grouped by section. Absent, the generic handoff order
  applies.
- `submission`: mark submitted with the URL parsed inside the adapter. Writes `published` with
  `status_source = "self_reported"`, the parsed id as `external_listing_id`, and a `publish`
  snapshot. A unit test refuses `submission` on an `api` adapter.

The handoff for an assisted channel may also be shown in a companion window beside the
marketplace's editor, as proposed in `docs/decisions/0010`. It is a layout, not a capability.
It never reads or writes the marketplace's page, so it adds nothing to the matrix and gives no
assisted adapter a `publish`.
