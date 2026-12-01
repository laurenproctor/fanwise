# CLAUDE.md

## What Fanwise is

Fanwise is a canonical product operating system for creators who sell the same product
across their own storefront and multiple marketplaces. A creator makes one product, Fanwise
syndicates it to a Fanwise storefront and to every shop that carries it, and the creator
manages every listing and reads every sale from one place.

The founder set this direction on 20 November 2026. It widens the product in two ways:

- **Product types.** Typefaces, physical products and Mac apps come first. Templates,
  images, icons and presets follow. Fanwise is no longer digital-only.
- **Both sides of selling.** Fanwise is a storefront for direct sales as well as a publisher
  to other shops.

Marketplace integrations are adapters around the Fanwise domain model. Never redesign the
core product model around an external marketplace. Shopify, Etsy and WooCommerce are
initial destinations, not architectural authorities.

Publishing is the initial wedge. Physical products, Mac apps, storefront checkout, search
and AI discoverability, and keyword recommendations are in the product direction, and each
is built only as a step the founder opens. Do not implement marketplace intelligence
beyond that, browser automation, or unrelated SaaS features unless explicitly requested.

### What the public site says, and what the app does

The marketing site under `app/(marketing)/` was rewritten to the new direction between 18
and 20 November 2026. It runs ahead of the app. When a task touches one of these, check the
code before trusting the copy, and never describe one as built until it is:

| The site says | In the app today |
|---|---|
| A Fanwise storefront with checkout and delivery | Public pages at `/@handle` exist. Checkout and delivery do not |
| Physical products: variants, stock, shipping, orders | Not built |
| Mac apps: builds, release notes, download delivery | The product type, its facts, readiness and which channels carry one are built (B14 part 1, `docs/mac-apps.md`). Reading the build, releases, Mac-only channels and Fanwise checkout are not |
| Listings tuned for each shop's search | Built, in the merchandising step, under the factuality rule |
| Structured data that AI assistants can read | Built, on public product pages |
| Products prepared for AI shopping results | Not built |
| Keyword recommendations from keywords the seller enters | Not built |
| Sales from every shop in one place, brand performance | Check the schema (`pnpm db:types`) before relying on it |
| 21 more shops on the build list | Planned only. `BUILD_LIST` in `components/marketing/channels.ts` |

## Current step

**Step: A7 (Publish Everywhere: run planning, per-channel outcomes, the activity log, the
re-attempt schedule) is merged, exit unrun. The exit — one action, two live URLs, one
failure recovered without duplicates — needs a live Shopify and a live Etsy in one click,
which is a run a person does by hand. A6 is done; its exit ran on 11 September 2026 against
a live shop, and the fifth question in `docs/channels/etsy.md` §13, refresh-token rotation,
still waits on the first refresh. Three things shipped outside the step order and are not part
of any gate: first-run onboarding on 11 September 2026 as PR #61, the public creator
pages (`/@handle`) on 12 September 2026 as PR #72, migration applied and live, and Shopify
marking paid digital order lines fulfilled (ADR 0015) on 17 September 2026, whose exit is a
mixed live order once the app version carries its three scopes. B11, the
companion window (`docs/companion-window.md`), was opened on 13 September 2026 at the
founder's request ahead of the evidence its plan waits for; code complete, no migration, exit
unrun. B10, Gumroad (`docs/channels/gumroad.md`), was opened on 16 September 2026 at the
founder's request ahead of A7's exit, on the B8 precedent, and is done: code complete with
one catalog migration, both in production, and its exit, journey 13, passed on 17 September
2026 against the live seller account. B9, Behance
(`docs/channels/behance.md`), was opened on 17 September 2026 at the founder's request ahead
of A8, which it was planned to wait on: it builds the assisted machinery A8 would have
(listing choices, channel-ordered handoff, handoff renditions, mark submitted with URL
capture) as shared, channel-neutral pieces; code complete with one catalog migration, exit
unrun, waiting on the profile in decision 26. B1, B2 and B8
are on `main`; B8's exit passed on 16 September 2026. Gate A is
not passed; A8 waits on a Creative Market seller login and the questions in that spec's
§13.** See `docs/roadmap.md`. Implement the current step only. Do not build ahead.

One more thing shipped outside the step order, between 18 and 20 November 2026, at the
founder's request: the marketing site's new direction (copy and mockups), the move to
Netlify (`docs/hosting-netlify.md`), and GA4 analytics (`docs/security.md`). No migration,
and no change to RLS, idempotency or the factuality validator. It opens no step.

B14, Mac apps (`docs/mac-apps.md`), was opened on 1 December 2026 at the founder's request,
ahead of Gate A and ahead of B13. Part 1, the product type, is code complete with one
migration, `20261201120000_product_type_app`, which the founder applies to production; exit
unrun. Parts 2 to 5 are planned, and each is a step the founder opens. B13, storefront
checkout (`docs/storefront-checkout.md`), is proposed and waits on the five questions in
ADR 0016.

## Architecture invariants

These do not bend. If a task appears to require breaking one, stop and say so.

1. The canonical product is the source of truth. It never becomes Shopify-shaped or
   Etsy-shaped. Channel-specific fields live on `channel_listings`, not `products`.
2. All marketplace behavior sits behind a `ChannelAdapter`. No provider name appears in
   the product domain, in components outside `components/channels/`, or in shared utils.
3. Every external write is idempotent. The idempotency key is persisted before the call,
   in the same transaction as the job row.
4. Every publication produces an immutable snapshot. Snapshots are never updated or
   deleted.
5. AI may transform positioning, tone, phrasing and structure. AI may never introduce a
   factual claim absent from the FactSheet. The factuality validator runs on every
   generation, and a failed validation blocks the listing.
6. Row Level Security is on for every tenant table. Workspace isolation is proven by
   tests, not by inspection.
7. Marketplace credentials are encrypted at rest, read server-side only, never logged,
   never placed in an AI prompt, never returned to the browser.
8. Capabilities are declared per adapter. The UI never offers an action a provider cannot
   perform. Assisted channels do not implement `publish`.

## Rules

1. Never weaken RLS, an idempotency check, or the factuality validator to unblock a
   feature. These three are the product.
2. Never disable or skip a failing test to make CI green. Fix it or report it.
3. Never suppress TypeScript errors without a written justification in the PR.
4. Avoid `any`. Prefer discriminated unions and Zod-inferred types.
5. All schema changes go through migrations. Never touch a deployed schema by hand.
6. All external API responses are validated with Zod before use.
7. Long external calls run in background jobs, never in an interactive request.
8. Do not surface raw provider errors. Normalize to a user-readable message, persist the
   original.
9. Implement the simplest correct version. Do not build V2 because the architecture allows
   it.
10. Keep `main` deployable. One step per branch, one PR per step, one session per step.
    Two agents in one working directory will fight over the index and the checked-out
    branch, and the loser's edit disappears without an error. If parallel work is wanted,
    each agent gets its own git worktree. Before resuming a paused session, check whether
    another is still live: files modified more recently than your own last edit are the
    tell.

## Stack

- Next.js App Router, TypeScript, React
- Tailwind, shadcn/ui where it saves time, custom components for workflow surfaces
- Supabase: Postgres, Auth, Storage
- Background jobs: thin `enqueue()` abstraction now, Trigger.dev adopted at step B1
- AI: provider abstraction, Anthropic first, no provider name in business logic
- Stripe for billing, Sentry for errors, Zod for validation
- Vitest, React Testing Library, Playwright

Do not add infrastructure without a demonstrated need in the current step.

## Vocabulary

Use these words in code, UI and docs, consistently.

| Term | Meaning |
|---|---|
| Product | The Fanwise canonical record, the source of truth |
| Channel | A commerce destination (a marketplace or an owned store) |
| Connection | An authenticated relationship to a channel |
| Listing | The channel-specific representation of a product |
| Adapter | Code translating between Fanwise and one channel |
| Publication | The act of sending a listing to a channel |
| Snapshot | Immutable historical state of a listing |
| Sale event | A normalized transaction |
| Readiness | Deterministic validation of publishability |
| FactSheet | The typed, derived set of facts AI is allowed to state |
| Public profile | A creator's public identity on the open web, at `/@handle`. Separate from the workspace: a workspace is an operational container, a profile is a public identity, and the model allows a workspace to own several |
| Public page | The public showcase for one product, at `/@handle/<slug>`. Inherits from the canonical product; its own columns are deliberate overrides, never a copy |
| Run | One Publish Everywhere action and the per-channel outcomes it produced |
| Skipped | A connected channel a run did not attempt, always with a reason |
| Product listing | Marketing copy only: the public word for the Product, the one thing a creator writes. In code, UI and docs the record is still a Product and a Listing is still channel-specific |
| Syndicate | Marketing copy only: the public word for Publish Everywhere sending one product to many channels |

In the UI say **Publish**, not Submit. Say **Channels**, not Marketplaces. Say **Product**,
not Item. The central action is **Publish Everywhere**. On the marketing site say
**typefaces**, not fonts, and write copy that leads with what the creator gains.

A product is never described as published, partially published or unpublished. Listings are.
A run says what it did per channel and counts the results; "partially published" is banned
from code, UI and docs, because no listing was ever partially anything (ADR 0005).

## Pricing model

$9 per month base, plus $6 per connected external marketplace. One owned storefront
(Shopify) is included at no channel charge. WooCommerce, the second owned storefront, is
seeded as included too; whether a second owned storefront should bill is decision 23 in
`docs/decisions/0002`, still open. Annual billing is ten months for twelve.

Billing consequences, which are not optional:

- Connecting or disconnecting a channel is a billing event, coupled to
  `channel_connections`.
- Disconnection decrements quantity at the end of the period. No mid-cycle refund.
- A connection bills for a minimum of one full period.
- Entitlements gate on connected channel count and type, never on a plan name string.

Never scatter `if (plan === "pro")` through components. All plan logic lives in the
entitlement service.

## Commands

```bash
pnpm dev              # local dev
pnpm typecheck        # must pass before commit
pnpm lint
pnpm test             # unit
pnpm test:db          # RLS and tenancy
pnpm test:e2e         # Playwright
pnpm build            # production build
supabase migration new <name>
supabase db reset     # local only, never against a deployed project
```

## Testing expectations

Unit: product schemas, readiness, channel requirements, listing transformations, AI
structured output, the factuality validator, entitlements, error normalization,
idempotency keys, revenue aggregation.

Database: RLS, tenancy, membership, cascades, external ID uniqueness, transaction
deduplication, snapshot immutability.

Integration: mock Shopify, Etsy, WooCommerce, Anthropic and Stripe. Cover OAuth token
handling, the posted grant, product creation, upload, publish, retry, transaction ingestion,
AI failure.

E2E: the fifteen journeys in `docs/testing.md`. Journey 9 (workspace A cannot reach
workspace B) must never be skipped.

## Definition of done

A feature is done when the data model is correct, authorization exists, failure and
loading states exist, the empty state exists, types are correct, tests exist, docs are
updated, and the production build passes.

External integrations additionally require idempotency, error normalization, retries where
appropriate, credential security, and persisted external IDs and URLs.

## Reporting protocol

At the end of every step, report:

- **Scope completed**, and confirmation that no later-step functionality was added
- **Files changed**, major files and directories
- **Migrations**, exact names
- **Tests** added, commands run, results
- **Security impact**: RLS, auth, secrets, OAuth, storage
- **Known limitations** left deliberately incomplete
- **Next step**, one recommendation only

Do not continue into the next step automatically.

## Reference docs

- `docs/decisions/`: architecture decision records, and `0002` is the open decisions
  register: everything still owed an answer, grouped by when the answer is needed
- `docs/architecture.md`: canonical product and adapter contract
- `docs/roadmap.md`: the three gates and current step
- `docs/data-model.md`: tables and relationships
- `docs/channel-adapters.md`: adapter contract and capability matrix
- `docs/ai-merchandising.md`: FactSheet, prompt profiles, factuality rules
- `docs/billing.md`: Stripe object model for channel-based pricing
- `docs/security.md`: RLS, encryption, secrets
- `docs/design-system.md`: palettes, type, components. Style through tokens, never literals
- `docs/channels/creative-market.md`: the worked channel spec, and the first test channel
- `docs/channel-feasibility.md`: what each channel can actually support
- `docs/strategy.md`: long-range vision. Context only. Never a work queue.

## Design

`design/marketing/` holds the published landing and pricing mockups as static HTML. They are
the source of truth for the visual system and are never imported by `app/`. They were
brought in line with the built site on 20 November 2026; change the two together.

The workspace window inside `design/marketing/landing.html` is the closest thing to a spec
for the publish screen: master listing on the left, derived channel listings on the right
with per-channel statuses and an inline rejection fix. Read it before building A4 and A7.

Every figure in the mockups is placeholder except the channel modes and the pricing, which
are accurate. Do not carry invented usage statistics into anything real.

## Hosting

Netlify, from `main`, configured in `netlify.toml`. Vercel is retired. See
`docs/hosting-netlify.md`. Secrets live in Netlify's environment settings and the founder
enters them; an agent never types one.

<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
