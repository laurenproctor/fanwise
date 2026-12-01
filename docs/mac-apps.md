# Mac apps

**Status:** B14, opened by the founder on 1 December 2026. Part 1 is code complete. Parts 2
to 5 are planned and not built.

The founder widened Fanwise on 20 November 2026 to typefaces, physical products and Mac
apps. This is the plan for the third, and the record of what exists.

## What a Mac app is in Fanwise

A product, like any other. One canonical record, one set of files, a listing per channel
derived from it. Three things make it different from a typeface, and each has a part below:

1. **Its facts decide whether a buyer can use it.** "Runs on macOS 13 or later, on Apple
   silicon" is a claim someone acts on before paying. Part 1.
2. **It ships again and again.** A typeface is uploaded once. An app has a new build every
   few weeks, with release notes, and buyers of the old one expect the new one. Parts 2
   and 4.
3. **It is sold in places a typeface is not.** The stores a design asset goes to mostly
   have no shelf for software, and software has stores of its own. Parts 3 and 5.

## Part 1: the product type. Built

Migration `20261201120000_product_type_app`.

**The type.** `product_type` gains `app`, labelled "Mac app". Not `mac_app`: the enum is
coarse on purpose (`docs/data-model.md`), and the platform is a fact about one app, so it
lives in `metadata`. macOS is the only platform that metadata describes, and the label says
"Mac app" for as long as that is true.

**Its facts.** The `app` member of the metadata union, `lib/products/metadata.ts`:

| Field | What it holds |
|---|---|
| `minimumOsVersion` | The oldest macOS it runs on, as "13", "13.0" or "13.0.1" |
| `architectures` | `apple_silicon`, `intel`, or both. "Universal" is derived, never stored |
| `notarized` | True only when the creator says Apple notarized the build |
| `category` | One of 18, Fanwise's own. A channel maps from it in its adapter |
| `languages` | The languages the app's interface is in |
| `buildNumber`, `bundleId` | As Apple keeps them |
| `releaseNotes` | What changed in this version, in the creator's words |
| `privacyPolicyUrl` | |
| `tags` | The product's search keywords, as on every type |

The version a buyer sees is `products.version`, as for every product.

**Every one of these is the creator's to state.** Nothing is read from the uploaded build
yet. A blank is an unanswered question, and `notarized: false` is stored as an absence,
because "not notarized" is not something a creator states either.

**The editor.** A "Mac app details" section on the product page, under the canonical
record, shown only for an app. It carries the checklist below.

**Readiness.** `appReadiness` in `lib/products/app.ts`. Five things no shop can do without,
and the publish gate (`lib/products/publish-gate.ts`) refuses every publishing action until
all five are true:

- a ready build: a `.dmg`, `.pkg` or `.zip`, uploaded as a deliverable or archive
- a version number
- a minimum macOS version
- at least one chip
- a price, where zero is a free app

**The FactSheet and the validator.** An app's facts reach the FactSheet in words
("macOS 13.0 or later", "Universal (Apple silicon and Intel)"). The factuality validator
gained the vocabulary to hold a listing to them, for every product type, since a claim is
unsupported whatever it is made about:

- file types `dmg` and `pkg`, allowed only when one was uploaded
- `apple silicon`, `intel` and `universal binary`, allowed only when the facts name them
- `notarized`, `sandboxed` and `free trial`, allowed only in the creator's own words
- a macOS version is a number, and a number the facts do not hold was already refused

Nothing in the validator was loosened.

**The public page** lists the system requirement, the chips and notarization among what is
included, from the record and nowhere else.

**Which channels carry an app.** A new declaration on the adapter contract,
`excludedProductTypes` (`docs/channel-adapters.md`). Etsy and Behance exclude `app`. On a
channel that excludes a type, for a product with no listing there yet:

- the product page draws no card for it, and says in a sentence that the channel does not
  carry this kind of product
- a Publish Everywhere run skips it as `not_accepted`, a fifth skip reason, instead of
  calling it "not ready"
- `buildListingAction` refuses, because a button the page did not draw is not
  authorization

A listing that already exists is left alone by all three. Changing a product's type does
not unpublish anything.

| Channel | Carries an app | Starts in |
|---|---|---|
| Shopify | Yes | "Computer Software", with five branches of it offered |
| WooCommerce | Yes | The store's own categories |
| Gumroad | Yes | "Other". Its tree has no node for an app a buyer runs |
| Etsy | No | Its rules allow a download that is the seller's own design; software is not among its examples and its taxonomy has no node for it |
| Behance | No | It sells design assets |

**Imports.** An imported listing can be identified as an app. No app facts are proposed
from a page: none can be read off one with the certainty a buyer needs.

## Part 2: read the build. Planned

Open a `.zip` or `.dmg` in the finalize job and read `Info.plist`: bundle identifier,
version, build number, minimum macOS version, and the chips from the executable. The
creator's fields are then seeded from the file and theirs to correct, as a font's are.
Until this exists, a typo in the minimum macOS version is a wrong claim on every channel.

## Part 3: where Mac apps are sold. Planned, and waits on the founder

The founder's sheet, "Mac App distribution platforms and APIs", ranks these. Each is its own
channel spec and its own step. None is started. The three with the shortest path, by what
is already built:

- **itch.io.** On the marketing site's build list.
- **Mac App Store.** On the build list. App Store Connect is an API for metadata; the
  binary goes up through Apple's own tooling, so this is likely an assisted channel.
- **A license-key seller** such as Paddle or Lemon Squeezy, where most independent Mac
  developers take payment.

## Part 4: releases. Planned

Today a new build replaces the old file and `version` is edited by hand. An app needs a
release as a thing of its own: a version, a build, notes, a date, and the previous ones
kept. From that follow an update feed in the format Sparkle reads, and telling each channel
there is a new version. Needs its own tables and its own decision record.

## Part 5: selling it on Fanwise. Waits on B13

Storefront checkout (`docs/storefront-checkout.md`) sells one digital file. An app adds a
license key per order and the question of whether a buyer gets later versions. Not started,
and B13 itself waits on ADR 0016.

## Known limits of part 1

- Nothing is read from the build. See part 2.
- The Mac app details form saves with a button and has not been seen in a browser by its
  author: it is covered by a render test and by typecheck, not by an end-to-end journey.
- No merchandising guidance is written for an app (`lib/ai/guidance.ts`), so a listing is
  generated from the channel profile and the FactSheet alone.
- `privacyPolicyUrl` and `bundleId` are stored and not yet sent anywhere.
- The migration must be applied to the production database before anyone can create a Mac
  app there. Until it is, choosing "Mac app" fails with the generic save error.
