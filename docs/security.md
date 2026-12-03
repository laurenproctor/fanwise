# Security

## Non-negotiable

1. RLS on every tenant table, written in the same migration that creates the table.
2. Workspace isolation proven by tests, not by reading code.
3. Marketplace credentials encrypted at rest, read server-side only, never logged, never in
   an AI prompt, never returned to the browser.
4. The service-role client bypasses RLS. It is allowed only in webhook handlers and
   background jobs, and every such call site scopes the workspace itself in code.
5. Webhook signatures verified before the payload is parsed.
6. OAuth state validated on every callback.
7. Every write authorized. "The UI does not show the button" is not authorization.

## Credentials

Built at A5, in `lib/credentials`. It is the only path to
`channel_connection_secrets`, which carries no grant to `anon` or `authenticated` at all, so
every call goes through the service role and scopes its own workspace in code.

AES-256-GCM, with the connection identity passed as **additional authenticated data**:

```
channel_connection:<workspace_id>:<connection_id>
```

Encryption alone does not give this. Ciphertext with no binding is portable, so a sealed blob
copied from one connection row to another — or from one workspace to another — would open
happily into the wrong tenant's connection. With the binding it fails to open instead. The
consequence worth knowing before meeting it at 2am: **a credential row cannot be moved
between connections.** Re-parenting a connection means re-authorizing it.

`CREDENTIALS_ENCRYPTION_KEY` holds a **keyring**, not a key. A bare base64 32-byte value
means version 1; `2:<new>,1:<old>` is a rotation in progress, and the highest version is
active. `channel_connection_secrets.key_version` selects the key a row is opened with.

**The rotation plan is `docs/decisions/0003-credential-key-rotation.md`**, written before the
first credential was stored, as this document required. Rows re-seal lazily on read; a key
version is retired only once no row references it, and the count query that proves that is
step 5 of the procedure. Skipping it is the one way to get this wrong.

The variable is parsed lazily rather than at boot, because an application with no marketplace
credentials is a valid application: every step before A5, every CI run and every fresh
checkout is one. The cost of that is a loud failure at the moment a credential is actually
handled, which is where it belongs.

Nothing in `lib/credentials` logs, and no error thrown from it carries plaintext or key
material. A caller learns that decryption failed, not what was in the box.

## OAuth

State is a **single-use row**, not a cookie (`channel_oauth_states`). A cookie satisfies rule
6 literally and not actually: the same callback URL opened twice validates twice. A row is
consumed by a conditional update carrying `consumed_at is null`, so two callbacks racing on
one state produce exactly one winner, decided by the database rather than by a read followed
by a write.

The callback route's order is the security of it, and it is deliberate:

1. verify the provider's signature, before any parameter is used
2. consume the state, exactly once
3. confirm the person finishing is the person who started
4. only then exchange the code

Doing 4 before 1 would have Fanwise send its client secret in response to an unauthenticated
GET that anyone can trigger. Doing 3 before 2 would leave a usable state behind after a
failed attempt.

The redirect URI is built from `NEXT_PUBLIC_APP_URL`, never from an incoming header: a
redirect URI derived from a header is a redirect URI an attacker can suggest. The account
identifier a creator types is validated against a fixed pattern before it reaches a URL,
because it becomes a hostname Fanwise redirects a person to and then posts a client secret
to.

A failed exchange returns a normalized sentence and nothing else. The thrown value may hold a
provider response body, and the request that produced it held a client secret.

**The grant route is the same argument with the steps reordered by the provider.** Some
stores never put the credential in the browser: WooCommerce posts the consumer key and
secret to `app/api/channels/[channelKey]/oauth/grant`, server to server, and sends the person
back to the callback with only a yes or a no. Nobody is signed in on that POST and nothing in
it is trusted, so the order there is: the adapter parses the body, and anything malformed is
a 400 that touches no state; the state is consumed exactly once, so a replayed POST has
nothing to consume; the adapter proves the keys against the store the state row names, by
calling that store, so keys for some other store are refused; and only then is the connection
written and the credential sealed. There is no provider signature to verify, and the
proof-by-call is the stronger check. The callback for such a channel peeks at the state
rather than consuming it, because the POST may trail the redirect, and reports without ever
seeing a secret.

## Password recovery

The flow is `/forgot-password` to `/auth/confirm` to `/reset-password`, and the three
properties that make it safe are each held in one place.

**It never says whether an address has an account.** `requestPasswordResetAction` answers with
the same sentence for a registered address, an unregistered one, and a send the provider
refused. Reporting the provider's error would be an oracle: "too many attempts" comes back
only for an address that exists, and that is enough to enumerate a customer list one address
at a time. The only thing reported is a malformed address, which the browser knows already and
which depends on no account. An E2E test compares the two responses character for character,
because this property is lost by a well-meaning improvement to an error message.

**The link is spent server-side, once.** `/auth/confirm` exchanges the emailed token for a
session and redirects. The token never reaches a client component, and it is single use at the
auth server, which `tests/db/password-recovery.test.ts` proves by replaying one. Everything
after the redirect authorizes on the session cookie, so `updatePasswordAction` takes no token
parameter and re-checks the session itself, per rule 7.

**The redirect target is checked.** `safeRedirectTarget` narrows the `next` parameter to a
plain same-origin path. Unchecked, it is an open redirect on a URL that arrives by email and
has just established a session, which is the most valuable moment to steer someone somewhere
else. The base URL is `NEXT_PUBLIC_APP_URL`, never a request header, for the same reason the
OAuth redirect URI is.

Changing the password calls `signOut({ scope: "others" })`. Recovery exists because the old
password may be in someone else's hands, so sessions opened with it do not survive.

The recovery email is a project template, `supabase/templates/recovery.html`, and it points at
Fanwise carrying `token_hash`. The stock template routes through Supabase's verify endpoint and
returns a PKCE code, which only works in the browser that asked for the reset: a person who
requests a reset on a laptop and opens the mail on their phone gets an invalid link, and
recovery is exactly the flow where that happens. `/auth/confirm` still accepts a code, so a
deployment whose template has not been updated degrades rather than breaks. **A hosted project
does not inherit `config.toml` on its own. `pnpm auth:push` applies it, including the
`[remotes.production]` overrides that set the live site URL, the redirect allowlist and the
SMTP provider, and installs this template in the same push. It is a hosted mutation and is
held to the same boundary as a migration: an approved commit on `main`, a temporary detached
worktree that is the only thing linked and is unlinked on every exit, the project reference
as an argument, and the CLI's own diff prompt as the final approval. Supabase's built-in
sender rejects custom templates, so the push is refused until the four `SMTP_*` variables
are set. The provider is Resend, and `docs/decisions/0008-transactional-email.md` is the
account.**

## Password recovery

The flow is `/forgot-password` to `/auth/confirm` to `/reset-password`, and the three
properties that make it safe are each held in one place.

**It never says whether an address has an account.** `requestPasswordResetAction` answers with
the same sentence for a registered address, an unregistered one, and a send the provider
refused. Reporting the provider's error would be an oracle: "too many attempts" comes back
only for an address that exists, and that is enough to enumerate a customer list one address
at a time. The only thing reported is a malformed address, which the browser knows already and
which depends on no account. An E2E test compares the two responses character for character,
because this property is lost by a well-meaning improvement to an error message.

**The link is spent server-side, once.** `/auth/confirm` exchanges the emailed token for a
session and redirects. The token never reaches a client component, and it is single use at the
auth server, which `tests/db/password-recovery.test.ts` proves by replaying one. Everything
after the redirect authorizes on the session cookie, so `updatePasswordAction` takes no token
parameter and re-checks the session itself, per rule 7.

**The redirect target is checked.** `safeRedirectTarget` narrows the `next` parameter to a
plain same-origin path. Unchecked, it is an open redirect on a URL that arrives by email and
has just established a session, which is the most valuable moment to steer someone somewhere
else. The base URL is `NEXT_PUBLIC_APP_URL`, never a request header, for the same reason the
OAuth redirect URI is.

Changing the password calls `signOut({ scope: "others" })`. Recovery exists because the old
password may be in someone else's hands, so sessions opened with it do not survive.

The recovery email is a project template, `supabase/templates/recovery.html`, and it points at
Fanwise carrying `token_hash`. The stock template routes through Supabase's verify endpoint and
returns a PKCE code, which only works in the browser that asked for the reset: a person who
requests a reset on a laptop and opens the mail on their phone gets an invalid link, and
recovery is exactly the flow where that happens. `/auth/confirm` still accepts a code, so a
deployment whose template has not been updated degrades rather than breaks. **A hosted project
does not inherit `config.toml` on its own. `pnpm auth:push` applies it, including the
`[remotes.production]` overrides that set the live site URL, the redirect allowlist and the
SMTP provider, and installs this template in the same push. It is a hosted mutation and is
held to the same boundary as a migration: an approved commit on `main`, a temporary detached
worktree that is the only thing linked and is unlinked on every exit, the project reference
as an argument, and the CLI's own diff prompt as the final approval. Supabase's built-in
sender rejects custom templates, so the push is refused until the four `SMTP_*` variables
are set. The provider is Resend, and `docs/decisions/0008-transactional-email.md` is the
account.**

## AI prompts

Built at B1, in `lib/ai`. The model receives two things: the FactSheet, derived from the
product and its assets, and the channel's merchandising profile, declared in the adapter.
Nothing from the environment, from `channel_connections` or from `channel_connection_secrets`
is loaded by the generation runner, so a credential cannot reach a prompt by accident: the
runner has no path to one.

The vendor's key is parsed in `lib/ai/providers`, lazily, like the credentials keyring. An
error from the vendor reaches the row as a normalized code and a sentence; the server log
gets the error's class name and HTTP status and nothing more, because an HTTP error can
carry the request that produced it and the request carried the key. Nothing in `lib/ai`
logs a prompt or a response body.

Composed copy does not reach a marketplace without a person choosing to send it. Applying or
restoring a generation stamps `metadata.composedAt`; the publish that follows stamps
`approved_at`, in the action, before the send. Rule 7 applies: the stamp is in the action,
not in whether the button said "Review and publish".

## Billing webhooks

Built at C1, in `app/api/billing/webhook/route.ts` and `lib/billing`. Nobody is signed in
and nothing in the request is trusted. The order is the security of the route:

1. the raw body is read as text, because the signature covers the bytes and a
   parsed-then-reserialized body does not verify
2. the gateway verifies the signature before any field is read (rule 5); a body with no
   signature, or one signed with another secret, is a 400 and nothing is touched
3. the event is recorded by the provider's own id in `billing_webhook_events`, so a
   redelivery collides at the database rather than being re-applied
4. only then is the event applied, through the service role, scoped to the workspace the
   subscription names in metadata or, failing that, the workspace whose customer id matches.
   A subscription that matches neither is ignored: nothing here creates a billing row from a
   stranger's event

The provider's secret key and webhook secret are parsed in `lib/billing/providers`, lazily,
like every other vendor's. Nothing in `lib/billing` logs a provider response body; the ledger
keeps a provider's original refusal, which is a subscription item and never a credential.
The idempotency keys the sync job sends are persisted on the ledger row before the call,
one per attempt, so a retry can never be a second write.

## Channel webhooks

ADR 0015, in `app/api/channels/[channelKey]/webhook/route.ts` and `lib/channels/webhooks.ts`,
generic in the channel key like the OAuth callback. The same four steps as billing, with the
signature check behind `adapter.webhooks.verify`: raw body as text, verify before any field is
read (an HMAC over the bytes with the app's client secret, compared in constant time), record
the receipt by the provider's delivery id in `channel_webhook_events`, then enqueue a job
carrying the receipt's id and nothing else. The work runs on the worker through the service
role, scoped in code to the connections whose account the *verified* delivery named, never to
anything in a payload. A body that fails to parse is acknowledged and logged by code, not
retried: a redelivery of the same bytes is the same shape. The route is exempt from the
sign-in redirect in `proxy.ts`, exactly and only at that path.

## The three things that never bend

RLS, idempotency checks, and the factuality validator. If a feature appears to require
weakening one, the feature is wrong. Say so rather than working around it.

## Tenancy tests

For every tenant table, a test proving Workspace A cannot select, insert, update or delete a
Workspace B row. This suite grows with the schema and is never skipped in CI.

Live in `tests/db/`, run by `pnpm test:db` against a real local Supabase. The actors are
real users holding real JWTs, talking through PostgREST, because a policy tested over a raw
Postgres connection with a hand-set role proves the policy compiles, not that the path
production uses is safe.

**Denials do not all look alike, and asserting the wrong shape is how this suite would pass
while proving nothing.** Confirmed against the running stack at A1:

| Verb | Denial |
|---|---|
| SELECT, UPDATE, DELETE | the policy filters the rows away: HTTP 200, empty array, no error. Assert on the row count |
| INSERT | there is no row to filter, so the write raises: HTTP 403, SQLSTATE 42501. Assert on the error code |
| Any table access by `anon` | no grant at all, so it is refused before RLS is consulted: SQLSTATE 42501 |
| DELETE on `products` by `authenticated` | no grant since `20260913040000`, the same 42501; deletion is `delete_product_draft()` |

An empty-array assertion on an INSERT passes vacuously, because `data` is null whenever
there is an error. Every negative case is also paired with a service-role read confirming
the target row is genuinely untouched; a zero-row response is not by itself proof that
nothing was written.

## Signed upload URLs bypass RLS, by design

A Supabase signed upload URL is a **bearer capability**. Whoever holds it may
write to the path it names, and the storage RLS policies do not apply to that
write. This is not a misconfiguration to be fixed; it is how the upload path
works, and it is the reason a 4 GB deliverable never has to pass through a
serverless function.

The consequences are structural, and A3 onward must preserve them:

1. **The server action that mints the URL is the authorization boundary.**
   `createUploadIntent` in `lib/products/actions.ts` re-checks the user, resolves
   the workspace from the slug, and confirms the product belongs to it before
   minting anything. The storage policies protect direct client access to
   objects; they do not protect this path.
2. **The server chooses the storage path.** The client supplies a filename, never
   a path. `buildStoragePath` composes
   `<workspace_id>/<product_id>/<asset_id><ext>` from ids already checked, and
   strips any directory component out of the filename. A caller therefore cannot
   point a signed URL at another workspace's prefix, because it never names its
   own destination.
3. **Nothing the client says about the bytes is trusted.** Size and content type
   from the browser are hints. The finalize job downloads the stored object and
   measures it: SHA-256, byte size, and a magic-number sniff. The row stays
   `pending` until that has happened. For a font it also parses the stored bytes
   (`lib/fonts/inspect.ts`), bounds-checked and with decompression capped at
   128 MB, so a hostile WOFF2 becomes a `fontProblem` rather than a crashed job.

The creator-facing preview route (`app/[slug]/assets/[assetId]/preview`) serves
images and, since the font workspace, fonts: an RLS read of the row, then a
short-lived signed URL without an attachment header. The mime type it checks is
the one the finalize job sniffed, never the browser's. The workspace fetches the
font and hands the buffer to the FontFace API, so `font-src` is not widened.

With `?entry=<path>` the same route serves one font out of a ZIP package, for
the live preview of a family uploaded as one ZIP. The package is never served
inline. The entry must be listed in the row's `metadata.archive` as a font the
finalize job read (so the path was chosen from the job's own listing, not by
the caller), the package must be under 128 MB (it is downloaded whole and read
in the request), the entry is decompressed under the same 64 MB ceiling the job
used, and the bytes are sniffed again before they go out with `nosniff`. A path
that fails any of these is a 404, the same as a row the reader cannot select.

If a future step ever accepts a client-supplied storage path, all three of these
collapse at once.

## RLS decisions worth not relearning

1. Membership lookups are `security definer` functions with `set search_path = ''`. A policy
   on `workspace_members` that reads `workspace_members` recurses forever.
2. `workspace_members` is deliberately **not** `force row level security`. FORCE subjects the
   table owner to RLS, which re-applies the policy inside the security definer helper and
   brings the recursion straight back.
3. `auth.uid()` is written `(select auth.uid())` everywhere, so Postgres hoists it into an
   InitPlan and evaluates it once per statement instead of once per row.
4. `workspaces` has no INSERT policy. Creation is `provision_personal_workspace()`, which the
   application calls and which makes at most one workspace per user however often a browser
   replays it, or `create_workspace()`, which only the tenancy harness still uses.
5. A tenant boundary that can be expressed as a foreign key should be. At A2,
   `product_assets` references `products (id, workspace_id)` as a pair, because a
   policy checking `workspace_id` alone still allowed attaching an asset to
   another workspace's product. A foreign key cannot be talked out of it.
6. `storage.objects` policies read the workspace id from the first path segment,
   via `storage_object_workspace_id()`. The cast is deliberately total: a
   malformed path returns null and denies, rather than raising.
7. **No signed-in user may delete a product directly.** Until 13 September 2026 any
   workspace member could `DELETE` from `products` through PostgREST, which bypassed every
   rule about what may be deleted. Migration `20260913040000_delete_product_draft` revokes
   `DELETE` on `products` from `authenticated` and drops the delete policy, so the attempt is
   refused before RLS is consulted (SQLSTATE 42501, the no-grant shape in the table above).
   Deletion is `delete_product_draft()`, which is `security definer` precisely because the
   caller has no grant: it requires `auth.uid()`, checks `is_workspace_owner()` itself before
   it locks or reveals anything, pins `search_path` to `''`, schema-qualifies every relation,
   and is executable by `authenticated` only. Another workspace's product, a product the
   caller does not own, and a missing id all answer `not_found`. It deletes only a product
   with no external or public footprint (see `docs/data-model.md`, "Deleting a product
   draft"), and it does not weaken the snapshot, event or asset immutability triggers: a
   product with activity history is simply not deletable. The service role keeps its delete
   grant, for test teardown and nothing in the application. Stored objects are removed only
   after the transaction commits, so a refusal can never leave a row pointing at a missing
   file.

## Import sources and recordings

The product composer (`docs/product-link-import.md` §15) stores pasted HTML, PDFs, HTML files,
pictures and voice recordings a creator hands over. What holds:

1. **Private, and never a deliverable.** Objects live under `<workspace_id>/import-sources/` in
   the private `product-assets` bucket, uploaded through server-minted signed URLs as
   `application/octet-stream`, and are never offered for download or counted as buyer files.
2. **The path is checked twice.** The job reads with the service role, so the database refuses a
   `storage_path` outside the row's own workspace prefix, and the runner checks
   `isSourcePathFor` again before reading.
3. **Bytes decide, not names.** The server measures each object and sniffs its first bytes
   (`lib/imports/file-signature.ts`) before a source is staged. A picture is also decoded with
   `sharp` under the pixel cap (`lib/imports/retrieval/image.ts`), the same inspection a picture
   fetched from a page gets; SVG is refused as markup, whichever way it arrives.
4. **Nothing handed over runs.** HTML is parsed as text, PDFs are read for their text layer only,
   and no source is rendered, framed or evaluated. `tests/unit/import-source-boundaries.test.ts`
   sweeps the import feature and the transcription layer.
5. **The microphone is this origin's only.** `Permissions-Policy` is `microphone=(self)`; every
   other origin and every frame is refused, and the browser still asks the creator. Recording
   starts only when Record is pressed.
6. **Transcription is server-side.** `lib/ai/transcription` receives audio and its sniffed type
   and nothing else, and sends it to Cloudflare Workers AI (Whisper) when `CLOUDFLARE_ACCOUNT_ID`
   and `CLOUDFLARE_AI_API_TOKEN` are set. The token is scoped to Workers AI, read server-side
   only and never logged. Without it the composer says transcription is not available rather
   than showing a recording as transcribed. The vendor's name is held to
   `lib/ai/transcription/providers/` by `tests/unit/channel-boundaries.test.ts`. The suite's fixed transcript is enabled only by
   `FANWISE_E2E_FAKE_TRANSCRIPTION=1` against a local database.

## The public web

Added 12 September 2026 with the public creator pages. These are the first surfaces
in Fanwise that answer a request from somebody with no account, and the rules that
keep them safe are different in kind from the rest of this document.

**The public read path is blind to who is asking.** `lib/supabase/public.ts` builds a
client with the anon key and no cookie jar, and every public page renders through it.
That is not a performance choice. `createClient()` reads the request's cookies, so a
signed-in creator visiting their own `/@handle` would be `authenticated` there and the
member policies would hand them their own drafts — the page would look correct to the
one person who cannot tell. Rendering as `anon` makes "is this safe to serve to
anyone" a question with one answer rather than a property of whoever rendered it
first.

**A 404 is a privacy guarantee here, not a convenience.** A draft profile, a draft
product, and a URL that never existed all answer with the same status and the same
words, so nothing confirms what a creator is working on. Two things broke this during
development and both were invisible to a signed-in developer:

- A `NextResponse.rewrite()` in the proxy fixes the response status at 200, and the
  rewritten page's `notFound()` does not replace it. The rewrite is therefore a
  `beforeFiles` rewrite in `next.config.ts`, which resolves through the router.
- A route-level `loading.tsx` commits the response before the page has decided
  anything. Loading states on public pages are nested inside the page instead, around
  the query rather than around the route.

Anything that begins a response before the page has resolved will reintroduce both.

**Unpublishing means the pictures go too.** Public images are served by route handlers
that re-derive, per request and as `anon`, that the page they belong to is still
published, and only then mint a short signed URL. Buckets stay private. A public
bucket would have left a creator's avatar and product shots fetchable by URL after
they took the page down, which is not what anybody means by unpublish.

**A WooCommerce download address is a bearer capability, and is treated as one** (ADR 0012).
`/api/public/delivery/<token>` answers without a session. The token is 32 random bytes; the
`delivery_links` table stores its SHA-256 for lookup and the token sealed by the credentials
service for reuse, with no grant to `anon` or `authenticated`. Each request re-checks that the
link is not revoked, the listing is published and the asset is a ready deliverable of the listed
product, then redirects to a five-minute signed URL, uncached and with no referrer; every refusal
is the same 404. It cannot stop a buyer sharing the address. It can be withdrawn: **Replace
download link** revokes and re-sends. `tests/db/delivery-links.test.ts` proves the table is
closed and each check withdraws the download on its own.

**Shopify buyers get the same kind of address, in their order email** (ADR 0013). It is written
onto the product as a metafield with no definition and no storefront access, and printed by the
shop's order confirmation template only when the order is paid. Because it then sits in buyers'
inboxes, **Replace download link** warns that it cuts off past buyers before it acts.

**A description is creator Markdown rendered as HTML, so the sanitizer is the boundary.** The
public product page, and every storefront a product is published to, receive
`markdownToHtml` (`lib/text/markdown-html.ts`): an allowlist of text elements, no attributes but
`href` and `ol[start]`, links limited to http, https and mailto, and script, style, iframe,
object and template removed with their contents. On a public page links also carry
`nofollow noopener noreferrer`. Widening the allowlist is a change to ADR 0011, and
`tests/unit/markdown.test.ts` pins what it removes.

**Outbound links are the feature and therefore the attack surface.** Every href on a
public page is validated at render by `safeExternalUrl` — https only, no credentials
in the authority, no control characters smuggling a scheme past the check — and
carries `noopener noreferrer nofollow`. Without `noopener`, a marketplace listing
edited by whoever owns that shop can navigate the Fanwise page that opened it.

Since 13 September 2026 a creator's profile links are any sites they choose, so the same
rule is held in three places rather than trusted to one: the builder's parser refuses
every scheme but https (`javascript:`, `data:`, `mailto:` and `http:` each with a message),
`public_profile_links` refuses a non-https `url` by CHECK, and render re-validates.
Nobody can write a link row directly: the table grants `anon` and `authenticated` SELECT
only, and the publish function is its one writer. Destination favicons are deliberately
not loaded, because fetching one would tell every linked site about every visitor before
they clicked anything.

**The public pages render per request.** ISR was the obvious setting and was removed:
with a rewrite in play, which of `/@handle` and `/profile/handle` the route cache keys
on is not something to bet a privacy guarantee on, and `revalidatePath()` can only
name one of them. The cache returns when its invalidation is proven rather than
assumed.

**The creator directory reads views, never a function.** `/creators` needs counts,
search and pagination across profiles, which is the shape a security definer RPC usually
takes, and that would break the rule that `anon` executes nothing. Instead its three
views are `security_invoker`: they run as `anon`, so column grants and RLS apply
underneath unchanged, and `authenticated` is granted none of them. Search words are
reduced to letters, digits, hyphens and apostrophes before they reach a PostgREST filter,
so a query cannot inject filter syntax. `public_featured_profiles` is writable by the
service role only; the label "Selected by Fanwise" is true because no creator can write
that table. Analytics events from the directory carry the section and never a query,
handle or product.

**Analytics is Google Analytics 4, and it is sent as little as possible.** It loads only
when `NEXT_PUBLIC_GA_MEASUREMENT_ID` is set, and only then does the Content Security Policy
name Google's hosts. Every address sent is origin plus path: query strings carry search
words, OAuth codes and sign-in tokens, so `lib/analytics/ga.ts` turns off GA's automatic
page view and sends its own with the query removed, and cleans the referrer the same way.
No user ID, email, workspace or handle is ever set. Ad storage, ad user data, ad
personalization and Google Signals are off. One setting lives in GA and not in the code:
Enhanced measurement's "Page changes based on browser history events" must be off, or GA
sends a second page view with the raw address.
