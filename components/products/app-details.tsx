"use client"

import { startTransition, useActionState, useRef, useState } from "react"
import { Button } from "@/components/ui/button"
import { Field, FIELD_INPUT_CLASS } from "@/components/ui/field"
import { FormError } from "@/components/ui/form-error"
import { SaveStatusIndicator, type SaveStatus } from "@/components/ui/save-status"
import { updateAppDetailsAction, type SaveState } from "@/lib/products/actions"
import { APP_ARCHITECTURE_LABELS, APP_CATEGORY_LABELS, type AppCheck } from "@/lib/products/app"
import { APP_ARCHITECTURES, APP_CATEGORIES, type AppMetadata } from "@/lib/products/metadata"

/**
 * A Mac app's own facts, and what it still needs before it can be published.
 *
 * Everything here is the creator's to state. Fanwise does not read these from
 * the uploaded build yet, so a blank field is an unanswered question and never
 * a guess: a listing may say "notarized" only if the box is ticked, and may
 * name a chip only if it is chosen (invariant 5).
 *
 * Saved with a button rather than as you type. The record above autosaves
 * because it is long prose; this is a dozen short answers that are either
 * right or not, and checkboxes that save themselves mid-thought are how a
 * half-ticked pair of chips reaches a channel.
 */
export function AppDetails({
  workspaceSlug,
  productId,
  metadata,
  checks,
}: {
  workspaceSlug: string
  productId: string
  metadata: AppMetadata
  checks: readonly AppCheck[]
}) {
  const action = updateAppDetailsAction.bind(null, workspaceSlug, productId)
  const [state, formAction, isPending] = useActionState<SaveState, FormData>(action, {
    error: null,
    savedAt: null,
  })
  const formRef = useRef<HTMLFormElement>(null)
  const [dirty, setDirty] = useState(false)

  /*
   * Dispatched inside a transition rather than through the form's `action`
   * prop, for the reason the product form gives: React resets an uncontrolled
   * form when its action resolves, and a save that failed would take the
   * creator's answers with it.
   */
  function save() {
    const form = formRef.current
    if (!form || isPending) return
    if (!form.checkValidity()) {
      form.reportValidity()
      return
    }
    setDirty(false)
    const data = new FormData(form)
    startTransition(() => formAction(data))
  }

  const status: SaveStatus = state.error
    ? "error"
    : isPending
      ? "saving"
      : dirty
        ? "dirty"
        : state.savedAt
          ? "saved"
          : "clean"

  const outstanding = checks.filter((check) => !check.done)

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-baseline justify-between gap-3">
        <h2 className="label-mono">Mac app details</h2>
        <SaveStatusIndicator status={status} savedAt={state.savedAt} />
      </div>
      <p className="max-w-prose text-[15px] text-[var(--color-ink-2)]">
        What a buyer needs to know before they pay: whether it runs on their Mac. Every shop&rsquo;s
        listing is written from these answers and from nothing you have not said.
      </p>

      <div
        className="flex flex-col gap-3 rounded-[10px] border border-[var(--color-rule)] bg-[var(--color-card)] px-4 py-4"
        aria-live="polite"
      >
        <p className="label-mono">
          {outstanding.length === 0
            ? "Ready to publish"
            : outstanding.length === 1
              ? "1 thing needed before publishing"
              : `${outstanding.length} things needed before publishing`}
        </p>
        <ul className="flex flex-col gap-2">
          {checks.map((check) => (
            <li key={check.key} className="flex flex-col gap-0.5 text-[15px]">
              <span
                className={check.done ? "text-[var(--color-ink-2)]" : "text-[var(--color-ink)]"}
              >
                <span aria-hidden="true" className="mr-2 font-mono text-[13px]">
                  {check.done ? "✓" : "○"}
                </span>
                {check.label}
                <span className="sr-only">{check.done ? ": done" : ": still needed"}</span>
              </span>
              {check.done ? null : (
                <span className="pl-6 text-[13px] text-[var(--color-ink-3)]">{check.hint}</span>
              )}
            </li>
          ))}
        </ul>
      </div>

      <form
        ref={formRef}
        onInput={() => setDirty(true)}
        onChange={() => setDirty(true)}
        onSubmit={(event) => {
          event.preventDefault()
          save()
        }}
        className="flex flex-col gap-5"
      >
        <FormError message={state.error} />

        <Field
          label="Minimum macOS version"
          name="minimumOsVersion"
          defaultValue={metadata.minimumOsVersion ?? ""}
          inputMode="decimal"
          maxLength={8}
          placeholder="13.0"
          hint="The oldest macOS the app runs on. Numbers only, such as 13.0."
        />

        <fieldset className="flex flex-col gap-2">
          <legend className="label-mono mb-2">Built for</legend>
          {APP_ARCHITECTURES.map((architecture) => (
            <label key={architecture} className="flex items-center gap-2 text-[15px]">
              <input
                type="checkbox"
                name="architectures"
                value={architecture}
                defaultChecked={metadata.architectures?.includes(architecture) ?? false}
              />
              {APP_ARCHITECTURE_LABELS[architecture]}
            </label>
          ))}
          <span className="text-[13px] text-[var(--color-ink-3)]">
            Choose both for a universal app.
          </span>
        </fieldset>

        <label className="flex items-start gap-2 text-[15px]">
          <input
            type="checkbox"
            name="notarized"
            defaultChecked={metadata.notarized === true}
            className="mt-1"
          />
          <span className="flex flex-col gap-0.5">
            Apple has notarized this build
            <span className="text-[13px] text-[var(--color-ink-3)]">
              Tick it only if it is true. A listing says &ldquo;notarized&rdquo; only when this is
              ticked.
            </span>
          </span>
        </label>

        <label className="flex flex-col gap-2">
          <span className="label-mono">Category</span>
          <select
            name="category"
            defaultValue={metadata.category ?? ""}
            className={FIELD_INPUT_CLASS}
          >
            <option value="">Not chosen</option>
            {APP_CATEGORIES.map((category) => (
              <option key={category} value={category}>
                {APP_CATEGORY_LABELS[category]}
              </option>
            ))}
          </select>
        </label>

        <Field
          label="Interface languages"
          name="languages"
          defaultValue={(metadata.languages ?? []).join(", ")}
          maxLength={2000}
          hint="The languages the app itself is in, separated by commas."
        />

        <label className="flex flex-col gap-2">
          <span className="label-mono">What&rsquo;s new in this version</span>
          <textarea
            name="releaseNotes"
            rows={5}
            maxLength={4000}
            defaultValue={metadata.releaseNotes ?? ""}
            className={FIELD_INPUT_CLASS}
          />
          <span className="text-[13px] text-[var(--color-ink-3)]">
            Release notes for the version in the record above.
          </span>
        </label>

        <div className="grid grid-cols-2 gap-4">
          <Field
            label="Build number"
            name="buildNumber"
            defaultValue={metadata.buildNumber ?? ""}
            maxLength={32}
          />
          <Field
            label="Bundle identifier"
            name="bundleId"
            defaultValue={metadata.bundleId ?? ""}
            maxLength={155}
            placeholder="com.example.App"
          />
        </div>

        <Field
          label="Privacy policy URL"
          name="privacyPolicyUrl"
          type="url"
          defaultValue={metadata.privacyPolicyUrl ?? ""}
        />

        <div className="flex items-center gap-4">
          <Button type="submit" disabled={isPending || (!dirty && !state.error)}>
            {isPending ? "Saving…" : state.error ? "Try again" : "Save app details"}
          </Button>
        </div>
      </form>
    </div>
  )
}
