import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"
import { AppDetails } from "@/components/products/app-details"
import { buildFactSheet, renderFactSheet } from "@/lib/ai/factsheet"
import { validateFactuality } from "@/lib/ai/factuality"
import type { ListingOutput } from "@/lib/ai/output"
import { acceptsProductType } from "@/lib/channels/acceptance"
import { listAdapters } from "@/lib/channels/registry"
import {
  categoryPath,
  defaultCategoryLabel as gumroadDefault,
} from "@/lib/channels/adapters/gumroad/categories"
import {
  defaultCategoryLabel as shopifyDefault,
  taxonomyCategoryId,
} from "@/lib/channels/adapters/shopify/categories"
import { appBuilds, appReadiness, architectureSummary, systemRequirement } from "@/lib/products/app"
import {
  emptyMetadataFor,
  METADATA_KIND_BY_PRODUCT_TYPE,
  parseMetadata,
  type AppMetadata,
} from "@/lib/products/metadata"
import { appDetailsSchema } from "@/lib/products/schemas"
import {
  PRODUCT_TYPE_LABELS,
  PRODUCT_TYPES,
  type Product,
  type ProductAsset,
} from "@/lib/products/types"

// A "use server" module that reaches for Supabase at import time. Nothing here
// calls it; the editor is rendered to markup and its save is e2e's to press.
vi.mock("@/lib/products/actions", () => ({ updateAppDetailsAction: vi.fn() }))

/**
 * A Mac app as a product (B14).
 *
 * The tests follow one app through everything that reads it: the record, its
 * readiness, the FactSheet, the factuality validator and the channels. The
 * validator cases are the ones that matter most. An app's listing makes claims
 * a buyer acts on before paying — does it run on my Mac — so each is a claim
 * the model could make that the creator never did, and the assertion is that
 * the listing is refused.
 */

const metadata: AppMetadata = {
  kind: "app",
  minimumOsVersion: "13.0",
  architectures: ["apple_silicon", "intel"],
  notarized: true,
  category: "developer_tools",
  languages: ["English", "German"],
  buildNumber: "412",
  releaseNotes: "Adds a command palette.",
}

function product(overrides: Partial<Product> = {}): Product {
  return {
    id: "product-1",
    workspace_id: "ws-1",
    name: "Lathe",
    slug: "lathe",
    product_type: "app",
    status: "draft",
    canonical_title: "Lathe",
    canonical_description: "A text editor for people who write a lot of regular expressions.",
    short_description: "A regex-first text editor.",
    brand_name: "Turnery",
    base_price: 29,
    currency: "USD",
    version: "2.1",
    support_url: null,
    documentation_url: null,
    license_summary: "One license per person.",
    metadata,
    created_at: "2026-12-01T00:00:00Z",
    updated_at: "2026-12-01T00:00:00Z",
    archived_at: null,
    ...overrides,
  } as Product
}

function asset(overrides: Partial<ProductAsset> = {}): ProductAsset {
  return {
    id: "asset-1",
    workspace_id: "ws-1",
    product_id: "product-1",
    asset_type: "deliverable",
    asset_state: "ready",
    filename: "Lathe-2.1.dmg",
    derived_from: null,
    metadata: {},
    ...overrides,
  } as ProductAsset
}

describe("the product type", () => {
  it("is offered, labelled for the one platform it describes, and has its own facts", () => {
    expect(PRODUCT_TYPES).toContain("app")
    expect(PRODUCT_TYPE_LABELS.app).toBe("Mac app")
    expect(METADATA_KIND_BY_PRODUCT_TYPE.app).toBe("app")
    expect(emptyMetadataFor("app")).toEqual({ kind: "app" })
  })

  it("reads stored app facts back, and degrades a malformed record instead of throwing", () => {
    expect(parseMetadata(metadata)).toEqual(metadata)
    expect(parseMetadata({ kind: "app", minimumOsVersion: "Ventura" })).toEqual({ kind: "generic" })
    expect(parseMetadata({ kind: "app", architectures: ["powerpc"] })).toEqual({ kind: "generic" })
  })
})

describe("an app's facts in words", () => {
  it("names the chip a buyer is looking for, and both when it is universal", () => {
    expect(architectureSummary(["apple_silicon"])).toBe("Apple silicon")
    expect(architectureSummary(["intel"])).toBe("Intel")
    expect(architectureSummary(["intel", "apple_silicon"])).toBe(
      "Universal (Apple silicon and Intel)",
    )
    expect(architectureSummary([])).toBeNull()
    expect(architectureSummary(undefined)).toBeNull()
  })

  it("states a system requirement only when the creator gave a version", () => {
    expect(systemRequirement("13.0")).toBe("macOS 13.0 or later")
    expect(systemRequirement(undefined)).toBeNull()
    expect(systemRequirement("  ")).toBeNull()
  })
})

describe("appReadiness", () => {
  it("is ready with a build, a version, a minimum macOS, a chip and a price", () => {
    const readiness = appReadiness({ product: product(), metadata, assets: [asset()] })

    expect(readiness.ready).toBe(true)
    expect(readiness.blockingAll).toEqual([])
    expect(readiness.checks.map((check) => check.key)).toEqual([
      "build",
      "version",
      "minimum_os",
      "architectures",
      "price",
    ])
  })

  it("names every missing thing, in the order worth fixing", () => {
    const readiness = appReadiness({
      product: product({ version: null, base_price: null }),
      metadata: { kind: "app" },
      assets: [],
    })

    expect(readiness.ready).toBe(false)
    expect(readiness.blockingAll.map((check) => check.key)).toEqual([
      "build",
      "version",
      "minimum_os",
      "architectures",
      "price",
    ])
    for (const check of readiness.blockingAll) expect(check.hint.length).toBeGreaterThan(0)
  })

  it("counts only a ready disk image, installer or zip as a build", () => {
    expect(appBuilds([asset({ filename: "Lathe.pkg" })])).toHaveLength(1)
    expect(appBuilds([asset({ filename: "Lathe.ZIP", asset_type: "archive" })])).toHaveLength(1)
    expect(appBuilds([asset({ asset_state: "pending" })])).toHaveLength(0)
    expect(appBuilds([asset({ filename: "manual.pdf" })])).toHaveLength(0)
    expect(appBuilds([asset({ asset_type: "screenshot" })])).toHaveLength(0)
  })

  it("accepts a free app: zero is a price", () => {
    const readiness = appReadiness({
      product: product({ base_price: 0 }),
      metadata,
      assets: [asset()],
    })
    expect(readiness.ready).toBe(true)
  })
})

describe("the FactSheet for an app", () => {
  const sheet = buildFactSheet(product(), [asset()])

  it("states what the creator stated, in words", () => {
    expect(sheet.productType).toBe("Mac app")
    expect(sheet.details).toEqual({
      kind: "app",
      systemRequirement: "macOS 13.0 or later",
      architecture: "Universal (Apple silicon and Intel)",
      notarized: true,
      category: "Developer Tools",
      languages: ["English", "German"],
      buildNumber: "412",
      releaseNotes: "Adds a command palette.",
    })
    expect(sheet.files.formats).toEqual(["dmg"])

    const rendered = renderFactSheet(sheet)
    expect(rendered).toContain("System requirement: macOS 13.0 or later")
    expect(rendered).toContain("Built for: Universal (Apple silicon and Intel)")
    expect(rendered).toContain("Notarized by Apple: yes")
  })

  it("leaves out everything unanswered, and never states a no as a fact", () => {
    const bare = buildFactSheet(product({ metadata: { kind: "app", notarized: false } }), [])

    expect(bare.details).toEqual({ kind: "app" })
    expect(renderFactSheet(bare)).not.toMatch(/notarized/i)
    expect(renderFactSheet(bare)).not.toMatch(/macOS/)
  })
})

describe("factuality, for an app", () => {
  const sheet = buildFactSheet(product(), [asset()])

  function output(overrides: Partial<ListingOutput> = {}): ListingOutput {
    return {
      title: "Lathe",
      description: "A text editor for people who write a lot of regular expressions.",
      shortDescription: "A regex-first text editor.",
      seoTitle: "",
      seoDescription: "",
      tags: ["text editor"],
      ...overrides,
    }
  }

  function violations(o: ListingOutput, against = sheet) {
    const result = validateFactuality(o, against)
    return result.ok ? [] : result.violations.map((v) => `${v.kind}:${v.value.toLowerCase()}`)
  }

  it("accepts the facts restated: the macOS version, the chips, notarization, the file", () => {
    expect(
      violations(
        output({
          description:
            "Requires macOS 13.0 or later. A universal binary for Apple silicon and Intel Macs, notarized by Apple. Download the DMG. Version 2.1 adds a command palette.",
        }),
      ),
    ).toEqual([])
  })

  it("refuses a macOS version the creator did not give", () => {
    expect(violations(output({ description: "Runs on macOS 12 and later." }))).toContain(
      "number:12",
    )
  })

  it("refuses a chip the app was not built for", () => {
    const intelOnly = buildFactSheet(
      product({ metadata: { ...metadata, architectures: ["intel"] } }),
      [asset()],
    )
    const found = violations(
      output({ description: "A universal binary, native on Apple silicon." }),
      intelOnly,
    )

    expect(found).toContain("compatibility:apple silicon")
    expect(found).toContain("compatibility:universal binary")
  })

  it("refuses notarized unless the creator ticked it", () => {
    const unstated = buildFactSheet(product({ metadata: { ...metadata, notarized: undefined } }), [
      asset(),
    ])

    expect(violations(output({ description: "Notarized by Apple." }), unstated)).toContain(
      "claim:notarized",
    )
  })

  it("refuses a file type that was not uploaded, and claims only the creator can make", () => {
    const found = violations(
      output({ description: "Ships as a PKG installer. Sandboxed, with a free trial." }),
    )

    expect(found).toContain("format:pkg")
    expect(found).toContain("claim:sandboxed")
    expect(found).toContain("claim:free trial")
  })

  it("refuses another platform", () => {
    expect(violations(output({ description: "Also available for Windows." }))).toContain(
      "compatibility:windows",
    )
  })
})

describe("which channels carry an app", () => {
  const byKey = new Map(listAdapters().map((adapter) => [adapter.key, adapter]))

  it("is declared per adapter: stores and a storefront carry one, design marketplaces do not", () => {
    const carrying = listAdapters()
      .filter((adapter) => acceptsProductType(adapter, "app"))
      .map((adapter) => adapter.key)
      .sort()

    expect(carrying).toEqual(["gumroad", "mock_api", "mock_assisted", "shopify", "woocommerce"])
    expect(acceptsProductType(byKey.get("etsy")!, "app")).toBe(false)
    expect(acceptsProductType(byKey.get("behance")!, "app")).toBe(false)
  })

  it("changes nothing for any other kind of product", () => {
    for (const adapter of listAdapters()) {
      for (const type of PRODUCT_TYPES.filter((t) => t !== "app")) {
        expect(acceptsProductType(adapter, type)).toBe(true)
      }
    }
  })

  it("starts an app in a real category on the store, and in no category where there is none", () => {
    expect(shopifyDefault("app")).toBe("Computer Software")
    expect(taxonomyCategoryId(shopifyDefault("app"))).toBe("gid://shopify/TaxonomyCategory/so-1")

    expect(gumroadDefault("app")).toBe("Other")
    expect(categoryPath(gumroadDefault("app"))).toBeNull()
  })
})

describe("the app details form", () => {
  const blank = {
    architectures: [],
    notarized: false,
  }

  it("saves partial work: every answer is optional", () => {
    const parsed = appDetailsSchema.safeParse({
      ...blank,
      minimumOsVersion: "",
      category: "",
      bundleId: "",
      buildNumber: "",
      languages: "",
      releaseNotes: "",
      privacyPolicyUrl: "",
    })

    expect(parsed.success).toBe(true)
    if (!parsed.success) return
    expect(parsed.data.minimumOsVersion).toBeUndefined()
    expect(parsed.data.languages).toEqual([])
  })

  it("splits languages on commas and keeps the rest as typed", () => {
    const parsed = appDetailsSchema.parse({
      ...blank,
      minimumOsVersion: "14.2",
      architectures: ["apple_silicon"],
      notarized: true,
      category: "utilities",
      bundleId: "com.turnery.Lathe",
      languages: "English,  German , ",
    })

    expect(parsed.languages).toEqual(["English", "German"])
    expect(parsed.bundleId).toBe("com.turnery.Lathe")
    expect(parsed.category).toBe("utilities")
  })

  it("refuses what could not be true, with a sentence to act on", () => {
    const bad = (input: Record<string, unknown>) => {
      const parsed = appDetailsSchema.safeParse({ ...blank, ...input })
      return parsed.success ? null : parsed.error.issues[0]?.message
    }

    expect(bad({ minimumOsVersion: "Ventura" })).toMatch(/numbers/)
    expect(bad({ bundleId: "Lathe" })).toMatch(/bundle identifier/)
    expect(bad({ category: "spreadsheets" })).toMatch(/category/)
    expect(bad({ architectures: ["powerpc"] })).toBeTruthy()
    expect(bad({ privacyPolicyUrl: "not a url" })).toMatch(/URL/)
  })
})

describe("the app details editor, rendered", () => {
  function render(m: AppMetadata, assets: ProductAsset[]) {
    const readiness = appReadiness({ product: product(), metadata: m, assets })
    return renderToStaticMarkup(
      createElement(AppDetails, {
        workspaceSlug: "turnery",
        productId: "product-1",
        metadata: m,
        checks: readiness.checks,
      }),
    )
  }

  it("shows the creator's answers back, and says the app is ready", () => {
    const html = render(metadata, [asset()])

    expect(html).toContain("Ready to publish")
    expect(html).toContain('name="minimumOsVersion"')
    expect(html).toContain('value="13.0"')
    expect(html).toContain("English, German")
    expect(html).toContain("Adds a command palette.")
    // Both chips ticked, and the notarized box.
    expect(html.match(/checked=""/g)).toHaveLength(3)
  })

  it("counts what is missing and says what to do about each", () => {
    const html = render({ kind: "app" }, [])

    expect(html).toContain("3 things needed before publishing")
    expect(html).toContain("Upload the app as a .dmg, .pkg or .zip")
    expect(html).toContain("still needed")
    expect(html).not.toContain('checked=""')
  })
})
